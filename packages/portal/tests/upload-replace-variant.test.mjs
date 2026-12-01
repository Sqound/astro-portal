// `replacesSha256` of POST /v1/uploads (multipart, resumable create and
// finalize, pre-check): an image sent for `captureId` takes the place of the
// variant of that capture whose bytes are named. The old variant and its file
// leave once the new image is stored, the quota and the number of variants stay
// right, the same request twice changes nothing, the main image is never
// replaced this way, and a request without the field is unchanged. On SQLite and
// PostgreSQL; every name and date is invented.
import assert from "node:assert/strict";
import { capturePathFor } from "../dist/uploads/capture-storage.js";
import { onBothBackends } from "./helpers/both-backends.mjs";
import { exists, refusal, withServices } from "./helpers/journal-space.mjs";
import {
  PHONE,
  SYNC,
  WEB,
  digest,
  image,
  profile,
} from "./helpers/metadata-space.mjs";

async function* once(buffer) {
  yield buffer;
}

/** M31 sent by Astro Sync: its PNG (the main image) and its TIFF (a variant). */
async function sentWithTiff(send, space, label = "m31") {
  const png = image(`${label}-png`, 300);
  const tiff = image(`${label}-tif`, 600);
  const first = await send(
    png,
    { sessionId: space.sessionId, targetId: "m31", source: "stacking" },
    SYNC,
  );
  const captureId = first.body.capture.id;
  const variant = await send(tiff, { captureId, source: "stacking" }, SYNC);
  assert.equal(variant.body.variant.main, false);
  return { captureId, png, tiff, tiffImageId: variant.body.variant.id };
}

const imagesOf = async (owner, space, captureId) =>
  (
    await owner.get({
      tenantId: space.tenantId,
      userId: space.userId,
      captureId,
    })
  ).variants;

onBothBackends(
  "replacesSha256 replaces the variant: one TIFF left, the old file gone, the bytes and the count of variants right",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 3 }) },
      async ({ owner, space, send }) => {
        const { captureId, png, tiff, tiffImageId } = await sentWithTiff(
          send,
          space,
        );
        const adjusted = image("m31-tif-adjusted", 650);
        const answer = await send(
          adjusted,
          { captureId, source: "stacking", replacesSha256: digest(tiff) },
          SYNC,
        );
        assert.equal(answer.status, 201);
        assert.equal(answer.body.replaced, false, "the main image is kept");
        assert.equal(answer.body.replacedImageId, tiffImageId);
        assert.equal(answer.body.variant.main, false);
        assert.equal(answer.body.capture.sha256, digest(png));
        // The storage after the write: the old TIFF released, no variant more.
        assert.equal(
          answer.body.storage.usedBytes,
          png.length + adjusted.length,
        );
        assert.equal(answer.body.storage.variantCount, 1);
        const images = await imagesOf(owner, space, captureId);
        assert.deepEqual(
          images.map((entry) => [entry.sha256, entry.main]).sort(),
          [
            [digest(png), true],
            [digest(adjusted), false],
          ].sort(),
        );
        assert.equal(
          await exists(capturePathFor(space.tenantId, digest(tiff))),
          false,
          "the replaced file is deleted from the store, not orphaned",
        );
        assert.equal(
          await exists(capturePathFor(space.tenantId, digest(adjusted))),
          true,
        );
      },
    );
  },
);

onBothBackends(
  "the same replacement twice changes nothing (idempotent), and a body without the field still adds a variant",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 3 }) },
      async ({ owner, space, send }) => {
        const { captureId, tiff } = await sentWithTiff(send, space);
        const adjusted = image("idem-adjusted", 640);
        const metadata = {
          captureId,
          source: "stacking",
          replacesSha256: digest(tiff),
        };
        await send(adjusted, metadata, SYNC);
        const again = await send(adjusted, metadata, SYNC);
        assert.equal(again.status, 200);
        assert.equal(again.body.deduplicated, true);
        assert.equal(again.body.replacedImageId, undefined);
        assert.equal((await imagesOf(owner, space, captureId)).length, 2);
        // An Astro Sync that does not know the field: an image more.
        const other = await send(
          image("idem-hoo", 500),
          { captureId, source: "stacking" },
          SYNC,
        );
        assert.equal(other.body.replacedImageId, undefined);
        assert.equal((await imagesOf(owner, space, captureId)).length, 3);
      },
    );
  },
);

