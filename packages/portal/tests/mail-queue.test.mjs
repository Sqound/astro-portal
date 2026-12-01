import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MailDeliveryError } from "../dist/mail/errors.js";
import { readFakeMailbox } from "../dist/mail/file.js";
import {
  FINISHED_KEEP_MS,
  LEASE_MS,
  MAX_ATTEMPTS,
  RETRY_DELAYS_MS,
  deliverDueMail,
  mailDeliveriesSettled,
  mailQueueKey,
  queuedMailSender,
  queuesMail,
} from "../dist/mail/queue.js";
import { clearMailSenders, registerMailSender } from "../dist/mail/registry.js";
import { createMailSender } from "../dist/mail/senders.js";
import { mailSettings, mailSettingsProblems } from "../dist/mail/settings.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";
import { onBothBackends } from "./helpers/both-backends.mjs";

// The queue of the outgoing e-mail (mail/queue.js, table mail_outbox): the
// sender answers once the message is written, whatever the transport does;
// a failure is tried again later, then given up and logged without the
// address or the content; two processes never hand one message over twice;
// a stopped process loses nothing. On SQLite and PostgreSQL. Addresses are
// synthetic.

const START = Date.parse("2026-11-20T18:39:00.000Z");
const KEY = Buffer.alloc(32, 7);
const message = (to = "testeur@example.test", meta = {}) => ({
  to,
  subject: "Votre code : 481 207",
  text: "Votre code : 481 207",
  html: "<p>Votre code : 481 207</p>",
  meta: { kind: "beta", language: "fr", code: "481207", ...meta },
});

function fakeClock() {
  const clock = { now: START };
  return {
    clock,
    read: () => new Date(clock.now),
    advance: (ms) => {
      clock.now += ms;
    },
  };
}

/** A transport that records what it takes; `hold()` makes it wait. */
function recordingTransport() {
  const received = [];
  let gate = null;
  let failing = null;
  return {
    received,
    hold() {
      let release;
      gate = new Promise((resolve) => (release = resolve));
      return () => {
        gate = null;
        release();
      };
    },
    fail(error) {
      failing = error;
    },
    transport: {
      kind: "remote",
      async send(sent) {
        if (gate) await gate;
        if (failing) throw failing;
        received.push(sent);
        return { accepted: true };
      },
    },
  };
}

function capturingLog() {
  const lines = [];
  return {
    lines,
    info: (event, text) => lines.push(`info ${event}: ${text}`),
    warn: (event, text) => lines.push(`warning ${event}: ${text}`),
  };
}

const rows = async (driver) =>
  (
    await driver.query(
      "SELECT id, kind, state, attempts, payload, last_error FROM mail_outbox ORDER BY created_at, id",
    )
  ).rows;

onBothBackends(
  "the sender answers before the transport, which takes the message at once",
  async (driver) => {
    const time = fakeClock();
    const fake = recordingTransport();
    const release = fake.hold();
    const sender = queuedMailSender(fake.transport, {
      driver,
      key: KEY,
      clock: time.read,
    });
    assert.equal(sender.kind, "remote");
    const started = performance.now();
    const answer = await sender.send(message());
    assert.ok(performance.now() - started < 1_000);
    assert.equal(answer.queued, true);
    assert.equal(fake.received.length, 0, "the transport is still waiting");
    const [row] = await rows(driver);
    // Kept encrypted while it waits: neither the address nor the code.
    assert.match(String(row.payload), /^v1:/);
    assert.doesNotMatch(String(row.payload), /testeur|481/);
    assert.equal(row.kind, "beta");
    release();
    await mailDeliveriesSettled();
    assert.equal(fake.received.length, 1);
    assert.equal(fake.received[0].to, "testeur@example.test");
    assert.equal(fake.received[0].meta.code, "481207");
    const [sent] = await rows(driver);
    assert.equal(sent.state, "sent");
    assert.equal(sent.attempts, 1);
    assert.equal(sent.payload, null, "nothing of the message is kept");
  },
);

