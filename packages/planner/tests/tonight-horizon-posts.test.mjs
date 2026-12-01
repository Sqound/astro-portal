// Tonight: the posts « Ce soir » names on a suggestion seen from
// some of the place's horizons only — the JavaScript side of the block
// `tonightVisibility` of the shared fixture `places-horizons.json`; the phone
// replays the same cases (the phone's port).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  combinedHorizonCount,
  horizonsSeeingTarget,
  onlyVisibleFromHorizons,
} from "planner/tonight-horizon-posts.js";

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-horizons.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const places = new Map(
  fixture.places.map((entry) => [entry.case, entry.place]),
);
const ids = (horizons) => (horizons ? horizons.map(({ id }) => id) : null);

test("places-horizons.json holds the cases of « Ce soir »", () => {
  assert.ok(fixture.tonightVisibility.length >= 10);
});

for (const entry of fixture.tonightVisibility)
  test(`places-horizons.json, tonight « ${entry.case} »: the posts that see the target`, () => {
    const place = places.get(entry.placeCase);
    assert.ok(place, entry.placeCase);
    assert.deepEqual(
      ids(horizonsSeeingTarget(place, entry.series, entry.window)),
      entry.seeing,
    );
    assert.deepEqual(
      ids(onlyVisibleFromHorizons(place, entry.series, entry.window)),
      entry.onlyFrom,
    );
  });

test("the window may be given as dates or epoch milliseconds", () => {
  const entry = fixture.tonightVisibility.find(
    ({ case: name }) => name === "garden-only",
  );
  const place = places.get(entry.placeCase);
  for (const convert of [(v) => new Date(v), (v) => Date.parse(v)])
    assert.deepEqual(
      ids(
        onlyVisibleFromHorizons(place, entry.series, {
          start: convert(entry.window.start),
          end: convert(entry.window.end),
        }),
      ),
      entry.onlyFrom,
    );
});

test("the line « N horizons · combinés » counts two horizons or more only", () => {
  assert.equal(combinedHorizonCount(places.get("two-horizons")), 2);
  assert.equal(combinedHorizonCount(places.get("six-horizons")), 6);
  assert.equal(combinedHorizonCount(places.get("one-horizon")), 0);
  assert.equal(combinedHorizonCount(places.get("plan-copy")), 0);
  assert.equal(combinedHorizonCount(places.get("no-horizon")), 0);
  assert.equal(combinedHorizonCount(null), 0);
});
