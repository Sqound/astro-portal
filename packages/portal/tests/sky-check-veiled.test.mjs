import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { checkCaptureFile } from "../dist/sky-check/index.js";
import {
  SKY_CHECK_RULE_VERSION,
  SKY_CHECK_THRESHOLDS,
  decideOutcome,
  looksLikeAVeiledSky,
} from "../dist/sky-check/rule.js";

// A sky photographed through a veil (a stretched master with its grey
// background, a nebula across the frame, the glow of a town) is the sky:
// the automatic check publishes it, as it publishes a dark one. What the
// check refused before it refuses still (the second half of this file).
//
// Images: synthetic only (a seeded generator of star fields, no file of
// anybody, no image from the bench).

test("the rule's version says the veiled sky", () => {
  assert.equal(SKY_CHECK_RULE_VERSION, "sky-check-4");
});

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const gaussian = (next) =>
  Math.sqrt(-2 * Math.log(Math.max(1e-12, next()))) *
  Math.cos(2 * Math.PI * next());

/**
 * A neutral grey (r = g = b) star field, portrait like a smart telescope's
 * master: a smooth background (`background`), a veil that thickens toward
 * the middle (`veil`), a nebula (`nebula`), a glow rising toward the bottom
 * (`glow`).
 */
function field({
  width = 900,
  height = 1400,
  stars = 1200,
  background = 20,
  noise = 3,
  veil = 0,
  nebula = 0,
  glow = 0,
  seed = 3,
  sigma = 1.6,
} = {}) {
  const next = random(seed);
  const pixels = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      let value = background + noise * gaussian(next);
      value += veil * (0.6 + 0.4 * Math.sin((y / height) * Math.PI));
      if (nebula) {
        const dx = (x - width * 0.5) / (width * 0.4);
        const dy = (y - height * 0.5) / (height * 0.3);
        value += nebula * Math.exp(-(dx * dx + dy * dy));
      }
      value += glow * (y / height);
      pixels[y * width + x] = value;
    }
  for (let star = 0; star < stars; star += 1) {
    const x = 6 + next() * (width - 12);
    const y = 6 + next() * (height - 12);
    const amplitude = 30 + next() * next() * 220;
    for (let dy = -6; dy <= 6; dy += 1)
      for (let dx = -6; dx <= 6; dx += 1) {
        const r2 =
          (Math.floor(x) + dx + 0.5 - x) ** 2 +
          (Math.floor(y) + dy + 0.5 - y) ** 2;
        pixels[(Math.floor(y) + dy) * width + Math.floor(x) + dx] +=
          amplitude * Math.exp(-r2 / (2 * sigma * sigma));
      }
  }
  return { width, height, pixels };
}

