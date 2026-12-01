/**
 * A cutout of a mirrored survey (`GET /v1/sky-cutout`), cut by the
 * portal from the tiles of its own mirror (`../sky-tiles/mirror.js`), so it
 * shares their cache, their upstream roots and their breakers. It answers
 * what the clients used to ask hips2fits of the CDS: a centre, a field, a
 * side in pixels, the gnomonic (TAN) or stereographic (STG) projection, a
 * rotation, a survey (DSS colour, DSS2 red, CTA-FRAM colour) and JPEG or
 * PNG. North up and east left before any rotation, the field measured on
 * the sky from edge to edge (`cutoutPlaneSpan`), the pixels the tiles' own:
 * no tone curve (unlike the field image of `../target-field-image/`, which
 * imitates hips2fits's `asinh`).
 *
 * A complete cutout (every tile it needed was read) is kept on disk and
 * served immutable; a partial one (a tile missing) is served once and never
 * kept; one with no tile at all answers `unavailable`. A partial cutout is
 * never mixed with a stand-in: a `dss2-red` or `cta-fram-colour` cutout that
 * lacks a tile is cut again whole from `dss-colour`, and that one is served
 * (`surveyId`, said fallback) when it is complete: CTA-FRAM is only relayed
 * from the CDS, or read from tiles deposited in the mirror's cache, so until
 * those are there the wide views are cut from the DSS's own wide orders. A
 * partial cutout that is left, with fewer than `skyCutoutMinimumTileShare`
 * of its tiles read (a lone tile on black), answers `unavailable` rather
 * than a picture of a tile on a black field. An answer that takes
 * longer than the deadline answers `pending`; the cut goes on, and the next
 * request finds it on disk.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { isHeavyWorkBusy, runHeavyWork } from "../heavy-work/gate.js";
import {
  askHeavyWork,
  remoteHeavyWorkFor,
} from "../heavy-work/kinds-images.js";
import { skyTileMirror } from "../sky-tiles/mirror.js";
import { skyBackdropSurveys } from "../sky-tiles/surveys.js";
import {
  cutoutOrder,
  cutoutPlaneSpan,
  hipsCutout,
} from "../target-field-image/cutout.js";

/** The side, in pixels, of a cutout that does not ask for another. */
export const skyCutoutSize = 640;

/** The sides a cutout may be asked at, in pixels. */
export const skyCutoutSizeBounds = Object.freeze({
  minimum: 16,
  maximum: 1024,
});

/** The projections, the first one the default. */
export const skyCutoutProjections = Object.freeze(["tan", "stg"]);

/** The picture formats, the first one the default. */
export const skyCutoutFormats = Object.freeze(["jpg", "png"]);

/**
 * The field's bounds, in degrees of sky from edge to edge, by projection:
 * the gnomonic one stretches without end towards 180°, the stereographic one
 * holds a whole hemisphere (the map's widest view is 170°).
 */
export const skyCutoutFieldBounds = Object.freeze({
  minimum: 0.02,
  maximum: 150,
  tan: Object.freeze({ minimum: 0.02, maximum: 150 }),
  stg: Object.freeze({ minimum: 0.02, maximum: 180 }),
});

/** The surveys a cutout is cut from, and the one each falls back on. */
export const skyCutoutSurveyIds = Object.freeze([
  "dss-colour",
  "dss2-red",
  "cta-fram-colour",
]);
const fallbackSurveyId = Object.freeze({
  "dss2-red": "dss-colour",
  "cta-fram-colour": "dss-colour",
});

const jpegQuality = 88;

// Past this field (the widest the cutouts have always been asked at), the
// lowest orders of the survey may be read.
const wideFieldDegrees = 20;

const defaultDeadlineMs = 25000;

/** How long a request waits for its cutout
 * (`ASTRO_PORTAL_SKY_CUTOUT_DEADLINE_MS`, 25 s by default, the tiles' own). */