onBothBackends(
  "a failing transport never fails the sender: tried again later, then given up and logged without the address",
  async (driver) => {
    const time = fakeClock();
    const fake = recordingTransport();
    fake.fail(
      new MailDeliveryError(
        "The e-mail service refused the message (HTTP 503) for testeur@example.test.",
      ),
    );
    const log = capturingLog();
    const options = { driver, key: KEY, clock: time.read, log };
    const sender = queuedMailSender(fake.transport, options);
    await sender.send(message("testeur@example.test", { code: undefined }));
    await mailDeliveriesSettled();
    let [row] = await rows(driver);
    assert.equal(row.state, "pending");
    assert.equal(row.attempts, 1);
    assert.match(String(row.last_error), /HTTP 503/);
    assert.doesNotMatch(String(row.last_error), /testeur/);
    // Not due before its wait.
    const sweep = () =>
      deliverDueMail({ ...options, transport: fake.transport });
    assert.equal((await sweep()).skipped + (await sweep()).retried, 0);
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      time.advance(RETRY_DELAYS_MS[attempt - 1] - 1);
      assert.equal((await sweep()).retried, 0, `wait ${attempt} is kept`);
      time.advance(1);
      const counts = await sweep();
      if (attempt < MAX_ATTEMPTS - 1) assert.equal(counts.retried, 1);
      else assert.equal(counts.abandoned, 1);
    }
    [row] = await rows(driver);
    assert.equal(row.state, "abandoned");
    assert.equal(row.attempts, MAX_ATTEMPTS);
    assert.equal(row.payload, null);
    assert.equal(fake.received.length, 0);
    const abandoned = log.lines.filter((line) =>
      line.includes("mail.abandoned"),
    );
    assert.equal(abandoned.length, 1);
    assert.match(abandoned[0], /beta/);
    assert.match(abandoned[0], new RegExp(String(row.id).slice(0, 8)));
    for (const line of log.lines) {
      assert.doesNotMatch(line, /testeur|example\.test|481/);
    }
    // A transport that recovers afterwards sends nothing more.
    fake.fail(null);
    time.advance(24 * 60 * 60_000);
    await sweep();
    assert.equal(fake.received.length, 0);
  },
);

onBothBackends(
  "a blind copy waits sealed with the message and reaches the transport",
  async (driver) => {
    const time = fakeClock();
    const fake = recordingTransport();
    const sender = queuedMailSender(fake.transport, {
      driver,
      key: KEY,
      clock: time.read,
    });
    await sender.send({
      ...message(),
      bcc: "equipe@example.test",
      meta: { kind: "feedback-reply" },
    });
    const [row] = await rows(driver);
    assert.doesNotMatch(String(row.payload), /equipe/);
    await mailDeliveriesSettled();
    assert.equal(fake.received.length, 1);
    assert.equal(fake.received[0].bcc, "equipe@example.test");
    // A message without a copy carries none.
    await sender.send(message("autre@example.test"));
    await mailDeliveriesSettled();
    assert.equal("bcc" in fake.received[1], false);
  },
);

onBothBackends(
  "a code that could not leave in time is given up, not sent late",
  async (driver) => {
    const time = fakeClock();
    const fake = recordingTransport();
    fake.fail(
      new MailDeliveryError(
        "The e-mail service could not be reached (TimeoutError).",
      ),
    );
    const log = capturingLog();
    const options = { driver, key: KEY, clock: time.read, log };
    await queuedMailSender(fake.transport, options).send(message());
    await mailDeliveriesSettled();
    fake.fail(null);
    time.advance(10 * 60_000 + 1);
    const counts = await deliverDueMail({
      ...options,
      transport: fake.transport,
    });
    assert.equal(counts.abandoned, 1);
    assert.equal(fake.received.length, 0);
    assert.match(log.lines.at(-1), /code expired/);
  },
);

