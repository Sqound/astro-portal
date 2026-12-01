/**
 * Has this very service look, once it listens, for a sky-backdrop tier that
 * was being prepared when it stopped (`GET
 * /api/v1/offline-pack/sky-backdrop/tiers/{tier}/prepare`): reading a tier's
 * state makes the route's preparer take over what is asked for on the shared
 * disk when nobody prepares it any more (`portal/sky-tiles/prepare.js`,
 * `resume`). Without it a preparation interrupted by a restart waited for the
 * next phone to ask.
 *
 * A request to the route, not a call to the module: a custom server and the
 * Next.js bundle of a route do not share module state
 * (`warm-offline-pack.js`). Any tier does — the smallest is asked for; the
 * answer is not used. Nothing here throws or keeps the process alive.
 */
export async function resumeSkyBackdropPreparation({
  origin,
  fetchImplementation = globalThis.fetch,
  headers = {},
  tier = "essential",
} = {}) {
  const url = new URL(
    `/api/v1/offline-pack/sky-backdrop/tiers/${encodeURIComponent(tier)}/prepare`,
    origin,
  );
  try {
    const response = await fetchImplementation(url, {
      headers: { Accept: "application/json", ...headers },
    });
    let state = null;
    try {
      state = (await response.json())?.state ?? null;
    } catch {
      // Not a state document (an older route, a disabled mirror).
    }
    return { status: response.status, state };
  } catch (error) {
    return { status: null, state: null, error };
  }
}
