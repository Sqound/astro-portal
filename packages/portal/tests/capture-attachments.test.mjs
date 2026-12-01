// The files attached to a capture (LINEAR-VARIANT-01): the linear file of
// « Sans traitement » is sent with `role: linear`, stored like an original,
// counted against the storage and nothing else, never an image (no
// thumbnail, no check, no variant, never public), listed, downloaded and
// deleted by its owner, and deleted with its capture.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createUploadResourceService } from "../dist/api/upload-resources.js";
import { createOwnerCaptureService } from "../dist/captures/owner-captures.js";
import { createPublicGalleryService } from "../dist/captures/public-gallery.js";
import {
  attachmentHeaderUnread,
  describeAttachmentFile,
  readTiffHeader,
} from "../dist/captures/capture-attachments.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import {
  captureFileExists,
  capturePathFor,
} from "../dist/uploads/capture-storage.js";
import { captureStore } from "../dist/uploads/capture-store.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { OPEN_SOURCE_PROFILE } from "../dist/capabilities/profiles.js";

const at = "2026-11-07T10:27:00.000Z";
const boundary = "astro-portal-attachment-test-boundary";
const profile = (changes = {}) => ({
  ...OPEN_SOURCE_PROFILE,
  "storage.max_file_bytes": 4000,
  "storage.quota_bytes": 6000,
  ...changes,
});
const SYNC = { kind: "device", application: "sync" };
const WEB = { kind: "web" };
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * A small TIFF whose directory sits after its data, as Astro Sync's writer
 * puts it: `width` × `height`, `samples` samples of `bits` bits.
 */
function tiff({
  width = 2946,
  height = 2955,
  bits = 16,
  samples = 1,
  little = true,
  pad = 600,
}) {
  const data = Buffer.alloc(pad, 3);
  const entries = 3;
  const directory = 8 + data.length;
  const bitsAt = directory + 2 + entries * 12 + 4;
  const extra = samples > 1 ? samples * 2 : 0;
  const out = Buffer.alloc(bitsAt + extra);
  const u16 = (value, offset) =>
    little
      ? out.writeUInt16LE(value, offset)
      : out.writeUInt16BE(value, offset);
  const u32 = (value, offset) =>
    little
      ? out.writeUInt32LE(value, offset)
      : out.writeUInt32BE(value, offset);
  out.write(little ? "II" : "MM", 0, "latin1");
  u16(42, 2);
  u32(directory, 4);
  data.copy(out, 8);
  u16(entries, directory);
  const entry = (index, tag, type, count, write) => {
    const offset = directory + 2 + index * 12;
    u16(tag, offset);
    u16(type, offset + 2);
    u32(count, offset + 4);
    write(offset + 8);
  };
  entry(0, 256, 3, 1, (offset) => u16(width, offset));
  entry(1, 257, 4, 1, (offset) => u32(height, offset));
  entry(2, 258, 3, samples, (offset) =>
    samples > 1 ? u32(bitsAt, offset) : u16(bits, offset),
  );
  for (let sample = 0; sample < samples && samples > 1; sample += 1)
    u16(bits, bitsAt + sample * 2);
  return out;
}

const image = (label, size = 100) =>
  Buffer.concat([Buffer.from(label), Buffer.alloc(size - label.length, 7)]);

function multipart({ metadata, fileBytes }) {
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\n`, "latin1"),
    Buffer.from(
      'Content-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n',
      "latin1",
    ),
    Buffer.from(JSON.stringify(metadata), "utf8"),
    Buffer.from(`\r\n--${boundary}\r\n`, "latin1"),
    Buffer.from(
      'Content-Disposition: form-data; name="file"; filename="file.bin"\r\nContent-Type: application/octet-stream\r\n\r\n',
      "latin1",
    ),
    fileBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`, "latin1"),
  ]);
}

async function* once(buffer) {
  yield buffer;
}

async function seedSpace(driver) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, "Col des Étoiles", at, "Camille"],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "test-only", at],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)",
    [randomUUID(), tenantId, userId, at],
  );
  return { tenantId, userId };
}

