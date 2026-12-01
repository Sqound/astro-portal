import { monitorEventLoopDelay, performance } from "node:perf_hooks";

/**
 * Measurement only: one structured log line for a route call that took longer
 * than `ASTRO_PORTAL_SLOW_ROUTE_LOG_MS` (default 1000 ms, `0` turns it off).
 * Nothing here changes a response, a cache or a header.
 *
 * Privacy: a line carries durations, counts, sizes and the public shape of the
 * request (route, editorial mode, locale, page number). It never carries a
 * latitude, a longitude, an account, an installation, an address or a user
 * agent. `set` refuses any field that is not on `allowedFields`, so a later
 * edit cannot slip one in by accident.
 *
 * Cost under the threshold: a handful of `performance.now()` reads and one
 * small object per call; the event-loop monitor is shared by the process.
 */

const defaultThresholdMs = 1000;
const loopResolutionMs = 10;
const loopWindowMs = 1000;
const loopWindows = 120;

/** The only fields a line may carry. */
export const allowedFields = new Set([
  "route",
  "totalMs",
  "phasesMs",
  "cache",
  "status",
  "bytes",
  "coding",
  "mode",
  "include",
  "locale",
  "page",
  "pool",
  "pagesBuilt",
  // `built` or `shared`: whether this call read the ranked pool of the index
  // or waited for the read another call had started (target-library.server.js).
  "plan",
  "loopDelayMaxMs",
]);

export function slowRouteThresholdMs(env = process.env) {
  const raw = env.ASTRO_PORTAL_SLOW_ROUTE_LOG_MS;
  if (raw === undefined || String(raw).trim() === "") return defaultThresholdMs;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return defaultThresholdMs;
  return value;
}

// ── Event-loop delay, one monitor for the whole process ────────────────────
// The histogram is rotated every second into a ring of window maxima, so the
// worst delay seen during one call is the maximum of the windows it overlaps.
// A block is only recorded when the loop's timer next fires, so a block in the
// very last synchronous stretch of a call shows on the next call's line.

let monitor = null;
const windowEnds = new Float64Array(loopWindows);
const windowMaxima = new Float64Array(loopWindows);
let windowCursor = 0;

function rotateLoopWindow() {
  windowEnds[windowCursor] = performance.now();
  windowMaxima[windowCursor] = monitor.max / 1e6;
  windowCursor = (windowCursor + 1) % loopWindows;
  monitor.reset();
}

function ensureLoopMonitor() {
  if (monitor) return;
  monitor = monitorEventLoopDelay({ resolution: loopResolutionMs });
  monitor.enable();
  setInterval(rotateLoopWindow, loopWindowMs).unref();
}

/** The largest event-loop delay (ms, timer resolution included) recorded
 * since [since] (a `performance.now()` value). */
export function maxLoopDelaySince(since) {
  if (!monitor) return 0;
  let maximum = monitor.max / 1e6;
  for (let index = 0; index < loopWindows; index += 1)
    if (windowEnds[index] >= since && windowMaxima[index] > maximum)
      maximum = windowMaxima[index];
  return maximum;
}

// ── The trace ──────────────────────────────────────────────────────────────

const round = (value) => Math.round(value * 10) / 10;

class RouteTrace {
  enabled = true;

  constructor(route, thresholdMs, sink) {
    this.route = route;
    this.thresholdMs = thresholdMs;
    this.sink = sink;
    this.started = performance.now();
    this.last = this.started;
    this.phases = {};
    this.fields = {};
    ensureLoopMonitor();
  }

  /** Adds the time since the previous mark (or the start) to [phase]. */
  mark(phase) {
    const now = performance.now();
    this.phases[phase] = (this.phases[phase] || 0) + (now - this.last);
    this.last = now;
  }

  /** Records [name] when it is an allowed field; anything else is dropped. */
  set(name, value) {
    if (allowedFields.has(name) && value !== undefined)
      this.fields[name] = value;
  }

  /** Writes the line when the call was slow; returns whether it did. */
  finish() {
    const now = performance.now();
    const total = now - this.started;
    if (total < this.thresholdMs) return false;
    const phasesMs = {};
    for (const [name, value] of Object.entries(this.phases))
      phasesMs[name] = round(value);
    const line = {
      route: this.route,
      totalMs: round(total),
      phasesMs,
      ...this.fields,
      loopDelayMaxMs: round(maxLoopDelaySince(this.started)),
    };
    this.sink(line);
    return true;
  }
}

const idle = {
  enabled: false,
  mark() {},
  set() {},
  finish() {
    return false;
  },
};

async function defaultSink(line) {
  try {
    const { recordBackendLog } = await import("./app-log.server.js");
    recordBackendLog({
      level: "warning",
      event: "route.slow",
      message: `${line.route} ${line.totalMs} ms ${JSON.stringify(line)}`,
      context: line,
    });
  } catch {
    // A measurement never fails the request it describes.
  }
}

/**
 * A trace for one call of [route], or an inert one when logging is off.
 * [sink] receives the finished line (tests inject their own).
 */
export function startRouteTrace(
  route,
  { env = process.env, sink = defaultSink } = {},
) {
  const thresholdMs = slowRouteThresholdMs(env);
  if (thresholdMs === 0) return idle;
  return new RouteTrace(route, thresholdMs, sink);
}

/** The PostgreSQL pool's counters as `{ total, idle, waiting, max }`, or
 * `null` when the driver has none (SQLite) or none is open. */
export function poolSnapshotOf(driver) {
  try {
    return typeof driver?.poolStats === "function" ? driver.poolStats() : null;
  } catch {
    return null;
  }
}
