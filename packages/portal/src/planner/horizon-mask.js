import { cardinalDirection } from "./cardinal-directions.js";
// The observing place's horizon profile: thirty-six sampled azimuths, one
// every 10°, shared by the horizon editor, the sky map and every visibility
// calculation.
//
// A mask written on a coarser grid (the twelve points at 30° every place had
// before the finer grid, or any other grid between 10° and 30°) is read by
// linear interpolation onto the 10° grid: the curve it describes is the same,
// so every altitude computed from it is the same. Nothing rewrites a stored
// mask; the next write simply stores the thirty-six points.
//
// Each point of the 10° grid may carry
// `surveyedAt`, the instant its 10° sector was last surveyed (recorded in
// augmented reality on the phone, or moved by hand in an editor), an ISO 8601
// timestamp. A sector without it is « à relever ». Only a mask already on the
// 10° grid keeps its dates: a coarser or scattered mask is resampled, and a
// resampled sector was never surveyed. The phone application reads and
// writes the same.

export const horizonMaskStep = 10;
export const horizonMaskPointCount = 360 / horizonMaskStep;

// The grids a stored mask may lie on, coarsest first: every divisor of 360
// from the former 30° grid down to the 10° grid. A mask whose points all lie
// on one of them is that grid (an absent node is a flat horizon there, as it
// always was); any other point is moved to the nearest 10° direction.
const sourceGridSteps = [30, 24, 20, 18, 15, 12, 10];

const clamp = (value, minimum, maximum) =>
  Math.min(maximum, Math.max(minimum, value));

const wrapAzimuth = (azimuth) => ((azimuth % 360) + 360) % 360;

const onGrid = (azimuth, step) =>
  Math.abs(azimuth / step - Math.round(azimuth / step)) < 1e-9;

// The survey instant a point carries, as stored, when it is one.
const surveyedAtOf = (point) =>
  typeof point?.surveyedAt === "string" &&
  !Number.isNaN(Date.parse(point.surveyedAt))
    ? point.surveyedAt
    : undefined;

// Provenance of a survey (HORIZON-PROVENANCE-01). Each point may carry
// `surveyMethod` (how the sector was surveyed) and `surveyQuality` (how far
// its line is to be trusted); a horizon carries `lastSurvey`. All additive: a
// point without them is read as `manual`, and `sure` when it was surveyed,
// `to-survey` when it was not.
export const surveyMethods = Object.freeze([
  "manual",
  "auto-hand",
  "auto-mount",
  "auto-telescope",
  "still-image",
]);
export const surveyQualities = Object.freeze([
  "sure",
  "uncertain",
  "to-survey",
]);
export const surveyAzimuthSources = Object.freeze([
  "compass",
  "sun-moon",
  "stars",
  "mount",
]);
/** A survey older than this many months is « vieux »: said, never blocking. */
export const horizonSurveyOldMonths = 18;

const lastSurveyToleranceMs = 60_000;

// HORIZON-OBSTACLE-HAUT-CODE-02: `atLeast: true` on a point says its
// altitude is a lower bound — the obstacle went past the top of every image
// that saw it (« au-delà de l'image, hauteur au moins »). Additive and
// optional: absent (or anything but `true`) is an altitude as read, the rule
// of every point before the field. Kept on the 10° grid only, as the dates.
const atLeastOf = (point) => (point?.atLeast === true ? true : undefined);

/** The altitude a visibility reader takes for a point: an obstacle « at
 * least » this high hides the sky up to its bound and leaves it unknown
 * above, so no reader ever counts the sky above it as clear: 90°. */
export const horizonAtLeastVisibilityAltitude = 90;

const surveyMethodOf = (point) =>
  surveyMethods.includes(point?.surveyMethod) ? point.surveyMethod : undefined;
const surveyQualityOf = (point) =>
  surveyQualities.includes(point?.surveyQuality)
    ? point.surveyQuality
    : undefined;

export function defaultHorizonMask() {
  return {
    enabled: false,
    points: Array.from({ length: horizonMaskPointCount }, (_, index) => ({
      azimuth: index * horizonMaskStep,
      altitude: 0,
    })),
  };
}

