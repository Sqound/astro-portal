import { find } from "geo-tz/all";
import { distinctPlaceResults } from "./place-results.js";
import { geocoderLanguage } from "astro-contracts/locales";
import { placeCoordinates } from "./state.js";
import { createGeocoderChain } from "./geocoder-chain.js";
import { GEOCODER_USER_AGENT } from "./geocoder-http.js";
import { PHOTON_SPACING_MS, photonRequest } from "./geocoder-photon.js";
import {
  NOMINATIM_SPACING_MS,
  nominatimEnabled,
  nominatimReverse,
  nominatimSearch,
} from "./geocoder-nominatim.js";
import { offlineReverse, offlineSearch } from "./geocoder-offline.js";

const elevationCache = new Map();
export function timeZoneForCoordinates(value) {
  const coordinates = placeCoordinates(value);
  if (!coordinates) throw new Error("Invalid geographic coordinates.");
  const zones = find(coordinates.latitude, coordinates.longitude);
  if (!zones.length) throw new Error("No time zone found for this location.");
  return { ...coordinates, timeZone: zones[0], timeZones: zones };
}
export async function terrainElevationForCoordinates(value, request = fetch) {
  const coordinates = placeCoordinates(value);
  if (!coordinates) throw new Error("Invalid geographic coordinates.");
  const key = `${coordinates.latitude.toFixed(5)}:${coordinates.longitude.toFixed(5)}`;
  const cached = elevationCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const url = new URL(
    process.env.ASTRO_PORTAL_ELEVATION_URL ||
      "https://api.open-meteo.com/v1/elevation",
  );
  url.searchParams.set("latitude", String(coordinates.latitude));
  url.searchParams.set("longitude", String(coordinates.longitude));
  const response = await request(url, {
    headers: {
      "User-Agent": GEOCODER_USER_AGENT,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    throw new Error("Terrain elevation is temporarily unavailable.");
  const payload = await response.json();
  const elevation = Number(payload?.elevation?.[0]);
  if (!Number.isFinite(elevation))
    throw new Error("Terrain elevation response is invalid.");
  const result = String(Math.round(elevation));
  if (elevationCache.size > 500)
    elevationCache.delete(elevationCache.keys().next().value);
  elevationCache.set(key, {
    value: result,
    expires: Date.now() + 24 * 60 * 60 * 1000,
  });
  return result;
}
// A leading comma-separated segment that opens with a digit is the street
// line every geocoder stage builds from `[housenumber, street]`, never a
// place name.
const STREET_LINE = /^\d/;

/**
 * The place name to *suggest* for a resolved position, alongside the full
 * label the caller already gets in `name`/`locality`.
 *
 * Every geocoder stage flattens its components into one comma-joined label
 * (`[name, housenumber + street, city || district, state, country]`); a full
 * postal address is a poor default name for an observing site, so this stops
 * at the finest *place* level the label still carries — the named
 * feature/hamlet/neighbourhood/locality, never the street line before it.
 *
 * Deterministic and independent of the server's own locale: it only checks
 * whether the label's first segment opens with an ASCII digit (a house
 * number), never the language or script of the text itself — a Japanese
 * street line built the same way (`3 Chome-1 Shinjuku, …`) is recognised
 * exactly like a Latin-script one. The rule is pinned by the
 * `place-short-name` fixture — see
 * `packages/astro-contracts/fixtures/place-short-name.json`.
 */
export function suggestedPlaceName(label) {
  const source = String(label ?? "");
  const parts = source
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length < 2) return source.trim();
  return STREET_LINE.test(parts[0]) ? parts[1] : parts[0];
}

/**
 * The `lang` parameter of a place-name request for a reader of `locale`: the
 * registry's `geocoder` attribute (the languages the service accepts), else
 * none — the service then answers with the local name of each place, as it
 * does for Japanese.
 */
export function placeNameLanguageParameters(locale) {
  const language = geocoderLanguage(String(locale ?? ""));
  return language ? { lang: language } : {};
}

// What a search asks the geocoder for, and what it keeps once the duplicates
// are gone: the extra ones make up for those.
const SEARCH_ASKED = 10;
const SEARCH_KEPT = 6;

export { distinctPlaceResults };

const DEFAULT_TIMEOUT_MS = 3000;

/** How long one stage may take before the next one is tried
 * (`ASTRO_PORTAL_GEOCODER_TIMEOUT_MS`, three seconds, at most ten). */
function geocoderTimeoutMs(env) {
  const configured = Number(env.ASTRO_PORTAL_GEOCODER_TIMEOUT_MS);
  return Number.isFinite(configured) && configured >= 20
    ? Math.min(configured, 10000)
    : DEFAULT_TIMEOUT_MS;
}

const keyOfSearch = (operation, { q, locale }) =>
  `${operation}\u0000${q}\u0000${placeNameLanguageParameters(locale).lang ?? ""}`;

/**
 * The stages, best first. Photon, then the public OpenStreetMap Nominatim
 * (switch it off with `ASTRO_PORTAL_GEOCODER_FALLBACK=disabled`), then the
 * gazetteer on disk (towns and villages only; skipped when it is absent).
 */
const STAGES = [
  {
    id: "photon",
    enabled: () => true,
    gate: { spacingMs: PHOTON_SPACING_MS, serial: false },
    breaker: true,
    cacheKey: (operation, args) =>
      operation === "search"
        ? keyOfSearch(operation, args)
        : `${operation}\u0000${args.latitude}\u0000${args.longitude}\u0000${placeNameLanguageParameters(args.locale).lang ?? ""}`,
    call: (operation, args, env, timeoutMs) =>
      operation === "search"
        ? photonRequest(
            env,
            "api/",
            {
              q: args.q,
              limit: String(args.limit),
              ...placeNameLanguageParameters(args.locale),
            },
            { timeoutMs },
          )
        : photonRequest(
            env,
            "reverse",
            {
              lat: String(args.latitude),
              lon: String(args.longitude),
              limit: "1",
              ...placeNameLanguageParameters(args.locale),
            },
            { timeoutMs },
          ),
  },
  {
    id: "nominatim",
    enabled: nominatimEnabled,
    gate: { spacingMs: NOMINATIM_SPACING_MS, serial: true },
    breaker: true,
    cacheKey: (operation, args) =>
      operation === "search"
        ? `${operation}\u0000${args.q}\u0000${args.locale}`
        : `${operation}\u0000${args.latitude.toFixed(3)}\u0000${args.longitude.toFixed(3)}\u0000${args.locale}`,
    call: (operation, args, env, timeoutMs) =>
      operation === "search"
        ? nominatimSearch(env, args, { timeoutMs })
        : nominatimReverse(env, args, { timeoutMs }),
  },
  {
    id: "offline",
    enabled: () => true,
    call: (operation, args, env) =>
      operation === "search"
        ? offlineSearch(env, args)
        : offlineReverse(env, args),
  },
];

let runtime = {};
let chain = null;

function geocoder() {
  chain ??= createGeocoderChain({
    stages: STAGES,
    timeoutMs: geocoderTimeoutMs,
    ...runtime,
  });
  return chain;
}

/**
 * Test seam: a clock, a sleep and a log sink for the stages' gates, breakers
 * and caches, which start afresh. Call with no argument to go back to the
 * real ones.
 */
export function useGeocoderRuntimeForTests(options = {}) {
  runtime = options;
  chain = null;
}

/** How many answers each stage gave and why it failed otherwise: counters
 * only, never a text or a position. */
export function geocoderStatistics() {
  return geocoder().statistics();
}

/**
 * Turns what a stage found into the shape every client gets: the position's
 * time zone, the full label as `name` and `locality`, and the short name. A
 * place without a position or a time zone is left out.
 */
function completedPlaces(candidates) {
  const places = [];
  for (const candidate of candidates) {
    const { latitude, longitude, name } = candidate;
    if (!placeCoordinates({ latitude, longitude })) continue;
    let zoned;
    try {
      zoned = timeZoneForCoordinates({ latitude, longitude });
    } catch {
      continue;
    }
    places.push({
      ...zoned,
      name,
      locality: name,
      shortName: suggestedPlaceName(name),
    });
  }
  return places;
}

/**
 * Like `searchPlannerPlaces`, with the stage that answered
 * (`photon`, `nominatim` or `offline`) beside the results.
 */
export async function searchPlannerPlacesDetailed(query, locale = "en") {
  const q = String(query || "").trim();
  if (q.length < 2 || q.length > 240)
    throw new Error("Enter an address or place name (2–240 characters).");
  const answer = await geocoder().run("search", {
    q,
    locale,
    limit: SEARCH_ASKED,
  });
  return {
    results: distinctPlaceResults(completedPlaces(answer.candidates)).slice(
      0,
      SEARCH_KEPT,
    ),
    source: answer.source,
  };
}

export async function searchPlannerPlaces(query, locale = "en") {
  return (await searchPlannerPlacesDetailed(query, locale)).results;
}

/**
 * Like `resolvePlannerPlace`, with the stage that named the position
 * (`source`, `null` when nothing did) beside the place.
 */
export async function resolvePlannerPlaceDetailed(
  value,
  locale = "en",
  reverse = false,
) {
  const resolved = timeZoneForCoordinates(value);
  const suppliedElevation =
    value?.elevation !== undefined &&
    value?.elevation !== null &&
    String(value.elevation).trim() !== "" &&
    Number.isFinite(Number(value.elevation))
      ? String(Math.round(Number(value.elevation)))
      : null;
  let elevation = suppliedElevation;
  let elevationSource = suppliedElevation === null ? "open-meteo" : "provided";
  if (elevation === null) {
    try {
      elevation = await terrainElevationForCoordinates(resolved);
    } catch {
      elevation = "0";
      elevationSource = "unavailable";
    }
  }
  const geographic = { ...resolved, elevation, elevationSource };
  if (!reverse) return { place: geographic, source: null };
  try {
    const answer = await geocoder().run("reverse", {
      latitude: resolved.latitude,
      longitude: resolved.longitude,
      locale,
    });
    const [named] = completedPlaces(answer.candidates);
    return {
      place: { ...named, ...geographic },
      source: named ? answer.source : null,
    };
  } catch {
    // A geocoder outage must not prevent saving a precisely selected GPS point.
    return { place: geographic, source: null };
  }
}

export async function resolvePlannerPlace(
  value,
  locale = "en",
  reverse = false,
) {
  return (await resolvePlannerPlaceDetailed(value, locale, reverse)).place;
}
