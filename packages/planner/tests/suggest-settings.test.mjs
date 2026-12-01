// The settings of the suggestions beyond the filters.
import assert from "node:assert/strict";
import test from "node:test";
import { autoFillNight } from "../src/auto-fill.js";
import { candidate, night } from "./helpers/suggestion-cases.mjs";
import {
  normalizeSuggestFilters,
  suggestEngineOptions,
  suggestFilterDefaults,
  suggestFiltersActiveCount,
} from "../src/suggest-filters.js";
import {
  targetIdsTakenOnNight,
  targetPlansTakenOnNight,
} from "../src/night-taken-targets.js";

test("the defaults are today: nothing counts, nothing is written", () => {
  assert.deepEqual(Object.keys(normalizeSuggestFilters(null)), [
    "catalogues",
    "families",
    "periods",
    "values",
  ]);
  assert.equal(suggestFiltersActiveCount(null), 0);
  assert.deepEqual(suggestEngineOptions(null), {});
  assert.deepEqual(
    suggestFilterDefaults("visual"),
    normalizeSuggestFilters(null),
  );
});

test("each departure counts one and is read back; unknown values fall back", () => {
  const raw = {
    sortBy: "margin",
    doneTargets: "after",
    diversify: false,
    otherPlans: "show",
    visualDifficult: "hide",
    catalogues: ["NGC"],
  };
  assert.equal(suggestFiltersActiveCount(raw), 6);
  assert.equal(suggestFiltersActiveCount(raw, "visual"), 6);
  assert.deepEqual(normalizeSuggestFilters(normalizeSuggestFilters(raw)), {
    ...normalizeSuggestFilters(null),
    ...raw,
  });
  assert.deepEqual(suggestEngineOptions(raw), {
    sortBy: "margin",
    doneTargets: "after",
    diversify: false,
    otherPlans: "show",
    visualDifficult: "hide",
  });
  assert.equal(
    suggestFiltersActiveCount({
      sortBy: "nope",
      doneTargets: 3,
      diversify: "x",
      otherPlans: null,
      visualDifficult: "later",
    }),
    0,
  );
});

test("the plans that hold the other targets of the night, by target", () => {
  const plans = [
    { id: "p1", date: "d", items: [{ id: "M42" }, { id: "M31" }] },
    { id: "p2", date: "d", items: [{ id: "M42" }, { id: "M45" }] },
    { id: "p3", date: "d", status: "abandoned", items: [{ id: "M1" }] },
  ];
  assert.deepEqual(
    targetPlansTakenOnNight(plans, { date: "d", exceptPlanId: "p9" }),
    { M42: "p1", M31: "p1", M45: "p2" },
  );
  assert.deepEqual(targetIdsTakenOnNight(plans, { date: "d" }), [
    "M31",
    "M42",
    "M45",
  ]);
});

test("sortBy sorts the whole list before its page of ten is cut", () => {
  const candidates = Array.from({ length: 24 }, (_, i) => {
    const c = candidate(`w${i}`, { score: 100 - i });
    return { ...c, card: { ...c.card, maxAltitude: 30 + i } };
  });
  const options = { night, candidates, mode: "imaging", layout: "list" };
  const byScore = autoFillNight(options);
  assert.deepEqual(
    byScore.items.map((i) => i.target.id).sort(),
    Array.from({ length: 10 }, (_, i) => `w${i}`).sort(),
  );
  const byAltitude = autoFillNight({ ...options, sortBy: "altitude" });
  assert.deepEqual(
    byAltitude.items.map((i) => i.target.id),
    Array.from({ length: 10 }, (_, i) => `w${23 - i}`),
  );
});

test("a list of a single type is not capped at three", () => {
  const candidates = Array.from({ length: 12 }, (_, i) =>
    candidate(`p${i}`, { score: 100 - i, type: "Galaxie" }),
  );
  const list = autoFillNight({
    night,
    candidates,
    mode: "imaging",
    layout: "list",
  });
  assert.equal(list.items.length, 10);
});
