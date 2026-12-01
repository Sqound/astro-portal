/**
 * Asks this very service, once it is ready, for the first page of the
 * catalogue index the offline pack downloads (`GET /api/v1/target-index`, at
 * the pack's own URL template), so that the ranked pool every page of the pack
 * is cut from — in every language — is read before the first phone asks. A
 * phone downloading the pack right after a rollout or a wake-up asks for all
 * its pages at once; without this, the first of them reads the whole catalogue
 * while the others wait for it.
 *
 * Like the other warm-ups it is a request to the route itself, not a call to
 * the module: a custom server and the Next.js bundle of a route do not share
 * module state, and only the route's own copy keeps the pool. One request,
 * before ready and within the warm-up's budget (`start.js`; after ready when
 * the budget left it unbegun): it takes no more of the database's connections
 * than any one request does. Nothing here ever throws or keeps the process
 * alive.
 */

/** The page asked for: the offline pack's first, in [locale]. */
export function targetIndexWarmUpPath(locale = "en") {
  return `/api/v1/target-index?locale=${encodeURIComponent(locale)}&sort=designation&limit=1000&offset=0`;
}

/**
 * Returns `{ status, durationMs }` of the answer, or `{ status: null,
 * durationMs, error }` when the service could not be reached.
 */
export async function warmTargetIndex({
  origin,
  locale = "en",
  fetchImplementation = globalThis.fetch,
  timeoutMs = 120_000,
  // Added to the request (the start's own: `warmUpHeader` in
  // startup-warm-up.js).
  headers = {},
  log = () => {},
} = {}) {
  const path = targetIndexWarmUpPath(locale);
  const started = performance.now();
  try {
    const response = await fetchImplementation(new URL(path, origin), {
      headers: { Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The body is of no use here; free the socket.
    await response.body?.cancel?.().catch(() => {});
    const durationMs = Math.round(performance.now() - started);
    log(
      "warm-up.target-index",
      `The offline pack's first index page answered ${response.status} in ${durationMs} ms.`,
    );
    return { status: response.status, durationMs };
  } catch (error) {
    const durationMs = Math.round(performance.now() - started);
    log("warm-up.target-index-unreachable", error?.message || String(error));
    return { status: null, durationMs, error };
  }
}
