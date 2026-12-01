/**
 * The service of heavy work: a plain Node HTTP server (no Next.js) that runs
 * the image work the API hands it, so that the API's own process never holds
 * a decoded picture. Same image as the API, its own command (`worker.mjs` at
 * the root of the repository). Without `ASTRO_PORTAL_HEAVY_WORK_URL` on the
 * API's side this server is never asked anything: the portal does everything
 * in its own process, as it always did.
 *
 * Routes:
 * - `GET /healthz`: `200 {"status":"ok"}` while the server takes work,
 *   `503 {"status":"stopping"}` once it drains. No credential, nothing else.
 * - `POST /work/{kind}`: a JSON body, the shared token in
 *   `Authorization: Bearer <token>` (compared in constant time; `401` with
 *   an empty body otherwise). An unknown kind is `404`, a body over the bound
 *   `413`, a body that is not JSON `400`, and so is a body the handler
 *   refuses as no request (it throws an error whose `code` is
 *   `invalid_payload`). The work passes through the
 *   process's gate of heavy work (`./gate.js`): the same places, the same
 *   line and the same refusals as in the API's process. Its answer is:
 *   - `200` with the work's bytes, their `content-type`, and the work's
 *     metadata as JSON in `x-heavy-work-meta` (non-ASCII escaped);
 *   - or `503` with `x-heavy-work-status` and `Retry-After`, and the JSON
 *     `{ status: "busy" | "pending" | "unavailable", retryAfterSeconds }`;
 *   - or `500 {"error":"work_failed"}` when the handler failed otherwise.
 *
 * A handler is registered with `registerHeavyWorkKind(kind, handler)`;
 * `handler(payload, { signal, deadlineMs })` returns `{ bytes, contentType,
 * meta }`, or throws. It may also say that the work is not ready: by
 * throwing `heavyWorkOutcome("pending" | "unavailable" | "busy",
 * retryAfterSeconds)` (or returning `{ status, retryAfterSeconds }`). The
 * gate's own refusal (`HeavyWorkBusyError`) is answered `busy`. `signal`
 * aborts when the API's request went away (its deadline passed, its client
 * left): a handler cancels its work on it when the work may be cancelled,
 * and ignores it when the work must finish anyway (a complete sky cutout is
 * still written to the shared disk for the next try). `deadlineMs` is how
 * long the API waits for this answer, or `null`.
 *
 * Nothing personal is logged: kinds, counts and megabytes only.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import {
  createHeavyWorkGate,
  heavyWorkSettings,
  isHeavyWorkBusy,
} from "./gate.js";

/** The port of the service of heavy work by default (the API's is 8787). */
export const defaultHeavyWorkPort = 8788;
/** The largest request body by default: a work's request is a few values. */
export const defaultHeavyWorkMaxBodyBytes = 1024 * 1024;
/** How long a stopping server lets its works in flight finish by default. */
export const defaultHeavyWorkDrainMs = 25_000;
/** `Retry-After` of a refusal that has no figure of its own. */
export const defaultHeavyWorkRetryAfterSeconds = 5;
/** The largest metadata header: beyond it the work's answer is refused. */
const maxMetaHeaderBytes = 8 * 1024;

const kindPattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
const outcomeStatuses = new Set(["busy", "pending", "unavailable"]);

/** Headers of the protocol between the API and this service. */
export const heavyWorkHeaders = {
  meta: "x-heavy-work-meta",
  status: "x-heavy-work-status",
  deadline: "x-heavy-work-deadline-ms",
};

// The registered kinds, one per process, shared by every copy of this module.
const REGISTRY = Symbol.for("astro-portal.heavy-work-kinds");
const registry = () => (globalThis[REGISTRY] ??= new Map());

/**
 * Registers the handler of a kind of heavy work. A kind is lowercase letters,
 * digits and hyphens, 32 characters at most; a kind is registered once.
 * `options.gated` (`true` by default) runs the whole handler in a place of
 * the gate; `false` leaves the gating to the handler itself (when it holds a
 * place only for its decoding, not for its downloads).
 */
export function registerHeavyWorkKind(kind, handler, { gated = true } = {}) {
  if (typeof kind !== "string" || !kindPattern.test(kind))
    throw new TypeError(`Invalid kind of heavy work: ${JSON.stringify(kind)}.`);
  if (typeof handler !== "function")
    throw new TypeError(`The handler of ${kind} is not a function.`);
  if (registry().has(kind))
    throw new Error(`The kind of heavy work ${kind} is already registered.`);
  registry().set(kind, { handler, gated: gated !== false });
}

/** The registered kinds, sorted. */
export function registeredHeavyWorkKinds() {
  return [...registry().keys()].sort();
}

/** Test seam: forgets one kind, or every kind. */
export function unregisterHeavyWorkKind(kind) {
  if (kind === undefined) registry().clear();
  else registry().delete(kind);
}

