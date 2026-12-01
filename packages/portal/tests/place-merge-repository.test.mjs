import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPlaceResourceService } from "../dist/api/place-resources.js";
import { subscribe } from "../dist/api/change-bus.js";
import { knownPlacesOf } from "../dist/journal/journal-repository.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";

// The merge of two places, as the service does it (PLACES-MERGE-01; `v1.md`
// « Places », « Merge »): one transaction that keeps every horizon, moves the
// sky measures (the most recent of a night wins), repoints the default place
// and the plans to execute (a new revision; the plans executed keep their
// copy), leaves a tombstone that says where the place went (never brought
// back, kept while a plan names it, read by the Journal), answers a replay
// without doing anything again, and refuses the same place twice, a place of
// another space and a place already merged elsewhere. On SQLite and, when a
// throwaway database is given, on PostgreSQL.

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-merge.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const twoPosts = fixture.cases.find((entry) => entry.id === "two-posts");

const NOW = "2026-11-07T10:00:00.000Z";
const later = (minutes) =>
  new Date(Date.parse(NOW) + minutes * 60_000).toISOString();

async function seedIdentity(driver, tenantId, userId) {
  await driver.run(
    "INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)",
    [tenantId, `Observatory ${tenantId}`, NOW],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "scrypt$test", NOW],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [randomUUID(), tenantId, userId, "owner", NOW],
  );
}

async function insertPlan(
  driver,
  { tenantId, userId, location, status = "pending", frozen = false, date },
) {
  const id = randomUUID();
  await driver.run(
    "INSERT INTO plans (id, tenant_id, created_by_user_id, client_id, plan_date, name, location_json, status, created_at, updated_at, deleted_at, revision, payload_json, frozen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)",
    [
      id,
      tenantId,
      userId,
      `client-${id}`,
      date,
      `Nuit du ${date}`,
      JSON.stringify(location),
      status,
      NOW,
      NOW,
      JSON.stringify({ id: `client-${id}`, location, revision: 1 }),
      frozen ? NOW : null,
    ],
  );
  return id;
}

async function insertMeasure(driver, { tenantId, placeId, night, sqm, at }) {
  await driver.run(
    `INSERT INTO place_sky_measures
       (id, tenant_id, place_id, night, sqm, pose_count, method_version, observed_at, session_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 10, 'astro-sync-sky/1', ?, NULL, ?, ?)`,
    [randomUUID(), tenantId, placeId, night, sqm, at, at, at],
  );
}

const placeBody = (place, editedAt) => {
  const { editedAt: _editedAt, horizonMask: _mask, id: _id, ...rest } = place;
  return { ...rest, editedAt };
};

