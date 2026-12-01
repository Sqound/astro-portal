// « One plan at a time for a night » on the web, as on the phone. Only a plan still
// planned or running holds a night: a plan that is over -- executed, partial,
// abandoned, archived, or pending with a closure written on a phone
// (`closedAs`, kept until its debriefing) -- frees it, for the creation gate
// and for the slots of a held-back night. Two plans planned for one night stay
// refused. The neutral words of a server without offers say the new rule and
// never « un plan par nuit ».
import assert from "node:assert/strict";
import test from "node:test";
import {
  HELD_COPY,
  pendingPlanSlots,
  planCreationGate,
} from "../dist/capability-gates.js";
import { quickPlanCopy } from "../dist/quick-plan-messages.js";

const capabilities = { "planner.multiple": false, "sync.plan_limit": 1000 };
const night = "2030-01-01";

for (const closedAs of ["executed", "partial", "abandoned", "archived"]) {
  test(`a pending plan closed on a phone (« ${closedAs} ») frees its night`, () => {
    const plans = [{ id: "a", date: night, status: "pending", closedAs }];
    assert.deepEqual(
      planCreationGate({ capabilities, plans, date: night, signedIn: true }),
      { allowed: true, refusal: null },
    );
    assert.equal(pendingPlanSlots({ capabilities, plans, date: night }), 1);
  });
}

for (const status of ["executed", "partial", "abandoned", "archived"]) {
  test(`a plan « ${status} » frees its night`, () => {
    const plans = [{ id: "a", date: night, status }];
    assert.equal(
      planCreationGate({ capabilities, plans, date: night, signedIn: true })
        .allowed,
      true,
    );
    assert.equal(pendingPlanSlots({ capabilities, plans, date: night }), 1);
  });
}

test("a plan planned or running holds the night and is refused", () => {
  const plans = [
    { id: "a", date: night, status: "pending", closedAs: "partial" },
    { id: "b", date: night, status: "pending" },
  ];
  assert.deepEqual(
    planCreationGate({ capabilities, plans, date: night, signedIn: true }),
    { allowed: false, refusal: "planLimit" },
  );
  assert.deepEqual(
    planCreationGate({ capabilities, plans, date: night, signedIn: false }),
    { allowed: false, refusal: "planLimitLocal" },
  );
  assert.equal(pendingPlanSlots({ capabilities, plans, date: night }), 0);
});

test("with Advanced Planning, several plans at once", () => {
  const plans = [{ id: "b", date: night, status: "pending" }];
  assert.equal(
    planCreationGate({
      capabilities: { ...capabilities, "planner.multiple": true },
      plans,
      date: night,
    }).allowed,
    true,
  );
});

test("the neutral words say one plan at a time, in every language", () => {
  for (const [locale, copy] of Object.entries(HELD_COPY)) {
    for (const text of [copy.planLimit, copy.planLimitLocal]) {
      assert.doesNotMatch(text, /un plan par nuit|one plan per night/i, locale);
      assert.doesNotMatch(text, /gratuit|libre|sans achat|free/i, locale);
    }
  }
  assert.match(HELD_COPY.fr.planLimit, /un seul plan à la fois par nuit/);
  assert.match(HELD_COPY.en.planLimit, /one plan at a time per night/);
  assert.match(
    quickPlanCopy("fr").planExistsIntro,
    /^Un seul plan à la fois par nuit : un plan terminé libère la nuit\.$/,
  );
});