/**
 * A handler's answer that the work is not ready: `busy` (no place now),
 * `pending` (accepted, still running: the next try finds it), `unavailable`
 * (it cannot be made now). Thrown by a handler.
 */
export class HeavyWorkOutcome extends Error {
  constructor(status, retryAfterSeconds = defaultHeavyWorkRetryAfterSeconds) {
    if (!outcomeStatuses.has(status))
      throw new TypeError(`Invalid outcome of heavy work: ${status}.`);
    super(`The heavy work is ${status}.`);
    this.name = "HeavyWorkOutcome";
    this.heavyWorkStatus = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** `new HeavyWorkOutcome(status, retryAfterSeconds)`. */
export function heavyWorkOutcome(status, retryAfterSeconds) {
  return new HeavyWorkOutcome(status, retryAfterSeconds);
}

const retryAfterOf = (value) => {
  const seconds = Math.ceil(Number(value));
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds, 3_600)
    : defaultHeavyWorkRetryAfterSeconds;
};

/** The outcome a handler's return or throw says, or `null`. */
function outcomeOf(value) {
  if (isHeavyWorkBusy(value))
    return {
      status: "busy",
      retryAfterSeconds: retryAfterOf(value.retryAfterSeconds),
    };
  const status = value?.heavyWorkStatus ?? value?.status;
  if (typeof status === "string" && outcomeStatuses.has(status))
    return { status, retryAfterSeconds: retryAfterOf(value.retryAfterSeconds) };
  return null;
}

/**
 * Makes the process's gate (`./gate.js`, on `globalThis`) re-entrant: a work
 * that already holds a place and asks the gate again (a handler that calls a
 * service which gates its own decoding) runs at once in the same place,
 * instead of waiting for a second place it could block forever. Outside a
 * place the gate is unchanged. Idempotent; returns the gate.
 */
export function useReentrantHeavyWorkGate() {
  const key = Symbol.for("astro-portal.heavy-work-gate");
  const current = globalThis[key];
  if (current?.reentrant) return current;
  const inner = current ?? createHeavyWorkGate(heavyWorkSettings());
  const held = new AsyncLocalStorage();
  const gate = {
    reentrant: true,
    run(kind, work, options) {
      if (held.getStore()) return Promise.resolve().then(work);
      return inner.run(kind, () => held.run(true, work), options);
    },
    stats: () => inner.stats(),
    retryAfterSeconds: () => inner.retryAfterSeconds(),
  };
  globalThis[key] = gate;
  return gate;
}

/** Same line format as the API's console output. */
export const heavyWorkConsoleLog = {
  info: (event, message) =>
    console.info(`[Astro Portal] info ${event}: ${message}`),
  warn: (event, message) =>
    console.warn(`[Astro Portal] warning ${event}: ${message}`),
  error: (event, message) =>
    console.error(`[Astro Portal] error ${event}: ${message}`),
};

/**
 * The periodic line of the service's memory and gate, in the format of the
 * API's `memory.usage` line (`portal-app/server/start.js`): counts and
 * megabytes only. Returns `{ line, totals }`; `totals` is the next call's
 * `previous`.
 */
export function heavyWorkMemoryLine({ usage, heavy = null, previous = null }) {
  const megabytes = (bytes) => Math.round(bytes / 1048576);
  const fields = [
    `rssMB=${megabytes(usage.rss)}`,
    `heapMB=${megabytes(usage.heapUsed)}`,
    `externalMB=${megabytes(usage.external)}`,
  ];
  const totals = heavy
    ? { started: heavy.started, refused: heavy.refused }
    : { started: 0, refused: 0 };
  if (heavy)
    fields.push(
      `heavyRunning=${heavy.running}/${heavy.slots}`,
      `heavyWaiting=${heavy.waiting}/${heavy.maxWaiting}`,
      `heavyStarted=${totals.started - (previous?.started ?? 0)}`,
      `heavyRefused=${totals.refused - (previous?.refused ?? 0)}`,
      `heavyPeakWaiting=${heavy.peakWaiting}`,
    );
  return { line: fields.join(" "), totals };
}

const positive = (raw, fallback) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

/** The service's settings from the environment (defaults above). */
export function heavyWorkServerSettings(env = process.env) {
  const memory = Number(env.ASTRO_PORTAL_MEMORY_LOG_MS);
  return {
    token: String(env.ASTRO_PORTAL_HEAVY_WORK_TOKEN ?? "").trim(),
    port: positive(env.PORT, defaultHeavyWorkPort),
    host: env.HOST || "0.0.0.0",
    maxBodyBytes: positive(
      env.ASTRO_PORTAL_HEAVY_WORK_MAX_BODY_BYTES,
      defaultHeavyWorkMaxBodyBytes,
    ),
    drainMs: positive(
      env.ASTRO_PORTAL_HEAVY_WORK_DRAIN_MS,
      defaultHeavyWorkDrainMs,
    ),
    memoryLogMs: Number.isFinite(memory) && memory >= 0 ? memory : 60_000,
  };
}

const digest = (value) => createHash("sha256").update(String(value)).digest();

/** Whether [presented] is [token], in a time that does not depend on either. */
export function sameHeavyWorkToken(presented, token) {
  if (!token) return false;
  return (
    timingSafeEqual(digest(presented ?? ""), digest(token)) &&
    Boolean(presented)
  );
}

const bearerOf = (request) => {
  const header = request.headers.authorization;
  if (typeof header !== "string") return "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : "";
};

// JSON with every character outside printable ASCII escaped: a header value.
const asciiJson = (value) =>
  JSON.stringify(value ?? {}).replace(
    /[\u0000-\u001f\u007f-￿]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

function sendJson(response, status, body, headers = {}) {
  if (response.headersSent || response.destroyed) return;
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    ...headers,
  });
  response.end(text);
}

