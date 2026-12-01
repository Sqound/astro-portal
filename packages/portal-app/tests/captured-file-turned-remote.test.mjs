import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";

// A turned derived image is kept on disk once made, and made by the
// heavy-work service when its address is set: the same bytes either way, the
// same `503 service_starting` when it cannot be had.

const directory = await mkdtemp(join(tmpdir(), "astro-turned-remote-"));
process.env.ASTRO_PORTAL_CAPTURES_DIR = join(directory, "captures");
const { capturedFileResponse } = await import("../dist/lib/media.server.js");
const { captureStore } = await import("portal/uploads/capture-store.js");
const { HeavyWorkBusyError } = await import("portal/heavy-work/gate.js");
const { handleRotatedImage, setHeavyWorkRemoteForTests } =
  await import("portal/heavy-work/kinds-media.js");

test.afterEach(() => {
  delete process.env.ASTRO_PORTAL_HEAVY_WORK_URL;
  setHeavyWorkRemoteForTests(null);
});
test.after(() => rm(directory, { recursive: true, force: true }));

const tenantId = "space-synthetic";
const portrait = await sharp({
  create: {
    width: 60,
    height: 100,
    channels: 3,
    background: { r: 0, g: 0, b: 255 },
    noise: { type: "gaussian", mean: 128, sigma: 20 },
  },
})
  .jpeg({ quality: 95 })
  .toBuffer();
const sha256 = createHash("sha256").update(portrait).digest("hex");
const request = new Request("http://127.0.0.1:9304/media");
const headers = { "Content-Type": "image/jpeg" };
let folder = 0;

async function put(file) {
  const reference = { tenantId, sha256, file };
  await captureStore({}).put(reference, (path) => writeFile(path, portrait));
  return reference;
}
/** A fresh folder of kept images for each case. */
function freshFolder() {
  folder += 1;
  const path = join(directory, `turned-${folder}`);
  process.env.ASTRO_PORTAL_TURNED_IMAGES_DIR = path;
  return path;
}
const turned = (reference, turn = 90) =>
  capturedFileResponse(reference, headers, request, undefined, { turn });
const bytesOf = async (response) => Buffer.from(await response.arrayBuffer());
const kept = (path) => readdir(path).catch(() => []);

for (const file of ["shared", "thumbnail"])
  test(`a turned ${file} has the same bytes made here or by the service, and is kept`, async () => {
    const reference = await put(file);
    const localFolder = freshFolder();
    const local = await turned(reference);
    assert.equal(local.status, 200);
    const localBytes = await bytesOf(local);
    // WebP for a thumbnail, JPEG for a shared copy (the caller's own
    // `Content-Type` header, when it gives one, is kept as it always was).
    assert.equal(
      localBytes.subarray(0, file === "thumbnail" ? 4 : 3).toString("latin1"),
      file === "thumbnail" ? "RIFF" : "\xff\xd8\xff",
    );
    assert.equal((await kept(localFolder)).length, 1, "kept once made");

    const remoteFolder = freshFolder();
    const calls = [];
    process.env.ASTRO_PORTAL_HEAVY_WORK_URL = "http://worker.test";
    setHeavyWorkRemoteForTests(async (kind, payload, options) => {
      calls.push({ kind, payload, options });
      return {
        status: "ready",
        ...(await handleRotatedImage(payload)),
      };
    });
    const remote = await turned(reference);
    assert.equal(remote.status, 200);
    assert.deepEqual(await bytesOf(remote), localBytes);
    assert.equal(
      remote.headers.get("content-type"),
      local.headers.get("content-type"),
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "rotated-image");
    assert.deepEqual(calls[0].payload, { tenantId, sha256, file, turn: 90 });
    assert.equal((await kept(remoteFolder)).length, 1);

    // Kept: the next ask is served from the disk, nobody is asked.
    const again = await turned(reference);
    assert.deepEqual(await bytesOf(again), localBytes);
    assert.equal(calls.length, 1);
    // Another turn is another image.
    const other = await turned(reference, 180);
    assert.equal(other.status, 200);
    assert.equal(calls.length, 2);
    assert.equal((await kept(remoteFolder)).length, 2);
  });

test("a kept turned image is served without decoding when the service is mute", async () => {
  const reference = await put("shared");
  freshFolder();
  const first = await turned(reference);
  const bytes = await bytesOf(first);
  process.env.ASTRO_PORTAL_HEAVY_WORK_URL = "http://worker.test";
  setHeavyWorkRemoteForTests(async () => {
    throw new HeavyWorkBusyError("wait_exceeded", 9);
  });
  const served = await turned(reference);
  assert.equal(served.status, 200);
  assert.deepEqual(await bytesOf(served), bytes);
});

test("a service that refuses or stays mute answers 503 service_starting with Retry-After and retryAt, nothing kept", async () => {
  const reference = await put("shared");
  const path = freshFolder();
  process.env.ASTRO_PORTAL_HEAVY_WORK_URL = "http://worker.test";
  for (const client of [
    async () => ({ status: "busy", retryAfterSeconds: 7 }),
    async () => ({ status: "pending", retryAfterSeconds: 7 }),
    async () => ({ status: "unavailable", retryAfterSeconds: 7 }),
    async () => {
      throw new HeavyWorkBusyError("wait_exceeded", 7);
    },
  ]) {
    setHeavyWorkRemoteForTests(client);
    const response = await turned(reference);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "7");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.error.code, "service_starting");
    assert.ok(Date.parse(body.retryAt) > Date.now());
  }
  assert.deepEqual(await kept(path), []);
});

test("a file the service does not find is served as stored, as when it is not found here", async () => {
  const reference = { tenantId, sha256: "0".repeat(64), file: "shared" };
  freshFolder();
  process.env.ASTRO_PORTAL_HEAVY_WORK_URL = "http://worker.test";
  setHeavyWorkRemoteForTests(async (_kind, payload) => ({
    status: "ready",
    ...(await handleRotatedImage(payload)),
  }));
  const response = await turned(reference);
  assert.equal(response.status, 404);
});

test("the kept images stay under their limit, the oldest going first", async () => {
  const reference = await put("shared");
  const path = freshFolder();
  process.env.ASTRO_PORTAL_TURNED_IMAGES_MAX_BYTES = "1";
  try {
    await turned(reference, 90);
    // The first write prunes beyond the limit: nothing older than itself is
    // left, only the image just written may remain.
    assert.ok((await kept(path)).length <= 1);
  } finally {
    delete process.env.ASTRO_PORTAL_TURNED_IMAGES_MAX_BYTES;
  }
});
