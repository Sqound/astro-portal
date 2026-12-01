import { csrfCookieValue } from "../csrf-cookie.js";
import { clientInstanceHeaders } from "../planner/change-subscription.js";

/**
 * The data layer of the photos and sketches of a night on the web
 * (NUIT-IMAGES-CODE-02): the reads and the writes of
 * `GET|POST /v1/sessions/{id}/images` and `PATCH|DELETE …/{imageId}`
 * (`session-image.schema.json`, `api/v1.md`, « Photos and sketches of a
 * night »), for the page of a session and the debriefing, with **no
 * component**: the screens of the next lot call these.
 *
 * Same origin, the session cookie, and the CSRF token of the cookie on every
 * write (`portal-fetch.js`'s own pattern). Every function takes an optional
 * `env` (`fetchImpl`, `csrf`, `headers`) so a test runs with no browser.
 *
 * What the browser does with a file before it leaves: it checks the type
 * (JPEG, PNG, WebP; a HEIC is refused in words, the service does not read
 * it), the size against the limits the service said (never numbers copied
 * here) and the count of the night; a JPEG, PNG or WebP over the size limit
 * is reduced by the browser's own canvas (`reduceNightImage`), which writes
 * the pixels only. The service removes every metadata of whatever it
 * receives, the position included; the web does not claim to do it first.
 */

/** What a night holds before the service has said (its own constants). */
export const NIGHT_IMAGE_LIMITS_FALLBACK = Object.freeze({
  maxPerNight: 6,
  maxBytes: 10 * 1024 * 1024,
});

/** The ceiling of the long side, in pixels, of the copy the service keeps. */
export const NIGHT_IMAGE_MAX_SIDE = 4096;

export const NIGHT_IMAGE_KINDS = Object.freeze(["photo", "sketch"]);

export const NIGHT_IMAGE_CAPTION_MAX = 140;

export const NIGHT_IMAGE_ACCEPTED_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** The value of the `accept` attribute of the file input. */
export const NIGHT_IMAGE_ACCEPT = NIGHT_IMAGE_ACCEPTED_TYPES.join(",");

const IMAGE_ID = /^[A-Za-z0-9_-]{8,64}$/;

const defaultEnv = () => ({
  fetchImpl: (...args) => globalThis.fetch(...args),
  csrf: () => csrfCookieValue() || "",
  headers: () => clientInstanceHeaders(),
});

const envOf = (env) => ({ ...defaultEnv(), ...(env || {}) });

const enc = (value) => encodeURIComponent(String(value ?? ""));

/** The address of the images of a night, of one image, or of its file or thumbnail. */
export function nightImagesPath(sessionId, imageId, variant) {
  const base = `/api/v1/sessions/${enc(sessionId)}/images`;
  if (imageId === undefined || imageId === null) return base;
  const one = `${base}/${enc(imageId)}`;
  return variant ? `${one}/${variant}` : one;
}

/** The address an `<img>` reads the copy the service keeps (same origin, the session cookie). */
export function nightImageFileUrl(sessionId, imageId) {
  return nightImagesPath(sessionId, imageId, "file");
}

/** The address of the thumbnail (a WebP of 768 px at most). */
export function nightImageThumbnailUrl(sessionId, imageId) {
  return nightImagesPath(sessionId, imageId, "thumbnail");
}

/**
 * The identifier the browser gives an image when the person picks it, so that
 * the same image sent twice is one image (8 to 64 letters, digits, hyphens or
 * underscores).
 */
