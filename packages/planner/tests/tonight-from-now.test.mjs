// TONIGHT-FROM-NOW-01 (B10): at 23:37 « Cette nuit » does not propose targets
// whose window ended at 22:00. The list is made from now once the night runs;
// what is left of a short window goes last with the minutes it has.
import assert from "node:assert/strict";
import test from "node:test";
import { suggestionPeriodSpansFromNow } from "../src/suggest-filters.js";
import {
  shortWindowMinutes,
  suggestionListFromNow,
} from "../src/suggest-span.js";
import {
  tonightListStepOf,
  tonightSuggestions,
} from "../src/tonight-suggestions.js";
import { tonightWords } from "../src/tonight-words.js";
import { at, base, candidate, night } from "./helpers/suggestion-cases.mjs";

// The helper night begins at 19:00 UTC and lasts twelve hours: the simulated
// clock is that night's 18 h (before dusk), 22 h, 23 h 37 and 03 h wall clock.
const clock = (hour, minute = 0) =>
  Date.UTC(2026, 9, hour >= 19 ? 14 : 15, hour, minute);
const early = candidate("early", { from: 0, to: 180, score: 99, centre: 90 });
const late = candidate("late", { from: 200, to: 720, score: 70, centre: 600 });
const options = {
  ...base,
  candidates: [early, late],
  place: { id: "test", latitude: 45, longitude: -30 },
  date: "2026-10-14",
  night: { darkStart: night.start, darkEnd: night.end, moonSeries: [] },
};
const ids = (proposal) => proposal.candidates.map((entry) => entry.id);

test("the spans are narrowed to now while the night runs, never before or after", () => {
  assert.equal(
    suggestionPeriodSpansFromNow(night, [], clock(18)),
    null,
    "before dusk: the whole night",
  );
  assert.deepEqual(suggestionPeriodSpansFromNow(night, [], clock(22)), [
    { start: at(180), end: night.end },
  ]);
  assert.deepEqual(
    suggestionPeriodSpansFromNow(night, [], Date.parse(at(900))),
    null,
  );
  // « Début » ticked while the first third is already over: nothing left.
  assert.deepEqual(
    suggestionPeriodSpansFromNow(night, ["start"], Date.parse(at(300))),
    [],
  );
});

test("at 23 h 37 a target whose window ended at 22 h is not proposed", () => {
  const at2337 = clock(23, 37);
  const proposal = tonightSuggestions({ ...options, now: at2337 });
  assert.deepEqual(ids(proposal), ["late"]);
  for (const entry of proposal.candidates)
    assert.ok(Date.parse(entry.windowStart) >= at2337 - 60000);
  assert.equal(proposal.candidates[0].fromNow, true);
});

test("before the night, the list is the night's; at 18 h both targets", () => {
  assert.deepEqual(
    ids(tonightSuggestions({ ...options, now: clock(18) })).sort(),
    ["early", "late"],
  );
});

test("a window that ends in twenty minutes goes last, with its minutes", () => {
  const closing = candidate("closing", {
    from: 0,
    to: 210,
    score: 99,
    centre: 90,
  });
  const proposal = tonightSuggestions({
    ...options,
    candidates: [closing, late],
    now: Date.parse(at(190)),
  });
  assert.deepEqual(ids(proposal), ["late", "closing"]);
  assert.equal(proposal.candidates[1].endsInMinutes, 20);
  assert.equal(proposal.candidates[0].endsInMinutes, null);
});

test("the words say « from now » and what is left of a short window", () => {
  const overview = {
    state: "ready",
    place: { name: "Test" },
    date: options.date,
    night: {
      darkness: "astronomical",
      start: night.start,
      end: night.end,
      minutes: 720,
    },
    timeline: {
      start: night.start,
      end: night.end,
      darkStart: night.start,
      darkEnd: night.end,
      moonUp: [],
    },
    moon: { event: "down", illumination: 17 },
    plans: [],
    candidates: [
      {
        id: "a",
        designation: "A",
        name: "",
        windowStart: at(190),
        windowEnd: at(500),
        maxAltitude: 60,
        note: { kind: "moon-down" },
        score: null,
        fromNow: true,
        endsInMinutes: null,
      },
      {
        id: "b",
        designation: "B",
        name: "",
        windowStart: at(190),
        windowEnd: at(210),
        maxAltitude: 30,
        note: { kind: "moon-down" },
        score: null,
        fromNow: true,
        endsInMinutes: 20,
      },
    ],
  };
  const words = tonightWords(overview, { locale: "fr", timeZone: "UTC" });
  assert.match(words.candidates[0].window, /^Dès maintenant → /);
  assert.equal(words.candidates[0].endsIn, "");
  assert.equal(words.candidates[1].endsIn, "Plus que 20 min de fenêtre");
});

test("the list rule, at the four clocks of the brief", () => {
  const items = [
    { target: { id: "a" }, bestWindow: { start: at(0), end: at(600) } },
    { target: { id: "b" }, bestWindow: { start: at(0), end: at(190) } },
  ];
  const listAt = (minute) =>
    suggestionListFromNow({
      nowItems: items,
      night,
      now: Date.parse(at(minute)),
      shortMinutes: shortWindowMinutes(false),
    }).map((item) => [item.target.id, item.endsInMinutes ?? null]);
  assert.deepEqual(listAt(-60), [
    ["a", null],
    ["b", null],
  ]);
  assert.deepEqual(listAt(180), [
    ["a", null],
    ["b", 10],
  ]);
  assert.equal(shortWindowMinutes(true), 20);
});

// NIGHT-PROGRESS-PERF-01: the list is made from the start of its ten-minute
// step, as the app (`tonightListStepOf`): 23:31 and 23:39 are 23:30, 23:41 is
// 23:40.
test("the moment of the list is the start of its ten-minute step", () => {
  const utc = (h, m) => Date.UTC(2026, 8, 22, h, m);
  assert.equal(tonightListStepOf(utc(21, 31)), utc(21, 30));
  assert.equal(tonightListStepOf(utc(21, 39)), utc(21, 30));
  assert.equal(tonightListStepOf(utc(21, 41)), utc(21, 40));
  assert.equal(tonightListStepOf(utc(21, 40)), utc(21, 40));
});