export function skyCutoutDeadlineMs() {
  const raw = Number(process.env.ASTRO_PORTAL_SKY_CUTOUT_DEADLINE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : defaultDeadlineMs;
}

const defaultSlowLogMs = 8000;

/** From how long an answer is journalled, one line per cutout with the time
 * of each of its steps (`ASTRO_PORTAL_SKY_CUTOUT_SLOW_LOG_MS`, 8 s by
 * default; `0` journals every cutout cut). */
export function skyCutoutSlowLogMs() {
  const raw = Number(process.env.ASTRO_PORTAL_SKY_CUTOUT_SLOW_LOG_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : defaultSlowLogMs;
}

const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;

/**
 * The one journal line of a cutout (`trace`, filled by `ensure`): what it
 * answered and when, then every step — the wait for a build slot, its
 * tiles (from the disk, fetched, shared with another request, missing; the
 * slowest), each upstream host asked (how many times, with which outcomes,
 * the longest wait for an upstream slot, the longest request), the
 * composition and the encoding, the writes that followed the answer, and
 * how late the deadline's timer fired (a busy event loop).
 */
export function skyCutoutJournalLine(trace) {
  const tiles = trace.tiles;
  const count = (source) =>
    tiles.filter((tile) => tile.source === source).length;
  const missing = tiles.filter((tile) => !tile.ok).length;
  const slowest = Math.max(0, ...tiles.map((tile) => tile.ms));
  const hosts = new Map();
  for (const tile of tiles)
    for (const attempt of tile.attempts) {
      const host = hosts.get(attempt.host) ?? {
        outcomes: new Map(),
        slotWaitMs: 0,
        ms: 0,
        sumMs: 0,
      };
      host.outcomes.set(
        attempt.outcome,
        (host.outcomes.get(attempt.outcome) ?? 0) + 1,
      );
      host.slotWaitMs = Math.max(host.slotWaitMs, attempt.slotWaitMs);
      host.ms = Math.max(host.ms, attempt.ms);
      host.sumMs += attempt.ms;
      hosts.set(attempt.host, host);
    }
  const upstream = [...hosts.entries()]
    .map(
      ([name, host]) =>
        `${name} ${[...host.outcomes.entries()].map(([outcome, times]) => `${times}x ${outcome}`).join(" ")}, slot wait max ${seconds(host.slotWaitMs)}, request max ${seconds(host.ms)} sum ${seconds(host.sumMs)}`,
    )
    .join("; ");
  const tileWrites = tiles
    .map((tile) => tile.writeMs)
    .filter((ms) => ms !== undefined);
  const parts = [
    `sky-cutout slow: ${trace.answer} after ${seconds(trace.answeredMs)}`,
    `${trace.surveyId} ${trace.fieldDegrees}° ${trace.size} px order ${trace.order ?? "?"}`,
    trace.fromDisk
      ? "read from the cutouts' disk"
      : `build slot wait ${seconds(trace.slotWaitMs ?? 0)}`,
    `${tiles.length} tiles (${count("disk")} disk, ${count("fetched")} fetched, ${count("shared")} shared, ${missing} missing, slowest ${seconds(slowest)})`,
  ];
  if (upstream) parts.push(`upstream: ${upstream}`);
  if (trace.composeMs !== undefined)
    parts.push(
      `projection and tiles ${seconds(trace.tilesMs ?? 0)}, compose ${seconds(trace.composeMs)}, encode ${seconds(trace.encodeMs ?? 0)}`,
    );
  if (tileWrites.length)
    parts.push(`tile writes max ${seconds(Math.max(...tileWrites))}`);
  if (trace.writeMs !== undefined)
    parts.push(`cutout write ${seconds(trace.writeMs)}`);
  if (trace.timerLateMs !== undefined)
    parts.push(`deadline timer late ${seconds(trace.timerLateMs)}`);
  if (trace.settledMs !== undefined)
    parts.push(`all done after ${seconds(trace.settledMs)}`);
  return parts.join(" | ");
}

/** What a request answers when the deadline passes: a short wait. */
export const skyCutoutPendingRetryAfterSeconds = 30;

/**
 * The share of a cutout's tiles that must have been read for a partial
 * cutout (a tile missing) to be served at all: below it the picture is a few
 * tiles on a black field, worse than no picture.
 */
export const skyCutoutMinimumTileShare = 0.75;

// The same resolution as `sky-tiles/mirror.js`: this package never imports
// the application's `config.server.js`.
export function skyCutoutDirectory() {
  const explicit = process.env.ASTRO_PORTAL_SKY_CUTOUT_DIR;
  if (explicit) return resolve(explicit);
  const serviceDirectory = resolve(
    process.env.ASTRO_PORTAL_SERVICE_DIR || process.cwd(),
  );
  const runtimeDirectory = resolve(
    process.env.ASTRO_PORTAL_RUNTIME_DIR ||
      join(serviceDirectory, ".astro-portal"),
  );
  return join(runtimeDirectory, "sky-cutouts");
}

const decimalsOf = (step) => Math.max(0, Math.round(-Math.log10(step)));

const isBlank = (value) =>
  value === undefined || value === null || String(value).trim() === "";

/**
 * The request as the cache keys it, or the name of the first parameter that
 * is wrong (`{ problem }`): the field to three significant digits, the
 * centre to the power of ten at or under one output pixel, the right
 * ascension in [0, 360), the rotation to a tenth of a degree in [0, 360).
 * `size` (the width, in pixels), `height` (`size` by default: a square),
 * `projection`, `rotationDegrees` and `format` may be left out; the field is
 * measured across the width.
 */
export function parseSkyCutoutRequest({
  surveyId,
  raDegrees,
  decDegrees,
  fov,
  size,
  height,
  projection,
  rotationDegrees,
  format,
}) {
  if (!skyCutoutSurveyIds.includes(surveyId)) return { problem: "survey" };
  const ra = Number(raDegrees);
  const dec = Number(decDegrees);
  if (isBlank(raDegrees) || !Number.isFinite(ra) || ra < 0 || ra > 360)
    return { problem: "ra" };
  if (isBlank(decDegrees) || !Number.isFinite(dec) || dec < -90 || dec > 90)
    return { problem: "dec" };
  const plane = isBlank(projection)
    ? skyCutoutProjections[0]
    : String(projection).trim().toLowerCase();
  if (!skyCutoutProjections.includes(plane)) return { problem: "projection" };
  const field = Number(fov);
  const bounds = skyCutoutFieldBounds[plane];
  if (
    isBlank(fov) ||
    !Number.isFinite(field) ||
    field < bounds.minimum ||
    field > bounds.maximum
  )
    return { problem: "fov" };
  const side = isBlank(size) ? skyCutoutSize : Number(size);
  const tall = isBlank(height) ? side : Number(height);
  const sideIn = (value) =>
    Number.isInteger(value) &&
    value >= skyCutoutSizeBounds.minimum &&
    value <= skyCutoutSizeBounds.maximum;
  if (!sideIn(side) || !sideIn(tall)) return { problem: "size" };
  const turnRaw = isBlank(rotationDegrees) ? 0 : Number(rotationDegrees);
  if (!Number.isFinite(turnRaw) || Math.abs(turnRaw) > 3600)
    return { problem: "rotation" };
  const kind = isBlank(format)
    ? skyCutoutFormats[0]
    : String(format)
        .trim()
        .toLowerCase()
        .replace(/^jpeg$/, "jpg");
  if (!skyCutoutFormats.includes(kind)) return { problem: "format" };
  const fieldDegrees = Number(field.toPrecision(3));
  const step = 10 ** Math.floor(Math.log10(fieldDegrees / side));
  const digits = decimalsOf(step);
  const round = (value) =>
    Number((Math.round(value / step) * step).toFixed(digits));
  const wrapped = round(ra) % 360;
  const turned = (((Math.round(turnRaw * 10) / 10) % 360) + 360) % 360;
  return {
    request: {
      surveyId,
      raDegrees: wrapped < 0 ? wrapped + 360 : wrapped,
      decDegrees: Math.max(-90, Math.min(90, round(dec))),
      fieldDegrees,
      digits,
      size: side,
      height: tall,
      projection: plane,
      rotationDegrees: Number(turned.toFixed(1)),
      format: kind,
    },
  };
}

/** `parseSkyCutoutRequest`'s request, or `null` when a parameter is wrong. */
export function skyCutoutRequest(parameters) {
  return parseSkyCutoutRequest(parameters).request ?? null;
}

/**
 * The cache file of a request, under the survey and the field. The 640 px
 * TAN JPEG with no rotation keeps the name it has always had, so every
 * cutout already on disk is still found.
 */
export function skyCutoutRelativePath(request) {
  const { surveyId, raDegrees, decDegrees, fieldDegrees, digits } = request;
  const size = request.size ?? skyCutoutSize;
  const height = request.height ?? size;
  const projection = request.projection ?? "tan";
  const rotation = request.rotationDegrees ?? 0;
  const format = request.format ?? "jpg";
  const centre = `${raDegrees.toFixed(digits)}_${decDegrees.toFixed(digits)}`;
  const plain =
    size === skyCutoutSize &&
    height === size &&
    projection === "tan" &&
    rotation === 0;
  const sides = height === size ? `${size}` : `${size}x${height}`;
  const variant = plain
    ? ""
    : `~${projection}-${sides}${rotation ? `-r${rotation.toFixed(1)}` : ""}`;
  return join(surveyId, String(fieldDegrees), `${centre}${variant}.${format}`);
}

/** The strong validator of a cutout's bytes. */
export function skyCutoutEtag(bytes) {
  return `"${createHash("sha1").update(bytes).digest("hex").slice(0, 20)}"`;
}

async function writeAtomically(path, content) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, content);
  await rename(temporary, path);
}

