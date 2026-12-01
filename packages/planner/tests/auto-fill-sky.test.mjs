// CIBLES-PROPOSEES-CODE-01 (the bench of 22/11/2026: a Seestar plan held in
// 38° of sky; a plan of « Toute la nuit » empty at dusk): « Idéal » spreads a
// night over the sky, and never leaves the start of the window empty while
// it can still take a target there.
import assert from "node:assert/strict";
import test from "node:test";
import { autoFillRule } from "../src/auto-fill.js";
import { suggestNight } from "../src/suggest-night.js";
import { at, night } from "./helpers/suggestion-cases.mjs";

const card = (
  id,
  { ra, dec, score, centre, from = 0, to = 720, minutes = 120 },
) => ({
  card: {
    target: {
      id,
      designation: id.toUpperCase(),
      title: "",
      coordinate: { ra, dec },
      skyTarget: { typeKey: "" },
    },
    integration: { available: true, recommendedMinutes: minutes },
    visibilityWindows: [{ start: at(from), end: at(to) }],
    series: [0, 180, 360, 540, 720].map((minute) => ({
      time: at(minute),
      altitude: 80 - Math.abs(minute - centre) / 20,
    })),
  },
  score: { total: score, max: 100 },
});
const request = (candidates, count) => ({
  night,
  candidates,
  mode: "imaging",
  count,
  layout: "night",
  hourly: [],
  moonSeries: [],
});
const ids = (proposal) => proposal.items.map((item) => item.target.id).sort();

test("the rule's settings are written once", () => {
  assert.equal(autoFillRule.skyNearDegrees, 30);
  assert.equal(autoFillRule.skyNearMaximum, 2);
  assert.equal(autoFillRule.openingCandidates, 20);
});

test("a third target near two already chosen gives its place to one elsewhere in the sky", () => {
  const candidates = [
    card("aur", { ra: 79, dec: 34, score: 99, centre: 120 }),
    card("tau", { ra: 57, dec: 24, score: 98, centre: 300 }),
    card("per", { ra: 52, dec: 31, score: 97, centre: 480 }),
    card("cyg", { ra: 314, dec: 44, score: 80, centre: 600 }),
  ];
  assert.deepEqual(ids(suggestNight(request(candidates, 3))), [
    "aur",
    "cyg",
    "tau",
  ]);
});

test("with nothing elsewhere in the sky, the night is filled all the same", () => {
  const candidates = [
    card("aur", { ra: 79, dec: 34, score: 99, centre: 120 }),
    card("tau", { ra: 57, dec: 24, score: 98, centre: 300 }),
    card("per", { ra: 52, dec: 31, score: 97, centre: 480 }),
  ];
  assert.equal(suggestNight(request(candidates, 3)).items.length, 3);
});

test("a target that opens the window is never passed over for the sky", () => {
  const candidates = [
    card("tau", { ra: 57, dec: 24, score: 99, centre: 300 }),
    card("per", { ra: 52, dec: 31, score: 98, centre: 480 }),
    card("aur", { ra: 79, dec: 34, score: 97, centre: 0, to: 200 }),
  ];
  const proposal = suggestNight(request(candidates, 3));
  assert.equal(proposal.items[0].target.id, "aur");
  assert.equal(proposal.items[0].startMinute, 0);
});
