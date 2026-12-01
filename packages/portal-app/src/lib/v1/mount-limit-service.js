import { createMountLimitService } from "portal/api/mount-limits.js";
import { MountLimitError } from "portal/equipment/mount-limits.js";
import { databaseDriver } from "portal/persistence/database.js";
import { v1Error, v1Json } from "./response.js";

// POSITIONS-LIMITES-RESTE-02: the limits measured on the mounts of a space,
// on the process-owned driver every other v1 service shares. Free: no
// capability, no read-only window (protecting the equipment is never sold).
let shared = null;
let configurationKey = null;

export async function mountLimitService() {
  const databasePath = process.env.ASTRO_PORTAL_DATABASE_PATH || null;
  const databaseUrl = process.env.ASTRO_PORTAL_DATABASE_URL || null;
  if (!databasePath && !databaseUrl) return null;
  const nextKey = databaseUrl
    ? `postgres:${databaseUrl}`
    : `sqlite:${databasePath}`;
  if (shared && configurationKey !== nextKey)
    throw new Error(
      "Mount limit database configuration cannot change during a process.",
    );
  if (shared) return shared;
  shared = await createMountLimitService({
    driver: databaseDriver({
      ASTRO_PORTAL_DATABASE_PATH: databasePath,
      ASTRO_PORTAL_DATABASE_URL: databaseUrl,
    }),
    dialect: databaseUrl ? "postgres" : "sqlite",
  });
  configurationKey = nextKey;
  return shared;
}

export async function requireMountLimitService() {
  const service = await mountLimitService();
  if (service) return service;
  throw Object.assign(new Error("Equipment storage is unavailable."), {
    code: "equipment_storage_unavailable",
    status: 503,
  });
}

/** The v1 error envelope of a refusal of the limits. */
export function mountLimitFailure(error) {
  if (error instanceof MountLimitError)
    return v1Json(error.body, { status: error.status });
  if (error?.code === "equipment_storage_unavailable") return v1Error(error);
  return v1Error(null, {
    code: "equipment_storage_unavailable",
    message: "Equipment storage is unavailable.",
    status: 503,
  });
}

/** The mount id of the path, decoded (`""` when it cannot be). */
export async function pathParam(params, name) {
  try {
    return decodeURIComponent((await params)?.[name] || "");
  } catch {
    return "";
  }
}
