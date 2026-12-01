// « Ce soir » has no plan, so its
// suggestions read the place's combined (permissive) mask — the sky seen from
// at least one of its posts. When a target is seen from some posts only, its
// row names them (« Visible depuis Jardin seulement »).
//
// The rule, written once here and, identically, in
// the phone's port (shared fixture
// `places-horizons.json`, block `tonightVisibility`): a post sees a target
// when, at one sample of the target's night inside the suggestion's window
// (bounds included), the target's altitude is not under that post's profile
// at its azimuth (`horizonVisibilityAltitude`: a point « at least » hides up to 90°; an unlit mask hides nothing). The other
// constraints (minimum altitude, Moon, mount) do not depend on the post: the
// window already holds them.
import {
  horizonVisibilityAltitude,
  placeHorizons,
} from "portal/planner/horizon-mask.js";

function instant(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value !== "string") return Number.NaN;
  return Date.parse(value);
}

/**
 * The horizons of `place` (`{ id, name, mask }`, in the place's order) that
 * see the target whose night is `series` (`{ time, altitude, azimuth }`)
 * during `window` (`{ start, end }`: ISO strings, dates or epoch ms).
 * `null` when there is nothing to say: fewer than two horizons, or no
 * usable window.
 */
export function horizonsSeeingTarget(place, series, window) {
  const horizons = placeHorizons(place);
  if (horizons.length < 2) return null;
  const start = instant(window?.start);
  const end = instant(window?.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
    return null;
  const points = (Array.isArray(series) ? series : []).filter((point) => {
    const time = instant(point?.time);
    return (
      Number.isFinite(time) &&
      time >= start &&
      time <= end &&
      Number.isFinite(Number(point.altitude)) &&
      Number.isFinite(Number(point.azimuth))
    );
  });
  return horizons.filter(
    (horizon) =>
      points.length > 0 &&
      (horizon.mask.enabled !== true ||
        points.some(
          (point) =>
            Number(point.altitude) >=
            horizonVisibilityAltitude(horizon.mask, point.azimuth),
        )),
  );
}

/**
 * The posts a suggestion names: those that see it when some of the place's
 * horizons do and others do not; `null` otherwise (every post sees it, none
 * does on its own — the combined mask is lower than each between two of its
 * points — or there is nothing to say).
 */
export function onlyVisibleFromHorizons(place, series, window) {
  const seeing = horizonsSeeingTarget(place, series, window);
  if (!seeing || seeing.length === 0) return null;
  return seeing.length < placeHorizons(place).length ? seeing : null;
}

/** How many horizons the place's combined mask joins: 0 under two. */
export function combinedHorizonCount(place) {
  const count = placeHorizons(place).length;
  return count >= 2 ? count : 0;
}