// The altitude of the 10° node `azimuth` on a source grid of `step` degrees
// whose node altitudes are `nodes`. Same arithmetic as `horizonAltitude`, so
// a node of the fine grid is, to the bit, the altitude the coarse mask gave
// at that azimuth.
function resampledAltitude(nodes, step, azimuth) {
  const previousIndex = Math.floor(azimuth / step + 1e-9) % nodes.length;
  const nextIndex = (previousIndex + 1) % nodes.length;
  const previousAzimuth = previousIndex * step;
  const nextAzimuth = previousAzimuth + step;
  const ratio = (azimuth - previousAzimuth) / (nextAzimuth - previousAzimuth);
  const previous = nodes[previousIndex];
  return previous + (nodes[nextIndex] - previous) * ratio;
}

// The points as stored when they already are the 10° grid, in order and in
// range: what `normaliseHorizonMask` would return for them, without the work.
function canonicalPoints(value) {
  const points = Array.isArray(value?.points) ? value.points : null;
  if (!points || points.length !== horizonMaskPointCount) return null;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (
      typeof point?.azimuth !== "number" ||
      typeof point?.altitude !== "number" ||
      point.azimuth !== index * horizonMaskStep ||
      !(point.altitude >= 0 && point.altitude <= 90)
    )
      return null;
  }
  return points;
}

export function normaliseHorizonMask(value) {
  const fallback = defaultHorizonMask();
  if (!value || typeof value !== "object") return fallback;
  const points = (Array.isArray(value.points) ? value.points : [])
    .map((point) => ({
      azimuth: Number(point?.azimuth),
      altitude: Number(point?.altitude),
      surveyedAt: surveyedAtOf(point),
      surveyMethod: surveyMethodOf(point),
      surveyQuality: surveyQualityOf(point),
      atLeast: atLeastOf(point),
    }))
    .filter(
      (point) =>
        Number.isFinite(point.azimuth) && Number.isFinite(point.altitude),
    )
    .map((point) => ({
      azimuth: wrapAzimuth(point.azimuth),
      altitude: clamp(point.altitude, 0, 90),
      surveyedAt: point.surveyedAt,
      surveyMethod: point.surveyMethod,
      surveyQuality: point.surveyQuality,
      atLeast: point.atLeast,
    }));
  const step = sourceGridSteps.find((candidate) =>
    points.every((point) => onGrid(point.azimuth, candidate)),
  );
  let altitudes;
  // The survey dates, on the 10° grid only.
  const surveyed = fallback.points.map(() => undefined);
  const methods = fallback.points.map(() => undefined);
  const qualities = fallback.points.map(() => undefined);
  const bounds = fallback.points.map(() => undefined);
  if (step) {
    // On a grid: its nodes, later points winning, then read at every 10°.
    const nodes = Array.from({ length: 360 / step }, () => 0);
    for (const point of points) {
      const index = Math.round(point.azimuth / step) % nodes.length;
      nodes[index] = point.altitude;
      if (step === horizonMaskStep) {
        surveyed[index] = point.surveyedAt;
        methods[index] = point.surveyMethod;
        qualities[index] = point.surveyQuality;
        bounds[index] = point.atLeast;
      }
    }
    altitudes = fallback.points.map((point) =>
      resampledAltitude(nodes, step, point.azimuth),
    );
  } else {
    // Off every grid: each point goes to the nearest 10° direction; the
    // closest point wins a direction, the later one on a tie.
    altitudes = fallback.points.map((point) => point.altitude);
    const distances = altitudes.map(() => Infinity);
    for (const point of points) {
      const scaled = point.azimuth / horizonMaskStep;
      const index = Math.round(scaled) % horizonMaskPointCount;
      const distance = Math.abs(scaled - Math.round(scaled));
      if (distance <= distances[index]) {
        distances[index] = distance;
        altitudes[index] = point.altitude;
      }
    }
  }
  return {
    enabled: Boolean(value.enabled),
    points: fallback.points.map((point, index) => ({
      ...point,
      altitude: altitudes[index],
      ...(surveyed[index] ? { surveyedAt: surveyed[index] } : {}),
      ...(methods[index] ? { surveyMethod: methods[index] } : {}),
      ...(qualities[index] ? { surveyQuality: qualities[index] } : {}),
      ...(bounds[index] ? { atLeast: true } : {}),
    })),
  };
}

