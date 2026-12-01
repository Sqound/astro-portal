// HORIZONS-04-WEB: the rules the web's screens follow for the horizons of
// one place — rename, remove, a new one, the editor's horizon, the plan's
// horizon chosen with its place and shown beside it, what a view draws, and
// the leave guard horizon by horizon. Synthetic places.
import assert from "node:assert/strict";
import test from "node:test";
import {
  combineHorizonMasks,
  normaliseHorizonMask,
  placeHorizons,
} from "../dist/planner/horizon-mask.js";
import {
  horizonEditorAdd,
  horizonEditorRename,
  horizonEditorSelect,
  horizonEditorStart,
  horizonEditorWritten,
  horizonRowFacts,
  horizonShownName,
  nextHorizonName,
  placeTakesAnotherHorizon,
  placeWithHorizons,
  planHorizonShownName,
  preferredPlanHorizonId,
  removePlaceHorizon,
  renamePlaceHorizon,
  shownHorizon,
} from "../dist/planner/place-horizon-edits.js";
import { placeHasUnsavedChoices } from "../dist/planner/place-leave-guard.js";

// A mask raised to `altitude` between `from` and `to` (degrees of azimuth),
// those sectors surveyed at `at`.
const mask = (from, to, altitude, at = null) => ({
  enabled: true,
  points: Array.from({ length: 36 }, (_, index) => {
    const azimuth = index * 10;
    const raised = azimuth >= from && azimuth <= to;
    return {
      azimuth,
      altitude: raised ? altitude : 0,
      ...(raised && at ? { surveyedAt: at } : {}),
    };
  }),
});
const balcon = {
  id: "h-balcon",
  name: "Balcon",
  mask: mask(120, 180, 30, "2026-11-02T20:00:00.000Z"),
};
const jardin = {
  id: "h-jardin",
  name: "Jardin",
  mask: mask(60, 100, 34, "2026-10-12T20:00:00.000Z"),
};
const col = {
  id: "col",
  name: "Col des Mélèzes",
  latitude: "45",
  longitude: "-30",
  timeZone: "Etc/GMT+2",
  horizons: [balcon, jardin],
  horizonMask: combineHorizonMasks([balcon, jardin]),
  horizonStatus: "verified",
};

test("a horizon renamed keeps its mask, the combined mask is written again beside the horizons", () => {
  const renamed = renamePlaceHorizon(
    col,
    "h-jardin",
    "  Jardin de la maison  ",
  );
  assert.deepEqual(
    renamed.horizons.map((horizon) => horizon.name),
    ["Balcon", "Jardin de la maison"],
  );
  assert.deepEqual(renamed.horizonMask, combineHorizonMasks(renamed.horizons));
  assert.equal(renamePlaceHorizon(col, "h-jardin", "   "), col);
  assert.equal(
    renamePlaceHorizon(col, "h-jardin", "x".repeat(140)).horizons[1].name
      .length,
    100,
  );
});

test("a horizon removed takes its part out of the combined mask; the last one empties the place's horizon", () => {
  const one = removePlaceHorizon(col, "h-balcon");
  assert.deepEqual(
    one.horizons.map((horizon) => horizon.id),
    ["h-jardin"],
  );
  assert.deepEqual(one.horizonMask, combineHorizonMasks([jardin]));
  const none = removePlaceHorizon(one, "h-jardin");
  assert.deepEqual(none.horizons, []);
  assert.equal("horizonMask" in none, false);
  assert.equal(none.horizonStatus, "unverified");
  assert.equal(none.name, "Col des Mélèzes", "the place stays");
});

test("a plan's horizon never stays on a place of the library written here", () => {
  const written = placeWithHorizons(
    { ...col, horizon: { id: "h-balcon", name: "Balcon" } },
    col.horizons,
  );
  assert.equal("horizon" in written, false);
});

