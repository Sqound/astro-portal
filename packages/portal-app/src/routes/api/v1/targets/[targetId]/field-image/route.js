import { eyepieceViewConstants } from "planner/eyepiece-view.js";
import {
  targetFieldImageService,
  targetFieldImagesEnabled,
} from "portal/target-field-image/service.js";
import { v1Error } from "../../../../../../lib/v1/response.js";
import { targetKnowledgeFor } from "../../../../../../lib/target-library.server.js";

// The field image of a target (EYEPIECE-FIELD-01): the survey around it at
// an eyepiece's true field, cut, processed and kept by the portal
// (`portal/target-field-image/service.js`), served immutable. `fov` is one
// of the fields the shared rule asks for (`fieldImage.fieldsDegrees` of
// `eyepiece-view-constants.json`), nothing else: the cache stays bounded and
// shared. No device authentication: like the thumbnails, nothing here is
// personal. An image nobody could cut answers 503 and the application keeps
// the target's thumbnail.
//
// `fallback=allowed`: the client takes an image it must not keep when the
// survey's complete cut cannot be had: our own cut with a tile missing
// (`X-Astro-Answer: partial`), or the service's last recourse (the red
// plates cut by SkyView, `X-Astro-Answer: fallback`). Such an answer is
// never immutable: it carries a JPEG comment
// (`targetFieldImageFallbackMarker`) for a client that caches by address,
// and lives an hour in a shared cache. Without the parameter (the
// applications published before it), nothing changes.

const targetIdPattern = /^[a-z0-9][a-z0-9 .:_-]{0,199}$/i;
const immutable = "public, max-age=31536000, immutable";
const fallbackCacheControl = "public, max-age=3600";
const fields = new Map(
  eyepieceViewConstants.fieldImage.fieldsDegrees.map((field) => [
    String(field),
    field,
  ]),
);

function failure(status, code, message, headers = {}) {
  const response = v1Error(Object.assign(new Error(message), { code, status }));
  for (const [name, value] of Object.entries(headers))
    response.headers.set(name, value);
  return response;
}

/** The target's direction in degrees, or `null`. */
export function targetFieldImageDirection(knowledge) {
  const ra = Number(knowledge?.coordinate?.ra);
  const dec = Number(knowledge?.coordinate?.dec);
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) return null;
  if (Math.abs(dec) > 90) return null;
  const degrees = knowledge.coordinateUnit === "degrees" ? ra : ra * 15;
  const wrapped = degrees % 360;
  return { raDegrees: wrapped < 0 ? wrapped + 360 : wrapped, decDegrees: dec };
}

export async function GET(request, { params }) {
  if (!targetFieldImagesEnabled())
    return failure(
      404,
      "target_field_image_disabled",
      "Field images are disabled on this portal.",
    );
  const { targetId } = await params;
  // Every failure is a v1 error (`no-store`), never an exception: the edge
  // keeps this route's answers as they say (deploy/cloudflare/front.json),
  // and an unhandled one carries no `Cache-Control` at all.
  let id;
  try {
    id = decodeURIComponent(targetId || "").trim();
  } catch {
    return failure(404, "target_not_found", "Target was not found.");
  }
  const query = new URL(request.url).searchParams;
  const field = fields.get(query.get("fov") ?? "");
  const allowFallback = query.get("fallback") === "allowed";
  if (!targetIdPattern.test(id))
    return failure(404, "target_not_found", "Target was not found.");
  if (field === undefined)
    return failure(
      400,
      "target_field_image_field_invalid",
      "The field must be one of the fields the eyepiece view asks for.",
    );
  let knowledge;
  try {
    knowledge = await targetKnowledgeFor({ id }, "en");
  } catch {
    return failure(
      503,
      "target_library_unavailable",
      "The target library is unavailable.",
      { "Retry-After": "60" },
    );
  }
  const direction =
    knowledge && knowledge.catalogue !== "Système solaire"
      ? targetFieldImageDirection(knowledge)
      : null;
  if (!direction)
    return failure(404, "target_not_found", "Target was not found.");

  let result;
  try {
    result = await targetFieldImageService().ensure({
      targetId: knowledge.id || id,
      ...direction,
      fieldDegrees: field,
      allowFallback,
    });
  } catch {
    result = { status: "unavailable", retryAfterSeconds: 60 };
  }
  if (result.status !== "ready")
    return failure(
      503,
      "target_field_image_unavailable",
      "The survey could not be reached for this field.",
      { "Retry-After": String(result.retryAfterSeconds || 60) },
    );
  const fallback = result.source === "fallback" || result.source === "partial";
  const kept = {
    ETag: result.etag,
    "Cache-Control": fallback ? fallbackCacheControl : immutable,
    ...(fallback ? { "X-Astro-Answer": result.source } : {}),
  };
  if (request.headers.get("if-none-match") === result.etag)
    return new Response(null, { status: 304, headers: kept });
  return new Response(request.method === "HEAD" ? null : result.bytes, {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(result.bytes.length),
      ...kept,
    },
  });
}

export const HEAD = GET;