/** The 10° sectors (index 0 = north) whose altitude is only a lower bound
 * (`atLeast`, HORIZON-OBSTACLE-HAUT-CODE-02). */
export function horizonAtLeastSectors(value) {
  const out = [];
  normaliseHorizonMask(value).points.forEach((point, index) => {
    if (point.atLeast) out.push(index);
  });
  return out;
}

/** The instant each 10° sector of the mask was last surveyed (index 0 =
 * north, then every 10° eastwards), `null` for a sector « à relever ». */
export function horizonSurveyDates(value) {
  return normaliseHorizonMask(value).points.map((point) =>
    point.surveyedAt ? new Date(point.surveyedAt) : null,
  );
}

/**
 * How a 10° sector was surveyed and how far to trust it:
 * `{ method, quality }`. What the point carries; else `manual`, and `sure`
 * when it has `surveyedAt`, `to-survey` when it has none.
 */
export function surveyProvenance(point) {
  return {
    method: surveyMethodOf(point) ?? "manual",
    quality:
      surveyQualityOf(point) ?? (surveyedAtOf(point) ? "sure" : "to-survey"),
  };
}

/** `{ at, method, panels, azimuthSource? }` as a horizon stores it, or `null`. */
export function normaliseLastSurvey(value) {
  if (!plainObject(value)) return null;
  const at = value.at;
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return null;
  if (!surveyMethods.includes(value.method)) return null;
  if (!Number.isInteger(value.panels) || value.panels < 0) return null;
  return {
    at,
    method: value.method,
    panels: value.panels,
    ...(surveyAzimuthSources.includes(value.azimuthSource)
      ? { azimuthSource: value.azimuthSource }
      : {}),
  };
}

/**
 * What a horizon says of its survey: `{ at, method, panels, azimuthSource,
 * sure, uncertain, toSurvey, total }`, or `null` when nothing was surveyed
 * (« Horizon à relever »). `at`, `method`, `panels` and `azimuthSource` are
 * the horizon's `lastSurvey` when it has one; else they are derived from the
 * points: the latest `surveyedAt`, the method of the first point having it,
 * no panel. The counts are over the 36 sectors.
 */
export function horizonSurveySummary(horizon) {
  const mask = normaliseHorizonMask(horizon?.mask);
  let latest = null;
  for (const point of mask.points) {
    if (!point.surveyedAt) continue;
    if (!latest || Date.parse(point.surveyedAt) > Date.parse(latest.surveyedAt))
      latest = point;
  }
  // A `lastSurvey` older than the latest sector by more than a minute is
  // stale: a sector was surveyed since (by hand, or by an application that
  // does not write it); the summary is then derived from the points.
  let last = normaliseLastSurvey(horizon?.lastSurvey);
  if (
    last &&
    latest &&
    Date.parse(latest.surveyedAt) - Date.parse(last.at) > lastSurveyToleranceMs
  )
    last = null;
  if (!last && !latest) return null;
  const counts = { sure: 0, uncertain: 0, toSurvey: 0 };
  for (const point of mask.points) {
    const { quality } = surveyProvenance(point);
    if (quality === "sure") counts.sure += 1;
    else if (quality === "uncertain") counts.uncertain += 1;
    else counts.toSurvey += 1;
  }
  const base = last ?? {
    at: new Date(Date.parse(latest.surveyedAt)).toISOString(),
    method: surveyProvenance(latest).method,
    panels: 0,
  };
  return { ...base, ...counts, total: mask.points.length };
}

/**
 * Whole months between the survey instant `at` and `now`, or `null` when
 * `at` is not an instant. Never negative.
 */