onBothBackends(
  "a replacement passes at the variant limit and within the quota the old bytes free",
  async (driver) => {
    await withServices(
      driver,
      {
        capabilities: profile({
          "capture.variant_limit": 1,
          // The PNG (300) and the TIFF (600) held: 100 bytes left.
          "storage.quota_bytes": 1000,
        }),
      },
      async ({ owner, space, send }) => {
        const { captureId, tiff } = await sentWithTiff(send, space);
        const adjusted = image("quota-adjusted", 650);
        const added = await refusal(
          send(adjusted, { captureId, source: "stacking" }, SYNC),
        );
        assert.equal(added.code, "capture_variant_limit_reached");
        const replaced = await send(
          adjusted,
          { captureId, source: "stacking", replacesSha256: digest(tiff) },
          SYNC,
        );
        assert.equal(replaced.status, 201);
        assert.equal(replaced.body.storage.usedBytes, 950);
        assert.equal((await imagesOf(owner, space, captureId)).length, 2);
        // Past the quota even with the old bytes freed: refused, nothing moved.
        const heavy = image("quota-heavy", 1200);
        const over = await refusal(
          send(
            heavy,
            {
              captureId,
              source: "stacking",
              replacesSha256: digest(adjusted),
            },
            SYNC,
          ),
        );
        assert.equal(over.code, "storage_quota_reached");
        assert.equal(
          await exists(capturePathFor(space.tenantId, digest(adjusted))),
          true,
        );
      },
    );
  },
);

onBothBackends(
  "resumable: the old variant stays until the finalize, which replaces it; a replayed finalize answers the same",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 3 }) },
      async ({ uploads, owner, space, send }) => {
        const { captureId, tiff, tiffImageId } = await sentWithTiff(
          send,
          space,
        );
        const bytes = image("resume-adjusted", 620);
        const body = {
          tenantId: space.tenantId,
          userId: space.userId,
          caller: SYNC,
          originalName: "M31_natural_adjusted.tif",
          sha256: digest(bytes),
          byteSize: bytes.length,
          captureId,
          source: "stacking",
          replacesSha256: digest(tiff),
        };
        const created = await uploads.createUpload(body);
        assert.equal(created.status, 201);
        // A create sent again after a cut answers the same upload.
        const again = await uploads.createUpload(body);
        assert.equal(again.body.uploadId, created.body.uploadId);
        await uploads.putUploadChunk({
          tenantId: space.tenantId,
          userId: space.userId,
          uploadId: created.body.uploadId,
          declaredOffset: 0,
          declaredContentLength: bytes.length,
          bodyChunks: once(bytes),
        });
        assert.equal(
          (await imagesOf(owner, space, captureId)).some(
            (entry) => entry.sha256 === digest(tiff),
          ),
          true,
          "nothing moved before the finalize",
        );
        const done = await uploads.finalizeUpload({
          tenantId: space.tenantId,
          userId: space.userId,
          uploadId: created.body.uploadId,
          caller: SYNC,
        });
        assert.equal(done.body.replacedImageId, tiffImageId);
        assert.equal(done.body.replaced, false);
        const images = await imagesOf(owner, space, captureId);
        assert.equal(images.length, 2);
        assert.equal(
          images.some((entry) => entry.sha256 === digest(tiff)),
          false,
        );
        assert.equal(
          await exists(capturePathFor(space.tenantId, digest(tiff))),
          false,
        );
        const replay = await uploads.finalizeUpload({
          tenantId: space.tenantId,
          userId: space.userId,
          uploadId: created.body.uploadId,
          caller: SYNC,
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.completed, true);
        assert.equal((await imagesOf(owner, space, captureId)).length, 2);
      },
    );
  },
);

