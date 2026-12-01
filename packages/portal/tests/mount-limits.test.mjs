// The limits measured on a mount (POSITIONS-LIMITES-RESTE-02, migration
// 154): named sets of a set-up (one active, the latest activated), their
// zones written, read, merged set by set then zone by zone (the latest write
// wins and the other one is told), deleted for good (a tombstone, never
// brought back; a set takes its zones with it), bound to the space's own
// mounts and to the set-up they were measured with. On SQLite and, when ASTRO_PORTAL_TEST_DATABASE_URL is set, on
// PostgreSQL. Only angles of the axes, never a position of a place.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createMountLimitService } from "../dist/api/mount-limits.js";
import { MountLimitError } from "../dist/equipment/mount-limits.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { MOUNT_LIMITS_DOWN_SQL } from "../dist/persistence/migrations.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";

const created = "2026-11-20T10:00:00.000Z";
const content = {
  setId: "set-1",
  geometry: "german",
  reason: "camera",
  source: "pad",
  measuredAt: "2026-11-20T21:00:00.000Z",
  stopPoint: { first: 100, second: 10 },
  margin: 3,
  approach: "firstUp",
  firstMin: 97,
  secondMin: 0,
  assemblyLabel: "AM5N + Lunette 80",
};

const engines = [{ engine: "sqlite" }];
if (process.env.ASTRO_PORTAL_TEST_DATABASE_URL)
  engines.push({ engine: "postgres" });

async function setUp(engine, directory) {
  const driver =
    engine === "postgres"
      ? PostgresDriver.open(process.env.ASTRO_PORTAL_TEST_DATABASE_URL)
      : createDatabaseDriver({
          databasePath: join(directory, "limits.sqlite"),
        });
  if (engine === "postgres") {
    await driver.run("DROP SCHEMA public CASCADE");
    await driver.run("CREATE SCHEMA public");
  }
  await applyMigrations(driver, engine);
  for (const space of ["space-1", "space-2"])
    await driver.run(
      "INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)",
      [space, space, created],
    );
  const item = (id, space, type, scope = "private") =>
    driver.run(
      "INSERT INTO equipment (id, tenant_id, equipment_type, name, specifications_json, planner_json, created_at, updated_at, preference_order, scope) VALUES (?, ?, ?, ?, '{}', '{}', ?, ?, 0, ?)",
      [id, space, type, id, created, created, scope],
    );
  await item("mount-1", "space-1", "mount");
  await item("mount-2", "space-1", "mount");
  await item("l80", "space-1", "telescope");
  await item("mount-9", "space-2", "mount");
  let clock = new Date("2026-11-21T12:00:00.000Z");
  const service = await createMountLimitService({
    driver,
    dialect: engine,
    now: () => clock,
  });
  for (const [mountId, setId] of [
    ["mount-1", "set-1"],
    ["mount-2", "set-2"],
  ])
    await service.putSet({
      tenantId: "space-1",
      mountId,
      setId,
      body: {
        set: { assembly: "l80|-", name: null, activatedAt: created },
        updatedAt: created,
      },
    });
  return {
    driver,
    service,
    setClock: (value) => {
      clock = new Date(value);
    },
  };
}

const refusal = (code, status) => (error) => {
  assert.ok(error instanceof MountLimitError, String(error));
  assert.equal(error.code, code);
  assert.equal(error.status, status);
  return true;
};

