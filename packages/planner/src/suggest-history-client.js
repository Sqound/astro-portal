import {
  requestJson,
  responseData,
} from "portal/components/sessions/portal-fetch.js";
import { observedMinutesOfEvents } from "portal/session-observed-minutes.js";
import { previousNightNote as unknownNote } from "./previous-night-note.js";

const finite = (value) => typeof value === "number" && Number.isFinite(value);

// How many nights are read at once. One after the other, a space of 150
// nights made 150 round trips in a row before the suggestions knew what was
// already done; the answers are still used in the order of the list.
const NIGHTS_AT_ONCE = 4;

async function mapInOrder(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

// Read the existing journal; no writes and no capture-derived night inference.
//
// One row per target and night, `{id, date, outcome, mode,
// acquiredMinutes?, plannedMinutes?, placeId?, latitude?, longitude?,
// noteThen?}` — what the malus of the suggestions reads. `outcome` is `done`
// (the debriefing's), `observed` (a visual night's passages) or `partial` (the
// debriefing's, which counts at what was done); `abandoned` never enters.
// `noteThen` comes from `previousNightNote(date, place)`, asked once per night
// and place; `null` (offline, no data) leaves the row without it. Passing
// `previousNightNote: null` asks for no note at all.
export async function loadSuggestionHistory({
  read = async (path) =>
    responseData(await requestJson(path), "suggestion_history_failed"),
  previousNightNote = unknownNote,
} = {}) {
  const plans = (await read("/api/v1/plans")).plans || [];
  const byId = new Map(plans.map((plan) => [plan.id, plan.payload]));
  const history = [];
  let since = null;
  const seen = new Set();
  for (;;) {
    const query = new URLSearchParams({ limit: "200" });
    if (since) query.set("since", since);
    // What was done on each finished night of the page comes with it
    // (`targetSummaries`); a service that does not give it leaves each night
    // to be read on its own, as before.
    query.set("include", "targetSummary");
    const page = await read(`/api/v1/sessions?${query}`);
    const summaries =
      page.targetSummaries && typeof page.targetSummaries === "object"
        ? page.targetSummaries
        : {};
    const finished = [];
    for (const session of page.sessions || []) {
      if (session.status !== "finished" || seen.has(session.id)) continue;
      seen.add(session.id);
      finished.push(session);
    }
    const nights = await mapInOrder(
      finished,
      NIGHTS_AT_ONCE,
      async (session) => {
        const summary = Object.hasOwn(summaries, session.id)
          ? summaries[session.id]
          : null;
        const detail = summary
          ? { debriefSummary: { perTarget: summary.perTarget || [] } }
          : await read(`/api/v1/sessions/${encodeURIComponent(session.id)}`);
        const plan = byId.get(session.planId);
        const date =
          plan?.date ||
          new Intl.DateTimeFormat("en-CA", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            timeZone: session.timeZone || "UTC",
          }).format(new Date(session.startedAt));
        const visual = plan?.equipment?.mode === "visual";
        const targets = new Map();
        for (const target of detail.debriefSummary?.perTarget || [])
          if (target.targetId) targets.set(target.targetId, target);
        let observed = new Map();
        if (visual && Array.isArray(summary?.observedMinutes))
          observed = new Map(
            summary.observedMinutes.map(({ targetId, minutes }) => [
              targetId,
              minutes,
            ]),
          );
        else if (visual) {
          const events = [];
          let cursor = null;
          const cursors = new Set();
          for (;;) {
            const q = new URLSearchParams({ limit: "500" });
            if (cursor) q.set("since", cursor);
            const result = await read(
              `/api/v1/sessions/${encodeURIComponent(session.id)}/events?${q}`,
            );
            events.push(...(result.events || []));
            if (!result.nextSince || cursors.has(result.nextSince)) break;
            cursor = result.nextSince;
            cursors.add(cursor);
          }
          observed = observedMinutesOfEvents({
            events,
            windowEnd: session.finishedAt,
          });
        }
        return { plan, date, visual, targets, observed };
      },
    );
    for (const { plan, date, visual, targets, observed } of nights) {
      const place = plan?.location || {};
      const latitude = Number(place.latitude);
      const longitude = Number(place.longitude);
      for (const id of new Set([...targets.keys(), ...observed.keys()])) {
        const target = targets.get(id) || {};
        // A target done outweighs one observed, which outweighs one partly
        // done (the same rows, the same exclusions, as before the malus).
        const outcome =
          target.outcome === "done"
            ? "done"
            : observed.has(id)
              ? "observed"
              : target.outcome === "partial"
                ? "partial"
                : target.redo === true
                  ? "redo"
                  : null;
        if (!outcome) continue;
        const acquired =
          outcome === "observed" ? observed.get(id) : target.acquiredMinutes;
        history.push({
          id,
          date,
          outcome,
          mode: visual ? "visual" : "photo",
          // « À refaire » (the debriefing's mark), a reminder for the
          // suggestions: a night that only marks it (a target not done) is
          // a row of outcome `redo`, which nothing else reads.
          ...(target.redo === true
            ? {
                redo: true,
                ...(typeof target.redoReason === "string" && target.redoReason
                  ? { redoReason: target.redoReason }
                  : {}),
              }
            : {}),
          ...(finite(acquired) ? { acquiredMinutes: acquired } : {}),
          ...(finite(target.plannedMinutes)
            ? { plannedMinutes: target.plannedMinutes }
            : {}),
          ...(typeof place.id === "string" && place.id
            ? { placeId: place.id }
            : {}),
          ...(place.latitude != null && Number.isFinite(latitude)
            ? { latitude }
            : {}),
          ...(place.longitude != null && Number.isFinite(longitude)
            ? { longitude }
            : {}),
        });
      }
    }
    if (
      !page.nextSince ||
      page.nextSince === since ||
      !(page.sessions || []).length
    )
      break;
    since = page.nextSince;
  }
  // Without a note reader (the « Déjà faite » marks read the history alone),
  // the rows as they are.
  if (!previousNightNote) return history;
  const notes = new Map();
  const rows = [];
  for (const row of history) {
    if (!row.placeId && !finite(row.latitude)) {
      rows.push(row);
      continue;
    }
    const key = JSON.stringify([
      row.date,
      row.placeId ?? null,
      row.latitude ?? null,
      row.longitude ?? null,
    ]);
    if (!notes.has(key)) {
      try {
        notes.set(
          key,
          await previousNightNote(row.date, {
            ...(row.placeId ? { id: row.placeId } : {}),
            ...(finite(row.latitude) ? { latitude: row.latitude } : {}),
            ...(finite(row.longitude) ? { longitude: row.longitude } : {}),
          }),
        );
      } catch {
        notes.set(key, null);
      }
    }
    const note = notes.get(key);
    rows.push(finite(note) ? { ...row, noteThen: note } : row);
  }
  return rows;
}
