import {
  combineHorizonMasks,
  horizonMaskRecorded,
  migratedHorizonId,
  normaliseHorizonMask,
  placeHorizonDefaultName,
  placeHorizonIdPattern,
  placeHorizonLimit,
  placeHorizonNameLimit,
  placeHorizons,
  planHorizonRef,
  planPlaceCopy,
} from "./horizon-mask.js";

// ---------------------------------------------------------------------------
// The merge of two places of mine (PLACES-MERGE-01), the one rule the service
// (`POST /v1/places/{kept}/merge`), the phone (its merge applied on the device
// first, offline) and the web read; the shared fixture is
// `packages/astro-contracts/fixtures/places/places-merge.json`, which the
// phone's port replays.
//
// - The kept place keeps its id, its name and its settings (position, zone,
//   elevation, kind, note, sky entered…): the sheet presets the place edited
//   most recently and the person may choose the other one. Nothing of the
//   absorbed place's settings comes along.
// - Every horizon of both places is kept, the kept place's first: a horizon
//   still named with the neutral name (`placeHorizonDefaultName`, the one a
//   place stored before the field is read with) takes the name of its place
//   of origin; a name met again (case and outer white space aside) gets
//   « (2) », « (3) »…; an id met again is prefixed with the absorbed place's
//   id. Beyond six, the six most recently surveyed are kept (latest
//   `surveyedAt` of their points; never surveyed = oldest; on a tie the first
//   in order), in their order, and the others are named in `dropped`.
// - A plan to execute that used the absorbed place is repointed to the kept
//   one (`repointedPlanLocation`): it keeps its own frozen mask and its
//   horizon, which is now a horizon of the kept place; the plans already
//   executed keep their copy as it is.
// ---------------------------------------------------------------------------

const plainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const nameKey = (name) =>
  String(name ?? "")
    .trim()
    .toLocaleLowerCase("en");

// The latest instant one of the mask's points was surveyed at (ms), or -∞.
function latestSurvey(mask) {
  let latest = -Infinity;
  for (const point of normaliseHorizonMask(mask).points) {
    const ms = Date.parse(point.surveyedAt ?? "");
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return latest;
}

// A name of at most `placeHorizonNameLimit` characters with its suffix.
function withSuffix(name, suffix) {
  const room = placeHorizonNameLimit - suffix.length;
  return `${Array.from(name).slice(0, room).join("").trimEnd()}${suffix}`;
}

function originName(horizon, place) {
  const own = String(horizon.name ?? "").trim();
  if (own && own !== placeHorizonDefaultName) return own;
  const placeName = String(place?.name ?? "").trim();
  return placeName
    ? Array.from(placeName).slice(0, placeHorizonNameLimit).join("")
    : placeHorizonDefaultName;
}

/**
 * The place [kept] becomes once [absorbed] is merged into it:
 * `{ place, horizonIds, dropped }`. `place` is the kept place in the shape
 * the library keeps (its fields, `horizons`, the combined `horizonMask`, or,
 * without a horizon, its own mask); `horizonIds` maps each horizon id of the
 * absorbed place that was kept to its id in the kept place; `dropped` lists
 * the horizons beyond six, `{ placeId, id, name }`, in order.
 */
export function mergedPlace(kept, absorbed) {
  if (!plainObject(kept) || !plainObject(absorbed))
    return { place: kept, horizonIds: {}, dropped: [] };
  const all = [
    ...placeHorizons(kept).map((horizon) => ({
      horizon,
      origin: kept,
      absorbed: false,
    })),
    ...placeHorizons(absorbed).map((horizon) => ({
      horizon,
      origin: absorbed,
      absorbed: true,
    })),
  ];
  let chosen = all;
  if (all.length > placeHorizonLimit) {
    const recent = [...all]
      .map((entry, order) => ({
        entry,
        order,
        at: latestSurvey(entry.horizon.mask),
      }))
      .sort((a, b) => (b.at === a.at ? a.order - b.order : b.at - a.at))
      .slice(0, placeHorizonLimit)
      .map((item) => item.entry);
    chosen = all.filter((entry) => recent.includes(entry));
  }
  const dropped = all
    .filter((entry) => !chosen.includes(entry))
    .map((entry) => ({
      placeId: String(entry.origin.id ?? ""),
      id: entry.horizon.id,
      name: entry.horizon.name,
    }));
  const names = new Set();
  const ids = new Set();
  const horizonIds = {};
  const horizons = chosen.map((entry) => {
    const base = originName(entry.horizon, entry.origin);
    let name = base;
    for (let count = 2; names.has(nameKey(name)); count += 1)
      name = withSuffix(base, ` (${count})`);
    names.add(nameKey(name));
    let id = entry.horizon.id;
    if (ids.has(id)) {
      const prefix = `${String(absorbed.id ?? "")}:`;
      id = `${prefix}${id}`.slice(0, 160);
      for (let count = 2; ids.has(id) || !placeHorizonIdPattern.test(id);)
        id = `${prefix}${count++}:${entry.horizon.id}`.slice(0, 160);
    }
    ids.add(id);
    if (entry.absorbed) horizonIds[entry.horizon.id] = id;
    return {
      id,
      name,
      mask: normaliseHorizonMask(entry.horizon.mask),
      ...(entry.horizon.lastSurvey
        ? { lastSurvey: entry.horizon.lastSurvey }
        : {}),
    };
  });
  const { horizons: _horizons, horizon: _horizon, ...fields } = kept;
  return {
    place: {
      ...fields,
      horizons,
      horizonMask: horizons.length
        ? combineHorizonMasks(horizons)
        : plainObject(kept.horizonMask)
          ? kept.horizonMask
          : null,
    },
    horizonIds,
    dropped,
  };
}

/**
 * The copy of the place a plan to execute keeps once [absorbedId] was merged
 * into [merged] (`mergedPlace(…).place`, with `horizonIds`): the kept place's
 * id, name and settings, the plan's own frozen mask, and its horizon under
 * its id and name in the kept place (none when it was not kept, or when the
 * plan named none and its mask records nothing). A copy that does not name
 * [absorbedId] is returned as it is.
 */
export function repointedPlanLocation(
  location,
  merged,
  horizonIds,
  absorbedId,
) {
  if (!plainObject(location) || location.id !== absorbedId) return location;
  const ref = planHorizonRef(location);
  const oldId =
    ref?.id ??
    (horizonMaskRecorded(location.horizonMask)
      ? migratedHorizonId(absorbedId)
      : null);
  const newId = oldId ? (horizonIds?.[oldId] ?? null) : null;
  const target = newId
    ? (merged.horizons ?? []).find((horizon) => horizon.id === newId)
    : null;
  const { horizon: _horizon, ...copy } = planPlaceCopy(merged, newId);
  const { horizons: _horizons, ...fields } = merged;
  const base = target ? copy : { ...fields };
  delete base.horizon;
  return {
    ...base,
    horizonMask: plainObject(location.horizonMask)
      ? location.horizonMask
      : (base.horizonMask ?? null),
    ...(target ? { horizon: { id: target.id, name: target.name } } : {}),
  };
}
