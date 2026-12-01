import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  horizonEditorCrownSegments,
  horizonEditorSurveyedLabel,
  withHorizonPointAltitude,
  withHorizonPointAltitudes,
} from "../src/planner/horizon-editor.js";
import {
  combineHorizonMasks,
  horizonSurveyAgeMonths,
  horizonSurveyOldMonthsAgo,
  horizonSurveySummary,
  normaliseHorizonMask,
  normaliseLastSurvey,
  normalisePlaceHorizon,
  placeHorizons,
  surveyProvenance,
} from "../src/planner/horizon-mask.js";

// HORIZON-PROVENANCE-01: the JavaScript side of `places-provenance.json`;
// the phone replays the same cases in its own suite.

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-provenance.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("a sector's provenance: what it carries, else manual and sure/to-survey", () => {
  for (const { name, point, expected } of [
    ...fixture.sectors,
    ...fixture.lenientSectors,
  ])
    assert.deepEqual(surveyProvenance(point), expected, name);
});

test("a horizon's summary, derived from its points or given by lastSurvey", () => {
  for (const { name, horizon, expected } of fixture.summaries)
    assert.deepEqual(horizonSurveySummary(horizon), expected, name);
});

test("ages: whole months, and the months to say beyond 18", () => {
  assert.equal(fixture.oldAfterMonths, 18);
  for (const { at, now, months, oldMonths } of fixture.ages) {
    assert.equal(horizonSurveyAgeMonths(at, now), months, `${at} → ${now}`);
    assert.equal(
      horizonSurveyOldMonthsAgo(at, now),
      oldMonths,
      `${at} → ${now}`,
    );
  }
  assert.equal(horizonSurveyAgeMonths("nope", new Date()), null);
});

test("normalising keeps the provenance of a 10° sector, drops what is not one, adds nothing", () => {
  for (const { point } of fixture.sectors) {
    const mask = normaliseHorizonMask({
      enabled: true,
      points: Array.from({ length: 36 }, (_, index) =>
        index === point.azimuth / 10
          ? point
          : { azimuth: index * 10, altitude: 0 },
      ),
    });
    const kept = mask.points[point.azimuth / 10];
    assert.equal(kept.surveyMethod, point.surveyMethod);
    assert.equal(kept.surveyQuality, point.surveyQuality);
  }
  // An old mask is bit-identical: no new key appears.
  const old = normaliseHorizonMask({
    enabled: true,
    points: Array.from({ length: 36 }, (_, index) => ({
      azimuth: index * 10,
      altitude: 3,
      surveyedAt: "2026-10-31T02:12:00.000Z",
    })),
  });
  assert.deepEqual(Object.keys(old.points[0]), [
    "azimuth",
    "altitude",
    "surveyedAt",
  ]);
  // Unknown values are dropped.
  const bad = normaliseHorizonMask({
    enabled: true,
    points: [
      { azimuth: 0, altitude: 3, surveyMethod: "drone", surveyQuality: 3 },
    ],
  });
  assert.equal("surveyMethod" in bad.points[0], false);
  assert.equal("surveyQuality" in bad.points[0], false);
  // A coarse grid is resampled: nothing was surveyed there.
  const coarse = normaliseHorizonMask({
    enabled: true,
    points: [
      { azimuth: 0, altitude: 3, surveyMethod: "auto-hand" },
      { azimuth: 30, altitude: 4 },
    ],
  });
  assert.equal("surveyMethod" in coarse.points[0], false);
});

test("a horizon keeps a valid lastSurvey, and only that", () => {
  const horizon = fixture.horizons.find((entry) => entry.lastSurvey);
  assert.deepEqual(
    normalisePlaceHorizon(horizon).lastSurvey,
    horizon.lastSurvey,
  );
  assert.deepEqual(
    placeHorizons({ horizons: [horizon] })[0].lastSurvey,
    horizon.lastSurvey,
  );
  for (const lastSurvey of [
    { ...horizon.lastSurvey, method: "drone" },
    { ...horizon.lastSurvey, panels: 1.5 },
    { ...horizon.lastSurvey, at: "hier" },
    "now",
    null,
  ]) {
    assert.equal(normaliseLastSurvey(lastSurvey), null);
    assert.equal(
      "lastSurvey" in normalisePlaceHorizon({ ...horizon, lastSurvey }),
      false,
    );
  }
  const { lastSurvey: _drop, ...plain } = horizon;
  assert.equal("lastSurvey" in normalisePlaceHorizon(plain), false);
});