function sendOutcome(response, { status, retryAfterSeconds }) {
  sendJson(
    response,
    503,
    { status, retryAfterSeconds },
    {
      "retry-after": String(retryAfterSeconds),
      [heavyWorkHeaders.status]: status,
    },
  );
}

function sendEmpty(response, status) {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, {
    "content-length": 0,
    "cache-control": "no-store",
  });
  response.end();
}

class BodyTooLarge extends Error {}

function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes)
      return reject(new BodyTooLarge());
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        request.removeAllListeners("data");
        reject(new BodyTooLarge());
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

const bytesOf = (value) => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array)
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return null;
};

/**
 * The service. `token` is required. `gate` is the gate the works pass
 * through (the process's, made re-entrant, by default); `kinds` the registry
 * (the process's by default). Returns `{ server, listen(port, host), stop()
 * , inFlight() }`: `stop()` stops taking work, lets the works in flight
 * finish within `drainMs`, then closes every connection, and resolves with
 * `{ drained }`.
 */
export function createHeavyWorkServer({
  token,
  maxBodyBytes = defaultHeavyWorkMaxBodyBytes,
  drainMs = defaultHeavyWorkDrainMs,
  gate = useReentrantHeavyWorkGate(),
  kinds = registry(),
  log = heavyWorkConsoleLog,
} = {}) {
  if (!String(token ?? "").trim())
    throw new Error("The service of heavy work needs a shared token.");
  const secret = String(token).trim();
  let stopping = false;
  let inFlight = 0;
  const idle = new Set();
  const settle = () => {
    if (inFlight === 0) for (const resolve of idle) resolve();
  };

  async function work(request, response, kind) {
    if (!sameHeavyWorkToken(bearerOf(request), secret)) {
      request.resume();
      return sendEmpty(response, 401);
    }
    const entry = kinds.get(kind);
    if (!entry) {
      request.resume();
      return sendJson(response, 404, { error: "unknown_kind" });
    }
    if (stopping) {
      request.resume();
      return sendOutcome(response, {
        status: "unavailable",
        retryAfterSeconds: defaultHeavyWorkRetryAfterSeconds,
      });
    }
    let payload;
    try {
      const body = await readBody(request, maxBodyBytes);
      payload = JSON.parse(body.toString("utf8"));
    } catch (error) {
      if (error instanceof BodyTooLarge)
        return sendJson(
          response,
          413,
          { error: "payload_too_large" },
          {
            connection: "close",
          },
        );
      return sendJson(response, 400, { error: "invalid_payload" });
    }

    // The API's request went away (its deadline, its client): the work
    // leaves the line, and its handler may cancel it.
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableFinished) controller.abort();
    };
    response.on("close", onClose);
    const deadline = Number(request.headers[heavyWorkHeaders.deadline]);
    const context = {
      signal: controller.signal,
      deadlineMs: Number.isFinite(deadline) && deadline > 0 ? deadline : null,
    };
    try {
      const run = () => entry.handler(payload, context);
      const result = entry.gated
        ? await gate.run(kind, run, { signal: controller.signal })
        : await run();
      if (controller.signal.aborted) return;
      const outcome = outcomeOf(result);
      if (outcome) return sendOutcome(response, outcome);
      const bytes = bytesOf(result?.bytes);
      const meta = asciiJson(result?.meta ?? {});
      if (!bytes || Buffer.byteLength(meta) > maxMetaHeaderBytes) {
        log.warn(
          "heavy-work.failed",
          `${kind}: the handler's answer is not one.`,
        );
        return sendJson(response, 500, { error: "work_failed" });
      }
      response.writeHead(200, {
        "content-type": String(
          result.contentType || "application/octet-stream",
        ),
        "content-length": bytes.byteLength,
        "cache-control": "no-store",
        [heavyWorkHeaders.meta]: meta,
      });
      response.end(bytes);
    } catch (error) {
      if (controller.signal.aborted) return;
      const outcome = outcomeOf(error);
      if (outcome) return sendOutcome(response, outcome);
      if (error?.code === "invalid_payload")
        return sendJson(response, 400, { error: "invalid_payload" });
      log.warn(
        "heavy-work.failed",
        `${kind}: ${error?.name || "Error"}${error?.code ? ` (${error.code})` : ""}.`,
      );
      sendJson(response, 500, { error: "work_failed" });
    } finally {
      response.off("close", onClose);
    }
  }

  const server = createServer((request, response) => {
    const path = new URL(request.url || "/", "http://localhost").pathname;
    if (
      path === "/healthz" &&
      (request.method === "GET" || request.method === "HEAD")
    )
      return stopping
        ? sendJson(response, 503, { status: "stopping" })
        : sendJson(response, 200, { status: "ok" });
    const match = /^\/work\/([^/]+)$/.exec(path);
    if (!match || request.method !== "POST") {
      request.resume();
      return sendJson(response, 404, { error: "not_found" });
    }
    let kind;
    try {
      kind = decodeURIComponent(match[1]);
    } catch {
      kind = "";
    }
    inFlight += 1;
    work(request, response, kind)
      .catch(() => sendJson(response, 500, { error: "work_failed" }))
      .finally(() => {
        inFlight -= 1;
        settle();
      });
  });
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;

  function listen(port = defaultHeavyWorkPort, host = "0.0.0.0") {
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve(server.address());
      });
    });
  }

  async function stop() {
    stopping = true;
    const closed = new Promise((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    let drained = inFlight === 0;
    if (!drained) {
      let timer;
      drained = await Promise.race([
        new Promise((resolve) => idle.add(() => resolve(true))),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), drainMs);
        }),
      ]);
      clearTimeout(timer);
      idle.clear();
    }
    server.closeAllConnections();
    await closed;
    return { drained };
  }

  return { server, listen, stop, inFlight: () => inFlight };
}

