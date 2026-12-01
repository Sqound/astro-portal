// CAPTURES-SERIES-3: the public gallery shows one tile per target and night.
// A target with several captures in a session (one per series of poses) shows
// its main capture only — the owner's choice, else the longest series; the
// others stay reachable by their own address. A capture without a series
// keeps its own tile, as before.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPublicGalleryService } from "../dist/captures/public-gallery.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { capturePathFor } from "../dist/uploads/capture-storage.js";

const at = "2026-10-14T09:00:00.000Z";
const LONG = {
  filter: "IRCUT",
  exposureSeconds: 30,
  gain: 200,
  binning: 1,
  frames: 429,
  totalSeconds: 12870,
};
const SHORT = {
  filter: "IRCUT",
  exposureSeconds: 10,
  gain: 200,
  binning: 1,
  frames: 36,
  totalSeconds: 360,
};

async function withGallery(exercise) {
  const directory = await mkdtemp(join(tmpdir(), "astro-one-tile-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(driver, "sqlite");
  const gallery = await createPublicGalleryService({
    driver,
    sharedCopy: async ({ tenantId, sha256 }) => ({
      path: capturePathFor(tenantId, sha256),
    }),
    imageSize: async () => null,
  });
  try {
    await exercise({ driver, gallery });
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
}

async function space(driver) {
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
  const sessionId = randomUUID();
  await driver.run(
    "INSERT INTO observation_sessions (id, tenant_id, started_at, created_at) VALUES (?, ?, ?, ?)",
    [sessionId, tenantId, "2026-10-10T20:00:00Z", at],
  );
  return { tenantId, sessionId };
}

async function capture(
  driver,
  { tenantId, sessionId },
  { id, target = "m45", series = null, main = false, createdAt = at },
) {
  const sha = createHash("sha256").update(id).digest("hex");
  await driver.run(
    "INSERT INTO captures (id, tenant_id, session_id, original_name, sha256, byte_size, status, stage, visibility, created_at, series_json, series_key, target_main) VALUES (?, ?, ?, ?, ?, 100, 'uploaded', 'finalized', 'public', ?, ?, ?, ?)",
    [
      id,
      tenantId,
      sessionId,
      `${id}.png`,
      sha,
      createdAt,
      series ? JSON.stringify(series) : null,
      series ? `k${series.exposureSeconds}` : null,
      main ? 1 : null,
    ],
  );
  await driver.run(
    "INSERT INTO capture_targets (capture_id, target_id, position) VALUES (?, ?, 0)",
    [id, target],
  );
}

const idsOf = async (gallery) =>
  (await gallery.list({ all: true })).captures.map((entry) => entry.id).sort();

test("two series of one target and night: one tile, the longest series; the secondary stays reachable by its address", async () => {
  await withGallery(async ({ driver, gallery }) => {
    const owner = await space(driver);
    await capture(driver, owner, { id: "long", series: LONG });
    await capture(driver, owner, {
      id: "short",
      series: SHORT,
      createdAt: "2026-10-14T09:05:00.000Z",
    });
    const list = await gallery.list({ all: true });
    assert.deepEqual(await idsOf(gallery), ["long"]);
    assert.equal(list.publicTotal, 1);
    assert.equal((await gallery.get({ captureId: "short" }))?.id, "short");
  });
});

test("the owner's choice of the main capture wins over the longest series", async () => {
  await withGallery(async ({ driver, gallery }) => {
    const owner = await space(driver);
    await capture(driver, owner, { id: "long", series: LONG });
    await capture(driver, owner, { id: "short", series: SHORT, main: true });
    assert.deepEqual(await idsOf(gallery), ["short"]);
  });
});

test("another target, another night and a capture without series keep their own tiles", async () => {
  await withGallery(async ({ driver, gallery }) => {
    const owner = await space(driver);
    await capture(driver, owner, { id: "long", series: LONG });
    await capture(driver, owner, { id: "short", series: SHORT });
    await capture(driver, owner, { id: "other", target: "m31", series: SHORT });
    await capture(driver, owner, { id: "plain-1", target: "m42" });
    await capture(driver, owner, { id: "plain-2", target: "m42" });
    const night = await space(driver);
    await capture(driver, night, { id: "later", series: SHORT });
    assert.deepEqual(await idsOf(gallery), [
      "later",
      "long",
      "other",
      "plain-1",
      "plain-2",
    ]);
  });
});

test("a private main capture leaves the public secondary as the tile of the target", async () => {
  await withGallery(async ({ driver, gallery }) => {
    const owner = await space(driver);
    await capture(driver, owner, { id: "long", series: LONG });
    await capture(driver, owner, { id: "short", series: SHORT });
    await driver.run(
      "UPDATE captures SET visibility = 'private' WHERE id = 'long'",
      [],
    );
    assert.deepEqual(await idsOf(gallery), ["short"]);
  });
});
