import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  capturedTargetKeys,
  targetDoneIndex,
  targetDoneMatches,
  targetDoneQuery,
  targetDoneState,
  targetDoneStates,
} from "../src/target-done-state.js";

// The same file the app's test reads
// (the phone's port).
const cases = JSON.parse(
  await readFile(
    new URL("./fixtures/target-done-state-cases.json", import.meta.url),
    "utf8",
  ),
);

for (const entry of cases.states) {
  test(`a target's done state: ${entry.name}`, () => {
    const index = targetDoneIndex({
      capturedKeys: entry.capturedKeys,
      history: entry.history,
    });
    assert.equal(targetDoneState(cases.target, index), entry.state);
  });
}

for (const entry of cases.filters) {
  test(`the « Déjà faite » filter « ${entry.filter || "Toutes"} »`, () => {
    for (const state of targetDoneStates)
      assert.equal(
        targetDoneMatches(state, entry.filter),
        entry.keeps.includes(state),
        state,
      );
  });
}

test("no index (not read yet) is « pas encore », never an error", () => {
  assert.equal(targetDoneState(cases.target, null), "none");
  assert.equal(targetDoneState(cases.target, undefined), "none");
});

test("the catalogue is asked with the keys of both kinds, sorted", () => {
  const index = targetDoneIndex({
    capturedKeys: ["M 42", "M 31"],
    history: [{ id: "NGC 7000", outcome: "observed", mode: "visual" }],
  });
  assert.deepEqual(targetDoneQuery(index, "both"), {
    done: "both",
    photoKeys: "m31,m42",
    visualKeys: "ngc7000",
  });
  assert.deepEqual(targetDoneQuery(index, ""), {});
  assert.deepEqual(targetDoneQuery(index, "anything"), {});
});

test("the captures of the space name their source and their objects", () => {
  assert.deepEqual(
    capturedTargetKeys([
      { id: "a", stellarium: { source: "M 31" }, objects: ["NGC 224"] },
      { id: "b", objects: ["M 42"] },
      null,
    ]),
    ["M 31", "NGC 224", "M 42"],
  );
});