async function withSpace(capabilities, fn) {
  const directory = await mkdtemp(join(tmpdir(), "astro-capture-attachments-"));
  const previous = process.env.ASTRO_PORTAL_CAPTURES_DIR;
  process.env.ASTRO_PORTAL_CAPTURES_DIR = join(directory, "captures");
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(driver, "sqlite");
  const queued = [];
  const uploads = await createUploadResourceService({
    driver,
    dialect: "sqlite",
    capabilities,
    onCaptureCreated: (tenantId, capture, extra) =>
      queued.push({ capture: capture.id, variant: extra?.variant?.id }),
  });
  const owner = await createOwnerCaptureService({
    driver,
    dialect: "sqlite",
    capabilities,
    sharedCopy: async ({ tenantId, sha256 }) => ({
      path: capturePathFor(tenantId, sha256),
      created: false,
    }),
    showable: async () => true,
  });
  const gallery = await createPublicGalleryService({
    driver,
    sharedCopy: async ({ tenantId, sha256 }) => ({
      path: capturePathFor(tenantId, sha256),
    }),
    imageSize: async () => null,
  });
  const store = await createCaptureRepository({
    driver,
    dialect: "sqlite",
    migrate: false,
  });
  const space = await seedSpace(driver);
  const send = async (bytes, metadata = {}, caller = SYNC) =>
    await uploads.receiveUpload({
      tenantId: space.tenantId,
      userId: space.userId,
      contentType: `multipart/form-data; boundary=${boundary}`,
      bodyChunks: once(
        multipart({
          metadata: {
            originalName: "NGC7000_final.jpg",
            sha256: digest(bytes),
            byteSize: bytes.length,
            ...metadata,
          },
          fileBytes: bytes,
        }),
      ),
      caller,
    });
  try {
    await fn({ driver, uploads, owner, gallery, store, space, send, queued });
  } finally {
    await uploads.close();
    await driver.close();
    if (previous === undefined) delete process.env.ASTRO_PORTAL_CAPTURES_DIR;
    else process.env.ASTRO_PORTAL_CAPTURES_DIR = previous;
    await rm(directory, { force: true, recursive: true });
  }
}

const linearOf = (captureId, bytes, extra = {}) => ({
  captureId,
  role: "linear",
  originalName: "NGC7000_linear.tif",
  source: "astro-sync",
  sha256: digest(bytes),
  byteSize: bytes.length,
  ...extra,
});

test("the TIFF header gives the width, the height and the bits per sample, the directory read where it is", async () => {
  const reader = (bytes) => async (start, end) =>
    bytes.subarray(start, Math.min(end + 1, bytes.length));
  assert.deepEqual(await readTiffHeader(reader(tiff({}))), {
    width: 2946,
    height: 2955,
    bitDepth: 16,
  });
  assert.deepEqual(
    await readTiffHeader(reader(tiff({ little: false, samples: 3, bits: 8 }))),
    { width: 2946, height: 2955, bitDepth: 8 },
  );
  assert.equal(await readTiffHeader(reader(image("jpeg"))), null);
  assert.equal(
    await readTiffHeader(reader(tiff({}).subarray(0, 300))),
    null,
    "a cut file does not read",
  );
});

test("a linear file sent for a capture is attached to it: no variant, no processing, counted in the storage only", async () => {
  await withSpace(
    // A space whose profile has no variants still accepts it.
    profile({ "capture.variant_limit": 0 }),
    async ({ store, space, send, queued }) => {
      const first = await send(image("final"), {}, WEB);
      const captureId = first.body.capture.id;
      queued.length = 0;
      const bytes = tiff({});
      const sent = await send(bytes, linearOf(captureId, bytes));
      assert.equal(sent.status, 201);
      assert.equal(sent.body.variant, undefined);
      assert.equal(sent.body.deduplicated, false);
      assert.deepEqual(
        {
          ...sent.body.attachment,
          id: typeof sent.body.attachment.id,
          createdAt: typeof sent.body.attachment.createdAt,
        },
        {
          id: "string",
          captureId,
          role: "linear",
          originalName: "NGC7000_linear.tif",
          contentType: "image/tiff",
          byteSize: bytes.length,
          sha256: digest(bytes),
          width: 2946,
          height: 2955,
          bitDepth: 16,
          createdAt: "string",
        },
      );
      // Never an image: the capture keeps one image, nothing is queued.
      assert.equal(
        (await store.listVariants(space.tenantId, captureId)).length,
        1,
      );
      assert.deepEqual(queued, []);
      assert.equal(sent.body.storage.usedBytes, 100 + bytes.length);
      assert.equal(await store.usedBytes(space.tenantId), 100 + bytes.length);
      assert.equal(await store.captureCount(space.tenantId), 1);
      assert.ok(await captureFileExists(space.tenantId, digest(bytes)));
    },
  );
});

