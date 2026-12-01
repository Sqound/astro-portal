/**
 * The processing of the captures when it leaves the API's process: what a
 * service of heavy work starts for them (`startCaptureWorker`), what the API
 * sends instead of processing (`notifyCaptureWork`), how two services share
 * the work without processing an image twice (`createCaptureClaims`), and the
 * count of the work left (`PENDING_CAPTURE_WORK_SQL`) a platform scales the
 * service by.
 *
 * The role of a process, `ASTRO_PORTAL_HEAVY_WORK_ROLE`:
 *
 * - `all` (the default, and always on SQLite: one process holds the data):
 *   the process processes its own uploads, as it always did
 *   (`captures/capture-processing.js`);
 * - `api`: an upload is recorded as before, then announced by a `NOTIFY` on
 *   `astro_capture_work`; the process processes nothing;
 * - `worker`: the process listens on that channel, and takes the images left
 *   without a result at its start and every minute too, so that a lost
 *   notification never leaves one behind. Each image is claimed in the
 *   database (`capture_processing_claims`) before it is processed, one at a
 *   time, in the gate of heavy work (`gate.js`), by the same function as in
 *   `all`.
 *
 * A claim is one atomic upsert on the image's key (space, digest): it is
 * taken only when nobody holds it (`available_at` passed) and its attempts
 * are not spent. A claim held past its lease (a process stopped in the middle,
 * killed by its memory limit) is taken again, and counts as an attempt: an
 * image that brings its process down is tried `MAX_ATTEMPTS` times, then left,
 * its state `given_up` and its last error readable in the table.
 *
 * This module reaches `pg` and the capture processing (hence `sharp`) only by
 * `await import`.
 */

import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { captureSessionLiveSql } from "../persistence/capture-session-visibility.js";

/** The channel an upload is announced on, under PostgreSQL. */
export const CAPTURE_WORK_CHANNEL = "astro_capture_work";

/** The setting that names the role of the process. */
export const HEAVY_WORK_ROLE_SETTING = "ASTRO_PORTAL_HEAVY_WORK_ROLE";
const ROLES = ["api", "worker", "all"];

/** How many times an image is taken before it is left. */
export const MAX_ATTEMPTS = 5;
/** How long a claim holds an image before another process may take it. */
export const CLAIM_LEASE_MS = 15 * 60_000;
/** After a processing that ended, before the image is taken again. */
export const RETRY_AFTER_DONE_MS = 60 * 60_000;
/** After a processing that failed, per attempt made. */
export const RETRY_AFTER_FAILURE_MS = 5 * 60_000;
/** The sweep of the images left without a result, in role `worker`. */
export const SWEEP_INTERVAL_MS = 60_000;
const PAGE = 200;

/**
 * The role of this process: `{ role, problem }`. Under SQLite, or with a
 * value that is not a role, the role is `all` and `problem` says why.
 */
export function heavyWorkRole({ env = process.env, dialect = null } = {}) {
  const raw = String(env[HEAVY_WORK_ROLE_SETTING] ?? "")
    .trim()
    .toLowerCase();
  if (!raw) return { role: "all", problem: null };
  if (!ROLES.includes(raw))
    return {
      role: "all",
      problem: `${HEAVY_WORK_ROLE_SETTING}=${raw} is not a role (api, worker or all): the process does all the work.`,
    };
  if (raw !== "all" && dialect === "sqlite")
    return {
      role: "all",
      problem: `${HEAVY_WORK_ROLE_SETTING}=${raw} needs PostgreSQL: on SQLite one process holds the data, and it does all the work.`,
    };
  return { role: raw, problem: null };
}

const nowIso = (now) => new Date(now()).toISOString();
const laterIso = (now, ms) => new Date(now() + ms).toISOString();

/**
 * The SQL of the work left, with `now` the expression of the current time
 * (an ISO 8601 text in UTC, as every time of the schema): the images without
 * a check (the captures of a session not deleted, and the alternative
 * images) or without their size, less those a claim holds back (another
 * process's retry delay, or attempts spent). An image being processed is
 * counted: the service stays up while it works.
 */