export function horizonSurveyAgeMonths(at, now = new Date()) {
  const from = new Date(at);
  const to = new Date(now);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
  let months =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (to.getUTCMonth() - from.getUTCMonth());
  const rest = Date.UTC(
    to.getUTCFullYear(),
    to.getUTCMonth(),
    to.getUTCDate(),
    to.getUTCHours(),
    to.getUTCMinutes(),
    to.getUTCSeconds(),
    to.getUTCMilliseconds(),
  );
  const anchor = Date.UTC(
    to.getUTCFullYear(),
    to.getUTCMonth(),
    from.getUTCDate(),
    from.getUTCHours(),
    from.getUTCMinutes(),
    from.getUTCSeconds(),
    from.getUTCMilliseconds(),
  );
  if (rest < anchor) months -= 1;
  return Math.max(0, months);
}

/**
 * The months to say (« Horizon relevé il y a 20 mois ») when the survey `at`
 * is beyond `horizonSurveyOldMonths` — `now` is strictly after `at` plus that
 * many months, the day clamped to the month's end — else `null`. Said, never
 * blocking.
 */
export function horizonSurveyOldMonthsAgo(at, now = new Date()) {
  const months = horizonSurveyAgeMonths(at, now);
  if (months === null) return null;
  const from = new Date(at);
  const limit = new Date(from.getTime());
  limit.setUTCDate(1);
  limit.setUTCMonth(limit.getUTCMonth() + horizonSurveyOldMonths);
  const daysInMonth = new Date(
    Date.UTC(limit.getUTCFullYear(), limit.getUTCMonth() + 1, 0),
  ).getUTCDate();
  limit.setUTCDate(Math.min(from.getUTCDate(), daysInMonth));
  return new Date(now).getTime() > limit.getTime() ? months : null;
}

/** Whether the place's mask actually hides part of the sky (a point above
 * the horizon line): « Aucun horizon » is said when it does not (the
 * place's details of « Cette nuit »). */
export function horizonMaskHasProfile(value) {
  return normaliseHorizonMask(value).points.some((point) => point.altitude > 0);
}

/** How many of the mask's directions rise above 0°: the points the recorded
 * horizon traces (the mask always holds thirty-six). */
export function horizonTracedPointCount(value) {
  return normaliseHorizonMask(value).points.filter(
    (point) => point.altitude > 0,
  ).length;
}

export function horizonAltitude(mask, azimuth) {
  return interpolatedAltitude(
    canonicalPoints(mask) ?? normaliseHorizonMask(mask).points,
    azimuth,
    (point) => point.altitude,
  );
}

/**
 * The profile altitude a visibility calculation compares a target with
 * (HORIZON-OBSTACLE-HAUT-CODE-02): `horizonAltitude`, except that a point
 * « at least » (`atLeast`) counts as 90° — its sky is hidden up to the bound
 * and unknown above, never clear. The drawings of the line keep
 * `horizonAltitude` (the bound as read). A mask without the field reads the
 * same as `horizonAltitude`, to the bit.
 */
export function horizonVisibilityAltitude(mask, azimuth) {
  return interpolatedAltitude(
    canonicalPoints(mask) ?? normaliseHorizonMask(mask).points,
    azimuth,
    (point) =>
      point.atLeast === true
        ? horizonAtLeastVisibilityAltitude
        : point.altitude,
  );
}

function interpolatedAltitude(points, azimuth, altitudeOf) {
  const normalizedAzimuth = wrapAzimuth(Number(azimuth));
  const nextIndex =
    Math.ceil(normalizedAzimuth / horizonMaskStep) % points.length;
  const previousIndex = (nextIndex - 1 + points.length) % points.length;
  const previous = points[previousIndex];
  const next = points[nextIndex];
  const previousAzimuth = previous.azimuth;
  const nextAzimuth =
    next.azimuth > previousAzimuth ? next.azimuth : next.azimuth + 360;
  const adjustedAzimuth =
    normalizedAzimuth < previousAzimuth
      ? normalizedAzimuth + 360
      : normalizedAzimuth;
  const ratio =
    (adjustedAzimuth - previousAzimuth) / (nextAzimuth - previousAzimuth);
  const before = altitudeOf(previous);
  return before + (altitudeOf(next) - before) * ratio;
}

