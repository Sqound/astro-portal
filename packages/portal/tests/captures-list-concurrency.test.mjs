// The owner's list of captures asks the file store a few questions per
// capture (the original's head, the thumbnails of the capture and of its
// images). Read one capture after the other, a page of 50 costs 50 times the
// store's latency; read a few at a time, with the answer in the order of the
// rows, it costs a fraction of it, whatever the store answers.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createOwnerCaptureService } from "../dist/captures/owner-captures.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { capturePathFor } from "../dist/uploads/capture-storage.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { OPEN_SOURCE_PROFILE } from "../dist/capabilities/profiles.js";

const LATENCY_MS = 15;

/** A file store whose every answer takes [LATENCY_MS], counting the calls
 * and how many are in flight at once. */
function slowStore({ failOn = null } = {}) {
  const state = { calls: 0, inFlight: 0, peak: 0 };
  const answer = async (value, reference) => {
    state.calls += 1;
    state.inFlight += 1;
    state.peak = Math.max(state.peak, state.inFlight);
    await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
    state.inFlight -= 1;
    if (failOn && reference?.sha256 === failOn) throw new Error("store down");
    return value;
  };
  return {
    state,
    store: {
      stat: (reference) => answer({ size: 1 }, reference),
      head: (reference) => answer(Buffer.alloc(0), reference),
    },
  };
}

async function withOwner(
  store,
  exercise,
  { captures = 24, sessions = 6, log = () => {} } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "astro-list-concurrency-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(driver, "sqlite");
  const owner = await createOwnerCaptureService({
    driver,
    dialect: "sqlite",
    capabilities: OPEN_SOURCE_PROFILE,
    captureStore: store,
    log,
    sharedCopy: async ({ tenantId, sha256 }) => ({
      path: capturePathFor(tenantId, sha256),
      created: false,
    }),
    showable: async () => true,
  });
  await createCaptureRepository({ driver, dialect: "sqlite", migrate: false });
  const at = "2026-10-11T09:00:00.000Z";
  const tenantId = randomUUID();
  const userId = randomUUID();
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, "Synthetic", at, "Camille"],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "test-only", at],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)",
    [randomUUID(), tenantId, userId, at],
  );
  const sessionIds = [];
  for (let index = 0; index < sessions; index += 1) {
    const sessionId = randomUUID();
    sessionIds.push(sessionId);
    await driver.run(
      "INSERT INTO observation_sessions (id, tenant_id, started_at, created_at) VALUES (?, ?, ?, ?)",
      [sessionId, tenantId, `2026-10-${10 + index}T20:00:00Z`, at],
    );
  }
  const digests = [];
  for (let index = 0; index < captures; index += 1) {
    const id = `capture-${String(index).padStart(3, "0")}`;
    const sha256 = createHash("sha256").update(id).digest("hex");
    digests.push(sha256);
    await driver.run(
      "INSERT INTO captures (id, tenant_id, session_id, original_name, sha256, byte_size, status, stage, visibility, created_at) VALUES (?, ?, ?, ?, ?, 100, 'uploaded', 'finalized', 'private', ?)",
      [
        id,
        tenantId,
        sessionIds[index % sessions],
        `${id}.png`,
        sha256,
        // Newest first by index: capture-000 is the newest.
        new Date(Date.parse(at) + (captures - index) * 60_000).toISOString(),
      ],
    );
    await driver.run(
      "INSERT INTO capture_targets (capture_id, target_id, position) VALUES (?, ?, 0)",
      [id, `target-${index}`],
    );
  }
  try {
    await exercise({ owner, tenantId, userId, digests });
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
}

test("the list reads the file store a few captures at a time, and answers in the order of the rows", async () => {
  const { state, store } = slowStore();
  await withOwner(store, async ({ owner, tenantId, userId }) => {
    const started = performance.now();
    const page = await owner.list({ tenantId, userId, limit: 24 });
    const elapsed = performance.now() - started;
    const serial = state.calls * LATENCY_MS;
    // eslint-disable-next-line no-console
    console.log(
      `PERF owner list, ${page.captures.length} captures, ${state.calls} store calls of ${LATENCY_MS} ms: ${Math.round(elapsed)} ms (${Math.round(serial)} ms one after the other), peak ${state.peak} at once`,
    );
    assert.equal(page.captures.length, 24);
    assert.deepEqual(
      page.captures.map((capture) => capture.id),
      Array.from(
        { length: 24 },
        (unused, index) => `capture-${String(index).padStart(3, "0")}`,
      ),
    );
    // Several at once, never more than the bound.
    assert.ok(state.peak > 1, `peak ${state.peak}`);
    assert.ok(state.peak <= 4, `peak ${state.peak}`);
    // The store's latency is the cost: well under the serial sum.
    assert.ok(
      elapsed < serial * 0.6,
      `${Math.round(elapsed)} ms against ${serial} ms one after the other`,
    );
  });
});

test("a page carries the same captures whatever the concurrency, and the cursor follows the page", async () => {
  const { store } = slowStore();
  await withOwner(store, async ({ owner, tenantId, userId }) => {
    const first = await owner.list({ tenantId, userId, limit: 10 });
    assert.equal(first.captures.length, 10);
    assert.equal(first.hasMore, true);
    const second = await owner.list({
      tenantId,
      userId,
      limit: 10,
      before: first.nextBefore,
    });
    assert.deepEqual(
      [...first.captures, ...second.captures].map((capture) => capture.id),
      Array.from(
        { length: 20 },
        (unused, index) => `capture-${String(index).padStart(3, "0")}`,
      ),
    );
    // Two reads of the same page are the same page.
    const again = await owner.list({ tenantId, userId, limit: 10 });
    assert.deepEqual(
      again.captures.map((capture) => [
        capture.id,
        capture.thumbnail,
        capture.preview,
      ]),
      first.captures.map((capture) => [
        capture.id,
        capture.thumbnail,
        capture.preview,
      ]),
    );
  });
});

test("a store that fails for one capture does not take the others down", async () => {
  const { store } = slowStore({
    failOn: createHash("sha256").update("capture-003").digest("hex"),
  });
  await withOwner(store, async ({ owner, tenantId, userId }) => {
    const page = await owner.list({ tenantId, userId, limit: 8 });
    assert.equal(page.captures.length, 8);
    const byId = new Map(page.captures.map((capture) => [capture.id, capture]));
    assert.equal(byId.get("capture-003").thumbnail, false);
    assert.equal(byId.get("capture-002").thumbnail, true);
    assert.equal(byId.get("capture-004").thumbnail, true);
  });
});

test("a listing says how many captures it read and how long it took", async () => {
  const { store } = slowStore();
  const lines = [];
  await withOwner(
    store,
    async ({ owner, tenantId, userId }) => {
      await owner.list({ tenantId, userId, limit: 6 });
    },
    { log: (level, event, message, context) => lines.push({ event, context }) },
  );
  const measured = lines.filter(
    (line) => line.event === "captures.list.measured",
  );
  assert.equal(measured.length, 1);
  assert.equal(measured[0].context.captures, 6);
  assert.ok(measured[0].context.durationMs >= LATENCY_MS);
});
