// The last stage of the address search: the reduced GeoNames gazetteer
// (../places/place-names.js), read from disk with no network. It knows towns
// and villages, not streets: a search finds the place by name, a position is
// given the name of the nearest one. A missing or unreadable file means the
// stage is simply not there.
import { statSync } from "node:fs";
import { join, resolve } from "node:path";

import { openPlaceNames, placeNamesFileName } from "../places/place-names.js";
import { placeLabel } from "./geocoder-http.js";

// A position farther than this from every known place is left unnamed rather
// than called after a town in another valley.
export const OFFLINE_REVERSE_MAX_KILOMETRES = 30;

const OFF = /^(disabled|off|none|false|0)$/i;

/** Where the file is: `ASTRO_PORTAL_PLACE_NAMES_DB`, else the static data's
 * `place-names/` folder (resolved like the other static data). */
export function placeNamesPath(env = process.env) {
  if (env.ASTRO_PORTAL_PLACE_NAMES_DB)
    return resolve(env.ASTRO_PORTAL_PLACE_NAMES_DB);
  const serviceDirectory = resolve(
    env.ASTRO_PORTAL_SERVICE_DIR || process.cwd(),
  );
  const runtimeDirectory = resolve(
    env.ASTRO_PORTAL_RUNTIME_DIR || join(serviceDirectory, ".astro-portal"),
  );
  const staticDataDirectory = resolve(
    env.ASTRO_PORTAL_STATIC_DATA_DIR ||
      join(runtimeDirectory, "..", "static-data"),
  );
  return join(staticDataDirectory, "place-names", placeNamesFileName);
}

let opened = null; // { path, size, mtimeMs, handle }

function closeOpened() {
  try {
    opened?.handle.close();
  } catch {
    // Already closed.
  }
  opened = null;
}

/** The open gazetteer, or `null` (stage off, file absent or not a gazetteer).
 * A replaced file is reopened. Never throws. */
function gazetteer(env) {
  if (OFF.test(String(env.ASTRO_PORTAL_PLACE_NAMES ?? "").trim())) return null;
  const path = placeNamesPath(env);
  let info;
  try {
    info = statSync(path);
  } catch {
    closeOpened();
    return null;
  }
  if (
    opened &&
    opened.path === path &&
    opened.size === info.size &&
    opened.mtimeMs === info.mtimeMs
  )
    return opened.handle;
  closeOpened();
  try {
    opened = {
      path,
      size: info.size,
      mtimeMs: info.mtimeMs,
      handle: openPlaceNames(path),
    };
    return opened.handle;
  } catch {
    return null;
  }
}

/** Test seam: forget the open file. */
export function resetOfflineGeocoder() {
  closeOpened();
}

export function offlineAvailable(env = process.env) {
  return gazetteer(env) !== null;
}

function countryName(code, locale) {
  try {
    return (
      new Intl.DisplayNames([String(locale || "en")], { type: "region" }).of(
        code,
      ) || code
    );
  } catch {
    return code;
  }
}

function candidateOf(place, locale) {
  return {
    latitude: place.latitude,
    longitude: place.longitude,
    name: placeLabel([
      place.name,
      place.region,
      countryName(place.country, locale),
    ]),
  };
}

export function offlineSearch(env, { q, locale, limit }) {
  const handle = gazetteer(env);
  if (!handle) return null;
  return {
    candidates: handle
      .search(q, locale, limit)
      .map((p) => candidateOf(p, locale)),
  };
}

export function offlineReverse(env, { latitude, longitude, locale }) {
  const handle = gazetteer(env);
  if (!handle) return null;
  const place = handle.nearest(
    latitude,
    longitude,
    locale,
    OFFLINE_REVERSE_MAX_KILOMETRES,
  );
  return place
    ? {
        candidates: [candidateOf(place, locale)],
        meta: { distanceKilometres: place.distanceKilometres },
      }
    : { candidates: [] };
}
