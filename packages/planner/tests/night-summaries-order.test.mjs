// The summaries of the nights of the multi-night plans
// (`projects/components/client.js`, `loadNightSummaries`) read the nights of
// a few plans at once: the answer is the one of the nights read in a row --
// for each plan the first of its sessions, in the order of the list, that
// has a summary, the plans in the order the list reaches them -- and a
// session after the one that gave its plan's summary is not read.
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { loadNightSummaries } from "../src/projects/components/client.js";

const PLANS = 14;
const plans = Array.from({ length: PLANS }, (_, index) => ({
  id: `server-${index}`,
  payload: { id: `planner-${index}` },
}));
// Two sessions for every third plan (the first without a summary for some),
// one that cannot be read, one of a plan nobody asked for; listed over two
// pages, not in the order of the plans.
const sessions = [];
for (let index = PLANS - 1; index >= 0; index -= 1) {
  if (index % 3 === 0)
    sessions.push({ id: `session-${index}-a`, planId: `server-${index}` });
  sessions.push({ id: `session-${index}-b`, planId: `server-${index}` });
}
sessions.push({ id: "session-other", planId: "server-other" });
const summaryOf = (sessionId) => {
  // No summary: the first session of plans 0 and 6, the only one of plan 5.
  if (["session-0-a", "session-6-a", "session-5-b"].includes(sessionId))
    return null;
  return { of: sessionId, perTarget: [{ targetId: `t-${sessionId}` }] };
};

/** What the nights read in a row answer. */
function inARow(wanted) {
  const plannerIdOf = new Map(
    plans
      .filter((plan) => wanted.includes(plan.payload.id))
      .map((plan) => [plan.id, plan.payload.id]),
  );
  const summaries = {};
  const read = [];
  for (const session of sessions) {
    const plannerId = plannerIdOf.get(session.planId);
    if (!plannerId || summaries[plannerId]) continue;
    read.push(session.id);
    if (session.id === "session-9-a") continue; // cannot be read
    const summary = summaryOf(session.id);
    if (summary) summaries[plannerId] = summary;
  }
  return { summaries, read };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function service(delay) {
  const seen = { most: 0, read: [] };
  let reading = 0;
  globalThis.fetch = async (path) => {
    reading += 1;
    seen.most = Math.max(seen.most, reading);
    try {
      await pause(delay(path));
      const json = (body, status = 200) =>
        new Response(JSON.stringify(body), { status });
      if (path === "/api/v1/plans") return json({ plans });
      if (path === "/api/v1/sessions?limit=200")
        return json({ sessions: sessions.slice(0, 9), nextSince: "next" });
      if (path === "/api/v1/sessions?limit=200&since=next")
        return json({ sessions: sessions.slice(9), nextSince: null });
      const id = /^\/api\/v1\/sessions\/([^/?]+)$/.exec(path)?.[1];
      if (!id) throw new Error(path);
      seen.read.push(id);
      if (id === "session-9-a")
        return json({ error: { code: "session_not_found" } }, 404);
      return json({ debriefSummary: summaryOf(id) });
    } finally {
      reading -= 1;
    }
  };
  return seen;
}

test("the summaries read a few plans at once are those of the nights read in a row", async () => {
  const wanted = plans
    .map((plan) => plan.payload.id)
    .filter((id) => id !== "planner-2");
  const expected = inARow(wanted);
  // The later a session is in the list, the sooner it answers.
  const seen = service((path) => {
    const index = sessions.findIndex((session) =>
      path.endsWith(`/${session.id}`),
    );
    return index < 0 ? 0 : (sessions.length - index) * 3;
  });
  const summaries = await loadNightSummaries(wanted);
  // The same summaries, filed in the same order.
  assert.equal(JSON.stringify(summaries), JSON.stringify(expected.summaries));
  assert.ok(!("planner-2" in summaries) && !("planner-5" in summaries));
  assert.equal(summaries["planner-0"].of, "session-0-b");
  assert.equal(summaries["planner-3"].of, "session-3-a");
  // The same sessions read, none of them twice.
  assert.deepEqual([...seen.read].sort(), [...expected.read].sort());
  assert.ok(!seen.read.includes("session-3-b"));
  assert.ok(seen.most > 1, `at once: ${seen.most}`);
  assert.ok(seen.most <= 4, `at once: ${seen.most}`);
});

test("no plan asked, no request", async () => {
  const seen = service(() => 0);
  assert.deepEqual(await loadNightSummaries([]), {});
  assert.equal(seen.most, 0);
});