test("six horizons at most; a new one is numbered after the others", () => {
  assert.equal(placeTakesAnotherHorizon(col), true);
  const six = {
    ...col,
    horizons: Array.from({ length: 6 }, (_, index) => ({
      id: `h${index}`,
      name: `H${index}`,
      mask: mask(0, 10, 5),
    })),
  };
  assert.equal(placeTakesAnotherHorizon(six), false);
  assert.equal(nextHorizonName(col.horizons, "Horizon"), "Horizon 3");
  assert.equal(
    nextHorizonName([{ name: "Horizon 2" }], "Horizon"),
    "Horizon 3",
  );
});

test("the name nobody gave (« Horizon ») is shown in the page's language", () => {
  assert.equal(horizonShownName("Horizon", "地平線"), "地平線");
  assert.equal(horizonShownName("Balcon", "地平線"), "Balcon");
});

test("a horizon's row: the day of its latest survey and its highest altitude", () => {
  assert.deepEqual(horizonRowFacts(balcon), {
    surveyedAt: "2026-11-02T20:00:00.000Z",
    highest: 30,
  });
  assert.deepEqual(horizonRowFacts({ mask: mask(0, 30, 12) }), {
    surveyedAt: null,
    highest: 12,
  });
});

test("« Combiné » draws the combined mask with each horizon in grey behind it; a chip draws its own; one horizon draws as before", () => {
  const combined = shownHorizon(col, null);
  assert.deepEqual(combined.mask, combineHorizonMasks(col.horizons));
  assert.equal(combined.ghosts.length, 2);
  const chosen = shownHorizon(col, "h-jardin");
  assert.deepEqual(chosen.mask, normaliseHorizonMask(jardin.mask));
  assert.deepEqual(chosen.ghosts, []);
  const single = { ...col, horizons: [jardin], horizonMask: jardin.mask };
  assert.deepEqual(shownHorizon(single, null), {
    mask: jardin.mask,
    ghosts: [],
  });
});

test("the plan's horizon starts on the one the latest plan at the place used, else the most recently surveyed", () => {
  assert.equal(preferredPlanHorizonId(col, []), "h-balcon");
  const plans = [
    {
      date: "2026-11-03",
      location: { id: "col", horizon: { id: "h-jardin", name: "Jardin" } },
    },
    {
      date: "2026-10-01",
      location: { id: "col", horizon: { id: "h-balcon", name: "Balcon" } },
    },
    {
      date: "2026-12-01",
      location: { id: "other", horizon: { id: "h-balcon", name: "Balcon" } },
    },
  ];
  assert.equal(preferredPlanHorizonId(col, plans), "h-jardin");
  // A horizon the place no longer has is not offered again.
  assert.equal(
    preferredPlanHorizonId({ ...col, horizons: [balcon] }, plans.slice(0, 1)),
    "h-balcon",
  );
  assert.equal(preferredPlanHorizonId({ id: "bare" }, plans), null);
});

test("« Horizon : Balcon » is said beside the plan's place only when that place has several horizons", () => {
  const copy = { id: "col", horizon: { id: "h-balcon", name: "Balcon" } };
  assert.equal(planHorizonShownName(copy, [col]), "Balcon");
  assert.equal(
    planHorizonShownName(copy, [{ ...col, horizons: [balcon] }]),
    null,
  );
  assert.equal(planHorizonShownName({ id: "col" }, [col]), null);
  // A place the page does not hold: its horizon, unless nobody named it.
  assert.equal(planHorizonShownName(copy, []), "Balcon");
  assert.equal(
    planHorizonShownName(
      { id: "x", horizon: { id: "x:horizon", name: "Horizon" } },
      [],
    ),
    null,
  );
});

