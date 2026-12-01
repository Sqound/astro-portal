import {
  skyCutoutAddress,
  skyTilesSurveyPath,
} from "portal/sky-cutout/address.js";

// Every survey is read from the portal's own tile mirror
// (`GET /api/v1/sky-tiles/{survey}`), never from the CDS: the mirror relays
// the CDS when it answers and its other public mirrors when it does not
// (docs/SKY_TILES_MIRROR.md).

// CTA-FRAM is a colour all-sky survey (PNG HiPS), so it gives the wide-field
// orientation view a continuous photographic backdrop.
export const widePlannerSurveyId = "cta-fram-colour";
export const widePlannerSurveyUrl = skyTilesSurveyPath(widePlannerSurveyId);

// DSS colour has far finer tiles, which remain sharp for a telescope-scale
// view but do not form a useful all-sky image at 120°. It is also the wide
// view's stand-in while CTA-FRAM cannot be had (its only source, the CDS,
// silent, and its tiles not yet deposited in the mirror).
export const detailedPhotographicSurveyId = "dss-colour";
export const detailedPhotographicSurveyUrl = skyTilesSurveyPath(
  detailedPhotographicSurveyId,
);

// The DSS2 red plate survey is monochrome. It keeps the same detailed HiPS
// navigation while offering a much closer visual-observation impression than
// the false-colour composition.
export const detailedVisualSurveyId = "dss2-red";
export const detailedVisualSurveyUrl = skyTilesSurveyPath(
  detailedVisualSurveyId,
);

// `wideAvailable` false: CTA-FRAM cannot be had, the DSS colour's wide
// orders stand in for it (`wideSurveyAvailable`).
export function plannerSurveyUrl({
  detailed = false,
  visualMode = false,
  wideAvailable = true,
} = {}) {
  if (!detailed)
    return wideAvailable ? widePlannerSurveyUrl : detailedPhotographicSurveyUrl;
  return visualMode ? detailedVisualSurveyUrl : detailedPhotographicSurveyUrl;
}

const wideSurveyProbeTimeoutMs = 4000;
let wideSurveyProbe = null;
let wideSurveyKnown = null;

// Whether the portal can serve CTA-FRAM's tiles: its `properties` answers
// once the CDS answers or its tiles are deposited in the mirror. Asked once
// per page; `false` after `wideSurveyProbeTimeoutMs` without an answer.
export function wideSurveyAvailable({ fetchImpl = globalThis.fetch } = {}) {
  if (!wideSurveyProbe) {
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const timer = setTimeout(
      () => controller?.abort(),
      wideSurveyProbeTimeoutMs,
    );
    wideSurveyProbe = Promise.resolve()
      .then(() =>
        fetchImpl(`${widePlannerSurveyUrl}/properties`, {
          signal: controller?.signal,
        }),
      )
      .then((response) => Boolean(response?.ok))
      .catch(() => false)
      .then((available) => {
        clearTimeout(timer);
        wideSurveyKnown = available;
        return available;
      });
  }
  return wideSurveyProbe;
}

// `wideSurveyAvailable`'s answer once it is known, `null` before.
export function knownWideSurveyAvailability() {
  return wideSurveyKnown;
}

// Test seam: forget the page's answer.
export function resetWideSurveyAvailability() {
  wideSurveyProbe = null;
  wideSurveyKnown = null;
}

// Where each survey is credited (the map's credit line links there).
export const plannerSurveyCreditUrl = Object.freeze({
  [widePlannerSurveyId]: "https://pc048b.fzu.cz/archive/",
  [detailedPhotographicSurveyId]: "https://archive.stsci.edu/dss/",
  [detailedVisualSurveyId]: "https://archive.stsci.edu/dss/",
});

export function framingSurveyId({ visualMode = false } = {}) {
  return visualMode ? "CDS/P/DSS2/red" : "CDS/P/DSS2/color";
}

// The detailed survey has far finer tiles than the all-sky orientation layer,
// so it is only loaded after the user has meaningfully zoomed into the sky.
export const detailedSurveyFovDegrees = 18;

export function detailedSurveyVisibleAtZoom(zoomDegrees) {
  return zoomDegrees <= detailedSurveyFovDegrees;
}

// The saved framing's preview image, generated once at creation time from the
// survey active in the current observation mode. Extracted from
// `framingPreviewUrl` (`components/PlannerNightSkyMap.js`).
//
// It is the sky under the frame and nothing more (the preview never carries the
// editor's red frame): a survey cutout, never a capture of the map, so no
// frame, panel grid, target or reticle can be inside it.
//
// It covers exactly the field, with no margin around it where a frame could
// be guessed: the smallest square centred on the framing that holds the frame
// -- `field`, the whole surface for a mosaic -- turned by `angleDegrees`
// (N.I.N.A.'s position angle, north towards east; the bounding box is the same
// whichever way the frame turns, and no rotation is asked of the service). A
// square, because the cutout measures `fov` along one side of the picture and
// a picture as wide as it is tall leaves no doubt which one; the card crops it
// to the field's own proportions (`framingPreviewView`, `framings.js`). The
// picture is the portal's own cutout (`GET /api/v1/sky-cutout`), written
// without a host: a framing saved before carries a hips2fits address of the
// CDS instead, read through `legacySkyCutoutAddress`.
export function framingPreviewUrl(
  center,
  field,
  visualMode = false,
  angleDegrees = 0,
) {
  const width = Number(field?.width);
  const height = Number(field?.height);
  if (
    !Number.isFinite(Number(center?.ra)) ||
    !Number.isFinite(Number(center?.dec)) ||
    !(width > 0) ||
    !(height > 0)
  )
    return null;
  const angle = Number(angleDegrees);
  const turn = ((Number.isFinite(angle) ? angle : 0) * Math.PI) / 180;
  const across = Math.abs(Math.cos(turn));
  const down = Math.abs(Math.sin(turn));
  // The frame's bounding box once turned: the picture has to hold all of it.
  const boundsWidth = width * across + height * down;
  const boundsHeight = width * down + height * across;
  return skyCutoutAddress({
    survey: visualMode ? detailedVisualSurveyId : detailedPhotographicSurveyId,
    ra: Number(center.ra).toFixed(6),
    dec: Number(center.dec).toFixed(6),
    fov: Math.max(boundsWidth, boundsHeight).toFixed(3),
    size: "640",
  });
}
