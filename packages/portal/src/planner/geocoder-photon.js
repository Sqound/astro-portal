// Photon (https://photon.komoot.io/), the first stage of the address search.
import { fetchProviderJson, placeLabel } from "./geocoder-http.js";

export const PHOTON_DEFAULT_URL = "https://photon.komoot.io/";
export const PHOTON_SPACING_MS = 1100;

function photonUrl(env, path, parameters) {
  const base = env.ASTRO_PORTAL_GEOCODER_URL || PHOTON_DEFAULT_URL;
  const url = new URL(path, base.endsWith("/") ? base : base + "/");
  url.search = new URLSearchParams(parameters).toString();
  return url;
}

/** The places of a Photon answer: `{ latitude, longitude, name }`. */
export function photonCandidates(payload) {
  return (payload?.features || []).map((feature) => {
    const [longitude, latitude] = feature.geometry?.coordinates || [];
    const p = feature.properties || {};
    const street = [p.housenumber, p.street].filter(Boolean).join(" ");
    return {
      latitude,
      longitude,
      name: placeLabel([
        p.name,
        street,
        p.city || p.district,
        p.state,
        p.country,
      ]),
    };
  });
}

/** `parameters` are Photon's own (`q`, `limit`, `lang`, or `lat`/`lon`). */
export async function photonRequest(env, path, parameters, { timeoutMs }) {
  const payload = await fetchProviderJson(photonUrl(env, path, parameters), {
    timeoutMs,
  });
  return { candidates: photonCandidates(payload) };
}
