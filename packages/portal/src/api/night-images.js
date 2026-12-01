import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { isUnlimitedCapability } from "astro-contracts/capabilities";
import { resolveWriteAccess, staticProfile } from "../capabilities/provider.js";
import { createFileDeletionRunner } from "../persistence/capture-file-deletions.js";
import { recordFileDeletions } from "../persistence/capture-file-deletions.js";
import { createNightImageRepository } from "../persistence/night-image-repository.js";
import {
  NIGHT_IMAGE_MAX_BYTES,
  NIGHT_IMAGES_PER_NIGHT,
  NightImageError,
  nightImageChanges,
  nightImageInput,
  sanitizedNightImage,
} from "../sessions/night-images.js";
import { captureStore } from "../uploads/capture-store.js";
import { writeThumbnail } from "../uploads/derived-images.js";
import { publishChange } from "./change-bus.js";

/**
 * The photos and sketches of a night, for the owner's web session and the
 * devices of the space (`session-image.schema.json`). Framework-free, on the
 * pattern of `night-resources.js`: the routes supply the space and the
 * bytes, and turn the values and errors into HTTP.
 *
 * What it reuses, and does not reinvent: the capture store holds the bytes
 * (the original, named by the space and the digest; the thumbnail beside
 * it), the deletion of the files is the captures' task (recorded with the
 * rows, tried at once, replayed hourly), the type is read from the bytes
 * (`media-type.js`), the quota is the space's total of stored bytes, and the
 * read-only window of an ended subscription is the captures'.
 *
 * What it does not do: count these images as captures (`capture.count_limit`
 * never sees them), show them in a gallery, publish them, put them in a
 * shared copy. Reading is never gated by a capability.
 *
 * Methods:
 * - list({ tenantId, sessionId }) -> `{ images, limits }`; 404 session_not_found
 * - add({ tenantId, userId, sessionId, metadata, bytes }) -> `{ image,
 *     created }` — 201 for a new image, 200 for the same `clientId` sent
 *     again; 403 entitlement_read_only, 413 file_too_large, 409
 *     night_image_limit_reached, 415 unsupported_image_type, 422
 *     invalid_image, 409 storage_quota_reached
 * - update({ tenantId, userId, sessionId, imageId, changes }) -> image
 * - remove({ tenantId, userId, sessionId, imageId }) -> `{ deleted: true, id }`
 * - file({ tenantId, sessionId, imageId, thumbnail }) -> `{ stream, size,
 *     contentType, lastModified }`; 404 image_not_found
 * - counts({ tenantId, sessionIds }) -> `Map(sessionId -> count)`
 * - attemptFileDeletions({ tenantId, digests }) -> tries the deletion of files
 */
const limitsOf = () => ({
  maxPerNight: NIGHT_IMAGES_PER_NIGHT,
  maxBytes: NIGHT_IMAGE_MAX_BYTES,
});

const sessionMissing = () =>
  new NightImageError("session_not_found", "The session was not found.", {
    status: 404,
  });
const imageMissing = () =>
  new NightImageError("image_not_found", "The image was not found.", {
    status: 404,
  });