test("role linear names its capture and carries nothing else; the quota and the per-file size still refuse it", async () => {
  await withSpace(profile(), async ({ space, send, uploads }) => {
    const captureId = (await send(image("final"), {}, WEB)).body.capture.id;
    const bytes = tiff({});
    const refused = async (metadata, code) =>
      await assert.rejects(
        () => send(bytes, metadata),
        (error) => error.code === code,
      );
    await refused(linearOf(null, bytes), "invalid_request");
    await refused(
      linearOf(captureId, bytes, { placement: "add" }),
      "invalid_placement",
    );
    await refused(
      linearOf(captureId, bytes, {
        variantGeneratedTitle: { en: "No processing" },
      }),
      "invalid_request",
    );
    await refused(
      linearOf(captureId, bytes, { progressionFrames: 3 }),
      "invalid_request",
    );
    await refused(linearOf(randomUUID(), bytes), "capture_not_found");
    const big = Buffer.concat([tiff({}), Buffer.alloc(7000)]);
    const check = await uploads.checkUpload({
      tenantId: space.tenantId,
      userId: space.userId,
      caller: SYNC,
      ...linearOf(captureId, big),
    });
    assert.equal(check.result, "refused");
    assert.equal(check.code, "storage_quota_reached");
    const accepted = await uploads.checkUpload({
      tenantId: space.tenantId,
      userId: space.userId,
      caller: SYNC,
      ...linearOf(captureId, bytes),
    });
    assert.equal(accepted.result, "accepted");
    assert.equal(accepted.adds, "attachment");
  });
});

test("a digest is held once: the same bytes again are already online as the attached file, whatever the upload declares", async () => {
  await withSpace(profile(), async ({ store, space, send, uploads }) => {
    const captureId = (await send(image("final"), {}, WEB)).body.capture.id;
    const bytes = tiff({});
    const attached = (await send(bytes, linearOf(captureId, bytes))).body
      .attachment;
    const again = await send(bytes, linearOf(captureId, bytes));
    assert.equal(again.status, 200);
    assert.equal(again.body.deduplicated, true);
    assert.equal(again.body.attachment.id, attached.id);
    // An older Astro Sync sending it as a variant: still the file.
    const asImage = await send(bytes, {
      captureId,
      originalName: "NGC7000_linear.tif",
    });
    assert.equal(asImage.body.attachment.id, attached.id);
    assert.equal(asImage.body.variant, undefined);
    assert.equal(
      (await store.listVariants(space.tenantId, captureId)).length,
      1,
    );
    const check = await uploads.checkUpload({
      tenantId: space.tenantId,
      userId: space.userId,
      caller: SYNC,
      ...linearOf(captureId, bytes),
    });
    assert.deepEqual(
      { ...check, storage: undefined },
      {
        result: "present",
        captureId,
        attachmentId: attached.id,
        storage: undefined,
      },
    );
    const created = await uploads.createUpload({
      tenantId: space.tenantId,
      userId: space.userId,
      caller: SYNC,
      ...linearOf(captureId, bytes),
    });
    assert.equal(created.body.completed, true);
    assert.equal(created.body.present, true);
    assert.equal(created.body.attachmentId, attached.id);
    assert.equal(created.body.imageId, undefined);
    assert.equal(created.body.captureId, captureId);
    // No second capture was made for the bytes.
    assert.equal(await store.captureCount(space.tenantId), 1);
    // Bytes held as an image stay that image when sent as a linear file.
    const finalBytes = image("final");
    const held = await send(finalBytes, linearOf(captureId, finalBytes));
    assert.equal(held.body.deduplicated, true);
    assert.equal(held.body.attachment, undefined);
    assert.equal(held.body.variant.main, true);
  });
});

