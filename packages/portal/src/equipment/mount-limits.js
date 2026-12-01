/**
 * POSITIONS-LIMITES-RESTE-02 — the limits measured on a mount, as the
 * service keeps them (`mount-limits.schema.json`, migration 155): the
 * shapes, the checks of a write and the rule of the merge.
 *
 * A set-up (`assembly`: `<telescope id or ->|<camera id or ->`, `-|-` for
 * the mount alone) carries one or more named **sets** of limits (the owner,
 * 21/11/2026: « pour une même configuration on peut installer les choses
 * différemment »), one of them active: the latest activated. A zone is a
 * rectangle in the plane of the two axes of the mount, in one set: it holds
 * only for that set-up (« seule celle mesuree avec ce montage compte ») and
 * only while its set is the active one. No position of a place: two angles
 * of the axes.
 *
 * The merge, set by set then zone by zone: the write whose `updatedAt` is
 * the latest wins, the other one is told so (`superseded`, with the one
 * kept). A deleted set or zone never comes back: its id is kept as a
 * tombstone and every later write of it answers `deleted`; deleting a set
 * deletes its zones.
 */

export class MountLimitError extends Error {
  constructor(code, message, { status = 400, ...details } = {}) {
    super(message);
    this.name = "MountLimitError";
    this.code = code;
    this.status = status;
    this.body = { error: { code, message }, ...details };
    Object.assign(this, details);
  }
}

const invalid = (message, field) =>
  new MountLimitError("invalid_request", message, {
    status: 400,
    ...(field ? { field } : {}),
  });

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The largest zone written, as JSON (a zone is a few hundred bytes). */
export const MOUNT_LIMIT_ZONE_MAX_BYTES = 8 * 1024;

/** The most zones a mount holds (live ones; a guard, not an offer). */
export const MOUNT_LIMIT_ZONES_PER_MOUNT = 200;

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const PIECE = /^[^|\s]{1,128}$/;
const GEOMETRIES = new Set(["german", "altAz"]);
const REASONS = new Set([
  "tube",
  "camera",
  "cable",
  "counterweight",
  "motor",
  "obstacle",
  "other",
]);
const SOURCES = new Set(["pad", "trial", "hand"]);
const APPROACHES = new Set(["firstUp", "firstDown", "secondUp", "secondDown"]);
const BOUNDS = ["firstMin", "firstMax", "secondMin", "secondMax"];

/** A zone's or a set's id, or a refusal. */
export function mountLimitId(value, field = "zoneId") {
  const id = String(value ?? "");
  if (!ID.test(id)) throw invalid(`The ${field} is not valid.`, field);
  return id;
}

export const mountLimitZoneId = (value) => mountLimitId(value, "zoneId");

/** `<telescope id or ->|<camera id or ->`, or a refusal. */
export function mountLimitAssembly(value) {
  const text = String(value ?? "");
  const parts = text.split("|");
  if (parts.length !== 2 || !parts.every((part) => PIECE.test(part)))
    throw invalid(
      "The set-up is `<telescope id or ->|<camera id or ->`.",
      "assembly",
    );
  return text;
}

const finite = (value) => typeof value === "number" && Number.isFinite(value);

const angle = (value, field) => {
  if (!finite(value) || Math.abs(value) > 100000)
    throw invalid(`${field} is a number of degrees.`, field);
  return Math.round(value * 1000) / 1000;
};

/** An ISO time, or a refusal. */
export function mountLimitTime(value, field) {
  const text = String(value ?? "");
  const at = Date.parse(text);
  if (!text || Number.isNaN(at))
    throw invalid(`${field} is an ISO time.`, field);
  return new Date(at).toISOString();
}

/**
 * The zone of a write, kept to its known fields: what the service stores.
 * Never a position of a place, never a name of a person.
 */
export function mountLimitZoneInput(value) {
  if (!isObject(value)) throw invalid("The zone is a JSON object.", "zone");
  const setId = mountLimitId(value.setId, "setId");
  if (!GEOMETRIES.has(value.geometry))
    throw invalid("geometry is german or altAz.", "geometry");
  if (!REASONS.has(value.reason))
    throw invalid("reason is not known.", "reason");
  if (!SOURCES.has(value.source))
    throw invalid("source is not known.", "source");
  if (!isObject(value.stopPoint))
    throw invalid("stopPoint is { first, second }.", "stopPoint");
  const zone = {
    setId,
    geometry: value.geometry,
    reason: value.reason,
    source: value.source,
    measuredAt: mountLimitTime(value.measuredAt, "measuredAt"),
    stopPoint: {
      first: angle(value.stopPoint.first, "stopPoint.first"),
      second: angle(value.stopPoint.second, "stopPoint.second"),
    },
    margin: angle(value.margin, "margin"),
  };
  if (value.approach !== undefined && value.approach !== null) {
    if (!APPROACHES.has(value.approach))
      throw invalid("approach is not known.", "approach");
    zone.approach = value.approach;
  }
  for (const key of BOUNDS) {
    if (value[key] === undefined || value[key] === null) continue;
    zone[key] = angle(value[key], key);
  }
  if (value.stopDistance !== undefined && value.stopDistance !== null)
    zone.stopDistance = angle(value.stopDistance, "stopDistance");
  for (const key of ["note", "assemblyLabel"]) {
    if (value[key] === undefined || value[key] === null) continue;
    if (typeof value[key] !== "string") throw invalid(`${key} is a text.`, key);
    // Controls removed, 500 characters at most.
    const text = value[key].replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (text) zone[key] = text.slice(0, 500);
  }
  if (value.toReverify === true) zone.toReverify = true;
  if (
    Buffer.byteLength(JSON.stringify(zone), "utf8") > MOUNT_LIMIT_ZONE_MAX_BYTES
  )
    throw new MountLimitError("payload_too_large", "The zone is too large.", {
      status: 413,
    });
  return zone;
}

