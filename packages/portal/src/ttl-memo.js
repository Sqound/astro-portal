/*
 * A small in-process memo for checks that cost file-system round trips (a
 * `stat` on a network share is a billed open and close): the answer is kept
 * for a short time and shared by the requests that ask meanwhile.
 *
 * - One load runs at a time per key: requests arriving together share it.
 * - A load that fails is never kept: the next caller loads again.
 * - The memo is bounded: past `maxEntries`, the oldest entry is dropped.
 * - `fresh: true` loads again whatever is kept and keeps the new answer
 *   (what a caller does when it must see the disk as it is now).
 *
 * The duration is read at each call, so that `ASTRO_PORTAL_FILE_CHECK_CACHE_MS`
 * (milliseconds; `0` turns every memo built on `fileCheckTtlMs` off) can be
 * set after the module is loaded.
 */

export const defaultFileCheckTtlMs = 30_000;

/** The duration a file check is kept, in milliseconds: [fallbackMs] unless
 * `ASTRO_PORTAL_FILE_CHECK_CACHE_MS` holds a number of at least 0. */
export function fileCheckTtlMs(fallbackMs = defaultFileCheckTtlMs) {
  const raw = process.env.ASTRO_PORTAL_FILE_CHECK_CACHE_MS;
  if (raw === undefined || raw === "") return fallbackMs;
  const configured = Number(raw);
  return Number.isFinite(configured) && configured >= 0
    ? configured
    : fallbackMs;
}

/**
 * @param {{ ttlMs?: number | (() => number), maxEntries?: number,
 *   now?: () => number }} [options]
 */
export function createTtlMemo({
  ttlMs = () => fileCheckTtlMs(),
  maxEntries = 256,
  now = Date.now,
} = {}) {
  const duration = typeof ttlMs === "function" ? ttlMs : () => ttlMs;
  /** @type {Map<string, { promise: Promise<any>, settled: boolean, value?: any, expiresAt?: number }>} */
  const entries = new Map();

  function remember(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries)
      entries.delete(entries.keys().next().value);
  }

  return {
    /** The value kept for [key], else the one [load] returns. */
    get(key, load, { fresh = false } = {}) {
      const kept = entries.get(key);
      if (kept && !fresh) {
        if (!kept.settled) return kept.promise;
        if (now() < kept.expiresAt) return Promise.resolve(kept.value);
      }
      const entry = { settled: false };
      entry.promise = (async () => load())().then(
        (value) => {
          if (entries.get(key) !== entry) return value;
          const ttl = duration();
          if (ttl > 0) {
            entry.settled = true;
            entry.value = value;
            entry.expiresAt = now() + ttl;
          } else entries.delete(key);
          return value;
        },
        (error) => {
          if (entries.get(key) === entry) entries.delete(key);
          throw error;
        },
      );
      remember(key, entry);
      return entry.promise;
    },
    /** Forgets [key], or everything. */
    forget(key) {
      if (key === undefined) entries.clear();
      else entries.delete(key);
    },
    get size() {
      return entries.size;
    },
  };
}