async function readOrNull(path) {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

/**
 * The service. Everything it touches is handed in, for the tests:
 * `directory`, `mirror` (a `createSkyTileMirror` instance), `surveys` (the
 * mirror's table), `sharp` (the module).
 */
export function createSkyCutoutService({
  directory = skyCutoutDirectory(),
  mirror = null,
  surveys = skyBackdropSurveys,
  loadSharp = async () => (await import("sharp")).default,
  maximumBuilds = 2,
  deadlineMs = skyCutoutDeadlineMs,
  // Writes a complete cutout into its cache file: a test seam for a slow or
  // failing disk.
  writeCutoutFile = writeAtomically,
  // From how long an answer is journalled (`skyCutoutSlowLogMs`), and where.
  slowLogMs = skyCutoutSlowLogMs,
  log = (line) => console.warn(line),
  // The process's gate of heavy work (`portal/heavy-work/gate.js`): a cut
  // and its encoding hold one of its places.
  heavyWork = runHeavyWork,
  // The client of the heavy-work service (`heavy-work/kinds-images.js`):
  // `undefined` asks the environment (`ASTRO_PORTAL_HEAVY_WORK_URL`), `null`
  // cuts here whatever it says. With a client, a cutout that is not on the
  // disk is asked of the service, which cuts it with this very service.
  remote = undefined,
} = {}) {
  const building = new Map();
  // The writes still running after their answers (`idle`).
  const background = new Set();
  let running = 0;
  const queue = [];
  const mirrorOf = () => mirror ?? skyTileMirror();

  async function slot(work, trace) {
    const queuedAt = Date.now();
    if (running >= maximumBuilds)
      await new Promise((resolveSlot) => queue.push(resolveSlot));
    if (trace) trace.slotWaitMs = Date.now() - queuedAt;
    running += 1;
    try {
      return await work();
    } finally {
      running -= 1;
      queue.shift()?.();
    }
  }

  // One tile's RGB pixels, or `null` (with the mirror's delay noted) when
  // the mirror could not have it.
  async function tile(sharp, survey, order, pix, outcome, trace) {
    const started = Date.now();
    const noted = { source: null, attempts: [], ms: 0, ok: false };
    trace?.tiles.push(noted);
    outcome.total += 1;
    const result = await mirrorOf().ensureTile({
      survey,
      order,
      pix,
      extension: survey.format,
      // The bytes fetched are cut at once; their write follows.
      waitForDisk: false,
      // The upstream slots kept for the cutouts: never behind the tile
      // routes' and the archives' queue.
      lane: "cutout",
      trace: noted,
    });
    noted.ms = Date.now() - started;
    if (trace) trace.tilesDoneAt = Math.max(trace.tilesDoneAt ?? 0, Date.now());
    if (result.stored && trace) {
      const arrived = Date.now();
      trace.writes.push(
        result.stored.then(() => {
          noted.writeMs = Date.now() - arrived;
        }),
      );
    }
    const bytes =
      result.status === "ready"
        ? (result.bytes ?? (await readOrNull(result.path)))
        : null;
    if (!bytes) {
      outcome.missing += 1;
      if (result.retryAfterSeconds)
        outcome.retryAfterSeconds = Math.max(
          outcome.retryAfterSeconds,
          result.retryAfterSeconds,
        );
      return null;
    }
    try {
      const { data, info } = await sharp(bytes)
        .removeAlpha()
        .toColourspace("srgb")
        .raw()
        .toBuffer({ resolveWithObject: true });
      if (
        info.width === survey.tileWidth &&
        info.height === survey.tileWidth &&
        info.channels === 3
      ) {
        noted.ok = true;
        return data;
      }
    } catch {
      // An unreadable tile counts as a missing one.
    }
    outcome.missing += 1;
    return null;
  }

  async function cut(sharp, request, trace) {
    const survey = surveys[request.surveyId];
    if (!survey) return null;
    const size = request.size ?? skyCutoutSize;
    const projection = request.projection ?? "tan";
    const outcome = { total: 0, missing: 0, retryAfterSeconds: 0 };
    const order = cutoutOrder(request.fieldDegrees, size, {
      // A wide view reads the survey's wide orders (a dozen tiles for a
      // hemisphere at order 0), not the hundreds of order 3.
      minimumOrder: request.fieldDegrees > wideFieldDegrees ? 0 : 3,
      maximumOrder: survey.maxOrder,
    });
    if (trace) trace.order = order;
    const cutStarted = Date.now();
    const rgb = await hipsCutout({
      raDegrees: request.raDegrees,
      decDegrees: request.decDegrees,
      fieldDegrees: request.fieldDegrees,
      size,
      height: request.height ?? size,
      projection,
      planeSpan: cutoutPlaneSpan(request.fieldDegrees, projection),
      rotationDegrees: request.rotationDegrees ?? 0,
      order,
      loadTile: (tileOrder, pix) =>
        tile(sharp, survey, tileOrder, pix, outcome, trace),
      parallelLoads: true,
    });
    if (trace) {
      const tilesDoneAt = trace.tilesDoneAt ?? cutStarted;
      trace.tilesMs = tilesDoneAt - cutStarted;
      trace.composeMs = Date.now() - tilesDoneAt;
    }
    if (!rgb) return { rgb: null, ...outcome };
    return { rgb, ...outcome };
  }

  async function encode(sharp, rgb, request) {
    const size = request.size ?? skyCutoutSize;
    const image = sharp(Buffer.from(rgb), {
      raw: { width: size, height: request.height ?? size, channels: 3 },
    });
    return (request.format ?? "jpg") === "png"
      ? image.png().toBuffer()
      : image.jpeg({ quality: jpegQuality }).toBuffer();
  }

  async function build(request, trace, signal = null) {
    const path = join(directory, skyCutoutRelativePath(request));
    const onDisk = await readOrNull(path);
    if (onDisk) {
      if (trace) trace.fromDisk = true;
      return { status: "ready", complete: true, share: 1, bytes: onDisk };
    }
    const sharp = await loadSharp();
    // The decoded tiles and the picture are held from the cut to the end of
    // its encoding: one place of the gate for both. A gate already full
    // answers `pending` at once, with its own pause.
    let cutResult;
    try {
      cutResult = await heavyWork(
        "sky-cutout",
        async () => {
          const result = await slot(() => cut(sharp, request, trace), trace);
          if (!result?.rgb) return { result };
          const encodeStarted = Date.now();
          const bytes = await encode(sharp, result.rgb, request);
          if (trace) trace.encodeMs = Date.now() - encodeStarted;
          return { result, bytes };
        },
        { signal },
      );
    } catch (error) {
      if (!isHeavyWorkBusy(error)) throw error;
      if (trace) trace.busy = error.reason;
      return {
        status: "pending",
        retryAfterSeconds: Math.max(1, error.retryAfterSeconds || 5),
      };
    }
    const { result, bytes } = cutResult;
    if (!result?.rgb)
      return {
        status: "unavailable",
        retryAfterSeconds: result?.retryAfterSeconds || 60,
      };
    const complete = result.missing === 0;
    const share =
      result.total > 0 ? (result.total - result.missing) / result.total : 0;
    // Answered before it is kept: a slow disk never holds the answer, and a
    // failed write only means the next request cuts it again.
    const stored = complete
      ? writeCutoutFile(path, bytes).then(
          () => true,
          (error) => {
            console.warn(
              `sky-cutout: a cutout could not be written to its cache (${error?.code ?? error?.message ?? error}).`,
            );
            return false;
          },
        )
      : null;
    if (stored) {
      background.add(stored);
      stored.finally(() => background.delete(stored));
      if (trace) {
        const written = Date.now();
        trace.writes.push(
          stored.then(() => {
            trace.writeMs = Date.now() - written;
          }),
        );
      }
    }
    return { status: "ready", complete, share, bytes, stored };
  }

  async function single(request, trace, signal) {
    const key = skyCutoutRelativePath(request);
    let pending = building.get(key);
    if (!pending) {
      pending = build(request, trace, signal);
      // The single flight lasts until the cutout is on disk, so that a
      // request meanwhile shares these bytes instead of cutting them again.
      pending
        .then(
          (result) => result?.stored,
          () => {},
        )
        .finally(() => {
          if (building.get(key) === pending) building.delete(key);
        });
      building.set(key, pending);
    }
    return pending;
  }

  async function cutoutOf(request, trace, signal) {
    let surveyId = request.surveyId;
    let result = await single(request, trace, signal);
    const fallback = fallbackSurveyId[surveyId];
    // The whole field from the stand-in survey, never a picture mixing the
    // two: asked when nothing came, and when a tile is missing (the stand-in
    // then replaces the survey only if it is whole, or better read).
    if (fallback && !(result.status === "ready" && result.complete)) {
      const second = await single(
        { ...request, surveyId: fallback },
        trace,
        signal,
      );
      if (
        second.status === "ready" &&
        (result.status !== "ready" ||
          second.complete ||
          second.share > result.share)
      ) {
        result = second;
        surveyId = fallback;
      }
    }
    if (result.status !== "ready") return result;
    if (!result.complete && result.share < skyCutoutMinimumTileShare)
      return { status: "unavailable", retryAfterSeconds: 60 };
    return {
      ...result,
      surveyId,
      fallback: surveyId !== request.surveyId,
      etag: skyCutoutEtag(result.bytes),
    };
  }

  /**
   * The cutout of `request` (`skyCutoutRequest`'s answer):
   * `{ status: "ready", bytes, etag, complete, surveyId, fallback }`,
   * `{ status: "unavailable", retryAfterSeconds }` when no tile came, or
   * `{ status: "pending", retryAfterSeconds }` when the answer is not there
   * within `deadlineMs`: the cut goes on, and a complete one is on disk for
   * the next request. `signal`: the client's; a cut still waiting for a
   * place of the gate when it goes away is not made.
   */
  async function ensure(
    request,
    { deadlineMs: wait = deadlineMs(), signal = null } = {},
  ) {
    const client = remoteHeavyWorkFor(remote);
    if (client) return ensureRemote(client, request, { wait, signal });
    const startedAt = Date.now();
    const trace = {
      surveyId: request.surveyId,
      fieldDegrees: request.fieldDegrees,
      size: request.size ?? skyCutoutSize,
      tiles: [],
      writes: [],
    };
    const answer = cutoutOf(request, trace, signal);
    answer.catch(() => {});
    let timer = null;
    const late = new Promise((resolveLate) => {
      timer = setTimeout(() => {
        trace.timerLateMs = Math.max(0, Date.now() - startedAt - wait);
        resolveLate({
          status: "pending",
          retryAfterSeconds: skyCutoutPendingRetryAfterSeconds,
        });
      }, wait);
      timer.unref?.();
    });
    let answered;
    try {
      answered = await Promise.race([answer, late]);
      return answered;
    } finally {
      clearTimeout(timer);
      trace.answeredMs = Date.now() - startedAt;
      trace.answer = answered
        ? answered.status === "ready"
          ? `ready (${answered.complete ? "complete" : "partial"}${answered.fallback ? ", fallback" : ""})`
          : answered.status
        : "error";
      journal(trace, answer, startedAt);
    }
  }

  // The cutout when the service cuts: the shared disk first, as the local
  // path does, then the service with the request already parsed. It keeps a
  // complete cutout on the disk itself; a partial one comes back as bytes
  // only, with `meta.complete` false. Every refusal is the answer the local
  // path gives for it: a full gate or a late answer is `pending`.
  async function ensureRemote(client, request, { wait, signal }) {
    const onDisk = await readOrNull(
      join(directory, skyCutoutRelativePath(request)),
    );
    if (onDisk)
      return {
        status: "ready",
        complete: true,
        share: 1,
        bytes: onDisk,
        surveyId: request.surveyId,
        fallback: false,
        etag: skyCutoutEtag(onDisk),
      };
    const answer = await askHeavyWork(client, "sky-cutout", request, {
      signal,
      deadlineMs: wait,
    });
    if (answer.status === "ready") {
      const complete = answer.meta?.complete === true;
      return {
        status: "ready",
        complete,
        share: complete ? 1 : 0,
        bytes: answer.bytes,
        surveyId: answer.meta?.surveyId ?? request.surveyId,
        fallback: answer.meta?.fallback === true,
        etag: skyCutoutEtag(answer.bytes),
      };
    }
    if (answer.status === "unavailable")
      return {
        status: "unavailable",
        retryAfterSeconds: answer.retryAfterSeconds || 60,
      };
    return {
      status: "pending",
      retryAfterSeconds: Math.max(
        1,
        answer.retryAfterSeconds ||
          (answer.status === "busy" ? 5 : skyCutoutPendingRetryAfterSeconds),
      ),
    };
  }

  // One line for a cutout slower than `slowLogMs`, or answered `pending` or
  // `unavailable`, once its cut and its writes are done. Never throws.
  function journal(trace, answer, startedAt) {
    // A refusal of the gate is counted by the gate's own periodic line: one
    // line each would flood the journal exactly when the service is busy.
    if (trace.busy) return;
    const threshold = slowLogMs();
    const slow =
      trace.answeredMs >= threshold || !trace.answer.startsWith("ready");
    if (!slow) return;
    answer
      .catch(() => {})
      .then(() => Promise.all(trace.writes))
      .then(() => {
        trace.settledMs = Date.now() - startedAt;
        log(skyCutoutJournalLine(trace));
      })
      .catch(() => {});
  }

  /** Settles once every write still running after its answer is done
   * (this service's and its mirror's): for the tests, and a clean stop. */
  async function idle() {
    while (background.size) await Promise.all([...background]);
    await mirrorOf().idle?.();
  }

  return { ensure, idle, directory };
}

let defaultService = null;

/** The process's one service (its single flights are shared). */
export function skyCutoutService() {
  if (!defaultService) defaultService = createSkyCutoutService();
  return defaultService;
}

/** Test seam: drop the memoised service after changing the environment. */
export function resetSkyCutoutService() {
  defaultService = null;
}
