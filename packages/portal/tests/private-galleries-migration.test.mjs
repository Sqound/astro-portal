import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { createGalleryRepository } from "../dist/persistence/gallery-repository.js";
import { composedMigrations } from "../dist/persistence/migration-registry.js";
import {
  applyMigrations,
  individualStatements,
  unknownMigrationVersions,
} from "../dist/persistence/migration-runner.js";
import {
  DEFAULT_GALLERIES_BACKFILL,
  PRIVATE_GALLERIES_ROLLBACK,
} from "../dist/persistence/migrations.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";

// Migration 156 on a database peopled at the version before it, on SQLite
// and on PostgreSQL: every space keeps its gallery at the same address, in
// the same mode, with the same name and refusal, and its invitations open
// it; a space that never opened its gallery gets it at the first read; the
// data part runs again without changing anything; the way back leaves a
// database the code of before accepts, with every space's gallery as it
// was; on a great many spaces it stays short; on PostgreSQL it runs while
// other connections read and write. Every name and address is invented.

const AT = "2026-11-01T20:00:00.000Z";
const BEFORE = composedMigrations().filter(
  (migration) => migration.version < 156,
);
// The chain without the galleries' two migrations: what the way back leaves a
// database to. The core's 160 (the platform's name, data only) is after them
// and stays (REUNION-132).
const WITHOUT_GALLERIES = composedMigrations().filter(
  (migration) => migration.version !== 156 && migration.version !== 157,
);

const databaseUrl = process.env.ASTRO_PORTAL_TEST_DATABASE_URL || null;

/** A fresh database at the version before 156, then the exercise. */
function onBoth(name, exercise, { postgresOnly = false } = {}) {
  if (!postgresOnly)
    test(`${name} [SQLite]`, async (t) => {
      const directory = await mkdtemp(join(tmpdir(), "astro-galleries-156-"));
      const driver = createDatabaseDriver({
        databasePath: join(directory, "portal.sqlite"),
      });
      try {
        await applyMigrations(driver, "sqlite", BEFORE);
        await exercise(driver, t);
      } finally {
        await driver.close();
        await rm(directory, { force: true, recursive: true });
      }
    });
  test(`${name} [PostgreSQL]`, { skip: !databaseUrl }, async (t) => {
    if (!/\/astro_test(?:_[0-9a-z_]+)?(?:\?|$)/.test(databaseUrl))
      throw new Error(
        "ASTRO_PORTAL_TEST_DATABASE_URL must target astro_test or a throwaway astro_test_<name>.",
      );
    const reset = async () => {
      const admin = PostgresDriver.open(databaseUrl);
      try {
        await admin.run("DROP SCHEMA public CASCADE");
        await admin.run("CREATE SCHEMA public");
      } finally {
        await admin.close();
      }
    };
    let driver;
    try {
      await reset();
      driver = createDatabaseDriver({ databaseUrl });
      await applyMigrations(driver, "postgres", BEFORE);
      await exercise(driver, t);
    } finally {
      if (driver) await driver.close();
      await reset();
    }
  });
}

/** The addresses the spaces had before the galleries (invented). */
const ADDRESS = {
  none: "TokenOfTheNoneSpace00001",
  link: "TokenOfTheLinkSpace00002",
  invited: "TokenOfTheInvitedSpace03",
};

const SPACES = [
  // Shared with nobody, never named.
  { id: "space-none", address: ADDRESS.none, mode: "none" },
  // Open to its address, named.
  {
    id: "space-link",
    address: ADDRESS.link,
    mode: "link",
    name: "Ciel d’automne",
  },
  // Reserved to invited people, its name refused by the team.
  {
    id: "space-invited",
    address: ADDRESS.invited,
    mode: "invited",
    refusedAt: AT,
    invitations: [
      ["access-a", "ami@exemple.test", "invited"],
      ["access-b", "club@exemple.test", "opened"],
    ],
  },
  // Never opened its gallery: no address yet; an invitation all the same.
  {
    id: "space-never",
    address: null,
    mode: "none",
    invitations: [["access-c", "voisin@exemple.test", "granted"]],
  },
];

