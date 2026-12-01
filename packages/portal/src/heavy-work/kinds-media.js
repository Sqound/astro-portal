/**
 * The media kinds of the heavy-work service: what the portal asks of it for
 * a turned image, a capture's shared copy and a selected photograph's
 * reduced copy, and the handlers that answer. Without
 * `ASTRO_PORTAL_HEAVY_WORK_URL` none of it is used: every caller does its
 * work in its own process, as it always did.
 *
 * Kinds:
 * - `rotated-image`: `{ tenantId, sha256, file, turn }` → the derived image
 *   (`thumbnail` or `shared`) of a capture, turned clockwise, as bytes;
 * - `shared-copy`: `{ tenantId, sha256, originalName }` → the capture's
 *   shared copy written in the capture store (no bytes; `meta.outcome` says
 *   `written`, `not_showable` or `failed`);
 * - `selected-photo-copy`: `{ path }` → the reduced copy of a selected
 *   photograph as JPEG bytes (the caller writes the file).
 *
 * The handlers do the work and nothing else: the service's own gate gives
 * them their place.
 */

import { isHeavyWorkBusy } from "./gate.js";

export const ROTATED_IMAGE_KIND = "rotated-image";
export const SHARED_COPY_KIND = "shared-copy";
export const SELECTED_PHOTO_COPY_KIND = "selected-photo-copy";

const REMOTE_SEAM = Symbol.for("astro-portal.heavy-work-remote");

/** Test seam: the client used instead of `remote.js` (`null` restores it). */
export function setHeavyWorkRemoteForTests(client) {
  if (client) globalThis[REMOTE_SEAM] = client;
  else delete globalThis[REMOTE_SEAM];
}

/**
 * Whether this process hands its heavy work to the service: the service's
 * address is set and this process is not itself the service.
 */
export function heavyWorkIsRemote(env = process.env) {
  const url = String(env.ASTRO_PORTAL_HEAVY_WORK_URL ?? "").trim();
  const role = String(env.ASTRO_PORTAL_HEAVY_WORK_ROLE ?? "")
    .trim()
    .toLowerCase();
  return Boolean(url) && role !== "worker";
}

/** `remoteHeavyWork(kind, payload, { signal, deadlineMs })` of the client. */
export async function callHeavyWork(kind, payload, options = {}) {
  const client =
    globalThis[REMOTE_SEAM] ?? (await import("./remote.js")).remoteHeavyWork;
  return client(kind, payload, options);
}

const sleepFor = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal?.addEventListener?.(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * One request that waits its turn: the service's `busy`, `pending` and
 * `unavailable` answers, or its silence (`HeavyWorkBusyError`), are tried
 * again after the time it names, `attempts` times in all, each waiting up to
 * `deadlineMs`. Answers `{ bytes, contentType, meta }`; throws the last
 * refusal (`HeavyWorkBusyError`, or an error carrying `retryAfterSeconds`)
 * when none came. Used for the work that was never refused locally.
 */
export async function patientHeavyWork(
  kind,
  payload,
  {
    signal = null,
    deadlineMs = 120_000,
    attempts = 4,
    sleep = sleepFor,
    maxPauseSeconds = 30,
    call = callHeavyWork,
  } = {},
) {
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal?.aborted) break;
    let pause = 5;
    try {
      const result = await call(kind, payload, { signal, deadlineMs });
      if (result?.status === "ready") return result;
      last = Object.assign(new Error(`heavy work ${result?.status}`), {
        code: "heavy_work_not_ready",
        retryAfterSeconds: result?.retryAfterSeconds,
      });
      pause = result?.retryAfterSeconds ?? pause;
    } catch (error) {
      if (!isHeavyWorkBusy(error)) throw error;
      last = error;
      pause = error.retryAfterSeconds ?? pause;
    }
    if (attempt < attempts)
      await sleep(Math.min(maxPauseSeconds, Math.max(1, pause)) * 1000, signal);
  }
  throw (
    last ??
    Object.assign(new Error("heavy work aborted"), {
      code: "heavy_work_busy",
      retryAfterSeconds: 5,
    })
  );
}

/**
 * The shared copy of a capture written by the service, in the capture store
 * both processes share. Answers `written`, or `not_showable` for a file that
 * is not an image; throws when the service never answered (the copy then
 * stays unwritten: the caller says so and the capture stays private).
 */
export async function requestSharedCopy(
  { tenantId, sha256, originalName },
  options = {},
) {
  const result = await patientHeavyWork(
    SHARED_COPY_KIND,
    { tenantId, sha256, originalName },
    options,
  );
  const outcome = result.meta?.outcome;
  if (outcome === "written" || outcome === "not_showable") return outcome;
  throw new Error("The shared copy could not be written by the service.");
}

/**
 * `ensureSharedCopy` as the process's callers want it: written here, or by
 * the service when its address is set (the capture store is then the one
 * both share). Same answers and the same `DerivedImageError`s as
 * `ensureSharedCopy`; never refused, it waits for its turn.
 */
export async function routedSharedCopy(options) {
  const { ensureSharedCopy, DerivedImageError } =
    await import("../uploads/derived-images.js");
  if (!heavyWorkIsRemote()) return ensureSharedCopy(options);
  const outcome = await requestSharedCopy(options).catch(() => "failed");
  if (outcome === "not_showable")
    throw new DerivedImageError(
      "not_showable",
      "Only an image can be shown in a gallery.",
    );
  if (outcome !== "written")
    throw new DerivedImageError(
      "shared_copy_failed",
      "the service did not write the copy",
    );
  return { path: null, created: true };
}

