// HORIZONS-01-MODEL on the web: the write of a place carries its horizons
// and their combined mask, a plan keeps one horizon of its place (the first
// one by default, or the one chosen), a multi-night plan too, and two
// versions of a plan observing from two posts differ by their place. Nothing
// of it is drawn yet; the rules are the shared fixture `places-horizons.json`.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { applyNightPlace } from "portal/planner/state.js";
import { planFieldDifferences } from "portal/planner/plan-fields.js";
import { placeWriteBody, planCopyOfPlace } from "planner/places-client.js";
import { multiNightPlaceFromLocation } from "planner/projects/components/model.js";

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-horizons.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const caseOf = (list, name) =>
  fixture[list].find((entry) => entry.case === name);
const two = caseOf("places", "two-horizons");
const place = {
  ...two.place,
  latitude: String(two.place.latitude),
  longitude: String(two.place.longitude),
  kind: "private",
  note: "Clé sous le pot",
  editedAt: "2026-11-07T09:00:00.000Z",
  usage: { pendingPlans: [], pastPlans: [] },
};
const [balcon, jardin] = two.place.horizons;

test("the write of a place carries its horizons and their combined mask", () => {
  const body = placeWriteBody(place, "2026-11-07T10:00:00.000Z");
  assert.deepEqual(body.horizons, [balcon, jardin]);
  assert.deepEqual(body.horizonMask, two.combined);
  // A screen that edited the one mask: the edit goes to the first horizon.
  const write = caseOf("maskWrites", "resurveyed");
  assert.deepEqual(
    placeWriteBody(
      { ...place, horizonMask: write.mask },
      "2026-11-07T10:00:00.000Z",
    ).horizons,
    write.expected,
  );
  // A place stored before the field: one « Horizon », its mask unchanged.
  const legacy = caseOf("places", "stored-before").place;
  const legacyBody = placeWriteBody(legacy, "2026-11-07T10:00:00.000Z");
  assert.deepEqual(
    legacyBody.horizons.map(({ id, name }) => ({ id, name })),
    [{ id: "place-legacy:horizon", name: "Horizon" }],
  );
  assert.deepEqual(legacyBody.horizonMask, legacy.horizonMask);
});

test("a plan keeps one horizon of its place, without the place's own bookkeeping", () => {
  const first = planCopyOfPlace(place);
  assert.equal("horizons" in first, false);
  assert.equal("note" in first, false);
  assert.equal("usage" in first, false);
  assert.deepEqual(first.horizon, { id: balcon.id, name: "Balcon" });
  assert.deepEqual(first.horizonMask, balcon.mask);
  const chosen = planCopyOfPlace(place, jardin.id);
  assert.deepEqual(chosen.horizon, { id: jardin.id, name: "Jardin" });
  assert.deepEqual(chosen.horizonMask, jardin.mask);
  // The night's rule copies it the same way.
  const state = {
    activeNightId: "night-1",
    location: null,
    nights: [{ id: "night-1", date: "2026-11-07" }],
    plans: [{ id: "plan-1", nightId: "night-1", items: [] }],
  };
  const applied = applyNightPlace(state, place, jardin.id);
  assert.deepEqual(applied.plans[0].location.horizon, chosen.horizon);
  assert.deepEqual(applied.nights[0].location.horizonMask, jardin.mask);
  assert.equal("horizons" in applied.location, false);
});

test("a multi-night plan keeps the horizon of its plan", () => {
  const projectPlace = multiNightPlaceFromLocation(
    planCopyOfPlace(place, jardin.id),
  );
  assert.deepEqual(projectPlace.horizon, { id: jardin.id, name: "Jardin" });
  assert.deepEqual(projectPlace.horizonMask, {
    enabled: true,
    points: jardin.mask.points,
  });
  // From a place of the library: its first horizon, unless one is chosen.
  assert.equal(multiNightPlaceFromLocation(place).horizon.name, "Balcon");
  assert.equal(
    multiNightPlaceFromLocation(place, jardin.id).horizon.name,
    "Jardin",
  );
  // A plan written before the field: no horizon named.
  const legacy = caseOf("planCopies", "copy-written-before").place;
  assert.equal("horizon" in multiNightPlaceFromLocation(legacy), false);
});

test("two versions of a plan observing from two posts differ by their place", () => {
  const plan = (location) => ({ id: "plan-1", name: "Nuit", location });
  const rows = (left, right) =>
    planFieldDifferences(plan(left), plan(right)).map((row) => row.field);
  const atBalcon = planCopyOfPlace(place);
  assert.ok(
    rows(atBalcon, planCopyOfPlace(place, jardin.id)).includes("location"),
  );
  assert.ok(
    rows(atBalcon, {
      ...atBalcon,
      horizon: { id: "other", name: "Terrasse" },
    }).includes("location"),
  );
  assert.ok(!rows(atBalcon, { ...atBalcon }).includes("location"));
});
