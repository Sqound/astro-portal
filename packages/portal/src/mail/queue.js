import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { databaseDriver } from "../persistence/database.js";
import { CODE_TTL_MS } from "../spaces/codes.js";
import { createFileSender } from "./file.js";
import { registeredMailSender } from "./registry.js";
import { mailSettings } from "./settings.js";
export { mailQueueMode } from "./settings.js";

/**
 * The queue of the outgoing e-mail (table `mail_outbox`, core migration
 * 152): a request never waits for the e-mail service. `send(message)` of a
 * queued sender writes the message in the database and returns; the same
 * process hands it to the real transport right after (no tour to wait
 * for), and every API process sweeps the queue (`startMailDelivery`, from
 * the service's start) for what is due: a message whose attempt failed, or
 * one left by a process that stopped.
 *
 * - Each attempt is claimed by one conditional update (`state` pending, or
 *   a `sending` whose lease ran out, and `available_at` passed): two
 *   processes never hand the same message over twice at the same time. A
 *   process that stops between the transport's acceptance and its own
 *   record leaves the lease to run out, and the message is handed over
 *   again: at least once, never twice by two live processes.
 * - A failed attempt waits longer each time (`RETRY_DELAYS_MS`); after
 *   `MAX_ATTEMPTS` the message is given up and the log says so, by its kind
 *   and its id, never its address, its content or a code.
 * - A message that carries a sign-in code (`meta.code`) is given up once the
 *   code expired: a late code is of no use.
 * - The message is kept encrypted (AES-256-GCM, a key derived from
 *   ASTRO_PORTAL_SIGN_IN_KEY, the row's id as associated data) and only
 *   until it leaves or is given up: the row then keeps its kind, its state,
 *   its count of attempts and its last error, and goes after
 *   `FINISHED_KEEP_MS`.
 *
 * The fake mailbox (`file`) writes on the local disk in a moment and stays
 * direct by default: the tools and tests that read it find the message as
 * soon as the request answers. ASTRO_PORTAL_MAIL_QUEUE=on queues it too,
 * `off` sends every message directly again (`mailQueueMode`).
 */

export const MAX_ATTEMPTS = 6;
/** The wait after the 1st, 2nd… failed attempt. */
export const RETRY_DELAYS_MS = [
  30_000,
  2 * 60_000,
  10 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
];
/** How long an attempt holds its message before another process may take it. */
export const LEASE_MS = 2 * 60_000;
/** The sweep of the due messages, in each API process. */
export const SWEEP_INTERVAL_MS = 15_000;
/** How long a message that left or was given up keeps its row. */
export const FINISHED_KEEP_MS = 7 * 24 * 60 * 60_000;
const SWEEP_BATCH = 20;
const PURGE_EVERY_MS = 60 * 60_000;

const iso = (date) => new Date(date).toISOString();
const later = (date, ms) => new Date(new Date(date).getTime() + ms);
const processId = randomUUID();

const consoleLog = {
  info: (event, message) =>
    console.info(`[Astro Portal] info ${event}: ${message}`),
  warn: (event, message) =>
    console.warn(`[Astro Portal] warning ${event}: ${message}`),
};

// ——— Settings ———

/** Whether a transport of `kind` is queued under `mode`. */
export function queuesMail(mode, kind) {
  if (mode === "off" || mode === "invalid") return false;
  if (mode === "on") return true;
  return kind !== "file";
}

/**
 * `sender` behind the queue when `configuration.mailQueue` queues its kind,
 * else `sender` itself: what `createMailSender` (senders.js) and the
 * hourly work's sender build. `options.driver`: the database of the queue
 * (a driver, or a function giving it), by default the process's.
 */
export function withMailQueue(sender, configuration, options = {}) {
  if (!sender || !queuesMail(configuration?.mailQueue, sender.kind))
    return sender;
  return queuedMailSender(sender, {
    driver: options.driver || (() => databaseDriver()),
    signInKey: configuration?.signInKey ?? null,
    ...(options.clock ? { clock: options.clock } : {}),
  });
}

// ——— The message at rest ———

function signInKeyBytes(value) {
  if (Buffer.isBuffer(value)) return value.length ? value : null;
  if (typeof value === "string" && value.trim()) {
    const bytes = Buffer.from(value.trim(), "base64");
    return bytes.length ? bytes : null;
  }
  return null;
}