let folder;
test.before(async () => {
  folder = await mkdtemp(join(tmpdir(), "sky-check-veiled-"));
});
test.after(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function verdictOf(name, { width, height, pixels }) {
  const raw = Buffer.alloc(width * height);
  for (let index = 0; index < raw.length; index += 1)
    raw[index] = Math.max(0, Math.min(255, Math.round(pixels[index])));
  const path = join(folder, `${name}.png`);
  await sharp(raw, { raw: { width, height, channels: 1 } })
    .png()
    .toFile(path);
  return checkCaptureFile({ path, originalName: `${name}.png`, byteSize: 1 });
}

test("a dark sky was the sky and still is", async () => {
  const verdict = await verdictOf("dark", field({}));
  assert.equal(verdict.result, "sky");
  assert.equal(verdict.reason, "stars_detected");
});

test("a veil, a nebula across the frame and the glow of a town are the sky", async () => {
  for (const [name, options] of Object.entries({
    // Mean luma 0.31 and 0.46: the grey background of a stretched master.
    veil: { background: 60, veil: 20 },
    "grey-background": { background: 90, veil: 30 },
    nebula: { background: 40, nebula: 60 },
    "town-glow": { background: 50, glow: 90 },
  })) {
    const verdict = await verdictOf(name, field(options));
    assert.equal(verdict.result, "sky", name);
    assert.equal(verdict.reason, "stars_detected", name);
    assert.ok(verdict.signals.thumbnail.meanLuma > 0.2, name);
  }
});

// The signals of a veiled sky as the portal measures them (the grey
// background above), for the checks of the rule without an image.
const veiled = {
  format: "raster",
  extension: "png",
  frameKind: null,
  celestialWcs: false,
  failure: null,
  metadata: { hasExif: false, astroSoftware: false },
  stars: {
    starCount: 900,
    starsPerMegapixel: 700,
    fineCellCoverage: 1,
    cellDensityFloor: 0.6,
    stripDensityFloor: 0.7,
    medianWidthPixels: 3.1,
    medianElongation: 1.2,
    backgroundLevel: 0.46,
    noiseLevel: 0.012,
    hotPixelsRejected: 0,
    extendedAreaFraction: 0,
    widthSpread: 0.3,
    profileSpread: 0.3,
    texturedTileFraction: 0.01,
  },
  thumbnail: {
    meanLuma: 0.46,
    darkFraction: 0,
    flatColourShare: 0.1,
    equalNeighbourShare: 0.09,
    edgeDensity: 0.003,
    topDarkShare: 0,
    topBlueShare: 0,
    topGreyShare: 0,
    topWhiteShare: 0,
    topWarmShare: 0,
    bottomTexture: 0.002,
    lumaP99: 0.6,
  },
  people: {
    available: true,
    personScore: 0.01,
    personAreaFraction: 0,
    personCount: 0,
    classes: {},
  },
};
const withStars = (stars) => ({
  ...veiled,
  stars: { ...veiled.stars, ...stars },
});
const withThumbnail = (thumbnail) => ({
  ...veiled,
  thumbnail: { ...veiled.thumbnail, ...thumbnail },
});

test("the veiled sky: its bounds, one by one", () => {
  assert.deepEqual(decideOutcome(veiled), {
    outcome: "sky",
    reason: "stars_detected",
  });
  const t = SKY_CHECK_THRESHOLDS;
  // The edge of each bound is the sky, one step beyond it is not.
  const bounds = [
    [
      { starsPerMegapixel: t.veiledMinStarsPerMegapixel },
      { starsPerMegapixel: t.veiledMinStarsPerMegapixel - 1 },
    ],
    [
      { cellDensityFloor: t.veiledMinCellDensityFloor },
      { cellDensityFloor: t.veiledMinCellDensityFloor - 0.01 },
    ],
    [
      { stripDensityFloor: t.veiledMinStripDensityFloor },
      { stripDensityFloor: t.veiledMinStripDensityFloor - 0.01 },
    ],
    [
      { backgroundLevel: t.veiledMaxBackgroundLevel },
      { backgroundLevel: t.veiledMaxBackgroundLevel + 0.01 },
    ],
    [{ fineCellCoverage: 0.9 }, { fineCellCoverage: 0.89 }],
    [
      { widthSpread: t.maxWidthSpread },
      { widthSpread: t.maxWidthSpread + 0.01 },
    ],
    [
      { profileSpread: t.maxProfileSpread },
      { profileSpread: t.maxProfileSpread + 0.01 },
    ],
    [
      { texturedTileFraction: t.maxTexturedTileFraction },
      { texturedTileFraction: t.maxTexturedTileFraction + 0.01 },
    ],
    [{ noiseLevel: t.minNoiseLevel }, { noiseLevel: t.minNoiseLevel - 0.001 }],
    [
      { extendedAreaFraction: t.maxExtendedAreaFraction },
      { extendedAreaFraction: t.maxExtendedAreaFraction + 0.01 },
    ],
    [
      { medianElongation: t.maxMedianElongation },
      { medianElongation: t.maxMedianElongation + 0.1 },
    ],
    [{ starCount: t.minStars }, { starCount: t.minStars - 1 }],
  ];
  for (const [inside, outside] of bounds) {
    assert.equal(
      looksLikeAVeiledSky(withStars(inside)),
      true,
      JSON.stringify(inside),
    );
    assert.equal(
      looksLikeAVeiledSky(withStars(outside)),
      false,
      JSON.stringify(outside),
    );
  }
  const luma = [
    [
      { meanLuma: t.veiledMaxMeanLuma },
      { meanLuma: t.veiledMaxMeanLuma + 0.01 },
    ],
    [
      { equalNeighbourShare: t.veiledMaxEqualNeighbourShare },
      { equalNeighbourShare: t.veiledMaxEqualNeighbourShare + 0.01 },
    ],
    [
      { flatColourShare: t.maxSceneFlatColourShare },
      { flatColourShare: t.maxSceneFlatColourShare + 0.01 },
    ],
    [{ lumaP99: t.minSceneLuma }, { lumaP99: t.minSceneLuma - 0.01 }],
  ];
  for (const [inside, outside] of luma) {
    assert.equal(
      looksLikeAVeiledSky(withThumbnail(inside)),
      true,
      JSON.stringify(inside),
    );
    assert.equal(
      looksLikeAVeiledSky(withThumbnail(outside)),
      false,
      JSON.stringify(outside),
    );
  }
});

// What the check refused before the veiled sky, and refuses still.

test("a person, a doubtful person, an object or an animal is never published by its stars", () => {
  assert.equal(
    decideOutcome({ ...veiled, people: { ...veiled.people, personScore: 0.5 } })
      .outcome,
    "person",
  );
  assert.deepEqual(
    decideOutcome({
      ...veiled,
      people: { ...veiled.people, personScore: 0.25 },
    }),
    { outcome: "undetermined", reason: "person_doubt" },
  );
  for (const classes of [{ bowl: 0.6 }, { "dining table": 0.5 }, { cat: 0.8 }])
    assert.deepEqual(
      decideOutcome({ ...veiled, people: { ...veiled.people, classes } }),
      { outcome: "undetermined", reason: "not_a_landscape" },
      JSON.stringify(classes),
    );
  // Without the detector no photograph is published by this road either.
  for (const people of [null, { available: false, reason: "model" }])
    assert.deepEqual(decideOutcome({ ...veiled, people }), {
      outcome: "undetermined",
      reason: "people_unchecked",
    });
});

test("a painted image, a file and a failure keep their answers", () => {
  const painted = {
    ...veiled,
    stars: { ...veiled.stars, starCount: 3 },
    thumbnail: {
      ...veiled.thumbnail,
      meanLuma: 0.8,
      equalNeighbourShare: 0.9,
      flatColourShare: 0.9,
      edgeDensity: 0.1,
    },
  };
  assert.equal(decideOutcome(painted).outcome, "other");
  // A FITS file does not take the lighter background: its rule is unchanged.
  assert.equal(
    decideOutcome({
      ...veiled,
      format: "fits",
      thumbnail: null,
      stars: { ...veiled.stars, backgroundLevel: 0.46 },
    }).reason,
    "astro_header",
  );
  assert.equal(
    decideOutcome({ ...veiled, failure: "unreadable" }).reason,
    "unreadable",
  );
  assert.equal(decideOutcome({ mode: "off" }).reason, "check_off");
});

test("a bright, a flat, a textured or a starless image is not the sky", async () => {
  // A noisy white wall, a smooth grey card, a field of grass (bright
  // specks everywhere, every tile textured), a night without a star.
  const next = random(5);
  const textured = field({ stars: 0, background: 120, noise: 40, seed: 9 });
  for (let index = 0; index < textured.pixels.length; index += 1)
    if (next() < 0.02) textured.pixels[index] += 120;
  for (const [name, image] of Object.entries({
    wall: field({ stars: 0, background: 215, noise: 4, seed: 2 }),
    card: field({ stars: 0, background: 120, noise: 0.1, seed: 4 }),
    grass: textured,
    "bright-with-stars": field({ background: 200, stars: 1200, seed: 6 }),
    "starless-night": field({ stars: 0, background: 20 }),
  })) {
    const verdict = await verdictOf(name, image);
    assert.notEqual(verdict.reason, "stars_detected", name);
  }
});
