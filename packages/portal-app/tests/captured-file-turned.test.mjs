import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";

// CAPTURES-PORTAL-02: a derived file (thumbnail, shared copy) of a capture its
// owner turned is served turned by quarter turns; the original never is.

const directory = await mkdtemp(join(tmpdir(), "astro-captured-turned-"));
process.env.ASTRO_PORTAL_CAPTURES_DIR = directory;
process.env.ASTRO_PORTAL_TURNED_IMAGES_DIR = join(directory, "turned");
const { capturedFileResponse } = await import("../dist/lib/media.server.js");
const { captureStore } = await import("portal/uploads/capture-store.js");

test.after(() => rm(directory, { recursive: true, force: true }));

const tenantId = "space-synthetic";
// A portrait image (60 × 100) whose top-left corner is red, the rest blue.
const portrait = await sharp({
  create: { width: 60, height: 100, channels: 3, background: "#0000ff" },
})
  .composite([
    {
      input: {
        create: { width: 20, height: 20, channels: 3, background: "#ff0000" },
      },
      left: 0,
      top: 0,
    },
  ])
  .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
  .toBuffer();
const sha256 = createHash("sha256").update(portrait).digest("hex");

async function put(file) {
  const store = captureStore({});
  if (file === "original") {
    if (!(await store.stat({ tenantId, sha256, file }))) {
      const sink = store.sink({ tenantId, sha256, maxBytes: 1_000_000 });
      await sink.write(portrait);
      await sink.finish();
    }
  } else
    await store.put({ tenantId, sha256, file }, (path) =>
      writeFile(path, portrait),
    );
  return { tenantId, sha256, file };
}
const headers = { "Content-Type": "image/jpeg" };
const request = new Request("http://127.0.0.1:9304/media");

async function sizeOf(response) {
  const meta = await sharp(
    Buffer.from(await response.arrayBuffer()),
  ).metadata();
  return [meta.width, meta.height];
}

test("a quarter turn swaps the sides of the shared copy, 180 keeps them, 0 serves the file as it is", async () => {
  const reference = await put("shared");
  const none = await capturedFileResponse(reference, headers, request);
  assert.deepEqual(await sizeOf(none), [60, 100]);
  for (const [turn, expected] of [
    [90, [100, 60]],
    [180, [60, 100]],
    [270, [100, 60]],
  ]) {
    const response = await capturedFileResponse(
      reference,
      headers,
      request,
      undefined,
      { turn },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(await sizeOf(response), expected, `turn ${turn}`);
  }
});

test("90 degrees is clockwise: the top-left corner goes to the top-right", async () => {
  const reference = await put("shared");
  const response = await capturedFileResponse(
    reference,
    headers,
    request,
    undefined,
    { turn: 90 },
  );
  const { data, info } = await sharp(Buffer.from(await response.arrayBuffer()))
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixel = (x, y) => [
    ...data.subarray((y * info.width + x) * 3).subarray(0, 3),
  ];
  const topRight = pixel(info.width - 5, 5);
  const topLeft = pixel(5, 5);
  assert.ok(topRight[0] > 200 && topRight[2] < 60, "red at the top right");
  assert.ok(topLeft[2] > 200 && topLeft[0] < 60, "blue at the top left");
});

test("the original is never turned: same bytes whatever the turn asked", async () => {
  const reference = await put("original");
  const response = await capturedFileResponse(
    reference,
    { "Content-Type": "image/jpeg" },
    request,
    undefined,
    { turn: 90 },
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
});

test("a turned copy the gate of heavy work has no room for answers 503 with Retry-After, the client keeping its file", async () => {
  const { heavyWorkGate, resetHeavyWorkGate } =
    await import("portal/heavy-work/gate.js");
  const previous = {
    slots: process.env.ASTRO_PORTAL_HEAVY_WORK_SLOTS,
    queue: process.env.ASTRO_PORTAL_HEAVY_WORK_QUEUE,
  };
  process.env.ASTRO_PORTAL_HEAVY_WORK_SLOTS = "1";
  process.env.ASTRO_PORTAL_HEAVY_WORK_QUEUE = "0";
  resetHeavyWorkGate();
  let release;
  const holding = heavyWorkGate().run(
    "sky-cutout",
    () => new Promise((resolve) => (release = resolve)),
  );
  try {
    const reference = await put("shared");
    const response = await capturedFileResponse(
      reference,
      headers,
      request,
      undefined,
      { turn: 90 },
    );
    assert.equal(response.status, 503);
    assert.ok(Number(response.headers.get("retry-after")) >= 1);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.error.code, "service_starting");
    assert.ok(Date.parse(body.retryAt) > Date.now());
    // The place given back, the same request is turned again.
    release();
    await holding;
    const turned = await capturedFileResponse(
      reference,
      headers,
      request,
      undefined,
      { turn: 90 },
    );
    assert.equal(turned.status, 200);
    assert.deepEqual(await sizeOf(turned), [100, 60]);
  } finally {
    release?.();
    for (const [name, value] of [
      ["ASTRO_PORTAL_HEAVY_WORK_SLOTS", previous.slots],
      ["ASTRO_PORTAL_HEAVY_WORK_QUEUE", previous.queue],
    ])
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    resetHeavyWorkGate();
  }
});
