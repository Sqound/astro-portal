import { randomUUID } from "node:crypto";
import { createDatabaseDriver } from "./database.js";
import { applyMigrations } from "./migration-runner.js";
import { PortalRepositoryError } from "./portal-repository-error.js";
import { generateRandomToken } from "./random-token.js";

/**
 * The private galleries of a space (migration 156): several per space, each
 * with its random address, its name, its mode and its content. Dual
 * SQLite/PostgreSQL, every read and write bounded by the space
 * (`tenant_id`), except the read by token, which is how a visitor reaches a
 * gallery. It applies no rule of who may see what (`private-gallery.js`
 * does), and knows no offer: a composition's limit is the service's.
 *
 * **The default gallery** (« Toutes mes captures », `is_default = 1`, id
 * `default:` and the space's id) is the gallery a space had before: always
 * `all`, never deleted, at the same address. While the columns `portal_*` of
 * `organizations` remain (an older version of the code reads and writes
 * them during a deployment, or after a rollback), the default gallery is
 * written there **first**, then in `galleries`; and where the two differ
 * when it is read, `organizations` wins (it holds the last write of either
 * version) and the gallery's row is brought in line. No write needs a
 * transaction for it: a write cut between the two is finished by the next
 * read.
 */

/** The modes the core serves. `invited` is a composition's (`extraMode`). */
export const GALLERY_CORE_MODES = Object.freeze(["none", "link", "open"]);
/** Every mode a row may hold: the core's and the composition's one. */
export const GALLERY_STORED_MODES = Object.freeze([
  ...GALLERY_CORE_MODES,
  "invited",
]);
/** `all`: every capture, as the gallery of before; `selection`: its items. */
export const GALLERY_CONTENTS = Object.freeze(["all", "selection"]);
export const GALLERY_NAME_MAX = 80;
/** The most captures one call adds or removes. */
export const GALLERY_ITEMS_BATCH_MAX = 500;

/** The id of a space's default gallery. */
export const defaultGalleryId = (tenantId) => `default:${tenantId}`;

/**
 * The mode `organizations.portal_mode` keeps for the default gallery: its
 * check knows `none`, `link` and `invited`, and an older version of the code
 * serves `none` for anything it does not know. `open` shows public captures
 * only, which an older version cannot filter: it reads `none`.
 */
export const organizationMode = (mode) => (mode === "open" ? "none" : mode);

const invalid = (message) =>
  new PortalRepositoryError("invalid_request", message);

const characters = (text) => [...text].length;

function nameValue(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "string")
    throw invalid("The gallery's name must be a string.");
  if (characters(value) > GALLERY_NAME_MAX)
    throw invalid(
      `The gallery's name holds ${GALLERY_NAME_MAX} characters at most.`,
    );
  return value;
}

function modeValue(mode, extraModes) {
  if (![...GALLERY_CORE_MODES, ...extraModes].includes(mode))
    throw invalid(`Unknown gallery mode: ${String(mode)}.`);
  return mode;
}

function contentValue(content) {
  if (!GALLERY_CONTENTS.includes(content))
    throw invalid(`Unknown gallery content: ${String(content)}.`);
  return content;
}

