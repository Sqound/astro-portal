import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";

import {
  cutoutOrder,
  hipsCutout,
  hipsTilePath,
  hipsTilePixel,
} from "../src/target-field-image/cutout.js";
import {
  readFitsImage,
  stretchPlateToGrey,
} from "../src/target-field-image/fits.js";
import {
  createTargetFieldImageService,
  targetFieldImageFallbackMarker,
  targetFieldImageFolder,
} from "../src/target-field-image/service.js";
import { createSkyTileMirror } from "../src/sky-tiles/mirror.js";
import { hips2fitsToneCurves } from "../src/target-field-image/tone.js";

import { createFakeHipsUpstream } from "./helpers/fake-hips-upstream.mjs";

// The field image the portal cuts from its own tiles, processes and keeps.

// NESTED HEALPix tiles and in-tile pixels, computed by an independent
// cutter, whose
// cutouts correlate at 0.90-0.99 with the portal's hips2fits thumbnails:
// [order, z, phi, tile, row, column].
const healpixVectors = [
  [3, 0.3, 0.1, 310, 158, 148],
  [3, -0.5, 2.0, 621, 95, 416],
  [3, 0.9, 4.0, 182, 6, 309],
  [3, -0.95, 5.5, 707, 283, 278],
  [3, 0.66, 1.2, 22, 36, 434],
  [3, 0.0, 0.0, 282, 0, 511],
  [3, 0.999, 3.3, 191, 310, 489],
  [3, -0.2, 6.2, 270, 192, 114],
  [7, 0.3, 0.1, 79408, 485, 333],
];

test("the tile and pixel of a direction are HiPS's own", () => {
  for (const [order, z, phi, pix, row, column] of healpixVectors)
    assert.deepEqual(hipsTilePixel(order, z, phi), { pix, row, column });
  assert.equal(hipsTilePath(7, 79408), "Norder7/Dir70000/Npix79408.jpg");
});

test("the order's pixels are at least as fine as the cutout's", () => {
  assert.equal(cutoutOrder(0.91, 512), 7);
  assert.equal(cutoutOrder(0.1, 512), 9);
  assert.equal(cutoutOrder(5.1, 512), 4);
  assert.equal(cutoutOrder(60, 512), 3);
});

test("a cutout reads every tile it covers, and nothing without tiles", async () => {
  const asked = [];
  const rgb = await hipsCutout({
    raDegrees: 0.8973,
    decDegrees: 67.1616,
    fieldDegrees: 0.91,
    size: 16,
    loadTile: async (order, pix) => {
      asked.push(`${order}/${pix}`);
      return new Uint8Array(512 * 512 * 3).fill(100);
    },
  });
  assert.equal(rgb.length, 16 * 16 * 3);
  assert.ok(rgb.every((value) => value === 100));
  assert.ok(
    asked.length >= 1 &&
      asked.every((key) => key.startsWith(`${cutoutOrder(0.91, 16)}/`)),
  );
  assert.equal(
    await hipsCutout({
      raDegrees: 10,
      decDegrees: 40,
      fieldDegrees: 1,
      size: 8,
      loadTile: async () => null,
    }),
    null,
  );
});

const noSleep = () => Promise.resolve();

