// HORIZON-OBSTACLE-HAUT-CODE-02: the web's visibility readers never count the
// sky above a sector « au moins » (`atLeast`) as clear — a target there is
// hidden by the horizon, as the phone's readers say (`places-at-least.json`).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { horizonTargetState } from "planner/horizon-projection.js";
import { horizonsSeeingTarget } from "planner/tonight-horizon-posts.js";

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-at-least.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const mask = fixture.phoneWrites.mask;
const plain = {
  ...mask,
  points: mask.points.map(({ atLeast: _bound, ...point }) => point),
};

test("a target over the bound of a sector « au moins » is hidden, not clear", () => {
  const point = { altitude: 60, azimuth: 180, moonSeparation: 90 };
  assert.equal(horizonTargetState({ point, mask }).blocked, true);
  assert.equal(horizonTargetState({ point, mask: plain }).blocked, false);
  // Elsewhere, nothing changes.
  const east = { altitude: 20, azimuth: 90, moonSeparation: 90 };
  assert.equal(horizonTargetState({ point: east, mask }).blocked, false);
});

test("« Ce soir » names the post whose line is known, not the one « au moins »", () => {
  const place = { horizons: [fixture.phoneWrites, { ...fixture.secondPost }] };
  const series = [
    { time: "2026-11-21T22:00:00.000Z", altitude: 70, azimuth: 180 },
  ];
  const window = {
    start: "2026-11-21T21:00:00.000Z",
    end: "2026-11-21T23:00:00.000Z",
  };
  assert.deepEqual(
    horizonsSeeingTarget(place, series, window).map((horizon) => horizon.id),
    [fixture.secondPost.id],
  );
});
