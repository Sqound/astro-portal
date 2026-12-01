// A night of a multi-night plan whose session cannot be read (the service
// busy or out of reach) is tried again, and when it keeps failing it is
// unknown -- not "not debriefed". An answer that is final (the session is
// gone) is a night without summary.
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  loadNightSummaries,
  readNightSummaries,
  resetMultiNightStore,
  loadSummaries,
  multiNightSnapshot,
} from "../src/projects/components/client.js";
import { multiNightView } from "../src/projects/components/model.js";

const plans = [0, 1, 2, 3].map((index) => ({
  id: `server-${index}`,
  payload: { id: `planner-${index}` },
}));
const sessions = plans.map((plan, index) => ({
  id: `session-${index}`,
  planId: plan.id,
}));
const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realTimeout;
  resetMultiNightStore();
});

/** `behaviour(sessionId, attempt)`: a status, or "network", or a summary. */
function service(behaviour) {
  const attempts = new Map();
  globalThis.setTimeout = (callback) => realTimeout(callback, 0);
  globalThis.fetch = async (path) => {
    const json = (body, status = 200) =>
      new Response(JSON.stringify(body), { status });
    if (path === "/api/v1/plans") return json({ plans });
    if (path.startsWith("/api/v1/sessions?")) return json({ sessions });
    const id = /^\/api\/v1\/sessions\/([^/?]+)$/.exec(path)?.[1];
    const attempt = (attempts.get(id) || 0) + 1;
    attempts.set(id, attempt);
    const answer = behaviour(id, attempt);
    if (answer === "network") throw new TypeError("fetch failed");
    if (typeof answer === "number")
      return json({ error: { code: "x" } }, answer);
    return json({ debriefSummary: answer });
  };
  return attempts;
}
const summary = { perTarget: [] };

test("a read that fails a first time is tried again and gives its summary", async () => {
  const attempts = service((id, attempt) =>
    id === "session-1" && attempt < 3
      ? attempt === 1
        ? 503
        : "network"
      : summary,
  );
  const { summaries, unread } = await readNightSummaries(
    plans.map((plan) => plan.payload.id),
  );
  assert.deepEqual(unread, []);
  assert.equal(Object.keys(summaries).length, 4);
  assert.equal(attempts.get("session-1"), 3);
});

test("a read that keeps failing leaves the night unknown, the others untouched", async () => {
  const attempts = service((id) => (id === "session-2" ? 503 : summary));
  const { summaries, unread } = await readNightSummaries(
    plans.map((plan) => plan.payload.id),
  );
  assert.deepEqual(unread, ["planner-2"]);
  assert.ok(!("planner-2" in summaries));
  assert.equal(attempts.get("session-2"), 3);
  assert.deepEqual(Object.keys(await loadNightSummaries(["planner-0"])), [
    "planner-0",
  ]);
});

test("a final answer is not retried and does not make the night unknown", async () => {
  const attempts = service((id) => (id === "session-3" ? 404 : summary));
  const { unread } = await readNightSummaries(
    plans.map((plan) => plan.payload.id),
  );
  assert.deepEqual(unread, []);
  assert.equal(attempts.get("session-3"), 1);
});

test("the store keeps the unknown nights and reads again next time", async () => {
  let failing = true;
  service((id) => (id === "session-0" && failing ? 500 : summary));
  const ids = plans.map((plan) => plan.payload.id);
  await loadSummaries(ids);
  assert.deepEqual(multiNightSnapshot().unreadNights, ["planner-0"]);
  failing = false;
  await loadSummaries(ids);
  assert.deepEqual(multiNightSnapshot().unreadNights, []);
  assert.ok("planner-0" in multiNightSnapshot().summaries);
});

test("an unknown night is not counted as waiting for its debriefing", () => {
  const plan = (id) => ({
    id,
    date: "2026-01-10",
    status: "completed",
    items: [
      {
        id: `i-${id}`,
        targetId: "t",
        projectId: "p",
        startMinute: 0,
        durationMinutes: 60,
        target: { id: "t" },
      },
    ],
  });
  const project = { id: "p", goalMinutes: 600 };
  const view = (unread) =>
    multiNightView({
      project,
      plans: [plan("a")],
      unread,
      today: "2026-02-01",
    });
  const known = view([]);
  const unknown = view(["a"]);
  assert.equal(known.toDebrief, 1);
  assert.equal(unknown.toDebrief, 0);
  assert.equal(unknown.progress.nights[0].unread, true);
  assert.equal(known.progress.nights[0].unread, undefined);
});
