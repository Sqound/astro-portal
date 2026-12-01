import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  combinedHorizon,
  migratedHorizonId,
  placeHorizon,
  placeHorizonDefaultName,
  placeHorizonLimit,
  placeHorizons,
  placeHorizonsAfterMaskWrite,
  planPlaceCopy,
  libraryPlaceHorizons,
} from "../src/planner/horizon-mask.js";

// Several horizons for one place: the JavaScript side of the shared fixture
// (`places-horizons.json`); the phone replays the same cases
// (the phone's port).

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-horizons.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("places-horizons.json states the limit, the neutral name and the stable id", () => {
  assert.equal(fixture.limit, placeHorizonLimit);
  assert.equal(fixture.defaultName, placeHorizonDefaultName);
  assert.equal(migratedHorizonId("place-legacy"), "place-legacy:horizon");
});

for (const entry of fixture.places)
  test(`places-horizons.json, place « ${entry.case} »: its horizons and its combined mask`, () => {
    assert.deepEqual(
      placeHorizons(entry.place).map(({ id, name }) => ({ id, name })),
      entry.horizons,
    );
    assert.deepEqual(combinedHorizon(entry.place), entry.combined);
    for (const { id } of entry.horizons)
      assert.equal(placeHorizon(entry.place, id)?.id, id);
    assert.equal(placeHorizon(entry.place, "absent"), null);
  });

for (const entry of fixture.maskWrites)
  test(`places-horizons.json, mask write « ${entry.case} »`, () => {
    assert.deepEqual(
      placeHorizonsAfterMaskWrite(entry.horizons, entry.mask, entry.placeId),
      entry.expected,
    );
  });

for (const entry of fixture.planCopies)
  test(`places-horizons.json, plan copy « ${entry.case} »`, () => {
    assert.deepEqual(
      planPlaceCopy(entry.place, entry.horizonId),
      entry.expected,
    );
    // The copy is a fixed point: copying it again changes nothing.
    assert.deepEqual(planPlaceCopy(entry.expected, null), entry.expected);
  });

for (const entry of fixture.libraryPlaces)
  test(`places-horizons.json, library place « ${entry.case} »`, () => {
    const library = libraryPlaceHorizons(entry.place);
    assert.deepEqual(library.horizons, entry.expected.horizons);
    assert.deepEqual(library.horizonMask, entry.expected.horizonMask);
    assert.equal("horizon" in library, false);
  });

test("a library place with one horizon keeps that mask as its horizonMask: nothing changes for it", () => {
  const one = fixture.places.find((entry) => entry.case === "one-horizon");
  const library = libraryPlaceHorizons(one.place);
  assert.deepEqual(library.horizonMask, one.place.horizonMask);
  assert.deepEqual(library.horizons, one.place.horizons);
});

test("a library place stored before the field becomes one horizon « Horizon », its mask unchanged", () => {
  const legacy = fixture.places.find((entry) => entry.case === "stored-before");
  const library = libraryPlaceHorizons(legacy.place);
  assert.deepEqual(
    library.horizons.map(({ id, name }) => ({ id, name })),
    legacy.horizons,
  );
  assert.deepEqual(library.horizonMask, legacy.place.horizonMask);
});

test("a library place without horizon keeps the mask it was written with", () => {
  const none = fixture.places.find((entry) => entry.case === "no-horizon");
  assert.deepEqual(libraryPlaceHorizons(none.place).horizons, []);
  assert.equal(libraryPlaceHorizons(none.place).horizonMask, null);
});

test("a library place whose one mask was edited apart from its horizons: the edit goes to the first horizon", () => {
  const two = fixture.places.find((entry) => entry.case === "two-horizons");
  const write = fixture.maskWrites.find((entry) => entry.case === "resurveyed");
  const library = libraryPlaceHorizons({
    ...two.place,
    horizonMask: write.mask,
  });
  assert.deepEqual(library.horizons, write.expected);
  assert.deepEqual(
    library.horizonMask,
    combinedHorizon({ horizons: write.expected }),
  );
});

test("horizons given without a mask are kept, their mask derived", () => {
  const two = fixture.places.find((entry) => entry.case === "two-horizons");
  const { horizonMask: _mask, ...withoutMask } = two.place;
  const library = libraryPlaceHorizons(withoutMask);
  assert.equal(library.horizons.length, 2);
  assert.deepEqual(library.horizonMask, two.combined);
});
