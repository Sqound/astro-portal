import {
  digestIsEmpty,
  nightDigestOfEvents,
} from "portal/components/sessions/night-digest.js";
import { nightFields } from "./night-service.js";
import { observationSessionService } from "./observation-session-service.js";

// The longest the note of a digest goes before it is cut (an ellipsis closes
// a cut one): a card of the list shows a line of it, not the whole page.
const NOTE_LENGTH = 160;

const cutNote = (note) => {
  const text = String(note ?? "").trim();
  if (!text) return null;
  return text.length > NOTE_LENGTH
    ? `${text.slice(0, NOTE_LENGTH - 1).trimEnd()}…`
    : text;
};

const instant = (value) => {
  const moment = new Date(value);
  return Number.isNaN(moment.getTime()) ? null : moment.toISOString();
};

/**
 * `journal.schema.json`'s `item.digest` of one line from the night's digest
 * (`night-digest.js`, the reader the web page uses) and the targets the line
 * marks « À refaire ». `null` when the night has nothing to say, so that no
 * empty card is drawn on any surface.
 */
export function wireDigestOf(digest, item) {
  const redo = (item.targets ?? [])
    .filter((target) => target.redo === true && target.state !== "removed")
    .map((target) => ({
      targetId: target.targetId,
      label: target.label ?? target.targetId,
      reason: target.redoReason ?? null,
    }));
  const sky = (digest?.sky ?? [])
    .map((change) => ({ state: change.sky, at: instant(change.at) }))
    .filter((change) => change.at);
  const wire = {
    sky,
    pauseCount: digest?.pauseCount ?? 0,
    pausedMinutes: Math.round((digest?.pausedMs ?? 0) / 60000),
    incidentCount: digest?.incidentCount ?? 0,
    note: cutNote(digest?.note),
    redo,
  };
  const empty =
    !wire.sky.length &&
    !wire.pauseCount &&
    !wire.incidentCount &&
    !wire.note &&
    !wire.redo.length;
  return empty ? null : wire;
}

/**
 * The digest of each readable night of `items`, by session id: what
 * `night-digest.js` makes of its effective events and its note (sequential
 * reads, one night each, as the web page does). A night that cannot be read
 * has none.
 */
async function digestsOf(tenantId, items) {
  const digests = {};
  let sessions;
  try {
    sessions = await observationSessionService();
  } catch {
    return digests;
  }
  if (!sessions) return digests;
  for (const item of items) {
    if (
      !item.sessionId ||
      item.state === "to_debrief" ||
      item.readOnly === true
    )
      continue;
    try {
      const detail = await sessions.get({
        tenantId,
        sessionId: item.sessionId,
      });
      const fields = await nightFields({
        tenantId,
        sessionId: item.sessionId,
      });
      const digest = nightDigestOfEvents(detail.events?.events ?? [], {
        note: fields?.night?.notes?.value ?? null,
        windowEnd: detail.session?.finishedAt ?? null,
      });
      if (!digestIsEmpty(digest)) digests[item.sessionId] = digest;
    } catch {
      // A night that cannot be read has no digest.
    }
  }
  return digests;
}

/**
 * `GET /v1/journal?include=digest`: the digest of each line of the page whose
 * night can be read, calculated by the service. The lines come back as they
 * were, with `digest` added where the night has something to say.
 */
export async function withDigests(tenantId, body) {
  const sessions = Array.isArray(body?.sessions) ? body.sessions : [];
  const digests = await digestsOf(tenantId, sessions);
  return {
    ...body,
    sessions: sessions.map((item) => {
      const wire = wireDigestOf(digests[item.sessionId] ?? null, item);
      return wire ? { ...item, digest: wire } : item;
    }),
  };
}
