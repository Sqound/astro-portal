// Nominatim, the public OpenStreetMap geocoder, the second stage of the
// address search: used only when Photon failed.
//
// Its usage policy (https://operations.osmfoundation.org/policies/nominatim/,
// read 20 November 2026) is followed to the letter: one request per second at
// most and never two at a time (see the gate built in geocoder-chain.js), an
// identifying User-Agent, results cached, no autocomplete (a search is only
// ever sent when the person validates it) and no bulk or grid queries. The
// service can be switched off, or pointed elsewhere, with environment
// variables and no code change.
import {
  ProviderError,
  fetchProviderJson,
  placeLabel,
} from "./geocoder-http.js";

export const NOMINATIM_DEFAULT_URL = "https://nominatim.openstreetmap.org/";
// The policy's absolute maximum is one request per second: never below it.
export const NOMINATIM_SPACING_MS = 1100;

const OFF = /^(disabled|off|none|false|0)$/i;

/** Whether the second stage is switched on (`ASTRO_PORTAL_GEOCODER_FALLBACK`). */
export function nominatimEnabled(env) {
  return !OFF.test(String(env.ASTRO_PORTAL_GEOCODER_FALLBACK ?? "").trim());
}

function nominatimUrl(env, path, parameters) {
  const base = env.ASTRO_PORTAL_GEOCODER_FALLBACK_URL || NOMINATIM_DEFAULT_URL;
  const url = new URL(path, base.endsWith("/") ? base : base + "/");
  url.search = new URLSearchParams(parameters).toString();
  return url;
}

/** The languages asked for: the reader's, then the bare language. */
export function nominatimLanguages(locale) {
  const tag = String(locale ?? "").trim() || "en";
  const base = tag.split("-")[0];
  return base === tag ? tag : `${tag},${base}`;
}

function candidateOf(item) {
  const address = item?.address || {};
  const street = [address.house_number, address.road].filter(Boolean).join(" ");
  return {
    latitude: Number(item?.lat),
    longitude: Number(item?.lon),
    name: placeLabel([
      item?.name,
      street,
      address.city ||
        address.town ||
        address.village ||
        address.hamlet ||
        address.municipality ||
        address.suburb,
      address.state,
      address.country,
    ]),
  };
}

/** `GET search`: a free-text search, asked on validation only. */
export async function nominatimSearch(
  env,
  { q, locale, limit },
  { timeoutMs },
) {
  const payload = await fetchProviderJson(
    nominatimUrl(env, "search", {
      format: "jsonv2",
      q,
      limit: String(limit),
      addressdetails: "1",
      "accept-language": nominatimLanguages(locale),
    }),
    { timeoutMs },
  );
  if (!Array.isArray(payload)) throw new ProviderError("invalid_response");
  return { candidates: payload.map(candidateOf) };
}

/**
 * `GET reverse` at city-district scale (`zoom=14`). The position is rounded
 * to three decimals (about 110 m) first: that is all this scale uses, and
 * the public service is not given a person's exact position.
 */
export async function nominatimReverse(
  env,
  { latitude, longitude, locale },
  { timeoutMs },
) {
  const payload = await fetchProviderJson(
    nominatimUrl(env, "reverse", {
      format: "jsonv2",
      lat: latitude.toFixed(3),
      lon: longitude.toFixed(3),
      zoom: "14",
      addressdetails: "1",
      "accept-language": nominatimLanguages(locale),
    }),
    { timeoutMs },
  );
  if (!payload || typeof payload !== "object")
    throw new ProviderError("invalid_response");
  // "Unable to geocode" is an answer (nothing there), not a failure.
  if (payload.error) return { candidates: [] };
  return { candidates: [candidateOf(payload)] };
}
