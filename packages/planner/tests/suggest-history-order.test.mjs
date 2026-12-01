// The history of the suggestions reads a few nights at once
// (`suggest-history-client.js`): whatever the order in which the service
// answers, the rows are those of the nights read one after the other, in the
// order of the list.
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { observedMinutesOfEvents } from "portal/session-observed-minutes.js";
import { loadSuggestionHistory } from "../src/suggest-history-client.js";

const NIGHTS = 23;
const day = (index) =>
  new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
const plans = Array.from({ length: NIGHTS }, (_, index) => ({
  id: `plan-${index}`,
  payload: {
    date: day(index),
    location: { id: "bench", latitude: 10, longitude: 20 },
    ...(index % 5 === 0 ? { equipment: { mode: "visual" } } : {}),
  },
}));
const sessions = Array.from({ length: NIGHTS }, (_, index) => ({
  id: `session-${index}`,
  planId: `plan-${index}`,
  // One night still open, one listed twice: neither is read twice.
  status: index === 7 ? "open" : "finished",
  startedAt: `${day(index)}T18:00:00.000Z`,
  finishedAt: `${day(index)}T23:00:00.000Z`,
}));

/**
 * The service; `delay(path)` is how long each answer takes. Without
 * `summaries` it is a service that does not know
 * `?include=targetSummary` (each night is then read on its own); with it, the
 * pages of the list carry `targetSummaries`, worked out from the answers the
 * nights read on their own get.
 */
function service(delay, { summaries = false } = {}) {
  let reading = 0;
  const seen = { most: 0, paths: [] };
  const answer = (asked) => {
    const path = asked.replace("&include=targetSummary", "");
    if (summaries && path !== asked && path.startsWith("/api/v1/sessions?")) {
      const page = answer(path);
      const targetSummaries = {};
      for (const session of page.sessions) {
        if (session.status !== "finished") continue;
        const detail = answer(`/api/v1/sessions/${session.id}`);
        const plan = plans.find((entry) => entry.id === session.planId);
        let observedMinutes = null;
        if (plan?.payload?.equipment?.mode === "visual") {
          const events = [];
          let since = null;
          for (;;) {
            const result = answer(
              `/api/v1/sessions/${session.id}/events?limit=500${since ? `&since=${since}` : ""}`,
            );
            events.push(...result.events);
            if (!result.nextSince || result.nextSince === since) break;
            since = result.nextSince;
          }
          observedMinutes = [
            ...observedMinutesOfEvents({
              events,
              windowEnd: session.finishedAt,
            }),
          ].map(([targetId, minutes]) => ({ targetId, minutes }));
        }
        targetSummaries[session.id] = {
          perTarget: detail.debriefSummary.perTarget,
          observedMinutes,
        };
      }
      return { ...page, targetSummaries };
    }
    if (path === "/api/v1/plans") return { plans };
    if (path === "/api/v1/sessions?limit=200")
      return { sessions: sessions.slice(0, 12), nextSince: "page-2" };
    if (path === "/api/v1/sessions?limit=200&since=page-2")
      return { sessions: sessions.slice(11), nextSince: null };
    const events = /^\/api\/v1\/sessions\/session-(\d+)\/events\?(.*)$/.exec(
      path,
    );
    if (events) {
      const index = Number(events[1]);
      const second = events[2].includes("since=");
      const at = (minutes) =>
        new Date(
          Date.parse(sessions[index].startedAt) + minutes * 60_000,
        ).toISOString();
      return second
        ? {
            events: [
              {
                eventId: `e-${index}-2`,
                type: "target_ended",
                recordedAt: at(40 + index),
                payload: { targetId: `visual-${index}` },
              },
            ],
            nextSince: null,
          }
        : {
            events: [
              {
                eventId: `e-${index}-1`,
                type: "target_started",
                recordedAt: at(10),
                payload: { targetId: `visual-${index}` },
              },
            ],
            nextSince: `cursor-${index}`,
          };
    }
    const detail = /^\/api\/v1\/sessions\/session-(\d+)$/.exec(path);
    if (detail) {
      const index = Number(detail[1]);
      return {
        debriefSummary: {
          perTarget: [
            {
              targetId: `target-${index % 4}`,
              outcome: index % 3 === 0 ? "partial" : "done",
              acquiredMinutes: 30 + index,
              plannedMinutes: 60,
            },
            { targetId: `skipped-${index}`, outcome: "not_done" },
          ],
        },
      };
    }
    throw new Error(path);
  };
  return {
    seen,
    async read(path) {
      reading += 1;
      seen.most = Math.max(seen.most, reading);
      seen.paths.push(path);
      try {
        await pause(delay(path));
        return answer(path);
      } finally {
        reading -= 1;
      }
    },
  };
}

test("the nights read at once give the rows of the nights read in a row", async () => {
  const inARow = service(() => 0);
  // The later a night is in the list, the sooner it answers.
  const scrambled = service((path) => {
    const index = Number(/session-(\d+)/.exec(path)?.[1] ?? 0);
    return (NIGHTS - index) * 2;
  });
  const expected = await loadSuggestionHistory({
    read: inARow.read,
    previousNightNote: null,
  });
  const rows = await loadSuggestionHistory({
    read: scrambled.read,
    previousNightNote: null,
  });
  assert.deepEqual(rows, expected);
  // In the order of the list, every finished night once.
  assert.deepEqual(
    [...new Set(rows.map((row) => row.date))],
    sessions
      .map((session, index) =>
        session.status === "finished" ? day(index) : null,
      )
      .filter(Boolean),
  );
  assert.ok(rows.some((row) => row.outcome === "observed"));
  assert.ok(rows.some((row) => row.outcome === "partial"));
  const details = scrambled.seen.paths.filter((path) =>
    /session-\d+$/.test(path),
  );
  assert.equal(details.length, NIGHTS - 1);
  assert.equal(new Set(details).size, details.length);
  // Several at once, never more than four.
  assert.ok(scrambled.seen.most > 1, `at once: ${scrambled.seen.most}`);
  assert.ok(scrambled.seen.most <= 4, `at once: ${scrambled.seen.most}`);
});

test("a night that cannot be read fails the history, as before", async () => {
  const { read } = service(() => 0);
  await assert.rejects(
    loadSuggestionHistory({
      read: async (path) => {
        if (path.endsWith("/session-9")) throw new Error("unreachable");
        return await read(path);
      },
      previousNightNote: null,
    }),
    /unreachable/,
  );
});

test("the summaries of the list give the rows of the nights read one by one, without reading them", async () => {
  const alone = service(() => 0);
  const listed = service(() => 0, { summaries: true });
  const expected = await loadSuggestionHistory({
    read: alone.read,
    previousNightNote: null,
  });
  const rows = await loadSuggestionHistory({
    read: listed.read,
    previousNightNote: null,
  });
  assert.deepEqual(rows, expected);
  assert.ok(rows.some((row) => row.outcome === "observed"));
  // The plans and the pages of the list, nothing else.
  assert.deepEqual(listed.seen.paths, [
    "/api/v1/plans",
    "/api/v1/sessions?limit=200&include=targetSummary",
    "/api/v1/sessions?limit=200&since=page-2&include=targetSummary",
  ]);
});