/**
 * The key of the messages at rest, derived from the sign-in key
 * (`configuration.signInKey`, else ASTRO_PORTAL_SIGN_IN_KEY), or `null`
 * without one: the message is then kept as it is, for the short time it
 * waits (a private server signing in by password has no sign-in key and
 * sends no code).
 */
export function mailQueueKey(signInKey, env = process.env) {
  const bytes =
    signInKeyBytes(signInKey) || signInKeyBytes(env.ASTRO_PORTAL_SIGN_IN_KEY);
  if (!bytes) return null;
  return Buffer.from(
    hkdfSync("sha256", bytes, Buffer.alloc(0), "astro-portal.mail-outbox", 32),
  );
}

function sealed(key, id, message) {
  const plain = Buffer.from(JSON.stringify(message), "utf8");
  if (!key) return `plain:${plain.toString("base64url")}`;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(id, "utf8"));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")}`;
}

function opened(key, id, payload) {
  const text = String(payload || "");
  if (text.startsWith("plain:"))
    return JSON.parse(Buffer.from(text.slice(6), "base64url").toString("utf8"));
  if (!text.startsWith("v1:") || !key) throw new Error("unreadable");
  const raw = Buffer.from(text.slice(3), "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(id, "utf8"));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([
      decipher.update(raw.subarray(28)),
      decipher.final(),
    ]).toString("utf8"),
  );
}

/** What a row says of its message: a kind, never an address or a content. */
function kindOf(message) {
  const meta = message?.meta || {};
  const kind = typeof meta.kind === "string" ? meta.kind : "";
  if (/^[a-z][a-z0-9_-]{0,40}$/.test(kind)) return kind;
  return meta.code ? "code" : "message";
}

/**
 * The reason an attempt failed, as the log and the row keep it: the
 * transports' own errors (`MailDeliveryError`) name a status, never an
 * address; anything else is told by its name alone.
 */
