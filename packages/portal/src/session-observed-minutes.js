import { sessionPassages } from "./session-passages.js";

/**
 * The minutes each target was observed in the passages of a night: the time
 * counted (pauses deducted), else the passage itself, rounded per passage. A
 * passage skipped, unfinished or without a target counts for nothing.
 * `Map(targetId -> minutes)`, in the order the targets are first met.
 *
 * What the history of the suggestions reads for a visual night, in the
 * browser (`planner/suggest-history-client.js`) and in the service
 * (`GET /v1/sessions?include=targetSummary`): one function, so that both give
 * the same minutes.
 */
export function observedMinutes(passages) {
  const minutes = new Map();
  for (const passage of passages) {
    if (!passage.targetId || !passage.end || passage.endedBy === "skipped")
      continue;
    const ms = Number.isFinite(passage.countedMs)
      ? passage.countedMs
      : Date.parse(passage.end) - Date.parse(passage.start) || 0;
    minutes.set(
      passage.targetId,
      (minutes.get(passage.targetId) || 0) + Math.round(ms / 60000),
    );
  }
  return minutes;
}

/** `observedMinutes` of the passages of these events, the night ending at `windowEnd`. */
export function observedMinutesOfEvents({ events = [], windowEnd = null }) {
  return observedMinutes(sessionPassages({ events, windowEnd }));
}