/** A tile with a gradient, so a wrong pixel is seen (a JPEG of 512 px). */
async function gradientTile() {
  const raw = Buffer.alloc(512 * 512 * 3);
  for (let row = 0; row < 512; row += 1)
    for (let column = 0; column < 512; column += 1) {
      const at = (row * 512 + column) * 3;
      raw[at] = (column / 2) % 256;
      raw[at + 1] = (row / 2 + column / 4) % 256;
      raw[at + 2] = 40 + ((row + column) % 120);
    }
  return sharp(raw, { raw: { width: 512, height: 512, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

function surveyFor(roots) {
  return {
    id: "dss-colour",
    hipsId: "TEST/dss-colour",
    format: "jpg",
    tileWidth: 512,
    maxOrder: 9,
    frame: "equatorial",
    upstreamRoot: roots[0],
    upstreamRoots: roots,
  };
}

function answer(bytes, status = 200) {
  return new Response(bytes, {
    status,
    headers: { "content-type": bytes ? "image/jpeg" : "text/plain" },
  });
}

const request = {
  targetId: "openngc-ngc7822",
  raDegrees: 0.8973,
  decDegrees: 67.1616,
  fieldDegrees: 0.91,
};

/**
 * Runs `run` with a service whose tiles come from a local fake upstream
 * (`tileBody`: `(path) => Buffer | null`), whose `fetch` (SkyView's alone)
 * is `fetch`, and with every request of the process recorded: the fake
 * upstream is the only host that may be reached.
 */
async function withService(
  run,
  { tileBody, fetch, service: options, latencyMs = 0 } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "target-field-image-"));
  const upstream = await createFakeHipsUpstream({
    latencyMs,
    tileBody: tileBody ?? (() => null),
  });
  const skyView = [];
  const hosts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    hosts.push(new URL(String(url)).host);
    return realFetch(url, init);
  };
  const mirror = createSkyTileMirror({
    directory: join(directory, "mirror"),
    sleepImpl: noSleep,
    upstreamConnectTimeoutMs: 500,
    upstreamTimeoutMs: 3000,
  });
  let time = 1_000_000;
  const service = createTargetFieldImageService({
    directory: join(directory, "images"),
    mirror,
    surveys: { "dss-colour": surveyFor([upstream.url]) },
    fetch: async (url) => {
      hosts.push(new URL(String(url)).host);
      skyView.push(String(url));
      if (!fetch) throw new Error("no network in this test");
      return fetch(url);
    },
    now: () => time,
    timeoutMs: 1000,
    ...options,
  });
  try {
    await run(service, join(directory, "images"), {
      advance: (milliseconds) => (time += milliseconds),
      upstream,
      skyView,
      hosts,
      mirror,
    });
  } finally {
    globalThis.fetch = realFetch;
    await mirror.idle?.();
    await upstream.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  }
}

const localHost = /^127\.0\.0\.1:\d+$/;

test("the field is cut from our tiles, processed like the thumbnails, kept on disk, and no third-party host is ever asked", async () => {
  const tile = await gradientTile();
  await withService(
    async (service, directory, { upstream, hosts }) => {
      const first = await service.ensure(request);
      assert.equal(first.status, "ready");
      assert.equal(first.source, "survey");
      assert.match(first.etag, /^"[0-9a-f]{20}"$/);
      const { info } = await sharp(first.bytes)
        .raw()
        .toBuffer({ resolveWithObject: true });
      assert.equal(info.width, 512);
      assert.equal((await sharp(first.bytes).metadata()).channels, 1);
      assert.ok(upstream.requests.length >= 1);
      assert.ok(
        upstream.requests.every((asked) => asked.path.startsWith("/Norder7/")),
      );
      assert.ok(hosts.length > 0);
      assert.ok(
        hosts.every((host) => localHost.test(host)),
        hosts.join(", "),
      );
      const asked = upstream.requests.length;
      const second = await service.ensure(request);
      assert.equal(second.etag, first.etag);
      assert.equal(upstream.requests.length, asked, "read from the disk");
      assert.deepEqual(await readdir(directory), ["openngc-ngc7822"]);
      assert.deepEqual(await readdir(join(directory, "openngc-ngc7822")), [
        "0.91.jpg",
      ]);
    },
    { tileBody: () => tile },
  );
});

test("the service's source names no host of the survey's origin", async () => {
  for (const file of [
    "../src/target-field-image/service.js",
    "../src/target-field-image/cutout.js",
  ]) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /unistra\.fr|hips2fits\?|alasky|irsa\.ipac|esac\.esa/,
    );
  }
});

// What the field image was before it was cut by the portal alone: the same
// cutout of the same tiles, the same tone curves, the same preview line.
// The image made from the mirror's tiles must be that image, pixel for pixel.
test("the image cut from our tiles is, pixel for pixel, the one the tiles' own cut gave", async () => {
  const tile = await gradientTile();
  const decoded = await sharp(tile)
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer();
  const luma = [0.2126, 0.7152, 0.0722];
  const fields = [
    { raDegrees: 0.8973, decDegrees: 67.1616, fieldDegrees: 0.91 },
    { raDegrees: 314.12, decDegrees: 30.99, fieldDegrees: 1.38 },
    { raDegrees: 83.8, decDegrees: -5.4, fieldDegrees: 5.1 },
  ];
  await withService(
    async (service) => {
      for (const field of fields) {
        const rgb = await hipsCutout({
          ...field,
          size: 512,
          order: cutoutOrder(field.fieldDegrees, 512),
          loadTile: async () => decoded,
        });
        for (let index = 0; index < rgb.length; index += 1)
          rgb[index] = Math.round(hips2fitsToneCurves[index % 3][rgb[index]]);
        const expected = await sharp(Buffer.from(rgb), {
          raw: { width: 512, height: 512, channels: 3 },
        })
          .recomb([luma, luma, luma])
          .extractChannel(0)
          .linear(0.4927, 19.65)
          .toColourspace("b-w")
          .jpeg({ quality: 88 })
          .toBuffer();
        const made = await service.ensure({
          targetId: `field-${field.fieldDegrees}`,
          ...field,
        });
        assert.equal(made.status, "ready");
        const a = await sharp(expected).raw().toBuffer();
        const b = await sharp(made.bytes).raw().toBuffer();
        assert.equal(a.length, b.length);
        let sum = 0;
        let largest = 0;
        for (let index = 0; index < a.length; index += 1) {
          const gap = Math.abs(a[index] - b[index]);
          sum += gap;
          largest = Math.max(largest, gap);
        }
        assert.equal(
          largest,
          0,
          `largest gap ${largest} at ${field.fieldDegrees}`,
        );
        assert.equal(sum / a.length, 0);
      }
    },
    { tileBody: () => tile },
  );
});