// Sixteen-point compass label for one sampled azimuth, used by the editor's
// readout and by the direction selector.
export function horizonCardinalDirection(azimuth, locale = "fr") {
  return cardinalDirection(azimuth, locale, 16);
}

// ---------------------------------------------------------------------------
// Several horizons for one place (HORIZONS-01-MODEL, w67).
//
// A place of the library carries `horizons: [{ id, name, mask }]`, from 0 to
// `placeHorizonLimit`, one per observing post (« Balcon », « Jardin »); each
// `mask` is a mask of the shape above, its points carrying their own
// `surveyedAt`. Its `horizonMask` is the **combined** mask, derived, never
// written by hand: at each azimuth the lowest of its horizons (the sky seen
// from at least one post), which is what « Ce soir » reads without a plan. A
// place with one horizon has that horizon's mask as its `horizonMask`: for it
// nothing changes. A place with none keeps the `horizonMask` it was written
// with (`null`, or a mask that records nothing), as before.
//
// A plan does not observe from every post: its copy of the place
// (`planPlaceCopy`) names ONE horizon, `horizon: { id, name }`, and its
// `horizonMask` is that horizon's mask, frozen like the rest of the copy;
// every reader of the plan keeps reading `location.horizonMask`. A copy
// written before the field has no `horizon`: it is « the only horizon of the
// place at the time of the plan », and nothing rewrites it.
//
// A place stored before the field (no `horizons`) is read as one horizon
// named `placeHorizonDefaultName` when its mask records something (a profile
// or a surveyed sector), with the stable id `migratedHorizonId(place.id)` —
// the service, the phone and the web derive the same, so a plan that names it
// keeps naming it once the place is written again — and as none otherwise.
// The stored name is neutral; the screens show it translated.
//
// The shared fixture is
// `packages/astro-contracts/fixtures/places/places-horizons.json`; the
// phone's port (the phone's port) replays it.
// ---------------------------------------------------------------------------

/** At most six horizons for one place (« Plusieurs horizons », question 8). */
export const placeHorizonLimit = 6;
/** A horizon's id: chosen by the client, never changed (a UUID for a new one). */
export const placeHorizonIdPattern = /^[A-Za-z0-9._:-]{1,160}$/;
export const placeHorizonNameLimit = 100;
/** The name of the horizon a place stored before the field is read with. */
export const placeHorizonDefaultName = "Horizon";

const plainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The id of the one horizon a place stored before the field is read with. */
export function migratedHorizonId(placeId) {
  return `${String(placeId ?? "")}:horizon`;
}

/** Whether `mask` records something: a sector above 0°, or a surveyed one. */
export function horizonMaskRecorded(mask) {
  if (!plainObject(mask)) return false;
  return normaliseHorizonMask(mask).points.some(
    (point) => point.altitude > 0 || Boolean(point.surveyedAt),
  );
}

/** One horizon as stored (`{ id, name, mask }`), or `null` when it is not one. */
export function normalisePlaceHorizon(value) {
  if (!plainObject(value)) return null;
  const id = typeof value.id === "string" ? value.id : "";
  const name = typeof value.name === "string" ? value.name : "";
  if (!placeHorizonIdPattern.test(id)) return null;
  if (!name.trim() || name.length > placeHorizonNameLimit) return null;
  if (!plainObject(value.mask)) return null;
  const lastSurvey = normaliseLastSurvey(value.lastSurvey);
  return {
    id,
    name,
    mask: normaliseHorizonMask(value.mask),
    ...(lastSurvey ? { lastSurvey } : {}),
  };
}

/**
 * The horizons of `place`, in order: its own `horizons` (each normalised, a
 * malformed one or a repeated id left out, six at most); for a plan's copy,
 * the one it names with its mask; for a place stored before the field, the
 * one horizon its recorded mask is read as, or none.
 */
