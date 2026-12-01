// The horizons of one place as the web's screens show and change them
// (HORIZONS-04-WEB): the place's sheet (rename, remove, « Relever un autre
// horizon »), the place editor's line of the horizon being edited, the
// choice of the plan's horizon with the place, and the plan's horizon shown
// beside its place. Pure: the screens hold no rule of their own.
//
// A place written here always carries its `horizons` and their combined
// `horizonMask` together (`combineHorizonMasks`), so a stale mask is never
// read as an edit of the first horizon (`libraryPlaceHorizons`).
import {
  combinedHorizon,
  combineHorizonMasks,
  horizonMaskRecorded,
  normaliseHorizonMask,
  placeHorizonDefaultName,
  placeHorizonLimit,
  placeHorizonNameLimit,
  placeHorizons,
  planHorizonRef,
} from "./horizon-mask.js";

const plainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * The name a horizon is shown with: its own, or, for the name the model
 * gives a horizon nobody named (« Horizon »), that word in the page's
 * language (`defaultLabel`).
 */
export function horizonShownName(name, defaultLabel = placeHorizonDefaultName) {
  const text = String(name ?? "").trim();
  return !text || text === placeHorizonDefaultName ? defaultLabel : text;
}

/**
 * `place` with `horizons` as its horizons: their combined mask beside them,
 * or, once none is left, no mask at all and the horizon « à relever ». A
 * plan's `horizon` never stays on a place of the library.
 */
export function placeWithHorizons(place, horizons) {
  const kept = placeHorizons({
    horizons: Array.isArray(horizons) ? horizons : [],
  });
  const {
    horizon: _horizon,
    horizonMask: _mask,
    ...rest
  } = plainObject(place) ? place : {};
  if (!kept.length)
    return { ...rest, horizons: [], horizonStatus: "unverified" };
  return {
    ...rest,
    horizons: kept,
    horizonMask: combineHorizonMasks(kept),
    horizonStatus: "verified",
  };
}

/** `place` with its horizon `id` named `name` (trimmed, 100 characters). */
export function renamePlaceHorizon(place, id, name) {
  const text = String(name ?? "")
    .trim()
    .slice(0, placeHorizonNameLimit);
  if (!text) return place;
  return placeWithHorizons(
    place,
    placeHorizons(place).map((horizon) =>
      horizon.id === id ? { ...horizon, name: text } : horizon,
    ),
  );
}

/**
 * `place` without its horizon `id`. Removing the last one empties the place's
 * horizon: the place stays, its horizon « à relever ».
 */
export function removePlaceHorizon(place, id) {
  return placeWithHorizons(
    place,
    placeHorizons(place).filter((horizon) => horizon.id !== id),
  );
}

/** Whether `place` may take one more horizon (six at most). */
export function placeTakesAnotherHorizon(place) {
  return placeHorizons(place).length < placeHorizonLimit;
}

/**
 * The name of a new horizon among `horizons`: `base` followed by the first
 * number no horizon carries (« Horizon 2 », « Horizon 3 »…), renamed at will.
 */
export function nextHorizonName(horizons, base) {
  const taken = new Set(
    (Array.isArray(horizons) ? horizons : []).map((horizon) =>
      String(horizon?.name ?? "").trim(),
    ),
  );
  for (let number = (horizons?.length ?? 0) + 1; ; number += 1) {
    const name = `${base} ${number}`.slice(0, placeHorizonNameLimit);
    if (!taken.has(name)) return name;
  }
}

/** A new horizon: nothing drawn yet, switched on (the editor edits that). */
export function newPlaceHorizon({ id, name }) {
  return {
    id,
    name,
    mask: { ...normaliseHorizonMask(null), enabled: true },
  };
}

/**
 * The facts of one horizon's row: the day of its latest surveyed sector
 * (`null` when nothing was surveyed) and its highest altitude, in degrees.
 */
export function horizonRowFacts(horizon) {
  const mask = normaliseHorizonMask(horizon?.mask);
  const dates = mask.points
    .map((point) => (point.surveyedAt ? Date.parse(point.surveyedAt) : NaN))
    .filter(Number.isFinite);
  return {
    surveyedAt: dates.length
      ? new Date(Math.max(...dates)).toISOString()
      : null,
    highest: Math.round(
      Math.max(0, ...mask.points.map((point) => point.altitude)),
    ),
  };
}

/**
 * What a view of `place`'s horizon draws for the chip `selectedId` of the
 * selector in its `view` mode: « Combiné » (`null`) draws the combined mask
 * with each horizon in grey behind it; a horizon draws its own mask. A place
 * with one horizon or none draws its mask as before, nothing behind.
 */
export function shownHorizon(place, selectedId = null) {
  const horizons = placeHorizons(place);
  if (horizons.length < 2)
    return { mask: place?.horizonMask ?? null, ghosts: [] };
  const chosen = horizons.find((horizon) => horizon.id === selectedId);
  if (chosen) return { mask: chosen.mask, ghosts: [] };
  return {
    mask: combinedHorizon(place),
    ghosts: horizons.map((horizon) => horizon.mask),
  };
}

// ---------------------------------------------------------------------------
// The plan's horizon, chosen with its place
// ---------------------------------------------------------------------------

/**
 * The horizon a new choice of `place` starts on: the one the latest plan at
 * that place used (by date, then by order), while the place still has it;
 * else the most recently surveyed; else the first. `null` for a place
 * without horizons.
 */
