// JOURNAL-COMPLET-CODE-02 (B3): a target the debriefing marked « À refaire »
// comes back in the evening's suggestions with its mark, never as a
// notification, and the others keep the order they had. The phone app has
// the same test.
import assert from "node:assert/strict";
import test from "node:test";
import { suggestNight } from "../src/suggest-night.js";
import { suggestDialogModel } from "../src/suggest-dialog-model.js";
import { loadSuggestionHistory } from "../src/suggest-history-client.js";
import { base } from "./helpers/suggestion-cases.mjs";

const ids = (result) => result.items.map((item) => item.target.id);
const run = (history, extra = {}) =>
  suggestNight({ ...base, count: "all", history, ...extra });
// The one target a request for a single target gives: the first of the ranking.
const best = (history, extra = {}) =>
  ids(run(history, { count: 1, ...extra }))[0];

test("a done target marked À refaire is proposed first, with its reason, even when captured targets are left out", () => {
  const history = [
    {
      id: "t07",
      outcome: "done",
      date: "2026-10-03",
      redo: true,
      redoReason: "Étoiles non rondes",
    },
  ];
  const result = run(history, { excludeCaptured: true });
  assert.equal(best(history, { excludeCaptured: true }), "t07");
  assert.deepEqual(result.items.find((item) => item.target.id === "t07").redo, {
    reason: "Étoiles non rondes",
    date: "2026-10-03",
  });
  // Without the mark the same night leaves it out.
  assert.ok(
    !ids(
      run([{ id: "t07", outcome: "done", date: "2026-10-03" }], {
        excludeCaptured: true,
      }),
    ).includes("t07"),
  );
  assert.equal(
    result.captured.some((row) => row.target.id === "t07"),
    false,
  );
});

test("the others keep the targets and the order they had without it", () => {
  const marked = [
    { id: "t07", outcome: "done", date: "2026-10-03", redo: true },
    { id: "t02", outcome: "done", date: "2026-10-03" },
  ];
  const unmarked = marked.map(({ redo, ...row }) => row);
  // Three targets asked: the mark takes the first place, the two best of the
  // others follow, exactly the two best the same request gave without it.
  const others = (history) =>
    ids(run(history, { count: 3 }))
      .filter((id) => id !== "t07")
      .sort();
  assert.deepEqual(others(marked), others(unmarked).slice(0, 2));
});

test("a target redone on a later night without the mark loses it; one marked again keeps the new reason", () => {
  const redone = run(
    [
      { id: "t07", outcome: "done", date: "2026-10-03", redo: true },
      { id: "t07", outcome: "done", date: "2026-10-10" },
    ],
    { excludeCaptured: true },
  );
  assert.ok(!ids(redone).includes("t07"));
  const again = run([
    {
      id: "t07",
      outcome: "done",
      date: "2026-10-03",
      redo: true,
      redoReason: "avant",
    },
    {
      id: "t07",
      outcome: "done",
      date: "2026-10-10",
      redo: true,
      redoReason: "après",
    },
  ]);
  assert.equal(
    again.items.find((item) => item.target.id === "t07").redo.reason,
    "après",
  );
});

test("a target not done that only carries the mark is proposed too, and counts as done nowhere", () => {
  const result = run(
    [{ id: "t09", outcome: "redo", date: "2026-10-03", redo: true }],
    {
      excludeCaptured: true,
    },
  );
  assert.equal(
    best([{ id: "t09", outcome: "redo", date: "2026-10-03", redo: true }], {
      excludeCaptured: true,
    }),
    "t09",
  );
  assert.equal(
    result.items.find((item) => item.target.id === "t09").redo.reason,
    null,
  );
});

test("the dialog says the mark in the page's language", () => {
  const proposal = run(
    [
      {
        id: "t07",
        outcome: "done",
        date: "2026-10-03",
        redo: true,
        redoReason: "Étoiles non rondes",
      },
    ],
    { count: 3 },
  );
  const lines = suggestDialogModel({
    proposal,
    selected: new Set(proposal.items.map((item) => item.target.id)),
    locale: "fr",
    timeZone: "UTC",
  }).items;
  const line = (id) => lines.find((entry) => entry.target.id === id);
  assert.equal(
    line("t07").redoText.replaceAll("\u00a0", " "),
    "À refaire : Étoiles non rondes",
  );
  assert.equal(lines.filter((entry) => entry.redoText).length, 1);
});

test("the history of the service carries the mark, and a night that only marks a target not done is a row of its own", async () => {
  const session = {
    id: "00000000-0000-4000-8000-000000000001",
    status: "finished",
    planId: "plan-1",
    startedAt: "2026-10-03T20:00:00.000Z",
  };
  const read = async (path) => {
    if (path === "/api/v1/plans")
      return { plans: [{ id: "plan-1", payload: { date: "2026-10-03" } }] };
    return {
      sessions: [session],
      targetSummaries: {
        [session.id]: {
          perTarget: [
            {
              targetId: "a",
              outcome: "done",
              acquiredMinutes: 60,
              redo: true,
              redoReason: "bruit",
            },
            { targetId: "b", outcome: "abandoned", redo: true },
            { targetId: "c", outcome: "abandoned" },
          ],
          observedMinutes: null,
        },
      },
    };
  };
  const rows = await loadSuggestionHistory({ read, previousNightNote: null });
  assert.deepEqual(
    rows.map((row) => [
      row.id,
      row.outcome,
      row.redo ?? null,
      row.redoReason ?? null,
    ]),
    [
      ["a", "done", true, "bruit"],
      ["b", "redo", true, null],
    ],
  );
});
