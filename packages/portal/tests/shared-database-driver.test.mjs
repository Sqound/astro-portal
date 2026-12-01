import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

/**
 * One pool and one change bus per process, whatever the number of copies of
 * the database module the build puts in it (the server's own, and the ones
 * Next bundles into its routes and its instrumentation).
 *
 * A copy is simulated as Next makes one: the whole graph of the package's
 * own files loaded again. A module loaded with `?copy=<name>` in its address
 * passes that query to every relative import it makes, so `database.js`,
 * both drivers, `change-bus.js` and `ambient-transaction.js` each exist
 * twice in this process, with their own module-level variables and their
 * own classes. Only what is kept on `globalThis` can be shared.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    const parent = context.parentURL ? new URL(context.parentURL) : null;
    const copy = parent?.searchParams.get("copy");
    if (!copy || !/^\.\.?\//.test(specifier)) return resolved;
    const url = new URL(resolved.url);
    url.searchParams.set("copy", copy);
    return { ...resolved, url: url.href };
  },
});

const dist = new URL("../dist/", import.meta.url);
const copyOf = async (path, copy) =>
  await import(`${new URL(path, dist).href}?copy=${copy}`);

async function twoCopies() {
  const copies = {};
  for (const name of ["route", "server"])
    copies[name] = {
      database: await copyOf("persistence/database.js", name),
      postgres: await copyOf("persistence/postgres-driver.js", name),
      bus: await copyOf("api/change-bus.js", name),
      ambient: await copyOf("persistence/ambient-transaction.js", name),
    };
  return copies;
}

async function withEnv(values, fn) {
  const saved = {};
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key];
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
}

test("the simulated copies are real copies: their own classes and module state", async () => {
  const { route, server } = await twoCopies();
  assert.notEqual(route.database, server.database);
  assert.notEqual(
    route.postgres.PostgresDriver,
    server.postgres.PostgresDriver,
  );
  assert.notEqual(route.bus, server.bus);
});

test("two copies of the database module hand out one driver (SQLite)", async () => {
  const { route, server } = await twoCopies();
  const directory = mkdtempSync(join(tmpdir(), "shared-driver-"));
  try {
    await withEnv(
      {
        ASTRO_PORTAL_DATABASE_URL: null,
        ASTRO_PORTAL_DATABASE_PATH: join(directory, "portal.db"),
      },
      async () => {
        const fromRoute = route.database.databaseDriver();
        const fromServer = server.database.databaseDriver();
        assert.equal(fromRoute, fromServer);

        // A transaction opened through one copy is seen by the other
        // copy's code: the write it announces waits for the commit.
        const received = [];
        const unsubscribe = server.bus.subscribe("tenant-sqlite", (event) =>
          received.push(event),
        );
        await route.ambient.inOneTransaction(fromRoute, async () => {
          assert.notEqual(
            server.ambient.ambientTransactionOf(fromServer),
            null,
          );
          server.bus.publishChange({
            tenantId: "tenant-sqlite",
            domains: ["plans"],
          });
          assert.equal(received.length, 0, "held until the commit");
        });
        assert.equal(received.length, 1);
        unsubscribe();

        await server.database.closeDatabaseDriver();
        // Closed through either copy: the next call opens a new one, for both.
        const reopened = route.database.databaseDriver();
        assert.notEqual(reopened, fromRoute);
        assert.equal(server.database.databaseDriver(), reopened);
        await route.database.closeDatabaseDriver();
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("two copies of the change bus are one bus: one boot, each other's subscribers", async () => {
  const { route, server } = await twoCopies();
  assert.equal(route.bus.currentBootId(), server.bus.currentBootId());
  const received = [];
  const unsubscribe = route.bus.subscribe("tenant-bus", (event) =>
    received.push(event),
  );
  const published = server.bus.publishChange({
    tenantId: "tenant-bus",
    domains: ["plans"],
  });
  assert.equal(received.length, 1);
  assert.equal(received[0].cursor, published.cursor);
  // The replay window is the same whichever copy serves the SSE route.
  assert.deepEqual(route.bus.replaySince("tenant-bus", null).events, [
    { cursor: published.cursor, domains: ["plans"] },
  ]);
  unsubscribe();
});

const databaseUrl = process.env.ASTRO_PORTAL_TEST_DATABASE_URL || null;
const skip = databaseUrl ? false : "ASTRO_PORTAL_TEST_DATABASE_URL is not set";

async function waitUntil(predicate, { timeoutMs = 10_000, stepMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await delay(stepMs);
  }
  return false;
}

test(
  "PostgreSQL: two copies under load open at most POOL_MAX + 1 connections",
  { skip, timeout: 60_000 },
  async () => {
    if (!/\/astro_test(?:_[0-9a-z_]+)?(?:\?|$)/.test(databaseUrl))
      throw new Error(
        "ASTRO_PORTAL_TEST_DATABASE_URL must target astro_test or a throwaway astro_test_<name>.",
      );
    const { route, server } = await twoCopies();
    // Every connection of the process carries this name, so the server's own
    // count tells them from any other session on the test database.
    const application = `pool-unique-${process.pid}`;
    const url = new URL(databaseUrl);
    url.searchParams.set("application_name", application);
    const poolMax = 3;
    await withEnv(
      {
        ASTRO_PORTAL_DATABASE_PATH: null,
        ASTRO_PORTAL_DATABASE_URL: url.href,
        ASTRO_PORTAL_DATABASE_POOL_MAX: String(poolMax),
      },
      async () => {
        const fromRoute = route.database.databaseDriver();
        const fromServer = server.database.databaseDriver();
        assert.equal(fromRoute, fromServer, "one driver, hence one pool");
        try {
          assert.equal(
            await waitUntil(() => route.bus._postgresBridgeConnectedForTests()),
            true,
            "the bus LISTENs",
          );
          assert.equal(server.bus._postgresBridgeConnectedForTests(), true);

          // Twelve slow queries at once, half through each copy: before,
          // each copy had its own pool of 3 (6 connections + 2 LISTEN).
          const slow = (driver) => driver.query("SELECT pg_sleep(0.3)");
          const load = Promise.all(
            Array.from({ length: 12 }, (_, index) =>
              slow(index % 2 ? fromRoute : fromServer),
            ),
          );
          let peak = 0;
          const counter = server.database.createDatabaseDriver({
            databaseUrl,
          });
          try {
            const sample = async () => {
              const { rows } = await counter.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = ?",
                [application],
              );
              peak = Math.max(peak, rows[0].n);
            };
            let done = false;
            void load.finally(() => {
              done = true;
            });
            while (!done) {
              await sample();
              await delay(40);
            }
            await sample();
          } finally {
            await counter.close();
          }
          await load;
          console.info(
            `shared-database-driver: peak ${peak} connection(s) for POOL_MAX=${poolMax} (pool + LISTEN)`,
          );
          assert.ok(peak >= poolMax, `the load filled the pool (${peak})`);
          assert.ok(
            peak <= poolMax + 1,
            `${peak} connections, expected at most ${poolMax + 1}`,
          );

          // A change published by one copy reaches a subscriber of the
          // other at once, without a round trip through NOTIFY.
          const received = [];
          const unsubscribe = route.bus.subscribe("tenant-pg", (event) =>
            received.push(event),
          );
          server.bus.publishChange({
            tenantId: "tenant-pg",
            domains: ["plans"],
          });
          await delay(300);
          assert.equal(received.length, 1, "delivered once, not echoed back");
          unsubscribe();
        } finally {
          await route.bus.stopPostgresBridge();
          await server.database.closeDatabaseDriver();
        }
      },
    );
  },
);