function reasonOf(error) {
  if (error?.name === "MailDeliveryError" && typeof error.message === "string")
    return error.message
      .replace(/[^\s<>"']+@[^\s<>"']+/g, "<address>")
      .slice(0, 200);
  return `${String(error?.name || "Error").slice(0, 60)}.`;
}

// ——— The process's deliveries ———

// One slot per process, on `globalThis` for the reason `registry.js` gives:
// the routes' bundles and the start share it. It holds the transport the
// sweep hands the messages to (the last one a queued sender was built
// with: the routes' build of it can be `smtp`, which the start never
// loads), and the deliveries in flight.
const slotKey = Symbol.for("astro-portal.mail-queue");
function slot() {
  globalThis[slotKey] ||= { transport: null, inFlight: new Set() };
  return globalThis[slotKey];
}

/** The transport this process hands queued messages to, or `null`. */
export function mailDeliveryTransport() {
  return slot().transport;
}

/** Tests only: forgets the transport of the process. */
export function clearMailDeliveryTransport() {
  slot().transport = null;
}

/** The deliveries this process started and has not finished (tests). */
export async function mailDeliveriesSettled() {
  while (slot().inFlight.size) await Promise.allSettled([...slot().inFlight]);
}

function track(promise) {
  const inFlight = slot().inFlight;
  inFlight.add(promise);
  promise.finally(() => inFlight.delete(promise)).catch(() => {});
  return promise;
}

/**
 * `transport` queued: its `send(message)` writes the message to the queue
 * and resolves (`{ accepted: true, queued: true, id }`) without waiting for
 * the transport, then hands it over at once. It throws only when the
 * message could not be written (the database), as a direct sender throws
 * when it cannot hand it over. Every other member of `transport` (its
 * `kind`, its `directory`…) is kept.
 */
export function queuedMailSender(
  transport,
  {
    driver,
    signInKey = null,
    key = mailQueueKey(signInKey),
    clock = () => new Date(),
    log = consoleLog,
    // Tests only: `false` leaves the message to the sweep, as a process
    // that stopped right after writing it does.
    deliverAtOnce = true,
  } = {},
) {
  if (!transport) return null;
  const driverOf = typeof driver === "function" ? driver : () => driver;
  slot().transport = transport;
  return {
    ...transport,
    queued: true,
    async send(message) {
      const db = await driverOf();
      if (!db) throw new Error("The queue of the e-mail has no database.");
      const id = randomUUID();
      const now = clock();
      const expiresAt = message?.meta?.code ? later(now, CODE_TTL_MS) : null;
      await db.run(
        `INSERT INTO mail_outbox
           (id, kind, payload, state, attempts, available_at, expires_at,
            created_at, updated_at)
         VALUES (?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
        [
          id,
          kindOf(message),
          sealed(key, id, {
            to: message.to,
            // The blind copy waits sealed with the rest, never in a column.
            ...(message.bcc ? { bcc: message.bcc } : {}),
            subject: message.subject,
            text: message.text,
            html: message.html,
            meta: message.meta || {},
          }),
          iso(now),
          expiresAt ? iso(expiresAt) : null,
          iso(now),
          iso(now),
        ],
      );
      if (deliverAtOnce)
        track(
          new Promise((resolve) => setImmediate(resolve)).then(() =>
            deliverQueuedMail({ driver: db, transport, key, clock, log }, id),
          ),
        ).catch(() => {});
      return { accepted: true, queued: true, id };
    },
  };
}

/**
 * Hands the message `id` over to `transport` when it is due and nobody
 * holds it: `sent`, `retry`, `abandoned`, or `skipped` (not due, taken by
 * another process, already finished). Never throws for the transport's
 * failure: it is the attempt's outcome.
 */
export async function deliverQueuedMail(
  {
    driver,
    transport,
    key = mailQueueKey(null),
    clock = () => new Date(),
    log = consoleLog,
  },
  id,
) {
  const now = clock();
  const claimedBy = `${processId}:${randomUUID()}`;
  const claimed = await driver.run(
    `UPDATE mail_outbox
       SET state = 'sending', claimed_by = ?, attempts = attempts + 1,
           available_at = ?, updated_at = ?
     WHERE id = ? AND state IN ('pending', 'sending') AND available_at <= ?`,
    [claimedBy, iso(later(now, LEASE_MS)), iso(now), id, iso(now)],
  );
  if (Number(claimed?.rowCount || 0) !== 1) return "skipped";
  const row = (
    await driver.query(
      `SELECT kind, payload, attempts, expires_at FROM mail_outbox
       WHERE id = ? AND claimed_by = ?`,
      [id, claimedBy],
    )
  ).rows[0];
  if (!row) return "skipped";
  const attempts = Number(row.attempts);
  const kind = String(row.kind);
  const giveUp = async (reason) => {
    await driver.run(
      `UPDATE mail_outbox
         SET state = 'abandoned', payload = NULL, claimed_by = NULL,
             last_error = ?, updated_at = ?
       WHERE id = ? AND claimed_by = ?`,
      [reason, iso(clock()), id, claimedBy],
    );
    log.warn(
      "mail.abandoned",
      `A message (${kind}, ${id.slice(0, 8)}) was given up after ${attempts} attempt(s): ${reason}`,
    );
    return "abandoned";
  };
  if (row.expires_at && String(row.expires_at) <= iso(now))
    return await giveUp("Its code expired before it could leave.");
  let message;
  try {
    message = opened(key, id, row.payload);
  } catch {
    return await giveUp("It can no longer be read (the sign-in key changed?).");
  }
  if (!transport) {
    // Nothing to hand it to in this process: given back at once, unspent,
    // for a process that has one.
    await driver.run(
      `UPDATE mail_outbox
         SET state = 'pending', claimed_by = NULL, attempts = attempts - 1,
             available_at = ?, updated_at = ?
       WHERE id = ? AND claimed_by = ?`,
      [iso(later(now, SWEEP_INTERVAL_MS)), iso(now), id, claimedBy],
    );
    return "skipped";
  }
  try {
    await transport.send(message);
  } catch (error) {
    const reason = reasonOf(error);
    if (attempts >= MAX_ATTEMPTS) return await giveUp(reason);
    const wait =
      RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1];
    await driver.run(
      `UPDATE mail_outbox
         SET state = 'pending', claimed_by = NULL, available_at = ?,
             last_error = ?, updated_at = ?
       WHERE id = ? AND claimed_by = ?`,
      [iso(later(clock(), wait)), reason, iso(clock()), id, claimedBy],
    );
    log.info(
      "mail.retry",
      `A message (${kind}, ${id.slice(0, 8)}) did not leave (attempt ${attempts} of ${MAX_ATTEMPTS}): ${reason} It is tried again in ${Math.round(wait / 1000)} s.`,
    );
    return "retry";
  }
  await driver.run(
    `UPDATE mail_outbox
       SET state = 'sent', payload = NULL, claimed_by = NULL,
           last_error = NULL, updated_at = ?
     WHERE id = ? AND claimed_by = ?`,
    [iso(clock()), id, claimedBy],
  );
  return "sent";
}

/**
 * One sweep: every due message (oldest first, `SWEEP_BATCH` at most) is
 * attempted; the rows finished more than `FINISHED_KEEP_MS` ago go.
 * `{ sent, retried, abandoned, skipped, purged }`.
 */
export async function deliverDueMail({
  driver,
  transport,
  key = mailQueueKey(null),
  clock = () => new Date(),
  log = consoleLog,
  purge = true,
}) {
  const now = clock();
  const due = (
    await driver.query(
      `SELECT id FROM mail_outbox
       WHERE state IN ('pending', 'sending') AND available_at <= ?
       ORDER BY available_at LIMIT ${SWEEP_BATCH}`,
      [iso(now)],
    )
  ).rows;
  const counts = { sent: 0, retried: 0, abandoned: 0, skipped: 0, purged: 0 };
  for (const { id } of due) {
    const outcome = await deliverQueuedMail(
      { driver, transport, key, clock, log },
      String(id),
    );
    if (outcome === "sent") counts.sent += 1;
    else if (outcome === "retry") counts.retried += 1;
    else if (outcome === "abandoned") counts.abandoned += 1;
    else counts.skipped += 1;
  }
  if (purge) {
    const purged = await driver.run(
      `DELETE FROM mail_outbox
       WHERE state IN ('sent', 'abandoned') AND updated_at < ?`,
      [iso(later(now, -FINISHED_KEEP_MS))],
    );
    counts.purged = Number(purged?.rowCount || 0);
  }
  return counts;
}

/**
 * The sweep of this process, every `intervalMs` and once now: `driver()`
 * and `transport()` are read at each tour (the transport a route built
 * replaces the start's own). Returns `stop()`. One tour at a time; a tour
 * that fails is told to the log, at most every ten minutes.
 */
export function startMailDelivery({
  driver,
  transport,
  signInKey = null,
  intervalMs = SWEEP_INTERVAL_MS,
  clock = () => new Date(),
  log = consoleLog,
}) {
  const key = mailQueueKey(signInKey);
  let running = false;
  let lastPurge = 0;
  let lastProblem = 0;
  const tour = async () => {
    if (running) return;
    running = true;
    try {
      const now = clock().getTime();
      const purge = now - lastPurge >= PURGE_EVERY_MS;
      await deliverDueMail({
        driver: await driver(),
        transport: mailDeliveryTransport() || (await transport?.()) || null,
        key,
        clock,
        log,
        purge,
      });
      if (purge) lastPurge = now;
    } catch (error) {
      const now = Date.now();
      if (now - lastProblem >= 10 * 60_000) {
        lastProblem = now;
        log.warn(
          "mail.queue",
          `The queue of the e-mail was not swept (${error?.message || "error"}).`,
        );
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tour(), intervalMs);
  timer.unref?.();
  void tour();
  return () => clearInterval(timer);
}

/**
 * The transport the start can build without the mail library: the fake
 * mailbox, or a sender an extension registered. `null` for `smtp`
 * (the routes' bundles carry it, and register it once they build a sender)
 * and when nothing can be sent.
 */
function startTransport(settings) {
  try {
    if (settings.mailSender === "file")
      return settings.mailFileAllowed
        ? createFileSender({ directory: settings.mailFileDir })
        : null;
    if (["smtp", "disabled", "invalid"].includes(settings.mailSender))
      return null;
    return registeredMailSender(settings.mailSender)?.create(settings) || null;
  } catch {
    return null;
  }
}

/**
 * The sweep of an API process (portal-app/server/start.js), with the
 * settings of the environment and the process's database. The service of
 * heavy work (worker.mjs) never starts it: it sends no e-mail.
 */
export function startMailDeliveryHere({
  env = process.env,
  runtime,
  log,
} = {}) {
  const settings = mailSettings(env, { runtime });
  let transport;
  return startMailDelivery({
    driver: () => databaseDriver(env),
    transport: () => (transport ??= startTransport(settings)),
    signInKey: env.ASTRO_PORTAL_SIGN_IN_KEY,
    ...(log ? { log } : {}),
  });
}
