/**
 * The field image of a target: the survey around it at the true field of
 * an eyepiece (the full-field rendering), so the eyepiece view
 * draws sky from edge to edge instead of the target's square thumbnail on a
 * grey disc.
 *
 * The portal cuts it once, processes it the way the visual preview
 * thumbnails are processed (`scripts/import-visual-preview-images.mjs`:
 * grey levels, brightness 58 %, contrast -15 %), keeps it on disk and serves
 * it immutable: the application never calls the CDS itself (the person's
 * address, the CDS's outages, its data-use terms), and two plans whose
 * fields round to the same value share one image (`eyepieceFieldImage` in
 * `packages/planner/src/eyepiece-view.js` asks for the E24 values only).
 *
 * The cut: the portal cuts the field itself from its own tiles of the
 * DSS2 colour HiPS (`cutout.js`), read through the sky-tile mirror
 * (`../sky-tiles/mirror.js`: the object store in front of the service first,
 * then the mirror's cache, then its upstream roots, with its breakers and
 * its slots, exactly as the sky cutouts do), with the tone curve fitted on
 * the `asinh` stretch the thumbnails were first made with (`tone.js`). The
 * survey's host that used to cut the field is no longer asked at all. A
 * field whose tiles were all read is kept; one with a tile missing (at least
 * `targetFieldImageMinimumTileShare` of them read) is served once to a
 * client that takes an image it must not keep (`allowFallback`), marked
 * (`targetFieldImageFallbackMarker`) and never kept on disk; with fewer
 * tiles, or for any other client, the field is `unavailable` and the
 * application keeps the thumbnail. No image is ever made up.
 *
 * The last recourse, for a client that says it takes one (`allowFallback`)
 * and only when not enough of our own tiles could be read: the same plates
 * (DSS2, red band only) cut by NASA's SkyView, stretched here (`fits.js`).
 * Never kept as the field's image: it lives a day beside it
 * (`<field>.fallback.jpg`), carries a JPEG comment saying what it is
 * (`targetFieldImageFallbackMarker`), and our own cut replaces it as soon as
 * the tiles are there.
 */

import { isHeavyWorkBusy, runHeavyWork } from "../heavy-work/gate.js";
import {
  askHeavyWork,
  remoteHeavyWorkFor,
} from "../heavy-work/kinds-images.js";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { skyTileMirror } from "../sky-tiles/mirror.js";
import { skyBackdropSurveys } from "../sky-tiles/surveys.js";
import { cutoutOrder, hipsCutout } from "./cutout.js";
import { readFitsImage, stretchPlateToGrey } from "./fits.js";
import { hips2fitsToneCurves } from "./tone.js";

// ------------------------------------------------------------ configuration
// The same resolution as `sky-tiles/mirror.js`: this package never imports
// the application's `config.server.js`.

export function targetFieldImageDirectory() {
  const explicit = process.env.ASTRO_PORTAL_TARGET_FIELD_IMAGE_DIR;
  if (explicit) return resolve(explicit);
  const serviceDirectory = resolve(
    process.env.ASTRO_PORTAL_SERVICE_DIR || process.cwd(),
  );
  const runtimeDirectory = resolve(
    process.env.ASTRO_PORTAL_RUNTIME_DIR ||
      join(serviceDirectory, ".astro-portal"),
  );
  return join(runtimeDirectory, "target-field-images");
}

/** `ASTRO_PORTAL_TARGET_FIELD_IMAGES=off`: the lever of an instance that
 * has not settled the DSS data-use question for these derived images (the
 * same as `ASTRO_PORTAL_SKY_TILE_MIRROR=off` for the tiles). */
export function targetFieldImagesEnabled() {
  return process.env.ASTRO_PORTAL_TARGET_FIELD_IMAGES !== "off";
}

/** The survey (the id of the mirror's table) and the last recourse. */
export const targetFieldImageSurvey = Object.freeze({
  surveyId: "dss-colour",
  // The last recourse: NASA's SkyView, which cuts the same DSS2 plates
  // (red band) from STScI's own scans, as FITS. Answered on 2026-11-16
  // (about 3 s at 1°, 15 s at 5.1°) while every host of the colour survey
  // did not.
  fallback: Object.freeze({
    endpoint: "https://skyview.gsfc.nasa.gov/current/cgi/runquery.pl",
    survey: "DSS2 Red",
  }),
  credit: "Simulation visuelle · DSS2",
  license: "DSS data-use terms; commercial use requires a license",
});