test("the editor opens on the plan's horizon, keeps what was drawn when it changes horizon, and writes the horizons with their combined mask", () => {
  const start = horizonEditorStart(col, { horizonId: "h-jardin" });
  assert.equal(start.editingHorizonId, "h-jardin");
  assert.deepEqual(
    start.horizonMask.points.map((point) => point.altitude),
    normaliseHorizonMask(jardin.mask).points.map((point) => point.altitude),
  );
  const drawn = { ...start, horizonMask: mask(60, 100, 40) };
  const moved = horizonEditorSelect(drawn, "h-balcon");
  assert.equal(moved.editingHorizonId, "h-balcon");
  assert.equal(
    moved.horizons.find((horizon) => horizon.id === "h-jardin").mask.points[6]
      .altitude,
    40,
    "the horizon left keeps what was drawn on it",
  );
  const written = horizonEditorWritten(moved);
  assert.equal(written.horizons.length, 2);
  assert.deepEqual(written.horizonMask, combineHorizonMasks(written.horizons));
  // Renamed and a new one.
  const renamed = horizonEditorRename(moved, "h-balcon", "Balcon nord");
  const added = horizonEditorAdd(renamed, { id: "h-new", name: "Horizon 3" });
  assert.equal(added.editingHorizonId, "h-new");
  assert.deepEqual(
    horizonEditorWritten(added).horizons.map((horizon) => horizon.name),
    ["Balcon nord", "Jardin", "Horizon 3"],
  );
});

test("« Relever un autre horizon » opens the editor on a new horizon; a place without horizons writes its one mask as before", () => {
  const start = horizonEditorStart(col, {
    added: { id: "h-new", name: "Horizon 3" },
  });
  assert.equal(start.horizons.length, 3);
  assert.equal(start.editingHorizonId, "h-new");
  assert.equal(
    start.horizonMask.points.every((point) => point.altitude === 0),
    true,
  );
  const fresh = horizonEditorStart(null);
  assert.deepEqual(fresh.horizons, []);
  const drawn = { ...fresh, horizonMask: mask(0, 40, 15) };
  assert.deepEqual(Object.keys(horizonEditorWritten(drawn)), ["horizonMask"]);
  // A lone horizon left with nothing drawn: no horizon, as before.
  const lone = horizonEditorStart({
    ...col,
    horizons: [jardin],
    horizonMask: jardin.mask,
  });
  assert.deepEqual(
    horizonEditorWritten({ ...lone, horizonMask: mask(0, 0, 0) }).horizons,
    [],
  );
});

test("the leave guard asks once any horizon changed, and not for a new horizon left blank", () => {
  const start = { ...col, ...horizonEditorStart(col) };
  assert.equal(placeHasUnsavedChoices({ place: col, draft: start }), false);
  // The second horizon drawn after the first was left as it was.
  const second = horizonEditorSelect(start, "h-jardin");
  assert.equal(placeHasUnsavedChoices({ place: col, draft: second }), false);
  assert.equal(
    placeHasUnsavedChoices({
      place: col,
      draft: { ...second, horizonMask: mask(60, 100, 50) },
    }),
    true,
  );
  assert.equal(
    placeHasUnsavedChoices({
      place: col,
      draft: horizonEditorRename(second, "h-balcon", "Balcon nord"),
    }),
    true,
  );
  const blank = horizonEditorAdd(start, { id: "h-new", name: "Horizon 3" });
  assert.equal(placeHasUnsavedChoices({ place: col, draft: blank }), false);
  assert.equal(
    placeHasUnsavedChoices({
      place: col,
      draft: { ...blank, horizonMask: mask(200, 220, 20) },
    }),
    true,
  );
});

test("the library keeps what the sheet writes: horizons and combined mask agree", async () => {
  const { libraryPlaceHorizons } =
    await import("../dist/planner/horizon-mask.js");
  const written = renamePlaceHorizon(col, "h-balcon", "Balcon nord");
  const kept = libraryPlaceHorizons(written);
  assert.deepEqual(
    kept.horizons.map((horizon) => horizon.name),
    ["Balcon nord", "Jardin"],
  );
  assert.deepEqual(placeHorizons(kept).length, 2);
});