onBothBackends(
  "an upload created without the field, then created again with it, replaces at the finalize",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 3 }) },
      async ({ uploads, owner, space, send }) => {
        const { captureId, tiff } = await sentWithTiff(send, space);
        const bytes = image("late-adjusted", 610);
        const body = {
          tenantId: space.tenantId,
          userId: space.userId,
          caller: SYNC,
          originalName: "M31_natural_adjusted.tif",
          sha256: digest(bytes),
          byteSize: bytes.length,
          captureId,
          source: "stacking",
        };
        const created = await uploads.createUpload(body);
        await uploads.createUpload({ ...body, replacesSha256: digest(tiff) });
        await uploads.putUploadChunk({
          tenantId: space.tenantId,
          userId: space.userId,
          uploadId: created.body.uploadId,
          declaredOffset: 0,
          declaredContentLength: bytes.length,
          bodyChunks: once(bytes),
        });
        const done = await uploads.finalizeUpload({
          tenantId: space.tenantId,
          userId: space.userId,
          uploadId: created.body.uploadId,
          caller: SYNC,
        });
        assert.ok(done.body.replacedImageId);
        assert.equal((await imagesOf(owner, space, captureId)).length, 2);
      },
    );
  },
);

onBothBackends(
  "a device replaces only in its own space: another space's capture is 404 capture_not_found and stays intact",
  async (driver) => {
    await withServices(driver, {}, async ({ owner, space, send }) => {
      const { captureId, tiff } = await sentWithTiff(send, space);
      // A second space, on the same service.
      const { seedSpace } = await import("./helpers/metadata-space.mjs");
      const intruder = await seedSpace(driver);
      const foreign = await refusal(
        send(
          image("intruder-tif", 600),
          { captureId, source: "stacking", replacesSha256: digest(tiff) },
          SYNC,
          intruder,
        ),
      );
      assert.deepEqual(
        [foreign.code, foreign.status],
        ["capture_not_found", 404],
      );
      assert.equal(
        (await imagesOf(owner, space, captureId)).some(
          (entry) => entry.sha256 === digest(tiff),
        ),
        true,
      );
    });
  },
);

onBothBackends(
  "a read-only space is refused before anything moves (403 entitlement_read_only)",
  async (driver) => {
    let readOnly = false;
    await withServices(
      driver,
      {
        entitlementProvider: {
          capabilitiesFor: async () => profile(),
          writeAccessFor: async () => ({ readOnly }),
        },
      },
      async ({ owner, space, send }) => {
        const { captureId, tiff } = await sentWithTiff(send, space);
        readOnly = true;
        const locked = await refusal(
          send(
            image("locked-tif", 600),
            { captureId, source: "stacking", replacesSha256: digest(tiff) },
            SYNC,
          ),
        );
        assert.deepEqual(
          [locked.code, locked.status],
          ["entitlement_read_only", 403],
        );
        assert.equal(
          await exists(capturePathFor(space.tenantId, digest(tiff))),
          true,
        );
        readOnly = false;
        assert.equal((await imagesOf(owner, space, captureId)).length, 2);
      },
    );
  },
);

onBothBackends(
  "the main image is never replaced as a variant (409 main_image); malformed requests are 400",
  async (driver) => {
    await withServices(driver, {}, async ({ uploads, space, send }) => {
      const { captureId, png, tiff } = await sentWithTiff(send, space);
      const bytes = image("bad-tif", 600);
      const main = await refusal(
        send(
          bytes,
          { captureId, source: "stacking", replacesSha256: digest(png) },
          SYNC,
        ),
      );
      assert.deepEqual([main.code, main.status], ["main_image", 409]);
      const cases = [
        [{ replacesSha256: digest(tiff) }, "invalid_placement"],
        [
          { captureId, replacesSha256: digest(tiff), placement: "add" },
          "invalid_placement",
        ],
        [
          {
            captureId,
            replacesSha256: digest(tiff),
            role: "progression",
          },
          "invalid_placement",
        ],
        [{ captureId, replacesSha256: "ABC" }, "invalid_request"],
        [{ captureId, replacesSha256: digest(bytes) }, "invalid_request"],
      ];
      for (const [metadata, code] of cases) {
        const viaForm = await refusal(send(bytes, metadata, SYNC));
        assert.deepEqual(
          [viaForm.code, viaForm.status],
          [code, 400],
          JSON.stringify(metadata),
        );
        const viaCreate = await refusal(
          uploads.createUpload({
            tenantId: space.tenantId,
            userId: space.userId,
            caller: SYNC,
            originalName: "M31.tif",
            sha256: digest(bytes),
            byteSize: bytes.length,
            ...metadata,
          }),
        );
        assert.equal(viaCreate.code, code);
      }
      // `placement: "replace"` with the field says the same: the variant.
      const both = await send(
        bytes,
        {
          captureId,
          source: "stacking",
          replacesSha256: digest(tiff),
          placement: "replace",
        },
        SYNC,
      );
      assert.equal(both.body.replaced, false);
      assert.ok(both.body.replacedImageId);
      assert.equal(both.body.capture.sha256, digest(png));
    });
  },
);

