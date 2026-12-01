import { observedMinutesOfEvents } from "portal/session-observed-minutes.js";
import { sessionDebriefService } from "./session-debrief-service.js";
import { requireObservationSessionService } from "./observation-session-service.js";

/**
 * `GET /v1/sessions?include=targetSummary`: what was already done, target by
 * target, on each finished night of a page of the session list, so that the
 * history of the suggestions reads the whole space in one request per page
 * instead of one per night (api/v1.md, "What was done on each night").
 *
 * For each finished session of the page, by its id:
 *
 * - `perTarget`: the targets of the summary of its night, in its order, each
 *   `{ targetId, outcome, plannedMinutes?, acquiredMinutes? }` — the fields
 *   of `GET /v1/sessions/{id}`'s `debriefSummary.perTarget` the history reads,
 *   with the same values;
 * - `observedMinutes`: for a visual night only, `[{ targetId, minutes }]` the
 *   minutes of its passages, in the order the targets are first met, read
 *   from the events `GET /v1/sessions/{id}/events` pages (500 at a time) and
 *   counted as the browser counts them (`portal/session-observed-minutes.js`);
 *   `null` for a night that is not visual (a night without a plan included:
 *   the history reads it as a night of images).
 *
 * Best-effort like the summary of a detail: a session whose summary cannot be
 * read gets `perTarget: []`.
 */
export async function targetSummariesFor({ tenantId, userId, sessions }) {
  const finished = (sessions || []).filter(
    (session) => session?.status === "finished" && session.id,
  );
  if (!finished.length) return {};
  let read = new Map();
  try {
    const service = await sessionDebriefService();
    if (service)
      read = await service.readMany({
        tenantId,
        userId,
        sessionIds: finished.map((session) => session.id),
      });
  } catch {
    read = new Map();
  }
  const store = await requireObservationSessionService();
  const summaries = {};
  for (const session of finished) {
    const found = read.get(session.id);
    const perTarget = [];
    for (const target of found?.debriefSummary?.perTarget || []) {
      if (!target?.targetId) continue;
      perTarget.push({
        targetId: target.targetId,
        outcome: target.outcome ?? null,
        ...(typeof target.plannedMinutes === "number"
          ? { plannedMinutes: target.plannedMinutes }
          : {}),
        ...(typeof target.acquiredMinutes === "number"
          ? { acquiredMinutes: target.acquiredMinutes }
          : {}),
        // « À refaire »: the mark the debriefing kept, for the suggestions.
        ...(target.redo === true
          ? {
              redo: true,
              ...(typeof target.redoReason === "string" && target.redoReason
                ? { redoReason: target.redoReason }
                : {}),
            }
          : {}),
      });
    }
    let observed = null;
    // A night without a plan is no visual night for the history.
    if (found?.kind === "visual" && session.planId) {
      const events = [];
      let cursor = null;
      const cursors = new Set();
      for (;;) {
        // The pages a reader of `GET /v1/sessions/{id}/events?limit=500`
        // gets, through JSON as it gets them.
        const page = JSON.parse(
          JSON.stringify(
            await store.listEvents({
              tenantId,
              sessionId: session.id,
              since: cursor,
              limit: "500",
            }),
          ),
        );
        events.push(...(page.events || []));
        if (!page.nextSince || cursors.has(page.nextSince)) break;
        cursor = page.nextSince;
        cursors.add(cursor);
      }
      observed = [
        ...observedMinutesOfEvents({
          events,
          windowEnd: session.finishedAt,
        }),
      ].map(([targetId, minutes]) => ({ targetId, minutes }));
    }
    summaries[session.id] = { perTarget, observedMinutes: observed };
  }
  return summaries;
}
