import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import sharp from "sharp";

import {
  createSkyCutoutService,
  parseSkyCutoutRequest,
  skyCutoutRelativePath,
  skyCutoutRequest,
  skyCutoutSize,
} from "portal/sky-cutout/service.js";
import { createSkyTileMirror } from "portal/sky-tiles/mirror.js";
import {
  cutoutPlaneSpan,
  hipsCutout,
  hipsTilePixel,
  hipsTileWidth,
} from "portal/target-field-image/cutout.js";

import {
  createFakeHipsUpstream,
  unreachableUpstreamUrl,
} from "./helpers/fake-hips-upstream.mjs";

// `GET /v1/sky-cutout`'s service: the cutout cut from the tile mirror's own
// tiles (served here by local fake upstreams, real JPEGs, never the CDS),
// its cache key, the partial and fallback cases.

const fastSleep = () => Promise.resolve();

async function solidTile(rgb, { grey = false } = {}) {
  const image = sharp({
    create: { width: 512, height: 512, channels: 3, background: rgb },
  });
  return (grey ? image.toColourspace("b-w") : image).jpeg().toBuffer();
}

function surveyFor(id, roots) {
  return {
    id,
    hipsId: `TEST/${id}`,
    format: "jpg",
    tileWidth: 512,
    maxOrder: 9,
    frame: "equatorial",
    upstreamRoot: roots[0],
    upstreamRoots: roots,
  };
}

async function harness({ colourRoots, redRoots, wideRoots, deadlineMs }) {
  const directory = await mkdtemp(join(tmpdir(), "astro-sky-cutout-"));
  const mirror = createSkyTileMirror({
    directory: join(directory, "tiles"),
    sleepImpl: fastSleep,
    upstreamConnectTimeoutMs: 200,
    upstreamTimeoutMs: 2000,
  });
  const surveys = {
    "dss-colour": surveyFor("dss-colour", colourRoots),
    "dss2-red": surveyFor("dss2-red", redRoots),
    "cta-fram-colour": {
      ...surveyFor("cta-fram-colour", wideRoots ?? redRoots),
      format: "png",
      maxOrder: 5,
    },
  };
  const service = createSkyCutoutService({
    directory: join(directory, "cutouts"),
    mirror,
    surveys,
    ...(deadlineMs ? { deadlineMs: () => deadlineMs } : {}),
  });
  return {
    service,
    directory,
    close: () =>
      rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50,
      }),
  };
}

async function pixelsOf(bytes) {
  const { data, info } = await sharp(bytes)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, info };
}

