import { targetLookupKey, targetLookupKeys } from "portal/target-library.js";

// whether a target was already done, « pour
// toujours » (once done, it stays done), from the two sources of truth that
// already exist — the captures of the space (what the old « Déjà
// photographiée » chip read) and the history of the plans (what the
// suggestions read, `loadSuggestionHistory`). The same rule is written in
// the phone (a port) and both are
// tested against the same cases (`tests/fixtures/target-done-state-cases.json`).

/** The four states of a target, the order of the filter after « Toutes ». */
export const targetDoneStates = ["photo", "visual", "both", "none"];

/** The values of the « Déjà faite » filter: `""` is every target. */
export const targetDoneFilters = ["", ...targetDoneStates];

/** The most keys of one kind a catalogue request carries. */
export const targetDoneKeyLimit = 500;

/**
 * The keys of the targets done, in photo and in visual. [capturedKeys] are
 * the designations (or identifiers) the captures name; [history] the rows of
 * `loadSuggestionHistory` (`{ id, outcome, mode }`): a plan `done` counts in
 * its own mode, a visual night's passage (`observed`) in visual, a target
 * partly done or abandoned not at all. `null` (offline, not loaded) is no
 * row: what is known is shown, nothing is invented.
 */
export function targetDoneIndex({ capturedKeys = [], history = [] } = {}) {
  const photo = new Set();
  const visual = new Set();
  for (const value of capturedKeys || []) {
    const key = targetLookupKey(value);
    if (key) photo.add(key);
  }
  for (const row of history || []) {
    const key = targetLookupKey(row?.id);
    if (!key) continue;
    if (row.outcome === "done")
      (row.mode === "visual" ? visual : photo).add(key);
    else if (row.outcome === "observed") visual.add(key);
  }
  return { photo, visual };
}

/** Whether [index] knows of any target done. */
export function targetDoneIndexEmpty(index) {
  return !index || (!index.photo?.size && !index.visual?.size);
}

/** `photo`, `visual`, `both` or `none`: [target] matched by any of its keys. */
export function targetDoneState(target, index) {
  if (targetDoneIndexEmpty(index)) return "none";
  const keys = targetLookupKeys(target);
  const photo = keys.some((key) => index.photo.has(key));
  const visual = keys.some((key) => index.visual.has(key));
  if (photo && visual) return "both";
  if (photo) return "photo";
  if (visual) return "visual";
  return "none";
}

/**
 * Whether a target in [state] stays under the filter [filter]: « Photographiée »
 * keeps every target photographed (observed too or not), « Observée » every
 * target observed, « Les deux » the ones done both ways, « Pas encore » the
 * ones done neither way.
 */
export function targetDoneMatches(state, filter) {
  switch (filter) {
    case "photo":
      return state === "photo" || state === "both";
    case "visual":
      return state === "visual" || state === "both";
    case "both":
      return state === "both";
    case "none":
      return state === "none";
    default:
      return true;
  }
}

/**
 * The query terms of the catalogue (`GET /api/target-library`,
 * `GET /v1/targets`) for [filter]: the service resolves the keys to its
 * targets and applies the same rule. Nothing when no filter is laid.
 */
export function targetDoneQuery(index, filter) {
  if (!targetDoneStates.includes(filter)) return {};
  const keys = (set) =>
    [...(set || [])].sort().slice(0, targetDoneKeyLimit).join(",");
  return {
    done: filter,
    photoKeys: keys(index?.photo),
    visualKeys: keys(index?.visual),
  };
}

/**
 * The keys the captures of the space name (`GET /api/catalog`'s targets):
 * the source of the capture and its objects, exactly what the planner
 * matched its catalogue against before.
 */
export function capturedTargetKeys(capturedTargets = []) {
  return (capturedTargets || []).flatMap((target) =>
    [target?.stellarium?.source, ...(target?.objects || [])].filter(Boolean),
  );
}
