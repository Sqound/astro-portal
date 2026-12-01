// The sky solution of Astro Sync's first rendering of a stack must still
// annotate the capture after the owner changes its main image, after the
// processing a restart cut, and after the solved rendering is deleted:
// the case of LBN 455 and Sh2-103 (08/11/2026). Both backends.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import {
  captureProcessingIdle,
  createCaptureProcessor,
  pauseCaptureProcessing,
} from "../dist/captures/capture-processing.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { createSkySolutionRepository } from "../dist/persistence/sky-solution-repository.js";
import { validateSkySolution } from "../dist/captures/sky-solution.js";
import { onBothBackends } from "./helpers/both-backends.mjs";

const at = "2026-11-08T00:00:00.000Z";
const solution = (changes = {}) =>
  validateSkySolution({
    schemaVersion: 1,
    source: "astap",
    solverVersion: "ASTAP 2026.10",
    raDeg: 324.887,
    decDeg: 57.727,
    pixelScaleArcsec: 4.08,
    rotationDeg: 12,
    fieldWidthDeg: 3.34,
    fieldHeightDeg: 3.35,
    parity: "normal",
    width: 2948,
    height: 2956,
    solvedAt: "2026-11-07T23:56:42Z",
    ...changes,
  });

/**
 * A public capture as Astro Sync sends a stack: the raw rendering first (the
 * main image, solved), then its stronger rendering, both 2948 x 2956 unless
 * `sizes` says otherwise (`null`: never read).
 */
async function seed(
  driver,
  { raw = [2948, 2956], strong = [2948, 2956] } = {},
) {
  const tenantId = randomUUID();
  const captureId = randomUUID();
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, "Camille", at, "Camille"],
  );
  const digest = (label) =>
    createHash("sha256").update(`${captureId}-${label}`).digest("hex");
  await driver.run(
    "INSERT INTO captures (id, tenant_id, original_name, sha256, byte_size, status, stage, visibility, created_at) VALUES (?, ?, ?, ?, 100, 'uploaded', 'finalized', 'public', ?)",
    [captureId, tenantId, "LBN_455_plan_raw.png", digest("raw"), at],
  );
  const images = {
    raw: { id: captureId, sha: digest("raw"), size: raw, main: 1, at },
    strong: {
      id: `${captureId}-s`,
      sha: digest("strong"),
      size: strong,
      main: 0,
      at: "2026-11-08T00:00:10.000Z",
    },
  };
  for (const [name, image] of Object.entries(images))
    await driver.run(
      "INSERT INTO capture_variants (id, capture_id, tenant_id, sha256, byte_size, original_name, width, height, source, is_main, created_at, auto_check) VALUES (?, ?, ?, ?, 100, ?, ?, ?, 'astro-sync', ?, ?, 'sky')",
      [
        image.id,
        captureId,
        tenantId,
        image.sha,
        `LBN_455_plan_${name}.png`,
        image.size?.[0] ?? null,
        image.size?.[1] ?? null,
        image.main,
        image.at,
      ],
    );
  return { tenantId, captureId, images };
}

const solveRaw = async (driver, space, changes) =>
  (await createSkySolutionRepository({ driver })).put({
    tenantId: space.tenantId,
    captureId: space.captureId,
    imageId: space.images.raw.id,
    sha256: space.images.raw.sha,
    solution: solution(changes),
    at,
  });

onBothBackends(
  "the owner makes the stronger rendering the main image: the solution solved on the raw one still annotates it",
  async (driver) => {
    const space = await seed(driver);
    await solveRaw(driver, space);
    const captures = await createCaptureRepository({ driver });
    await captures.setMainImage(
      space.tenantId,
      space.captureId,
      space.images.strong.id,
    );
    const skies = await createSkySolutionRepository({ driver });
    const { mainImageId, solutions } = await skies.galleryOf(space.captureId);
    assert.equal(mainImageId, space.images.strong.id);
    assert.equal(solutions.get(mainImageId)?.sha256, space.images.strong.sha);
    assert.deepEqual(
      (
        await captures.listCaptures({
          tenantId: space.tenantId,
          skySolutionMissing: true,
        })
      ).captures,
      [],
    );
  },
);

