import { createDatabaseDriver } from "./database.js";
import { applyMigrations } from "./migration-runner.js";

/**
 * The rows of `mount_limit_sets`, `mount_limit_zones` and
 * `mount_limit_settings` (migration 154): the limits measured on the mounts
 * of a space, in named sets. A mount of another space, a row of the
 * « Matériel par défaut » and an item that is not a mount read the same
 * (`false` for `mountHeld`).
 *
 * Every write keeps the latest `updated_at` (the client's time of the
 * change) and answers what it did: `applied`, `superseded` (a later write
 * is kept), `deleted` (a tombstone holds the id: it never comes back),
 * `elsewhere` (the id belongs to another mount), `noSet` (a zone of a set
 * the service does not hold), `full` (too many zones).
 */
export async function createMountLimitRepository({
  databasePath,
  databaseUrl,
  driver,
  dialect = driver?.dialect ?? (databaseUrl ? "postgres" : "sqlite"),
} = {}) {
  const ownsDriver = !driver;
  const db = driver || createDatabaseDriver({ databasePath, databaseUrl });
  await applyMigrations(db, dialect);

  const rowOf = async (executor, table, tenantId, id) =>
    (
      await executor.query(
        `SELECT * FROM ${table} WHERE tenant_id = ? AND id = ?`,
        [tenantId, id],
      )
    ).rows[0] || null;

  const rowsOf = async (executor, table, tenantId, mountId) =>
    (
      await executor.query(
        `SELECT * FROM ${table}
         WHERE tenant_id = ? AND mount_equipment_id = ?
         ORDER BY created_at, id`,
        [tenantId, mountId],
      )
    ).rows;

  return {
    db,

    async close() {
      if (ownsDriver) await db.close();
    },

    /** Whether [mountId] is a mount of the space's own inventory. */
    async mountHeld(tenantId, mountId) {
      const row = (
        await db.query(
          `SELECT id FROM equipment
           WHERE id = ? AND tenant_id = ? AND scope = 'private'
             AND equipment_type = 'mount'`,
          [String(mountId || ""), tenantId],
        )
      ).rows[0];
      return Boolean(row);
    },

    /** Every set of a mount, the deleted ones as tombstones. */
    sets: (tenantId, mountId) =>
      rowsOf(db, "mount_limit_sets", tenantId, mountId),

    /** Every zone of a mount, the deleted ones as tombstones. */
    zones: (tenantId, mountId) =>
      rowsOf(db, "mount_limit_zones", tenantId, mountId),

    async settings(tenantId, mountId) {
      return (
        (
          await db.query(
            `SELECT * FROM mount_limit_settings
             WHERE tenant_id = ? AND mount_equipment_id = ?`,
            [tenantId, mountId],
          )
        ).rows[0] || null
      );
    },

    /** Writes a set (its set-up, name, activation, stop distances). */
    async putSet({
      tenantId,
      mountId,
      setId,
      set,
      updatedAt,
      timestamp = new Date().toISOString(),
    }) {
      return await db.transaction(async (tx) => {
        const existing = await rowOf(tx, "mount_limit_sets", tenantId, setId);
        const settings = JSON.stringify({ trials: set.trials });
        if (existing) {
          if (existing.mount_equipment_id !== mountId)
            return { outcome: "elsewhere", row: existing };
          if (existing.deleted_at) return { outcome: "deleted", row: existing };
          if (existing.updated_at > updatedAt)
            return { outcome: "superseded", row: existing };
          // A set stays with its set-up: its zones were measured with it.
          if (existing.assembly_key !== set.assembly)
            return { outcome: "otherAssembly", row: existing };
          await tx.query(
            `UPDATE mount_limit_sets
             SET name = ?, activated_at = ?, settings_json = ?, updated_at = ?
             WHERE tenant_id = ? AND id = ?`,
            [set.name, set.activatedAt, settings, updatedAt, tenantId, setId],
          );
        } else {
          await tx.query(
            `INSERT INTO mount_limit_sets
               (tenant_id, id, mount_equipment_id, assembly_key, name,
                activated_at, settings_json, updated_at, deleted_at,
                created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
            [
              tenantId,
              setId,
              mountId,
              set.assembly,
              set.name,
              set.activatedAt,
              settings,
              updatedAt,
              timestamp,
            ],
          );
        }
        return {
          outcome: "applied",
          row: await rowOf(tx, "mount_limit_sets", tenantId, setId),
        };
      });
    },

    /**
     * Deletes a set for good with its zones (their ids stay as
     * tombstones), even a set the service never saw.
     */
    async deleteSet({
      tenantId,
      mountId,
      setId,
      deletedAt,
      timestamp = new Date().toISOString(),
    }) {
      return await db.transaction(async (tx) => {
        const existing = await rowOf(tx, "mount_limit_sets", tenantId, setId);
        if (existing && existing.mount_equipment_id !== mountId)
          return { outcome: "elsewhere", row: existing };
        if (existing?.deleted_at) return { outcome: "deleted", row: existing };
        if (existing)
          await tx.query(
            `UPDATE mount_limit_sets
             SET name = NULL, activated_at = NULL, settings_json = NULL,
                 deleted_at = ?, updated_at = ?
             WHERE tenant_id = ? AND id = ?`,
            [deletedAt, deletedAt, tenantId, setId],
          );
        else
          await tx.query(
            `INSERT INTO mount_limit_sets
               (tenant_id, id, mount_equipment_id, assembly_key, name,
                activated_at, settings_json, updated_at, deleted_at,
                created_at)
             VALUES (?, ?, ?, '-|-', NULL, NULL, NULL, ?, ?, ?)`,
            [tenantId, setId, mountId, deletedAt, deletedAt, timestamp],
          );
        await tx.query(
          `UPDATE mount_limit_zones
           SET zone_json = NULL, deleted_at = ?, updated_at = ?
           WHERE tenant_id = ? AND set_id = ? AND deleted_at IS NULL`,
          [deletedAt, deletedAt, tenantId, setId],
        );
        return {
          outcome: "deleted",
          row: await rowOf(tx, "mount_limit_sets", tenantId, setId),
        };
      });
    },

    /** Writes a zone of a set. */
    async putZone({
      tenantId,
      mountId,
      zoneId,
      setId,
      zone,
      updatedAt,
      maxZones,
      timestamp = new Date().toISOString(),
    }) {
      return await db.transaction(async (tx) => {
        const set = await rowOf(tx, "mount_limit_sets", tenantId, setId);
        const existing = await rowOf(tx, "mount_limit_zones", tenantId, zoneId);
        if (existing?.deleted_at) return { outcome: "deleted", row: existing };
        if (existing && existing.mount_equipment_id !== mountId)
          return { outcome: "elsewhere", row: existing };
        if (set && set.mount_equipment_id !== mountId)
          return { outcome: "elsewhere", row: set };
        if (!set) return { outcome: "noSet" };
        // A zone of a deleted set is deleted with it.
        if (set.deleted_at) {
          if (existing)
            await tx.query(
              `UPDATE mount_limit_zones
               SET zone_json = NULL, deleted_at = ?, updated_at = ?
               WHERE tenant_id = ? AND id = ?`,
              [set.deleted_at, set.deleted_at, tenantId, zoneId],
            );
          else
            await tx.query(
              `INSERT INTO mount_limit_zones
                 (tenant_id, id, mount_equipment_id, set_id, zone_json,
                  updated_at, deleted_at, created_at)
               VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
              [
                tenantId,
                zoneId,
                mountId,
                setId,
                set.deleted_at,
                set.deleted_at,
                timestamp,
              ],
            );
          return {
            outcome: "deleted",
            row: await rowOf(tx, "mount_limit_zones", tenantId, zoneId),
          };
        }
        if (existing) {
          if (existing.updated_at > updatedAt)
            return { outcome: "superseded", row: existing };
          await tx.query(
            `UPDATE mount_limit_zones
             SET set_id = ?, zone_json = ?, updated_at = ?
             WHERE tenant_id = ? AND id = ?`,
            [setId, JSON.stringify(zone), updatedAt, tenantId, zoneId],
          );
        } else {
          const count = (
            await tx.query(
              `SELECT COUNT(*) AS n FROM mount_limit_zones
               WHERE tenant_id = ? AND mount_equipment_id = ?
                 AND deleted_at IS NULL`,
              [tenantId, mountId],
            )
          ).rows[0];
          if (Number(count?.n || 0) >= maxZones) return { outcome: "full" };
          await tx.query(
            `INSERT INTO mount_limit_zones
               (tenant_id, id, mount_equipment_id, set_id, zone_json,
                updated_at, deleted_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
            [
              tenantId,
              zoneId,
              mountId,
              setId,
              JSON.stringify(zone),
              updatedAt,
              timestamp,
            ],
          );
        }
        return {
          outcome: "applied",
          row: await rowOf(tx, "mount_limit_zones", tenantId, zoneId),
        };
      });
    },

    /**
     * Deletes a zone for good: its content goes, its id stays (a
     * tombstone), even for a zone the service never saw.
     */
    async deleteZone({
      tenantId,
      mountId,
      zoneId,
      deletedAt,
      timestamp = new Date().toISOString(),
    }) {
      return await db.transaction(async (tx) => {
        const existing = await rowOf(tx, "mount_limit_zones", tenantId, zoneId);
        if (existing && existing.mount_equipment_id !== mountId)
          return { outcome: "elsewhere", row: existing };
        if (existing?.deleted_at) return { outcome: "deleted", row: existing };
        if (existing)
          await tx.query(
            `UPDATE mount_limit_zones
             SET zone_json = NULL, deleted_at = ?, updated_at = ?
             WHERE tenant_id = ? AND id = ?`,
            [deletedAt, deletedAt, tenantId, zoneId],
          );
        else
          await tx.query(
            `INSERT INTO mount_limit_zones
               (tenant_id, id, mount_equipment_id, set_id, zone_json,
                updated_at, deleted_at, created_at)
             VALUES (?, ?, ?, '-', NULL, ?, ?, ?)`,
            [tenantId, zoneId, mountId, deletedAt, deletedAt, timestamp],
          );
        return {
          outcome: "deleted",
          row: await rowOf(tx, "mount_limit_zones", tenantId, zoneId),
        };
      });
    },

    /** Writes the speeds unless a later write holds them. */
    async putSettings({ tenantId, mountId, settings, updatedAt }) {
      return await db.transaction(async (tx) => {
        const select = async () =>
          (
            await tx.query(
              `SELECT * FROM mount_limit_settings
               WHERE tenant_id = ? AND mount_equipment_id = ?`,
              [tenantId, mountId],
            )
          ).rows[0];
        const existing = await select();
        if (existing && existing.updated_at > updatedAt)
          return { outcome: "superseded", row: existing };
        if (existing)
          await tx.query(
            `UPDATE mount_limit_settings SET settings_json = ?, updated_at = ?
             WHERE tenant_id = ? AND mount_equipment_id = ?`,
            [JSON.stringify(settings), updatedAt, tenantId, mountId],
          );
        else
          await tx.query(
            `INSERT INTO mount_limit_settings
               (tenant_id, mount_equipment_id, settings_json, updated_at)
             VALUES (?, ?, ?, ?)`,
            [tenantId, mountId, JSON.stringify(settings), updatedAt],
          );
        return { outcome: "applied", row: await select() };
      });
    },
  };
}