/**
 * Writes the `memory.usage` line every `intervalMs` (`0`: never). Returns
 * the function that stops it.
 */
export function watchHeavyWorkMemory({
  intervalMs = 60_000,
  gate = null,
  log = heavyWorkConsoleLog,
} = {}) {
  if (!intervalMs) return () => {};
  let previous = null;
  const timer = setInterval(() => {
    try {
      const { line, totals } = heavyWorkMemoryLine({
        usage: process.memoryUsage(),
        heavy:
          (
            gate ?? globalThis[Symbol.for("astro-portal.heavy-work-gate")]
          )?.stats() ?? null,
        previous,
      });
      previous = totals;
      log.info("memory.usage", line);
    } catch {
      /* the watch is a courtesy */
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Imports the modules that register the kinds (`./kinds.js` lists them,
 * relative to this directory; `base` resolves others). An entry is a module
 * path, or `{ module, register, start, gated }`: `register` names the
 * function the module exports that registers its kinds, called with
 * `registerHeavyWorkKind` (with `gated` applied to every kind it registers),
 * as its argument or, with `registerWith: "options"`, as `{ register }`;
 * `start` names the function of its background duties (`start` by default).
 * A module that does not exist is skipped with a warning; a module that
 * fails to load, or lacks the function its entry names, throws. Returns the
 * start functions, in order.
 */
export async function loadHeavyWorkKindModules(
  entries,
  { base = import.meta.url, log = heavyWorkConsoleLog } = {},
) {
  const starts = [];
  for (const raw of entries) {
    const entry = typeof raw === "string" ? { module: raw } : raw;
    const url = new URL(entry.module, base);
    let module;
    try {
      module = await import(url.href);
    } catch (error) {
      const missing =
        error?.code === "ERR_MODULE_NOT_FOUND" &&
        String(error.message).includes(`module '${fileURLToPath(url)}'`);
      if (!missing) throw error;
      log.warn(
        "heavy-work.kinds",
        `${entry.module} is not in this build; skipped.`,
      );
      continue;
    }
    const named = (name) => {
      if (typeof module[name] !== "function")
        throw new Error(`${entry.module} exports no function ${name}.`);
      return module[name];
    };
    if (entry.register) {
      const options = entry.gated === undefined ? {} : { gated: entry.gated };
      const register = (kind, handler, own = {}) =>
        registerHeavyWorkKind(kind, handler, { ...options, ...own });
      await named(entry.register)(
        entry.registerWith === "options" ? { register } : register,
      );
    }
    if (entry.start) starts.push(named(entry.start));
    else if (typeof module.start === "function") starts.push(module.start);
  }
  return starts;
}
