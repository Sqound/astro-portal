// NIGHT-SEQ-1: the free offer's rule is "one plan at a time for a night".
// Only a plan still planned or running holds the night (a pending plan makes
// the quick plan "exists"); a plan that was run (executed, partial),
// abandoned or archived frees it, and the quick plan is created.
import assert from "node:assert/strict";
import test from "node:test";
import { fixture, existing } from "./quick-plan.test.mjs";
import { planCreationGate, pendingPlanSlots } from "../src/capability-gates.js";

const selected = new Set(["t00", "t01"]);
const date = existing.date;

for (const status of ["executed", "partial", "abandoned", "archived"]) {
  test(`a ${status} plan puts the night back at the person's disposal`, async () => {
    const { action } = fixture({
      plans: [{ ...existing, id: "gone", status }],
    });
    assert.equal((await action.create(selected)).kind, "created");
  });
}

test("a run plan of another night does not take this one", async () => {
  const { action } = fixture({
    plans: [{ ...existing, id: "ran", status: "executed", date: "2026-10-13" }],
  });
  assert.equal((await action.create(selected)).kind, "created");
});

test("Advanced Planning (planner.multiple) makes a second plan after a run night", async () => {
  const { action } = fixture({
    plans: [{ ...existing, id: "ran", status: "executed" }],
    multiple: true,
    signedIn: true,
  });
  assert.equal((await action.create(selected)).kind, "created");
});

test("a pending plan beside a run plan still holds the night", async () => {
  const { action, events } = fixture({
    plans: [existing, { ...existing, id: "ran", status: "executed" }],
  });
  assert.equal((await action.create(selected)).kind, "exists");
  assert.deepEqual(events, []);
});

test("the gate and the slot count read the same rule", () => {
  const capabilities = { "planner.multiple": false, "sync.plan_limit": 1000 };
  const ran = [{ ...existing, id: "ran", status: "executed" }];
  assert.equal(
    planCreationGate({ capabilities, plans: ran, date }).allowed,
    true,
  );
  assert.equal(pendingPlanSlots({ capabilities, plans: ran, date }), 1);
  const planned = [existing];
  assert.equal(
    planCreationGate({ capabilities, plans: planned, date }).allowed,
    false,
  );
  assert.equal(pendingPlanSlots({ capabilities, plans: planned, date }), 0);
  // the numeric guard counts the pending plans only
  assert.equal(
    pendingPlanSlots({ capabilities, plans: ran }),
    1000,
    "an executed plan is not a slot of the guard",
  );
});

test("the dialog of a night taken by a run plan holds the offer only", async () => {
  const { quickPlanDialogData } = await import("../src/quick-plan-web.js");
  const { action } = fixture({
    plans: [{ ...existing, id: "ran", status: "partial" }],
  });
  const data = await quickPlanDialogData({
    action,
    ids: selected,
    locale: "en",
    eraseState: async () => {
      throw new Error("nothing to erase");
    },
    tonightDate: date,
  });
  assert.equal(data.taken, true);
  assert.equal(data.tonight, true);
});