export function placeHorizons(place) {
  if (!plainObject(place)) return [];
  if (Array.isArray(place.horizons)) {
    const seen = new Set();
    const horizons = [];
    for (const entry of place.horizons) {
      const horizon = normalisePlaceHorizon(entry);
      if (!horizon || seen.has(horizon.id)) continue;
      seen.add(horizon.id);
      horizons.push(horizon);
      if (horizons.length === placeHorizonLimit) break;
    }
    return horizons;
  }
  const chosen = planHorizonRef(place);
  if (chosen)
    return [{ ...chosen, mask: normaliseHorizonMask(place.horizonMask) }];
  if (!horizonMaskRecorded(place.horizonMask)) return [];
  return [
    {
      id: migratedHorizonId(place.id),
      name: placeHorizonDefaultName,
      mask: normaliseHorizonMask(place.horizonMask),
    },
  ];
}

/** The horizon `id` of `place`, or `null`. */
export function placeHorizon(place, id) {
  return placeHorizons(place).find((horizon) => horizon.id === id) ?? null;
}

// What a point hides for the permissive combination: its altitude, 90° when
// it is only « at least » (HORIZON-OBSTACLE-HAUT-CODE-02: a post whose line
// is known frees more sky than one whose obstacle went past its images).
const visibilityOf = (point) =>
  point.atLeast === true ? horizonAtLeastVisibilityAltitude : point.altitude;

/**
 * The permissive mask of `horizons` (`{ mask }` each): at each 10° the
 * lowest of them (a point « at least » counting as 90°), with that horizon's
 * point (its `surveyedAt`), the first on a tie; a horizon switched off hides nothing, so the combined mask is then
 * that horizon's own (the first one off). No horizon: the default mask.
 */
export function combineHorizonMasks(horizons) {
  const masks = (Array.isArray(horizons) ? horizons : []).map((horizon) =>
    normaliseHorizonMask(horizon?.mask),
  );
  if (!masks.length) return defaultHorizonMask();
  const off = masks.find((mask) => !mask.enabled);
  if (off) return off;
  return {
    enabled: true,
    points: masks[0].points.map((_, index) =>
      masks.reduce(
        (lowest, mask) =>
          visibilityOf(mask.points[index]) < visibilityOf(lowest)
            ? mask.points[index]
            : lowest,
        masks[0].points[index],
      ),
    ),
  };
}

/** The combined mask of `place` (`combineHorizonMasks` of its horizons). */
export function combinedHorizon(place) {
  return combineHorizonMasks(placeHorizons(place));
}

/** The `horizon: { id, name }` a plan's copy names, or `null`. */
export function planHorizonRef(place) {
  const ref = plainObject(place) ? place.horizon : null;
  if (!plainObject(ref)) return null;
  const id = typeof ref.id === "string" ? ref.id : "";
  const name = typeof ref.name === "string" ? ref.name : "";
  if (!placeHorizonIdPattern.test(id) || !name.trim()) return null;
  return { id, name };
}

// Same sky: the same switch and the same altitudes, whatever the survey
// dates (a writer that predates them sends none).
function sameHorizonSky(left, right) {
  const a = normaliseHorizonMask(left);
  const b = normaliseHorizonMask(right);
  return (
    a.enabled === b.enabled &&
    a.points.every(
      (point, index) =>
        Math.abs(point.altitude - b.points[index].altitude) < 1e-9,
    )
  );
}

/**
 * The horizons a place keeps when a writer that knows only `horizonMask`
 * writes `mask` over `horizons` (an application older than the field, or a
 * screen that still edits the one mask): with two horizons or more, the same
 * sky as their combined mask changes nothing, another one replaces the
 * first horizon's mask and keeps the others; with one horizon or none, the
 * place is read as before the field — one horizon from a mask that records
 * something (keeping that horizon's id and name), none otherwise.
 */
