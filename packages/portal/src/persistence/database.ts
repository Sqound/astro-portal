import type { DatabaseDriver } from "./driver.js";
import { PostgresDriver } from "./postgres-driver.js";
import { SqliteDriver } from "./sqlite-driver.js";
import { startPostgresBridge } from "../api/change-bus.js";

export interface DatabaseConfiguration {
  databasePath?: string | null;
  databaseUrl?: string | null;
}

/**
 * The process's one driver, kept on `globalThis` rather than in this module.
 * The service's build loads this module more than once in one process (the
 * server's own copy, and the copies Next bundles into its routes and its
 * instrumentation): a module-level variable gave each copy its own pool, so a
 * replica held up to `copies x ASTRO_PORTAL_DATABASE_POOL_MAX` connections
 * (three copies x 3 on 2026-10-18). Under a `Symbol.for` key every copy finds
 * the same driver, hence one pool per process. The change bus
 * (`change-bus.js`) and the ambient transaction (`ambient-transaction.js`)
 * are shared the same way, so a copy reaches the others' subscribers and
 * transactions through the one driver.
 */
interface SharedDatabase {
  driver: DatabaseDriver | null;
  key: string | null;
}
const SHARED_DATABASE = Symbol.for("astro-portal.database-driver");

function sharedDatabase(): SharedDatabase {
  const holder = globalThis as typeof globalThis & {
    [SHARED_DATABASE]?: SharedDatabase;
  };
  return (holder[SHARED_DATABASE] ??= { driver: null, key: null });
}

export function createDatabaseDriver({
  databasePath = null,
  databaseUrl = null,
}: DatabaseConfiguration = {}): DatabaseDriver {
  if (databaseUrl) return PostgresDriver.open(databaseUrl);
  if (databasePath) return SqliteDriver.open(databasePath);
  throw new Error(
    "ASTRO_PORTAL_DATABASE_URL or ASTRO_PORTAL_DATABASE_PATH is required.",
  );
}

/** Returns the single process-owned driver used by all repository factories. */
export function databaseDriver(
  env: Record<string, string | undefined> = process.env,
): DatabaseDriver {
  const configuration = {
    databasePath: env.ASTRO_PORTAL_DATABASE_PATH || null,
    databaseUrl: env.ASTRO_PORTAL_DATABASE_URL || null,
  };
  const key = configuration.databaseUrl
    ? `postgres:${configuration.databaseUrl}`
    : `sqlite:${configuration.databasePath || ""}`;
  const shared = sharedDatabase();
  if (!shared.driver || shared.key !== key) {
    if (shared.driver)
      throw new Error("Database configuration cannot change during a process.");
    const driver = createDatabaseDriver(configuration);
    shared.driver = driver;
    shared.key = key;
    // The reactive change bus relays writes between processes only under
    // PostgreSQL, and only by following this driver's own already-decided
    // dialect — never a guess re-derived from the URL's shape. SQLite is
    // mono-process, so the bridge is never started there.
    if (driver.dialect === "postgres" && configuration.databaseUrl) {
      void startPostgresBridge({
        databaseUrl: configuration.databaseUrl,
      });
    }
  }
  return shared.driver;
}

export async function closeDatabaseDriver(): Promise<void> {
  const shared = sharedDatabase();
  const driver = shared.driver;
  shared.driver = null;
  shared.key = null;
  if (driver) await driver.close();
}
