// The one rule that decides, for the guards of the mount and for the
// planner, whether the limits measured with a set-up replace the zenith and
// the cable sector (`measuredLimitsReplace`), and the test of a point of the
// sky against those zones. The shared fixture `planner-point-constraint`
// holds its cases.
//
// The zones travel with the plan's `mountSafety` at the time of a
// computation only, never stored with the plan: `measuredZones` (the zones
// of the active set of the plan's set-up and of the mount alone, as the
// phone keeps them, `mount-limits.schema.json` `zone`) and
// `measuredLatitude` (the place's latitude, to read a point's axes).

const RAD = Math.PI / 180;

function signed(degrees) {
  const wrapped = ((degrees % 360) + 360) % 360;
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

const finite = (value) =>
  value !== null && value !== "" && Number.isFinite(Number(value));

/**
 * C1: the measured limits replace the zenith and the cable sector when the
 * plan says so (on unless it says `false`) and the set-up holds zones.
 */
export function measuredLimitsReplace(mountSafety, { zonesHeld } = {}) {
  return mountSafety?.measuredLimitsReplace !== false && Boolean(zonesHeld);
}

/** The zones and latitude a computation carries, when there are zones. */
export function withMeasuredZones(mountSafety, { zones, latitude } = {}) {
  if (!Array.isArray(zones) || zones.length === 0 || !finite(latitude))
    return mountSafety;
  return {
    ...(mountSafety || {}),
    measuredZones: zones,
    measuredLatitude: Number(latitude),
  };
}

/** The zones carried by [mountSafety] (an empty list when none). */
export function carriedMeasuredZones(mountSafety) {
  return Array.isArray(mountSafety?.measuredZones)
    ? mountSafety.measuredZones
    : [];
}

/**
 * The axes of the mount pointing at [altitude], [azimuth] (degrees, the
 * azimuth from the north towards the east) seen from [latitude], in the
 * frame of [geometry] (a German mount on the side its hour angle gives it,
 * an alt-azimuth one nearest to the origin).
 */
export function measuredLimitAxes(geometry, altitude, azimuth, latitude) {
  if (geometry === "altAz")
    return { first: signed(Number(azimuth)), second: Number(altitude) };
  const a = Number(altitude) * RAD;
  const az = Number(azimuth) * RAD;
  const phi = Number(latitude) * RAD;
  const sinDec =
    Math.sin(a) * Math.sin(phi) + Math.cos(a) * Math.cos(phi) * Math.cos(az);
  const dec = Math.asin(Math.max(-1, Math.min(1, sinDec))) / RAD;
  const hourAngle =
    Math.atan2(
      -Math.sin(az) * Math.cos(a),
      Math.cos(phi) * Math.sin(a) - Math.sin(phi) * Math.cos(a) * Math.cos(az),
    ) / RAD;
  const hemisphere = Number(latitude) < 0 ? -1 : 1;
  const h = signed(hourAngle);
  const d = dec * hemisphere;
  return h >= 0
    ? { first: signed(h - 90) * hemisphere, second: 90 - d }
    : { first: signed(h + 90) * hemisphere, second: d - 90 };
}

function contains(zone, axes) {
  const bound = (key) => (finite(zone?.[key]) ? Number(zone[key]) : null);
  const firstMin = bound("firstMin");
  const firstMax = bound("firstMax");
  const secondMin = bound("secondMin");
  const secondMax = bound("secondMax");
  return (
    (firstMin === null || axes.first >= firstMin - 1e-9) &&
    (firstMax === null || axes.first <= firstMax + 1e-9) &&
    (secondMin === null || axes.second >= secondMin - 1e-9) &&
    (secondMax === null || axes.second <= secondMax + 1e-9)
  );
}

/** The first of [zones] the point stands in, `null` when none. */
export function measuredLimitZoneAt(zones, point, latitude) {
  if (!finite(point?.altitude) || !finite(point?.azimuth) || !finite(latitude))
    return null;
  for (const zone of zones || []) {
    const axes = measuredLimitAxes(
      zone?.geometry,
      point.altitude,
      point.azimuth,
      latitude,
    );
    if (contains(zone, axes)) return zone;
  }
  return null;
}

/**
 * The zones the web planner judges a plan with, from the read of
 * `GET /v1/manage/equipment/{id}/limits` (`{ sets, zones }`): those of the
 * active set of the plan's set-up (`<telescope id or ->|<camera id or ->`)
 * and of the mount alone (`-|-`), in the shape the phone keeps them.
 */
export function activeMeasuredZones(read, { telescopeId, cameraId } = {}) {
  const piece = (id) => (id && id !== "none" ? String(id) : "-");
  const own = `${piece(telescopeId)}|${piece(cameraId)}`;
  const active = new Set(
    (read?.sets || [])
      .filter(
        (set) =>
          set?.active && (set.assembly === own || set.assembly === "-|-"),
      )
      .map((set) => set.id),
  );
  return (read?.zones || []).filter((zone) => active.has(zone?.setId));
}