export function newNightImageClientId(random = globalThis.crypto) {
  if (random && typeof random.randomUUID === "function")
    return random.randomUUID();
  const bytes = new Uint8Array(16);
  if (random && typeof random.getRandomValues === "function")
    random.getRandomValues(bytes);
  else
    for (let i = 0; i < bytes.length; i++) bytes[i] = (Math.random() * 256) | 0;
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** The caption as it is kept: trimmed, `null` when empty, cut at 140 characters. */
export function normalizeNightImageCaption(caption) {
  const trimmed = String(caption ?? "").trim();
  if (!trimmed) return null;
  const letters = Array.from(trimmed);
  return letters.length <= NIGHT_IMAGE_CAPTION_MAX
    ? trimmed
    : letters.slice(0, NIGHT_IMAGE_CAPTION_MAX).join("").trim();
}

/** The images of a night in the night's order. */
export function sortNightImages(images) {
  return [...(images || [])].sort(
    (a, b) =>
      (a.position ?? 0) - (b.position ?? 0) ||
      String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) ||
      String(a.id).localeCompare(String(b.id)),
  );
}

/**
 * The type of a file by what the browser says of it, or by its name when the
 * browser says nothing (some systems give no type for a HEIC).
 */
export function nightImageTypeOf(file) {
  const declared = String(file?.type || "").toLowerCase();
  if (declared) return declared === "image/jpg" ? "image/jpeg" : declared;
  const name = String(file?.name || "").toLowerCase();
  if (/\.(jpe?g)$/.test(name)) return "image/jpeg";
  if (/\.png$/.test(name)) return "image/png";
  if (/\.webp$/.test(name)) return "image/webp";
  if (/\.(heic|heif)$/.test(name)) return "image/heic";
  return "";
}

/**
 * What the browser can say of a file before sending it: `{ ok: true }`, or
 * `{ ok: false, reason }` with `unsupported_type` (a HEIC, a document…),
 * `night_full` (the night already holds `maxPerNight`) or `too_large`
 * (over the size limit and not reducible: `reducible` says the browser may
 * reduce it, see [reduceNightImage]).
 */
export function checkNightImageFile(
  file,
  { limits = NIGHT_IMAGE_LIMITS_FALLBACK, currentCount = 0 } = {},
) {
  if (currentCount >= limits.maxPerNight)
    return { ok: false, reason: "night_full" };
  const type = nightImageTypeOf(file);
  if (!NIGHT_IMAGE_ACCEPTED_TYPES.includes(type))
    return { ok: false, reason: "unsupported_type" };
  if (Number(file?.size) > limits.maxBytes)
    return { ok: false, reason: "too_large", reducible: true };
  return { ok: true };
}

/**
 * The key of the message (`messages/*.js`) that says a refusal in words: the
 * contract's codes of the service and the browser's own reasons. `null` for a
 * code that is not an answer to say (the caller then says the generic one).
 */
export function nightImageRefusalKey(codeOrReason) {
  switch (codeOrReason) {
    case "file_too_large":
    case "too_large":
      return "nightImagesRefusalTooLarge";
    case "unsupported_image_type":
    case "invalid_image":
    case "unsupported_type":
      return "nightImagesRefusalUnreadable";
    case "night_image_limit_reached":
    case "night_full":
      return "nightImagesRefusalNightFull";
    case "storage_quota_reached":
      return "nightImagesRefusalSpaceFull";
    case "session_not_found":
      return "nightImagesRefusalNightInTrash";
    case "session_read_only":
      return "nightImagesRefusalReadOnlyNight";
    case "entitlement_read_only":
      return "nightImagesRefusalSubscriptionEnded";
    default:
      return codeOrReason ? "nightImagesRefusalOther" : null;
  }
}

/**
 * The key of the message that says how many images a night holds, for
 * `locale` (`One`, `Few`, `Many` or `Other` by the plural rules of its
 * language).
 */
export function nightImageCountKey(locale, count) {
  let category = "other";
  try {
    category = new Intl.PluralRules(locale).select(count);
  } catch {
    category = "other";
  }
  const suffix = { one: "One", few: "Few", many: "Many" }[category] || "Other";
  return `nightImagesCount${suffix}`;
}

