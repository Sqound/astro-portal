/**
 * The photos and sketches of a night (`session-image.schema.json`,
 * `session_images`, migration 153): images that are NOT astro captures — the
 * mount of the evening, the sky seen by the phone, the place, a sketch made
 * at the eyepiece. They give the night its context. They belong to a session
 * (a night = a local date and a place) and to nothing else: never a capture,
 * never a variant, never in the galleries, never in a shared copy of a
 * session, never public.
 *
 * This module holds the rules (the limits, the shape a client writes, the
 * resource the routes answer, the removal of every metadata from the image
 * the service stores); the rows are the repository's
 * (`persistence/night-image-repository.js`), the gestures the service's
 * (`api/night-images.js`).
 */

import { rasterImageTypeOf } from "../uploads/media-type.js";
import { SHARED_COPY_LONG_SIDE, loadSharp } from "../uploads/derived-images.js";

/** The kinds of image a night holds. */
export const NIGHT_IMAGE_KINDS = Object.freeze(["photo", "sketch"]);

/** An image received is refused above this size (10 MiB), before any work. */
export const NIGHT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * How many images a night holds at most. Six: the mount, the sky, the place,
 * two sketches and one to spare. A night's context, not its album: the
 * astro captures are the album. Once reduced, a phone photo weighs 1 to 3 MB
 * (5 MB at worst, a night sky full of grain): a full night is about 15 MB, 32
 * MB at worst.
 */
export const NIGHT_IMAGES_PER_NIGHT = 6;

/**
 * Whether these images count in the quota of captures of the free offer
 * (`capture.count_limit`). They do not: they are not astro captures. They
 * are bounded by their number per night and their size, and they count in
 * the space's total of stored bytes (`storage.quota_bytes`), the one
 * ceiling that already exists. One constant, one line to change.
 */
export const NIGHT_IMAGES_COUNT_AS_CAPTURES = false;

/** A caption is short: it names what the image shows. */
export const NIGHT_IMAGE_CAPTION_MAX = 140;

/** The identifier a device gives an image when it writes it (offline queue). */
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** The types the service stores (what it can write back reduced). */
export const NIGHT_IMAGE_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export class NightImageError extends Error {
  constructor(code, message, { status = 400, ...details } = {}) {
    super(message);
    this.name = "NightImageError";
    this.code = code;
    this.status = status;
    this.body = { error: { code, message }, ...details };
    Object.assign(this, details);
  }
}

const invalid = (message, field) =>
  new NightImageError("invalid_request", message, {
    status: 400,
    ...(field ? { field } : {}),
  });

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A caption: trimmed, controls removed, `null` when empty. */
export function captionOf(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string")
    throw invalid("caption is a string.", "caption");
  const text = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if ([...text].length > NIGHT_IMAGE_CAPTION_MAX)
    throw new NightImageError(
      "invalid_request",
      `caption is ${NIGHT_IMAGE_CAPTION_MAX} characters at most.`,
      { field: "caption", limit: NIGHT_IMAGE_CAPTION_MAX },
    );
  return text;
}

function takenAtOf(value, now) {
  if (value === null || value === undefined) return null;
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || !/^\d{4}-\d\d-\d\dT/.test(value))
    throw invalid("takenAt is an ISO 8601 date and time.", "takenAt");
  // A clock a day ahead is a phone's, not a time travel; beyond it is wrong.
  if (time > now + 24 * 3600 * 1000)
    throw invalid("takenAt is not in the future.", "takenAt");
  return new Date(time).toISOString();
}

/**
 * What a client writes with an image (the `metadata` part of the upload):
 * `{ clientId, kind, caption?, takenAt? }`. `clientId` is the device's own
 * identifier for the image (8 to 64 letters, digits, `-`, `_`): the same
 * image sent twice by the offline queue is one image.
 */
export function nightImageInput(body, { now = Date.now() } = {}) {
  if (!isObject(body)) throw invalid("The metadata must be a JSON object.");
  const allowed = ["clientId", "kind", "caption", "takenAt"];
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length)
    throw invalid(`${unknown.join(", ")} is not a field of an image.`);
  if (typeof body.clientId !== "string" || !CLIENT_ID.test(body.clientId))
    throw invalid(
      "clientId is 8 to 64 letters, digits, hyphens or underscores.",
      "clientId",
    );
  if (!NIGHT_IMAGE_KINDS.includes(body.kind))
    throw invalid(`kind is one of ${NIGHT_IMAGE_KINDS.join(", ")}.`, "kind");
  return {
    clientId: body.clientId,
    kind: body.kind,
    caption: captionOf(body.caption),
    takenAt: takenAtOf(body.takenAt, now),
  };
}

