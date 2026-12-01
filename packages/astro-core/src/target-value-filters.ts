// SEARCH-CRITERIA-CODE-01: the three criteria every list of targets shares —
// constellation, magnitude, apparent size — judged on what the catalogue
// already holds. The application judges the same way (the two sides are
// pinned by the fixtures `target-value-matches` and `suggest-filter-values`).
//
//   - constellation: one or several (« ou »), by the catalogue key (the IAU
//     abbreviation, `Lyr`); whatever spelling a caller carries (« Lyre »,
//     « Lyra ») is read through `canonicalConstellationKey`.
//   - magnitude: « plus brillante que » — the integrated magnitude must be at
//     most `magnitudeMax` (a small number is a bright target).
//   - apparent size: the major axis of the target, in arcminutes, at least
//     `sizeMinArcmin` and/or at most `sizeMaxArcmin`; both ends are included.
//
// A target with no value for a criterion that is set is left out (a dark
// nebula often has no magnitude); a criterion that is not set never reads its
// value. A reversed size range keeps nothing: it is not swapped.
import {
  canonicalConstellationKey,
  constellationKeys,
} from "./constellations.js";

export interface TargetValueFilters {
  /** Catalogue keys (`Lyr`), in the catalogue's order; none: all. */
  constellations: string[];
  /** The faintest magnitude kept; `null`: no limit. */
  magnitudeMax: number | null;
  /** The smallest major axis kept, in arcminutes; `null`: no limit. */
  sizeMinArcmin: number | null;
  /** The largest major axis kept, in arcminutes; `null`: no limit. */
  sizeMaxArcmin: number | null;
}

/** The magnitudes the pills offer: the naked eye, binoculars, a telescope. */
export const targetMagnitudeChoices: readonly number[] = Object.freeze([
  6, 9, 12,
]);

/** The sizes the pills offer, in arcminutes. */
export const targetSizeChoices: readonly number[] = Object.freeze([
  5, 15, 30, 60,
]);

/** The full Moon, in arcminutes: the landmark under the size pills. */
export const targetFullMoonArcmin = 31;

/**
 * « Tient dans le champ »: the target takes at most this share of the short
 * side of the field (the 68 % of `photoAdviceRule`).
 */
export const targetFitShare = 0.68;

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * The criteria made whole (`TargetValueFilters.normalised`): the
 * constellations read through their spellings, deduped, dropped when they
 * name none and put in the catalogue's order; a number that is not finite is
 * no limit. Anything that is not an object is no criterion.
 */
export function normalizeTargetValues(raw: unknown): TargetValueFilters {
  const value =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const keys = new Set<string>();
  if (Array.isArray(value.constellations)) {
    for (const spelling of value.constellations) {
      const key = canonicalConstellationKey(spelling);
      if (key) keys.add(key);
    }
  }
  return {
    constellations: constellationKeys.filter((key) => keys.has(key)),
    magnitudeMax: finite(value.magnitudeMax),
    sizeMinArcmin: finite(value.sizeMinArcmin),
    sizeMaxArcmin: finite(value.sizeMaxArcmin),
  };
}

/** Nothing set. */
export function targetValuesEmpty(raw: unknown): boolean {
  return targetValuesActiveCount(raw) === 0;
}

/** How many of the three criteria are set (what a badge counts). */
export function targetValuesActiveCount(raw: unknown): number {
  const values = normalizeTargetValues(raw);
  return (
    (values.constellations.length ? 1 : 0) +
    (values.magnitudeMax === null ? 0 : 1) +
    (values.sizeMinArcmin === null && values.sizeMaxArcmin === null ? 0 : 1)
  );
}

/**
 * The criteria as they are stored: only what is set, so a setting stored
 * before the criteria existed (no `values` at all) reads as none.
 */
export function targetValuesToStorage(raw: unknown): Record<string, unknown> {
  const values = normalizeTargetValues(raw);
  return {
    ...(values.constellations.length
      ? { constellations: values.constellations }
      : {}),
    ...(values.magnitudeMax === null
      ? {}
      : { magnitudeMax: values.magnitudeMax }),
    ...(values.sizeMinArcmin === null
      ? {}
      : { sizeMinArcmin: values.sizeMinArcmin }),
    ...(values.sizeMaxArcmin === null
      ? {}
      : { sizeMaxArcmin: values.sizeMaxArcmin }),
  };
}

/**
 * The major axis of a target in arcminutes: the larger of the positive
 * numbers of `[major, minor]`; `null` when the size is absent, empty or not a
 * positive number.
 */
export function targetMajorAxisArcmin(sizeArcmin: unknown): number | null {
  if (!Array.isArray(sizeArcmin)) return null;
  let largest: number | null = null;
  for (const axis of sizeArcmin) {
    if (typeof axis === "number" && Number.isFinite(axis) && axis > 0) {
      if (largest === null || axis > largest) largest = axis;
    }
  }
  return largest;
}

/** The constellation criterion alone (true when it is not set). */
export function targetConstellationMatches(
  raw: unknown,
  constellation: unknown,
): boolean {
  const values = normalizeTargetValues(raw);
  if (!values.constellations.length) return true;
  const key = canonicalConstellationKey(constellation);
  return key !== null && values.constellations.includes(key);
}