test("the request is validated and quantised to its cache key", () => {
  const request = skyCutoutRequest({
    surveyId: "dss-colour",
    raDegrees: 314.123456,
    decDegrees: 30.987654,
    fov: 1.38123,
  });
  // One pixel of 1.38° over 640 px is 0.0022°: the centre to 0.001°.
  assert.deepEqual(
    { ...request, digits: undefined },
    {
      surveyId: "dss-colour",
      raDegrees: 314.123,
      decDegrees: 30.988,
      fieldDegrees: 1.38,
      digits: undefined,
      size: 640,
      height: 640,
      projection: "tan",
      rotationDegrees: 0,
      format: "jpg",
    },
  );
  assert.equal(
    skyCutoutRelativePath(request),
    join("dss-colour", "1.38", "314.123_30.988.jpg"),
  );
  // 360 is 0; a tiny field keeps more digits.
  assert.equal(
    skyCutoutRequest({
      surveyId: "dss2-red",
      raDegrees: 360,
      decDegrees: 0,
      fov: 0.02,
    }).raDegrees,
    0,
  );
  assert.equal(
    skyCutoutRequest({
      surveyId: "dss2-red",
      raDegrees: 10.1234567,
      decDegrees: 0,
      fov: 0.02,
    }).raDegrees,
    10.12346,
  );
  for (const wrong of [
    { surveyId: "cta-fram", raDegrees: 1, decDegrees: 1, fov: 1 },
    { surveyId: "__proto__", raDegrees: 1, decDegrees: 1, fov: 1 },
    { surveyId: "dss-colour", raDegrees: -1, decDegrees: 1, fov: 1 },
    { surveyId: "dss-colour", raDegrees: 361, decDegrees: 1, fov: 1 },
    { surveyId: "dss-colour", raDegrees: 1, decDegrees: 91, fov: 1 },
    { surveyId: "dss-colour", raDegrees: 1, decDegrees: 1, fov: 0.01 },
    { surveyId: "dss-colour", raDegrees: 1, decDegrees: 1, fov: 151 },
    {
      surveyId: "dss-colour",
      raDegrees: 1,
      decDegrees: 1,
      fov: 181,
      projection: "stg",
    },
    { surveyId: "dss-colour", raDegrees: 1, decDegrees: 1, fov: 1, size: 8 },
    { surveyId: "dss-colour", raDegrees: 1, decDegrees: 1, fov: 1, size: 2000 },
    { surveyId: "dss-colour", raDegrees: 1, decDegrees: 1, fov: 1, size: 64.5 },
    {
      surveyId: "dss-colour",
      raDegrees: 1,
      decDegrees: 1,
      fov: 1,
      projection: "AIT",
    },
    {
      surveyId: "dss-colour",
      raDegrees: 1,
      decDegrees: 1,
      fov: 1,
      format: "fits",
    },
    {
      surveyId: "dss-colour",
      raDegrees: 1,
      decDegrees: 1,
      fov: 1,
      rotationDegrees: "abc",
    },
    { surveyId: "dss-colour", raDegrees: Number.NaN, decDegrees: 1, fov: 1 },
  ])
    assert.equal(skyCutoutRequest(wrong), null, JSON.stringify(wrong));
});

test("a complete cutout is the tiles' own pixels, kept on disk and served again without the upstream", async () => {
  const tile = await solidTile({ r: 200, g: 120, b: 40 });
  const upstream = await createFakeHipsUpstream({ tileBody: () => tile });
  const red = await createFakeHipsUpstream({ tileBody: () => tile });
  const { service, directory, close } = await harness({
    colourRoots: [upstream.url],
    redRoots: [red.url],
  });
  try {
    const request = skyCutoutRequest({
      surveyId: "dss-colour",
      raDegrees: 314.0,
      decDegrees: 30.7,
      fov: 1.38,
    });
    const first = await service.ensure(request);
    assert.equal(first.status, "ready");
    assert.equal(first.complete, true);
    assert.equal(first.surveyId, "dss-colour");
    assert.equal(first.fallback, false);
    assert.match(first.etag, /^"[0-9a-f]{20}"$/);
    const { data, info } = await pixelsOf(first.bytes);
    assert.equal(info.width, skyCutoutSize);
    assert.equal(info.height, skyCutoutSize);
    // No tone curve: the tile's colour, give or take the JPEG.
    const centre = (320 * skyCutoutSize + 320) * info.channels;
    assert.ok(Math.abs(data[centre] - 200) <= 6, `red ${data[centre]}`);
    assert.ok(Math.abs(data[centre + 1] - 120) <= 6);
    assert.ok(Math.abs(data[centre + 2] - 40) <= 6);
    const fetched = upstream.requestCount;
    assert.ok(fetched >= 1);
    // Kept: the second answer reads the disk, the upstream is not asked.
    const second = await service.ensure(request);
    assert.equal(second.complete, true);
    assert.equal(second.etag, first.etag);
    assert.equal(upstream.requestCount, fetched);
    // Kept once its write, which follows the answer, is done.
    await service.idle();
    const kept = await readdir(
      join(directory, "cutouts", "dss-colour", "1.38"),
    );
    assert.deepEqual(kept, ["314.000_30.700.jpg"]);
  } finally {
    await upstream.close();
    await red.close();
    await close();
  }
});