test("with a tile missing the field is not kept: a client that takes it gets it marked, the others nothing", async () => {
  const tile = await gradientTile();
  const centre = hipsTilePixel(
    7,
    Math.sin((request.decDegrees * Math.PI) / 180),
    (request.raDegrees * Math.PI) / 180,
  ).pix;
  await withService(
    async (service, directory, { upstream }) => {
      const strict = await service.ensure(request);
      assert.equal(strict.status, "unavailable");
      const result = await service.ensure({ ...request, allowFallback: true });
      assert.equal(result.status, "ready");
      assert.equal(result.source, "partial");
      assert.ok(
        result.bytes.includes(Buffer.from(targetFieldImageFallbackMarker)),
      );
      assert.ok(
        upstream.requests.some((asked) => asked.path.includes(`Npix${centre}`)),
      );
      await assert.rejects(readdir(join(directory, "openngc-ngc7822")));
    },
    {
      tileBody: (path) => (path.includes(`Npix${centre}.`) ? null : tile),
    },
  );
});

test("a field nobody could cut is unavailable, and not asked again at once", async () => {
  await withService(async (service, directory, { upstream, advance }) => {
    const result = await service.ensure(request);
    assert.equal(result.status, "unavailable");
    assert.equal(result.retryAfterSeconds, 60);
    const asked = upstream.requests.length;
    assert.equal((await service.ensure(request)).status, "unavailable");
    assert.equal(upstream.requests.length, asked);
    advance(61_000);
    await service.ensure(request);
    assert.ok(upstream.requests.length >= asked);
    assert.deepEqual(await readdir(directory).catch(() => []), []);
  });
});

test("a target's folder is its id, made safe", () => {
  assert.equal(targetFieldImageFolder("openngc-ngc7822"), "openngc-ngc7822");
  assert.match(targetFieldImageFolder("Sh2 155:A"), /^sh2_155_a-[0-9a-f]{10}$/);
  assert.match(targetFieldImageFolder(".."), /^_+-[0-9a-f]{10}$/);
});

// ------------------------------------------------- outages and last recourse

/** A FITS file of `width` x `height` float pixels, `valueAt(column, row)`
 * with row 0 at the top (FITS stores the bottom row first). */
function fits(width, height, valueAt, { bitpix = -32, bzero = 0 } = {}) {
  const cards = [
    "SIMPLE  =                    T",
    `BITPIX  = ${String(bitpix).padStart(20)}`,
    "NAXIS   =                    2",
    `NAXIS1  = ${String(width).padStart(20)}`,
    `NAXIS2  = ${String(height).padStart(20)}`,
    ...(bzero ? [`BZERO   = ${String(bzero).padStart(20)} / offset`] : []),
    "END",
  ].map((card) => card.padEnd(80));
  const header = Buffer.from(
    cards.join("").padEnd(Math.ceil(cards.length / 36) * 2880),
    "latin1",
  );
  const size = Math.abs(bitpix) / 8;
  const data = Buffer.alloc(Math.ceil((width * height * size) / 2880) * 2880);
  for (let row = 0; row < height; row += 1)
    for (let column = 0; column < width; column += 1) {
      const offset = ((height - 1 - row) * width + column) * size;
      const value = valueAt(column, row);
      if (bitpix === -32) data.writeFloatBE(value, offset);
      else data.writeInt16BE(value - bzero, offset);
    }
  return Buffer.concat([header, data]);
}

test("a FITS image is read top row first, scaled, and refused when it is not one", () => {
  const image = readFitsImage(fits(3, 2, (column, row) => row * 10 + column));
  assert.equal(image.width, 3);
  assert.equal(image.height, 2);
  assert.deepEqual([...image.values], [0, 1, 2, 10, 11, 12]);
  const scaled = readFitsImage(
    fits(2, 1, (column) => 40000 + column, { bitpix: 16, bzero: 32768 }),
  );
  assert.deepEqual([...scaled.values], [40000, 40001]);
  assert.equal(readFitsImage(Buffer.from("not a fits file")), null);
  assert.equal(readFitsImage(fits(3, 2, () => 1).subarray(0, 2890)), null);
});

