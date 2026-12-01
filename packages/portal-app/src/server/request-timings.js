/**
 * How long the service takes to answer, by route: the measure `start.js`
 * takes around every request when its composition keeps the results
 * (`composition.storeRequestRollups`). Kept in memory, a window at a time
 * (five minutes), then handed over as one row per method, route template and
 * class of status — the count, the 50th and 95th percentiles and the
 * maximum, in milliseconds. A server whose composition keeps nothing measures
 * nothing.
 *
 * A route template never holds what identifies something: every segment of
 * the path that carries a digit, an `@`, an escape or more than 40
 * characters is replaced by `:id` (`/api/v1/plans/:id`), the query is
 * dropped, the files of Next.js are one route. The number of routes in a
 * window is bounded: past it, the rest are counted under `(other)`.
 *
 * Each route also keeps the time to its first byte, the milliseconds until
 * the headers of the answer left (`firstByteMs`; a request given up before
 * any header counts its whole wait): what says whether the service answers
 * promptly, where the duration of a download or of a stream says how long a
 * phone took. And the status it answered most in the window.
 *
 * An answer that names itself with `X-Astro-Answer` (only `fallback`
 * today: a field image cut from the last recourse) is counted apart, under
 * its route followed by ` (fallback)`, so a recourse that answered stays
 * visible in the detail without ever being an error.
 */

export const REQUEST_WINDOW_MS = 5 * 60_000;
const MAX_ROUTES = 500;
const MAX_SAMPLES = 512;
const OTHER_ROUTE = "(other)";
const METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);

function identifying(segment) {
  if (/^v\d{1,2}$/.test(segment)) return false;
  return (
    /\d/.test(segment) ||
    /[@%]/.test(segment) ||
    segment.length > 40 ||
    /[^A-Za-z0-9._~\-[\]]/.test(segment)
  );
}

/** The route template of a request's address (see above). */
export function routeTemplate(url) {
  const path = String(url || "/").split(/[?#]/)[0] || "/";
  if (path.startsWith("/_next/")) return "/_next/*";
  const template = path
    .split("/")
    .map((segment) => (segment && identifying(segment) ? ":id" : segment))
    .join("/");
  return template.length > 200 ? OTHER_ROUTE : template;
}

const ANSWER_VARIANTS = new Set(["fallback"]);

/** The variant an answer named in `X-Astro-Answer`, when it is a known one. */
export function answerVariant(value) {
  const variant = String(value ?? "")
    .trim()
    .toLowerCase();
  return ANSWER_VARIANTS.has(variant) ? variant : null;
}

/** `2xx` for 204; a status outside 100–599 counts as a failure of the server. */
export function statusClass(status) {
  const code = Number(status);
  if (!Number.isInteger(code) || code < 100 || code > 599) return "5xx";
  return `${Math.floor(code / 100)}xx`;
}

function percentile(sorted, fraction) {
  if (!sorted.length) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(fraction * sorted.length) - 1),
  );
  return sorted[index];
}

/**
 * The measures of the current window: `record` one answered request,
 * `drain` the window's rows (and start a new window).
 */
export function createRequestTimings({
  now = () => Date.now(),
  random = Math.random,
} = {}) {
  let windowStart = now();
  let entries = new Map();

  return {
    record({
      method,
      url,
      status,
      durationMs,
      firstByteMs = null,
      variant = null,
    }) {
      const verb = METHODS.has(String(method).toUpperCase())
        ? String(method).toUpperCase()
        : "OTHER";
      const named = answerVariant(variant);
      let route = routeTemplate(url);
      if (named && route !== OTHER_ROUTE) route = `${route} (${named})`;
      const kind = statusClass(status);
      let key = `${verb} ${kind} ${route}`;
      if (!entries.has(key) && entries.size >= MAX_ROUTES) {
        route = OTHER_ROUTE;
        key = `${verb} ${kind} ${route}`;
      }
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          method: verb,
          route,
          statusClass: kind,
          count: 0,
          max: 0,
          samples: [],
          firstSamples: [],
          statuses: new Map(),
        };
        entries.set(key, entry);
      }
      const duration = Math.max(0, Number(durationMs) || 0);
      entry.count += 1;
      entry.max = Math.max(entry.max, duration);
      // A uniform sample of the window's durations once it is full.
      if (entry.samples.length < MAX_SAMPLES) entry.samples.push(duration);
      else {
        const slot = Math.floor(random() * entry.count);
        if (slot < MAX_SAMPLES) entry.samples[slot] = duration;
      }
      // The same for the time to the first byte: a request that never wrote
      // a header waited its whole duration.
      const first = Number.isFinite(firstByteMs)
        ? Math.min(duration, Math.max(0, firstByteMs))
        : duration;
      if (entry.firstSamples.length < MAX_SAMPLES)
        entry.firstSamples.push(first);
      else {
        const slot = Math.floor(random() * entry.count);
        if (slot < MAX_SAMPLES) entry.firstSamples[slot] = first;
      }
      const code = Number(status);
      if (Number.isInteger(code) && code >= 100 && code <= 599)
        entry.statuses.set(code, (entry.statuses.get(code) || 0) + 1);
    },

    drain() {
      const windowEnd = now();
      const rows = [...entries.values()].map((entry) => {
        const sorted = entry.samples.toSorted((a, b) => a - b);
        const firsts = entry.firstSamples.toSorted((a, b) => a - b);
        let topStatus = null;
        let topCount = 0;
        for (const [code, count] of entry.statuses)
          if (count > topCount || (count === topCount && code < topStatus)) {
            topStatus = code;
            topCount = count;
          }
        return {
          windowStart: new Date(windowStart).toISOString(),
          windowEnd: new Date(windowEnd).toISOString(),
          method: entry.method,
          route: entry.route,
          statusClass: entry.statusClass,
          count: entry.count,
          p50Ms: Math.round(percentile(sorted, 0.5)),
          p95Ms: Math.round(percentile(sorted, 0.95)),
          firstByteP95Ms: Math.round(percentile(firsts, 0.95)),
          topStatus,
          maxMs: Math.round(entry.max),
        };
      });
      entries = new Map();
      windowStart = windowEnd;
      return rows;
    },
  };
}
