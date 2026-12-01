import assert from "node:assert/strict";
import test from "node:test";
import {
  countTargetValueUnknowns,
  looserChoice,
  normalizeTargetValues,
  targetFitArcmin,
  targetMajorAxisArcmin,
  targetValuesActiveCount,
  targetValuesEmpty,
  targetValuesMatch,
  targetValuesMatchCandidate,
  targetValuesToStorage,
} from "../dist/target-value-filters.js";

// SEARCH-CRITERIA-CODE-01: the three criteria every list shares. The rules
// of the application and these are pinned by the
// fixtures `target-value-*`; this file pins the details the fixtures do not.

test("the criteria are made whole: spellings read, doubles dropped, order of the catalogue", () => {
  assert.deepEqual(
    normalizeTargetValues({
      constellations: ["Lyre", "Cygnus", "Lyr", "Nowhere", 3],
      magnitudeMax: 9,
      sizeMinArcmin: Number.NaN,
      sizeMaxArcmin: "30",
    }),
    {
      constellations: ["Cyg", "Lyr"],
      magnitudeMax: 9,
      sizeMinArcmin: null,
      sizeMaxArcmin: null,
    },
  );
  assert.equal(targetValuesEmpty(null), true);
  assert.equal(targetValuesEmpty("x"), true);
  assert.equal(targetValuesActiveCount({ magnitudeMax: 6 }), 1);
  assert.equal(
    targetValuesActiveCount({
      constellations: ["Cyg"],
      magnitudeMax: 6,
      sizeMinArcmin: 5,
      sizeMaxArcmin: 29,
    }),
    3,
    "the two ends of the size are one criterion",
  );
});

test("the storage holds only what is set", () => {
  assert.deepEqual(targetValuesToStorage(null), {});
  assert.deepEqual(
    targetValuesToStorage({ constellations: ["Lyre"], sizeMinArcmin: 5 }),
    { constellations: ["Lyr"], sizeMinArcmin: 5 },
  );
});

test("the major axis is the largest positive number of the pair", () => {
  assert.equal(targetMajorAxisArcmin([5, 40]), 40);
  assert.equal(targetMajorAxisArcmin([10, 8]), 10);
  assert.equal(targetMajorAxisArcmin([0, 0]), null);
  assert.equal(targetMajorAxisArcmin([]), null);
  assert.equal(targetMajorAxisArcmin(null), null);
  assert.equal(targetMajorAxisArcmin(["12"]), null);
});

test("each end is included, a criterion not set reads nothing, a reversed range keeps nothing", () => {
  assert.equal(targetValuesMatch({ magnitudeMax: 9 }, { magnitude: 9 }), true);
  assert.equal(
    targetValuesMatch({ magnitudeMax: 9 }, { magnitude: 9.01 }),
    false,
  );
  assert.equal(
    targetValuesMatch({ sizeMinArcmin: 30 }, { sizeArcmin: [30, 1] }),
    true,
  );
  assert.equal(
    targetValuesMatch({ sizeMaxArcmin: 30 }, { sizeArcmin: [30.5, 1] }),
    false,
  );
  assert.equal(targetValuesMatch({}, {}), true);
  assert.equal(
    targetValuesMatch(
      { sizeMinArcmin: 60, sizeMaxArcmin: 5 },
      { sizeArcmin: [30, 30] },
    ),
    false,
  );
});

test("a candidate is read by its sky target, under either name of its constellation", () => {
  const values = { constellations: ["And"], magnitudeMax: 9 };
  assert.equal(
    targetValuesMatchCandidate(values, {
      skyTarget: { constellationKey: "And" },
      integratedMagnitude: 3.4,
    }),
    true,
  );
  assert.equal(
    targetValuesMatchCandidate(values, {
      skyTarget: { constellation: "Andromeda" },
      integratedMagnitude: 3.4,
    }),
    true,
  );
  assert.equal(
    targetValuesMatchCandidate(values, {
      skyTarget: { constellationKey: "And" },
    }),
    false,
  );
});

test("68 % of the short side of the field, and the next looser pill", () => {
  assert.equal(targetFitArcmin({ width: 1.27, height: 0.71 }), 29);
  assert.equal(targetFitArcmin({ width: 0.71, height: 1.27 }), 29);
  assert.equal(targetFitArcmin(null), null);
  assert.equal(looserChoice(6, [6, 9, 12], 1), 9);
  assert.equal(looserChoice(12, [6, 9, 12], 1), null);
  assert.equal(looserChoice(60, [5, 15, 30, 60], -1), 30);
});

test("the targets left out for want of a value are counted among those the other criteria keep", () => {
  const bare = (constellation, magnitude, size) => ({
    skyTarget: { constellationKey: constellation },
    integratedMagnitude: magnitude,
    apparentSizeArcmin: size,
  });
  assert.deepEqual(
    countTargetValueUnknowns(
      [
        bare("And", 3.4, [178, 63]),
        bare("And", null, [10, 8]),
        bare("And", 8, null),
        bare("Ori", null, null),
      ],
      { constellations: ["And"], magnitudeMax: 9, sizeMinArcmin: 5 },
    ),
    { noMagnitude: 1, noSize: 1 },
  );
});
