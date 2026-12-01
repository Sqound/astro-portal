// SMART-FILTERS-PRESELECTED-01 (web, aligned on the mobile rule of
// 2026-11-29): a smart telescope carries all its built-in filters, so
// choosing one for a plan ticks them all; the target then picks the one that
// serves. The filters of the telescope left go, the person's own stay; a
// choice already made (a filter unticked on purpose, a plan as it is) is
// never overwritten; a classic telescope and the filters a person fits by
// hand (a Vespera's) are left as they are. The profiles are
// `common-equipment-profiles.json`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  carriedBuiltInFilterIds,
  equipmentWithBuiltInFilters,
} from "../src/built-in-filters-preselection.js";
import { telescopeProfiles } from "../src/planner.js";

const s50 = ["filter-seestar-s50-uvir", "filter-seestar-s50-duoband"];
const dwarf3 = [
  "filter-dwarf-3-vis",
  "filter-dwarf-3-astro",
  "filter-dwarf-3-dual-band",
];
// A classic tube of « Mon matériel », and the person's copy of a Seestar S50.
const telescopes = [
  ...telescopeProfiles,
  { id: "eq-tube", name: "Lunette 80/480" },
  { id: "eq-s50", name: "Ma S50", profileId: "seestar-s50" },
];
const choose = (current, telescopeId, options = {}) =>
  equipmentWithBuiltInFilters({
    current,
    next: { ...current, telescopeId },
    telescopes,
    ...options,
  });

test("a smart telescope newly chosen: all its built-in filters ticked, the person's own kept", () => {
  const next = choose(
    { mode: "imaging", telescopeId: "eq-tube", filterIds: ["mine-ha"] },
    "seestar-s50",
  );
  assert.deepEqual(next.filterIds, ["mine-ha", ...s50]);
  assert.equal(next.telescopeId, "seestar-s50");
});

test("from one smart telescope to another: the filters of the one left go", () => {
  const next = choose(
    { telescopeId: "seestar-s50", filterIds: [...s50, "mine-ha"] },
    "dwarf-3",
  );
  assert.deepEqual(next.filterIds, ["mine-ha", ...dwarf3]);
});

test("the person's copy of a smart telescope ticks the maker's built-in filters", () => {
  assert.deepEqual(
    choose({ telescopeId: "", filterIds: [] }, "eq-s50").filterIds,
    s50,
  );
});

test("the same telescope, or a patch that sets the filters itself: nothing changes", () => {
  // The duo-band filter unticked on purpose stays unticked.
  const current = { telescopeId: "seestar-s50", filterIds: [s50[0]] };
  assert.deepEqual(
    equipmentWithBuiltInFilters({
      current,
      next: { ...current, cameraId: "x" },
      telescopes,
    }),
    { ...current, cameraId: "x" },
  );
  const restored = {
    telescopeId: "seestar-s50",
    filterIds: ["mine-ha"],
  };
  assert.deepEqual(
    equipmentWithBuiltInFilters({
      current: { telescopeId: "eq-tube", filterIds: [] },
      next: restored,
      telescopes,
      filtersSetByPatch: true,
    }),
    restored,
  );
});

test("a classic telescope: nothing ticked, nothing removed", () => {
  const current = { telescopeId: "", filterIds: ["mine-ha"] };
  assert.deepEqual(choose(current, "eq-tube"), {
    ...current,
    telescopeId: "eq-tube",
  });
});

test("a Vespera's filters are fitted by hand: not ticked", () => {
  assert.deepEqual(carriedBuiltInFilterIds({ id: "vespera-ii" }), []);
  assert.deepEqual(
    choose({ telescopeId: "eq-tube", filterIds: [] }, "vespera-ii").filterIds,
    [],
  );
  assert.deepEqual(carriedBuiltInFilterIds({ id: "seestar-s50" }), s50);
  assert.deepEqual(carriedBuiltInFilterIds({ id: "vaonis-stellina" }), [
    "filter-stellina-light-pollution",
  ]);
  assert.deepEqual(carriedBuiltInFilterIds(null), []);
});

test("the planner page applies the rule to the plan's equipment, never to a plan as it is", () => {
  const page = readFileSync(
    new URL("../src/components/PlannerPage.js", import.meta.url),
    "utf8",
  );
  const patch = page.slice(
    page.indexOf("const updateEquipmentPatch = (patch) => {"),
    page.indexOf("const chooseNightSpan = (nightSpan) => {"),
  );
  assert.match(
    patch,
    /equipmentWithBuiltInFilters\(\{\s*current: current\.equipment,\s*next: \{ \.\.\.current\.equipment, \.\.\.patch \},\s*telescopes: plannerTelescopeOptionsRef\.current,\s*filtersSetByPatch: "filterIds" in patch,\s*\}\)/,
  );
});