test("a plate is stretched with its sky dark and a saturated field white", () => {
  const sky = stretchPlateToGrey({
    values: Float32Array.from({ length: 100 }, (_, index) =>
      index === 99 ? 25000 : 5000,
    ),
  });
  assert.equal(sky[0], 28);
  assert.equal(sky[99], 255);
  // The core of a bright nebula: every pixel near the plate's saturation.
  const core = stretchPlateToGrey({
    values: Float32Array.from(
      { length: 100 },
      (_, index) => 19000 + index * 25,
    ),
  });
  assert.ok(
    core.every((level) => level > 220),
    "no noise stretched to the full range",
  );
  assert.equal(stretchPlateToGrey({ values: new Float32Array(4) }), null);
});

test("a cut that takes too long answers within the deadline and is kept for the next request", async () => {
  const tile = await gradientTile();
  await withService(
    async (service, directory) => {
      const started = Date.now();
      const first = await service.ensure(request);
      assert.equal(first.status, "unavailable");
      assert.equal(first.retryAfterSeconds, 30);
      assert.ok(Date.now() - started < 2000);
      for (let tries = 0; tries < 200; tries += 1) {
        if (
          (await readdir(directory).catch(() => [])).includes("openngc-ngc7822")
        )
          break;
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
      const second = await service.ensure(request);
      assert.equal(second.status, "ready");
      assert.equal(second.source, "survey");
    },
    {
      tileBody: () => tile,
      latencyMs: 400,
      service: { deadlineMs: 50 },
    },
  );
});

const plate = fits(512, 512, (column, row) =>
  Math.hypot(column - 256, row - 256) < 20
    ? 24000
    : 5000 + ((column * row) % 7),
);

function plateAnswer() {
  return new Response(plate, {
    headers: { "content-type": "image/fits" },
  });
}

test("with none of our tiles there, a client that takes it gets SkyView's red plates, marked and never kept as the field's image", async () => {
  await withService(
    async (service, directory, { skyView }) => {
      const strict = await service.ensure(request);
      assert.equal(strict.status, "unavailable");
      assert.equal(skyView.length, 0);

      const result = await service.ensure({
        ...request,
        fieldDegrees: 1,
        allowFallback: true,
      });
      assert.equal(result.status, "ready");
      assert.equal(result.source, "fallback");
      const asked = new URL(skyView[0]);
      assert.equal(asked.host, "skyview.gsfc.nasa.gov");
      assert.equal(asked.searchParams.get("Survey"), "DSS2 Red");
      assert.equal(asked.searchParams.get("Position"), "0.8973,67.1616");
      assert.equal(asked.searchParams.get("Size"), "1");
      assert.equal(asked.searchParams.get("Return"), "FITS");
      assert.ok(
        result.bytes.includes(Buffer.from(targetFieldImageFallbackMarker)),
      );
      const metadata = await sharp(result.bytes).metadata();
      assert.equal(metadata.width, 512);
      assert.equal(metadata.channels, 1);
      assert.deepEqual(await readdir(join(directory, "openngc-ngc7822")), [
        "1.fallback.jpg",
      ]);
    },
    { fetch: async () => plateAnswer() },
  );
});

test("a fallback is served again for a day, and our own cut replaces it as soon as the tiles are there", async () => {
  const tile = await gradientTile();
  let tilesBack = false;
  await withService(
    async (service, directory, { skyView, advance }) => {
      const wanted = { ...request, allowFallback: true };
      const first = await service.ensure(wanted);
      assert.equal(first.source, "fallback");
      advance(2 * 60 * 60 * 1000);
      const second = await service.ensure(wanted);
      assert.equal(second.source, "fallback");
      assert.equal(second.etag, first.etag);
      assert.equal(
        skyView.length,
        1,
        "the kept fallback is served, SkyView not asked",
      );

      tilesBack = true;
      advance(10 * 60 * 1000);
      const third = await service.ensure(wanted);
      assert.equal(third.status, "ready");
      assert.equal(third.source, "survey");
      assert.ok(
        !third.bytes.includes(Buffer.from(targetFieldImageFallbackMarker)),
      );
      assert.deepEqual(await readdir(join(directory, "openngc-ngc7822")), [
        "0.91.jpg",
      ]);
    },
    {
      tileBody: () => (tilesBack ? tile : null),
      fetch: async () => plateAnswer(),
    },
  );
});

test("the fallback's wait is what is left of the deadline, whatever its fraction", async () => {
  await withService(
    async (service) => {
      const result = await service.ensure({ ...request, allowFallback: true });
      assert.equal(result.source, "fallback");
    },
    {
      fetch: async () => plateAnswer(),
      service: { timeoutMs: 60_000, deadlineMs: 25_000.5 },
    },
  );
});