export function preferredPlanHorizonId(place, plans = []) {
  const horizons = placeHorizons(place);
  if (!horizons.length) return null;
  const ids = new Set(horizons.map((horizon) => horizon.id));
  const used = (Array.isArray(plans) ? plans : [])
    .map((plan, index) => ({ plan, index }))
    .filter(
      ({ plan }) =>
        plan?.location?.id === place.id &&
        ids.has(planHorizonRef(plan.location)?.id),
    )
    .sort(
      (left, right) =>
        String(left.plan.date ?? "").localeCompare(
          String(right.plan.date ?? ""),
        ) || left.index - right.index,
    )
    .at(-1);
  if (used) return planHorizonRef(used.plan.location).id;
  const surveyed = horizons
    .map((horizon, index) => ({
      id: horizon.id,
      index,
      at: horizonRowFacts(horizon).surveyedAt,
    }))
    .filter((entry) => entry.at)
    .sort(
      (left, right) =>
        right.at.localeCompare(left.at) || left.index - right.index,
    );
  return surveyed[0]?.id ?? horizons[0].id;
}

/**
 * The name of the horizon a plan's place (`location`, the plan's copy) is
 * shown with, beside the place — « Horizon : Balcon » — or `null` when
 * nothing is to be said: the copy names no horizon, or its place has only
 * one. The place is looked up among `knownPlaces` (the library); a place the
 * page does not hold (a shared plan) says its horizon unless it is the one
 * nobody named.
 */
export function planHorizonShownName(location, knownPlaces = []) {
  const ref = planHorizonRef(location);
  if (!ref) return null;
  const library = (Array.isArray(knownPlaces) ? knownPlaces : []).find(
    (place) => place?.id && place.id === location.id,
  );
  if (library) return placeHorizons(library).length >= 2 ? ref.name : null;
  return ref.name === placeHorizonDefaultName ? null : ref.name;
}

// ---------------------------------------------------------------------------
// The place editor: the horizon being edited
// ---------------------------------------------------------------------------

/**
 * The horizons the editor opens `place` with, and the one it edits: the
 * place's horizons; `horizonId` when the place has it, else the first; with
 * `added` (`{ id, name }`, « Relever un autre horizon »), a new horizon at
 * the end, edited. `mask` is the edited horizon's (a flat mask switched on
 * for a place without horizons).
 */
export function horizonEditorStart(
  place,
  { horizonId = null, added = null } = {},
) {
  let horizons = placeHorizons(place);
  if (added && horizons.length < placeHorizonLimit)
    horizons = [...horizons, newPlaceHorizon(added)];
  const edited =
    (added && horizons.find((horizon) => horizon.id === added.id)) ||
    horizons.find((horizon) => horizon.id === horizonId) ||
    horizons[0] ||
    null;
  return {
    horizons,
    editingHorizonId: edited?.id ?? null,
    horizonMask: {
      ...normaliseHorizonMask(edited ? edited.mask : place?.horizonMask),
      enabled: true,
    },
  };
}

/** The editor's horizons with the mask being edited written to its own. */
export function horizonEditorHorizons(draft) {
  const horizons = Array.isArray(draft?.horizons) ? draft.horizons : [];
  return horizons.map((horizon) =>
    horizon.id === draft.editingHorizonId
      ? {
          ...horizon,
          mask: { ...normaliseHorizonMask(draft.horizonMask), enabled: true },
        }
      : horizon,
  );
}

/**
 * The editor on the horizon `id`: the one being edited is written to its own
 * first (the line of the horizon changes poste as the steps change step,
 * nothing lost), then `id`'s mask is the one edited.
 */
export function horizonEditorSelect(draft, id) {
  const horizons = horizonEditorHorizons(draft);
  const next = horizons.find((horizon) => horizon.id === id);
  if (!next) return draft;
  return {
    ...draft,
    horizons,
    editingHorizonId: id,
    horizonMask: { ...normaliseHorizonMask(next.mask), enabled: true },
  };
}

/** The editor with a new horizon (`{ id, name }`) at the end, edited. */
export function horizonEditorAdd(draft, added) {
  const horizons = horizonEditorHorizons(draft);
  if (horizons.length >= placeHorizonLimit) return draft;
  return horizonEditorSelect(
    { ...draft, horizons: [...horizons, newPlaceHorizon(added)] },
    added.id,
  );
}

/** The editor with its horizon `id` named `name`. */
export function horizonEditorRename(draft, id, name) {
  const text = String(name ?? "")
    .trim()
    .slice(0, placeHorizonNameLimit);
  if (!text) return draft;
  return {
    ...draft,
    horizons: (draft.horizons || []).map((horizon) =>
      horizon.id === id ? { ...horizon, name: text } : horizon,
    ),
  };
}

/**
 * What the editor writes of the horizons: `{ horizons, horizonMask }` — the
 * horizons with the edited mask in its own and their combined mask — or,
 * for a place that had none, only the mask drawn (the library makes it the
 * place's one « Horizon », as before the field). A lone horizon with nothing
 * drawn is no horizon: the place is written as one with none, as before.
 */
export function horizonEditorWritten(draft) {
  const mask = { ...normaliseHorizonMask(draft?.horizonMask), enabled: true };
  if (!Array.isArray(draft?.horizons) || !draft.horizons.length)
    return { horizonMask: mask };
  const horizons = horizonEditorHorizons(draft);
  if (horizons.length === 1 && !horizonMaskRecorded(horizons[0].mask))
    return { horizons: [], horizonMask: mask };
  return { horizons, horizonMask: combineHorizonMasks(horizons) };
}
