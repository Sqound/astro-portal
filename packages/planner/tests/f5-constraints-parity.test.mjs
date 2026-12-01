// F5 (RESTRICTIONS-THEMES-02, the owner 25/11/2026: « On utilisateur fait un
// choix on lui laisse faire »): a plan made on the phone with a Moon distance
// of 5°, a zenith limit of 45° and a minimum height of 10° is read by the web
// as it was written, and an unrelated edit of that plan on the web sends the
// three values back intact. Before, the web read 10° and 30° (its 10–60° and
// 0–30° ranges) and the next save of the plan wrote them back over the
// phone's values.
//
// The reading is the one of the page (`validSavedState` in PlannerPage.js:
// `savedPlanConstraints`, then `normaliseMountSafety` on the plan's
// `mountSafety`); the save sends an edited plan as it is
// (`servedFormOfUntouchedPlans`).
import test from "node:test";
import assert from "node:assert/strict";
import {
  plannerConstraintOptions,
  plannerMinAltitudeSteps,
  plannerMoonSeparationSteps,
  savedPlanConstraints,
} from "../dist/planner.js";
import { normaliseMountSafety } from "../dist/constraints.js";
import {
  servedFormOfUntouchedPlans,
  servedPlanEntries,
} from "../dist/plan-revisions.js";

const phonePlan = {
  id: "plan-phone",
  name: "Nuit du téléphone",
  date: "2026-11-26",
  items: [],
  minAltitude: 10,
  moonSeparationMinimum: 5,
  moonSeparationMinimumByFilter: { "Ha/OIII": 5 },
  mountSafety: { enabled: true, zenithAvoidanceDegrees: 45 },
  revision: 3,
};

// What the page makes of a served plan (PlannerPage.js, validSavedState).
const shownOf = (plan) => ({
  ...plan,
  ...savedPlanConstraints(plan),
  mountSafety: plan.mountSafety ? normaliseMountSafety(plan.mountSafety) : null,
});

test("the web reads the phone's 10°, 5° and 45° as written", () => {
  const shown = shownOf(phonePlan);
  assert.equal(shown.minAltitude, 10);
  assert.equal(shown.moonSeparationMinimum, 5);
  assert.deepEqual(shown.moonSeparationMinimumByFilter, { "Ha/OIII": 5 });
  assert.equal(shown.mountSafety.zenithAvoidanceDegrees, 45);
});

test("an unrelated edit of the plan on the web sends the three values back intact", () => {
  const served = { plans: [phonePlan] };
  const shown = { plans: [shownOf(phonePlan)] };
  const entries = servedPlanEntries(served, shown);
  const edited = {
    plans: [{ ...shown.plans[0], name: "Renommée sur le web" }],
  };
  const [sent] = servedFormOfUntouchedPlans(edited, entries).plans;
  assert.equal(sent.name, "Renommée sur le web", "the edit goes");
  assert.equal(sent.minAltitude, 10);
  assert.equal(sent.moonSeparationMinimum, 5);
  assert.deepEqual(sent.moonSeparationMinimumByFilter, { "Ha/OIII": 5 });
  assert.equal(sent.mountSafety.zenithAvoidanceDegrees, 45);
});

test("only the physical ranges bound: 0° to 90°, 0° to 180°", () => {
  assert.equal(
    savedPlanConstraints({ moonSeparationMinimum: 200 }).moonSeparationMinimum,
    180,
  );
  assert.equal(
    savedPlanConstraints({ moonSeparationMinimum: 0 }).moonSeparationMinimum,
    0,
  );
  assert.equal(
    savedPlanConstraints({ minAltitude: 95 }, { clampMinAltitude: true })
      .minAltitude,
    90,
  );
  assert.equal(
    normaliseMountSafety({ zenithAvoidanceDegrees: 120 })
      .zenithAvoidanceDegrees,
    90,
  );
});

test("the menus keep their steps and add the plan's own value", () => {
  assert.deepEqual(
    plannerConstraintOptions(plannerMinAltitudeSteps, 10),
    [10, 20, 25, 30, 35, 40],
  );
  assert.deepEqual(
    plannerConstraintOptions(plannerMoonSeparationSteps, 5),
    [5, 15, 20, 25, 30, 35, 40, 45],
  );
  assert.equal(
    plannerConstraintOptions(plannerMoonSeparationSteps, 25),
    plannerMoonSeparationSteps,
  );
  assert.equal(
    plannerConstraintOptions(plannerMoonSeparationSteps, undefined),
    plannerMoonSeparationSteps,
  );
});
