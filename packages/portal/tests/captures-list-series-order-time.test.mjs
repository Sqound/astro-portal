// CAPTURES-SERIES-3: in the owner's list of captures the main capture of a
// target comes first among the captures of its night, then the others by
// date, and the card of a capture of a series says its own integration —
// « M45 principale 3 h 34, secondaire 6 min » — never the target's total;
// a capture whose series does not say its time says nothing.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import { createOwnerCaptureService } from "../dist/captures/owner-captures.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { capturePathFor } from "../dist/uploads/capture-storage.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { OPEN_SOURCE_PROFILE } from "../dist/capabilities/profiles.js";

await registerJsx();
const { cardWhen } = await import("portal/components/manage/CapturesTab.js");
const { capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");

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
const UNSAID = {
  filter: "Ha",
  exposureSeconds: 60,
  gain: 100,
  binning: 1,
  frames: null,
  totalSeconds: null,
};

async function withOwner(exercise) {
  const directory = await mkdtemp(join(tmpdir(), "astro-series-order-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(driver, "sqlite");
  const owner = await createOwnerCaptureService({
    driver,
    dialect: "sqlite",
    capabilities: OPEN_SOURCE_PROFILE,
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
  const sessionId = randomUUID();
  await driver.run(
    "INSERT INTO observation_sessions (id, tenant_id, started_at, created_at) VALUES (?, ?, ?, ?)",
    [sessionId, tenantId, "2026-10-10T20:00:00Z", at],
  );
  const add = async (
    id,
    { target, series = null, createdAt, main = false },
  ) => {
    await driver.run(
      "INSERT INTO captures (id, tenant_id, session_id, original_name, sha256, byte_size, status, stage, visibility, created_at, series_json, series_key, target_main) VALUES (?, ?, ?, ?, ?, 100, 'uploaded', 'finalized', 'private', ?, ?, ?, ?)",
      [
        id,
        tenantId,
        sessionId,
        `${id}.png`,
        createHash("sha256").update(id).digest("hex"),
        createdAt,
        series ? JSON.stringify(series) : null,
        series ? `${id}-key` : null,
        main ? 1 : null,
      ],
    );
    await driver.run(
      "INSERT INTO capture_targets (capture_id, target_id, position) VALUES (?, ?, 0)",
      [id, target],
    );
  };
  try {
    await exercise({ owner, add, tenantId, userId });
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
}

test("the main capture of a target first, the others by date, the order between targets kept", async () => {
  await withOwner(async ({ owner, add, tenantId, userId }) => {
    // Newest first, as the list reads them: the secondary of M45 is the newest.
    await add("m45-short", {
      target: "m45",
      series: SHORT,
      createdAt: "2026-10-11T12:00:00.000Z",
    });
    await add("m31", { target: "m31", createdAt: "2026-10-11T11:00:00.000Z" });
    await add("m45-long", {
      target: "m45",
      series: LONG,
      createdAt: "2026-10-11T10:00:00.000Z",
    });
    await add("m45-mid", {
      target: "m45",
      series: UNSAID,
      createdAt: "2026-10-11T10:30:00.000Z",
    });
    const { captures } = await owner.list({ tenantId, userId });
    assert.deepEqual(
      captures.map((capture) => capture.id),
      ["m45-long", "m45-short", "m45-mid", "m31"],
    );
    // The owner's choice of main wins.
    await add("chosen", {
      target: "m42",
      series: SHORT,
      createdAt: "2026-10-11T08:00:00.000Z",
      main: true,
    });
    await add("longer", {
      target: "m42",
      series: LONG,
      createdAt: "2026-10-11T08:30:00.000Z",
    });
    const again = (await owner.list({ tenantId, userId })).captures.map(
      (capture) => capture.id,
    );
    assert.ok(again.indexOf("chosen") < again.indexOf("longer"));
  });
});

test("a capture of a series says its own integration; unknown, nothing — never the target's total", async () => {
  await withOwner(async ({ owner, add, tenantId, userId }) => {
    await add("m45-long", {
      target: "m45",
      series: LONG,
      createdAt: "2026-10-11T10:00:00.000Z",
    });
    await add("m45-short", {
      target: "m45",
      series: SHORT,
      createdAt: "2026-10-11T12:00:00.000Z",
    });
    await add("m45-unsaid", {
      target: "m45",
      series: UNSAID,
      createdAt: "2026-10-11T11:00:00.000Z",
    });
    await add("alone", {
      target: "m31",
      series: LONG,
      createdAt: "2026-10-11T09:00:00.000Z",
    });
    const byId = new Map(
      (await owner.list({ tenantId, userId })).captures.map((capture) => [
        capture.id,
        capture,
      ]),
    );
    assert.equal(byId.get("m45-long").integrationMinutes, 215);
    assert.equal(byId.get("m45-short").integrationMinutes, 6);
    assert.equal(byId.get("m45-unsaid").integrationMinutes, null);
    // The target's total sits beside them, `null` here: the night is not debriefed.
    for (const id of ["m45-long", "m45-short", "m45-unsaid"])
      assert.equal(byId.get(id).targetIntegrationMinutes, null, id);
    // A lone series keeps the rule of before: no field of its own.
    assert.equal("targetIntegrationMinutes" in byId.get("alone"), false);
    // The card says nothing for the unknown, not « non noté » nor a total.
    const copy = capturesCopyFor("fr");
    const when = (capture) =>
      cardWhen({ ...capture, detail: { night: "2026-10-10" } }, copy, "fr");
    assert.match(when(byId.get("m45-short")), /Intégration 6\smin/);
    assert.doesNotMatch(when(byId.get("m45-unsaid")), /Intégration/);
    assert.match(when(byId.get("alone")), /Intégration/);
  });
});