/** Throws an Error carrying `code`, `status`, `field`, `limit` from a refusal of the service. */
async function dataOf(response, fallbackMessage) {
  const payload = await response.json().catch(() => null);
  if (response.ok) return { payload, status: response.status };
  const error = new Error(payload?.error?.message || fallbackMessage);
  error.code = payload?.error?.code || null;
  error.status = response.status;
  error.field = payload?.field || null;
  error.limit = payload?.limit ?? null;
  error.storage = payload?.storage || null;
  error.reason = nightImageRefusalKey(error.code);
  throw error;
}

function writeHeaders(env, extra = {}) {
  return {
    "x-astro-csrf": env.csrf(),
    ...env.headers(),
    ...extra,
  };
}

/** `GET /v1/sessions/{id}/images`: `{ images, limits }`, the images in order. */
export async function listNightImages(sessionId, env) {
  const e = envOf(env);
  const response = await e.fetchImpl(nightImagesPath(sessionId), {
    method: "GET",
    headers: { ...e.headers() },
  });
  const { payload } = await dataOf(
    response,
    "The images of the night could not be read.",
  );
  const limits = payload?.limits;
  return {
    images: sortNightImages(payload?.images),
    limits:
      Number(limits?.maxPerNight) >= 1 && Number(limits?.maxBytes) >= 1
        ? {
            maxPerNight: Number(limits.maxPerNight),
            maxBytes: Number(limits.maxBytes),
          }
        : { ...NIGHT_IMAGE_LIMITS_FALLBACK },
  };
}

/**
 * `POST /v1/sessions/{id}/images`: one image by a dropped or chosen file
 * (`multipart/form-data`: a `metadata` part then the `file` part). Answers
 * `{ image, alreadyKept }` (`201` a new image, `200` the one already written
 * for the same `clientId`). A refusal is an Error whose `code` is the
 * contract's and whose `reason` is the key of its message.
 */
export async function uploadNightImage(
  sessionId,
  file,
  { kind = "photo", caption, takenAt, clientId } = {},
  env,
) {
  const e = envOf(env);
  const metadata = {
    clientId: clientId || newNightImageClientId(),
    kind: NIGHT_IMAGE_KINDS.includes(kind) ? kind : "photo",
  };
  const kept = normalizeNightImageCaption(caption);
  if (kept) metadata.caption = kept;
  if (takenAt) metadata.takenAt = takenAt;
  const form = new FormData();
  form.append("metadata", JSON.stringify(metadata));
  form.append("file", file, file?.name || "image");
  const response = await e.fetchImpl(nightImagesPath(sessionId), {
    method: "POST",
    headers: writeHeaders(e),
    body: form,
  });
  const { payload, status } = await dataOf(
    response,
    "The image could not be added.",
  );
  return {
    image: payload,
    alreadyKept: status === 200,
    clientId: metadata.clientId,
  };
}

/**
 * `PATCH /v1/sessions/{id}/images/{imageId}`: the kind, the caption (`null`
 * clears it), the time (`null` clears it) or the place in the night's order
 * (`position`, counted from 0). Only the fields given are sent. Answers the
 * image.
 */
export async function changeNightImage(sessionId, imageId, changes, env) {
  const e = envOf(env);
  const body = {};
  if (changes && "kind" in changes && NIGHT_IMAGE_KINDS.includes(changes.kind))
    body.kind = changes.kind;
  if (changes && "caption" in changes)
    body.caption = normalizeNightImageCaption(changes.caption);
  if (changes && "takenAt" in changes) body.takenAt = changes.takenAt ?? null;
  if (changes && Number.isInteger(changes.position) && changes.position >= 0)
    body.position = changes.position;
  if (!Object.keys(body).length)
    throw new Error("Nothing to change on the image.");
  const response = await e.fetchImpl(nightImagesPath(sessionId, imageId), {
    method: "PATCH",
    headers: writeHeaders(e, { "content-type": "application/json" }),
    body: JSON.stringify(body),
  });
  const { payload } = await dataOf(response, "The image could not be changed.");
  return payload;
}

