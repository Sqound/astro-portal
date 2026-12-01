// The shared copy of a capture made public, written in this process or, with
// the heavy-work service configured, by the service on a direct request: the
// same bytes either way, the request waiting its turn and asked again a few
// times, and a service that never answers leaving the capture private.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import {
  handleSharedCopy,
  setHeavyWorkRemoteForTests,
} from "../dist/heavy-work/kinds-media.js";
import { HeavyWorkBusyError } from "../dist/heavy-work/gate.js";
import { captureStore } from "../dist/uploads/capture-store.js";
import { createUploadResourceService } from "../dist/api/upload-resources.js";
import {
  OwnerCaptureError,
  createOwnerCaptureService,
} from "../dist/captures/owner-captures.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { OPEN_SOURCE_PROFILE } from "../dist/capabilities/profiles.js";
import { staticProfile } from "../dist/capabilities/provider.js";
import { onBothBackends } from "./helpers/both-backends.mjs";

const at = "2026-10-09T09:41:00.000Z";
const boundary = "astro-portal-definition-boundary";
const profile = (changes = {}) => ({
  ...OPEN_SOURCE_PROFILE,
  "storage.max_file_bytes": 5_000_000,
  "storage.quota_bytes": 50_000_000,
  ...changes,
});
const WEB = { kind: "web" };
const SYNC = { kind: "device", application: "sync" };
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const jpeg = await sharp({
  create: {
    width: 640,
    height: 480,
    channels: 3,
    background: { r: 10, g: 20, b: 40 },
    noise: { type: "gaussian", mean: 80, sigma: 30 },
  },
})
  .withExif({ IFD0: { Copyright: "Synthetic" } })
  .jpeg({ quality: 90 })
  .toBuffer();
const jpegTwo = await sharp({
  create: {
    width: 800,
    height: 500,
    channels: 3,
    background: { r: 40, g: 20, b: 10 },
    noise: { type: "gaussian", mean: 90, sigma: 25 },
  },
})
  .jpeg({ quality: 90 })
  .toBuffer();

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
      'Content-Disposition: form-data; name="file"; filename="m31.jpg"\r\nContent-Type: image/jpeg\r\n\r\n',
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
  for (const [id, type] of [
    ["m31", "Galaxie"],
    ["ic1396", "Nébuleuse en émission"],
    ["ngc7000", "Nébuleuse en émission"],
  ])
    await driver.run(
      `INSERT INTO target_catalogue_entries (
         id, designation, aliases_json, common_names_json, type_key, ra_hours,
         dec_degrees, catalogues_json, catalogue, source_json, source_revision,
         created_at, updated_at
       ) VALUES (?, ?, '[]', '[]', ?, 0.712, 41.27, '["Messier"]', 'Messier', '{}', 'r1', ?, ?)
       ON CONFLICT (id) DO NOTHING`,
      [id, id.toUpperCase(), type, at, at],
    );
  return { tenantId, userId };
}

async function withSpace(capabilities, fn) {
  const directory = await mkdtemp(join(tmpdir(), "astro-capture-definition-"));
  const previous = process.env.ASTRO_PORTAL_CAPTURES_DIR;
  process.env.ASTRO_PORTAL_CAPTURES_DIR = join(directory, "captures");
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(driver, "sqlite");
  const created = [];
  const uploads = await createUploadResourceService({
    driver,
    dialect: "sqlite",
    capabilities,
    onCaptureCreated: (tenantId, capture) => created.push(capture),
  });
  const owner = await createOwnerCaptureService({
    driver,
    dialect: "sqlite",
    capabilities,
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
            originalName: "M31_final.jpg",
            sha256: digest(bytes),
            byteSize: bytes.length,
            ...metadata,
          },
          fileBytes: bytes,
        }),
      ),
      caller,
    });
  const own = { tenantId: space.tenantId, userId: space.userId, locale: "fr" };
  try {
    await fn({ driver, uploads, owner, store, space, send, own, created });
  } finally {
    await uploads.close();
    await driver.close();
    if (previous === undefined) delete process.env.ASTRO_PORTAL_CAPTURES_DIR;
    else process.env.ASTRO_PORTAL_CAPTURES_DIR = previous;
    await rm(directory, { force: true, recursive: true });
  }
}

/** Publishes a capture with a first image, then makes a second one its main
 * image: the owner's gesture that writes the second one's shared copy through
 * `writeSharedCopy`. Answers the refusal (or null) and the second image's
 * shared copy bytes (null when none was written). */
async function publish({ owner, store, space, send }) {
  const { tenantId, userId } = space;
  const first = await send(jpeg, { targetIds: ["m31"] }, WEB);
  const captureId = first.body.capture.id;
  const second = await send(jpegTwo, { captureId }, SYNC);
  await store.recordAutomaticCheck(tenantId, captureId, {
    result: "sky",
    reason: null,
    at,
  });
  // « Publique » writes the first image's shared copy: through the service
  // too when its address is set.
  try {
    await owner.update({
      tenantId,
      userId,
      captureId,
      changes: { visibility: "public" },
    });
  } catch (caught) {
    return { publicError: caught, error: null, bytes: null, captureId };
  }
  await store.recordVariantCheck(tenantId, second.body.variant.id, {
    result: "sky",
    reason: null,
    at,
  });
  let error = null;
  try {
    await owner.setMainImage({
      tenantId,
      userId,
      captureId,
      imageId: second.body.variant.id,
    });
  } catch (caught) {
    error = caught;
  }
  const read = await captureStore().read(
    { tenantId, sha256: digest(jpegTwo), file: "shared" },
    {},
  );
  let bytes = null;
  if (read) {
    const chunks = [];
    for await (const chunk of read.stream) chunks.push(chunk);
    bytes = Buffer.concat(chunks);
  }
  return { publicError: null, error, bytes, captureId };
}