const SPEED = (value, field) => {
  if (!finite(value) || value <= 0 || value > 20)
    throw invalid(`${field} is a speed in degrees a second.`, field);
  return value;
};

/** The two speeds of a mount's automatic trial. */
export function mountLimitSettingsInput(value) {
  if (!isObject(value))
    throw invalid("The settings are a JSON object.", "settings");
  if (!isObject(value.speeds))
    throw invalid("speeds is { safe, risk }.", "speeds");
  return {
    speeds: {
      safe: SPEED(value.speeds.safe, "speeds.safe"),
      risk: SPEED(value.speeds.risk, "speeds.risk"),
    },
  };
}

/**
 * A set of limits as a client writes it: its set-up, its name (`null`: the
 * default name the app translates), when it was made the active set of its
 * set-up (`null`: never), and the stop distances its trials measured.
 */
export function mountLimitSetInput(value) {
  if (!isObject(value)) throw invalid("The set is a JSON object.", "set");
  const set = { assembly: mountLimitAssembly(value.assembly), name: null };
  if (value.name !== undefined && value.name !== null) {
    if (typeof value.name !== "string")
      throw invalid("name is a text.", "name");
    const name = value.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    set.name = name ? name.slice(0, 80) : null;
  }
  set.activatedAt =
    value.activatedAt === undefined || value.activatedAt === null
      ? null
      : mountLimitTime(value.activatedAt, "activatedAt");
  const trials = value.trials ?? [];
  if (!Array.isArray(trials) || trials.length > 20)
    throw invalid("trials is a list.", "trials");
  set.trials = trials.map((trial, index) => {
    if (!isObject(trial)) throw invalid("A trial is an object.", "trials");
    const out = { at: mountLimitTime(trial.at, `trials.${index}.at`) };
    if (trial.stopDistance !== undefined && trial.stopDistance !== null)
      out.stopDistance = angle(trial.stopDistance, "stopDistance");
    if (isObject(trial.fastStop)) {
      const pace = String(trial.fastStop.pace ?? "");
      if (!/^[a-z]{1,16}$/i.test(pace))
        throw invalid("fastStop.pace is not known.", "fastStop");
      out.fastStop = {
        pace,
        degrees: angle(trial.fastStop.degrees, "fastStop.degrees"),
      };
    }
    return out;
  });
  return set;
}

/**
 * The time a write is kept with: the client's (the merge's rule), never
 * later than the service's own clock (a phone whose clock runs ahead never
 * wins every later write).
 */
export function mountLimitWriteTime(value, now = new Date()) {
  const at = mountLimitTime(value, "updatedAt");
  return Date.parse(at) > now.getTime() ? now.toISOString() : at;
}

/** A zone row as the API shows it. */
export function mountLimitZoneResource(row) {
  if (row.deleted_at)
    return { id: row.id, deleted: true, deletedAt: row.deleted_at };
  let zone = {};
  try {
    zone = JSON.parse(row.zone_json || "{}");
  } catch {
    zone = {};
  }
  return {
    id: row.id,
    mountId: row.mount_equipment_id,
    ...zone,
    setId: row.set_id,
    updatedAt: row.updated_at,
  };
}

/** A set row as the API shows it; `active` among the sets of [rows]. */
export function mountLimitSetResource(row, rows = [row]) {
  if (row.deleted_at)
    return { id: row.id, deleted: true, deletedAt: row.deleted_at };
  let settings = {};
  try {
    settings = JSON.parse(row.settings_json || "{}");
  } catch {
    settings = {};
  }
  return {
    id: row.id,
    mountId: row.mount_equipment_id,
    assembly: row.assembly_key,
    name: row.name ?? null,
    activatedAt: row.activated_at ?? null,
    active: mountLimitActiveSetId(rows, row.assembly_key) === row.id,
    trials: Array.isArray(settings.trials) ? settings.trials : [],
    updatedAt: row.updated_at,
  };
}

/**
 * The active set of [assembly] among [rows]: the live set activated last
 * (ties: the larger id), `null` when none was ever activated.
 */
export function mountLimitActiveSetId(rows, assembly) {
  let best = null;
  for (const row of rows) {
    if (row.deleted_at || row.assembly_key !== assembly || !row.activated_at)
      continue;
    if (
      !best ||
      row.activated_at > best.activated_at ||
      (row.activated_at === best.activated_at && row.id > best.id)
    )
      best = row;
  }
  return best?.id ?? null;
}

/** A settings row as the API shows it. */
export function mountLimitSettingsResource(row) {
  if (!row) return null;
  let settings = {};
  try {
    settings = JSON.parse(row.settings_json || "{}");
  } catch {
    settings = {};
  }
  return { ...settings, updatedAt: row.updated_at };
}