async function exercise(driver) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const otherTenant = randomUUID();
  const otherUser = randomUUID();
  await seedIdentity(driver, tenantId, userId);
  await seedIdentity(driver, otherTenant, otherUser);
  const clock = { now: NOW };
  const service = await createPlaceResourceService({
    driver,
    now: () => clock.now,
  });
  const signals = [];
  const unsubscribe = subscribe(tenantId, (event) => signals.push(event));
  try {
    const { kept: balcon, absorbed: jardin } = twoPosts;
    const write = (id, place, editedAt, tenant = tenantId, user = userId) =>
      service.write({
        tenantId: tenant,
        userId: user,
        placeId: id,
        body: placeBody(place, editedAt),
      });
    await write("balcon", balcon, later(-60));
    await write("jardin", jardin, later(-120));
    await write("ailleurs", { ...balcon, name: "Ailleurs" }, later(-30));
    await write(
      "voisin",
      { ...jardin, name: "Voisin" },
      later(-30),
      otherTenant,
      otherUser,
    );
    await service.setDefault({
      tenantId,
      userId,
      body: { placeId: "jardin", editedAt: later(-10) },
    });
    // The sky: one night only at the jardin, one night at both (the jardin's
    // more recent), one night at both (the balcon's more recent).
    await insertMeasure(driver, {
      tenantId,
      placeId: "jardin",
      night: "2026-10-01",
      sqm: 20.1,
      at: "2026-10-01T22:00:00.000Z",
    });
    await insertMeasure(driver, {
      tenantId,
      placeId: "jardin",
      night: "2026-10-02",
      sqm: 20.4,
      at: "2026-10-02T23:00:00.000Z",
    });
    await insertMeasure(driver, {
      tenantId,
      placeId: "balcon",
      night: "2026-10-02",
      sqm: 19.9,
      at: "2026-10-02T21:00:00.000Z",
    });
    await insertMeasure(driver, {
      tenantId,
      placeId: "jardin",
      night: "2026-10-03",
      sqm: 18.0,
      at: "2026-10-03T20:00:00.000Z",
    });
    await insertMeasure(driver, {
      tenantId,
      placeId: "balcon",
      night: "2026-10-03",
      sqm: 21.0,
      at: "2026-10-03T23:30:00.000Z",
    });
    const jardinCopy = {
      id: "jardin",
      name: "Jardin de la maison",
      latitude: jardin.latitude,
      longitude: jardin.longitude,
      horizon: { id: "h-jardin", name: "Horizon" },
      horizonMask: jardin.horizons[0].mask,
    };
    const pending = await insertPlan(driver, {
      tenantId,
      userId,
      location: jardinCopy,
      date: "2026-11-12",
    });
    const frozen = await insertPlan(driver, {
      tenantId,
      userId,
      location: jardinCopy,
      frozen: true,
      date: "2026-11-07",
    });
    const executed = await insertPlan(driver, {
      tenantId,
      userId,
      location: jardinCopy,
      status: "executed",
      date: "2026-10-02",
    });

    // A merge is not a deletion: the plan to execute refuses a deletion…
    await assert.rejects(
      service.remove({ tenantId, userId, placeId: "jardin" }),
      (error) => error.code === "place_in_use",
    );
    // …and the refusals of a merge.
    const merge = (placeId, absorbedPlaceId, editedAt = later(0)) =>
      service.merge({
        tenantId,
        userId,
        placeId,
        body: { absorbedPlaceId, editedAt },
      });
    await assert.rejects(
      merge("balcon", "balcon"),
      (error) => error.code === "invalid_request" && error.status === 400,
    );
    await assert.rejects(
      merge("balcon", "voisin"),
      (error) => error.code === "place_not_found" && error.status === 404,
      "a place of another space is not found",
    );
    await assert.rejects(
      merge("nowhere", "jardin"),
      (error) => error.code === "place_not_found",
    );
    await assert.rejects(
      service.merge({ tenantId, userId, placeId: "balcon", body: {} }),
      (error) => error.code === "invalid_request",
    );

    signals.length = 0;
    const answer = await merge("balcon", "jardin", later(0));
    assert.equal(answer.applied, true);
    assert.deepEqual(
      answer.place.horizons,
      twoPosts.expected.place.horizons,
      "both horizons kept, named after their places",
    );
    assert.deepEqual(
      answer.place.horizonMask,
      twoPosts.expected.place.horizonMask,
    );
    assert.equal(answer.place.name, "Balcon");
    assert.equal(answer.place.editedAt, later(0));
    assert.equal(answer.repointed.defaultPlace, true);
    assert.equal(answer.repointed.skyMeasures, 2);
    assert.deepEqual(
      answer.repointed.pendingPlans.map((plan) => plan.planId),
      [pending],
    );
    assert.deepEqual(answer.droppedHorizons, []);
    assert.deepEqual(
      answer.place.usage.pendingPlans.map((plan) => plan.planId),
      [pending],
    );
    assert.deepEqual(signals.at(-1).domains, ["places", "plans"]);

    // The list: the jardin gone, said merged; the default place repointed.
    const list = await service.list({ tenantId });
    assert.deepEqual(
      list.places.map((place) => place.id),
      ["balcon", "ailleurs"],
    );
    assert.equal(list.defaultPlaceId, "balcon");
    assert.deepEqual(list.merged, [
      { placeId: "jardin", mergedInto: "balcon", mergedAt: NOW },
    ]);
    await assert.rejects(
      service.get({ tenantId, placeId: "jardin" }),
      (error) => error.code === "place_not_found",
    );

    // The sky measures: one per night under the balcon, the most recent.
    const measures = (
      await driver.query(
        "SELECT place_id, night, sqm FROM place_sky_measures WHERE tenant_id = ? ORDER BY night",
        [tenantId],
      )
    ).rows.map((row) => [row.place_id, row.night, Number(row.sqm)]);
    assert.deepEqual(measures, [
      ["balcon", "2026-10-01", 20.1],
      ["balcon", "2026-10-02", 20.4],
      ["balcon", "2026-10-03", 21],
    ]);

    // The plans: the one to execute repointed (a new revision, its history
    // kept), the frozen one and the executed one as they were.
    const planRow = async (id) =>
      (
        await driver.query(
          "SELECT location_json, revision, payload_json FROM plans WHERE id = ?",
          [id],
        )
      ).rows[0];
    const repointed = await planRow(pending);
    const location = JSON.parse(repointed.location_json);
    assert.equal(location.id, "balcon");
    assert.equal(location.name, "Balcon");
    assert.deepEqual(location.horizon, {
      id: "h-jardin",
      name: "Jardin de la maison",
    });
    assert.deepEqual(location.horizonMask, jardinCopy.horizonMask);
    assert.ok(!("horizons" in location));
    assert.equal(Number(repointed.revision), 2);
    assert.equal(JSON.parse(repointed.payload_json).location.id, "balcon");
    const history = (
      await driver.query(
        "SELECT revision FROM plan_versions WHERE plan_id = ? AND state = ?",
        [pending, "history"],
      )
    ).rows;
    assert.equal(history.length, 1);
    for (const id of [frozen, executed]) {
      const row = await planRow(id);
      assert.deepEqual(JSON.parse(row.location_json), jardinCopy);
      assert.equal(Number(row.revision), 1);
    }

    // A replay (the phone lost the answer): nothing more is done.
    signals.length = 0;
    const replay = await merge("balcon", "jardin", later(1));
    assert.equal(replay.applied, false);
    assert.equal(replay.place.id, "balcon");
    assert.equal(signals.length, 0);
    // The jardin never comes back, whatever the instant of a write.
    const stale = await write("jardin", jardin, later(4));
    assert.deepEqual(stale, { applied: false, created: false, place: null });
    // Already merged into the balcon: not into another place.
    await assert.rejects(
      merge("ailleurs", "jardin"),
      (error) =>
        error.code === "place_already_merged" &&
        error.status === 409 &&
        error.body.mergedInto === "balcon",
    );
    await assert.rejects(
      merge("jardin", "ailleurs"),
      (error) => error.code === "place_already_merged",
    );

    // The Journal reads the nights done at the jardin under the balcon.
    const known = await knownPlacesOf(driver, tenantId);
    assert.deepEqual(
      known.find((place) => place.id === "jardin")?.name,
      "Balcon",
    );

    // A merge of a merge: the alias follows the chain to the live place.
    await merge("ailleurs", "balcon", later(2));
    const afterChain = await service.list({ tenantId });
    assert.deepEqual(
      afterChain.merged.map((alias) => [alias.placeId, alias.mergedInto]),
      [
        ["balcon", "ailleurs"],
        ["jardin", "ailleurs"],
      ].sort(),
    );
    assert.equal(afterChain.defaultPlaceId, "ailleurs");

    // The tombstone outlives the 90 days while a plan names it, then goes.
    clock.now = new Date(Date.parse(NOW) + 91 * 86_400_000).toISOString();
    await service.list({ tenantId });
    const tombstone = async (id) =>
      (
        await driver.query(
          "SELECT client_id FROM known_locations WHERE tenant_id = ? AND client_id = ?",
          [tenantId, id],
        )
      ).rows.length;
    assert.equal(await tombstone("jardin"), 1, "named by two plans");
    await driver.run(
      "UPDATE plans SET deleted_at = ? WHERE tenant_id = ? AND id IN (?, ?)",
      [clock.now, tenantId, frozen, executed],
    );
    await service.list({ tenantId });
    assert.equal(await tombstone("jardin"), 0);
  } finally {
    unsubscribe();
    await service.close();
  }
}

test("the merge of two places, on scratch SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-place-merge-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  try {
    await applyMigrations(driver, "sqlite");
    await exercise(driver);
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
});

test(
  "the merge of two places, on PostgreSQL",
  { skip: !process.env.ASTRO_PORTAL_TEST_DATABASE_URL },
  async () => {
    const databaseUrl = process.env.ASTRO_PORTAL_TEST_DATABASE_URL;
    if (!/\/astro_test(?:_[0-9a-z_]+)?(?:\?|$)/.test(databaseUrl))
      throw new Error(
        "ASTRO_PORTAL_TEST_DATABASE_URL must target astro_test or a throwaway astro_test_<name>.",
      );
    const resetSchema = async () => {
      const reset = PostgresDriver.open(databaseUrl);
      try {
        await reset.run("DROP SCHEMA public CASCADE");
        await reset.run("CREATE SCHEMA public");
      } finally {
        await reset.close();
      }
    };
    let driver;
    try {
      await resetSchema();
      driver = createDatabaseDriver({ databaseUrl });
      await applyMigrations(driver, "postgres");
      await exercise(driver);
    } finally {
      if (driver) await driver.close();
      await resetSchema();
    }
  },
);