onBothBackends(
  "a solved rendering whose own size was never read still gives its solution to a rendering of the size it declares",
  async (driver) => {
    const space = await seed(driver, { raw: [null, null] });
    await solveRaw(driver, space);
    const skies = await createSkySolutionRepository({ driver });
    const found = await skies.forImage(
      space.tenantId,
      space.captureId,
      space.images.strong.id,
    );
    assert.equal(found?.solvedImageId, space.images.raw.id);
    // A known, different size still gives nothing.
    const other = await seed(driver, { raw: [1474, 1478] });
    await solveRaw(driver, other, { width: 1474, height: 1478 });
    assert.equal(
      await skies.forImage(
        other.tenantId,
        other.captureId,
        other.images.strong.id,
      ),
      null,
    );
  },
);

onBothBackends(
  "deleting the solved rendering after the main image changed hands its solution to the rendering of the same size",
  async (driver) => {
    const space = await seed(driver);
    await solveRaw(driver, space);
    const captures = await createCaptureRepository({ driver });
    await captures.setMainImage(
      space.tenantId,
      space.captureId,
      space.images.strong.id,
    );
    assert.ok(
      await captures.deleteVariant(
        space.tenantId,
        space.captureId,
        space.images.raw.id,
      ),
    );
    const skies = await createSkySolutionRepository({ driver });
    const found = await skies.forImage(
      space.tenantId,
      space.captureId,
      space.images.strong.id,
    );
    assert.equal(found?.solvedImageId, space.images.strong.id);
    assert.equal(found?.sha256, space.images.strong.sha);
    assert.deepEqual(
      (
        await captures.listCaptures({
          tenantId: space.tenantId,
          skySolutionMissing: true,
        })
      ).captures,
      [],
    );
  },
);

onBothBackends(
  "deleting the only rendering of a size takes its solution with it",
  async (driver) => {
    const space = await seed(driver, { strong: [1474, 1478] });
    await solveRaw(driver, space);
    const captures = await createCaptureRepository({ driver });
    await captures.deleteVariant(
      space.tenantId,
      space.captureId,
      space.images.strong.id,
    );
    const rows = await driver.query(
      "SELECT image_id FROM capture_sky_solutions WHERE capture_id = ?",
      [space.captureId],
    );
    assert.deepEqual(
      rows.rows.map((row) => row.image_id),
      [space.images.raw.id],
    );
  },
);

onBothBackends(
  "the pick-up after a restart reads the size of the images the processing left without one, checked or not",
  async (driver) => {
    const space = await seed(driver, {
      raw: [null, null],
      strong: [null, null],
    });
    const store = await createCaptureRepository({ driver });
    const jobs = [];
    const processor = createCaptureProcessor({
      store,
      processOne: async (job) => {
        jobs.push(job.variant?.id ?? job.capture.id);
      },
    });
    // Held, so that no job ends before the pick-up has listed them all.
    pauseCaptureProcessing(true);
    const queued = await processor.pickUpPending({ tenantId: space.tenantId });
    assert.equal(queued, 2);
    pauseCaptureProcessing(false);
    await captureProcessingIdle();
    assert.deepEqual(
      jobs.sort(),
      [space.images.raw.id, space.images.strong.id].sort(),
    );
    // Once the sizes and the check are there, nothing is left to pick up.
    await driver.run("UPDATE captures SET auto_check = 'sky' WHERE id = ?", [
      space.captureId,
    ]);
    await driver.run(
      "UPDATE capture_variants SET width = 2948, height = 2956 WHERE capture_id = ?",
      [space.captureId],
    );
    assert.equal(
      await processor.pickUpPending({ tenantId: space.tenantId }),
      0,
    );
  },
);
