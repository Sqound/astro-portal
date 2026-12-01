/**
 * The one gate of the process's heavy work: the image work that decodes
 * pictures in memory (the sky cutouts, the captures' thumbnail and automatic
 * check, a turned picture, a selected photograph's reduced copy, the eyepiece
 * view's field image) and the astrometric solving. Each of them holds tens to
 * hundreds of megabytes outside the JavaScript heap while it runs, and the
 * memory the allocator keeps afterwards grows with how many ran at the same
 * time. Before this gate each family had its own small limit and nothing
 * bounded them together, nor how many waited.
 *
 * A fixed number of places (`ASTRO_PORTAL_HEAVY_WORK_SLOTS`), a bounded line
 * of waiting requests (`ASTRO_PORTAL_HEAVY_WORK_QUEUE`) and a bounded wait
 * (`ASTRO_PORTAL_HEAVY_WORK_WAIT_MS`). A request that would wait beyond
 * either is refused at once with `HeavyWorkBusyError` (its route answers
 * `503` with `Retry-After`, under a code its clients already wait on). Work
 * that was already accepted (a capture uploaded, a solving started) passes
 * as `background`: it waits for a place without a ceiling and is never
 * refused. A request whose client went away (`signal`) leaves the line.
 *
 * One gate per process, shared by every copy of this module (the server's
 * own import graph and each route bundle of Next.js): it lives on
 * `globalThis`. Nothing here is personal: the statistics count works by
 * family only.
 */

const STATE = Symbol.for("astro-portal.heavy-work-gate");

/** Places by default: two heavy works at a time (measured, see the bench). */
export const defaultHeavyWorkSlots = 2;
/** Requests that may wait for a place, beyond which a request is refused.
 * A waiting request holds no image, only its place in the line: the memory
 * is bounded by the places, the line by the wait it means (32 cutouts are
 * some 9 s of work on two places of one core). Measured with 16, 32 and 64:
 * a longer line serves more cutouts but slows the light routes. */
export const defaultHeavyWorkQueue = 32;
/** The longest a request waits for a place before it is refused. */
export const defaultHeavyWorkWaitMs = 20_000;

const positiveInteger = (raw, fallback, { zero = false } = {}) => {
  const value = Number(raw);
  return Number.isInteger(value) && (zero ? value >= 0 : value > 0)
    ? value
    : fallback;
};

/** The gate's settings from the environment (defaults above). */
export function heavyWorkSettings(env = process.env) {
  return {
    slots: positiveInteger(
      env.ASTRO_PORTAL_HEAVY_WORK_SLOTS,
      defaultHeavyWorkSlots,
    ),
    maxWaiting: positiveInteger(
      env.ASTRO_PORTAL_HEAVY_WORK_QUEUE,
      defaultHeavyWorkQueue,
      { zero: true },
    ),
    maxWaitMs: positiveInteger(
      env.ASTRO_PORTAL_HEAVY_WORK_WAIT_MS,
      defaultHeavyWorkWaitMs,
    ),
  };
}

/**
 * Why a request was not given a place: `queue_full` (the line is at its
 * length), `wait_exceeded` (no place came within the wait), `aborted` (its
 * client went away). `retryAfterSeconds` is what its answer tells the client.
 */
