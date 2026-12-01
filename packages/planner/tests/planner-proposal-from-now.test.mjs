// PLANIFIER-NUIT-EN-COURS-01 (web, aligned on the mobile rule of 2026-11-29):
// what the planner proposes by itself for the night in progress starts now
// (the suggestions, their slots, the count of the filters, the placement of a
// target added), except when the person moved the start of the night
// themselves to before now; what the plan already holds in the past is
// neither removed nor moved; a night to come, or over, is as before. The
// clock is simulated: every instant is passed as `now`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  plannerProposalFrom,
  plannerProposalSpan,
} from "../src/suggest-span.js";
import { placeAddedItem } from "../src/spread-targets.js";
import { at, night } from "./helpers/suggestion-cases.mjs";

// The plan's sky (`planNightSpanSky`): « Définir » gives the dark night, on
// its ten-minute marks, at(0) → at(720).
const sky = (span = null) => ({
  ...(span ? { span: "custom", ...span } : { span: "astronomical" }),
  darkStart: night.start,
  darkEnd: night.end,
  bounds: { start: at(-60), end: at(780) },
});
const now = Date.parse(at(240));

test("the night in progress, whole: proposals start now, to the night's end", () => {
  assert.equal(plannerProposalFrom({ night, sky: sky(), now }), now);
  assert.deepEqual(
    plannerProposalSpan({ span: null, night, sky: sky(), now }),
    { start: at(240), end: night.end },
  );
});

test("the night in progress, span left as « Définir » gives it: from now", () => {
  const span = { start: at(0), end: at(720) };
  assert.equal(plannerProposalFrom({ night, sky: sky(span), now }), now);
  assert.deepEqual(plannerProposalSpan({ span, night, sky: sky(span), now }), {
    start: at(240),
    end: at(720),
  });
});

test("the night in progress, only its end moved by hand: from now, the end chosen kept", () => {
  const span = { start: at(0), end: at(600) };
  assert.deepEqual(plannerProposalSpan({ span, night, sky: sky(span), now }), {
    start: at(240),
    end: at(600),
  });
});

test("the night in progress, its start moved by hand to before now: the choice is kept", () => {
  // Describing what was already done: the start chosen by hand stays.
  for (const start of [at(-30), at(60)]) {
    const span = { start, end: at(720) };
    assert.equal(plannerProposalFrom({ night, sky: sky(span), now }), null);
    assert.deepEqual(
      plannerProposalSpan({ span, night, sky: sky(span), now }),
      span,
    );
  }
});

test("the night in progress, a start moved by hand to after now: that later start", () => {
  const span = { start: at(300), end: at(720) };
  assert.deepEqual(
    plannerProposalSpan({ span, night, sky: sky(span), now }),
    span,
  );
});

test("a night to come, or over: nothing changes", () => {
  const span = { start: at(60), end: at(660) };
  for (const moment of [at(-60), at(720), at(900)]) {
    const t = Date.parse(moment);
    assert.equal(plannerProposalFrom({ night, sky: sky(span), now: t }), null);
    assert.deepEqual(
      plannerProposalSpan({ span, night, sky: sky(span), now: t }),
      span,
    );
    assert.equal(
      plannerProposalSpan({ span: null, night, sky: sky(), now: t }),
      null,
    );
  }
});

// The placement of a target added (the list and the map's « Ajouter »).
const card = (id, from, to) => {
  const mid = Math.floor((from + to) / 2);
  const series = [];
  for (let minute = from; minute <= to; minute += 10)
    series.push({
      time: at(minute),
      altitude: 80 - Math.abs(minute - mid) / 5,
    });
  return {
    target: { id },
    visibilityWindows: [{ start: at(from), end: at(to) }],
    series,
    integration: {
      available: true,
      minimumMinutes: 30,
      recommendedMinutes: 90,
    },
    usableStart: at(from),
    usableEnd: at(to),
  };
};
const done = {
  id: "m42",
  target: { id: "m42" },
  startMinute: 30,
  endMinute: 120,
  durationMinutes: 90,
};

test("a target added to the night in progress is placed after now, the past of the plan untouched", () => {
  // M31 culminates at minute 240 of the night; it is minute 300.
  const t = Date.parse(at(300));
  const added = placeAddedItem({
    card: card("m31", 0, 480),
    item: { id: "m31", target: { id: "m31" } },
    items: [done],
    night,
    span: null,
    placementSpan: plannerProposalSpan({
      span: null,
      night,
      sky: sky(),
      now: t,
    }),
  });
  assert.ok(
    added.item.startMinute >= 300,
    `placed at ${added.item.startMinute}, before now`,
  );
  assert.deepEqual(added.items[0], done, "the target already done stays");
  assert.equal(added.items.length, 2);
});

test("a target added to a night to come is placed as before (its culmination)", () => {
  const t = Date.parse(at(-120));
  const placementSpan = plannerProposalSpan({
    span: null,
    night,
    sky: sky(),
    now: t,
  });
  const plain = placeAddedItem({
    card: card("m31", 0, 480),
    item: { id: "m31", target: { id: "m31" } },
    items: [done],
    night,
  });
  const added = placeAddedItem({
    card: card("m31", 0, 480),
    item: { id: "m31", target: { id: "m31" } },
    items: [done],
    night,
    placementSpan,
  });
  assert.equal(placementSpan, null);
  assert.deepEqual(added.item, plain.item);
  assert.ok(added.item.startMinute < 240);
});

test("the planner page reads the rule: suggestions, the filters' count and the add", () => {
  const page = readFileSync(
    new URL("../src/components/PlannerPage.js", import.meta.url),
    "utf8",
  );
  // The suggestions (and their slots) start from the dialog's instant.
  assert.match(
    page,
    /span: plannerProposalSpan\(\{\s*span: activeNightSpan,\s*night: \{ start: night\.start, end: night\.end \},\s*sky: nightSpanSky,\s*now: suggestAtRef\.current,\s*\}\)/,
  );
  // « Voir N cibles » counts on what is left of the night.
  assert.match(page, /spans: suggestionSpansForCount\(draft\.periods\)/);
  assert.match(page, /suggestionPeriodSpansFromNow\(/);
  // A target added is placed from now, the spread keeps the plan's span.
  assert.match(
    page,
    /placeAddedItem\(\{[\s\S]{0,400}?span: activeNightSpan,\s*placementSpan: plannerProposalSpan\(/,
  );
  assert.doesNotMatch(page, /suggestionSpanAt\(/);
});