test("a grey dss2-red tile is cut like a colour one", async () => {
  const tile = await solidTile({ r: 90, g: 90, b: 90 }, { grey: true });
  const red = await createFakeHipsUpstream({ tileBody: () => tile });
  const { service, close } = await harness({
    colourRoots: [await unreachableUpstreamUrl()],
    redRoots: [red.url],
  });
  try {
    const result = await service.ensure(
      skyCutoutRequest({
        surveyId: "dss2-red",
        raDegrees: 83.8,
        decDegrees: -5.4,
        fov: 0.5,
      }),
    );
    assert.equal(result.status, "ready");
    assert.equal(result.surveyId, "dss2-red");
    assert.equal(result.complete, true);
    const { data } = await pixelsOf(result.bytes);
    assert.ok(Math.abs(data[0] - 90) <= 6);
  } finally {
    await red.close();
    await close();
  }
});

test("a cutout with a tile missing is served, said partial and never kept", async () => {
  const tile = await solidTile({ r: 30, g: 60, b: 90 });
  const request = skyCutoutRequest({
    surveyId: "dss-colour",
    raDegrees: 0.05,
    decDegrees: 0.05,
    fov: 2,
  });
  // The tile under the centre is missing (a 404 from the only root).
  const order = 6;
  const centre = hipsTilePixel(
    order,
    Math.sin((request.decDegrees * Math.PI) / 180),
    (request.raDegrees * Math.PI) / 180,
  ).pix;
  const upstream = await createFakeHipsUpstream({
    tileBody: (path) => (path.endsWith(`/Npix${centre}.jpg`) ? null : tile),
  });
  const { service, directory, close } = await harness({
    colourRoots: [upstream.url],
    redRoots: [upstream.url],
  });
  try {
    const result = await service.ensure(request);
    assert.equal(result.status, "ready");
    assert.equal(result.complete, false);
    await assert.rejects(readdir(join(directory, "cutouts", "dss-colour")));
  } finally {
    await upstream.close();
    await close();
  }
});

