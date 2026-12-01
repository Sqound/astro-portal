import {
  parseSkyCutoutRequest,
  skyCutoutFieldBounds,
  skyCutoutService,
  skyCutoutSizeBounds,
} from "portal/sky-cutout/service.js";
import { skyTileMirrorEnabled } from "portal/sky-tiles/mirror.js";
import { v1Error } from "../../../../lib/v1/response.js";

// `GET /api/v1/sky-cutout?survey=&ra=&dec=&fov=` (degrees), with
// `width`/`height` (or `size`), `projection`, `rotation` and `format` if
// wanted: the cutout the clients used to ask hips2fits of the CDS,
// cut by the portal from its own tile mirror (`portal/sky-cutout/service.js`)
// with the tiles' own pixels. `survey` is `dss-colour` (the default),
// `dss2-red` or `cta-fram-colour`; `fov` is the sky from edge to edge;
// `width` and `height` are its sides in pixels (640 by default; `size` for
// a square), the field measured across the width; `projection` is `TAN` (the default) or `STG`;
// `rotation` turns the picture's top edge that many degrees east of north;
// `format` is `jpg` (the default) or `png`.
//
// A complete cutout is immutable; a partial one (a tile the mirror could not
// have) is served for a minute; a survey that fell back on another for five
// minutes, and counted apart (`X-Astro-Answer: fallback`); none at all
// answers 503 `sky_cutout_unavailable` with `Retry-After`, an answer still
// being cut after the deadline 503 `sky_cutout_pending` — and so does one
// the service has no room to cut now (its gate of heavy work is full,
// `portal/heavy-work/gate.js`), with the gate's own `Retry-After`. `X-Sky-Cutout-Survey`
// names the survey actually served (`dss2-red` and `cta-fram-colour` fall
// back on `dss-colour` when none of their tiles comes). The mirror's lever
// (`ASTRO_PORTAL_SKY_TILE_MIRROR=off`) turns this off too. No device
// authentication: like the tiles, nothing here is personal.

const immutable = "public, max-age=31536000, immutable";
const partial = "private, max-age=60";
// A fallback is served briefly: the survey asked for may come back.
const substituted = "private, max-age=300";

const problems = {
  survey: "survey must be dss-colour, dss2-red or cta-fram-colour.",
  ra: "ra must be a number of degrees from 0 to 360.",
  dec: "dec must be a number of degrees from -90 to 90.",
  projection: "projection must be TAN or STG.",
  fov: `fov must be a number of degrees from ${skyCutoutFieldBounds.tan.minimum} to ${skyCutoutFieldBounds.tan.maximum} (TAN) or ${skyCutoutFieldBounds.stg.maximum} (STG).`,
  size: `width and height must be whole numbers of pixels, from ${skyCutoutSizeBounds.minimum} to ${skyCutoutSizeBounds.maximum}.`,
  rotation: "rotation must be a number of degrees.",
  format: "format must be jpg or png.",
};

function failure(status, code, message, headers = {}) {
  const response = v1Error(Object.assign(new Error(message), { code, status }));
  for (const [name, value] of Object.entries(headers))
    response.headers.set(name, value);
  return response;
}

// The sides asked for: `width` and `height` (hips2fits's names), `size` for
// a square; `undefined` for the default.
function sidesOf(query) {
  const read = (name) => {
    const value = query.get(name);
    return value === null || value.trim() === "" ? undefined : Number(value);
  };
  const size = read("size");
  const width = read("width") ?? size;
  return { width, height: read("height") ?? width };
}

export async function GET(request) {
  if (!skyTileMirrorEnabled())
    return failure(
      404,
      "sky_cutout_disabled",
      "Sky cutouts are disabled on this portal.",
    );
  const query = new URL(request.url).searchParams;
  const parsed = parseSkyCutoutRequest({
    surveyId: query.get("survey") ?? "dss-colour",
    raDegrees: query.get("ra"),
    decDegrees: query.get("dec"),
    fov: query.get("fov"),
    size: sidesOf(query).width,
    height: sidesOf(query).height,
    projection: query.get("projection"),
    rotationDegrees: query.get("rotation"),
    format: query.get("format"),
  });
  if (!parsed.request)
    return failure(400, "sky_cutout_request_invalid", problems[parsed.problem]);
  const cutout = parsed.request;
  let result;
  try {
    result = await skyCutoutService().ensure(cutout, {
      signal: request.signal,
    });
  } catch {
    result = { status: "unavailable", retryAfterSeconds: 60 };
  }
  if (result.status === "pending")
    return failure(
      503,
      "sky_cutout_pending",
      "The cutout is still being cut from the survey's tiles; ask again.",
      { "Retry-After": String(Math.max(1, result.retryAfterSeconds || 30)) },
    );
  if (result.status !== "ready")
    return failure(
      503,
      "sky_cutout_unavailable",
      "No tile of the survey could be had for this field.",
      { "Retry-After": String(Math.max(1, result.retryAfterSeconds || 60)) },
    );
  const cacheControl = !result.complete
    ? partial
    : result.fallback
      ? substituted
      : immutable;
  const headers = {
    "Cache-Control": cacheControl,
    ETag: result.etag,
    "X-Sky-Cutout-Survey": result.surveyId,
    "X-Sky-Cutout-Complete": String(result.complete),
    "X-Sky-Cutout-Size":
      cutout.height === cutout.size
        ? String(cutout.size)
        : `${cutout.size}x${cutout.height}`,
    ...(result.fallback ? { "X-Astro-Answer": "fallback" } : {}),
  };
  if (request.headers.get("if-none-match") === result.etag)
    return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : result.bytes, {
    headers: {
      ...headers,
      "Content-Type": cutout.format === "png" ? "image/png" : "image/jpeg",
      "Content-Length": String(result.bytes.length),
    },
  });
}

export const HEAD = GET;