for (const { engine } of engines) {
  test(`${engine}: a zone written is read back, bound to its set-up, never a place`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-"));
    const { driver, service } = await setUp(engine, directory);
    try {
      const empty = await service.read({
        tenantId: "space-1",
        mountId: "mount-1",
      });
      assert.deepEqual(empty.zones, []);
      assert.deepEqual(empty.deleted, { sets: [], zones: [] });
      assert.equal(empty.settings, null);
      assert.equal(empty.sets.length, 1);
      assert.equal(empty.sets[0].active, true);
      const written = await service.putZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-1",
        body: {
          zone: { ...content, latitude: 45, note: "Câble\u0007 du chercheur" },
          updatedAt: "2026-11-21T08:00:00.000Z",
        },
      });
      assert.equal(written.outcome, "applied");
      assert.equal(written.zone.setId, "set-1");
      assert.equal(written.zone.mountId, "mount-1");
      assert.equal(written.zone.note, "Câble  du chercheur");
      assert.equal(written.zone.latitude, undefined);
      const read = await service.read({
        tenantId: "space-1",
        mountId: "mount-1",
      });
      assert.equal(read.zones.length, 1);
      assert.deepEqual(read.zones[0].stopPoint, { first: 100, second: 10 });
      assert.equal(read.zones[0].updatedAt, "2026-11-21T08:00:00.000Z");
      // The other mount of the space holds nothing of it.
      assert.equal(
        (await service.read({ tenantId: "space-1", mountId: "mount-2" })).zones
          .length,
        0,
      );
    } finally {
      await driver.close();
      await rm(directory, { force: true, recursive: true });
    }
  });

  test(`${engine}: the latest write wins, zone by zone, and the other is told`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-"));
    const { driver, service } = await setUp(engine, directory);
    try {
      const put = (zoneId, updatedAt, margin) =>
        service.putZone({
          tenantId: "space-1",
          mountId: "mount-1",
          zoneId,
          body: { zone: { ...content, margin }, updatedAt },
        });
      await put("zone-1", "2026-11-21T08:00:00.000Z", 3);
      // A phone that changed the zone later, then one that changed it
      // earlier but sends it after (it was offline).
      assert.equal(
        (await put("zone-1", "2026-11-21T09:00:00.000Z", 4)).outcome,
        "applied",
      );
      const late = await put("zone-1", "2026-11-21T08:30:00.000Z", 5);
      assert.equal(late.outcome, "superseded");
      assert.equal(late.zone.margin, 4);
      assert.equal(late.zone.updatedAt, "2026-11-21T09:00:00.000Z");
      // Another zone is merged on its own.
      assert.equal(
        (await put("zone-2", "2026-11-21T07:00:00.000Z", 3)).outcome,
        "applied",
      );
      const read = await service.read({
        tenantId: "space-1",
        mountId: "mount-1",
      });
      assert.deepEqual(
        read.zones.map((zone) => [zone.id, zone.margin]),
        [
          ["zone-1", 4],
          ["zone-2", 3],
        ],
      );
      // The same write sent twice by the offline queue changes nothing.
      assert.equal(
        (await put("zone-1", "2026-11-21T09:00:00.000Z", 4)).outcome,
        "applied",
      );
    } finally {
      await driver.close();
      await rm(directory, { force: true, recursive: true });
    }
  });

  test(`${engine}: a clock ahead never wins every later write`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-"));
    const { driver, service, setClock } = await setUp(engine, directory);
    try {
      const ahead = await service.putZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-1",
        body: { zone: content, updatedAt: "2027-01-01T00:00:00.000Z" },
      });
      assert.equal(ahead.zone.updatedAt, "2026-11-21T12:00:00.000Z");
      setClock("2026-11-21T13:00:00.000Z");
      const next = await service.putZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-1",
        body: {
          zone: { ...content, margin: 6 },
          updatedAt: "2026-11-21T12:30:00.000Z",
        },
      });
      assert.equal(next.outcome, "applied");
    } finally {
      await driver.close();
      await rm(directory, { force: true, recursive: true });
    }
  });

  test(`${engine}: a zone deleted never comes back`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-"));
    const { driver, service } = await setUp(engine, directory);
    try {
      await service.putZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-1",
        body: { zone: content, updatedAt: "2026-11-21T08:00:00.000Z" },
      });
      const deleted = await service.deleteZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-1",
        deletedAt: "2026-11-21T09:00:00.000Z",
      });
      assert.deepEqual(deleted, {
        outcome: "deleted",
        zone: {
          id: "zone-1",
          deleted: true,
          deletedAt: "2026-11-21T09:00:00.000Z",
        },
      });
      // A phone that changed it later, offline, cannot bring it back.
      const late = await service.putZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-1",
        body: { zone: content, updatedAt: "2026-11-21T10:00:00.000Z" },
      });
      assert.equal(late.outcome, "deleted");
      // A zone the service never saw, deleted by a phone before it sent it.
      await service.deleteZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-never-sent",
      });
      const read = await service.read({
        tenantId: "space-1",
        mountId: "mount-1",
      });
      assert.deepEqual(read.zones, []);
      assert.deepEqual(read.deleted.zones.map((zone) => zone.id).sort(), [
        "zone-1",
        "zone-never-sent",
      ]);
      assert.equal(
        (
          await service.putZone({
            tenantId: "space-1",
            mountId: "mount-1",
            zoneId: "zone-never-sent",
            body: { zone: content, updatedAt: "2026-11-21T11:00:00.000Z" },
          })
        ).outcome,
        "deleted",
      );
    } finally {
      await driver.close();
      await rm(directory, { force: true, recursive: true });
    }
  });

  test(`${engine}: only the space's own mounts, a zone stays with its mount`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-"));
    const { driver, service } = await setUp(engine, directory);
    try {
      const body = { zone: content, updatedAt: "2026-11-21T08:00:00.000Z" };
      for (const mountId of ["mount-9", "l80", "nothing"])
        await assert.rejects(
          service.putZone({ tenantId: "space-1", mountId, zoneId: "z", body }),
          refusal("mount_not_found", 404),
        );
      await assert.rejects(
        service.read({ tenantId: "space-2", mountId: "mount-1" }),
        refusal("mount_not_found", 404),
      );
      await service.putZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-1",
        body,
      });
      await assert.rejects(
        service.putZone({
          tenantId: "space-1",
          mountId: "mount-2",
          zoneId: "zone-1",
          body,
        }),
        refusal("limit_of_another_mount", 409),
      );
      // A zone of a set not sent yet, a zone in another mount's set.
      await assert.rejects(
        service.putZone({
          tenantId: "space-1",
          mountId: "mount-1",
          zoneId: "zone-3",
          body: { zone: { ...content, setId: "set-9" }, updatedAt: created },
        }),
        refusal("limit_set_not_found", 409),
      );
      await assert.rejects(
        service.putZone({
          tenantId: "space-1",
          mountId: "mount-1",
          zoneId: "zone-3",
          body: { zone: { ...content, setId: "set-2" }, updatedAt: created },
        }),
        refusal("limit_of_another_mount", 409),
      );
      for (const zone of [
        { ...content, setId: "a b" },
        { ...content, reason: "tripod" },
        { ...content, stopPoint: { first: "a", second: 1 } },
      ])
        await assert.rejects(
          service.putZone({
            tenantId: "space-1",
            mountId: "mount-1",
            zoneId: "zone-2",
            body: { zone, updatedAt: "2026-11-21T08:00:00.000Z" },
          }),
          refusal("invalid_request", 400),
        );
      await assert.rejects(
        service.putZone({
          tenantId: "space-1",
          mountId: "mount-1",
          zoneId: "a b",
          body,
        }),
        refusal("invalid_request", 400),
      );
    } finally {
      await driver.close();
      await rm(directory, { force: true, recursive: true });
    }
  });

  test(`${engine}: the settings, the latest write wins`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-"));
    const { driver, service } = await setUp(engine, directory);
    try {
      const put = (updatedAt, safe) =>
        service.putSettings({
          tenantId: "space-1",
          mountId: "mount-1",
          body: {
            settings: { speeds: { safe, risk: 0.5 } },
            updatedAt,
          },
        });
      assert.equal(
        (await put("2026-11-21T08:00:00.000Z", 4)).outcome,
        "applied",
      );
      const late = await put("2026-11-21T07:00:00.000Z", 6);
      assert.equal(late.outcome, "superseded");
      assert.equal(late.settings.speeds.safe, 4);
      const read = await service.read({
        tenantId: "space-1",
        mountId: "mount-1",
      });
      assert.deepEqual(read.settings.speeds, { safe: 4, risk: 0.5 });
      await assert.rejects(
        service.putSettings({
          tenantId: "space-1",
          mountId: "mount-1",
          body: {
            settings: { speeds: { safe: 0, risk: 0.5 } },
            updatedAt: created,
          },
        }),
        refusal("invalid_request", 400),
      );
    } finally {
      await driver.close();
      await rm(directory, { force: true, recursive: true });
    }
  });

  test(`${engine}: named sets, one active a set-up, deleted with their zones`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-"));
    const { driver, service } = await setUp(engine, directory);
    try {
      const putSet = (setId, set, updatedAt) =>
        service.putSet({
          tenantId: "space-1",
          mountId: "mount-1",
          setId,
          body: { set: { assembly: "l80|-", ...set }, updatedAt },
        });
      // A second way of installing the same set-up, activated later.
      const garden = await putSet(
        "set-garden",
        {
          name: "Au jardin\u0007",
          activatedAt: "2026-11-21T09:00:00.000Z",
          trials: [{ at: created, stopDistance: 0.7 }],
        },
        "2026-11-21T09:00:00.000Z",
      );
      assert.equal(garden.outcome, "applied");
      assert.equal(garden.set.name, "Au jardin");
      assert.equal(garden.set.active, true);
      // Another set-up's set does not change which one is active here.
      await service.putSet({
        tenantId: "space-1",
        mountId: "mount-1",
        setId: "set-alone",
        body: {
          set: { assembly: "-|-", activatedAt: "2026-11-21T10:00:00.000Z" },
          updatedAt: "2026-11-21T10:00:00.000Z",
        },
      });
      let read = await service.read({
        tenantId: "space-1",
        mountId: "mount-1",
      });
      const active = (id) => read.sets.find((set) => set.id === id)?.active;
      assert.equal(active("set-garden"), true);
      assert.equal(active("set-1"), false);
      assert.equal(
        read.sets.find((set) => set.id === "set-garden").trials[0].stopDistance,
        0.7,
      );
      // Activated again on another phone, later: one active only.
      await putSet(
        "set-1",
        { activatedAt: "2026-11-21T11:00:00.000Z" },
        "2026-11-21T11:00:00.000Z",
      );
      read = await service.read({ tenantId: "space-1", mountId: "mount-1" });
      assert.equal(active("set-1"), true);
      assert.equal(active("set-garden"), false);
      // A late write of an older version is told, the later one kept.
      const late = await putSet(
        "set-1",
        { name: "Ancien" },
        "2026-11-21T10:30:00.000Z",
      );
      assert.equal(late.outcome, "superseded");
      assert.equal(late.set.activatedAt, "2026-11-21T11:00:00.000Z");
      // A set never moves to another set-up.
      await assert.rejects(
        service.putSet({
          tenantId: "space-1",
          mountId: "mount-1",
          setId: "set-1",
          body: {
            set: { assembly: "l102|-" },
            updatedAt: "2026-11-21T12:00:00.000Z",
          },
        }),
        refusal("limit_set_of_another_assembly", 409),
      );
      // Deleting a set deletes its zones; neither comes back.
      await service.putZone({
        tenantId: "space-1",
        mountId: "mount-1",
        zoneId: "zone-g",
        body: { zone: { ...content, setId: "set-garden" }, updatedAt: created },
      });
      await service.deleteSet({
        tenantId: "space-1",
        mountId: "mount-1",
        setId: "set-garden",
        deletedAt: "2026-11-21T11:30:00.000Z",
      });
      read = await service.read({ tenantId: "space-1", mountId: "mount-1" });
      assert.deepEqual(
        read.deleted.sets.map((set) => set.id),
        ["set-garden"],
      );
      assert.deepEqual(
        read.deleted.zones.map((zone) => zone.id),
        ["zone-g"],
      );
      assert.equal(
        (
          await putSet(
            "set-garden",
            { name: "Revenu" },
            "2026-11-21T12:00:00.000Z",
          )
        ).outcome,
        "deleted",
      );
      assert.equal(
        (
          await service.putZone({
            tenantId: "space-1",
            mountId: "mount-1",
            zoneId: "zone-late",
            body: {
              zone: { ...content, setId: "set-garden" },
              updatedAt: "2026-11-21T12:00:00.000Z",
            },
          })
        ).outcome,
        "deleted",
      );
    } finally {
      await driver.close();
      await rm(directory, { force: true, recursive: true });
    }
  });
}

