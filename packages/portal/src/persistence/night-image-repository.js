import { randomUUID } from "node:crypto";
import { createDatabaseDriver } from "./database.js";
import { applyMigrations } from "./migration-runner.js";
import { sessionRowById } from "./observation-session-repository.js";
import { recordFileDeletions } from "./capture-file-deletions.js";
import { nightImageResource } from "../sessions/night-images.js";

/**
 * The rows of `session_images` (migration 153): the photos and sketches of a
 * night. A night of another space and a night that does not exist read the
 * same (`null`); a night in the trash holds no new image. The bytes are the
 * capture store's; deleting a row records, in the same transaction, the task
 * that deletes the files (`capture-file-deletions.js`), which the service
 * then tries at once.
 */
export async function createNightImageRepository({
  databasePath,
  databaseUrl,
  driver,
  dialect = driver?.dialect ?? (databaseUrl ? "postgres" : "sqlite"),
} = {}) {
  const ownsDriver = !driver;
  const db = driver || createDatabaseDriver({ databasePath, databaseUrl });
  await applyMigrations(db, dialect);

  const rowsOf = async (executor, tenantId, sessionId) =>
    (
      await executor.query(
        `SELECT * FROM session_images WHERE tenant_id = ? AND session_id = ?
         ORDER BY position, created_at, id`,
        [tenantId, sessionId],
      )
    ).rows;

  return {
    db,

    async close() {
      if (ownsDriver) await db.close();
    },

    /** Whether the night is in the space and not in the trash. */
    async sessionHeld(tenantId, sessionId) {
      const row = await sessionRowById(db, { tenantId, sessionId });
      return Boolean(row);
    },

    /** The images of a night, in order. */
    async list(tenantId, sessionId) {
      return (await rowsOf(db, tenantId, sessionId)).map(nightImageResource);
    },

    /** One image of a night, or `null`; `row` for the digest. */
    async get(tenantId, sessionId, imageId) {
      const row = (
        await db.query(
          `SELECT * FROM session_images
           WHERE tenant_id = ? AND session_id = ? AND id = ?`,
          [tenantId, sessionId, String(imageId ?? "")],
        )
      ).rows[0];
      return row
        ? { resource: nightImageResource(row), sha256: row.sha256 }
        : null;
    },

    async findByClientId(tenantId, sessionId, clientId) {
      const row = (
        await db.query(
          `SELECT * FROM session_images
           WHERE tenant_id = ? AND session_id = ? AND client_id = ?`,
          [tenantId, sessionId, clientId],
        )
      ).rows[0];
      return row ? nightImageResource(row) : null;
    },

    /**
     * The bytes the space stores (every image of every capture, every file
     * attached to one, every image of a night), as `usedBytes` of the
     * capture repository counts them.
     */
    async usedBytes(tenantId) {
      const row = (
        await db.query(
          `SELECT
             (SELECT COALESCE(SUM(byte_size), 0) FROM capture_variants
                WHERE tenant_id = ?)
             + (SELECT COALESCE(SUM(byte_size), 0) FROM capture_attachments
                WHERE tenant_id = ?)
             + (SELECT COALESCE(SUM(byte_size), 0) FROM session_images
                WHERE tenant_id = ?) AS total`,
          [tenantId, tenantId, tenantId],
        )
      ).rows[0];
      return Number(row?.total || 0);
    },

    /**
     * Writes the image unless the night already holds `maxCount` of them
     * (`{ kind: "full" }`) or an image of this `clientId` (`{ kind:
     * "existing", image }`, nothing written: the offline queue sent it
     * twice). Answers `{ kind: "created", image }`.
     */
    async insert({
      tenantId,
      sessionId,
      input,
      stored,
      maxCount,
      timestamp = new Date().toISOString(),
    }) {
      return await db.transaction(async (tx) => {
        const existing = (
          await tx.query(
            `SELECT * FROM session_images
             WHERE tenant_id = ? AND session_id = ? AND client_id = ?`,
            [tenantId, sessionId, input.clientId],
          )
        ).rows[0];
        if (existing)
          return { kind: "existing", image: nightImageResource(existing) };
        const held = await rowsOf(tx, tenantId, sessionId);
        if (held.length >= maxCount) return { kind: "full" };
        const position =
          held.reduce((top, row) => Math.max(top, Number(row.position)), -1) +
          1;
        const id = randomUUID();
        await tx.run(
          `INSERT INTO session_images
             (id, tenant_id, session_id, client_id, kind, caption, taken_at,
              position, content_type, byte_size, width, height, sha256,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            tenantId,
            sessionId,
            input.clientId,
            input.kind,
            input.caption,
            input.takenAt,
            position,
            stored.contentType,
            stored.bytes.length,
            stored.width,
            stored.height,
            stored.sha256,
            timestamp,
            timestamp,
          ],
        );
        const row = (
          await tx.query("SELECT * FROM session_images WHERE id = ?", [id])
        ).rows[0];
        return { kind: "created", image: nightImageResource(row) };
      });
    },

    /**
     * Changes the kind, the caption or the time of an image, and its place:
     * `position` moves it to that index (the others keep their order and
     * are counted again from 0). `null` when the image is not there.
     */
    async update({
      tenantId,
      sessionId,
      imageId,
      changes,
      timestamp = new Date().toISOString(),
    }) {
      return await db.transaction(async (tx) => {
        const rows = await rowsOf(tx, tenantId, sessionId);
        const row = rows.find((candidate) => candidate.id === imageId);
        if (!row) return null;
        const columns = {
          kind: "kind",
          caption: "caption",
          takenAt: "taken_at",
        };
        const set = Object.keys(columns).filter((key) => key in changes);
        if (set.length)
          await tx.run(
            `UPDATE session_images SET ${set
              .map((key) => `${columns[key]} = ?`)
              .join(", ")}, updated_at = ? WHERE id = ?`,
            [...set.map((key) => changes[key]), timestamp, imageId],
          );
        if ("position" in changes) {
          const order = rows.filter((candidate) => candidate.id !== imageId);
          order.splice(Math.min(changes.position, order.length), 0, row);
          for (const [index, ordered] of order.entries())
            if (Number(ordered.position) !== index || ordered.id === imageId)
              await tx.run(
                "UPDATE session_images SET position = ?, updated_at = ? WHERE id = ?",
                [index, timestamp, ordered.id],
              );
        }
        return nightImageResource(
          (
            await tx.query("SELECT * FROM session_images WHERE id = ?", [
              imageId,
            ])
          ).rows[0],
        );
      });
    },

    /**
     * Deletes the image, closes the gap in the order, and records the task
     * that deletes its files. Answers `{ image, sha256 }` or `null`.
     */
    async remove({ tenantId, sessionId, imageId, at = new Date() }) {
      return await db.transaction(async (tx) => {
        const row = (
          await tx.query(
            `SELECT * FROM session_images
             WHERE tenant_id = ? AND session_id = ? AND id = ?`,
            [tenantId, sessionId, imageId],
          )
        ).rows[0];
        if (!row) return null;
        await tx.run("DELETE FROM session_images WHERE id = ?", [row.id]);
        const rest = await rowsOf(tx, tenantId, sessionId);
        for (const [index, other] of rest.entries())
          if (Number(other.position) !== index)
            await tx.run(
              "UPDATE session_images SET position = ? WHERE id = ?",
              [index, other.id],
            );
        await recordFileDeletions(tx, {
          tenantId,
          digests: [row.sha256],
          at,
        });
        return { image: nightImageResource(row), sha256: String(row.sha256) };
      });
    },

    /** How many images each night holds: `Map(sessionId -> count)`. */
    async countsBySession(tenantId, sessionIds) {
      const counts = new Map();
      const ids = [...new Set(sessionIds)].filter(Boolean);
      for (let start = 0; start < ids.length; start += 200) {
        const slice = ids.slice(start, start + 200);
        const rows = (
          await db.query(
            `SELECT session_id, COUNT(*) AS total FROM session_images
             WHERE tenant_id = ? AND session_id IN (${slice.map(() => "?").join(", ")})
             GROUP BY session_id`,
            [tenantId, ...slice],
          )
        ).rows;
        for (const row of rows)
          counts.set(String(row.session_id), Number(row.total));
      }
      return counts;
    },
  };
}

/**
 * The images of a night leave with the night (the erasure of a session,
 * `session-trash-repository.js`): the rows are deleted and the task that
 * deletes their files is written, in the caller's transaction. Answers the
 * digests, for the caller to try the deletion once the transaction commits.
 */
export async function eraseSessionImages(
  transaction,
  { tenantId, sessionId, at = new Date() },
) {
  const rows = (
    await transaction.query(
      "SELECT sha256 FROM session_images WHERE tenant_id = ? AND session_id = ?",
      [tenantId, sessionId],
    )
  ).rows;
  const digests = [...new Set(rows.map((row) => String(row.sha256)))];
  if (!digests.length) return [];
  await transaction.run(
    "DELETE FROM session_images WHERE tenant_id = ? AND session_id = ?",
    [tenantId, sessionId],
  );
  await recordFileDeletions(transaction, { tenantId, digests, at });
  return digests;
}
