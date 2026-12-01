// CIBLES-PROPOSEES-CODE-01 (ETUDE-CIBLES-PROPOSEES-02, P8 and P10): once
// the night has begun, the list shows first the targets usable now, high, by
// note and height, one per sector of the sky at the head; before the night
// begins the list is the engine's, laid out by start.
import assert from "node:assert/strict";
import test from "node:test";
import {
  suggestionNowPage,
  suggestionNowPairStart,
  suggestionPositionAt,
  suggestionSector,
  suggestionsNowOrder,
} from "../src/suggestion-now-order.js";
import { tonightSuggestions } from "../src/tonight-suggestions.js";
import { at, base, night } from "./helpers/suggestion-cases.mjs";

const item = (
  id,
  { pct = 80, altitude = 60, azimuth = 0, type = "", ...rest } = {},
) => ({
  target: { id },
  type,
  score: { total: pct, max: 100 },
  rank: rest.rank ?? 1,
  fromNow: rest.fromNow ?? true,
  endsInMinutes: rest.endsInMinutes ?? null,
  visualDifficult: rest.visualDifficult ?? false,
  visualMalus: rest.visualMalus ?? 0,
  now: rest.now === undefined ? { altitude, azimuth } : rest.now,
});
const ids = (list) => list.map((entry) => entry.target.id);

test("the targets usable now come first, those at 40° or more before the lower ones", () => {
  const order = suggestionsNowOrder([
    item("later", { fromNow: false, pct: 99 }),
    item("low", { altitude: 35, azimuth: 90, pct: 99 }),
    item("high", { altitude: 55, azimuth: 180, pct: 70 }),
    item("short", { endsInMinutes: 20, pct: 99, azimuth: 270 }),
  ]);
  assert.deepEqual(ids(order), ["high", "low", "later", "short"]);
});

test("one target per sector of 45° and two of a type at most at the head, the others held behind", () => {
  const order = suggestionsNowOrder([
    item("west-a", { azimuth: 280, pct: 95 }),
    item("west-b", { azimuth: 300, pct: 94 }),
    item("east", { azimuth: 100, pct: 80 }),
    item("g1", { azimuth: 10, type: "Galaxie", pct: 90 }),
    item("g2", { azimuth: 200, type: "Galaxie", pct: 89 }),
    item("g3", { azimuth: 150, type: "Galaxie", pct: 88 }),
  ]);
  assert.deepEqual(ids(order), ["west-a", "g1", "g2", "east", "west-b", "g3"]);
});

test("the height counts up to 80° only: no bonus near the zenith", () => {
  const order = suggestionsNowOrder([
    item("zenith", { altitude: 88, azimuth: 0, pct: 80 }),
    item("eighty", { altitude: 80, azimuth: 90, pct: 81 }),
  ]);
  assert.deepEqual(ids(order), ["eighty", "zenith"]);
});

test("a difficult visual target keeps the end; the items are never copied", () => {
  const hard = item("hard", { visualDifficult: true, pct: 99 });
  const easy = item("easy", { pct: 40 });
  const order = suggestionsNowOrder([
    hard,
    item("later", { fromNow: false }),
    easy,
  ]);
  assert.deepEqual(ids(order), ["easy", "later", "hard"]);
  assert.equal(order[2], hard);
});

test("the position is read between two samples, the short way round north", () => {
  const series = [
    { time: "2026-11-15T22:00:00.000Z", altitude: 40, azimuth: 350 },
    { time: "2026-11-15T22:10:00.000Z", altitude: 44, azimuth: 10 },
  ];
  assert.deepEqual(suggestionPositionAt(series, "2026-11-15T22:05:00.000Z"), {
    altitude: 42,
    azimuth: 0,
  });
  assert.equal(suggestionPositionAt(series, "2026-11-15T23:00:00.000Z"), null);
  assert.equal(suggestionSector(359.9), 7);
  assert.equal(suggestionSector(-1), 7);
});

test("the pages go two by two: the odd page shows the first ten of the pair, the even one the rest", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5].map(suggestionNowPairStart),
    [1, 1, 3, 3, 5],
  );
  const pages = [
    Array.from({ length: 10 }, (_, i) => item(`a${i}`, { fromNow: false })),
    Array.from({ length: 10 }, (_, i) =>
      item(`b${i}`, { azimuth: 45 * (i % 8), pct: 50 }),
    ),
  ];
  const strip = (list) => list.map(({ now, ...rest }) => rest);
  const odd = suggestionNowPage({
    pages: pages.map(strip),
    tier: 1,
    seriesOf: () => [],
    now: 0,
  });
  const even = suggestionNowPage({
    pages: pages.map(strip),
    tier: 2,
    seriesOf: () => [],
    now: 0,
  });
  assert.equal(odd.length, 10);
  assert.equal(even.length, 10);
  assert.equal(new Set([...ids(odd), ...ids(even)]).size, 20);
});

// A night of twelve hours from 19:00 UTC (the helpers' night), four targets
// that stand all night, three of them in the same corner of the sky.
const card = (id, { azimuth, altitude, score, culmination }) => ({
  card: {
    target: {
      id,
      designation: id.toUpperCase(),
      title: "",
      skyTarget: { typeKey: "" },
    },
    integration: { available: true, recommendedMinutes: 60 },
    visibilityWindows: [{ start: at(0), end: at(720) }],
    series: Array.from({ length: 25 }, (_, step) => ({
      time: at(step * 30),
      altitude: altitude - Math.abs(step * 30 - culmination) / 30,
      azimuth: (azimuth + step) % 360,
    })),
  },
  score: { total: score, max: 100 },
});
const options = {
  ...base,
  candidates: [
    card("west1", { azimuth: 270, altitude: 75, score: 99, culmination: 0 }),
    card("west2", { azimuth: 275, altitude: 75, score: 98, culmination: 30 }),
    card("west3", { azimuth: 280, altitude: 75, score: 97, culmination: 60 }),
    card("east", { azimuth: 95, altitude: 70, score: 90, culmination: 600 }),
  ],
  place: { id: "test", latitude: 45, longitude: -30 },
  date: "2026-10-14",
  night: { darkStart: night.start, darkEnd: night.end, moonSeries: [] },
};
const shown = (proposal) => proposal.candidates.map((entry) => entry.id);

test("once the night runs, a target of another corner of the sky comes second", () => {
  const proposal = tonightSuggestions({ ...options, now: Date.parse(at(240)) });
  assert.deepEqual(shown(proposal).slice(0, 2), ["west1", "east"]);
  assert.deepEqual(
    tonightSuggestions({ ...options, now: Date.parse(at(240)) }),
    proposal,
    "the same entry, the same list",
  );
});

test("before the night, twilight included, the list stays the engine's, by start", () => {
  const before = tonightSuggestions({
    ...options,
    now: Date.parse(at(0)) - 60000,
  });
  const starts = before.candidates.map((entry) =>
    Date.parse(entry.windowStart),
  );
  assert.deepEqual(
    starts,
    [...starts].sort((a, b) => a - b),
  );
});
