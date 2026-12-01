import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  captureProcessingIdle,
  createCaptureProcessor,
} from "../dist/captures/capture-processing.js";
import {
  CAPTURE_WORK_CHANNEL,
  MAX_ATTEMPTS,
  PENDING_CAPTURE_WORK_SQL,
  countPendingCaptureWork,
  createCaptureClaims,
  heavyWorkRole,
  notifyCaptureWork,
  queueClaimableCaptures,
  startCaptureWorker,
} from "../dist/heavy-work/kinds-captures.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";
import { onBothBackends, seedSpace } from "./helpers/both-backends.mjs";

// The processing of the captures shared by several processes: the claim of
// each image in the database, its bound on attempts, the count of the work
// left, the sweep of a service of heavy work, its notifications, and two
// processes that never process one image twice.

const at = "2026-11-20T09:00:00.000Z";
const sha = (text) => createHash("sha256").update(text).digest("hex");

async function seeded(driver, count) {
  const tenantId = randomUUID();
  await seedSpace(driver, tenantId, null, at);
  const store = await createCaptureRepository({
    driver,
    dialect: driver.dialect,
    migrate: false,
  });
  const captures = [];
  for (let index = 0; index < count; index += 1) {
    const { capture } = await store.insertCaptureWithTargets({
      id: randomUUID(),
      tenantId,
      originalName: `M${index + 1}.png`,
      sha256: sha(`${tenantId}-${index}`),
      byteSize: 100 + index,
      createdAt: new Date(Date.parse(at) + index * 1000).toISOString(),
    });
    captures.push(capture);
  }
  return { tenantId, store, captures };
}

/** A processing that writes what an image's processing writes, and says so. */
function recording(seen, { delayMs = 0 } = {}) {
  return async ({ store, tenantId, capture, variant }) => {
    const sha256 = variant?.sha256 ?? capture.sha256;
    seen.push(sha256);
    if (delayMs) await sleep(delayMs);
    await store.recordAutomaticCheck(
      tenantId,
      capture.id,
      { result: "sky", reason: null, at },
      { onlyIfPending: true },
    );
    await store.recordVariantDimensions(tenantId, sha256, {
      width: 10,
      height: 10,
    });
  };
}

async function until(condition, { timeoutMs = 10_000, what = "it" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(20);
  }
  assert.fail(`${what} did not happen within ${timeoutMs} ms`);
}

test("the role: all by default and on SQLite, api or worker under PostgreSQL, anything else all with its reason", () => {
  const role = (value, dialect = "postgres") =>
    heavyWorkRole({
      env: value == null ? {} : { ASTRO_PORTAL_HEAVY_WORK_ROLE: value },
      dialect,
    });
  assert.deepEqual(role(null), { role: "all", problem: null });
  assert.deepEqual(role(" Worker "), { role: "worker", problem: null });
  assert.deepEqual(role("api"), { role: "api", problem: null });
  assert.equal(role("all", "sqlite").role, "all");
  assert.equal(role("api", "sqlite").role, "all");
  assert.match(role("api", "sqlite").problem, /needs PostgreSQL/);
  assert.equal(role("both").role, "all");
  assert.match(role("both").problem, /is not a role/);
});

test("the count for the scaling rule is one query without a parameter", () => {
  assert.doesNotMatch(PENDING_CAPTURE_WORK_SQL, /\?/);
  assert.match(PENDING_CAPTURE_WORK_SQL, /^SELECT count\(\*\) AS pending/);
});

