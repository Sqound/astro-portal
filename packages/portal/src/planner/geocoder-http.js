// What every HTTP geocoding provider shares: the identification the providers'
// usage policies ask for, and one fetch that fails in a few well-known ways
// and never carries the request text into an error message.

/** The identification sent with every provider request. */
export const GEOCODER_USER_AGENT =
  "Astro-Portal/1.0 (+https://github.com/sqound/astro-portal)";

/** A provider that did not give a usable answer. `kind` says why, in words
 * that hold no part of the request (the text typed, a position). */
export class ProviderError extends Error {
  /** @param {"timeout"|"http_5xx"|"http_429"|"http_4xx"|"network"|"invalid_response"} kind */
  constructor(kind) {
    super("The geocoding provider did not answer.");
    this.name = "ProviderError";
    this.kind = kind;
  }
  /** Whether it says something about the provider's health (a 400 that our
   * own request earned does not). */
  get countsAgainstProvider() {
    return this.kind !== "http_4xx";
  }
}

/**
 * GET `url` and read the JSON body, within `timeoutMs`. Every failure is a
 * `ProviderError`: the original error (whose message can quote the URL, and
 * so the text typed) is dropped.
 */
export async function fetchProviderJson(url, { timeoutMs, headers = {} }) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        "User-Agent": GEOCODER_USER_AGENT,
        accept: "application/json",
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ProviderError(
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "timeout"
        : "network",
    );
  }
  if (!response.ok)
    throw new ProviderError(
      response.status >= 500
        ? "http_5xx"
        : response.status === 429
          ? "http_429"
          : "http_4xx",
    );
  try {
    return await response.json();
  } catch (error) {
    throw new ProviderError(
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "timeout"
        : "invalid_response",
    );
  }
}

/** The comma-joined label of a place: its parts without the empty ones and
 * the repeated ones, in order. */
export function placeLabel(parts) {
  return [...new Set(parts.filter(Boolean))].join(", ");
}
