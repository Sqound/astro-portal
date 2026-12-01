import { randomUUID } from "node:crypto";
import { publishChange } from "../api/change-bus.js";
import { calibrationValuesChanged } from "../calibration/refresh-hook.js";
import {
  combineHorizonMasks,
  normaliseLastSurvey,
  normalisePlaceHorizon,
  placeHorizonLimit,
  placeHorizons,
  placeHorizonsAfterMaskWrite,
  surveyMethods,
  surveyQualities,
} from "../planner/horizon-mask.js";
import { mergedPlace, repointedPlanLocation } from "../planner/place-merge.js";
import { normalizeKnownPlaceLink, placeKinds } from "../planner/state.js";
import { normalizeSkyEntered } from "../sky-brightness-source.js";
import { createDatabaseDriver } from "./database.js";
import { applyMigrations } from "./migration-runner.js";
import { refreshPlannerPayloadsFor } from "./planner-state-repository.js";

/**
 * The places of
 * a space, a resource of their own read and written by `/v1/places`
 * (`packages/astro-contracts/schemas/api/place.schema.json`, `v1.md`,
 * « Places »). This repository is the only writer of `known_locations`
 * (migration 70: `edited_at`, `deleted_at`) and of `place_preferences` (the
 * default place); the whole-document save of the web planner no longer
 * writes them.
 *
 * The rule of the most recent edit, the place as one block: every write
 * carries `editedAt`, the instant of the person's gesture on the device,
 * capped at the service's clock + 5 minutes (a clock ahead wins for five
 * minutes at most, never for ever). The service keeps the most recent
 * gesture; an older or equal write is answered `applied: false` with what
 * the service keeps, never as an error. A deletion is soft (`deleted_at`,
 * the service's instant) and answers to the same rule through its own
 * instant (`?at=`, kept in `edited_at`): a later edit gives the place back.
 * A tombstone is kept 90 days after the deletion's instant, then purged; an
 * edit older than that never creates the place again.
 *
 * A place used by a plan to execute (`plans.location_json.id`, status
 * `active`) cannot be deleted (`place_in_use`);
 * the other plans keep their own copy of the place. At most 200 live places
 * per space. Each applied write publishes the existing `places` domain of
 * the change signal, after its transaction.
 *
 * Several horizons (HORIZONS-01-MODEL): a place keeps `horizons` (one per
 * observing post, at most six) and its `horizonMask` is their combined mask,
 * derived here (`horizon-mask.js`, the rules of the shared fixture
 * `places-horizons.json`). A place stored before the field is read as one
 * horizon « Horizon » (id `<place id>:horizon`) when its mask records
 * something, as none otherwise: read, never rewritten (no SQL migration — the
 * next write stores the horizons; the phone and the web derive the same id).
 * The safeguard for an application older than the field, whose write carries
 * `horizonMask` and no `horizons`: the horizons the service holds are kept
 * when that mask is the same sky as their combined mask; a different mask
 * (the older application surveyed again) replaces the first horizon's and
 * keeps the others; a place with one horizon or none is read from that mask,
 * as before the field (`placeHorizonsAfterMaskWrite`). A write that gives
 * `horizons` has its `horizonMask` ignored and derived. The place stays one
 * block under the rule of the most recent edit.
 *
 * Merge (PLACES-MERGE-01, `POST /v1/places/{kept}/merge`): two places of the
 * space become one, in one transaction, and only when the person asks (the
 * clients flag pairs less than 20 m apart, never merge on their own). The
 * kept place keeps its id, name and settings and gains every horizon of both
 * (`place-merge.js`, the shared fixture `places-merge.json`); the absorbed
 * place's sky measures (`place_sky_measures`) move to the kept place (one
 * per night: the most recent wins), the default place and the plans to
 * execute that used it are repointed (a plan keeps its own frozen mask and
 * its horizon, now one of the kept place's; the plans executed, partial,
 * abandoned or archived keep their copy as it is — a merge is not a deletion
 * and passes over `place_in_use`), and the absorbed place becomes a
 * tombstone that says where it went (`mergedInto { placeId, mergedAt }` in
 * its details). That tombstone is kept while a plan still names it, for the
 * Journal and the statistics to read the nights done there under the kept
 * place (`mergedPlaceAliases`), and no write ever brings it back. The merge
 * applies whatever the edits of the two places since its gesture (it reads
 * them as they are now); its `editedAt` only moves the kept place's and the
 * default place's instants forward, so that an older queued write cannot
 * undo it.
 */

export const PLACE_LIMIT = 200;
export const PLACE_CLOCK_CAP_MS = 5 * 60 * 1000;
export const PLACE_TOMBSTONE_DAYS = 90;
const TOMBSTONE_MS = PLACE_TOMBSTONE_DAYS * 24 * 60 * 60 * 1000;
export const PLACE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;
/** The static segments of `/v1/places/…`: never a place's identifier. */
export const RESERVED_PLACE_IDS = Object.freeze([
  "default",
  "extract",
  "import",
  "known",
  "resolve",
  "search",
  "suggested",
]);