onBothBackends(
  "a claim is taken once, waits after its processing, and an image whose processing fails is given up after its attempts",
  async (driver) => {
    let clock = Date.parse("2026-11-20T10:00:00.000Z");
    const now = () => clock;
    const { tenantId, captures } = await seeded(driver, 2);
    const [first, second] = captures;
    const one = createCaptureClaims({ driver, workerId: "one", now });
    const two = createCaptureClaims({ driver, workerId: "two", now });
    const key = (capture) => ({
      tenantId,
      sha256: capture.sha256,
      captureId: capture.id,
    });

    // Nothing processed yet: both images are work left.
    assert.equal(await countPendingCaptureWork(driver, { now }), 2);
    const claim = await one.claim(key(first));
    assert.equal(claim.attempts, 1);
    assert.equal(await two.claim(key(first)), null, "held by the other");
    // Held, it is still work left: the service stays up while it works.
    assert.equal(await countPendingCaptureWork(driver, { now }), 2);
    assert.deepEqual(await one.finish(claim), { state: "done", attempts: 1 });
    // Still without a result: it waits an hour before it is taken again.
    assert.equal(await countPendingCaptureWork(driver, { now }), 1);
    assert.equal(await two.claim(key(first)), null);
    clock += 60 * 60_000;
    assert.equal(await countPendingCaptureWork(driver, { now }), 2);
    assert.equal((await two.claim(key(first))).attempts, 2);

    // A processing that fails, again and again: taken after a delay each
    // time, then given up, its last error kept.
    let failing = await one.claim(key(second));
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      assert.equal(
        (await one.finish(failing, { error: new Error("decoder crashed") }))
          .state,
        "failed",
      );
      assert.equal(await one.claim(key(second)), null, "not at once");
      clock += 5 * 60_000 * attempt;
      failing = await one.claim(key(second));
      assert.equal(failing.attempts, attempt + 1);
    }
    assert.deepEqual(
      await one.finish(failing, { error: new Error("decoder crashed") }),
      { state: "given_up", attempts: MAX_ATTEMPTS },
    );
    clock += 24 * 60 * 60_000;
    assert.equal(await one.claim(key(second)), null, "never again");
    const row = (
      await driver.query(
        "SELECT state, attempts, last_error FROM capture_processing_claims WHERE sha256 = ?",
        [second.sha256],
      )
    ).rows[0];
    assert.deepEqual(
      { ...row, attempts: Number(row.attempts) },
      {
        state: "given_up",
        attempts: MAX_ATTEMPTS,
        last_error: "decoder crashed",
      },
    );
    // Left, it is no longer work; the first image is, its lease run out.
    assert.equal(await countPendingCaptureWork(driver, { now }), 1);

    // A recheck forgets the claims nobody holds.
    assert.equal(await one.clear({ tenantId }), 1);
    assert.equal(await countPendingCaptureWork(driver, { now }), 2);
  },
);

onBothBackends(
  "a process stopped in the middle: its claim is taken again after the lease, and the last attempt interrupted is given up",
  async (driver) => {
    let clock = Date.parse("2026-11-20T10:00:00.000Z");
    const now = () => clock;
    const { tenantId, captures } = await seeded(driver, 1);
    const key = {
      tenantId,
      sha256: captures[0].sha256,
      captureId: captures[0].id,
    };
    const claims = createCaptureClaims({ driver, workerId: "w", now });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const claim = await claims.claim(key);
      assert.equal(claim.attempts, attempt);
      // The process dies here: no `finish`. The lease runs out.
      assert.equal(await claims.claim(key), null);
      clock += 15 * 60_000;
    }
    assert.equal(await claims.claim(key), null, "its attempts are spent");
    assert.equal(await countPendingCaptureWork(driver, { now }), 0);
    assert.equal(await claims.giveUpInterrupted(), 1);
    const row = (
      await driver.query(
        "SELECT state, last_error FROM capture_processing_claims",
      )
    ).rows[0];
    assert.deepEqual(
      { ...row },
      { state: "given_up", last_error: "interrupted" },
    );
  },
);

onBothBackends(
  "the count of the work left is 0 on an empty database, and counts the alternative images and the sizes never read",
  async (driver) => {
    assert.equal(await countPendingCaptureWork(driver), 0);
    if (driver.dialect === "postgres")
      assert.equal(
        Number((await driver.query(PENDING_CAPTURE_WORK_SQL)).rows[0].pending),
        0,
      );
    const { tenantId, store, captures } = await seeded(driver, 1);
    assert.equal(await countPendingCaptureWork(driver), 1);
    if (driver.dialect === "postgres")
      assert.equal(
        Number((await driver.query(PENDING_CAPTURE_WORK_SQL)).rows[0].pending),
        1,
      );
    await store.recordAutomaticCheck(tenantId, captures[0].id, {
      result: "sky",
      reason: null,
      at,
    });
    // Checked, but its size never read: still work.
    assert.equal(await countPendingCaptureWork(driver), 1);
    await store.recordVariantDimensions(tenantId, captures[0].sha256, {
      width: 4,
      height: 3,
    });
    assert.equal(await countPendingCaptureWork(driver), 0);
  },
);

onBothBackends(
  "a worker's sweep processes each image left once, and its periodic sweep takes what a lost notification leaves",
  async (driver) => {
    const { store, captures } = await seeded(driver, 5);
    const seen = [];
    const worker = await startCaptureWorker({
      driver,
      store,
      listen: false,
      sweepIntervalMs: 100,
      processOne: recording(seen),
    });
    try {
      await worker.ready;
      assert.deepEqual(
        [...seen].sort(),
        captures.map((capture) => capture.sha256).sort(),
      );
      assert.equal(await countPendingCaptureWork(driver), 0);
      // An upload whose notification never came: no listening at all here.
      const { captures: later } = await seeded(driver, 1);
      await until(() => seen.includes(later[0].sha256), {
        what: "the periodic sweep",
      });
      await captureProcessingIdle();
      assert.equal(seen.length, 6, "each image once");
      assert.equal(await countPendingCaptureWork(driver), 0);
    } finally {
      await worker.stop();
    }
  },
);