export function placeHorizonsAfterMaskWrite(horizons, mask, placeId) {
  const kept = placeHorizons({
    horizons: Array.isArray(horizons) ? horizons : [],
  });
  if (kept.length >= 2) {
    if (sameHorizonSky(mask, combineHorizonMasks(kept))) return kept;
    // The sky changed: whatever `lastSurvey` said no longer holds.
    const { lastSurvey: _stale, ...first } = kept[0];
    return [{ ...first, mask: normaliseHorizonMask(mask) }, ...kept.slice(1)];
  }
  if (!horizonMaskRecorded(mask)) return [];
  return [
    {
      id: kept[0]?.id ?? migratedHorizonId(placeId),
      name: kept[0]?.name ?? placeHorizonDefaultName,
      mask: withBoundsKept(normaliseHorizonMask(mask), kept[0]?.mask),
    },
  ];
}

// HORIZON-OBSTACLE-HAUT-CODE-02: a writer older than `atLeast` sends the
// mask back without it; a point it left at the same altitude keeps it.
function withBoundsKept(mask, before) {
  if (!before) return mask;
  const old = normaliseHorizonMask(before).points;
  return {
    ...mask,
    points: mask.points.map((point, index) =>
      old[index]?.atLeast &&
      !point.atLeast &&
      Math.abs(old[index].altitude - point.altitude) < 1e-9
        ? { ...point, atLeast: true }
        : point,
    ),
  };
}

/**
 * `place` as the library keeps it: its horizons (`placeHorizons`, then the
 * rule of `placeHorizonsAfterMaskWrite` for a `horizonMask` edited apart
 * from them) and its `horizonMask` derived — the combined mask, or, without
 * a horizon, the mask it was written with (`null` when none). A place that
 * names one of its horizons (`horizon`, a plan's copy written back to the
 * library) has a different mask written to that horizon, not to the first.
 * A screen that changes `horizons` derives `horizonMask` with them (or drops
 * it): a stale `horizonMask` beside new horizons reads as an edit.
 */
export function libraryPlaceHorizons(place) {
  if (!plainObject(place)) return place;
  const written = plainObject(place.horizonMask) ? place.horizonMask : null;
  const own = placeHorizons({
    id: place.id,
    horizons: place.horizons,
    horizonMask: written,
  });
  const named = planHorizonRef(place);
  const target = named && own.find((horizon) => horizon.id === named.id);
  // Horizons given without a mask: the mask is theirs to derive, not an edit.
  const horizons =
    written === null && Array.isArray(place.horizons)
      ? own
      : target
        ? own.map((horizon) =>
            horizon === target && !sameHorizonSky(written, horizon.mask)
              ? { ...horizon, mask: normaliseHorizonMask(written) }
              : horizon,
          )
        : placeHorizonsAfterMaskWrite(own, written, place.id);
  const { horizon: _horizon, ...rest } = place;
  return {
    ...rest,
    horizons,
    horizonMask: horizons.length
      ? combineHorizonMasks(horizons)
      : written && normaliseHorizonMask(written),
  };
}

/**
 * What a plan keeps of `place`: the one copy point. A place of the library
 * (it carries `horizons`) is copied with the horizon `horizonId` — the first
 * one when none is chosen or when it is not there — as `horizon: { id, name }`
 * and that horizon's mask as `horizonMask`, and without its other horizons;
 * a place without horizon keeps its own `horizonMask` and names none. A copy
 * already made (no `horizons`) is kept as it is: its horizon is frozen.
 */
export function planPlaceCopy(place, horizonId = null) {
  if (!plainObject(place)) return place;
  const { horizons: _horizons, horizon: _horizon, ...copy } = place;
  if (!Array.isArray(place.horizons)) {
    const ref = planHorizonRef(place);
    return ref ? { ...copy, horizon: ref } : copy;
  }
  const horizons = placeHorizons(place);
  const chosen =
    horizons.find((horizon) => horizon.id === horizonId) ?? horizons[0];
  if (!chosen) return copy;
  return {
    ...copy,
    horizon: { id: chosen.id, name: chosen.name },
    horizonMask: chosen.mask,
  };
}
