// The merge of two places: the web's and the service's side
// of the shared fixture `places-merge.json`; the phone replays the same cases.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  mergedPlace,
  repointedPlanLocation,
} from "../src/planner/place-merge.js";

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-merge.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const json = (value) => JSON.parse(JSON.stringify(value));
const byId = Object.fromEntries(
  fixture.cases.map((entry) => [entry.id, entry]),
);

for (const entry of fixture.cases)
  test(`places-merge.json « ${entry.id} »: the kept place, its horizons, the ids`, () => {
    assert.deepEqual(
      json(mergedPlace(entry.kept, entry.absorbed)),
      entry.expected,
    );
  });

for (const entry of fixture.planCopies)
  test(`places-merge.json plan copy « ${entry.id} »`, () => {
    const merge = byId[entry.merge];
    const { place, horizonIds } = mergedPlace(merge.kept, merge.absorbed);
    assert.deepEqual(
      json(
        repointedPlanLocation(
          entry.location,
          place,
          horizonIds,
          merge.absorbed.id,
        ),
      ),
      entry.expected,
    );
  });

test("the merge never changes its inputs", () => {
  const entry = byId["two-posts"];
  const kept = json(entry.kept);
  const absorbed = json(entry.absorbed);
  mergedPlace(kept, absorbed);
  assert.deepEqual(kept, entry.kept);
  assert.deepEqual(absorbed, entry.absorbed);
});