async function widePng(rgb) {
  return sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: { ...rgb, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

// The wide survey answers one tile only (the one under the centre), the
// stand-in's hosts `colourBody`: the picture was a lone tile on black.
async function loneTileHarness(colourBody) {
  const request = skyCutoutRequest({
    surveyId: "cta-fram-colour",
    raDegrees: 319.65,
    decDegrees: 62.58,
    fov: 34,
    projection: "stg",
  });
  const green = await widePng({ r: 20, g: 200, b: 40 });
  const wide = await createFakeHipsUpstream({
    tileBody: (path) => {
      const found = path.match(/Norder(\d+)\/Dir\d+\/Npix(\d+)\./);
      if (!found) return null;
      const centre = hipsTilePixel(
        Number(found[1]),
        Math.sin((request.decDegrees * Math.PI) / 180),
        (request.raDegrees * Math.PI) / 180,
      ).pix;
      return Number(found[2]) === centre ? green : null;
    },
  });
  const colour = await createFakeHipsUpstream({ tileBody: colourBody });
  const served = await harness({
    colourRoots: [colour.url],
    redRoots: [colour.url],
    wideRoots: [wide.url],
  });
  return {
    request,
    service: served.service,
    close: async () => {
      await served.close();
      await wide.close();
      await colour.close();
    },
  };
}

test("a wide cutout with one tile on black is cut whole from the stand-in survey, never served mixed", async () => {
  const red = await solidTile({ r: 200, g: 20, b: 20 });
  const served = await loneTileHarness(() => red);
  try {
    const result = await served.service.ensure(served.request);
    assert.equal(result.status, "ready");
    assert.equal(result.complete, true);
    assert.equal(result.surveyId, "dss-colour");
    assert.equal(result.fallback, true);
    const { data, info } = await pixelsOf(result.bytes);
    // Every corner is the stand-in's, none is black.
    for (const [x, y] of [
      [2, 2],
      [info.width - 3, 2],
      [2, info.height - 3],
      [info.width - 3, info.height - 3],
    ]) {
      const at = (y * info.width + x) * info.channels;
      assert.ok(data[at] > 150, `corner ${x},${y}: ${data[at]}`);
    }
  } finally {
    await served.close();
  }
});

test("a cutout with too few tiles read, and no whole stand-in, answers unavailable instead of a lone tile on black", async () => {
  const served = await loneTileHarness(() => null);
  try {
    const result = await served.service.ensure(served.request);
    assert.equal(result.status, "unavailable");
    assert.ok(result.retryAfterSeconds > 0);
  } finally {
    await served.close();
  }
});

test("dss2-red with no tile at all falls back on dss-colour and says so", async () => {
  const tile = await solidTile({ r: 10, g: 20, b: 30 });
  const colour = await createFakeHipsUpstream({ tileBody: () => tile });
  const { service, close } = await harness({
    colourRoots: [colour.url],
    redRoots: [await unreachableUpstreamUrl(), await unreachableUpstreamUrl()],
  });
  try {
    const result = await service.ensure(
      skyCutoutRequest({
        surveyId: "dss2-red",
        raDegrees: 10.68,
        decDegrees: 41.27,
        fov: 1.1,
      }),
    );
    assert.equal(result.status, "ready");
    assert.equal(result.surveyId, "dss-colour");
    assert.equal(result.fallback, true);
    assert.equal(result.complete, true);
  } finally {
    await colour.close();
    await close();
  }
});

test("no tile from any root answers unavailable with a delay", async () => {
  const { service, close } = await harness({
    colourRoots: [await unreachableUpstreamUrl()],
    redRoots: [await unreachableUpstreamUrl()],
  });
  try {
    const result = await service.ensure(
      skyCutoutRequest({
        surveyId: "dss2-red",
        raDegrees: 10.68,
        decDegrees: 41.27,
        fov: 1.1,
      }),
    );
    assert.equal(result.status, "unavailable");
    assert.ok(result.retryAfterSeconds > 0);
  } finally {
    await close();
  }
});

test("size, projection, rotation and format are read, defaulted, and named in the cache file", () => {
  const plain = skyCutoutRequest({
    surveyId: "dss-colour",
    raDegrees: 10,
    decDegrees: 20,
    fov: 1,
  });
  assert.deepEqual(
    [plain.size, plain.projection, plain.rotationDegrees, plain.format],
    [640, "tan", 0, "jpg"],
  );
  // The 640 px TAN JPEG keeps the name every cutout on disk already has.
  assert.equal(
    skyCutoutRelativePath(plain),
    join("dss-colour", "1", "10.000_20.000.jpg"),
  );
  const wide = skyCutoutRequest({
    surveyId: "cta-fram-colour",
    raDegrees: 83.5,
    decDegrees: 5,
    fov: 170,
    size: 256,
    projection: "STG",
    rotationDegrees: -30.04,
    format: "PNG",
  });
  assert.deepEqual(
    [wide.size, wide.projection, wide.rotationDegrees, wide.format],
    [256, "stg", 330, "png"],
  );
  assert.equal(
    skyCutoutRelativePath(wide),
    join("cta-fram-colour", "170", "83.5_5.0~stg-256-r330.0.png"),
  );
  assert.equal(
    skyCutoutRelativePath({ ...plain, size: 320, height: 320 }),
    join("dss-colour", "1", "10.000_20.000~tan-320.jpg"),
  );
  assert.equal(
    skyCutoutRelativePath(
      skyCutoutRequest({
        surveyId: "dss-colour",
        raDegrees: 10,
        decDegrees: 20,
        fov: 1,
        height: 480,
      }),
    ),
    join("dss-colour", "1", "10.000_20.000~tan-640x480.jpg"),
  );
  // A wrong parameter is named.
  assert.deepEqual(
    parseSkyCutoutRequest({
      surveyId: "dss-colour",
      raDegrees: 1,
      decDegrees: 1,
      fov: 1,
      projection: "AIT",
    }),
    { problem: "projection" },
  );
  assert.deepEqual(
    parseSkyCutoutRequest({
      surveyId: "dss-colour",
      decDegrees: 1,
      fov: 1,
    }),
    { problem: "ra" },
  );
});

// A sky of black tiles with one bright patch, 25 tile pixels across,
// around `star` (degrees): what `hipsCutout` reads at `order`.
function oneStarSky(star, order) {
  const radians = Math.PI / 180;
  const at = hipsTilePixel(
    order,
    Math.sin(star.dec * radians),
    star.ra * radians,
  );
  return async (tileOrder, pix) => {
    const data = new Uint8Array(hipsTileWidth * hipsTileWidth * 3);
    if (tileOrder === order && pix === at.pix)
      for (let row = at.row - 12; row <= at.row + 12; row += 1)
        for (let column = at.column - 12; column <= at.column + 12; column += 1)
          if (row >= 0 && column >= 0 && row < 512 && column < 512)
            data.fill(
              255,
              (row * 512 + column) * 3,
              (row * 512 + column) * 3 + 3,
            );
    return data;
  };
}

function brightest(rgb, size) {
  let best = { value: -1, row: 0, column: 0 };
  for (let row = 0; row < size; row += 1)
    for (let column = 0; column < size; column += 1) {
      const value = rgb[(row * size + column) * 3];
      if (value > best.value) best = { value, row, column };
    }
  return best;
}

test("a stereographic cutout puts a star where hips2fits's STG scale does: east left, the field edge to edge", async () => {
  const size = 320;
  const field = 120;
  const order = 2;
  // 40° east of the centre, on the equator.
  const rgb = await hipsCutout({
    raDegrees: 0,
    decDegrees: 0,
    fieldDegrees: field,
    size,
    order,
    projection: "stg",
    planeSpan: cutoutPlaneSpan(field, "stg"),
    loadTile: oneStarSky({ ra: 40, dec: 0 }, order),
  });
  const star = brightest(rgb, size);
  assert.ok(star.value > 0);
  const offset =
    (size * 2 * Math.tan((40 * Math.PI) / 360)) /
    (4 * Math.tan((field * Math.PI) / 720));
  assert.ok(
    Math.abs(star.column + 0.5 - (size / 2 - offset)) <= 2,
    `${star.column}`,
  );
  assert.ok(Math.abs(star.row + 0.5 - size / 2) <= 2, `${star.row}`);
  // The same star on a gnomonic cutout of the same field sits closer in.
  const flat = await hipsCutout({
    raDegrees: 0,
    decDegrees: 0,
    fieldDegrees: field,
    size,
    order,
    projection: "tan",
    planeSpan: cutoutPlaneSpan(field, "tan"),
    loadTile: oneStarSky({ ra: 40, dec: 0 }, order),
  });
  const flatStar = brightest(flat, size);
  const flatOffset =
    (size * Math.tan((40 * Math.PI) / 180)) /
    (2 * Math.tan((field * Math.PI) / 360));
  assert.ok(
    Math.abs(flatStar.column + 0.5 - (size / 2 - flatOffset)) <= 2,
    `${flatStar.column}`,
  );
});

test("a rotation turns the picture's top edge east of north, never mirrored", async () => {
  const size = 200;
  const field = 30;
  const order = 3;
  const turned = await hipsCutout({
    raDegrees: 100,
    decDegrees: 0,
    fieldDegrees: field,
    size,
    order,
    projection: "tan",
    planeSpan: cutoutPlaneSpan(field, "tan"),
    rotationDegrees: 90,
    // 8° east of the centre.
    loadTile: oneStarSky({ ra: 108, dec: 0 }, order),
  });
  const star = brightest(turned, size);
  const offset =
    (size * Math.tan((8 * Math.PI) / 180)) /
    (2 * Math.tan((field * Math.PI) / 360));
  // East is up.
  assert.ok(Math.abs(star.row + 0.5 - (size / 2 - offset)) <= 2, `${star.row}`);
  assert.ok(Math.abs(star.column + 0.5 - size / 2) <= 2, `${star.column}`);
  // North, then, is to the right (not mirrored: east up, north right).
  const north = await hipsCutout({
    raDegrees: 100,
    decDegrees: 0,
    fieldDegrees: field,
    size,
    order,
    projection: "tan",
    planeSpan: cutoutPlaneSpan(field, "tan"),
    rotationDegrees: 90,
    loadTile: oneStarSky({ ra: 100, dec: 8 }, order),
  });
  const northStar = brightest(north, size);
  assert.ok(
    Math.abs(northStar.column + 0.5 - (size / 2 + offset)) <= 2,
    `${northStar.column}`,
  );
});

test("a 256 px stereographic PNG of a wide field is cut from the wide orders", async () => {
  const tile = await solidTile({ r: 60, g: 80, b: 100 });
  const upstream = await createFakeHipsUpstream({ tileBody: () => tile });
  const { service, close } = await harness({
    colourRoots: [upstream.url],
    redRoots: [upstream.url],
  });
  try {
    const result = await service.ensure(
      skyCutoutRequest({
        surveyId: "dss-colour",
        raDegrees: 83.5,
        decDegrees: 5,
        fov: 170,
        size: 256,
        projection: "stg",
        format: "png",
      }),
    );
    assert.equal(result.status, "ready");
    assert.equal(result.complete, true);
    const meta = await sharp(result.bytes).metadata();
    assert.equal(meta.format, "png");
    assert.equal(meta.width, 256);
    assert.equal(meta.height, 256);
    // A hemisphere in a dozen tiles of order 0, not hundreds of order 3.
    const orders = new Set(
      upstream.requests.map((request) => request.path.split("/")[1]),
    );
    assert.deepEqual([...orders], ["Norder0"]);
    assert.ok(upstream.requestCount <= 12, `${upstream.requestCount}`);
  } finally {
    await upstream.close();
    await close();
  }
});

test("cta-fram-colour is cut from its PNG tiles, and with none falls back on dss-colour and says so", async () => {
  const png = await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: { r: 20, g: 200, b: 40, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  const wide = await createFakeHipsUpstream({ tileBody: () => png });
  const colourTile = await solidTile({ r: 200, g: 20, b: 20 });
  const colour = await createFakeHipsUpstream({ tileBody: () => colourTile });
  const request = skyCutoutRequest({
    surveyId: "cta-fram-colour",
    raDegrees: 266.4,
    decDegrees: -29,
    fov: 120,
    projection: "stg",
  });
  const served = await harness({
    colourRoots: [colour.url],
    redRoots: [colour.url],
    wideRoots: [wide.url],
  });
  try {
    const result = await served.service.ensure(request);
    assert.equal(result.status, "ready");
    assert.equal(result.surveyId, "cta-fram-colour");
    assert.equal(result.fallback, false);
    const { data } = await pixelsOf(result.bytes);
    assert.ok(data[1] > 150 && data[0] < 60, `${data[0]},${data[1]}`);
    assert.ok(wide.requests.every((r) => r.path.endsWith(".png")));
  } finally {
    await served.close();
  }
  // Its only hosts answer an outage page: the DSS colour stands in.
  const absent = await createFakeHipsUpstream({ tileBody: () => null });
  const missing = await harness({
    colourRoots: [colour.url],
    redRoots: [colour.url],
    wideRoots: [absent.url],
  });
  try {
    const result = await missing.service.ensure(request);
    assert.equal(result.status, "ready");
    assert.equal(result.surveyId, "dss-colour");
    assert.equal(result.fallback, true);
    const { data } = await pixelsOf(result.bytes);
    assert.ok(data[0] > 150, `${data[0]}`);
  } finally {
    await missing.close();
    await wide.close();
    await absent.close();
    await colour.close();
  }
});

test("an answer later than the deadline is pending, and the cut finished meanwhile is served next", async () => {
  const tile = await solidTile({ r: 5, g: 50, b: 150 });
  const slow = await createFakeHipsUpstream({
    tileBody: () => tile,
    latencyMs: 150,
  });
  const { service, close } = await harness({
    colourRoots: [slow.url],
    redRoots: [slow.url],
    deadlineMs: 100,
  });
  try {
    const request = skyCutoutRequest({
      surveyId: "dss-colour",
      raDegrees: 150,
      decDegrees: 2,
      fov: 0.4,
    });
    const first = await service.ensure(request);
    assert.equal(first.status, "pending");
    assert.ok(first.retryAfterSeconds > 0);
    await new Promise((done) => setTimeout(done, 3000));
    const asked = slow.requestCount;
    const second = await service.ensure(request);
    assert.equal(second.status, "ready");
    assert.equal(second.complete, true);
    assert.equal(slow.requestCount, asked);
  } finally {
    await slow.close();
    await close();
  }
});

test("a fetched tile is cut from its bytes: the cache's writes never hold the answer", async () => {
  const tile = await solidTile({ r: 120, g: 80, b: 40 });
  const upstream = await createFakeHipsUpstream({ tileBody: () => tile });
  const directory = await mkdtemp(join(tmpdir(), "astro-sky-cutout-"));
  // A disk that holds every write until the test lets it go: no clock.
  let release;
  const gate = new Promise((resolveGate) => {
    release = resolveGate;
  });
  const writes = { tiles: 0, cutouts: 0 };
  const realWrite = async (path, bytes) => {
    const { mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  };
  const mirror = createSkyTileMirror({
    directory: join(directory, "tiles"),
    sleepImpl: fastSleep,
    upstreamConnectTimeoutMs: 2000,
    upstreamTimeoutMs: 5000,
    writeTileFile: async (path, bytes) => {
      writes.tiles += 1;
      await gate;
      await realWrite(path, bytes);
    },
  });
  const service = createSkyCutoutService({
    directory: join(directory, "cutouts"),
    mirror,
    surveys: { "dss-colour": surveyFor("dss-colour", [upstream.url]) },
    writeCutoutFile: async (path, bytes) => {
      writes.cutouts += 1;
      await gate;
      await realWrite(path, bytes);
    },
  });
  try {
    const request = skyCutoutRequest({
      surveyId: "dss-colour",
      raDegrees: 56.75,
      decDegrees: 24.12,
      fov: 2.2,
    });
    const first = await service.ensure(request);
    assert.equal(first.status, "ready");
    assert.equal(first.complete, true);
    // Answered while every write still waits on the disk.
    assert.ok(writes.tiles >= 4, `${writes.tiles} tile writes`);
    assert.equal(writes.cutouts, 1);
    await assert.rejects(readdir(join(directory, "cutouts")));
    // A request meanwhile shares the bytes: no second cut, no new fetch.
    const asked = upstream.requestCount;
    const second = await service.ensure(request);
    assert.equal(second.etag, first.etag);
    assert.equal(upstream.requestCount, asked);
    assert.equal(writes.cutouts, 1);
    release();
    await service.idle();
    assert.deepEqual(
      await readdir(join(directory, "cutouts", "dss-colour", "2.2")),
      ["56.750_24.120.jpg"],
    );
  } finally {
    release();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a cache that cannot be written still serves the cutout, and keeps no tile it could not write", async () => {
  const tile = await solidTile({ r: 40, g: 140, b: 90 });
  const upstream = await createFakeHipsUpstream({ tileBody: () => tile });
  const directory = await mkdtemp(join(tmpdir(), "astro-sky-cutout-"));
  // A file where the tiles' directory should be: every tile write fails.
  await writeFile(join(directory, "tiles"), "not a directory");
  const mirror = createSkyTileMirror({
    directory: join(directory, "tiles"),
    sleepImpl: fastSleep,
    upstreamConnectTimeoutMs: 2000,
    upstreamTimeoutMs: 5000,
  });
  const surveys = { "dss-colour": surveyFor("dss-colour", [upstream.url]) };
  const service = createSkyCutoutService({
    directory: join(directory, "cutouts"),
    mirror,
    surveys,
  });
  const warned = [];
  const warn = console.warn;
  console.warn = (line) => warned.push(String(line));
  try {
    const result = await service.ensure(
      skyCutoutRequest({
        surveyId: "dss-colour",
        raDegrees: 201.37,
        decDegrees: -43.02,
        fov: 1.7,
      }),
    );
    assert.equal(result.status, "ready");
    assert.equal(result.complete, true);
    await service.idle();
    assert.ok(
      warned.some((line) => /could not be written to the cache/.test(line)),
      warned.join("\n"),
    );
    // The tile route, which streams the file, says it has none rather than
    // serve or name a file that is not there.
    const routed = await mirror.ensureTile({
      survey: surveys["dss-colour"],
      order: 6,
      pix: 475,
      extension: "jpg",
    });
    assert.equal(routed.status, "unavailable");
  } finally {
    console.warn = warn;
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a slow cutout is journalled on one line, with the time of each of its steps; a quick one is not", async () => {
  const tile = await solidTile({ r: 70, g: 70, b: 170 });
  const healthy = await createFakeHipsUpstream({ tileBody: () => tile });
  const refused = await unreachableUpstreamUrl();
  const directory = await mkdtemp(join(tmpdir(), "astro-sky-cutout-"));
  const lines = [];
  // The threshold is the test's lever: 0 journals every cut, an hour none.
  let threshold = 0;
  const mirror = createSkyTileMirror({
    directory: join(directory, "tiles"),
    sleepImpl: fastSleep,
    upstreamConnectTimeoutMs: 2000,
    upstreamTimeoutMs: 5000,
  });
  const service = createSkyCutoutService({
    directory: join(directory, "cutouts"),
    mirror,
    surveys: { "dss-colour": surveyFor("dss-colour", [refused, healthy.url]) },
    slowLogMs: () => threshold,
    log: (line) => lines.push(line),
  });
  try {
    const result = await service.ensure(
      skyCutoutRequest({
        surveyId: "dss-colour",
        raDegrees: 150.1,
        decDegrees: 2.2,
        fov: 0.4,
      }),
    );
    assert.equal(result.status, "ready");
    await service.idle();
    // The line follows the writes: give its promise chain a turn.
    for (let turn = 0; turn < 10 && !lines.length; turn += 1)
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolveTurn) => setTimeout(resolveTurn, 20));
    assert.equal(lines.length, 1, lines.join("\n"));
    const [line] = lines;
    assert.doesNotMatch(line, /\n/);
    assert.match(
      line,
      /^sky-cutout slow: ready \(complete\) after \d+\.\d\d s/,
    );
    assert.match(line, /dss-colour 0\.4° 640 px order 8/);
    assert.match(line, /build slot wait \d+\.\d\d s/);
    assert.match(
      line,
      /\d+ tiles \(0 disk, \d+ fetched, \d+ shared, 0 missing/,
    );
    const refusedHost = new URL(refused).host;
    const healthyHost = new URL(healthy.url).host;
    // The first root refused the connection, the second served: both named,
    // with their outcomes and their slot waits and requests.
    assert.match(line, new RegExp(`${refusedHost} \\d+x (no answer|down)`));
    assert.match(line, new RegExp(`${healthyHost} \\d+x ok, slot wait max`));
    assert.match(line, /compose \d+\.\d\d s, encode \d+\.\d\d s/);
    assert.match(line, /tile writes max \d+\.\d\d s/);
    assert.match(line, /cutout write \d+\.\d\d s/);
    assert.match(line, /all done after \d+\.\d\d s/);

    // Under the threshold: nothing.
    threshold = 3_600_000;
    lines.length = 0;
    await service.ensure(
      skyCutoutRequest({
        surveyId: "dss-colour",
        raDegrees: 150.1,
        decDegrees: 2.2,
        fov: 0.4,
      }),
    );
    await service.idle();
    await new Promise((resolveTurn) => setTimeout(resolveTurn, 50));
    assert.deepEqual(lines, []);
  } finally {
    await healthy.close();
    await rm(directory, { recursive: true, force: true });
  }
});
