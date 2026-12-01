// The rules a file attached to a capture follows beside the images
// (LINEAR-VARIANT-01): its digest is held like an image's — a late task of
// deletion never removes its bytes, the sweep of orphans never names them —
// while the derived files of the image it was (a reclassified linear render)
// are still deleted: a file has none.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  FILE_DELETION_SCOPES,
  createFileDeletionRunner,
  recordFileDeletions,
} from "../dist/persistence/capture-file-deletions.js";
import { captureOrphanReport } from "../dist/captures/orphans.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";

const at = "2026-11-07T10:28:00.000Z";
const LINEAR = "c".repeat(64);

async function withAttachment(fn) {
  const directory = await mkdtemp(join(tmpdir(), "astro-attachment-rules-"));
  const db = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(db, "sqlite");
  const tenantId = randomUUID();
  const captureId = randomUUID();
  await db.run(
    "INSERT INTO organizations (id, name, created_at) VALUES (?, 'Espace', ?)",
    [tenantId, at],
  );
  await db.run(
    `INSERT INTO capture_attachments
       (id, tenant_id, capture_id, role, original_name, content_type,
        byte_size, sha256, created_at)
     VALUES (?, ?, ?, 'linear', 'IC1805_linear.tif', 'image/tiff', 19, ?, ?)`,
    [randomUUID(), tenantId, captureId, LINEAR, at],
  );
  try {
    await fn({ db, tenantId });
  } finally {
    await db.close();
    await rm(directory, { force: true, recursive: true });
  }
}

test("a task of every file is cancelled by a file attached to a capture; a task of the derived files is done", async () => {
  await withAttachment(async ({ db, tenantId }) => {
    const removed = [];
    const runner = createFileDeletionRunner({
      db,
      files: { remove: async (reference) => removed.push(reference) },
    });
    await recordFileDeletions(db, { tenantId, digests: [LINEAR] });
    assert.deepEqual(await runner.attempt({ tenantId, digests: [LINEAR] }), {
      done: 0,
      cancelled: 1,
      deferred: 0,
      failed: 0,
    });
    await recordFileDeletions(db, {
      tenantId,
      digests: [LINEAR],
      scope: FILE_DELETION_SCOPES.derived,
    });
    assert.deepEqual(
      await runner.attempt({
        tenantId,
        digests: [LINEAR],
        scope: FILE_DELETION_SCOPES.derived,
      }),
      { done: 1, cancelled: 0, deferred: 0, failed: 0 },
    );
    assert.deepEqual(removed, [{ tenantId, sha256: LINEAR, file: "derived" }]);
  });
});

test("the sweep of orphans holds the digest of a file attached to a capture: its original is no orphan, a missing one is reported", async () => {
  await withAttachment(async ({ db, tenantId }) => {
    const listing = (files) => ({
      kind: "test",
      async *list() {
        yield* files;
      },
    });
    const kept = await captureOrphanReport({
      db,
      files: listing([
        { sha256: LINEAR, file: "original", size: 19, lastModified: at },
      ]),
      tenantId,
      now: new Date("2026-11-08T00:00:00.000Z"),
    });
    assert.deepEqual(kept.spaces[0].orphans, []);
    assert.equal(kept.spaces[0].images, 1);
    const lost = await captureOrphanReport({
      db,
      files: listing([]),
      tenantId,
    });
    assert.equal(lost.spaces[0].missing.length, 1);
    assert.equal(lost.spaces[0].missing[0].sha256, LINEAR);
    assert.ok(lost.spaces[0].missing[0].attachmentId);
  });
});
