import { createDatabaseDriver } from "./database.js";
import {
  createGalleryRepository,
  defaultGalleryId,
} from "./gallery-repository.js";
import { applyMigrations } from "./migration-runner.js";
import { PortalRepositoryError } from "./portal-repository-error.js";

export { PortalRepositoryError };

/** Who may see the private gallery of a space: the core's two modes. */
export const PORTAL_MODES = Object.freeze(["none", "link"]);
/** The longest public name and gallery name, in characters. */
export const PUBLIC_NAME_MAX = 60;
export const PORTAL_NAME_MAX = 80;

const invalid = (message) =>
  new PortalRepositoryError("invalid_request", message);

// Characters, not UTF-16 units: « é » or « 星 » count one, as the
// database's `length()` does.
const characters = (text) => [...text].length;

function nameValue(value, max, label) {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw invalid(`${label} must be a string.`);
  if (characters(value) > max)
    throw invalid(`${label} holds ${max} characters at most.`);
  // What the owner typed is kept as typed: never trimmed, never normalised.
  return value;
}

/**
 * The private gallery of a space as it was before there were several (« Galerie
 * privée » on screen; `portal` in the names of the code and of the routes):
 * its **default gallery** (« Toutes mes captures », `gallery-repository.js`)
 * — its random address, who may see it, its name — beside the space's public
 * name and equipment option. Dual SQLite/PostgreSQL, every read and write
 * bounded by the space (`tenant_id`), except the read by token, which is how
 * a visitor reaches a space. It applies no rule of who may do what: the
 * routes do. The other galleries of a space are `gallery-repository.js`'s.
 */
export async function createPortalRepository({
  databasePath,
  databaseUrl,
  driver,
  dialect = driver?.dialect ?? (databaseUrl ? "postgres" : "sqlite"),
} = {}) {
  const ownsDriver = !driver;
  const db = driver || createDatabaseDriver({ databasePath, databaseUrl });
  await applyMigrations(db, dialect);
  const galleries = await createGalleryRepository({ driver: db, dialect });

  const names = async (tenantId) =>
    (
      await db.query(
        "SELECT public_name, public_name_refused_at FROM organizations WHERE id = ?",
        [tenantId],
      )
    ).rows[0] || null;

  /** The default gallery and the space's names, as before. */
  const toPortal = (gallery, space) => ({
    token: gallery.token ?? null,
    mode: gallery.mode,
    publicName: space?.public_name ?? null,
    portalName: gallery.name ?? null,
    publicNameRefusedAt: space?.public_name_refused_at ?? null,
    portalNameRefusedAt: gallery.nameRefusedAt ?? null,
  });

  return {
    async close() {
      if (ownsDriver) await db.close();
    },

    /**
     * The private gallery of a space, `null` for a space that does not
     * exist. Its address is minted at the first read (18 random bytes,
     * base64url) and kept until a new one is asked for; two first reads at
     * once keep the same one.
     */
    async getPortal(tenantId) {
      const gallery = await galleries.ensureDefault(tenantId);
      if (!gallery) return null;
      return toPortal(gallery, await names(tenantId));
    },

    /** « Générer une nouvelle adresse »: the former one stops at once. */
    async regenerateToken(tenantId) {
      if (!(await galleries.ensureDefault(tenantId))) return null;
      return await galleries.regenerateToken(
        tenantId,
        defaultGalleryId(tenantId),
      );
    },

    /**
     * `none` or `link`; nothing else is stored, but the mode a composition
     * adds (`extraModes`, its names).
     */
    async setMode(tenantId, mode, { extraModes = [] } = {}) {
      if (![...PORTAL_MODES, ...extraModes].includes(mode))
        throw invalid(`Unknown gallery mode: ${String(mode)}.`);
      return Boolean(
        await galleries.update(tenantId, defaultGalleryId(tenantId), {
          mode,
          extraModes,
        }),
      );
    },

    /**
     * The public name (60 characters at most) and the gallery's name (80),
     * both optional: a field left `undefined` is unchanged, `null` or ""
     * empties it. Saving a name clears the time the team refused that one.
     */
    async setNames(tenantId, { publicName, portalName } = {}) {
      const publicValue =
        publicName === undefined
          ? undefined
          : nameValue(publicName, PUBLIC_NAME_MAX, "The public name");
      const portalValue =
        portalName === undefined
          ? undefined
          : nameValue(portalName, PORTAL_NAME_MAX, "The gallery's name");
      if (!(await names(tenantId))) return false;
      if (publicValue !== undefined)
        await db.run(
          "UPDATE organizations SET public_name = ?, public_name_refused_at = NULL WHERE id = ?",
          [publicValue, tenantId],
        );
      if (portalValue !== undefined)
        await galleries.update(tenantId, defaultGalleryId(tenantId), {
          name: portalValue,
        });
      return true;
    },

    /**
     * The space a private gallery's address leads to, `null` when no space
     * holds it as its default gallery's. Its mode is returned as stored:
     * whether this visitor may see the gallery is the route's decision.
     */
    async spaceByPortalToken(token) {
      const gallery = await galleries.byToken(token);
      if (!gallery?.isDefault) return null;
      return {
        tenantId: gallery.tenantId,
        ...toPortal(gallery, await names(gallery.tenantId)),
      };
    },

    /** « Masquer le matériel par défaut » of the space. */
    async hideDefaultEquipment(tenantId) {
      const row = (
        await db.query(
          "SELECT hide_default_equipment FROM organizations WHERE id = ?",
          [tenantId],
        )
      ).rows[0];
      return Boolean(Number(row?.hide_default_equipment || 0));
    },

    async setHideDefaultEquipment(tenantId, hidden) {
      const result = await db.run(
        "UPDATE organizations SET hide_default_equipment = ? WHERE id = ?",
        [hidden ? 1 : 0, tenantId],
      );
      return result.rowCount === 1;
    },
  };
}