export function pendingCaptureWorkSql(now = "?") {
  return `SELECT count(*) AS pending FROM (
  SELECT captures.tenant_id, captures.sha256 FROM captures
   WHERE ${MAIN_PENDING}
  UNION
  SELECT tenant_id, sha256 FROM capture_variants
   WHERE ${VARIANT_PENDING}
) AS work
LEFT JOIN capture_processing_claims AS claim
  ON claim.tenant_id = work.tenant_id AND claim.sha256 = work.sha256
WHERE claim.sha256 IS NULL
   OR (claim.state = 'running' AND claim.available_at > ${now})
   OR (claim.available_at <= ${now} AND claim.attempts < ${MAX_ATTEMPTS})`;
}

// The images left without a result: the same three lists the processing
// takes up (`listPendingChecks`, `listPendingVariantChecks`,
// `listPendingDimensions` of the capture repository).
const MAIN_PENDING = `captures.auto_check IS NULL AND captures.sha256 IS NOT NULL
     AND ${captureSessionLiveSql("captures")}`;
const VARIANT_PENDING = "(is_main = 0 AND auto_check IS NULL) OR width IS NULL";

/**
 * The images a process may claim now, oldest first: those of the work left
 * that no claim holds back (held by a process, waiting for its retry, or
 * spent). `variant_id` is `NULL` for a main image.
 */
const CLAIMABLE_SQL = `SELECT work.tenant_id, work.sha256, work.capture_id,
       work.variant_id, work.created_at
  FROM (
  SELECT captures.tenant_id, captures.sha256, captures.id AS capture_id,
         NULL AS variant_id, captures.created_at
    FROM captures
   WHERE ${MAIN_PENDING}
  UNION
  SELECT tenant_id, sha256, capture_id,
         CASE WHEN is_main = 1 THEN NULL ELSE id END AS variant_id, created_at
    FROM capture_variants
   WHERE ${VARIANT_PENDING}
) AS work
LEFT JOIN capture_processing_claims AS claim
  ON claim.tenant_id = work.tenant_id AND claim.sha256 = work.sha256
WHERE claim.sha256 IS NULL
   OR (claim.available_at <= ? AND claim.attempts < ${MAX_ATTEMPTS})
ORDER BY work.created_at ASC, work.sha256 ASC
LIMIT ?`;

/**
 * Queues on `processor` (one built with `claims`) the images a process may
 * claim now, at most `limit`: `{ listed, queued }`. Each is claimed when its
 * turn comes, so another process may still take it first.
 */
export async function queueClaimableCaptures({
  driver,
  store,
  processor,
  limit = 200,
  now = Date.now,
}) {
  const rows = (await driver.query(CLAIMABLE_SQL, [nowIso(now), limit])).rows;
  let queued = 0;
  for (const row of rows) {
    const tenantId = String(row.tenant_id);
    const captureId = String(row.capture_id);
    let variant = null;
    if (row.variant_id != null) {
      variant = await store.getVariant(
        tenantId,
        captureId,
        String(row.variant_id),
      );
      if (!variant) continue;
    }
    const capture = { id: captureId, sha256: String(row.sha256) };
    if (variant && variant.main) variant = null;
    if (processor.enqueue(tenantId, capture, variant)) queued += 1;
  }
  return { listed: rows.length, queued };
}

/**
 * The count of the work left, for the rule that scales the service of heavy
 * work (a PostgreSQL scaler runs it as it is: no parameter). 0 when nothing
 * is left.
 */
