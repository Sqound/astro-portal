/**
 * The addresses the clients write for the portal's own sky pictures: the
 * cutouts (`GET /api/v1/sky-cutout`, `./service.js`) and the mirrored tile
 * surveys (`GET /api/v1/sky-tiles/{survey}`). Written as a path without a
 * host: the web asks its own origin, the app the service it is configured
 * for (hosted or private). Pure, for the browser as for the server.
 *
 * A framing saved before 2026-11-16 carries a hips2fits address of the CDS
 * (`https://alasky.cds.unistra.fr/hips-image-services/hips2fits?hips=…`):
 * `legacySkyCutoutAddress` turns it into this route's address with the same
 * parameters, so the picture is asked of the portal and never of the CDS.
 */

/** The cutouts' route. */
export const skyCutoutPath = "/api/v1/sky-cutout";

/** The mirrored tile surveys' route. */
export const skyTilesPath = "/api/v1/sky-tiles";

/** A mirrored survey's root, as a HiPS client wants it (no trailing slash). */
export function skyTilesSurveyPath(surveyId) {
  return `${skyTilesPath}/${surveyId}`;
}

/**
 * The address of a cutout (a square unless `height` is given). The values are written as given (the
 * callers round them), in a fixed order, so the same picture always has the
 * same address and therefore the same cache entry.
 */
export function skyCutoutAddress({
  survey,
  ra,
  dec,
  fov,
  size = "640",
  height = size,
  projection = "TAN",
  format = "jpg",
}) {
  const parameters = new URLSearchParams({
    survey,
    ra: String(ra),
    dec: String(dec),
    fov: String(fov),
    width: String(size),
    height: String(height),
    projection,
    format,
  });
  return `${skyCutoutPath}?${parameters}`;
}

/** Whether `host` is one of the CDS's (Strasbourg). */
export function isCdsHost(host) {
  const name = String(host || "").toLowerCase();
  return (
    name === "cds.unistra.fr" ||
    name.endsWith(".cds.unistra.fr") ||
    name === "u-strasbg.fr" ||
    name.endsWith(".u-strasbg.fr")
  );
}

// The surveys hips2fits was asked for, by their HiPS identifier or by the
// root of the CDS's copy (with or without its trailing slash).
const legacySurveys = new Map([
  ["CDS/P/DSS2/color", "dss-colour"],
  ["CDS/P/DSS2/red", "dss2-red"],
  ["fzu.cz/P/CTA-FRAM/survey/color", "cta-fram-colour"],
  ["DSS/DSSColor", "dss-colour"],
  ["DSS/DSS2Merged", "dss2-red"],
  ["fzu.cz/fzu.cz_P_CTA-FRAM_survey_color", "cta-fram-colour"],
]);

function legacySurveyOf(hips) {
  const value = String(hips || "").trim();
  if (legacySurveys.has(value)) return legacySurveys.get(value);
  try {
    const root = new URL(value);
    if (!isCdsHost(root.hostname)) return null;
    const path = root.pathname.replace(/^\/+|\/+$/g, "");
    return legacySurveys.get(path) ?? null;
  } catch {
    return null;
  }
}

/**
 * The portal's address for `address`: a hips2fits address of the CDS
 * becomes this route's, with the same centre, field, size, projection and
 * format; any other address of the CDS (a tile root, an unknown survey, a
 * rotation) is `null`, never to be asked; anything else is returned as it
 * is.
 */
export function legacySkyCutoutAddress(address) {
  if (typeof address !== "string" || !address) return address;
  let url;
  try {
    url = new URL(address);
  } catch {
    return address;
  }
  if (!isCdsHost(url.hostname)) return address;
  if (!url.pathname.endsWith("/hips2fits")) return null;
  const query = url.searchParams;
  const survey = legacySurveyOf(query.get("hips"));
  const width = query.get("width") ?? "640";
  const height = query.get("height") ?? width;
  const rotation = Number(query.get("rotation_angle") ?? 0);
  if (
    !survey ||
    !query.get("ra") ||
    !query.get("dec") ||
    !query.get("fov") ||
    rotation !== 0
  )
    return null;
  return skyCutoutAddress({
    survey,
    ra: query.get("ra"),
    dec: query.get("dec"),
    fov: query.get("fov"),
    size: width,
    height,
    projection: query.get("projection") ?? "TAN",
    format: query.get("format") ?? "jpg",
  });
}