export async function createNightImageService({
  repository = null,
  databasePath,
  databaseUrl,
  driver,
  dialect,
  entitlementProvider = staticProfile,
  files = () => captureStore(),
  log = () => {},
  now = () => Date.now(),
  maxPerNight = NIGHT_IMAGES_PER_NIGHT,
} = {}) {
  const store =
    repository ||
    (await createNightImageRepository({
      databasePath,
      databaseUrl,
      driver,
      dialect,
    }));
  const provider =
    typeof entitlementProvider === "function"
      ? entitlementProvider()
      : entitlementProvider;
  const filesOf = typeof files === "function" ? files : () => files;
  const deletions = createFileDeletionRunner({
    db: store.db,
    files: filesOf,
    log,
    clock: () => new Date(now()),
  });

  async function requireSession(tenantId, sessionId) {
    if (typeof tenantId !== "string" || !tenantId)
      throw new NightImageError("invalid_request", "Tenant id is required.");
    if (!(await store.sessionHeld(tenantId, String(sessionId ?? ""))))
      throw sessionMissing();
  }

  async function refuseReadOnly(userId) {
    const access = await resolveWriteAccess(provider, userId ?? null);
    if (access?.readOnly)
      throw new NightImageError(
        "entitlement_read_only",
        "This account's subscription has ended: the images stay readable; nothing is changed.",
        { status: 403 },
      );
  }

  const limits = () => ({ ...limitsOf(), maxPerNight });

  return {
    async close() {
      await store.close?.();
    },

    limits,

    async list({ tenantId, sessionId }) {
      await requireSession(tenantId, sessionId);
      return {
        images: await store.list(tenantId, sessionId),
        limits: limits(),
      };
    },

    async add({
      tenantId,
      userId = null,
      sessionId,
      metadata,
      bytes,
      originClientInstanceId = null,
    }) {
      await requireSession(tenantId, sessionId);
      await refuseReadOnly(userId);
      const input = nightImageInput(metadata, { now: now() });
      const sent = await store.findByClientId(
        tenantId,
        sessionId,
        input.clientId,
      );
      if (sent) return { image: sent, created: false };
      if (!Buffer.isBuffer(bytes) || !bytes.length)
        throw new NightImageError("invalid_request", "The image is empty.");
      if (bytes.length > NIGHT_IMAGE_MAX_BYTES)
        throw new NightImageError(
          "file_too_large",
          "This image is larger than 10 MB.",
          { status: 413, limit: NIGHT_IMAGE_MAX_BYTES },
        );
      const full = () =>
        new NightImageError(
          "night_image_limit_reached",
          "This night already holds as many images as it can.",
          { status: 409, limit: maxPerNight },
        );
      // Cheap refusals first: no image is decoded for a night that is full.
      if ((await store.list(tenantId, sessionId)).length >= maxPerNight)
        throw full();
      const stored = await sanitizedNightImage(bytes);
      const sha256 = createHash("sha256").update(stored.bytes).digest("hex");

      const caps = await provider.capabilitiesFor(userId ?? null);
      const quota = caps["storage.quota_bytes"];
      if (!isUnlimitedCapability(quota)) {
        const quotaBytes = Number(quota) || 0;
        const used = await store.usedBytes(tenantId);
        if (quotaBytes <= 0 || used + stored.bytes.length > quotaBytes)
          throw new NightImageError(
            "storage_quota_reached",
            "This space has no storage left for this image.",
            {
              status: 409,
              storage: { usedBytes: used, quotaBytes },
            },
          );
      }

      const reference = { tenantId, sha256, file: "original" };
      await filesOf().put(reference, (path) => writeFile(path, stored.bytes));
      try {
        await writeThumbnail({
          tenantId,
          sha256,
          captureStore: filesOf(),
        });
      } catch (error) {
        // The image is kept; the thumbnail is drawn from the original when
        // it is read (`file`).
        log(
          "warning",
          "night_images.thumbnail_failed",
          "A thumbnail was not written.",
          {
            tenantId,
            reason: String(error?.message || error).slice(0, 200),
          },
        );
      }
      const result = await store.insert({
        tenantId,
        sessionId,
        input,
        stored: { ...stored, sha256 },
        maxCount: maxPerNight,
        timestamp: new Date(now()).toISOString(),
      });
      if (result.kind !== "created") {
        // Written by another request meanwhile, or the night filled: the
        // files this request wrote are deleted unless a row holds them.
        await store.db.transaction((tx) =>
          recordFileDeletions(tx, {
            tenantId,
            digests: [sha256],
            at: new Date(now()),
          }),
        );
        await deletions.attempt({ tenantId, digests: [sha256] });
        if (result.kind === "existing")
          return { image: result.image, created: false };
        throw full();
      }
      publishChange({
        tenantId,
        domains: ["sessions"],
        originClientInstanceId,
      });
      return { image: result.image, created: true };
    },

    async update({ tenantId, userId = null, sessionId, imageId, changes }) {
      await requireSession(tenantId, sessionId);
      await refuseReadOnly(userId);
      const parsed = nightImageChanges(changes, { now: now() });
      const image = await store.update({
        tenantId,
        sessionId,
        imageId: String(imageId ?? ""),
        changes: parsed,
        timestamp: new Date(now()).toISOString(),
      });
      if (!image) throw imageMissing();
      publishChange({ tenantId, domains: ["sessions"] });
      return image;
    },

    async remove({ tenantId, userId = null, sessionId, imageId }) {
      await requireSession(tenantId, sessionId);
      await refuseReadOnly(userId);
      const removed = await store.remove({
        tenantId,
        sessionId,
        imageId: String(imageId ?? ""),
        at: new Date(now()),
      });
      if (!removed) throw imageMissing();
      // Never throws and never undoes the deletion: what the store cannot
      // delete now stays recorded.
      await deletions.attempt({ tenantId, digests: [removed.sha256] });
      publishChange({ tenantId, domains: ["sessions"] });
      return { deleted: true, id: removed.image.id };
    },

    async file({ tenantId, sessionId, imageId, thumbnail = false }) {
      await requireSession(tenantId, sessionId);
      const held = await store.get(tenantId, sessionId, String(imageId ?? ""));
      if (!held) throw imageMissing();
      const { sha256 } = held;
      const space = filesOf();
      let reference = { tenantId, sha256, file: "original" };
      if (thumbnail) {
        const small = { tenantId, sha256, file: "thumbnail" };
        if (!(await space.stat(small)))
          try {
            await writeThumbnail({ tenantId, sha256, captureStore: space });
          } catch {
            // The original is served instead.
          }
        if (await space.stat(small)) reference = small;
      }
      const read = await space.read(reference);
      if (!read) throw imageMissing();
      return {
        ...read,
        contentType:
          reference.file === "thumbnail"
            ? "image/webp"
            : held.resource.contentType,
        resource: held.resource,
      };
    },

    counts: ({ tenantId, sessionIds }) =>
      store.countsBySession(tenantId, sessionIds),

    attemptFileDeletions: ({ tenantId, digests }) =>
      deletions.attempt({ tenantId, digests }),
  };
}
