// The night of altitude behind a result of the framing editor's search, and
// the dot of the present on it (the planche PLANCHE-CIBLES-CARTES-01, screen
// A2). The same curve the planner's cards draw (`AvailabilityGraph`), computed
// here for a search row from its coordinate -- or, for the Moon and the
// planets, from the ephemeris -- over the night the planner shows.
//
// Two rules: a target that never rises above the horizon during the night has
// no curve at all (a red line stuck to the bottom of the card would say
// nothing), and the dot of the present exists only while the present lies
// inside the night drawn.

import {
  Equator,
  EquatorFromVector,
  Horizon,
  Observer,
  RotateVector,
  Rotation_EQJ_EQD,
  Vector,
} from "astronomy-engine";
import { solarSystemBodyOf } from "./solar-system-position.js";

const DEG = Math.PI / 180;
const stepMs = 15 * 60000;
const cacheLimit = 200;
const cache = new Map();

function equatorOfDate(date, coordinate) {
  const ra = coordinate.ra * DEG;
  const dec = coordinate.dec * DEG;
  const vector = new Vector(
    Math.cos(dec) * Math.cos(ra),
    Math.cos(dec) * Math.sin(ra),
    Math.sin(dec),
    date,
  );
  return EquatorFromVector(RotateVector(Rotation_EQJ_EQD(date), vector));
}

function altitudeAt(date, observer, target) {
  const body = target.ephemeris ? solarSystemBodyOf(target.id) : null;
  const equator = body
    ? Equator(body, date, observer, true, true)
    : equatorOfDate(date, target.coordinate);
  return Horizon(date, observer, equator.ra, equator.dec, "normal");
}

function validNight(night) {
  const start = Date.parse(night?.start);
  const end = Date.parse(night?.end);
  return Number.isFinite(start) && Number.isFinite(end) && end > start
    ? { start, end }
    : null;
}

/**
 * `{ target, series, minAltitude, start, end }` -- the shape `AvailabilityGraph`
 * takes as its `card` -- for the search target [target] (a
 * `framingSearchTarget`) over [night] (`{ start, end }`, ISO instants) at
 * [location], or `null` when the place or the night is missing, when the target
 * is the Sun or has no place, and when it never rises above the horizon during
 * the night.
 */
export function framingSearchCurve({
  target,
  location,
  night,
  minAltitude = 30,
}) {
  const span = validNight(night);
  const latitude = Number(location?.latitude);
  const longitude = Number(location?.longitude);
  if (
    !target?.id ||
    !span ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    target.id === "solar-system-sun" ||
    (!target.ephemeris && !target.coordinate)
  )
    return null;
  const elevation = Number(location?.elevation) || 0;
  const key = [
    target.id,
    span.start,
    span.end,
    latitude,
    longitude,
    elevation,
  ].join("|");
  let series = cache.get(key);
  if (series === undefined) {
    const observer = new Observer(latitude, longitude, elevation);
    const instants = [];
    for (let at = span.start; at < span.end; at += stepMs) instants.push(at);
    instants.push(span.end);
    series = instants.map((at) => {
      const { altitude, azimuth } = altitudeAt(new Date(at), observer, target);
      return { time: new Date(at).toISOString(), altitude, azimuth };
    });
    if (series.every((point) => !(point.altitude > 0))) series = null;
    cache.set(key, series);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
  }
  if (!series) return null;
  return {
    target: { id: target.id },
    series,
    minAltitude: Number.isFinite(Number(minAltitude))
      ? Number(minAltitude)
      : 30,
    start: span.start,
    end: span.end,
  };
}

/**
 * Where the present falls on [curve], in percent of the drawing's box
 * (`{ left, top }`, the very polyline `AvailabilityGraph` draws), or `null`
 * when [nowMs] lies outside the night the curve covers.
 */
export function framingSearchNowPoint(curve, nowMs) {
  if (!curve || !Number.isFinite(nowMs)) return null;
  if (nowMs < curve.start || nowMs > curve.end) return null;
  const { series } = curve;
  if (series.length < 2) return null;
  let index = 0;
  while (
    index < series.length - 2 &&
    Date.parse(series[index + 1].time) <= nowMs
  )
    index += 1;
  const from = Date.parse(series[index].time);
  const to = Date.parse(series[index + 1].time);
  const fraction = to > from ? Math.min(1, (nowMs - from) / (to - from)) : 0;
  const altitude =
    series[index].altitude +
    (series[index + 1].altitude - series[index].altitude) * fraction;
  const clamped = Math.max(0, Math.min(90, altitude));
  return {
    left: Math.round(((index + fraction) / (series.length - 1)) * 10000) / 100,
    top: Math.round((100 - clamped / 0.9) * 100) / 100,
  };
}

const compassPoints = "N NE E SE S SW W NW".split(" ");

/**
 * What the card writes at its end, as the app's rich search card does
 * (`targetCardPosition`): while [nowMs] lies inside the night drawn, the
 * height and the side of the sample nearest to now (`{ kind: "now",
 * altitude, side }`, or `{ kind: "below" }` once the target has set); for
 * another night its highest point (`{ kind: "max", altitude }`). `null`
 * without a curve.
 */
export function framingSearchPosition(curve, nowMs) {
  if (!curve?.series?.length) return null;
  if (Number.isFinite(nowMs) && nowMs >= curve.start && nowMs <= curve.end) {
    let closest = null;
    let gap = Infinity;
    for (const point of curve.series) {
      const distance = Math.abs(Date.parse(point.time) - nowMs);
      if (distance < gap) {
        gap = distance;
        closest = point;
      }
    }
    if (closest) {
      if (closest.altitude < 0) return { kind: "below" };
      const azimuth = ((closest.azimuth % 360) + 360) % 360;
      return {
        kind: "now",
        altitude: Math.round(closest.altitude),
        side: compassPoints[Math.floor(azimuth / 45 + 0.5) % 8],
      };
    }
  }
  const highest = Math.round(
    Math.max(...curve.series.map((point) => point.altitude)),
  );
  return highest < 0 ? { kind: "below" } : { kind: "max", altitude: highest };
}