/** The share of a field's tiles that must have been read for a field with a
 * tile missing to be served at all (the sky cutouts' own rule). */
export const targetFieldImageMinimumTileShare = 0.75;

/** The comment a field image that must not be kept carries in its JPEG (the
 * SkyView fallback, a field with a tile missing), the one way a client that
 * caches by address tells it from a complete cut. */
export const targetFieldImageFallbackMarker =
  "astro-portal:field-image:fallback";

/** How long a field image waits for its answer by default
 * (`ASTRO_PORTAL_TARGET_FIELD_IMAGE_DEADLINE_MS`): the sky tiles' own. */
export function targetFieldImageDeadlineMs() {
  const raw = Number(process.env.ASTRO_PORTAL_TARGET_FIELD_IMAGE_DEADLINE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 25000;
}

/** `bytes` (a JPEG) with a comment segment holding `text` after its start. */
export function withJpegComment(bytes, text) {
  const body = Buffer.from(text, "latin1");
  const segment = Buffer.alloc(4 + body.length);
  segment.writeUInt16BE(0xfffe, 0);
  segment.writeUInt16BE(body.length + 2, 2);
  body.copy(segment, 4);
  return Buffer.concat([bytes.subarray(0, 2), segment, bytes.subarray(2)]);
}

/** The side, in pixels, of a field image (the thumbnails' own). */
export const targetFieldImageSize = 512;

const userAgentFallback =
  "astro-portal/1.0 (target field image; +https://github.com/sqound/astro-portal)";
const luma = [0.2126, 0.7152, 0.0722];
// ImageMagick's `-colorspace Gray -modulate 58,0,100 -brightness-contrast
// 0x-15` of the visual preview thumbnails is, on a grey level, the line
// 0.4927 x + 19.65 (fitted on the portal's own thumbnails of NGC 7822, M32,
// NGC 7380 and NGC 7635: mean difference 0.3 grey level).
const previewSlope = 0.4927;
const previewIntercept = 19.65;
const previewQuality = 88;

const hostPause = 5 * 60 * 1000;
const failurePause = 60 * 1000;
// How long a fallback image is served again before SkyView is asked anew
// (the survey's own sources are asked first at every request all the same).
const fallbackKeep = 24 * 60 * 60 * 1000;

/** The file name of a target's folder: its id, readable and safe. */
export function targetFieldImageFolder(targetId) {
  const id = String(targetId);
  const safe = id.toLowerCase().replace(/[^a-z0-9._-]/g, "_");
  if (safe === id && !safe.startsWith(".")) return safe;
  const digest = createHash("sha1").update(id).digest("hex").slice(0, 10);
  return `${safe.replace(/^\.+/, "_")}-${digest}`;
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

/** The strong validator of a field image's bytes. */
export function targetFieldImageEtag(bytes) {
  return `"${createHash("sha1").update(bytes).digest("hex").slice(0, 20)}"`;
}

/** What `waitAtMost` resolves with when the wait ran out first. */
const tooLate = Symbol("too-late");

/** `promise`'s value, or `tooLate` after `milliseconds` (the work goes on). */
function waitAtMost(promise, milliseconds) {
  let timer = null;
  const late = new Promise((resolveLate) => {
    timer = setTimeout(() => resolveLate(tooLate), Math.max(0, milliseconds));
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Where the fallback of the field image at `path` is kept for a while. */
function fallbackPathOf(path) {
  return path.replace(/\.jpg$/, ".fallback.jpg");
}

/**
 * The service. Everything it touches is handed in, for the tests:
 * `directory`, `fetch`, `sharp` (the module), `now`, the survey.
 */
export function createTargetFieldImageService({
  directory = targetFieldImageDirectory(),
  fetch: fetchImpl = globalThis.fetch,
  loadSharp = async () => (await import("sharp")).default,
  survey = targetFieldImageSurvey,
  // The sky-tile mirror the field is cut from (`null`: the process's own)
  // and its table of surveys.
  mirror = null,
  surveys = skyBackdropSurveys,
  timeoutMs = Number(process.env.ASTRO_PORTAL_UPSTREAM_TIMEOUT_MS) || 15000,
  userAgent = process.env.ASTRO_PORTAL_UPSTREAM_USER_AGENT || userAgentFallback,
  now = Date.now,
  maximumBuilds = 2,
  // The longest a request waits for its answer; past it the cut goes on,
  // is kept, and the client is told when to come back.
  deadlineMs = targetFieldImageDeadlineMs(),
  deadlineRetryAfterSeconds = 30,
  // How long a request that takes a fallback waits for the survey's own
  // cut before it asks for the fallback (the cut goes on all the same).
  fallbackAfterMs = 10000,
  // The process's gate of heavy work (`portal/heavy-work/gate.js`).
  heavyWork = runHeavyWork,
  // The client of the heavy-work service (`heavy-work/kinds-images.js`):
  // `undefined` asks the environment (`ASTRO_PORTAL_HEAVY_WORK_URL`), `null`
  // cuts here whatever it says. With a client, an image that is not on the
  // disk is asked of the service, which cuts and keeps it with this service.
  remote = undefined,
} = {}) {
  const pausedHosts = new Map();
  const failedFields = new Map();
  const building = new Map();
  const fallbacks = new Map();
  let running = 0;
  const queue = [];

  const hostOf = (url) => new URL(url).host;
  const hostPaused = (url) => (pausedHosts.get(hostOf(url)) ?? 0) > now();
  const pauseHost = (url) => pausedHosts.set(hostOf(url), now() + hostPause);

  // `imageService`: a host that cuts images (hips2fits, SkyView) answers an
  // image to every valid request, so any refusal is the host's, not the
  // field's (the CDS's outage page is a 404): it is left alone for a while.
  async function download(
    url,
    { imageService = false, timeout = timeoutMs } = {},
  ) {
    if (hostPaused(url)) return null;
    try {
      const response = await fetchImpl(url, {
        headers: { "user-agent": userAgent },
        signal: AbortSignal.timeout(Math.max(1, Math.round(timeout))),
      });
      if (!response.ok) {
        if (response.status >= 500 || imageService) pauseHost(url);
        return null;
      }
      if (!response.headers.get("content-type")?.startsWith("image/")) {
        if (imageService) pauseHost(url);
        return null;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      return bytes.length > 500 ? bytes : null;
    } catch {
      // A host that does not answer at all is left alone for a while, so a
      // page of thumbnails does not wait for it once per image.
      pauseHost(url);
      return null;
    }
  }

  const mirrorOf = () => mirror ?? skyTileMirror();

  // One tile's RGB pixels, or `null` when the mirror could not have it.
  async function tile(sharp, tileSurvey, order, pix, outcome) {
    outcome.total += 1;
    const result = await mirrorOf().ensureTile({
      survey: tileSurvey,
      order,
      pix,
      extension: tileSurvey.format,
      waitForDisk: false,
      lane: "cutout",
    });
    const bytes =
      result.status === "ready"
        ? (result.bytes ?? (await readOrNull(result.path)))
        : null;
    if (bytes) {
      try {
        const { data, info } = await sharp(bytes)
          .removeAlpha()
          .toColourspace("srgb")
          .raw()
          .toBuffer({ resolveWithObject: true });
        if (
          info.width === tileSurvey.tileWidth &&
          info.height === tileSurvey.tileWidth &&
          info.channels === 3
        )
          return data;
      } catch {
        // An unreadable tile counts as a missing one.
      }
    }
    outcome.missing += 1;
    return null;
  }

  async function fromTiles(sharp, { raDegrees, decDegrees, fieldDegrees }) {
    const tileSurvey = surveys[survey.surveyId];
    if (!tileSurvey) return null;
    const outcome = { total: 0, missing: 0 };
    const rgb = await hipsCutout({
      raDegrees,
      decDegrees,
      fieldDegrees,
      size: targetFieldImageSize,
      order: cutoutOrder(fieldDegrees, targetFieldImageSize, {
        maximumOrder: tileSurvey.maxOrder,
      }),
      loadTile: (order, pix) => tile(sharp, tileSurvey, order, pix, outcome),
      parallelLoads: true,
    });
    if (!rgb) return null;
    for (let index = 0; index < rgb.length; index += 1)
      rgb[index] = Math.round(hips2fitsToneCurves[index % 3][rgb[index]]);
    const share =
      outcome.total > 0 ? (outcome.total - outcome.missing) / outcome.total : 0;
    return { rgb, complete: outcome.missing === 0, share };
  }

  async function preview(sharp, rgb) {
    return sharp(Buffer.from(rgb), {
      raw: {
        width: targetFieldImageSize,
        height: targetFieldImageSize,
        channels: 3,
      },
    })
      .recomb([luma, luma, luma])
      .extractChannel(0)
      .linear(previewSlope, previewIntercept)
      .toColourspace("b-w")
      .jpeg({ quality: previewQuality })
      .toBuffer();
  }

  /** The fallback's JPEG: SkyView's FITS of the red plates, stretched here
   * the way hips2fits stretches the colour survey, then processed like
   * the thumbnails, with the fallback's comment. */
  async function fromSkyView(
    sharp,
    { raDegrees, decDegrees, fieldDegrees },
    timeout,
  ) {
    const parameters = new URLSearchParams({
      Survey: survey.fallback.survey,
      Position: `${raDegrees},${decDegrees}`,
      Size: String(fieldDegrees),
      Pixels: String(targetFieldImageSize),
      Projection: "Tan",
      Coordinates: "J2000",
      Return: "FITS",
    });
    const bytes = await download(`${survey.fallback.endpoint}?${parameters}`, {
      imageService: true,
      timeout,
    });
    const image = bytes ? readFitsImage(bytes) : null;
    if (
      image?.width !== targetFieldImageSize ||
      image?.height !== targetFieldImageSize
    )
      return null;
    const grey = stretchPlateToGrey(image);
    if (!grey) return null;
    const jpeg = await sharp(Buffer.from(grey), {
      raw: {
        width: targetFieldImageSize,
        height: targetFieldImageSize,
        channels: 1,
      },
    })
      .linear(previewSlope, previewIntercept)
      .toColourspace("b-w")
      .jpeg({ quality: previewQuality })
      .toBuffer();
    return withJpegComment(jpeg, targetFieldImageFallbackMarker);
  }

  async function slot(work) {
    if (running >= maximumBuilds)
      await new Promise((resolveSlot) => queue.push(resolveSlot));
    running += 1;
    try {
      return await work();
    } finally {
      running -= 1;
      queue.shift()?.();
    }
  }

  /** `{ bytes }` (kept), `{ partial }` (a tile missing: not kept), or
   * `null`. */
  async function build(request, path) {
    const sharp = await loadSharp();
    const cut = await fromTiles(sharp, request);
    if (!cut?.rgb) return null;
    if (!cut.complete && cut.share < targetFieldImageMinimumTileShare)
      return null;
    const bytes = await preview(sharp, cut.rgb);
    if (!cut.complete)
      return {
        partial: withJpegComment(bytes, targetFieldImageFallbackMarker),
      };
    await writeAtomically(path, bytes);
    // Our own complete cut is back: the fallback has had its day.
    await rm(fallbackPathOf(path), { force: true }).catch(() => {});
    return { bytes };
  }

  /** The one cut of `path` in flight; a field nobody could cut is not
   * asked again for `failurePause`. */
  function cutOnce(request, path) {
    let pending = building.get(path);
    if (!pending) {
      // One place of the process's gate of heavy work per cut; a full gate
      // is not the field's failure: nothing is paused, the client is told
      // the gate's own wait.
      pending = heavyWork("field-image", () => slot(() => build(request, path)))
        .then(
          (bytes) => bytes,
          (error) => (isHeavyWorkBusy(error) ? { busy: error } : null),
        )
        .then((cut) => {
          if (!cut) failedFields.set(path, now() + failurePause);
          return cut;
        })
        .finally(() => building.delete(path));
      building.set(path, pending);
    }
    return pending;
  }

  /** The fallback of `path`: the one kept for a day, else SkyView's, else
   * an older one still on the disk; `null` without any. */
  function fallbackOnce(request, path, timeout) {
    let pending = fallbacks.get(path);
    if (!pending) {
      const fallbackPath = fallbackPathOf(path);
      pending = (async () => {
        const kept = await stat(fallbackPath).catch(() => null);
        if (kept && now() - kept.mtimeMs < fallbackKeep)
          return await readOrNull(fallbackPath);
        const bytes = await heavyWork("field-image", async () =>
          fromSkyView(await loadSharp(), request, timeout),
        ).catch((error) => {
          if (isHeavyWorkBusy(error)) return null;
          throw error;
        });
        if (!bytes) return kept ? await readOrNull(fallbackPath) : null;
        await writeAtomically(fallbackPath, bytes);
        const seconds = now() / 1000;
        await utimes(fallbackPath, seconds, seconds).catch(() => {});
        return bytes;
      })()
        .catch(() => null)
        .finally(() => fallbacks.delete(path));
      fallbacks.set(path, pending);
    }
    return pending;
  }

  const ready = (bytes, source) => ({
    status: "ready",
    bytes,
    etag: targetFieldImageEtag(bytes),
    source,
  });

  /**
   * The field image of `targetId` at `fieldDegrees` around `raDegrees`,
   * `decDegrees`: `{ status: "ready", bytes, etag, source }` from the disk
   * or newly cut (`source`: `survey`; `partial` when `allowFallback` let a
   * field with a tile missing answer; `fallback` when it let the last
   * recourse answer), or `{ status: "unavailable",
   * retryAfterSeconds }`. Never longer than `deadlineMs`.
   */
  async function ensure({
    targetId,
    raDegrees,
    decDegrees,
    fieldDegrees,
    allowFallback = false,
  }) {
    const started = performance.now();
    const path = join(
      directory,
      targetFieldImageFolder(targetId),
      `${fieldDegrees}.jpg`,
    );
    const stored = await readOrNull(path);
    if (stored) return ready(stored, "survey");
    const client = remoteHeavyWorkFor(remote);
    if (client) {
      const answer = await askHeavyWork(
        client,
        "target-field-image",
        { targetId, raDegrees, decDegrees, fieldDegrees, allowFallback },
        { deadlineMs },
      );
      if (answer.status === "ready")
        return ready(answer.bytes, answer.meta?.source ?? "survey");
      // A full gate, a service that does not answer, a late answer and a
      // field nobody could cut are all `unavailable` here, as locally.
      return {
        status: "unavailable",
        retryAfterSeconds: Math.max(
          1,
          answer.retryAfterSeconds ||
            (answer.status === "pending" ? deadlineRetryAfterSeconds : 5),
        ),
      };
    }
    const request = { raDegrees, decDegrees, fieldDegrees };
    let late = false;
    let busy = null;
    if ((failedFields.get(path) ?? 0) <= now()) {
      const cut = await waitAtMost(
        cutOnce(request, path),
        allowFallback ? Math.min(fallbackAfterMs, deadlineMs) : deadlineMs,
      );
      if (cut === tooLate) late = true;
      else if (cut?.busy) busy = cut.busy;
      else if (cut?.bytes) return ready(cut.bytes, "survey");
      else if (cut?.partial && allowFallback)
        return ready(cut.partial, "partial");
    }
    if (allowFallback) {
      const remaining = deadlineMs - (performance.now() - started);
      if (remaining > 0) {
        const fallback = await waitAtMost(
          fallbackOnce(request, path, Math.min(timeoutMs, remaining)),
          remaining,
        );
        if (fallback && fallback !== tooLate)
          return ready(fallback, "fallback");
      }
    }
    if (busy)
      return {
        status: "unavailable",
        retryAfterSeconds: Math.max(1, busy.retryAfterSeconds || 5),
      };
    if (late)
      return {
        status: "unavailable",
        retryAfterSeconds: deadlineRetryAfterSeconds,
      };
    const failedUntil = failedFields.get(path) ?? now() + failurePause;
    return {
      status: "unavailable",
      retryAfterSeconds: Math.max(1, Math.ceil((failedUntil - now()) / 1000)),
    };
  }

  return { ensure, directory };
}

let defaultService = null;

/** The process's one service (its caches and pauses are shared). */
export function targetFieldImageService() {
  if (!defaultService) defaultService = createTargetFieldImageService();
  return defaultService;
}

/** Test seam: drop the memoised service after changing the environment,
 * or put `service` (one made by `createTargetFieldImageService`) in its
 * place. */
export function resetTargetFieldImageService(service = null) {
  defaultService = service;
}