/** A row of `galleries` as the service reads it. */
function toGallery(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    token: row.token,
    isDefault: Number(row.is_default) === 1,
    name: row.name ?? null,
    nameRefusedAt: row.name_refused_at ?? null,
    mode: row.mode,
    content: row.content,
    position: Number(row.position || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const GALLERY_COLUMNS = `g.id, g.tenant_id, g.token, g.is_default, g.name,
  g.name_refused_at, g.mode, g.content, g.position, g.created_at,
  g.updated_at`;

// The default gallery's own columns in `organizations`, beside it.
const ORGANIZATION_COLUMNS = `o.portal_token AS o_token,
  o.portal_mode AS o_mode, o.portal_name AS o_name,
  o.portal_name_refused_at AS o_name_refused_at, o.public_name AS o_public_name`;

/** Whether the row of a default gallery and its space's columns differ. */
const differs = (row) =>
  (row.o_token != null && row.o_token !== row.token) ||
  row.o_mode !== organizationMode(row.mode) ||
  (row.o_name ?? null) !== (row.name ?? null) ||
  (row.o_name_refused_at ?? null) !== (row.name_refused_at ?? null);

/** The order of a space's galleries: the default one, then by creation. */
const ORDER = "g.is_default DESC, g.created_at ASC, g.id ASC";

export async function createGalleryRepository({
  databasePath,
  databaseUrl,
  driver,
  dialect = driver?.dialect ?? (databaseUrl ? "postgres" : "sqlite"),
  now = () => new Date().toISOString(),
} = {}) {
  const ownsDriver = !driver;
  const db = driver || createDatabaseDriver({ databasePath, databaseUrl });
  await applyMigrations(db, dialect);

  /**
   * The default gallery's row brought in line with its space's columns
   * (they win), `row` read with `ORGANIZATION_COLUMNS`. Answers the row as
   * it now is.
   */
  async function aligned(row) {
    if (!row || Number(row.is_default) !== 1 || !differs(row)) return row;
    const next = {
      ...row,
      token: row.o_token ?? row.token,
      // A gallery `open` reads `none` there: it stays `open` while the
      // space's column says `none`.
      mode: row.o_mode === organizationMode(row.mode) ? row.mode : row.o_mode,
      name: row.o_name ?? null,
      name_refused_at: row.o_name_refused_at ?? null,
    };
    await db.run(
      `UPDATE galleries SET token = ?, mode = ?, name = ?, name_refused_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [
        next.token,
        next.mode,
        next.name,
        next.name_refused_at,
        row.id,
        row.tenant_id,
      ],
    );
    return next;
  }

  const readRow = async (where, params) =>
    (
      await db.query(
        `SELECT ${GALLERY_COLUMNS}, ${ORGANIZATION_COLUMNS}
         FROM galleries g JOIN organizations o ON o.id = g.tenant_id
         WHERE ${where}`,
        params,
      )
    ).rows[0] || null;

  /**
   * The default gallery of a space, created at its first read from the
   * space's columns (the same address, mode and name; an address minted
   * now, as before, when the space has none yet); `null` for a space that
   * does not exist. Two first reads at once keep one gallery and one
   * address.
   */
  async function ensureDefault(tenantId) {
    const id = defaultGalleryId(tenantId);
    const found = await readRow("g.id = ? AND g.tenant_id = ?", [id, tenantId]);
    if (found) return toGallery(await aligned(found));
    const space = (
      await db.query(
        `SELECT id, created_at, portal_token, portal_mode, portal_name,
                portal_name_refused_at
         FROM organizations WHERE id = ?`,
        [tenantId],
      )
    ).rows[0];
    if (!space) return null;
    if (!space.portal_token) {
      await db.run(
        "UPDATE organizations SET portal_token = ? WHERE id = ? AND portal_token IS NULL",
        [generateRandomToken(), tenantId],
      );
    }
    await db.run(
      `INSERT INTO galleries
         (id, tenant_id, token, is_default, name, name_refused_at, mode,
          content, position, created_at, updated_at)
       SELECT ?, o.id, o.portal_token, 1, o.portal_name,
              o.portal_name_refused_at, o.portal_mode, 'all', 0,
              o.created_at, o.created_at
       FROM organizations o WHERE o.id = ? AND o.portal_token IS NOT NULL
       ON CONFLICT DO NOTHING`,
      [id, tenantId],
    );
    const row = await readRow("g.id = ? AND g.tenant_id = ?", [id, tenantId]);
    return row ? toGallery(await aligned(row)) : null;
  }

  /** One gallery of a space, `null` when the space has no such gallery. */
  async function get(tenantId, galleryId) {
    const id = String(galleryId ?? "");
    if (id === defaultGalleryId(tenantId)) return await ensureDefault(tenantId);
    const row = await readRow("g.id = ? AND g.tenant_id = ?", [id, tenantId]);
    return row ? toGallery(row) : null;
  }

  /** Writes the default gallery's columns of its space (first). */
  async function writeOrganization(tenantId, columns) {
    const names = Object.keys(columns);
    if (!names.length) return;
    await db.run(
      `UPDATE organizations SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`,
      [...names.map((name) => columns[name]), tenantId],
    );
  }

  return {
    async close() {
      if (ownsDriver) await db.close();
    },

    ensureDefault,
    get,

    /** Every gallery of a space, the default one first, then by creation. */
    async list(tenantId) {
      if (!(await ensureDefault(tenantId))) return [];
      return (
        await db.query(
          `SELECT ${GALLERY_COLUMNS} FROM galleries g
           WHERE g.tenant_id = ? ORDER BY ${ORDER}`,
          [tenantId],
        )
      ).rows.map(toGallery);
    },

    /** How many galleries a space has, its default one counted. */
    async count(tenantId) {
      const row = (
        await db.query(
          "SELECT COUNT(*) AS total FROM galleries WHERE tenant_id = ?",
          [tenantId],
        )
      ).rows[0];
      return Number(row?.total || 0);
    },

    /**
     * The gallery an address leads to, with its space's public name, `null`
     * when no gallery holds it — the default gallery by the address its
     * space's columns hold (an address an older version of the code just
     * minted or replaced included: the gallery then takes it). Its mode is
     * returned as stored: whether this visitor may see the gallery is the
     * service's decision.
     */
    async byToken(token) {
      if (typeof token !== "string" || !token) return null;
      let row = await readRow("g.token = ?", [token]);
      if (row) {
        row = await aligned(row);
        if (row.token !== token) row = null;
      }
      if (!row) {
        const space = (
          await db.query(
            "SELECT id FROM organizations WHERE portal_token = ?",
            [token],
          )
        ).rows[0];
        if (!space) return null;
        const gallery = await ensureDefault(space.id);
        if (!gallery || gallery.token !== token) return null;
        row = await readRow("g.id = ?", [gallery.id]);
        if (!row || row.token !== token) return null;
      }
      return { ...toGallery(row), publicName: row.o_public_name ?? null };
    },

    /**
     * A new gallery of a space (never a default one): `mode` `none` unless
     * given, `content` `selection` unless given, its own address. The
     * caller checks the limit of the space and the mode of a composition.
     */
    async create(
      tenantId,
      {
        name = null,
        content = "selection",
        mode = "none",
        extraModes = [],
      } = {},
    ) {
      if (!(await ensureDefault(tenantId))) return null;
      const id = randomUUID();
      // The order of creation is the order of the list and of the limit:
      // a gallery created in the same millisecond as the last one comes a
      // millisecond after it.
      const last = (
        await db.query(
          "SELECT MAX(created_at) AS last, MAX(position) AS position FROM galleries WHERE tenant_id = ?",
          [tenantId],
        )
      ).rows[0];
      let at = now();
      if (last?.last && at <= last.last)
        at = new Date(Date.parse(last.last) + 1).toISOString();
      const position = Number(last?.position ?? 0) + 1;
      await db.run(
        `INSERT INTO galleries
           (id, tenant_id, token, is_default, name, mode, content, position,
            created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          tenantId,
          generateRandomToken(),
          nameValue(name),
          modeValue(mode, extraModes),
          contentValue(content),
          position,
          at,
          at,
        ],
      );
      return await get(tenantId, id);
    },

    /**
     * Changes a gallery's `name` (saving one clears the team's refusal),
     * `content` or `mode`: a field left `undefined` is unchanged. The default
     * gallery starts `all` and may become a `selection` (its items are kept
     * while it is `all`, for a later return). Answers the gallery, `null` when the
     * space has no such gallery.
     */
    async update(
      tenantId,
      galleryId,
      { name, content, mode, extraModes = [] } = {},
    ) {
      const gallery = await get(tenantId, galleryId);
      if (!gallery) return null;
      const columns = {};
      if (name !== undefined) {
        columns.name = nameValue(name);
        columns.name_refused_at = null;
      }
      if (content !== undefined) {
        columns.content = contentValue(content);
      }
      if (mode !== undefined) columns.mode = modeValue(mode, extraModes);
      if (!Object.keys(columns).length) return gallery;
      if (gallery.isDefault)
        await writeOrganization(tenantId, {
          ...(columns.name !== undefined
            ? { portal_name: columns.name, portal_name_refused_at: null }
            : {}),
          ...(columns.mode !== undefined
            ? { portal_mode: organizationMode(columns.mode) }
            : {}),
        });
      columns.updated_at = now();
      const names = Object.keys(columns);
      await db.run(
        `UPDATE galleries SET ${names.map((column) => `${column} = ?`).join(", ")}
         WHERE id = ? AND tenant_id = ?`,
        [...names.map((column) => columns[column]), gallery.id, tenantId],
      );
      return await get(tenantId, gallery.id);
    },

    /** « Générer une nouvelle adresse »: the former one stops at once. */
    async regenerateToken(tenantId, galleryId) {
      const gallery = await get(tenantId, galleryId);
      if (!gallery) return null;
      const token = generateRandomToken();
      if (gallery.isDefault)
        await writeOrganization(tenantId, { portal_token: token });
      await db.run(
        "UPDATE galleries SET token = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [token, now(), gallery.id, tenantId],
      );
      return token;
    },

    /**
     * Deletes a gallery and its items; never the default one (`409
     * default_gallery`). The captures stay. `removed(transaction, {
     * tenantId, galleryId })` is called in the same transaction first, for
     * what a composition keeps about the gallery (the invitations to it).
     * True when it was there.
     */
    async remove(tenantId, galleryId, { removed = null } = {}) {
      const gallery = await get(tenantId, galleryId);
      if (!gallery) return false;
      if (gallery.isDefault)
        throw new PortalRepositoryError(
          "default_gallery",
          "« Toutes mes captures » is never deleted.",
          { status: 409 },
        );
      return await db.transaction(async (tx) => {
        await tx.run(
          "DELETE FROM gallery_items WHERE gallery_id = ? AND tenant_id = ?",
          [gallery.id, tenantId],
        );
        await removed?.(tx, { tenantId, galleryId: gallery.id });
        const deleted = await tx.run(
          "DELETE FROM galleries WHERE id = ? AND tenant_id = ? AND is_default = 0",
          [gallery.id, tenantId],
        );
        return deleted.rowCount === 1;
      });
    },

    /**
     * Adds captures of the space to a gallery's selection (a capture of
     * another space, or one that does not exist, is left out; one already
     * there stays where it is). Answers how many were added, `null` when the
     * space has no such gallery.
     */
    async addCaptures(tenantId, galleryId, captureIds) {
      const gallery = await get(tenantId, galleryId);
      if (!gallery) return null;
      const ids = itemIds(captureIds);
      const at = now();
      let added = 0;
      const last = (
        await db.query(
          "SELECT MAX(position) AS last FROM gallery_items WHERE gallery_id = ?",
          [gallery.id],
        )
      ).rows[0]?.last;
      let position = last == null ? 0 : Number(last) + 1;
      for (const captureId of ids) {
        const written = await db.run(
          `INSERT INTO gallery_items (gallery_id, capture_id, tenant_id, position, added_at)
           SELECT ?, c.id, c.tenant_id, ?, ? FROM captures c
           WHERE c.id = ? AND c.tenant_id = ?
           ON CONFLICT DO NOTHING`,
          [gallery.id, position, at, captureId, tenantId],
        );
        if (written.rowCount === 1) {
          added += 1;
          position += 1;
        }
      }
      return added;
    },

    /** Takes captures out of a gallery's selection: how many left it. */
    async removeCaptures(tenantId, galleryId, captureIds) {
      const gallery = await get(tenantId, galleryId);
      if (!gallery) return null;
      let removed = 0;
      for (const captureId of itemIds(captureIds))
        removed += (
          await db.run(
            "DELETE FROM gallery_items WHERE gallery_id = ? AND tenant_id = ? AND capture_id = ?",
            [gallery.id, tenantId, captureId],
          )
        ).rowCount;
      return removed;
    },

    /** The captures of a gallery's selection, in their order. */
    async captureIds(tenantId, galleryId) {
      return (
        await db.query(
          `SELECT capture_id FROM gallery_items
           WHERE gallery_id = ? AND tenant_id = ?
           ORDER BY position ASC, added_at ASC, capture_id ASC`,
          [String(galleryId ?? ""), tenantId],
        )
      ).rows.map((row) => row.capture_id);
    },

    /** The galleries whose selection holds a capture of the space. */
    async galleryIdsOfCapture(tenantId, captureId) {
      return (
        await db.query(
          `SELECT g.id FROM gallery_items i
           JOIN galleries g ON g.id = i.gallery_id
           WHERE i.tenant_id = ? AND i.capture_id = ?
           ORDER BY ${ORDER}`,
          [tenantId, String(captureId ?? "")],
        )
      ).rows.map((row) => row.id);
    },

    /**
     * What « Exporter mes données » may carry of a space's galleries: each
     * gallery's name, mode, content, dates and, for a selection, its
     * captures (each by its id with what reads it beside the rest of the
     * file: its title, its first target, its session and its plan), never
     * its address (a file passed on must not open a gallery). A read only:
     * the default gallery is read as its space's columns make it (they win,
     * as for every read), and a space whose default gallery was never read
     * gets it as its first read would write it, without writing anything
     * nor minting an address. A gallery deleted is no longer there.
     */
    async exportOf(tenantId) {
      const space = (
        await db.query(
          `SELECT id, created_at, portal_mode, portal_name
           FROM organizations WHERE id = ?`,
          [tenantId],
        )
      ).rows[0];
      if (!space) return [];
      const rows = (
        await db.query(
          `SELECT ${GALLERY_COLUMNS}, ${ORGANIZATION_COLUMNS}
           FROM galleries g JOIN organizations o ON o.id = g.tenant_id
           WHERE g.tenant_id = ? ORDER BY ${ORDER}`,
          [tenantId],
        )
      ).rows;
      const galleries = rows.map((row) => {
        if (Number(row.is_default) !== 1 || !differs(row))
          return toGallery(row);
        return {
          ...toGallery(row),
          mode:
            row.o_mode === organizationMode(row.mode) ? row.mode : row.o_mode,
          name: row.o_name ?? null,
        };
      });
      if (!galleries.some((gallery) => gallery.isDefault))
        galleries.unshift({
          id: defaultGalleryId(tenantId),
          isDefault: true,
          name: space.portal_name ?? null,
          mode: space.portal_mode,
          content: "all",
          createdAt: space.created_at,
          updatedAt: space.created_at,
        });
      const items = (
        await db.query(
          `SELECT i.gallery_id, i.capture_id, i.added_at, c.title,
                  c.target_id, c.session_id, c.plan_id,
                  c.created_at AS capture_created_at
           FROM gallery_items i
           JOIN captures c ON c.id = i.capture_id AND c.tenant_id = i.tenant_id
           WHERE i.tenant_id = ?
           ORDER BY i.gallery_id, i.position ASC, i.added_at ASC,
                    i.capture_id ASC`,
          [tenantId],
        )
      ).rows;
      return galleries.map((gallery) => ({
        id: gallery.id,
        default: gallery.isDefault,
        name: gallery.name,
        content: gallery.content,
        mode: gallery.mode,
        createdAt: gallery.createdAt,
        updatedAt: gallery.updatedAt,
        captures:
          gallery.content === "selection"
            ? items
                .filter((item) => item.gallery_id === gallery.id)
                .map((item) => ({
                  id: item.capture_id,
                  title: item.title ?? null,
                  targetId: item.target_id ?? null,
                  sessionId: item.session_id ?? null,
                  planId: item.plan_id ?? null,
                  createdAt: item.capture_created_at ?? null,
                  addedAt: item.added_at,
                }))
            : [],
      }));
    },
  };
}

/** The ids of one call, each once, strings, at most `GALLERY_ITEMS_BATCH_MAX`. */
function itemIds(captureIds) {
  if (!Array.isArray(captureIds)) throw invalid("captureIds is a list.");
  const ids = [...new Set(captureIds.map((id) => String(id ?? "")))].filter(
    Boolean,
  );
  if (ids.length > GALLERY_ITEMS_BATCH_MAX)
    throw invalid(
      `captureIds holds ${GALLERY_ITEMS_BATCH_MAX} captures at most.`,
    );
  return ids;
}