/**
 * What a client changes on an image already written: `kind`, `caption`
 * (`null` clears it), `takenAt` (`null` clears it) and `position` (the place
 * in the night's order, counted from 0).
 */
export function nightImageChanges(body, { now = Date.now() } = {}) {
  if (!isObject(body)) throw invalid("A JSON object is required.");
  const allowed = ["kind", "caption", "takenAt", "position"];
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) throw invalid(`${unknown.join(", ")} cannot be changed.`);
  const changes = {};
  if ("kind" in body) {
    if (!NIGHT_IMAGE_KINDS.includes(body.kind))
      throw invalid(`kind is one of ${NIGHT_IMAGE_KINDS.join(", ")}.`, "kind");
    changes.kind = body.kind;
  }
  if ("caption" in body) changes.caption = captionOf(body.caption);
  if ("takenAt" in body) changes.takenAt = takenAtOf(body.takenAt, now);
  if ("position" in body) {
    if (!Number.isSafeInteger(body.position) || body.position < 0)
      throw invalid("position is a whole number from 0.", "position");
    changes.position = body.position;
  }
  if (!Object.keys(changes).length) throw invalid("Nothing to change.");
  return changes;
}

const count = (value) =>
  value === null || value === undefined ? null : Number(value);

/**
 * One image of a night, as the routes write it. The bytes are read through
 * the routes `…/images/{id}/file` and `…/images/{id}/thumbnail`, never by a
 * URL held here (a URL would outlive the right to read).
 */
export function nightImageResource(row) {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    clientId: String(row.client_id),
    kind: String(row.kind),
    caption: row.caption ?? null,
    takenAt: row.taken_at ?? null,
    position: Number(row.position),
    contentType: String(row.content_type),
    byteSize: Number(row.byte_size),
    width: count(row.width),
    height: count(row.height),
    // Always private: nothing of a night's image is ever shared or public.
    visibility: "private",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/** The ISO-BMFF brands of a HEIC/HEIF image (HEVC): read by no sharp build. */
function isHeif(head) {
  if (head.length < 12 || head.toString("latin1", 4, 8) !== "ftyp")
    return false;
  const end = Math.min(head.length, 64);
  for (let offset = 8; offset + 4 <= end; offset += 4) {
    if (offset === 12) continue;
    const brand = head.toString("latin1", offset, offset + 4);
    if (
      ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(
        brand,
      )
    )
      return true;
  }
  return false;
}

const SANITIZED_QUALITY = 88;

/**
 * The image the service stores, made from the bytes it received, **without
 * any metadata**: EXIF (the place, the time, the camera's serial), XMP, IPTC,
 * the thumbnail inside the file and the orientation tag are gone, and the
 * pixels are turned by the orientation first so the picture does not move.
 * `sharp` writes no metadata unless asked, and nothing here asks; the bytes
 * received are never stored. The long side is reduced to 4096 px at most
 * (never enlarged). JPEG stays JPEG, PNG (a sketch drawn on a screen, a
 * scan) stays PNG, WebP stays WebP. HEIC is not read (the builds of `sharp`
 * lack the HEVC decoder): the app sends a JPEG.
 *
 * Answers `{ bytes, contentType, width, height }`; throws a
 * `NightImageError` `unsupported_image_type` (415) or `invalid_image` (422).
 */
export async function sanitizedNightImage(received) {
  const head = received.subarray(0, 4096);
  const type = rasterImageTypeOf(head);
  if (!NIGHT_IMAGE_TYPES.includes(type))
    throw new NightImageError(
      "unsupported_image_type",
      isHeif(head)
        ? "HEIC images are not read: send a JPEG."
        : "Only JPEG, PNG and WebP images are accepted.",
      { status: 415 },
    );
  const sharp = await loadSharp();
  try {
    const pipeline = sharp(received, {
      limitInputPixels: 100_000_000,
      failOn: "error",
      pages: 1,
    })
      .rotate()
      .resize({
        width: SHARED_COPY_LONG_SIDE,
        height: SHARED_COPY_LONG_SIDE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .toColourspace("srgb");
    const output =
      type === "image/png"
        ? pipeline.png({ compressionLevel: 9 })
        : type === "image/webp"
          ? pipeline.webp({ quality: SANITIZED_QUALITY })
          : pipeline.jpeg({ quality: SANITIZED_QUALITY, mozjpeg: false });
    const { data, info } = await output.toBuffer({ resolveWithObject: true });
    return {
      bytes: data,
      contentType: type,
      width: info.width,
      height: info.height,
    };
  } catch (error) {
    throw new NightImageError("invalid_image", "This image cannot be read.", {
      status: 422,
      reason: String(error?.message || error).slice(0, 200),
    });
  }
}
