import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";
import { SqliteDriver } from "../dist/persistence/sqlite-driver.js";

// Migration 160: the platform
// organisation is seeded as « PlanAstro, matériel par défaut »; a database
// that still has the old « Astro Portal — … » name gets the new one, and a
// name an operator chose is never touched.

const OLD = "Astro Portal — matériel par défaut";
const NEW = "PlanAstro, matériel par défaut";

const nameOf = async (driver) =>
  (await driver.query("SELECT name FROM organizations WHERE id = 'platform'"))
    .rows[0]?.name;

async function scenario(driver, dialect) {
  await applyMigrations(driver, dialect);
  assert.equal(await nameOf(driver), NEW, "a new database is seeded new");

  // An existing database: 160 not yet applied, the old name in place.
  await driver.run("DELETE FROM schema_migrations WHERE version = 160");
  await driver.run("UPDATE organizations SET name = ? WHERE id = 'platform'", [
    OLD,
  ]);
  await applyMigrations(driver, dialect);
  assert.equal(await nameOf(driver), NEW);

  // A name chosen by an operator stays, and no other row is touched.
  await driver.run("DELETE FROM schema_migrations WHERE version = 160");
  await driver.run("UPDATE organizations SET name = ? WHERE id = 'platform'", [
    "Mon matériel",
  ]);
  await driver.run(
    "INSERT INTO organizations (id, name, created_at) VALUES ('other', ?, '2026-01-01T00:00:00.000Z')",
    [OLD],
  );
  await applyMigrations(driver, dialect);
  assert.equal(await nameOf(driver), "Mon matériel");
  const other = (
    await driver.query("SELECT name FROM organizations WHERE id = 'other'")
  ).rows[0];
  assert.equal(other.name, OLD);
}

test("migration 160 renames the platform organisation only (SQLite)", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "astro-portal-migration-160-"),
  );
  const driver = SqliteDriver.open(join(directory, "portal.sqlite"));
  try {
    await scenario(driver, "sqlite");
  } finally {
    await driver.close();
  }
});

test(
  "migration 160 renames the platform organisation only (PostgreSQL)",
  { skip: !process.env.ASTRO_PORTAL_TEST_DATABASE_URL },
  async () => {
    const url = process.env.ASTRO_PORTAL_TEST_DATABASE_URL;
    if (!/astro_test(_\w+)?$/.test(new URL(url).pathname.slice(1)))
      throw new Error(
        "ASTRO_PORTAL_TEST_DATABASE_URL must target astro_test_…",
      );
    const driver = PostgresDriver.open(url);
    try {
      await driver.run("DROP SCHEMA public CASCADE");
      await driver.run("CREATE SCHEMA public");
      await scenario(driver, "postgres");
    } finally {
      await driver.run("DROP SCHEMA public CASCADE");
      await driver.run("CREATE SCHEMA public");
      await driver.close();
    }
  },
);