test("the combined mask keeps the provenance of the lowest point", () => {
  const horizons = fixture.horizons.filter(
    (entry) => entry.lastSurvey || entry.id === "h-hand",
  );
  const combined = combineHorizonMasks(horizons);
  const lowest = [...horizons]
    .map((entry) => normaliseHorizonMask(entry.mask))
    .sort((a, b) => a.points[5].altitude - b.points[5].altitude)[0];
  assert.deepEqual(combined.points[5], lowest.points[5]);
  assert.equal(combined.points[5].surveyMethod, lowest.points[5].surveyMethod);
});

test("the crown hatches an uncertain sector and leaves a to-survey one as before", () => {
  const at = "2026-11-12T20:00:00.000Z";
  const segments = horizonEditorCrownSegments([
    { azimuth: 0, altitude: 0 },
    { azimuth: 10, altitude: 0, surveyedAt: at },
    { azimuth: 20, altitude: 0, surveyedAt: at, surveyQuality: "uncertain" },
    { azimuth: 30, altitude: 0, surveyedAt: at, surveyQuality: "to-survey" },
  ]);
  assert.deepEqual(
    segments.map(({ state, surveyed, paths }) => [
      state,
      surveyed,
      paths.length,
    ]),
    [
      ["to-survey", false, 3],
      ["sure", true, 1],
      ["uncertain", true, 5],
      ["to-survey", false, 3],
    ],
  );
  assert.equal(
    horizonEditorCrownSegments([{ azimuth: 0, altitude: 0 }])[0].paths.length,
    3,
  );
});

test("a sector's label says uncertain, and to survey when flagged so", () => {
  const point = (extra) => ({
    azimuth: 0,
    altitude: 0,
    surveyedAt: "2026-11-12T20:00:00.000Z",
    ...extra,
  });
  assert.match(
    horizonEditorSurveyedLabel(point({}), "en", "UTC"),
    /^Surveyed on/,
  );
  assert.match(
    horizonEditorSurveyedLabel(
      point({ surveyQuality: "uncertain" }),
      "fr",
      "UTC",
    ),
    /Relevé le .* · Incertain$/,
  );
  assert.equal(
    horizonEditorSurveyedLabel(
      point({ surveyQuality: "to-survey" }),
      "fr",
      "UTC",
    ),
    "À relever",
  );
});

test("a sector moved by hand is surveyed by hand and sure, whatever it was", () => {
  const auto = normaliseHorizonMask({
    enabled: true,
    points: Array.from({ length: 36 }, (_, index) => ({
      azimuth: index * 10,
      altitude: 5,
      surveyedAt: "2026-11-12T20:00:00.000Z",
      surveyMethod: "auto-mount",
      surveyQuality: "uncertain",
    })),
  });
  const at = new Date("2026-11-13T08:00:00.000Z");
  const one = withHorizonPointAltitude(auto, 3, 20, at);
  assert.deepEqual(surveyProvenance(one.points[3]), {
    method: "manual",
    quality: "sure",
  });
  assert.equal("surveyQuality" in one.points[3], false);
  assert.deepEqual(one.points[4], auto.points[4]);
  const many = withHorizonPointAltitudes(auto, [{ index: 7, altitude: 9 }], at);
  assert.deepEqual(surveyProvenance(many.points[7]), {
    method: "manual",
    quality: "sure",
  });
  assert.equal(many.points[7].surveyedAt, at.toISOString());
  assert.deepEqual(many.points[8], auto.points[8]);
  // The summary now says: surveyed by hand, since a sector was moved later.
  const summary = horizonSurveySummary({
    id: "h",
    name: "H",
    mask: one,
    lastSurvey: {
      at: "2026-11-12T20:00:00.000Z",
      method: "auto-mount",
      panels: 12,
    },
  });
  assert.equal(summary.method, "manual");
  assert.equal(summary.panels, 0);
  assert.equal(summary.at, at.toISOString());
});

test("a survey on a still image (HORIZON-STILL-01): its own method", () => {
  const point = {
    azimuth: 180,
    altitude: 22,
    surveyedAt: "2026-11-10T20:00:00.000Z",
    surveyMethod: "still-image",
    surveyQuality: "uncertain",
  };
  assert.deepEqual(surveyProvenance(point), {
    method: "still-image",
    quality: "uncertain",
  });
  assert.deepEqual(
    normaliseLastSurvey({
      at: "2026-11-10T20:00:00.000Z",
      method: "still-image",
      panels: 2,
      azimuthSource: "compass",
    }),
    {
      at: "2026-11-10T20:00:00.000Z",
      method: "still-image",
      panels: 2,
      azimuthSource: "compass",
    },
  );
});