onBothBackends(
  "a stopped process loses nothing: the next one sends what was written, and takes over a lease that ran out",
  async (driver) => {
    const time = fakeClock();
    const fake = recordingTransport();
    const options = { driver, key: KEY, clock: time.read, log: capturingLog() };
    // Written, then the process stopped before handing it over.
    await queuedMailSender(fake.transport, {
      ...options,
      deliverAtOnce: false,
    }).send(message("premier@example.test"));
    time.advance(1);
    // Taken by a process that stopped while the transport held it.
    await queuedMailSender(fake.transport, {
      ...options,
      deliverAtOnce: false,
    }).send(message("second@example.test"));
    const [, second] = await rows(driver);
    await driver.run(
      "UPDATE mail_outbox SET state = 'sending', claimed_by = 'gone', attempts = 1, available_at = ? WHERE id = ?",
      [new Date(START + 1 + LEASE_MS).toISOString(), second.id],
    );
    // The next start: what is due leaves, the held one waits for its lease.
    const restarted = { ...options, transport: fake.transport };
    assert.equal((await deliverDueMail(restarted)).sent, 1);
    assert.deepEqual(
      fake.received.map((sent) => sent.to),
      ["premier@example.test"],
    );
    time.advance(LEASE_MS);
    assert.equal((await deliverDueMail(restarted)).sent, 1);
    assert.deepEqual(
      fake.received.map((sent) => sent.to),
      ["premier@example.test", "second@example.test"],
    );
    assert.deepEqual(
      (await rows(driver)).map((row) => [row.state, row.attempts]),
      [
        ["sent", 1],
        ["sent", 2],
      ],
    );
    // The finished rows go after their week.
    time.advance(FINISHED_KEEP_MS + 1);
    assert.equal((await deliverDueMail(restarted)).purged, 2);
    assert.deepEqual(await rows(driver), []);
  },
);

/** Two drivers on one database: two copies of the API. */
async function twoCopies(dialect) {
  if (dialect === "sqlite") {
    const directory = await mkdtemp(join(tmpdir(), "astro-mail-copies-"));
    const databasePath = join(directory, "portal.sqlite");
    const first = createDatabaseDriver({ databasePath });
    await applyMigrations(first, "sqlite");
    const second = createDatabaseDriver({ databasePath });
    return {
      drivers: [first, second],
      async close() {
        await first.close();
        await second.close();
        await rm(directory, { recursive: true, force: true });
      },
    };
  }
  const databaseUrl = process.env.ASTRO_PORTAL_TEST_DATABASE_URL;
  const reset = async () => {
    const admin = PostgresDriver.open(databaseUrl);
    try {
      await admin.run("DROP SCHEMA public CASCADE");
      await admin.run("CREATE SCHEMA public");
    } finally {
      await admin.close();
    }
  };
  await reset();
  const first = createDatabaseDriver({ databaseUrl });
  await applyMigrations(first, "postgres");
  const second = PostgresDriver.open(databaseUrl);
  return {
    drivers: [first, second],
    async close() {
      await first.close();
      await second.close();
      await reset();
    },
  };
}

for (const dialect of ["sqlite", "postgres"])
  test(
    `two copies sweeping at once hand every message over exactly once [${dialect}]`,
    {
      skip:
        dialect === "postgres" && !process.env.ASTRO_PORTAL_TEST_DATABASE_URL,
    },
    async () => {
      const copies = await twoCopies(dialect);
      const [driver, other] = copies.drivers;
      try {
        const time = fakeClock();
        const fake = recordingTransport();
        // A transport slow enough for the two sweeps to overlap.
        const slow = {
          kind: "remote",
          async send(sent) {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return fake.transport.send(sent);
          },
        };
        const log = capturingLog();
        const writer = queuedMailSender(slow, {
          driver,
          key: KEY,
          clock: time.read,
          deliverAtOnce: false,
        });
        const count = 30;
        for (let index = 0; index < count; index += 1)
          await writer.send(
            message(`t${index}@example.test`, { code: undefined }),
          );
        const sweepOn = (db) => async () => {
          let total = 0;
          for (;;) {
            const counts = await deliverDueMail({
              driver: db,
              transport: slow,
              key: KEY,
              clock: time.read,
              log,
            });
            total += counts.sent;
            if (counts.sent + counts.skipped === 0) return total;
          }
        };
        const [first, second] = await Promise.all([
          sweepOn(driver)(),
          sweepOn(other)(),
        ]);
        assert.equal(first + second, count);
        assert.ok(first > 0 && second > 0, "both copies took a share");
        const addresses = fake.received.map((sent) => sent.to);
        assert.equal(addresses.length, count, "nothing was sent twice");
        assert.equal(new Set(addresses).size, count);
        assert.ok((await rows(driver)).every((row) => row.state === "sent"));
      } finally {
        await copies.close();
      }
    },
  );