onBothBackends(
  "a processor without claims is the processing of before: queueClaimableCaptures is the worker's only",
  async (driver) => {
    // A processor with claims passes over an image another process holds.
    const { tenantId, store, captures } = await seeded(driver, 2);
    const other = createCaptureClaims({ driver, workerId: "other" });
    await other.claim({
      tenantId,
      sha256: captures[0].sha256,
      captureId: captures[0].id,
    });
    const seen = [];
    const processor = createCaptureProcessor({
      store,
      claims: createCaptureClaims({ driver, workerId: "this" }),
      processOne: recording(seen),
    });
    const { listed } = await queueClaimableCaptures({
      driver,
      store,
      processor,
    });
    await captureProcessingIdle();
    assert.equal(listed, 1, "the held image is not listed");
    assert.deepEqual(seen, [captures[1].sha256]);
  },
);

const databaseUrl = process.env.ASTRO_PORTAL_TEST_DATABASE_URL;
const onPostgres = { skip: !databaseUrl };

async function freshPostgres() {
  if (!/\/astro_test(?:_[0-9a-z_]+)?(?:\?|$)/.test(databaseUrl))
    throw new Error("ASTRO_PORTAL_TEST_DATABASE_URL must target astro_test_*.");
  const reset = PostgresDriver.open(databaseUrl);
  try {
    await reset.run("DROP SCHEMA public CASCADE");
    await reset.run("CREATE SCHEMA public");
  } finally {
    await reset.close();
  }
  const driver = createDatabaseDriver({ databaseUrl });
  await applyMigrations(driver, "postgres");
  return driver;
}

test(
  "a notification wakes a worker at once [PostgreSQL]",
  onPostgres,
  async () => {
    const driver = await freshPostgres();
    const seen = [];
    const worker = await startCaptureWorker({
      driver,
      databaseUrl,
      // No periodic sweep within the test: only the notification can wake it.
      sweepIntervalMs: 60 * 60_000,
      processOne: recording(seen),
    });
    try {
      await worker.ready;
      // Its LISTEN is in place once a notification sent now reaches it: wait
      // for the channel to have a listener.
      await until(
        async () =>
          Number(
            (
              await driver.query(
                "SELECT count(*) AS n FROM pg_stat_activity WHERE query = ?",
                [`LISTEN ${CAPTURE_WORK_CHANNEL}`],
              )
            ).rows[0].n,
          ) > 0,
        { what: "the LISTEN" },
      );
      const { tenantId, captures } = await seeded(driver, 1);
      assert.equal(await notifyCaptureWork(driver, { tenantId }), true);
      await until(() => seen.includes(captures[0].sha256), {
        what: "the notified processing",
      });
    } finally {
      await worker.stop();
      await driver.close();
    }
  },
);

test(
  "two services of heavy work, two processes: every image processed exactly once [PostgreSQL]",
  onPostgres,
  async () => {
    const driver = await freshPostgres();
    const directory = await mkdtemp(join(tmpdir(), "capture-claims-"));
    const linesPath = join(directory, "lines.txt");
    const goPath = join(directory, "go");
    await writeFile(linesPath, "");
    try {
      const { captures } = await seeded(driver, 40);
      const script = fileURLToPath(
        new URL("./helpers/capture-worker-process.mjs", import.meta.url),
      );
      const children = ["a", "b"].map((label) => {
        const child = spawn(
          process.execPath,
          [script, databaseUrl, linesPath, goPath, label],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        const ready = new Promise((resolve, reject) => {
          child.stdout.on("data", (chunk) => {
            if (String(chunk).includes("ready")) resolve();
          });
          child.on("error", reject);
        });
        const exited = new Promise((resolve) => child.on("exit", resolve));
        return { ready, exited };
      });
      await Promise.all(children.map((child) => child.ready));
      await writeFile(goPath, "go");
      const codes = await Promise.all(children.map((child) => child.exited));
      assert.deepEqual(codes, [0, 0]);
      const lines = (await readFile(linesPath, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" "));
      const counts = new Map();
      for (const [, , digest] of lines)
        counts.set(digest, (counts.get(digest) ?? 0) + 1);
      assert.equal(lines.length, 40, "40 processings for 40 images");
      for (const capture of captures)
        assert.equal(counts.get(capture.sha256), 1, "each image once");
      const byProcess = new Set(lines.map(([label]) => label));
      assert.deepEqual([...byProcess].sort(), ["a", "b"], "both took a share");
      assert.equal(await countPendingCaptureWork(driver), 0);
    } finally {
      await driver.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
