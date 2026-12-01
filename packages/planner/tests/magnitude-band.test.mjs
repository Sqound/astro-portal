import assert from "node:assert/strict";
import test from "node:test";
import { isBlueMagnitude, magnitudeBandOf } from "../src/magnitude-band.js";
import { planTargetSheetWords } from "../src/plan-target-words.js";
import { targetPhotoViewerWords } from "../src/target-photo-viewer-words.js";
import { factsCharacteristics } from "../src/target-facts-model.js";
import {
  decodeTargetIndex,
  framingSearchTarget,
} from "../src/framing-target-search.js";
import { tonightVisualFactsLine } from "../src/tonight-suggestions-mode.js";

// CATALOGUE-DATA-02: a B magnitude is written « mag. B 11,1 », never « mag
// 11,1 »; a V magnitude, or one of unknown band, keeps its old writing.

test("the band is read from a knowledge, an index row or a planner candidate", () => {
  assert.equal(magnitudeBandOf({ magnitudeBand: "B" }), "B");
  assert.equal(magnitudeBandOf({ integratedMagnitudeBand: "V" }), "V");
  assert.equal(magnitudeBandOf({}, { magnitudeBand: "B" }), "B");
  assert.equal(magnitudeBandOf({ magnitudeBand: "x" }, null), null);
  assert.equal(isBlueMagnitude({ magnitudeBand: "B" }), true);
  assert.equal(isBlueMagnitude({ magnitudeBand: "V" }), false);
  assert.equal(isBlueMagnitude(undefined, {}), false);
});

const item = { designation: "IC 63", name: null };
const sheet = (target, locale = "fr") =>
  planTargetSheetWords({
    item: { ...item, target },
    night: null,
    knowledge: target.knowledge,
    locale,
    at: new Date("2026-11-10T20:00:00Z"),
  }).facts;

test("the plan sheet's facts line says « mag. B » for a B magnitude and « magnitude » otherwise", () => {
  const blue = sheet({
    integratedMagnitude: 11.1,
    integratedMagnitudeBand: "B",
  });
  assert.match(blue, /mag\. B 11,1/);
  assert.doesNotMatch(blue, /magnitude 11/);
  assert.match(
    sheet({ integratedMagnitude: 7.6, integratedMagnitudeBand: "V" }),
    /magnitude 7,6/,
  );
  assert.match(sheet({ integratedMagnitude: 7.6 }), /magnitude 7,6/);
  assert.match(
    sheet({ integratedMagnitude: 11.1, integratedMagnitudeBand: "B" }, "en"),
    /mag\. B 11\.1/,
  );
});

test("the photo viewer's chip says « mag. B » for a B magnitude", () => {
  const chips = (target) =>
    targetPhotoViewerWords({ target, locale: "fr" }).chips;
  assert.ok(
    chips({ integratedMagnitude: 11.1, integratedMagnitudeBand: "B" }).includes(
      "mag. B 11,1",
    ),
  );
  assert.ok(chips({ integratedMagnitude: 7.6 }).includes("mag. 7,6"));
});

test("the facts tile of the catalogue card is labelled « Magnitude B » for a B magnitude", () => {
  const tile = (target) =>
    factsCharacteristics({ target }, "fr").find((t) => t.key === "magnitude");
  assert.equal(
    tile({ integratedMagnitude: 11.1, integratedMagnitudeBand: "B" }).label,
    "Magnitude B",
  );
  assert.equal(
    tile({ integratedMagnitude: 11.1, integratedMagnitudeBand: "B" }).value,
    "11,1",
  );
  assert.equal(tile({ integratedMagnitude: 7.6 }).label, "Magnitude");
});

test("the framing search keeps the band of an index row, and the candidate carries it", () => {
  const document = {
    v: 1,
    types: [["Galaxie", "Galaxie"]],
    constellations: [],
    fields: [
      "id",
      "designation",
      "ra",
      "dec",
      "sizeArcmin",
      "magnitude",
      "type",
      "magnitudeBand",
    ],
    rows: [
      ["a", "NGC 891", 2.37, 42.3, [13, 3], 10, 0, "B"],
      ["b", "M 13", 16.7, 36.4, [20, 20], 5.8, 0, "V"],
    ],
  };
  const { targets: rows } = decodeTargetIndex(document);
  assert.equal(rows[0].magnitudeBand, "B");
  assert.equal(rows[1].magnitudeBand, null);
  const target = framingSearchTarget(rows[0]);
  assert.equal(target.integratedMagnitudeBand, "B");
  assert.equal(
    "integratedMagnitudeBand" in framingSearchTarget(rows[1]),
    false,
  );
});

test("the tonight line says « mag. B » for a B magnitude", () => {
  const line = (target) => tonightVisualFactsLine("fr", target);
  assert.match(
    line({ integratedMagnitude: 5.8, integratedMagnitudeBand: "B" }) || "",
    /mag\.\sB\s5,8/,
  );
  assert.match(line({ integratedMagnitude: 5.8 }) || "", /Mag\s5,8/);
});

import { targetArcminLabel } from "../src/target-facts-model.js";

test("a target without a size has no size to write, never « — » or « 0′ »", () => {
  for (const none of [null, undefined, [], [null], [0, 0]])
    assert.equal(targetArcminLabel(none, "fr"), "");
  const sizeTile = factsCharacteristics(
    { target: { integratedMagnitude: 3, apparentSizeArcmin: null } },
    "fr",
  ).find((tile) => tile.key === "size");
  assert.equal(sizeTile, undefined);
});

// CATALOGUE-MAG-V-CODE-01: the visual magnitude, measured or estimated. An
// estimate is written « V ≈ 12,6 (estimée) » (« V ≈ 12,6 » where the room is
// short), never as a measured one; a catalogue without the two fields reads as
// it always did.

