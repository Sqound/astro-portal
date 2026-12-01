import { createMountLimitRepository } from "../persistence/mount-limit-repository.js";
import {
  MOUNT_LIMIT_ZONES_PER_MOUNT,
  MountLimitError,
  mountLimitId,
  mountLimitSetInput,
  mountLimitSetResource,
  mountLimitSettingsInput,
  mountLimitSettingsResource,
  mountLimitWriteTime,
  mountLimitZoneId,
  mountLimitZoneInput,
  mountLimitZoneResource,
} from "../equipment/mount-limits.js";

/**
 * POSITIONS-LIMITES-RESTE-02 — the limits measured on the mounts of a
 * space (`mount-limits.schema.json`), in named sets, for the phones of the
 * space and the web session. Framework-free: the routes supply the space and
 * turn the values and errors into HTTP.
 *
 * A relevé, never an offer: no capability gates a read or a write, and the
 * read-only window of an ended subscription does not stop it (protecting
 * the equipment is never sold; the phone's own copy holds anyway).
 *
 * Methods:
 * - read({ tenantId, mountId }) -> `{ mountId, sets, zones, deleted,
 *     settings }`
 * - putSet({ tenantId, mountId, setId, body }) -> `{ outcome, set }`
 * - deleteSet({ tenantId, mountId, setId, deletedAt }) -> `{ outcome:
 *     "deleted", set }` (its zones deleted with it)
 * - putZone({ tenantId, mountId, zoneId, body }) -> `{ outcome, zone }`
 * - deleteZone({ tenantId, mountId, zoneId, deletedAt }) -> `{ outcome:
 *     "deleted", zone }`
 * - putSettings({ tenantId, mountId, body }) -> `{ outcome, settings }`
 *
 * `outcome`: `applied`, `superseded` (a later write is kept and returned),
 * `deleted` (a tombstone holds the id: it never comes back). Refusals: 404
 * mount_not_found, 409 limit_of_another_mount, 409 limit_set_not_found (a
 * zone sent before its set), 409 limit_set_of_another_assembly, 409
 * mount_limit_zones_full, 400 invalid_request.
 */
export async function createMountLimitService({
  driver,
  dialect,
  repository,
  now = () => new Date(),
} = {}) {
  const store =
    repository || (await createMountLimitRepository({ driver, dialect }));

  const requireMount = async (tenantId, mountId) => {
    if (!(await store.mountHeld(tenantId, mountId)))
      throw new MountLimitError("mount_not_found", "The mount was not found.", {
        status: 404,
      });
  };

  const refuse = (outcome) => {
    if (outcome === "elsewhere")
      throw new MountLimitError(
        "limit_of_another_mount",
        "This set or zone belongs to another mount.",
        { status: 409 },
      );
    if (outcome === "noSet")
      throw new MountLimitError(
        "limit_set_not_found",
        "The set of this zone was not found: send the set first.",
        { status: 409 },
      );
    if (outcome === "otherAssembly")
      throw new MountLimitError(
        "limit_set_of_another_assembly",
        "A set stays with the set-up it was measured with.",
        { status: 409 },
      );
    if (outcome === "full")
      throw new MountLimitError(
        "mount_limit_zones_full",
        "This mount holds too many zones.",
        { status: 409, maxZones: MOUNT_LIMIT_ZONES_PER_MOUNT },
      );
  };

  const deletionTime = (deletedAt) =>
    deletedAt ? mountLimitWriteTime(deletedAt, now()) : now().toISOString();

  return {
    repository: store,

    async read({ tenantId, mountId }) {
      await requireMount(tenantId, mountId);
      const sets = await store.sets(tenantId, mountId);
      const zones = await store.zones(tenantId, mountId);
      const live = (rows) => rows.filter((row) => !row.deleted_at);
      const gone = (rows) =>
        rows
          .filter((row) => row.deleted_at)
          .map((row) => ({ id: row.id, deletedAt: row.deleted_at }));
      return {
        mountId,
        sets: live(sets).map((row) => mountLimitSetResource(row, sets)),
        zones: live(zones).map(mountLimitZoneResource),
        deleted: { sets: gone(sets), zones: gone(zones) },
        settings: mountLimitSettingsResource(
          await store.settings(tenantId, mountId),
        ),
      };
    },

    async putSet({ tenantId, mountId, setId, body }) {
      await requireMount(tenantId, mountId);
      const result = await store.putSet({
        tenantId,
        mountId,
        setId: mountLimitId(setId, "setId"),
        set: mountLimitSetInput(body?.set),
        updatedAt: mountLimitWriteTime(body?.updatedAt, now()),
        timestamp: now().toISOString(),
      });
      refuse(result.outcome);
      return {
        outcome: result.outcome,
        set: mountLimitSetResource(
          result.row,
          await store.sets(tenantId, mountId),
        ),
      };
    },

    async deleteSet({ tenantId, mountId, setId, deletedAt }) {
      await requireMount(tenantId, mountId);
      const result = await store.deleteSet({
        tenantId,
        mountId,
        setId: mountLimitId(setId, "setId"),
        deletedAt: deletionTime(deletedAt),
        timestamp: now().toISOString(),
      });
      refuse(result.outcome);
      return { outcome: "deleted", set: mountLimitSetResource(result.row) };
    },

    async putZone({ tenantId, mountId, zoneId, body }) {
      await requireMount(tenantId, mountId);
      const id = mountLimitZoneId(zoneId);
      const { setId, ...zone } = mountLimitZoneInput(body?.zone);
      const result = await store.putZone({
        tenantId,
        mountId,
        zoneId: id,
        setId,
        zone,
        updatedAt: mountLimitWriteTime(body?.updatedAt, now()),
        maxZones: MOUNT_LIMIT_ZONES_PER_MOUNT,
        timestamp: now().toISOString(),
      });
      refuse(result.outcome);
      return {
        outcome: result.outcome,
        zone: mountLimitZoneResource(result.row),
      };
    },

    async deleteZone({ tenantId, mountId, zoneId, deletedAt }) {
      await requireMount(tenantId, mountId);
      const result = await store.deleteZone({
        tenantId,
        mountId,
        zoneId: mountLimitZoneId(zoneId),
        deletedAt: deletionTime(deletedAt),
        timestamp: now().toISOString(),
      });
      refuse(result.outcome);
      return { outcome: "deleted", zone: mountLimitZoneResource(result.row) };
    },

    async putSettings({ tenantId, mountId, body }) {
      await requireMount(tenantId, mountId);
      const result = await store.putSettings({
        tenantId,
        mountId,
        settings: mountLimitSettingsInput(body?.settings),
        updatedAt: mountLimitWriteTime(body?.updatedAt, now()),
      });
      return {
        outcome: result.outcome,
        settings: mountLimitSettingsResource(result.row),
      };
    },
  };
}