test("the resumable protocol attaches the file at finalize", async () => {
  await withSpace(profile(), async ({ store, space, send, uploads }) => {
    const captureId = (await send(image("final"), {}, WEB)).body.capture.id;
    const bytes = tiff({});
    const created = await uploads.createUpload({
      tenantId: space.tenantId,
      userId: space.userId,
      caller: SYNC,
      ...linearOf(captureId, bytes),
    });
    assert.equal(created.status, 201);
    const uploadId = created.body.uploadId;
    await uploads.putUploadChunk({
      tenantId: space.tenantId,
      userId: space.userId,
      uploadId,
      declaredOffset: 0,
      declaredContentLength: bytes.length,
      bodyChunks: once(bytes),
    });
    const finalized = await uploads.finalizeUpload({
      tenantId: space.tenantId,
      userId: space.userId,
      uploadId,
      caller: SYNC,
    });
    assert.equal(finalized.body.completed, true);
    assert.equal(finalized.body.attachment.role, "linear");
    assert.equal(finalized.body.variant, undefined);
    assert.equal(
      (await store.listAttachments(space.tenantId, captureId)).length,
      1,
    );
  });
});

test("the owner reads the files with the capture, deletes one, and the capture's deletion takes them; no gallery names them", async () => {
  await withSpace(profile(), async ({ owner, gallery, store, space, send }) => {
    const { tenantId, userId } = space;
    const captureId = (await send(image("final"), {}, WEB)).body.capture.id;
    const older = tiff({ pad: 700 });
    const newer = tiff({ pad: 800 });
    await send(
      older,
      linearOf(captureId, older, { originalName: "a_linear.tif" }),
    );
    await send(
      newer,
      linearOf(captureId, newer, { originalName: "b_linear.tif" }),
    );
    const capture = await owner.get({ tenantId, userId, captureId });
    assert.equal(capture.variants.length, 1);
    assert.deepEqual(
      capture.attachments.map((file) => file.originalName).sort(),
      ["a_linear.tif", "b_linear.tif"],
    );
    const listed = await owner.attachments({ tenantId, captureId });
    assert.equal(listed.length, 2);
    await assert.rejects(
      () => owner.attachments({ tenantId: randomUUID(), captureId }),
      (error) => error.code === "capture_not_found",
    );
    const served = await owner.attachmentFile({
      tenantId,
      captureId,
      attachmentId: listed[0].id,
    });
    assert.equal(served.reference.sha256, listed[0].sha256);
    await assert.rejects(
      () => owner.attachmentFile({ tenantId, captureId, attachmentId: "nope" }),
      (error) => error.code === "attachment_not_found",
    );
    // The public page never names a file: the capture made public shows its
    // main image only.
    await store.recordAutomaticCheck(tenantId, captureId, {
      result: "sky",
      reason: null,
      at,
    });
    await owner.update({
      tenantId,
      userId,
      captureId,
      changes: { visibility: "public" },
    });
    const page = await gallery.get({ captureId, locale: "fr" });
    assert.doesNotMatch(JSON.stringify(page), /_linear\.tif|attachment/);
    // « Supprimer ce fichier »: the row and the bytes.
    const after = await owner.deleteAttachment({
      tenantId,
      userId,
      captureId,
      attachmentId: listed[0].id,
    });
    assert.equal(after.attachments.length, 1);
    assert.equal(await captureFileExists(tenantId, listed[0].sha256), false);
    assert.equal(await store.usedBytes(tenantId), 100 + listed[1].byteSize);
    // The capture's deletion takes the other file and its bytes.
    await owner.remove({ tenantId, captureId });
    assert.equal(await captureFileExists(tenantId, listed[1].sha256), false);
    assert.equal(await store.usedBytes(tenantId), 0);
  });
});

test("a file reclassified without its header read gets it at its first reading", async () => {
  await withSpace(profile(), async ({ owner, store, space, send }) => {
    const { tenantId, userId } = space;
    const captureId = (await send(image("final"), {}, WEB)).body.capture.id;
    const bytes = tiff({});
    const sent = await send(bytes, linearOf(captureId, bytes));
    await store.writeAttachmentDetails(tenantId, sent.body.attachment.id, {
      contentType: "image/tiff",
      width: null,
      height: null,
      bitDepth: null,
    });
    const [unread] = await store.listAttachments(tenantId, captureId);
    assert.equal(attachmentHeaderUnread(unread), true);
    const capture = await owner.get({ tenantId, userId, captureId });
    assert.equal(capture.attachments[0].bitDepth, 16);
    const [kept] = await store.listAttachments(tenantId, captureId);
    assert.equal(kept.width, 2946);
    // A file of another format is of unknown type, never refused.
    const other = await describeAttachmentFile(captureStore(), {
      tenantId,
      sha256: digest(image("final")),
      file: "original",
    });
    assert.equal(other.contentType, "application/octet-stream");
  });
});