async function peopleBefore(driver) {
  for (const space of SPACES) {
    await driver.run(
      `INSERT INTO organizations (id, name, created_at, portal_token, portal_mode, portal_name, portal_name_refused_at, public_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        space.id,
        `Space ${space.id}`,
        AT,
        space.address,
        space.mode,
        space.name ?? null,
        space.refusedAt ?? null,
        `Membre ${space.id}`,
      ],
    );
    for (const [id, email, state] of space.invitations ?? [])
      await driver.run(
        "INSERT INTO portal_access (id, tenant_id, email, state, token, invited_at) VALUES (?, ?, ?, ?, ?, ?)",
        [id, space.id, email, state, `digest-${id}`, AT],
      );
  }
}

const rows = async (driver, sql, params = []) =>
  (await driver.query(sql, params)).rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        typeof value === "bigint" ? Number(value) : value,
      ]),
    ),
  );

const galleriesNow = (driver) =>
  rows(
    driver,
    `SELECT id, tenant_id, token, is_default, name, name_refused_at, mode,
            content, position, created_at, updated_at
     FROM galleries ORDER BY id`,
  );

const accessNow = (driver) =>
  rows(
    driver,
    "SELECT id, tenant_id, email, state, gallery_id FROM portal_access ORDER BY id",
  );

const organizationsNow = (driver) =>
  rows(
    driver,
    `SELECT id, portal_token, portal_mode, portal_name, portal_name_refused_at,
            public_name
     FROM organizations ORDER BY id`,
  );

async function runStatements(driver, sql) {
  for (const statement of individualStatements(sql))
    await driver.run(statement);
}

onBoth(
  "every space keeps its gallery: same address, mode, name and refusal; its invitations open it",
  async (driver) => {
    await peopleBefore(driver);
    const organizations = await organizationsNow(driver);
    await applyMigrations(driver, driver.dialect);
    assert.deepEqual(await organizationsNow(driver), organizations);
    assert.deepEqual(
      (await galleriesNow(driver)).map((row) => ({
        ...row,
        is_default: Number(row.is_default),
        position: Number(row.position),
      })),
      [
        {
          id: "default:space-invited",
          tenant_id: "space-invited",
          token: ADDRESS.invited,
          is_default: 1,
          name: null,
          name_refused_at: AT,
          mode: "invited",
          content: "all",
          position: 0,
          created_at: AT,
          updated_at: AT,
        },
        {
          id: "default:space-link",
          tenant_id: "space-link",
          token: ADDRESS.link,
          is_default: 1,
          name: "Ciel d’automne",
          name_refused_at: null,
          mode: "link",
          content: "all",
          position: 0,
          created_at: AT,
          updated_at: AT,
        },
        {
          id: "default:space-none",
          tenant_id: "space-none",
          token: ADDRESS.none,
          is_default: 1,
          name: null,
          name_refused_at: null,
          mode: "none",
          content: "all",
          position: 0,
          created_at: AT,
          updated_at: AT,
        },
      ],
    );
    assert.deepEqual(await accessNow(driver), [
      {
        id: "access-a",
        tenant_id: "space-invited",
        email: "ami@exemple.test",
        state: "invited",
        gallery_id: "default:space-invited",
      },
      {
        id: "access-b",
        tenant_id: "space-invited",
        email: "club@exemple.test",
        state: "opened",
        gallery_id: "default:space-invited",
      },
      {
        id: "access-c",
        tenant_id: "space-never",
        email: "voisin@exemple.test",
        state: "granted",
        gallery_id: null,
      },
    ]);
    // Each address leads to its gallery as before.
    const galleries = await createGalleryRepository({ driver });
    for (const space of SPACES.filter((entry) => entry.address)) {
      const gallery = await galleries.byToken(space.address);
      assert.equal(gallery.tenantId, space.id);
      assert.equal(gallery.mode, space.mode);
      assert.equal(gallery.isDefault, true);
    }
    // The space that never opened its gallery gets it at its first read;
    // its invitation keeps no gallery, which reads as the default one (the
    // core never writes the access list).
    const never = await galleries.ensureDefault("space-never");
    assert.match(never.token, /^[A-Za-z0-9_-]{24}$/);
    assert.equal(
      (await accessNow(driver)).find((row) => row.id === "access-c").gallery_id,
      null,
    );
    await galleries.close();
  },
);

onBoth(
  "the data part runs again and changes nothing, nor a gallery changed since",
  async (driver) => {
    await peopleBefore(driver);
    await applyMigrations(driver, driver.dialect);
    const galleries = await createGalleryRepository({ driver });
    await galleries.create("space-link", { name: "Une sélection" });
    await galleries.update("space-none", "default:space-none", {
      mode: "open",
    });
    const before = {
      galleries: await galleriesNow(driver),
      access: await accessNow(driver),
      organizations: await organizationsNow(driver),
    };
    for (let round = 0; round < 3; round += 1)
      await runStatements(driver, DEFAULT_GALLERIES_BACKFILL);
    assert.deepEqual(
      {
        galleries: await galleriesNow(driver),
        access: await accessNow(driver),
        organizations: await organizationsNow(driver),
      },
      before,
    );
    await galleries.close();
  },
);

onBoth(
  "the way back: a database the code of before accepts, every space's gallery as it last was, then 156 again",
  async (driver) => {
    await peopleBefore(driver);
    await applyMigrations(driver, driver.dialect);
    const galleries = await createGalleryRepository({ driver });
    // Changes made by the new code before the way back: they are in the
    // space's columns too.
    await galleries.update("space-link", "default:space-link", {
      name: "Nouveau nom",
      mode: "none",
    });
    const token = await galleries.regenerateToken(
      "space-none",
      "default:space-none",
    );
    const club = await galleries.create("space-invited", { name: "Club" });
    // A default gallery its owner made a selection, shared by its address:
    // the code of before knows no selection and would show every capture.
    await galleries.update("space-invited", "default:space-invited", {
      content: "selection",
      mode: "link",
    });
    // An invitation to that other gallery (the hosted service's row).
    await driver.run(
      "INSERT INTO portal_access (id, tenant_id, email, state, token, invited_at, gallery_id) VALUES (?, ?, ?, 'granted', ?, ?, ?)",
      [
        "access-club",
        "space-invited",
        "club2@exemple.test",
        "digest-club",
        AT,
        club.id,
      ],
    );
    await galleries.close();
    const organizations = await organizationsNow(driver);
    assert.equal(
      organizations.find((row) => row.id === "space-link").portal_name,
      "Nouveau nom",
    );
    assert.equal(
      organizations.find((row) => row.id === "space-none").portal_token,
      token,
    );

    await runStatements(driver, PRIVATE_GALLERIES_ROLLBACK);
    const recorded = (
      await driver.query("SELECT version FROM schema_migrations")
    ).rows.map((row) => Number(row.version));
    assert.deepEqual(unknownMigrationVersions(recorded, WITHOUT_GALLERIES), []);
    assert.equal(recorded.includes(156), false);
    const tables =
      driver.dialect === "sqlite"
        ? await rows(
            driver,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('galleries', 'gallery_items')",
          )
        : await rows(
            driver,
            "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('galleries', 'gallery_items')",
          );
    assert.deepEqual(tables, []);
    const columns =
      driver.dialect === "sqlite"
        ? (await rows(driver, "PRAGMA table_info(portal_access)")).map(
            (row) => row.name,
          )
        : (
            await rows(
              driver,
              "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'portal_access'",
            )
          ).map((row) => row.name);
    assert.equal(columns.includes("gallery_id"), false);
    // The code of before reads the very columns it wrote, except that the
    // default gallery that was a selection is closed.
    assert.deepEqual(
      await organizationsNow(driver),
      organizations.map((row) =>
        row.id === "space-invited" ? { ...row, portal_mode: "none" } : row,
      ),
    );
    // The invitations to the default gallery are where they were; the one
    // to another gallery is gone (the code of before would read it as an
    // invitation to the default gallery).
    assert.deepEqual(
      (
        await rows(
          driver,
          "SELECT id, tenant_id, state FROM portal_access ORDER BY id",
        )
      ).map((row) => row.id),
      ["access-a", "access-b", "access-c"],
    );

    // Forward again: the default galleries come back from the columns (the
    // one that was a selection, closed, comes back `all` and shared with
    // nobody: the choice is gone with its table, no capture is shown).
    await applyMigrations(driver, driver.dialect);
    const again = await galleriesNow(driver);
    assert.deepEqual(
      again.map((row) => [row.id, row.token, row.mode, row.name]),
      [
        ["default:space-invited", "TokenOfTheInvitedSpace03", "none", null],
        [
          "default:space-link",
          "TokenOfTheLinkSpace00002",
          "none",
          "Nouveau nom",
        ],
        ["default:space-none", token, "none", null],
      ],
    );
  },
);

const MANY_SPACES = 20_000;

async function peopleMany(driver) {
  const modes = ["none", "link", "invited"];
  const batch = 500;
  for (let start = 0; start < MANY_SPACES; start += batch) {
    const values = [];
    const params = [];
    for (let index = start; index < start + batch; index += 1) {
      values.push("(?, ?, ?, ?, ?, ?)");
      params.push(
        `space-${index}`,
        `Space ${index}`,
        AT,
        // One space in ten never opened its gallery.
        index % 10 === 9 ? null : `token-${String(index).padStart(18, "0")}`,
        modes[index % 3],
        index % 4 === 0 ? `Galerie ${index}` : null,
      );
    }
    await driver.run(
      `INSERT INTO organizations (id, name, created_at, portal_token, portal_mode, portal_name) VALUES ${values.join(", ")}`,
      params,
    );
  }
  // Two invitations in each space in `invited`.
  for (let start = 0; start < MANY_SPACES; start += batch * 3) {
    const values = [];
    const params = [];
    for (
      let index = start;
      index < Math.min(start + batch * 3, MANY_SPACES - 2);
      index += 3
    )
      for (const person of [1, 2]) {
        values.push("(?, ?, ?, 'granted', ?, ?)");
        params.push(
          `access-${index}-${person}`,
          `space-${index + 2}`,
          `personne${person}@exemple.test`,
          `digest-${index}-${person}`,
          AT,
        );
      }
    await driver.run(
      `INSERT INTO portal_access (id, tenant_id, email, state, token, invited_at) VALUES ${values.join(", ")}`,
      params,
    );
  }
}

onBoth(
  `${MANY_SPACES} spaces: the migration is short, every gallery and invitation in place`,
  async (driver, t) => {
    await peopleMany(driver);
    const started = performance.now();
    await applyMigrations(driver, driver.dialect);
    const elapsed = performance.now() - started;
    t.diagnostic(
      `migration 156 on ${MANY_SPACES} spaces (${driver.dialect}): ${Math.round(elapsed)} ms`,
    );
    console.log(
      `migration 156 on ${MANY_SPACES} spaces (${driver.dialect}): ${Math.round(elapsed)} ms`,
    );
    assert.ok(elapsed < 60_000, `${elapsed} ms`);
    const count = async (sql) =>
      Number((await driver.query(sql)).rows[0].total);
    assert.equal(
      await count("SELECT COUNT(*) AS total FROM galleries"),
      MANY_SPACES - MANY_SPACES / 10,
    );
    assert.equal(
      await count(
        `SELECT COUNT(*) AS total FROM galleries g JOIN organizations o
         ON o.id = g.tenant_id
         WHERE g.token = o.portal_token AND g.mode = o.portal_mode
           AND (g.name = o.portal_name OR (g.name IS NULL AND o.portal_name IS NULL))`,
      ),
      MANY_SPACES - MANY_SPACES / 10,
    );
    assert.equal(
      await count(
        "SELECT COUNT(*) AS total FROM portal_access WHERE gallery_id IS NULL",
      ),
      await count(
        `SELECT COUNT(*) AS total FROM portal_access a JOIN organizations o
         ON o.id = a.tenant_id WHERE o.portal_token IS NULL`,
      ),
    );
  },
);

onBoth(
  "on PostgreSQL the migration runs while other connections read and write the spaces and the invitations",
  async (driver) => {
    await peopleMany(driver);
    const other = createDatabaseDriver({ databaseUrl });
    let running = true;
    let done = 0;
    const failures = [];
    let slowest = 0;
    const traffic = (async () => {
      while (running) {
        const started = performance.now();
        try {
          const index = done % MANY_SPACES;
          // What a version of before does on each request of a gallery.
          await other.query(
            "SELECT id, portal_token, portal_mode, portal_name FROM organizations WHERE portal_token = ?",
            [`token-${String(index).padStart(18, "0")}`],
          );
          await other.query(
            "SELECT * FROM portal_access WHERE tenant_id = ? AND email = ?",
            [`space-${index}`, "personne1@exemple.test"],
          );
          await other.run(
            "UPDATE organizations SET public_name = ? WHERE id = ?",
            [`Membre ${done}`, `space-${index}`],
          );
        } catch (error) {
          failures.push(String(error?.message || error));
        }
        slowest = Math.max(slowest, performance.now() - started);
        done += 1;
      }
    })();
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await applyMigrations(driver, driver.dialect);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      running = false;
      await traffic;
      await other.close();
    }
    console.log(
      `requests during the migration: ${done}, slowest ${Math.round(slowest)} ms`,
    );
    assert.deepEqual(failures, []);
    assert.ok(done > 0);
  },
  { postgresOnly: true },
);