test("the way down of migration 154 drops the three tables and the migration goes up again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-mount-limits-down-"));
  try {
    for (const { engine } of engines) {
      const driver =
        engine === "postgres"
          ? PostgresDriver.open(process.env.ASTRO_PORTAL_TEST_DATABASE_URL)
          : createDatabaseDriver({
              databasePath: join(directory, "down.sqlite"),
            });
      try {
        if (engine === "postgres") {
          await driver.run("DROP SCHEMA public CASCADE");
          await driver.run("CREATE SCHEMA public");
        }
        await applyMigrations(driver, engine);
        const present = async () =>
          Number(
            (
              await driver.query(
                engine === "postgres"
                  ? "SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_name IN ('mount_limit_sets', 'mount_limit_zones', 'mount_limit_settings')"
                  : "SELECT COUNT(*) AS total FROM sqlite_master WHERE name IN ('mount_limit_sets', 'mount_limit_zones', 'mount_limit_settings')",
              )
            ).rows[0].total,
          );
        assert.equal(await present(), 3);
        for (let round = 0; round < 2; round += 1)
          for (const statement of MOUNT_LIMITS_DOWN_SQL.split(";"))
            if (statement.trim()) await driver.run(statement);
        assert.equal(await present(), 0);
        await driver.run("DELETE FROM schema_migrations WHERE version = 154");
        await applyMigrations(driver, engine);
        assert.equal(await present(), 3);
      } finally {
        await driver.close();
      }
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
