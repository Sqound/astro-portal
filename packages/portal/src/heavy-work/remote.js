/**
 * The API's side of the service of heavy work (`./worker-server.js`): asks
 * it for one work and returns its answer. Without
 * `ASTRO_PORTAL_HEAVY_WORK_URL` nothing here is used: the portal does its
 * heavy work in its own process (`./gate.js`), as it always did.
 *
 * `remoteHeavyWork(kind, payload, { signal, deadlineMs })` returns
 * `{ status: "ready", bytes, contentType, meta }`, or `{ status: "busy" |
 * "pending" | "unavailable", retryAfterSeconds }` when the service said so.
 * It throws `HeavyWorkBusyError` (the gate's refusal, which every route
 * already answers `503` with `Retry-After`) when the service gave no answer:
 * unreachable, silent past `deadlineMs`, an unexpected status (`5xx`, a
 * refused token, an unknown kind), or a malformed answer. `reason` tells
 * which: `unreachable`, `deadline`, `aborted` (the caller's `signal`),
 * `remote_error`, `bad_answer`.
 *
 * Uses Node's own `fetch`; no dependency. Nothing of the payload is logged.
 */

import { HeavyWorkBusyError } from "./gate.js";

export { HeavyWorkBusyError };

/** How long a request waits for the service by default. */
export const defaultRemoteHeavyWorkDeadlineMs = 30_000;
/** `Retry-After` when the service's answer carries none. */
const defaultRetryAfterSeconds = 5;

const statuses = new Set(["busy", "pending", "unavailable"]);

/** The service's address from the environment, or `null`. */
export function heavyWorkServiceUrl(env = process.env) {
  const raw = String(env.ASTRO_PORTAL_HEAVY_WORK_URL ?? "").trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

/** Whether the heavy work is asked of the service rather than done here. */
export function isRemoteHeavyWorkEnabled(env = process.env) {
  return heavyWorkServiceUrl(env) !== null;
}

const retryAfterOf = (...values) => {
  for (const value of values) {
    const seconds = Math.ceil(Number(value));
    if (Number.isFinite(seconds) && seconds > 0)
      return Math.min(seconds, 3_600);
  }
  return defaultRetryAfterSeconds;
};

const busy = (
  reason,
  extra = {},
  retryAfterSeconds = defaultRetryAfterSeconds,
) => Object.assign(new HeavyWorkBusyError(reason, retryAfterSeconds), extra);

/**
 * One heavy work asked of the service. Besides `signal` and `deadlineMs`,
 * `options` may carry `url`, `token` and `fetch` (tests; the environment and
 * Node's `fetch` by default).
 */
export async function remoteHeavyWork(
  kind,
  payload,
  {
    signal = null,
    deadlineMs = defaultRemoteHeavyWorkDeadlineMs,
    url = heavyWorkServiceUrl(),
    token = process.env.ASTRO_PORTAL_HEAVY_WORK_TOKEN,
    fetch: fetchImpl = globalThis.fetch,
  } = {},
) {
  if (!url) throw busy("unreachable");
  if (signal?.aborted) throw busy("aborted");
  const limit =
    Number.isFinite(deadlineMs) && deadlineMs > 0
      ? deadlineMs
      : defaultRemoteHeavyWorkDeadlineMs;

  const controller = new AbortController();
  let why = null;
  const timer = setTimeout(() => {
    why ??= "deadline";
    controller.abort();
  }, limit);
  const onAbort = () => {
    why ??= "aborted";
    controller.abort();
  };
  signal?.addEventListener?.("abort", onAbort, { once: true });

  try {
    let response;
    try {
      response = await fetchImpl(
        `${String(url).replace(/\/+$/, "")}/work/${encodeURIComponent(kind)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${String(token ?? "").trim()}`,
            "x-heavy-work-deadline-ms": String(limit),
          },
          body: JSON.stringify(payload ?? null),
          signal: controller.signal,
        },
      );
    } catch {
      throw busy(why ?? "unreachable");
    }

    const status = response.headers.get("x-heavy-work-status");
    if (response.status === 503 && statuses.has(status)) {
      let body = null;
      try {
        body = await response.json();
      } catch {
        if (why) throw busy(why);
      }
      return {
        status,
        retryAfterSeconds: retryAfterOf(
          body?.retryAfterSeconds,
          response.headers.get("retry-after"),
        ),
      };
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      throw busy(
        "remote_error",
        { httpStatus: response.status },
        retryAfterOf(response.headers.get("retry-after")),
      );
    }

    let meta = {};
    const rawMeta = response.headers.get("x-heavy-work-meta");
    if (rawMeta) {
      try {
        meta = JSON.parse(rawMeta);
      } catch {
        await response.body?.cancel().catch(() => {});
        throw busy("bad_answer");
      }
    }
    let bytes;
    try {
      bytes = Buffer.from(await response.arrayBuffer());
    } catch {
      throw busy(why ?? "unreachable");
    }
    return {
      status: "ready",
      bytes,
      contentType:
        response.headers.get("content-type") || "application/octet-stream",
      meta,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}