onBothBackends(
  "a variant deleted since: the image is added as without the field",
  async (driver) => {
    await withServices(driver, {}, async ({ owner, space, send }) => {
      const { captureId, tiff, tiffImageId } = await sentWithTiff(send, space);
      await owner.deleteVariant({
        tenantId: space.tenantId,
        userId: space.userId,
        captureId,
        imageId: tiffImageId,
      });
      const answer = await send(
        image("gone-adjusted", 600),
        { captureId, source: "stacking", replacesSha256: digest(tiff) },
        SYNC,
      );
      assert.equal(answer.status, 201);
      assert.equal(answer.body.replacedImageId, undefined);
      assert.equal((await imagesOf(owner, space, captureId)).length, 2);
    });
  },
);

onBothBackends(
  "a public variant replaced by Astro Sync stays public; one replaced from the web arrives private",
  async (driver) => {
    await withServices(driver, {}, async ({ owner, space, send }) => {
      const { captureId, tiff } = await sentWithTiff(send, space);
      await driver.run(
        "UPDATE capture_variants SET is_public = 1 WHERE sha256 = ?",
        [digest(tiff)],
      );
      const adjusted = image("public-adjusted", 600);
      await send(
        adjusted,
        { captureId, source: "stacking", replacesSha256: digest(tiff) },
        SYNC,
      );
      const kept = (await imagesOf(owner, space, captureId)).find(
        (entry) => entry.sha256 === digest(adjusted),
      );
      assert.equal(kept.public, true);
      const web = image("public-web", 600);
      await send(web, { captureId, replacesSha256: digest(adjusted) }, WEB);
      const fromWeb = (await imagesOf(owner, space, captureId)).find(
        (entry) => entry.sha256 === digest(web),
      );
      assert.equal(fromWeb.public, false);
    });
  },
);

onBothBackends(
  "the pre-check reads the field: accepted with the image it replaces, at the variant limit too",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 1 }) },
      async ({ uploads, space, send }) => {
        const { captureId, tiff, tiffImageId } = await sentWithTiff(
          send,
          space,
        );
        const bytes = image("check-adjusted", 600);
        const check = (extra) =>
          uploads.checkUpload({
            tenantId: space.tenantId,
            userId: space.userId,
            caller: SYNC,
            originalName: "M31.tif",
            sha256: digest(bytes),
            byteSize: bytes.length,
            captureId,
            ...extra,
          });
        const replacing = await check({ replacesSha256: digest(tiff) });
        assert.equal(replacing.result, "accepted");
        assert.equal(replacing.adds, "variant");
        assert.equal(replacing.replacesImageId, tiffImageId);
        const adding = await check({});
        assert.equal(adding.result, "refused");
        assert.equal(adding.code, "capture_variant_limit_reached");
        // Nothing was written by the check.
        const still = await check({ replacesSha256: digest(tiff) });
        assert.equal(still.replacesImageId, tiffImageId);
      },
    );
  },
);

onBothBackends(
  "the phone's uploads are unchanged by the field's existence",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 0 }) },
      async ({ space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        await send(image("phone-a", 150), metadata, PHONE);
        const second = await send(image("phone-b", 150), metadata, PHONE);
        assert.equal(second.body.replaced, true);
        assert.equal(second.body.replacedImageId, undefined);
      },
    );
  },
);