test("the queue's key comes from the sign-in key; without one the message waits as it is", () => {
  assert.equal(mailQueueKey(null, {}), null);
  const fromBuffer = mailQueueKey(Buffer.alloc(32, 1), {});
  const fromEnv = mailQueueKey(null, {
    ASTRO_PORTAL_SIGN_IN_KEY: Buffer.alloc(32, 1).toString("base64"),
  });
  assert.equal(fromBuffer.length, 32);
  assert.deepEqual(fromBuffer, fromEnv);
  assert.notDeepEqual(fromBuffer, Buffer.alloc(32, 1));
});

test("ASTRO_PORTAL_MAIL_QUEUE: every transport but the fake mailbox by default, all with on, none with off", () => {
  assert.equal(queuesMail("auto", "remote"), true);
  assert.equal(queuesMail("auto", "smtp"), true);
  assert.equal(queuesMail("auto", "file"), false);
  assert.equal(queuesMail(undefined, "remote"), true);
  assert.equal(queuesMail("on", "file"), true);
  assert.equal(queuesMail("off", "remote"), false);
  const runtime = tmpdir();
  assert.equal(mailSettings({}, { runtime }).mailQueue, "auto");
  assert.equal(
    mailSettings({ ASTRO_PORTAL_MAIL_QUEUE: " OFF " }, { runtime }).mailQueue,
    "off",
  );
  const wrong = mailSettings(
    { ASTRO_PORTAL_MAIL_QUEUE: "later", ASTRO_PORTAL_MAIL_SENDER: "file" },
    { runtime },
  );
  assert.equal(wrong.mailQueue, "invalid");
  assert.ok(
    mailSettingsProblems(wrong).includes(
      "ASTRO_PORTAL_MAIL_QUEUE (auto, on, off)",
    ),
  );
});

onBothBackends(
  "createMailSender queues a registered transport, keeps the fake mailbox direct, and the test inbox writes at once",
  async (driver) => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mail-queue-"));
    const fake = recordingTransport();
    clearMailSenders();
    registerMailSender({
      kind: "fake-remote",
      settings: () => ({}),
      problems: () => [],
      create: () => ({ ...fake.transport, kind: "fake-remote" }),
    });
    try {
      const base = {
        mailFileDir: join(directory, "mailbox"),
        mailFileAllowed: true,
        signInKey: KEY,
      };
      const remote = createMailSender(
        { ...base, mailSender: "fake-remote", mailQueue: "auto" },
        { driver },
      );
      assert.equal(remote.kind, "fake-remote");
      assert.equal(remote.queued, true);
      const release = fake.hold();
      await remote.send(message("loin@example.org"));
      assert.equal(fake.received.length, 0);
      release();
      await mailDeliveriesSettled();
      assert.equal(fake.received.length, 1);

      const direct = createMailSender(
        { ...base, mailSender: "fake-remote", mailQueue: "off" },
        { driver },
      );
      assert.equal(direct.queued, undefined);

      const file = createMailSender(
        { ...base, mailSender: "file", mailQueue: "auto" },
        { driver },
      );
      assert.equal(file.queued, undefined);
      await file.send(message("ici@example.test"));
      assert.equal((await readFakeMailbox(base.mailFileDir)).length, 1);

      // Staging: the test domain's messages are written at once, the
      // others wait in the queue.
      const inbox = createMailSender(
        {
          ...base,
          mailSender: "fake-remote",
          mailQueue: "auto",
          testInbox: {
            active: true,
            domain: "audit.example.test",
            directory: join(directory, "inbox"),
            retentionDays: 3,
          },
          testInboxProblems: [],
        },
        { driver },
      );
      const written = await inbox.send(message("ada@audit.example.test"));
      assert.equal(written.testInbox, true);
      const queued = await inbox.send(message("loin@example.org"));
      assert.equal(queued.queued, true);
      await mailDeliveriesSettled();
      assert.equal(fake.received.length, 2);
    } finally {
      clearMailSenders();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