export class PlaceStoreError extends Error {
  constructor(code, message, { status = 400, ...details } = {}) {
    super(message);
    this.name = "PlaceStoreError";
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

const invalid = (message) => new PlaceStoreError("invalid_request", message);

function parseJson(value, fallback = null) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

const plain = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function requiredIdentifier(value, label) {
  const result = String(value ?? "").trim();
  if (!result) throw invalid(`${label} is required.`);
  return result;
}

const isoInstantPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** An RFC 3339 instant as the service writes it, or `null`. */
export function placeInstant(value) {
  if (typeof value !== "string" || !isoInstantPattern.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A place's identifier, or `invalid_request`. */
export function placeIdentifier(value) {
  const id = typeof value === "string" ? value : "";
  if (!PLACE_ID_PATTERN.test(id))
    throw invalid(
      "A place id of 1 to 120 letters, digits, « . », « _ », « : » or « - » is required.",
    );
  if (RESERVED_PLACE_IDS.includes(id))
    throw invalid(
      `« ${id} » is a segment of the places routes, not a place id.`,
    );
  return id;
}

function validTimeZone(value) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const elevationPattern = /^-?[0-9]+(\.[0-9]+)?$/;

function horizonMaskOf(value) {
  if (value === null || value === undefined) return null;
  if (
    !plain(value) ||
    typeof value.enabled !== "boolean" ||
    !Array.isArray(value.points) ||
    value.points.length !== 36
  )
    throw invalid(
      "A horizon mask is { enabled, points } with 36 points, one every 10° of azimuth.",
    );
  const points = value.points.map((point, index) => {
    const altitude = point?.altitude;
    if (
      !plain(point) ||
      point.azimuth !== index * 10 ||
      typeof altitude !== "number" ||
      !Number.isFinite(altitude) ||
      altitude < 0 ||
      altitude > 90
    )
      throw invalid(
        "A horizon mask's points run from azimuth 0 to 350 every 10°, each with an altitude from 0 to 90.",
      );
    // The instant the 10° sector was last surveyed, or absent (« à relever »),
    // and, additively, how (`surveyMethod`) and how far to trust it
    // (`surveyQuality`); each absent or `null` when not given.
    const surveyedAt = point.surveyedAt;
    let surveyedInstant;
    if (surveyedAt !== null && surveyedAt !== undefined) {
      if (typeof surveyedAt !== "string" || !placeInstant(surveyedAt))
        throw invalid(
          "A horizon mask point's surveyedAt is an ISO 8601 instant, or absent.",
        );
      surveyedInstant = placeInstant(surveyedAt);
    }
    const { surveyMethod, surveyQuality, atLeast } = point;
    // HORIZON-OBSTACLE-HAUT-CODE-02: `atLeast` (the altitude is a lower
    // bound), `true` or absent; `false` and `null` are read as absent.
    if (
      atLeast !== null &&
      atLeast !== undefined &&
      typeof atLeast !== "boolean"
    )
      throw invalid(
        "A horizon mask point's atLeast is true (its altitude is a lower bound), or absent.",
      );
    if (
      surveyMethod !== null &&
      surveyMethod !== undefined &&
      !surveyMethods.includes(surveyMethod)
    )
      throw invalid(
        `A horizon mask point's surveyMethod is one of ${surveyMethods.join(", ")}, or absent.`,
      );
    if (
      surveyQuality !== null &&
      surveyQuality !== undefined &&
      !surveyQualities.includes(surveyQuality)
    )
      throw invalid(
        `A horizon mask point's surveyQuality is one of ${surveyQualities.join(", ")}, or absent.`,
      );
    return {
      azimuth: index * 10,
      altitude,
      ...(surveyedInstant ? { surveyedAt: surveyedInstant } : {}),
      ...(surveyMethod ? { surveyMethod } : {}),
      ...(surveyQuality ? { surveyQuality } : {}),
      ...(atLeast === true ? { atLeast: true } : {}),
    };
  });
  return { enabled: value.enabled, points };
}

/**
 * The `horizons` of a write: at most six, each `{ id, name, mask }` with an
 * id of its own, or `invalid_request`. `undefined` when the write has none
 * (an application older than the field).
 */
function horizonsOf(value) {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > placeHorizonLimit)
    throw invalid(
      `horizons is a list of ${placeHorizonLimit} horizons at most.`,
    );
  const ids = new Set();
  return value.map((entry) => {
    const horizon = normalisePlaceHorizon(entry);
    if (!horizon)
      throw invalid(
        "A horizon is { id, name of 1 to 100 characters, mask }, its id of letters, digits, « . », « _ », « : » or « - ».",
      );
    if (ids.has(horizon.id))
      throw invalid("Each horizon of a place has its own id.");
    ids.add(horizon.id);
    // The mask is checked as a place's mask is, and `lastSurvey`, when given,
    // is `{ at, method, panels, azimuthSource? }` or the write is refused.
    const { lastSurvey: _normalised, ...rest } = horizon;
    const given = entry.lastSurvey;
    if (given === null || given === undefined)
      return { ...rest, mask: horizonMaskOf(entry.mask) };
    const lastSurvey = normaliseLastSurvey(given);
    if (
      !lastSurvey ||
      !placeInstant(lastSurvey.at) ||
      // An azimuth source that is given is one of the four, or `null`.
      (given.azimuthSource !== null &&
        given.azimuthSource !== undefined &&
        lastSurvey.azimuthSource === undefined)
    )
      throw invalid(
        "A horizon's lastSurvey is { at (an ISO 8601 instant), method, panels (a whole number), azimuthSource (optional) }.",
      );
    return {
      ...rest,
      mask: horizonMaskOf(entry.mask),
      lastSurvey: { ...lastSurvey, at: placeInstant(lastSurvey.at) },
    };
  });
}

/**
 * The details of a write with their horizons settled: the horizons given,
 * else the safeguard's (the horizons `stored` holds, after the written
 * mask), and `horizonMask` derived — their combined mask, or without a
 * horizon the mask as written (`null` when horizons were given empty).
 */
export function placeDetailsWithHorizons(details, stored = null) {
  const given = details.horizons !== undefined;
  const horizons = given
    ? details.horizons
    : placeHorizonsAfterMaskWrite(
        placeHorizons(stored ? { ...stored, id: details.id } : {}),
        details.horizonMask,
        details.id,
      );
  return {
    ...details,
    horizons,
    horizonMask: horizons.length
      ? combineHorizonMasks(horizons)
      : given
        ? null
        : details.horizonMask,
  };
}

const optionalText = (value, limit, label) => {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value !== "string" || value.length > limit)
    throw invalid(`${label} is a text of ${limit} characters at most.`);
  return value;
};

/**
 * The stored details of a place from the body of a write: the whole place,
 * one block. Unknown fields, `usage`, `createdAt` and `updatedAt` are
 * ignored; `editedAt` is required. Answers `{ details, editedAt }` (the
 * instant as written, before the cap); `details.horizons` is there only when
 * the write gave them, `placeDetailsWithHorizons` settles them.
 */
export function normalizePlaceWrite(body, placeId) {
  if (!plain(body)) throw invalid("A JSON place is required.");
  if (body.id !== undefined && body.id !== placeId)
    throw invalid("The place's id is the one of its path.");
  const name = body.name;
  if (typeof name !== "string" || !name.trim() || name.length > 100)
    throw invalid("A place name of 1 to 100 characters is required.");
  const coordinate = (value, bound, label) => {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < -bound ||
      value > bound
    )
      throw invalid(`${label} is a number from -${bound} to ${bound}.`);
    return value;
  };
  const latitude = coordinate(body.latitude, 90, "latitude");
  const longitude = coordinate(body.longitude, 180, "longitude");
  const locality = optionalText(body.locality, 200, "locality");
  const note = optionalText(body.note, 500, "note");
  let elevation;
  if (
    body.elevation !== null &&
    body.elevation !== undefined &&
    body.elevation !== ""
  ) {
    if (
      typeof body.elevation !== "string" ||
      !elevationPattern.test(body.elevation)
    )
      throw invalid("elevation is a decimal number written as a string.");
    elevation = body.elevation;
  }
  let timeZone;
  if (body.timeZone !== null && body.timeZone !== undefined) {
    if (
      typeof body.timeZone !== "string" ||
      !body.timeZone ||
      !validTimeZone(body.timeZone)
    )
      throw invalid("timeZone is an IANA time zone name, or absent.");
    timeZone = body.timeZone;
  }
  // Additive: « chosen » when the person picked the zone
  // themselves; a resolution never replaces it. Kept with a zone only.
  let timeZoneSource;
  if (body.timeZoneSource !== null && body.timeZoneSource !== undefined) {
    if (body.timeZoneSource !== "chosen")
      throw invalid("timeZoneSource is « chosen », or absent.");
    if (timeZone !== undefined) timeZoneSource = body.timeZoneSource;
  }
  const horizonMask = horizonMaskOf(body.horizonMask);
  const horizons = horizonsOf(body.horizons);
  let horizonStatus;
  if (body.horizonStatus !== null && body.horizonStatus !== undefined) {
    if (!["verified", "unverified"].includes(body.horizonStatus))
      throw invalid("horizonStatus is « verified » or « unverified ».");
    horizonStatus = body.horizonStatus;
  }
  let skyEntered;
  if (body.skyEntered !== null && body.skyEntered !== undefined) {
    skyEntered = normalizeSkyEntered(body.skyEntered);
    if (!skyEntered)
      throw invalid("skyEntered is { sqm from 14 to 22.5, enteredAt }.");
  }
  let kind;
  if (body.kind !== null && body.kind !== undefined) {
    if (!placeKinds.includes(body.kind))
      throw invalid(`kind is one of ${placeKinds.join(", ")}, or absent.`);
    kind = body.kind;
  }
  let knownPlace;
  if (body.knownPlace !== null && body.knownPlace !== undefined) {
    knownPlace = normalizeKnownPlaceLink(body.knownPlace);
    if (!knownPlace)
      throw invalid(
        "knownPlace is { source: « osm », id, type, linkedAt }, or absent.",
      );
  }
  const editedAt = placeInstant(body.editedAt);
  if (!editedAt)
    throw invalid("editedAt, the instant of the edit, is required.");
  const details = {
    id: placeId,
    name,
    ...(locality !== undefined ? { locality } : {}),
    latitude,
    longitude,
    ...(elevation !== undefined ? { elevation } : {}),
    ...(timeZone !== undefined ? { timeZone } : {}),
    ...(timeZoneSource !== undefined ? { timeZoneSource } : {}),
    ...(horizons !== undefined ? { horizons } : {}),
    horizonMask,
    ...(horizonStatus !== undefined ? { horizonStatus } : {}),
    ...(skyEntered ? { skyEntered } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(knownPlace ? { knownPlace } : {}),
    ...(note !== undefined ? { note } : {}),
  };
  return { details, editedAt };
}

/** The instant a write is kept at: its own, capped at the clock + 5 min. */
export function cappedPlaceInstant(editedAt, timestamp) {
  const cap = Date.parse(timestamp) + PLACE_CLOCK_CAP_MS;
  return Date.parse(editedAt) > cap ? new Date(cap).toISOString() : editedAt;
}

const finiteNumber = (value) => {
  if (typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/**
 * A stored place as the contract reads it. The details stored before the
 * migration (written by the whole-document save) carry their coordinates as
 * strings, an empty elevation and « UTC » for a missing time zone: the
 * coordinates are read as numbers, the empty elevation as absent. The
 * time zone is read as stored (dev data may be reset: no rewriting).
 */
function placeResourceFor(row, usage) {
  const details = parseJson(row.details_json, {}) || {};
  const latitude = finiteNumber(details.latitude);
  const longitude = finiteNumber(details.longitude);
  const pick = (key, test) =>
    details[key] !== undefined && details[key] !== null && test(details[key])
      ? { [key]: details[key] }
      : {};
  return {
    id: row.client_id,
    name: String(details.name ?? ""),
    ...pick("locality", (value) => typeof value === "string" && value !== ""),
    latitude: latitude ?? 0,
    longitude: longitude ?? 0,
    ...pick(
      "elevation",
      (value) => typeof value === "string" && elevationPattern.test(value),
    ),
    ...pick("timeZone", (value) => typeof value === "string" && value !== ""),
    ...pick("timeZoneSource", (value) => value === "chosen"),
    ...horizonFieldsOf(row.client_id, details),
    ...pick("horizonStatus", (value) =>
      ["verified", "unverified"].includes(value),
    ),
    ...pick("skyEntered", plain),
    ...pick("kind", (value) => placeKinds.includes(value)),
    ...pick("knownPlace", plain),
    ...pick("note", (value) => typeof value === "string" && value !== ""),
    editedAt: row.edited_at || row.updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    usage: usage || { pendingPlans: [], pastPlans: [] },
  };
}

// `horizons` and the derived `horizonMask` of stored details: a place stored
// before the field is read with the one horizon its recorded mask is, or none
// (its mask then as stored).
function horizonFieldsOf(placeId, details) {
  const horizons = placeHorizons({ ...details, id: placeId });
  return {
    horizons,
    horizonMask: horizons.length
      ? combineHorizonMasks(horizons)
      : plain(details.horizonMask)
        ? details.horizonMask
        : null,
  };
}

// The API status spelling (never the stored "pending"), as the framings'
// repository spells it, without an import back onto the planner's store.
function apiPlanStatusFor(status) {
  const known = ["pending", "executed", "partial", "abandoned", "archived"];
  const stored = known.includes(status) ? status : "pending";
  return stored === "pending" ? "active" : stored;
}

/**
 * `{ placeId -> usage }` for the space: every plan not deleted whose copy
 * of the place (`location_json`) names it, in date order. `pendingPlans`
 * are the plans to execute (`active`), `pastPlans` every other one.
 */
async function usageByPlace(executor, tenantId) {
  const rows = (
    await executor.query(
      `SELECT id, name, plan_date, status, location_json FROM plans
       WHERE tenant_id = ? AND deleted_at IS NULL AND location_json IS NOT NULL
       ORDER BY plan_date, created_at, id`,
      [tenantId],
    )
  ).rows;
  const usage = new Map();
  for (const row of rows) {
    const placeId = parseJson(row.location_json)?.id;
    if (typeof placeId !== "string" || !placeId) continue;
    if (!usage.has(placeId))
      usage.set(placeId, { pendingPlans: [], pastPlans: [] });
    const status = apiPlanStatusFor(row.status);
    usage
      .get(placeId)
      [status === "active" ? "pendingPlans" : "pastPlans"].push({
        planId: row.id,
        name: row.name,
        planDate: row.plan_date || null,
        status,
      });
  }
  return usage;
}

async function placeRowFor(executor, tenantId, placeId) {
  return (
    (
      await executor.query(
        "SELECT * FROM known_locations WHERE tenant_id = ? AND client_id = ?",
        [tenantId, placeId],
      )
    ).rows[0] || null
  );
}

async function livePlaceCount(executor, tenantId) {
  return Number(
    (
      await executor.query(
        "SELECT COUNT(*) AS count FROM known_locations WHERE tenant_id = ? AND deleted_at IS NULL",
        [tenantId],
      )
    ).rows[0]?.count || 0,
  );
}

/** Where a tombstone went when it was merged: `{ placeId, mergedAt }`, or `null`. */
function mergedIntoOf(row) {
  const merged = parseJson(row?.details_json, {})?.mergedInto;
  return plain(merged) && typeof merged.placeId === "string" ? merged : null;
}

/**
 * Removes the space's tombstones older than 90 days (their instant), but a
 * merged place's while a plan not deleted still names it (the Journal reads
 * its nights under the kept place).
 */
async function purgeTombstones(executor, tenantId, timestamp) {
  const horizon = new Date(Date.parse(timestamp) - TOMBSTONE_MS).toISOString();
  const expired = (
    await executor.query(
      "SELECT id, client_id, details_json FROM known_locations WHERE tenant_id = ? AND deleted_at IS NOT NULL AND edited_at <= ?",
      [tenantId, horizon],
    )
  ).rows;
  if (!expired.length) return;
  const cited = expired.some((row) => mergedIntoOf(row))
    ? await usageByPlace(executor, tenantId)
    : new Map();
  for (const row of expired) {
    if (mergedIntoOf(row) && cited.has(row.client_id)) continue;
    await executor.run("DELETE FROM known_locations WHERE id = ?", [row.id]);
  }
}

/**
 * The places of the space that were merged into another, each with the live
 * place it now is (a chain of merges followed to its end):
 * `[{ placeId, mergedInto, mergedAt }]`, the oldest merge first. A place
 * merged into one deleted since is left out.
 */
export async function mergedPlaceAliases(executor, tenantId) {
  const rows = (
    await executor.query(
      "SELECT client_id, details_json, deleted_at FROM known_locations WHERE tenant_id = ?",
      [tenantId],
    )
  ).rows;
  const live = new Set(
    rows.filter((row) => !row.deleted_at).map((row) => row.client_id),
  );
  const into = new Map();
  for (const row of rows) {
    const merged = row.deleted_at ? mergedIntoOf(row) : null;
    if (merged) into.set(row.client_id, merged);
  }
  const aliases = [];
  for (const [placeId, merged] of into) {
    let target = merged.placeId;
    const seen = new Set([placeId]);
    while (into.has(target) && !seen.has(target)) {
      seen.add(target);
      target = into.get(target).placeId;
    }
    if (live.has(target))
      aliases.push({
        placeId,
        mergedInto: target,
        mergedAt: merged.mergedAt,
      });
  }
  return aliases.sort((a, b) =>
    a.mergedAt === b.mergedAt
      ? a.placeId.localeCompare(b.placeId)
      : a.mergedAt < b.mergedAt
        ? -1
        : 1,
  );
}

const alreadyMerged = (merged) =>
  new PlaceStoreError(
    "place_already_merged",
    "This place was already merged into another one.",
    { status: 409, mergedInto: merged.placeId },
  );

const laterInstant = (a, b) =>
  !a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b;

/** The body of `POST /v1/places/{kept}/merge`: `{ absorbedPlaceId, editedAt }`. */
export function normalizePlaceMerge(body, keptPlaceId) {
  if (!plain(body))
    throw invalid("A JSON { absorbedPlaceId, editedAt } is required.");
  const absorbedPlaceId = placeIdentifier(body.absorbedPlaceId);
  if (absorbedPlaceId === keptPlaceId)
    throw invalid("A place is merged into another place, not into itself.");
  const editedAt = placeInstant(body.editedAt);
  if (!editedAt)
    throw invalid("editedAt, the instant of the merge, is required.");
  return { absorbedPlaceId, editedAt };
}

// The plans to execute (stored `pending`, not frozen) whose copy of the place
// names [placeId].
async function pendingPlansOf(executor, tenantId, placeId) {
  return (
    await executor.query(
      `SELECT id, name, plan_date, status, location_json FROM plans
       WHERE tenant_id = ? AND deleted_at IS NULL AND status = ? AND frozen_at IS NULL
         AND location_json IS NOT NULL
       ORDER BY plan_date, created_at, id`,
      [tenantId, "pending"],
    )
  ).rows.filter((row) => parseJson(row.location_json)?.id === placeId);
}

// Moves the absorbed place's sky measures to the kept place: one per night,
// the most recent (its median instant, then its upload) wins. Answers how
// many measures the kept place gained.
async function repointSkyMeasures(executor, tenantId, absorbedId, keptId) {
  const rows = (
    await executor.query(
      "SELECT id, place_id, night, observed_at, updated_at FROM place_sky_measures WHERE tenant_id = ? AND place_id IN (?, ?)",
      [tenantId, absorbedId, keptId],
    )
  ).rows;
  const kept = new Map(
    rows
      .filter((row) => row.place_id === keptId)
      .map((row) => [row.night, row]),
  );
  const recency = (row) => [
    Date.parse(row.observed_at) || 0,
    Date.parse(row.updated_at) || 0,
  ];
  const newer = (a, b) => {
    const [ao, au] = recency(a);
    const [bo, bu] = recency(b);
    return ao !== bo ? ao > bo : au > bu;
  };
  let moved = 0;
  for (const row of rows.filter((entry) => entry.place_id === absorbedId)) {
    const rival = kept.get(row.night);
    if (rival && !newer(row, rival)) {
      await executor.run("DELETE FROM place_sky_measures WHERE id = ?", [
        row.id,
      ]);
      continue;
    }
    if (rival)
      await executor.run("DELETE FROM place_sky_measures WHERE id = ?", [
        rival.id,
      ]);
    await executor.run(
      "UPDATE place_sky_measures SET place_id = ? WHERE id = ?",
      [keptId, row.id],
    );
    moved += 1;
  }
  return moved;
}

const limitReached = () =>
  new PlaceStoreError(
    "place_limit_reached",
    `A space holds at most ${PLACE_LIMIT} places.`,
    { status: 409, limit: PLACE_LIMIT },
  );

const notFound = () =>
  new PlaceStoreError("place_not_found", "The place was not found.", {
    status: 404,
  });

async function defaultPreference(executor, tenantId) {
  return (
    (
      await executor.query(
        "SELECT default_place_id, edited_at FROM place_preferences WHERE tenant_id = ?",
        [tenantId],
      )
    ).rows[0] || null
  );
}

/**
 * The live places of a space, the most recently edited first, with their
 * usage — what `GET /v1/places` answers, and what the data export, the
 * debriefing and the other readers of the space's places read.
 */
export async function listLivePlaces(executor, tenantId) {
  const rows = (
    await executor.query(
      "SELECT * FROM known_locations WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY edited_at DESC, client_id",
      [tenantId],
    )
  ).rows;
  const usage = await usageByPlace(executor, tenantId);
  return rows.map((row) => placeResourceFor(row, usage.get(row.client_id)));
}

async function placeListFor(executor, tenantId) {
  const places = await listLivePlaces(executor, tenantId);
  const preference = await defaultPreference(executor, tenantId);
  const defaultLive =
    preference?.default_place_id &&
    places.some((place) => place.id === preference.default_place_id);
  return {
    places,
    defaultPlaceId: defaultLive ? preference.default_place_id : null,
    defaultPlaceEditedAt: preference?.edited_at || null,
  };
}

async function insertPlace(
  executor,
  { tenantId, placeId, details, editedAt, timestamp },
) {
  await executor.run(
    "INSERT INTO known_locations (id, tenant_id, client_id, details_json, created_at, updated_at, edited_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
    [
      randomUUID(),
      tenantId,
      placeId,
      JSON.stringify(details),
      timestamp,
      timestamp,
      editedAt,
    ],
  );
}

/**
 * Creates the places a space does not hold yet, each with its own id, and
 * never changes one it holds (live or deleted). For the import of a device's
 * places and for the services that bring places into a space (the import of
 * an archive). Answers `[{ id, created }]` in order; refuses the whole
 * batch when it would take the space beyond 200 places. Runs inside the
 * caller's transaction; publishes nothing.
 */
export async function importPlacesInto(
  executor,
  { tenantId, places, timestamp, limit = PLACE_LIMIT },
) {
  await purgeTombstones(executor, tenantId, timestamp);
  const imported = [];
  const creations = [];
  for (const { placeId, details, editedAt } of places) {
    const existing = await placeRowFor(executor, tenantId, placeId);
    const repeated = creations.some((entry) => entry.placeId === placeId);
    const created = !existing && !repeated;
    imported.push({ id: placeId, created });
    if (created)
      creations.push({
        placeId,
        details: placeDetailsWithHorizons(details),
        editedAt: cappedPlaceInstant(editedAt, timestamp),
      });
  }
  if (
    creations.length &&
    limit !== null &&
    (await livePlaceCount(executor, tenantId)) + creations.length > limit
  )
    throw limitReached();
  for (const creation of creations)
    await insertPlace(executor, { tenantId, timestamp, ...creation });
  return imported;
}

/**
 * Methods:
 * - list({ tenantId }) → { places, defaultPlaceId, defaultPlaceEditedAt }
 * - get({ tenantId, placeId }) → place | null
 * - write({ tenantId, placeId, body, timestamp, … }) → { place, applied, created }
 * - remove({ tenantId, placeId, at, timestamp, … }) → { deleted, place? }
 * - setDefault({ tenantId, placeId, editedAt, timestamp, … }) → { defaultPlaceId, defaultPlaceEditedAt, applied }
 * - merge({ tenantId, placeId, body, timestamp, … }) → { place, applied, repointed, droppedHorizons }
 * - importPlaces({ tenantId, places, timestamp, … }) → { places, imported }
 */
export async function createPlaceRepository({
  databasePath,
  databaseUrl,
  driver,
  dialect = driver?.dialect ?? (databaseUrl ? "postgres" : "sqlite"),
} = {}) {
  const ownsDriver = !driver;
  const db = driver || createDatabaseDriver({ databasePath, databaseUrl });
  await applyMigrations(db, dialect);

  /** After a committed write that changed the space's places. */
  async function changed(tenantId, originClientInstanceId, domains = []) {
    publishChange({
      tenantId,
      domains: ["places", ...domains],
      originClientInstanceId,
    });
    // A place may carry the sky value its person typed.
    await calibrationValuesChanged(tenantId);
  }

  return {
    async close() {
      if (ownsDriver) await db.close();
    },

    async list({ tenantId, timestamp = new Date().toISOString() }) {
      const normalizedTenantId = requiredIdentifier(tenantId, "Tenant id");
      return await db.transaction(async (transaction) => {
        await purgeTombstones(transaction, normalizedTenantId, timestamp);
        const list = await placeListFor(transaction, normalizedTenantId);
        const merged = await mergedPlaceAliases(
          transaction,
          normalizedTenantId,
        );
        return merged.length ? { ...list, merged } : list;
      });
    },

    async get({ tenantId, placeId }) {
      const normalizedTenantId = requiredIdentifier(tenantId, "Tenant id");
      const normalizedPlaceId = requiredIdentifier(placeId, "Place id");
      return await db.transaction(async (transaction) => {
        const row = await placeRowFor(
          transaction,
          normalizedTenantId,
          normalizedPlaceId,
        );
        if (!row || row.deleted_at) return null;
        const usage = await usageByPlace(transaction, normalizedTenantId);
        return placeResourceFor(row, usage.get(row.client_id));
      });
    },

    /**
     * `PUT /v1/places/{placeId}`: creates (`created`), updates, or brings a
     * deleted place back when the write is more recent than what the
     * service keeps; otherwise answers `applied: false` with the place kept
     * (`null` when it stays deleted, or when no tombstone can judge an edit
     * older than 90 days).
     */
    async write({
      tenantId,
      placeId,
      body,
      originClientInstanceId = null,
      timestamp = new Date().toISOString(),
    }) {
      const normalizedTenantId = requiredIdentifier(tenantId, "Tenant id");
      const normalizedPlaceId = placeIdentifier(placeId);
      const { details, editedAt: written } = normalizePlaceWrite(
        body,
        normalizedPlaceId,
      );
      const editedAt = cappedPlaceInstant(written, timestamp);
      const result = await db.transaction(async (transaction) => {
        await purgeTombstones(transaction, normalizedTenantId, timestamp);
        const current = await placeRowFor(
          transaction,
          normalizedTenantId,
          normalizedPlaceId,
        );
        const answer = async (row, applied, created = false) => {
          const usage = await usageByPlace(transaction, normalizedTenantId);
          return {
            applied,
            created,
            place: row ? placeResourceFor(row, usage.get(row.client_id)) : null,
          };
        };
        if (!current) {
          if (Date.parse(editedAt) <= Date.parse(timestamp) - TOMBSTONE_MS)
            return { applied: false, created: false, place: null };
          if (
            (await livePlaceCount(transaction, normalizedTenantId)) >=
            PLACE_LIMIT
          )
            throw limitReached();
          await insertPlace(transaction, {
            tenantId: normalizedTenantId,
            placeId: normalizedPlaceId,
            details: placeDetailsWithHorizons(details),
            editedAt,
            timestamp,
          });
          return await answer(
            await placeRowFor(
              transaction,
              normalizedTenantId,
              normalizedPlaceId,
            ),
            true,
            true,
          );
        }
        const keptAt = Date.parse(current.edited_at || current.updated_at);
        // A place merged into another one is never brought back.
        if (current.deleted_at && mergedIntoOf(current))
          return { applied: false, created: false, place: null };
        if (!(Date.parse(editedAt) > keptAt))
          return current.deleted_at
            ? { applied: false, created: false, place: null }
            : await answer(current, false);
        if (
          current.deleted_at &&
          (await livePlaceCount(transaction, normalizedTenantId)) >= PLACE_LIMIT
        )
          throw limitReached();
        // The safeguard reads the horizons the service holds, a deleted
        // place's too (a write that brings it back keeps them).
        const kept = placeDetailsWithHorizons(
          details,
          parseJson(current.details_json, {}),
        );
        await transaction.run(
          "UPDATE known_locations SET details_json = ?, edited_at = ?, deleted_at = NULL, updated_at = ? WHERE id = ?",
          [JSON.stringify(kept), editedAt, timestamp, current.id],
        );
        return await answer(
          await placeRowFor(transaction, normalizedTenantId, normalizedPlaceId),
          true,
        );
      });
      if (result.applied)
        await changed(normalizedTenantId, originClientInstanceId);
      return result;
    },

    /**
     * `DELETE /v1/places/{placeId}?at=`: soft deletion when the place was
     * not edited after `at` (the service's clock when absent), refused
     * while a plan to execute uses it.
     */
    async remove({
      tenantId,
      placeId,
      at = null,
      originClientInstanceId = null,
      timestamp = new Date().toISOString(),
    }) {
      const normalizedTenantId = requiredIdentifier(tenantId, "Tenant id");
      const normalizedPlaceId = requiredIdentifier(placeId, "Place id");
      let deletedAt = timestamp;
      if (at !== null && at !== undefined && at !== "") {
        const instant = placeInstant(at);
        if (!instant)
          throw invalid(
            "at, the instant of the deletion, is an RFC 3339 instant.",
          );
        deletedAt = cappedPlaceInstant(instant, timestamp);
      }
      const result = await db.transaction(async (transaction) => {
        await purgeTombstones(transaction, normalizedTenantId, timestamp);
        const current = await placeRowFor(
          transaction,
          normalizedTenantId,
          normalizedPlaceId,
        );
        if (!current || current.deleted_at) throw notFound();
        const usage = (await usageByPlace(transaction, normalizedTenantId)).get(
          current.client_id,
        );
        if (
          Date.parse(current.edited_at || current.updated_at) >
          Date.parse(deletedAt)
        )
          return { deleted: false, place: placeResourceFor(current, usage) };
        if (usage?.pendingPlans.length)
          throw new PlaceStoreError(
            "place_in_use",
            "This place is used by plans to execute; change their place or delete them first.",
            { status: 409, pendingPlans: usage.pendingPlans },
          );
        await transaction.run(
          "UPDATE known_locations SET deleted_at = ?, edited_at = ?, updated_at = ? WHERE id = ?",
          [timestamp, deletedAt, timestamp, current.id],
        );
        return { deleted: true };
      });
      if (result.deleted)
        await changed(normalizedTenantId, originClientInstanceId);
      return result;
    },

    /**
     * `POST /v1/places/{keptPlaceId}/merge` `{ absorbedPlaceId, editedAt }`:
     * the two places become the kept one, in one transaction (see the head
     * of this file). Answers `{ place, applied, repointed: { defaultPlace,
     * pendingPlans, skyMeasures }, droppedHorizons }`; a replay of a merge
     * already done (the same two places) answers `applied: false` with the
     * kept place. Refused: the same place twice (`400`), a place that is not
     * a live place of the space (`404`, a place of another space included),
     * a place already merged into another one (`409 place_already_merged`).
     */
    async merge({
      tenantId,
      placeId,
      body,
      originClientInstanceId = null,
      timestamp = new Date().toISOString(),
    }) {
      const normalizedTenantId = requiredIdentifier(tenantId, "Tenant id");
      const keptId = placeIdentifier(placeId);
      const { absorbedPlaceId: absorbedId, editedAt: written } =
        normalizePlaceMerge(body, keptId);
      const editedAt = cappedPlaceInstant(written, timestamp);
      const result = await db.transaction(async (transaction) => {
        await purgeTombstones(transaction, normalizedTenantId, timestamp);
        const kept = await placeRowFor(transaction, normalizedTenantId, keptId);
        const absorbed = await placeRowFor(
          transaction,
          normalizedTenantId,
          absorbedId,
        );
        if (kept?.deleted_at && mergedIntoOf(kept))
          throw alreadyMerged(mergedIntoOf(kept));
        if (!kept || kept.deleted_at || !absorbed) throw notFound();
        const answer = async (applied, extra) => {
          const usage = await usageByPlace(transaction, normalizedTenantId);
          const row = await placeRowFor(
            transaction,
            normalizedTenantId,
            keptId,
          );
          return {
            place: placeResourceFor(row, usage.get(row.client_id)),
            applied,
            ...extra,
          };
        };
        if (absorbed.deleted_at) {
          const merged = mergedIntoOf(absorbed);
          if (!merged) throw notFound();
          if (merged.placeId !== keptId) throw alreadyMerged(merged);
          return await answer(false, {
            repointed: {
              defaultPlace: false,
              pendingPlans: [],
              skyMeasures: 0,
            },
            droppedHorizons: [],
          });
        }
        const keptDetails = {
          ...parseJson(kept.details_json, {}),
          id: keptId,
        };
        const absorbedDetails = {
          ...parseJson(absorbed.details_json, {}),
          id: absorbedId,
        };
        const { place, horizonIds, dropped } = mergedPlace(
          keptDetails,
          absorbedDetails,
        );
        await transaction.run(
          "UPDATE known_locations SET details_json = ?, edited_at = ?, updated_at = ? WHERE id = ?",
          [
            JSON.stringify(place),
            laterInstant(kept.edited_at || kept.updated_at, editedAt),
            timestamp,
            kept.id,
          ],
        );
        await transaction.run(
          "UPDATE known_locations SET details_json = ?, deleted_at = ?, edited_at = ?, updated_at = ? WHERE id = ?",
          [
            JSON.stringify({
              ...parseJson(absorbed.details_json, {}),
              mergedInto: { placeId: keptId, mergedAt: timestamp },
            }),
            timestamp,
            laterInstant(absorbed.edited_at || absorbed.updated_at, editedAt),
            timestamp,
            absorbed.id,
          ],
        );
        const preference = await defaultPreference(
          transaction,
          normalizedTenantId,
        );
        const defaultPlace = preference?.default_place_id === absorbedId;
        if (defaultPlace)
          await transaction.run(
            "UPDATE place_preferences SET default_place_id = ?, edited_at = ?, updated_at = ? WHERE tenant_id = ?",
            [
              keptId,
              laterInstant(preference.edited_at, editedAt),
              timestamp,
              normalizedTenantId,
            ],
          );
        const skyMeasures = await repointSkyMeasures(
          transaction,
          normalizedTenantId,
          absorbedId,
          keptId,
        );
        const plans = await pendingPlansOf(
          transaction,
          normalizedTenantId,
          absorbedId,
        );
        for (const plan of plans)
          await transaction.run(
            "UPDATE plans SET location_json = ? WHERE id = ? AND tenant_id = ?",
            [
              JSON.stringify(
                repointedPlanLocation(
                  parseJson(plan.location_json),
                  place,
                  horizonIds,
                  absorbedId,
                ),
              ),
              plan.id,
              normalizedTenantId,
            ],
          );
        if (plans.length)
          await refreshPlannerPayloadsFor(transaction, {
            tenantId: normalizedTenantId,
            planIds: plans.map((plan) => plan.id),
            timestamp,
          });
        return await answer(true, {
          repointed: {
            defaultPlace,
            pendingPlans: plans.map((plan) => ({
              planId: plan.id,
              name: plan.name,
              planDate: plan.plan_date || null,
              status: apiPlanStatusFor(plan.status),
            })),
            skyMeasures,
          },
          droppedHorizons: dropped,
        });
      });
      if (result.applied)
        await changed(
          normalizedTenantId,
          originClientInstanceId,
          result.repointed.pendingPlans.length ? ["plans"] : [],
        );
      return result;
    },

    /** `PUT /v1/places/default`: the space's default place, same rule. */
    async setDefault({
      tenantId,
      placeId,
      editedAt,
      originClientInstanceId = null,
      timestamp = new Date().toISOString(),
    }) {
      const normalizedTenantId = requiredIdentifier(tenantId, "Tenant id");
      if (placeId !== null && typeof placeId !== "string")
        throw invalid("placeId is a place's id, or null.");
      const written = placeInstant(editedAt);
      if (!written)
        throw invalid("editedAt, the instant of the choice, is required.");
      const instant = cappedPlaceInstant(written, timestamp);
      const result = await db.transaction(async (transaction) => {
        if (placeId !== null) {
          const row = await placeRowFor(
            transaction,
            normalizedTenantId,
            placeId,
          );
          if (!row || row.deleted_at) throw notFound();
        }
        const current = await defaultPreference(
          transaction,
          normalizedTenantId,
        );
        const applied =
          !current || Date.parse(instant) > Date.parse(current.edited_at);
        if (applied)
          await transaction.run(
            `INSERT INTO place_preferences (tenant_id, default_place_id, edited_at, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(tenant_id) DO UPDATE SET default_place_id = excluded.default_place_id,
               edited_at = excluded.edited_at, updated_at = excluded.updated_at`,
            [normalizedTenantId, placeId, instant, timestamp],
          );
        const list = await placeListFor(transaction, normalizedTenantId);
        return {
          defaultPlaceId: list.defaultPlaceId,
          defaultPlaceEditedAt: list.defaultPlaceEditedAt,
          applied,
        };
      });
      if (result.applied)
        await changed(normalizedTenantId, originClientInstanceId);
      return result;
    },

    /**
     * `POST /v1/places/import`: what a device or a browser kept without a
     * space, sent once. Idempotent: an id the space holds is never changed.
     */
    async importPlaces({
      tenantId,
      places,
      originClientInstanceId = null,
      timestamp = new Date().toISOString(),
    }) {
      const normalizedTenantId = requiredIdentifier(tenantId, "Tenant id");
      if (!Array.isArray(places))
        throw invalid("places, the list of the places to import, is required.");
      if (places.length > PLACE_LIMIT)
        throw invalid(`At most ${PLACE_LIMIT} places are imported at once.`);
      const seen = new Set();
      const writes = places.map((body) => {
        const placeId = placeIdentifier(plain(body) ? body.id : undefined);
        if (seen.has(placeId))
          throw invalid("Each imported place is sent once.");
        seen.add(placeId);
        const { details, editedAt } = normalizePlaceWrite(body, placeId);
        return { placeId, details, editedAt };
      });
      const result = await db.transaction(async (transaction) => {
        const imported = await importPlacesInto(transaction, {
          tenantId: normalizedTenantId,
          places: writes,
          timestamp,
        });
        const list = await placeListFor(transaction, normalizedTenantId);
        return { places: list.places, imported };
      });
      if (result.imported.some((entry) => entry.created))
        await changed(normalizedTenantId, originClientInstanceId);
      return result;
    },
  };
}