// ——— The work itself, shared by the process and the service ———

const TURNS = new Set([90, 180, 270]);

/**
 * The derived image of a capture (`thumbnail` or `shared`) turned by `turn`
 * degrees clockwise and encoded as it was (WebP stays WebP, JPEG stays JPEG,
 * metadata none), or `null` when the file is not there.
 */
export async function turnStoredImage({ store, reference, turn }) {
  const read = await store.read(reference, {});
  if (!read) return null;
  const chunks = [];
  for await (const chunk of read.stream) chunks.push(chunk);
  const { loadSharp } = await import("../uploads/derived-images.js");
  const sharp = await loadSharp();
  const image = sharp(Buffer.concat(chunks)).rotate(turn);
  return await (
    reference.file === "thumbnail"
      ? image.webp({ quality: 80 })
      : image.jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
  ).toBuffer();
}

/** The content type of a turned derived image. */
export const turnedContentType = (file) =>
  file === "thumbnail" ? "image/webp" : "image/jpeg";

const isSha256 = (value) => /^[0-9a-f]{64}$/u.test(String(value ?? ""));
const isText = (value) => typeof value === "string" && value.length > 0;

const invalid = (what) =>
  Object.assign(new Error(`Invalid payload: ${what}.`), {
    code: "invalid_payload",
  });

/** Handler of `rotated-image`. */
export async function handleRotatedImage(payload, { store } = {}) {
  const { tenantId, sha256, file, turn } = payload ?? {};
  if (!isText(tenantId) || !isSha256(sha256)) throw invalid("capture");
  if (file !== "thumbnail" && file !== "shared") throw invalid("file");
  if (!TURNS.has(turn)) throw invalid("turn");
  const files =
    store ?? (await import("../uploads/capture-store.js")).captureStore();
  const bytes = await turnStoredImage({
    store: files,
    reference: { tenantId, sha256, file },
    turn,
  });
  return {
    bytes: bytes ?? Buffer.alloc(0),
    contentType: turnedContentType(file),
    meta: { missing: bytes === null },
  };
}

/** Handler of `shared-copy`. */
export async function handleSharedCopy(payload, { store } = {}) {
  const { tenantId, sha256, originalName } = payload ?? {};
  if (!isText(tenantId) || !isSha256(sha256)) throw invalid("capture");
  const { DerivedImageError, ensureSharedCopy } =
    await import("../uploads/derived-images.js");
  const files =
    store ?? (await import("../uploads/capture-store.js")).captureStore();
  let outcome = "written";
  try {
    await ensureSharedCopy({
      tenantId,
      sha256,
      originalName: typeof originalName === "string" ? originalName : "",
      captureStore: files,
    });
  } catch (error) {
    if (!(error instanceof DerivedImageError)) throw error;
    outcome = error.code === "not_showable" ? "not_showable" : "failed";
  }
  return {
    bytes: Buffer.alloc(0),
    contentType: "application/json",
    meta: { outcome },
  };
}

/**
 * Handler of `selected-photo-copy`. Only the selected photographs' own
 * folders are read: the file name has the catalogue's form and, when roots
 * are given, the path lies under one of them.
 */
export async function handleSelectedPhotoCopy(payload, { roots = [] } = {}) {
  const { resolve, basename, sep, isAbsolute } = await import("node:path");
  const path = payload?.path;
  if (!isText(path) || path.includes("\0") || !isAbsolute(path))
    throw invalid("path");
  const resolved = resolve(path);
  if (!/^noirlab-[a-z0-9_.-]+\.jpg$/iu.test(basename(resolved)))
    throw invalid("file name");
  if (
    roots.length &&
    !roots.some((root) => resolved.startsWith(resolve(root) + sep))
  )
    throw invalid("folder");
  const { reduceSelectedPhoto } =
    await import("../offline-pack/target-photo-reduction.js");
  return {
    bytes: await reduceSelectedPhoto(resolved),
    contentType: "image/jpeg",
    meta: {},
  };
}

/**
 * Registers the three kinds on the service. `register` is
 * `registerHeavyWorkKind` of `worker-server.js` (the default); `roots` are
 * the folders the selected photographs may be read from (the environment's
 * `ASTRO_PORTAL_TARGET_LIBRARY_CURATED_PHOTO_IMAGES_DIR` when not given).
 */
export async function registerMediaHeavyWorkKinds({
  register = null,
  roots = null,
  store = undefined,
  env = process.env,
} = {}) {
  const registerKind =
    register ?? (await import("./worker-server.js")).registerHeavyWorkKind;
  const folders =
    roots ??
    [env.ASTRO_PORTAL_TARGET_LIBRARY_CURATED_PHOTO_IMAGES_DIR].filter(Boolean);
  registerKind(ROTATED_IMAGE_KIND, (payload) =>
    handleRotatedImage(payload, { store }),
  );
  registerKind(SHARED_COPY_KIND, (payload) =>
    handleSharedCopy(payload, { store }),
  );
  registerKind(SELECTED_PHOTO_COPY_KIND, (payload) =>
    handleSelectedPhotoCopy(payload, { roots: folders }),
  );
}
