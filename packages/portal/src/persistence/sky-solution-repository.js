import { publishChange } from "../api/change-bus.js";

/**
 * The sky solutions of the images of a space's captures (migration
 * `capture-sky-solutions`): one row per image solved
 * (`capture_sky_solutions.image_id`, the main image or a variant), keyed to
 * that image's digest, and the owner's switch of each capture
 * (`captures.sky_annotations`). Every read and write is bounded by the
 * space: another space's capture or image is exactly as absent as one that
 * does not exist. The caller validates the solution
 * (`captures/sky-solution.js`).
 *
 * Every read answers the solution an image **reaches** (`solutionReachesSql`):
 * its own, or — when it has none — the one of another image of the same
 * capture with exactly its pixel size. The renderings of one stack (raw,
 * linear, bicolour, HOO, a stronger contrast…) are the same pixels: Astro
 * Sync solves the first one it sends and answers « already » for the others,
 * and the owner may promote any of them to the main image afterwards. An
 * inherited solution is read as the image's own (its id, its digest), never
 * written: nothing is copied, so deleting the one row takes the inheritance
 * with it.
 */

const parse = (row) => ({
  imageId: row.image_id,
  captureId: row.capture_id,
  sha256: row.sha256,
  source: row.source,
  solution: JSON.parse(row.solution_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  // The image the row was solved on: the image itself, or the one it
  // inherits from.
  solvedImageId: row.solved_image_id ?? row.image_id,
});

/**
 * The SQL condition « the solution `solution` (a row of
 * `capture_sky_solutions`, solved on the image `donor`) is the one of the
 * image `receiver` » — the one rule of inheritance, read by this repository
 * and by the « missing » list (`capture-repository.js`). Its own row; or,
 * for an image that is not a milestone of the night (`role` progression: a
 * partial stack, other pixels), a row of an image of the same capture solved
 * at the receiver's very width and height (a solution of a reduced copy is
 * the donor's alone). The solution declares the size it was solved at, so a
 * donor whose own size was never read (a processing that a restart cut) is
 * no obstacle; a donor whose size is known and differs is. An image whose
 * size is not read yet inherits nothing.
 */
export function solutionReachesSql(
  dialect,
  { receiver = "r", donor = "d", solution = "s" } = {},
) {
  const solved = (key) =>
    dialect === "postgres"
      ? `CAST(${solution}.solution_json::jsonb ->> '${key}' AS INTEGER)`
      : `CAST(json_extract(${solution}.solution_json, '$.${key}') AS INTEGER)`;
  return `(${solution}.image_id = ${receiver}.id OR (
    ${solution}.capture_id = ${receiver}.capture_id
    AND ${receiver}.role IS NULL AND ${donor}.role IS NULL
    AND ${receiver}.width IS NOT NULL AND ${receiver}.height IS NOT NULL
    AND (${donor}.width IS NULL OR ${donor}.width = ${receiver}.width)
    AND (${donor}.height IS NULL OR ${donor}.height = ${receiver}.height)
    AND ${solved("width")} = ${receiver}.width
    AND ${solved("height")} = ${receiver}.height))`;
}

export async function createSkySolutionRepository({ driver }) {
  if (!driver) throw new Error("The sky solutions need a database.");
  const db = driver;

  // The solutions the images reach, the image's own first, then the main
  // image's, then the oldest image's: one per image (`reached`).
  const reach = `SELECT r.id AS image_id, r.sha256 AS sha256,
      s.capture_id, s.source, s.solution_json, s.created_at, s.updated_at,
      s.image_id AS solved_image_id
    FROM capture_variants r
    JOIN capture_sky_solutions s ON s.capture_id = r.capture_id
    JOIN capture_variants d ON d.id = s.image_id
    WHERE ${solutionReachesSql(db.dialect)}`;
  const order = `ORDER BY r.id,
      CASE WHEN s.image_id = r.id THEN 0 ELSE 1 END, d.is_main DESC,
      d.created_at, d.id`;
  const reached = (rows) => {
    const found = new Map();
    for (const row of rows)
      if (!found.has(row.image_id)) found.set(row.image_id, parse(row));
    return found;
  };

  return {
    /** The solution one image of a capture of the space reaches, or `null`. */
    async forImage(tenantId, captureId, imageId) {
      return (
        reached(
          (
            await db.query(
              `${reach} AND r.tenant_id = ? AND r.capture_id = ? AND r.id = ?
               ${order}`,
              [tenantId, String(captureId ?? ""), String(imageId ?? "")],
            )
          ).rows,
        ).get(String(imageId ?? "")) ?? null
      );
    },

    /** The solutions the images of one capture reach: `Map<imageId, solution>`. */
    async forCapture(tenantId, captureId) {
      return reached(
        (
          await db.query(
            `${reach} AND r.tenant_id = ? AND r.capture_id = ? ${order}`,
            [tenantId, String(captureId ?? "")],
          )
        ).rows,
      );
    },

    /**
     * What a visitor's gallery may read of a capture's solutions (the
     * caller checked the capture is public): its main image's id and, while
     * the owner's switch is on, the solutions its images reach
     * (`Map<imageId, solution>`); an empty map while the switch is off.
     */
    async galleryOf(captureId) {
      const id = String(captureId ?? "");
      const capture = (
        await db.query("SELECT sky_annotations FROM captures WHERE id = ?", [
          id,
        ])
      ).rows[0];
      const main = (
        await db.query(
          "SELECT id FROM capture_variants WHERE capture_id = ? AND is_main = 1",
          [id],
        )
      ).rows[0];
      const solutions =
        capture && Number(capture.sky_annotations) === 1
          ? reached(
              (await db.query(`${reach} AND r.capture_id = ? ${order}`, [id]))
                .rows,
            )
          : new Map();
      return { mainImageId: main?.id ?? null, solutions };
    },

    /**
     * Writes the solution of one image, idempotent by digest: the same
     * solution sent again for the same bytes changes nothing (`changed:
     * false`); another one for the same bytes replaces it (a solver run
     * again). The image must still be the capture's and still hold these
     * bytes, checked in the same transaction: `{ created, changed }`, or
     * `null` when it is not (the capture changed meanwhile).
     */
    async put({ tenantId, captureId, imageId, sha256, solution, at }) {
      const text = JSON.stringify(solution);
      const result = await db.transaction(async (tx) => {
        const image = (
          await tx.query(
            `SELECT id FROM capture_variants
             WHERE tenant_id = ? AND capture_id = ? AND id = ? AND sha256 = ?`,
            [tenantId, captureId, imageId, sha256],
          )
        ).rows[0];
        if (!image) return null;
        const held = (
          await tx.query(
            "SELECT solution_json FROM capture_sky_solutions WHERE image_id = ?",
            [imageId],
          )
        ).rows[0];
        if (held && held.solution_json === text)
          return { created: false, changed: false };
        if (held) {
          await tx.run(
            `UPDATE capture_sky_solutions
             SET solution_json = ?, source = ?, sha256 = ?, updated_at = ?
             WHERE image_id = ?`,
            [text, solution.source, sha256, at, imageId],
          );
          return { created: false, changed: true };
        }
        await tx.run(
          `INSERT INTO capture_sky_solutions
             (image_id, capture_id, tenant_id, sha256, solution_json, source,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [imageId, captureId, tenantId, sha256, text, solution.source, at, at],
        );
        return { created: true, changed: true };
      });
      if (result?.changed) publishChange({ tenantId, domains: ["captures"] });
      return result;
    },

    /**
     * Deletes the row solved on one image (`solvedImageId` of a read) —
     * and with it what the images of its size inherited; whether one was
     * deleted.
     */
    async remove(tenantId, captureId, imageId) {
      const result = await db.run(
        "DELETE FROM capture_sky_solutions WHERE tenant_id = ? AND capture_id = ? AND image_id = ?",
        [tenantId, String(captureId ?? ""), String(imageId ?? "")],
      );
      const deleted = result.rowCount === 1;
      if (deleted) publishChange({ tenantId, domains: ["captures"] });
      return deleted;
    },

    /** The owner's switch of a capture of the space; whether it was written. */
    async setAnnotationsEnabled(tenantId, captureId, enabled) {
      const result = await db.run(
        "UPDATE captures SET sky_annotations = ? WHERE id = ? AND tenant_id = ?",
        [enabled ? 1 : 0, String(captureId ?? ""), tenantId],
      );
      const written = result.rowCount === 1;
      if (written) publishChange({ tenantId, domains: ["captures"] });
      return written;
    },
  };
}