export class HeavyWorkBusyError extends Error {
  constructor(reason, retryAfterSeconds) {
    super(`The service is busy with heavy work (${reason}).`);
    this.name = "HeavyWorkBusyError";
    this.code = "heavy_work_busy";
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Whether [error] is the gate's refusal. */
export function isHeavyWorkBusy(error) {
  return (
    error instanceof HeavyWorkBusyError || error?.code === "heavy_work_busy"
  );
}

/**
 * A gate. `now` and the timers are handed in for the tests. `run(kind, work,
 * { signal, background })` runs `work()` once a place is free and returns
 * what it returns; the place is given back however `work` ends.
 */
export function createHeavyWorkGate({
  slots = defaultHeavyWorkSlots,
  maxWaiting = defaultHeavyWorkQueue,
  maxWaitMs = defaultHeavyWorkWaitMs,
  now = () => Date.now(),
  setTimer = (callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref?.();
    return timer;
  },
  clearTimer = (timer) => clearTimeout(timer),
} = {}) {
  let running = 0;
  // Waiting entries, first come first served; background ones included.
  const line = [];
  let foregroundWaiting = 0;
  const counters = {
    started: 0,
    refused: 0,
    failed: 0,
    abandoned: 0,
    peakRunning: 0,
    peakWaiting: 0,
  };
  const kinds = new Map();
  // The recent durations of a work, for the `Retry-After` of a refusal.
  let averageMs = 2_000;

  const kindOf = (kind) => {
    const name = String(kind || "other").slice(0, 32);
    if (!kinds.has(name))
      kinds.set(name, { started: 0, refused: 0, failed: 0, running: 0 });
    return kinds.get(name);
  };

  /** Seconds a refused client should wait: the line's expected drain,
   * between 2 and 30 seconds. */
  function retryAfterSeconds() {
    const expected = ((line.length + 1) * averageMs) / Math.max(1, slots);
    return Math.max(2, Math.min(30, Math.ceil(expected / 1000)));
  }

  function refuse(kind, reason) {
    counters.refused += 1;
    kindOf(kind).refused += 1;
    return new HeavyWorkBusyError(reason, retryAfterSeconds());
  }

  function leave(entry) {
    const index = line.indexOf(entry);
    if (index < 0) return false;
    line.splice(index, 1);
    if (!entry.background) foregroundWaiting -= 1;
    if (entry.timer) clearTimer(entry.timer);
    entry.signal?.removeEventListener?.("abort", entry.onAbort);
    return true;
  }

  // A place is taken here, before the waiting work resumes: the place is
  // its own from this moment, so two places are never given for one.
  function next() {
    while (running < slots && line.length) {
      const entry = line[0];
      leave(entry);
      running += 1;
      entry.admit();
    }
  }

  function wait(kind, { signal, background }) {
    return new Promise((admit, reject) => {
      const entry = { background, signal, admit, timer: null, onAbort: null };
      if (!background) {
        entry.timer = setTimer(() => {
          if (leave(entry)) reject(refuse(kind, "wait_exceeded"));
        }, maxWaitMs);
        foregroundWaiting += 1;
      }
      if (signal) {
        entry.onAbort = () => {
          if (leave(entry)) {
            counters.abandoned += 1;
            reject(new HeavyWorkBusyError("aborted", retryAfterSeconds()));
          }
        };
        signal.addEventListener?.("abort", entry.onAbort, { once: true });
      }
      line.push(entry);
      counters.peakWaiting = Math.max(counters.peakWaiting, line.length);
    });
  }

  async function run(kind, work, { signal = null, background = false } = {}) {
    if (signal?.aborted) {
      counters.abandoned += 1;
      throw new HeavyWorkBusyError("aborted", retryAfterSeconds());
    }
    if (running >= slots || line.length) {
      if (!background && foregroundWaiting >= maxWaiting)
        throw refuse(kind, "queue_full");
      // `next()` takes the place for this work before it resumes.
      await wait(kind, { signal, background });
    } else running += 1;
    const family = kindOf(kind);
    family.running += 1;
    family.started += 1;
    counters.started += 1;
    counters.peakRunning = Math.max(counters.peakRunning, running);
    const started = now();
    try {
      return await work();
    } catch (error) {
      counters.failed += 1;
      family.failed += 1;
      throw error;
    } finally {
      averageMs = averageMs * 0.8 + Math.max(0, now() - started) * 0.2;
      running -= 1;
      family.running -= 1;
      next();
    }
  }

  /** What the gate holds now, by family: counts only. */
  function stats() {
    return {
      slots,
      maxWaiting,
      maxWaitMs,
      running,
      waiting: line.length,
      ...counters,
      averageMs: Math.round(averageMs),
      kinds: Object.fromEntries(
        [...kinds].map(([name, value]) => [name, { ...value }]),
      ),
    };
  }

  return { run, stats, retryAfterSeconds };
}

/** The process's gate, made on first use with the environment's settings. */
export function heavyWorkGate() {
  globalThis[STATE] ??= createHeavyWorkGate(heavyWorkSettings());
  return globalThis[STATE];
}

/** Test seam: the next `heavyWorkGate()` reads the environment again. */
export function resetHeavyWorkGate() {
  delete globalThis[STATE];
}

/** `heavyWorkGate().run(...)`: one heavy work under the process's gate. */
export function runHeavyWork(kind, work, options) {
  return heavyWorkGate().run(kind, work, options);
}

/** `heavyWorkGate().stats()`, or `null` when the gate was never used. */
export function heavyWorkStats() {
  return globalThis[STATE]?.stats() ?? null;
}
