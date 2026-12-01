import { createNightImageService } from "portal/api/night-images.js";
import { NightImageError } from "portal/sessions/night-images.js";
import { NIGHT_IMAGE_MAX_BYTES } from "portal/sessions/night-images.js";
import { databaseDriver } from "portal/persistence/database.js";
import { recordBackendLog } from "../app-log.server.js";
import { entitlementProviderFor } from "./entitlement-provider.js";
import { v1Error, v1Json } from "./response.js";

// The photos and sketches of a night, on the process-owned driver every
// other v1 service shares, with the space's capabilities
// (`./entitlement-provider.js`). The bytes live in the capture store.
let shared = null;
let configurationKey = null;

export async function nightImageService() {
  const databasePath = process.env.ASTRO_PORTAL_DATABASE_PATH || null;
  const databaseUrl = process.env.ASTRO_PORTAL_DATABASE_URL || null;
  if (!databasePath && !databaseUrl) return null;
  const nextKey = databaseUrl
    ? `postgres:${databaseUrl}`
    : `sqlite:${databasePath}`;
  if (shared && configurationKey !== nextKey)
    throw new Error(
      "Night image database configuration cannot change during a process.",
    );
  if (shared) return shared;
  const driver = databaseDriver({
    ASTRO_PORTAL_DATABASE_PATH: databasePath,
    ASTRO_PORTAL_DATABASE_URL: databaseUrl,
  });
  shared = await createNightImageService({
    driver,
    dialect: databaseUrl ? "postgres" : "sqlite",
    entitlementProvider: entitlementProviderFor(driver),
    log: (level, event, message, context) =>
      recordBackendLog({ level, event, message, context }),
  });
  configurationKey = nextKey;
  return shared;
}

export async function requireNightImageService() {
  const service = await nightImageService();
  if (service) return service;
  throw Object.assign(new Error("Session storage is unavailable."), {
    code: "observation_session_storage_unavailable",
    status: 503,
  });
}

/** The v1 error envelope of a refusal of the night's images. */
export function nightImageFailure(error) {
  if (error instanceof NightImageError)
    return v1Json(error.body, { status: error.status });
  if (error?.body && Number.isInteger(error?.status))
    return v1Json(error.body, { status: error.status });
  return v1Error(error, {
    code: "observation_session_storage_unavailable",
    message: "Session storage is unavailable.",
    status: 503,
  });
}

/**
 * The body of a request read at most `NIGHT_IMAGE_MAX_BYTES` plus the room
 * of the form around the file; a longer one stops being read and is
 * `413 file_too_large`, whatever its `Content-Length` said.
 */
export async function readCappedBody(request) {
  const ceiling = NIGHT_IMAGE_MAX_BYTES + 64 * 1024;
  const declared = Number(request.headers.get("content-length"));
  const tooLarge = () =>
    new NightImageError("file_too_large", "This image is larger than 10 MB.", {
      status: 413,
      limit: NIGHT_IMAGE_MAX_BYTES,
    });
  if (Number.isFinite(declared) && declared > ceiling) throw tooLarge();
  if (!request.body)
    throw new NightImageError(
      "invalid_request",
      "A multipart body is required.",
    );
  const chunks = [];
  let total = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > ceiling) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * The two parts of an image's upload (`multipart/form-data`): `metadata` (a
 * JSON object) and `file` (the bytes). Answers `{ metadata, bytes }`.
 */
export async function readImageUpload(request) {
  const type = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\b/i.test(type))
    throw new NightImageError(
      "invalid_request",
      "A multipart/form-data body with a metadata part and a file part is required.",
    );
  const body = await readCappedBody(request);
  let form;
  try {
    form = await new Response(body, {
      headers: { "content-type": type },
    }).formData();
  } catch {
    throw new NightImageError(
      "invalid_request",
      "The multipart body is malformed.",
    );
  }
  const text = form.get("metadata");
  const file = form.get("file");
  if (typeof text !== "string" || !file || typeof file === "string")
    throw new NightImageError(
      "invalid_request",
      "The metadata part and the file part are both required.",
    );
  let metadata;
  try {
    metadata = JSON.parse(text);
  } catch {
    throw new NightImageError("invalid_request", "metadata is not JSON.");
  }
  return { metadata, bytes: Buffer.from(await file.arrayBuffer()) };
}