/** The magnitude criterion alone. */
export function targetMagnitudeMatches(
  raw: unknown,
  magnitude: unknown,
): boolean {
  const { magnitudeMax } = normalizeTargetValues(raw);
  if (magnitudeMax === null) return true;
  const value = finite(magnitude);
  return value !== null && value <= magnitudeMax;
}

/** The size criterion alone. */
export function targetSizeMatches(raw: unknown, sizeArcmin: unknown): boolean {
  const { sizeMinArcmin, sizeMaxArcmin } = normalizeTargetValues(raw);
  if (sizeMinArcmin === null && sizeMaxArcmin === null) return true;
  const size = targetMajorAxisArcmin(sizeArcmin);
  if (size === null) return false;
  if (sizeMinArcmin !== null && size < sizeMinArcmin) return false;
  if (sizeMaxArcmin !== null && size > sizeMaxArcmin) return false;
  return true;
}

/**
 * A target of the pack: `constellation` is whatever names its constellation
 * (key or name), `magnitude` its integrated magnitude, `sizeArcmin` its
 * `[major, minor]` axes; any of them may be absent.
 */
export function targetValuesMatch(
  raw: unknown,
  {
    constellation,
    magnitude,
    sizeArcmin,
  }: {
    constellation?: unknown;
    magnitude?: unknown;
    sizeArcmin?: unknown;
  } = {},
): boolean {
  return (
    targetConstellationMatches(raw, constellation) &&
    targetMagnitudeMatches(raw, magnitude) &&
    targetSizeMatches(raw, sizeArcmin)
  );
}

type Candidate = {
  skyTarget?: { constellationKey?: unknown; constellation?: unknown };
  constellationKey?: unknown;
  integratedMagnitude?: unknown;
  apparentSizeArcmin?: unknown;
};

const candidateConstellation = (target: Candidate): unknown => {
  const sky =
    target && typeof target.skyTarget === "object" ? target.skyTarget : null;
  return (
    (sky ? (sky.constellationKey ?? sky.constellation) : undefined) ??
    target?.constellationKey
  );
};

/**
 * A planner candidate (the shape of a card's `target`: `skyTarget.
 * constellationKey`, `integratedMagnitude`, `apparentSizeArcmin`): the same
 * judgement for every list.
 */
export function targetValuesMatchCandidate(
  raw: unknown,
  target: unknown,
): boolean {
  const candidate = (
    target && typeof target === "object" ? target : {}
  ) as Candidate;
  return targetValuesMatch(raw, {
    constellation: candidateConstellation(candidate),
    magnitude: candidate.integratedMagnitude,
    sizeArcmin: candidate.apparentSizeArcmin,
  });
}

/**
 * The largest major axis, in whole arcminutes, that fits the `field` of an
 * equipment (`fieldOfView`: `width` and `height` in degrees): 68 % of its
 * short side. `null` without a usable field.
 */
export function targetFitArcmin(field: unknown): number | null {
  const value = (field && typeof field === "object" ? field : {}) as {
    width?: unknown;
    height?: unknown;
  };
  const width = finite(value.width);
  const height = finite(value.height);
  if (width === null || height === null) return null;
  const short = Math.min(width, height);
  if (!(short > 0)) return null;
  const arcmin = Math.round(short * 60 * targetFitShare);
  return arcmin > 0 ? arcmin : null;
}

/**
 * The next looser pill than `value` among `choices` going the way `looser`
 * points (`-1`: smaller numbers, `1`: larger ones), or `null`.
 */
export function looserChoice(
  value: number,
  choices: readonly number[],
  looser: 1 | -1,
): number | null {
  const ordered = [...choices].sort((a, b) => a - b);
  if (looser > 0) return ordered.find((choice) => choice > value) ?? null;
  return [...ordered].reverse().find((choice) => choice < value) ?? null;
}

/**
 * How many of `candidates` (already narrowed by every other criterion) the
 * criteria leave out for want of a magnitude or a size.
 */
export function countTargetValueUnknowns(
  candidates: unknown,
  raw: unknown,
): { noMagnitude: number; noSize: number } {
  const values = normalizeTargetValues(raw);
  const sizeSet =
    values.sizeMinArcmin !== null || values.sizeMaxArcmin !== null;
  let noMagnitude = 0;
  let noSize = 0;
  for (const entry of Array.isArray(candidates) ? candidates : []) {
    const target = (
      entry && typeof entry === "object" ? entry : {}
    ) as Candidate;
    if (!targetConstellationMatches(values, candidateConstellation(target)))
      continue;
    const magnitude = target.integratedMagnitude;
    const size = target.apparentSizeArcmin;
    const unknownMagnitude =
      values.magnitudeMax !== null && finite(magnitude) === null;
    const unknownSize = sizeSet && targetMajorAxisArcmin(size) === null;
    if (unknownMagnitude && targetSizeMatches(values, size)) noMagnitude += 1;
    if (unknownSize && targetMagnitudeMatches(values, magnitude)) noSize += 1;
  }
  return { noMagnitude, noSize };
}