export const PENDING_CAPTURE_WORK_SQL = pendingCaptureWorkSql(
  `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
);

/** The count of the work left, on either dialect. */
export async function countPendingCaptureWork(driver, { now = Date.now } = {}) {
  const at = nowIso(now);
  const row = (await driver.query(pendingCaptureWorkSql("?"), [at, at]))
    .rows[0];
  return Number(row?.pending ?? 0);
}

/**
 * Announces work to the services of heavy work (`NOTIFY`), after an upload
 * or a recheck. Nothing under SQLite; never throws: the sweep takes what a
 * lost notification leaves.
 */
export async function notifyCaptureWork(driver, { tenantId = null } = {}) {
  if (driver?.dialect !== "postgres") return false;
  try {
    await driver.query("SELECT pg_notify(?, ?)", [
      CAPTURE_WORK_CHANNEL,
      JSON.stringify({ tenantId }),
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The claims of the images in the database, for a processor shared by
 * several processes (`createCaptureProcessor({ claims })`):
 *
 * - `claim({ tenantId, sha256, captureId, variantId })`: the claim, or
 *   `null` when another process holds the image or its attempts are spent;
 * - `finish(claim, { error })`: `done`, `failed`, or `given_up` when that
 *   attempt was the last; the image may be taken again after a delay while
 *   it stays without a result;
 * - `clear({ tenantId })`: forgets the claims nobody holds (a recheck);
 * - `giveUpInterrupted()`: the claims of a process stopped during the last
 *   attempt, marked `given_up` (`interrupted`); how many.
 */
export function createCaptureClaims({
  driver,
  workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  now = Date.now,
  leaseMs = CLAIM_LEASE_MS,
  retryAfterDoneMs = RETRY_AFTER_DONE_MS,
  retryAfterFailureMs = RETRY_AFTER_FAILURE_MS,
} = {}) {
  if (!driver) throw new Error("The claims of the captures need a driver.");
  return {
    workerId,
    async claim({ tenantId, sha256, captureId, variantId = null }) {
      const at = nowIso(now);
      const row = (
        await driver.query(
          `INSERT INTO capture_processing_claims
             (tenant_id, sha256, capture_id, variant_id, state, attempts,
              claimed_by, available_at, last_error, updated_at)
           VALUES (?, ?, ?, ?, 'running', 1, ?, ?, NULL, ?)
           ON CONFLICT (tenant_id, sha256) DO UPDATE SET
             capture_id = excluded.capture_id,
             variant_id = excluded.variant_id,
             state = 'running',
             attempts = capture_processing_claims.attempts + 1,
             claimed_by = excluded.claimed_by,
             available_at = excluded.available_at,
             updated_at = excluded.updated_at
           WHERE capture_processing_claims.available_at <= ?
             AND capture_processing_claims.attempts < ?
           RETURNING attempts`,
          [
            tenantId,
            sha256,
            String(captureId),
            variantId == null ? null : String(variantId),
            workerId,
            laterIso(now, leaseMs),
            at,
            at,
            MAX_ATTEMPTS,
          ],
        )
      ).rows[0];
      if (!row) return null;
      return { tenantId, sha256, attempts: Number(row.attempts) };
    },
    async finish(claim, { error = null } = {}) {
      const last = claim.attempts >= MAX_ATTEMPTS;
      const state = error ? (last ? "given_up" : "failed") : "done";
      const delay = error
        ? retryAfterFailureMs * claim.attempts
        : retryAfterDoneMs;
      await driver.run(
        `UPDATE capture_processing_claims
            SET state = ?, available_at = ?, last_error = ?, updated_at = ?
          WHERE tenant_id = ? AND sha256 = ? AND claimed_by = ?
            AND state = 'running'`,
        [
          state,
          laterIso(now, delay),
          error ? String(error?.message || error).slice(0, 500) : null,
          nowIso(now),
          claim.tenantId,
          claim.sha256,
          workerId,
        ],
      );
      return { state, attempts: claim.attempts };
    },
    async clear({ tenantId = null } = {}) {
      const result = await driver.run(
        `DELETE FROM capture_processing_claims
          WHERE state <> 'running'${tenantId ? " AND tenant_id = ?" : ""}`,
        tenantId ? [tenantId] : [],
      );
      return Number(result?.rowCount ?? 0);
    },
    async giveUpInterrupted() {
      const at = nowIso(now);
      const result = await driver.run(
        `UPDATE capture_processing_claims
            SET state = 'given_up',
                last_error = COALESCE(last_error, 'interrupted'),
                updated_at = ?
          WHERE state = 'running' AND available_at <= ? AND attempts >= ?`,
        [at, at, MAX_ATTEMPTS],
      );
      return Number(result?.rowCount ?? 0);
    },
  };
}

/**
 * Starts the processing of the captures of a service of heavy work: a
 * `LISTEN` on `astro_capture_work` (its own connection, outside the pool,
 * connected again after a cut), a sweep at once, at every notification and
 * reconnection, and every `sweepIntervalMs`. A sweep queues the images this
 * process may claim (`queueClaimableCaptures`), each claimed before it is
 * processed, page after page. Answers `{ sweep, stop, ready }`: `ready`
 * resolves once the first sweep is done.
 *
 * `store`, `claims` and `processor` are built on `driver` (the process's)
 * unless they are given; a `processor` given is one built with these
 * `claims`. `checked`, `log` and `processOne` are those of the processor
 * built here.
 */
export async function startCaptureWorker({
  driver = null,
  databaseUrl = process.env.ASTRO_PORTAL_DATABASE_URL,
  store = null,
  claims = null,
  processor = null,
  processOne = undefined,
  checked = true,
  log = () => {},
  sweepIntervalMs = SWEEP_INTERVAL_MS,
  listen = true,
  // `(databaseUrl) => client` with `connect`, `query`, `on`, `end`: a test
  // gives a stand-in; by default a `pg` client.
  createListenClient = null,
} = {}) {
  const report = (level, event, message, context) => {
    try {
      log(level, event, message, context);
    } catch {
      // Logging never stops the processing.
    }
  };
  if (!driver) {
    const { databaseDriver } = await import("../persistence/database.js");
    driver = databaseDriver();
  }
  if (!store) {
    const { createCaptureRepository } =
      await import("../persistence/capture-repository.js");
    store = await createCaptureRepository({
      driver,
      dialect: driver.dialect,
      migrate: false,
    });
  }
  claims ??= createCaptureClaims({ driver });
  if (!processor) {
    const { createCaptureProcessor } =
      await import("../captures/capture-processing.js");
    processor = createCaptureProcessor({
      store,
      claims,
      checked,
      log: report,
      ...(processOne ? { processOne } : {}),
    });
  }
  const { captureProcessingIdle } =
    await import("../captures/capture-processing.js");

  let stopped = false;
  let sweeping = null;
  let again = false;
  const sweepOnce = async () => {
    const interrupted = await claims.giveUpInterrupted();
    if (interrupted)
      report(
        "warning",
        "captures.processing.given_up",
        `${interrupted} image(s) no longer processed: their last attempt was interrupted.`,
        { count: interrupted },
      );
    // Page after page while one is full: an image processed leaves the list
    // (its result written, or its claim waiting for its retry), and one
    // another process took is no longer listed, so the pages come to an end.
    for (let page = 0; page < 100 && !stopped; page += 1) {
      const { listed } = await queueClaimableCaptures({
        driver,
        store,
        processor,
        limit: PAGE,
      });
      await captureProcessingIdle();
      if (listed < PAGE) break;
    }
  };
  const sweep = () => {
    if (stopped) return Promise.resolve();
    if (sweeping) {
      again = true;
      return sweeping;
    }
    sweeping = (async () => {
      try {
        do {
          again = false;
          try {
            await sweepOnce();
          } catch (error) {
            report(
              "warning",
              "captures.sweep",
              "The images left without a result were not taken.",
              { message: String(error?.message || error).slice(0, 200) },
            );
          }
        } while (again && !stopped);
      } finally {
        sweeping = null;
      }
    })();
    return sweeping;
  };

  // The notifications: a dedicated connection, as the change bus keeps one.
  let client = null;
  let timer = null;
  let backoff = 1000;
  const connect = async () => {
    if (stopped || !listen || !databaseUrl) return;
    let next;
    if (createListenClient) next = createListenClient(databaseUrl);
    else {
      const { Client } = await import("pg");
      next = new Client({ connectionString: databaseUrl });
    }
    client = next;
    next.on("notification", (message) => {
      if (message?.channel && message.channel !== CAPTURE_WORK_CHANNEL) return;
      void sweep();
    });
    next.on("error", () => {});
    next.on("end", () => {
      if (stopped || client !== next) return;
      client = null;
      retry();
    });
    try {
      await next.connect();
      await next.query(`LISTEN ${CAPTURE_WORK_CHANNEL}`);
      backoff = 1000;
      // Notifications may have been missed while it was not listening.
      void sweep();
    } catch {
      if (client === next) client = null;
      try {
        await next.end();
      } catch {
        // Closed already.
      }
      retry();
    }
  };
  const retry = () => {
    if (stopped) return;
    const delay = backoff;
    backoff = Math.min(backoff * 2, 30_000);
    timer = setTimeout(() => void connect(), delay);
    timer.unref?.();
  };

  const interval = setInterval(() => void sweep(), sweepIntervalMs);
  interval.unref?.();
  await connect();
  const ready = sweep();

  return {
    sweep,
    ready,
    async stop() {
      stopped = true;
      clearInterval(interval);
      if (timer) clearTimeout(timer);
      const open = client;
      client = null;
      if (open)
        try {
          await open.end();
        } catch {
          // Best-effort close.
        }
      await sweeping;
    },
  };
}