function remoteMode(client) {
  process.env.ASTRO_PORTAL_HEAVY_WORK_URL = "http://worker.test";
  setHeavyWorkRemoteForTests(client);
}
test.afterEach(() => {
  delete process.env.ASTRO_PORTAL_HEAVY_WORK_URL;
  setHeavyWorkRemoteForTests(null);
});

const ready = (meta) => ({
  status: "ready",
  bytes: Buffer.alloc(0),
  contentType: "application/json",
  meta,
});

test("the shared copy asked of the service has the bytes of the one written here", async () => {
  let local;
  await withSpace(profile(), async (context) => {
    local = await publish(context);
  });
  assert.equal(local.error, null);
  assert.ok(local.bytes?.length > 0);
  const calls = [];
  remoteMode(async (kind, payload, options) => {
    calls.push({ kind, payload, options });
    return ready((await handleSharedCopy(payload)).meta);
  });
  let remote;
  await withSpace(profile(), async (context) => {
    remote = await publish(context);
  });
  assert.equal(remote.publicError, null);
  assert.equal(remote.error, null);
  // « Publique » (the first image), then the main image (the second).
  assert.deepEqual(
    calls.map((call) => [call.kind, call.payload.sha256]),
    [
      ["shared-copy", digest(jpeg)],
      ["shared-copy", digest(jpegTwo)],
    ],
  );
  assert.ok(
    calls.every((call) => call.options.deadlineMs >= 60_000),
    "a long wait",
  );
  assert.deepEqual(remote.bytes, local.bytes);
});

test("a busy service is asked again: the copy still comes, never refused", async () => {
  let calls = 0;
  remoteMode(async (_kind, payload) => {
    calls += 1;
    if (calls === 1) return { status: "busy", retryAfterSeconds: 1 };
    if (calls === 2) throw new HeavyWorkBusyError("wait_exceeded", 1);
    return ready((await handleSharedCopy(payload)).meta);
  });
  await withSpace(profile(), async (context) => {
    const { publicError, error, bytes } = await publish(context);
    assert.equal(publicError, null);
    assert.equal(error, null);
    assert.ok(bytes?.length > 0);
  });
  // Busy, silent, then written for « Publique »; written for the main image.
  assert.equal(calls, 4);
});

test("a service that stays silent leaves the capture private, with the copy's own refusal", async () => {
  let calls = 0;
  remoteMode(async () => {
    calls += 1;
    throw new HeavyWorkBusyError("wait_exceeded", 1);
  });
  await withSpace(profile(), async (context) => {
    const { publicError, bytes, captureId } = await publish(context);
    // « Publique » is refused: the capture stays private.
    assert.ok(publicError instanceof OwnerCaptureError);
    assert.equal(publicError.code, "shared_copy_failed");
    assert.equal(publicError.status, 503);
    assert.equal(bytes, null);
    assert.equal(calls, 4, "a bounded number of tries");
    const kept = await context.store.getCaptureById(
      context.space.tenantId,
      captureId,
    );
    assert.notEqual(kept.visibility, "public");
  });
});

test("a file that is no image is refused as before when the service says so", async () => {
  remoteMode(async () => ready({ outcome: "not_showable" }));
  await withSpace(profile(), async (context) => {
    const { publicError } = await publish(context);
    assert.equal(publicError?.code, "not_showable");
    assert.equal(publicError?.status, 409);
  });
});

test("the preview of a private gallery asks the service for its shared copy", async () => {
  const calls = [];
  remoteMode(async (kind, payload) => {
    calls.push({ kind, sha256: payload.sha256 });
    return ready((await handleSharedCopy(payload)).meta);
  });
  await withSpace(profile(), async ({ owner, space, send }) => {
    const first = await send(jpeg, { targetIds: ["m31"] }, WEB);
    const media = await owner.media({
      tenantId: space.tenantId,
      captureId: first.body.capture.id,
      variant: "preview",
    });
    assert.equal(media?.file, "shared");
    assert.deepEqual(calls, [{ kind: "shared-copy", sha256: digest(jpeg) }]);
  });
});

test("a capture store given to the service is written here, never asked of the service", async () => {
  const calls = [];
  remoteMode(async (kind) => {
    calls.push(kind);
    throw new Error("the service is not to be asked");
  });
  await withSpace(profile(), async ({ driver, space, send }) => {
    const first = await send(jpeg, { targetIds: ["m31"] }, WEB);
    const owner = await createOwnerCaptureService({
      driver,
      dialect: "sqlite",
      capabilities: profile(),
      captureStore: captureStore(),
    });
    const media = await owner.media({
      tenantId: space.tenantId,
      captureId: first.body.capture.id,
      variant: "preview",
    });
    assert.equal(media?.file, "shared");
    assert.deepEqual(calls, []);
  });
});
