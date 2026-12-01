// The two small mechanisms that keep one slow or failing geocoding provider
// from holding the others up: a pacing gate (one per provider) and a circuit
// breaker. Both take their clock as arguments so a test never waits.

const realSleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** A request that could not even start in a reasonable time. */
export class GateBusyError extends Error {
  constructor() {
    super("The provider queue is full.");
    this.name = "GateBusyError";
  }
}

/**
 * Spaces the starts of a provider's requests by at least `spacingMs`.
 *
 * - Not `serial` (Photon): a request starts when its slot comes up, whether
 *   or not an earlier one is still waiting for its answer, so a provider that
 *   hangs never holds back the next request, only the timeout does.
 * - `serial` (Nominatim, whose policy allows one request per second at most
 *   and asks for a single thread): never more than one request at a time,
 *   `spacingMs` between two starts.
 *
 * A request whose turn is more than `maxWaitMs` away (or, serially, behind
 * more than `maxQueued` others) is refused with `GateBusyError` at once
 * instead of making the person wait: the caller moves on to the next stage.
 */
export function createGate({
  spacingMs,
  serial = false,
  maxWaitMs = 5000,
  maxQueued = 2,
  now = Date.now,
  sleep = realSleep,
}) {
  let nextStart = 0;
  let tail = Promise.resolve();
  let queued = 0;
  return {
    async run(task) {
      if (!serial) {
        const start = Math.max(now(), nextStart);
        const wait = start - now();
        if (wait > maxWaitMs) throw new GateBusyError();
        nextStart = start + spacingMs;
        if (wait > 0) await sleep(wait);
        return task();
      }
      if (queued > maxQueued) throw new GateBusyError();
      queued += 1;
      const turn = tail.then(async () => {
        const wait = Math.max(0, nextStart - now());
        if (wait > 0) await sleep(wait);
        nextStart = now() + spacingMs;
        return task();
      });
      tail = turn.then(
        () => {},
        () => {},
      );
      try {
        return await turn;
      } finally {
        queued -= 1;
      }
    },
  };
}

/**
 * Stops calling a provider for `openMs` after `threshold` failures in a row.
 * Once the pause is over one trial request is let through (half open): its
 * success closes the breaker, its failure opens it for another pause.
 */
export function createBreaker({
  threshold = 3,
  openMs = 60_000,
  now = Date.now,
} = {}) {
  let failures = 0;
  let openUntil = 0;
  let trial = false;
  return {
    /** `true` when a request may be sent now. */
    allow() {
      if (failures < threshold) return true;
      if (now() < openUntil) return false;
      if (trial) return false;
      trial = true;
      return true;
    },
    success() {
      failures = 0;
      openUntil = 0;
      trial = false;
    },
    failure() {
      failures += 1;
      trial = false;
      if (failures >= threshold) openUntil = now() + openMs;
    },
    /** For a request that ended without telling anything about the provider. */
    release() {
      trial = false;
    },
    get state() {
      if (failures < threshold) return "closed";
      return now() < openUntil ? "open" : "half-open";
    },
  };
}