import {
  effectiveMagnitude,
  magnitudeReading,
  magnitudeValueKey,
} from "../src/magnitude-band.js";
import { message } from "portal/i18n.js";

const estimated = {
  integratedMagnitude: 12.3,
  integratedMagnitudeBand: "B",
  integratedMagnitudeV: 11.6,
  integratedMagnitudeVKind: "estimated",
};
const measured = {
  integratedMagnitude: 7.6,
  integratedMagnitudeBand: "V",
  integratedMagnitudeV: 7.6,
  integratedMagnitudeVKind: "measured",
};

test("« plus brillante que N » compares the visual magnitude, else the magnitude as it is", () => {
  assert.equal(effectiveMagnitude(estimated), 11.6);
  assert.equal(effectiveMagnitude(measured), 7.6);
  assert.equal(
    effectiveMagnitude({ magnitude: 12.3, magnitudeBand: "B" }),
    12.3,
  );
  assert.equal(effectiveMagnitude({ magnitude: null }), null);
  assert.equal(effectiveMagnitude({ magnitude: 12.3, magnitudeV: 11.6 }), 12.3);
  assert.equal(effectiveMagnitude(null, undefined), null);
});

test("a magnitude is read as measured, estimated or blue, an estimate never as measured", () => {
  assert.deepEqual(magnitudeReading(estimated), {
    value: 11.6,
    kind: "estimated",
  });
  assert.deepEqual(magnitudeReading(measured), {
    value: 7.6,
    kind: "measured",
  });
  assert.deepEqual(
    magnitudeReading({
      integratedMagnitude: 11.1,
      integratedMagnitudeBand: "B",
    }),
    { value: 11.1, kind: "blue" },
  );
  assert.equal(magnitudeReading({}), null);
  assert.equal(
    magnitudeValueKey(magnitudeReading(estimated), "x"),
    "magnitudeEstimatedValue",
  );
  assert.equal(
    magnitudeValueKey(magnitudeReading(estimated), "x", { short: true }),
    "magnitudeEstimatedShort",
  );
  assert.equal(magnitudeValueKey(magnitudeReading(measured), "x"), "x");
});

test("the texts of an estimate, in every language the portal ships", () => {
  assert.equal(
    message("fr", "magnitudeEstimatedValue").replace("{value}", "12,6"),
    "V ≈ 12,6 (estimée)",
  );
  assert.equal(
    message("fr", "magnitudeEstimatedShort").replace("{value}", "12,6"),
    "V ≈ 12,6",
  );
  assert.equal(
    message("en", "magnitudeEstimatedValue").replace("{value}", "12.6"),
    "V ≈ 12.6 (estimated)",
  );
  for (const locale of [
    "en",
    "fr",
    "de",
    "es",
    "it",
    "ja",
    "pt-BR",
    "ru",
    "zh-Hans",
    "zh-Hant",
  ])
    for (const key of ["magnitudeEstimatedValue", "magnitudeEstimatedShort"]) {
      const text = message(locale, key);
      assert.match(text, /\{value\}/, `${locale} ${key}`);
      assert.match(text, /V/, `${locale} ${key}`);
    }
});

test("the plan sheet, the photo viewer, the tonight line and the facts tile write an estimate as one", () => {
  assert.match(sheet(estimated), /V ≈ 11,6 \(estimée\)/);
  assert.doesNotMatch(sheet(estimated), /magnitude 11|mag\. B/);
  assert.match(sheet(measured), /magnitude 7,6/);
  assert.ok(
    targetPhotoViewerWords({ target: estimated, locale: "fr" }).chips.includes(
      "V ≈ 11,6 (estimée)",
    ),
  );
  assert.match(
    tonightVisualFactsLine("fr", estimated) || "",
    /^V\s≈\s11,6(?!\s*\(est)/,
  );
  const tile = factsCharacteristics({ target: estimated }, "fr").find(
    (entry) => entry.key === "magnitude",
  );
  assert.equal(tile.label, "Magnitude V (estimée)");
  assert.equal(tile.value, "≈ 11,6");
});

test("the framing search reads the two columns of an index row, a list row is short, and an older portal answers neither", () => {
  const fields = [
    "id",
    "designation",
    "ra",
    "dec",
    "sizeArcmin",
    "magnitude",
    "type",
    "magnitudeBand",
  ];
  const document = (extraFields, extraRow) => ({
    v: 1,
    types: [["Galaxie", "Galaxie"]],
    constellations: [],
    fields: [...fields, ...extraFields],
    rows: [["a", "NGC 7", 2.37, 42.3, [13, 3], 12.3, 0, "B", ...extraRow]],
  });
  const [withV] = decodeTargetIndex(
    document(["magnitudeV", "magnitudeVKind"], [11.6, "estimated"]),
  ).targets;
  assert.equal(withV.magnitudeV, 11.6);
  assert.equal(withV.magnitudeVKind, "estimated");
  const candidate = framingSearchTarget(withV);
  assert.equal(candidate.integratedMagnitude, 12.3);
  assert.equal(candidate.integratedMagnitudeV, 11.6);
  assert.equal(candidate.integratedMagnitudeVKind, "estimated");
  assert.equal(effectiveMagnitude(candidate), 11.6);
  const [older] = decodeTargetIndex(document([], [])).targets;
  assert.equal("magnitudeV" in older, false);
  assert.equal("integratedMagnitudeV" in framingSearchTarget(older), false);
  assert.equal(effectiveMagnitude(framingSearchTarget(older)), 12.3);
  // a value without a known nature is none
  const [odd] = decodeTargetIndex(
    document(["magnitudeV", "magnitudeVKind"], [11.6, null]),
  ).targets;
  assert.equal("magnitudeV" in odd, false);
});