/** `DELETE /v1/sessions/{id}/images/{imageId}`: the image and its files. Answers `{ deleted, id }`. */
export async function deleteNightImage(sessionId, imageId, env) {
  const e = envOf(env);
  const response = await e.fetchImpl(nightImagesPath(sessionId, imageId), {
    method: "DELETE",
    headers: writeHeaders(e),
  });
  const { payload } = await dataOf(response, "The image could not be deleted.");
  return payload;
}

/**
 * Reduces an image the browser holds to what the service takes: its long side
 * at most 4096 px and its size at most `maxBytes`, as a JPEG (the canvas
 * writes the pixels only, never the metadata, and turns the picture by its
 * orientation). Answers a `File`, or the same file when it needs nothing.
 * `canvasEnv` is the browser's (`createImageBitmap`, `document`) unless a
 * test gives its own; without a canvas the file is answered as it is and the
 * service decides.
 */
export async function reduceNightImage(
  file,
  {
    maxBytes = NIGHT_IMAGE_LIMITS_FALLBACK.maxBytes,
    maxSide = NIGHT_IMAGE_MAX_SIDE,
  } = {},
  canvasEnv,
) {
  const env = canvasEnv || browserCanvasEnv();
  if (!env) return file;
  const bitmap = await env.decode(file);
  let side = Math.min(maxSide, Math.max(bitmap.width, bitmap.height));
  let quality = 0.9;
  for (let attempt = 0; attempt < 12; attempt++) {
    const scale = side / Math.max(bitmap.width, bitmap.height);
    const blob = await env.encode(
      bitmap,
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
      quality,
    );
    if (blob && blob.size <= maxBytes)
      return env.file(
        blob,
        String(file?.name || "image").replace(/\.[^.]+$/, "") + ".jpg",
      );
    quality -= 0.1;
    if (quality < 0.5) {
      quality = 0.8;
      side = Math.max(1, Math.floor(side * 0.8));
    }
  }
  throw Object.assign(new Error("The image is too large."), {
    code: "file_too_large",
    reason: "nightImagesRefusalTooLarge",
  });
}

function browserCanvasEnv() {
  if (
    typeof document === "undefined" ||
    typeof createImageBitmap !== "function"
  )
    return null;
  return {
    decode: (file) =>
      createImageBitmap(file, { imageOrientation: "from-image" }),
    encode: (bitmap, width, height, quality) =>
      new Promise((resolve) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        // A JPEG has no transparency: a sketch on a transparent PNG goes onto white.
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0, width, height);
        canvas.toBlob(resolve, "image/jpeg", quality);
      }),
    file: (blob, name) => new File([blob], name, { type: "image/jpeg" }),
  };
}

/**
 * The images of a night for the card of the Journal: the Journal line's
 * `imageCount` (additive, `GET /v1/journal`) is the count; a line from a
 * service that does not say it counts `0` (nothing is shown).
 */
export function nightImageCountOfLine(line) {
  const count = line?.imageCount;
  return Number.isInteger(count) && count > 0 ? count : 0;
}

/**
 * The images of a night as the printable notebook needs them: the thumbnail of
 * each in a `data:` address (the print page is a `blob:` document, which does
 * not carry the session cookie), with its caption. An image that cannot be read
 * is left out; no image at all (or no network) answers an empty list.
 */
export async function nightImagesForPrint(sessionId, env) {
  const e = envOf(env);
  let list;
  try {
    list = await listNightImages(sessionId, env);
  } catch {
    return [];
  }
  const toDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  const out = [];
  for (const image of list.images) {
    try {
      const response = await e.fetchImpl(
        nightImageThumbnailUrl(sessionId, image.id),
        { method: "GET", headers: { ...e.headers() } },
      );
      if (!response.ok) continue;
      out.push({
        src: await toDataUrl(await response.blob()),
        caption: image.caption || null,
        kind: image.kind,
      });
    } catch {
      // Left out of the page.
    }
  }
  return out;
}

/** Whether `id` is an identifier the service accepts as a `clientId`. */
export const isNightImageClientId = (id) => IMAGE_ID.test(String(id ?? ""));
