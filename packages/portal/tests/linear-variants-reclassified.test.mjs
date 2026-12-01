// Migration 135 (LINEAR-VARIANT-01): the linear renders Astro Sync sent as
// variants become files attached to their capture, once, at deployment —
// the bytes unmoved (same digest), the sky solution gone, the derived files
// left to a `derived` deletion task; a linear render that is the main image
// stays, and the service names it; any other image is untouched. Run again,
// it changes nothing.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createOwnerCaptureService } from "../dist/captures/owner-captures.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { individualStatements } from "../dist/persistence/migration-runner.js";
import {
  LINEAR_RENDER_TITLES,
  migrations,
  statementsFor,
} from "../dist/persistence/migrations.js";
import { onBothBackends, seedSpace } from "./helpers/both-backends.mjs";

const at = "2026-08-20T22:10:00.000Z";
const sha = (n) => n.toString(16).padStart(64, "0");

async function reclassify(driver) {
  const dialect = driver.dialect;
  const migration = migrations.find((entry) => entry.version === 135);
  await driver.transaction(async (tx) => {
    for (const source of statementsFor(migration, dialect))
      for (const statement of individualStatements(source))
        await tx.run(statement);
  });
}

async function capture(driver, tenantId, id) {
  await driver.run(
    `INSERT INTO captures (id, tenant_id, original_name, sha256, byte_size, status, stage, visibility, created_at)
     VALUES (?, ?, 'IC1805_final.jpg', ?, 100, 'uploaded', 'finalized', 'private', ?)`,
    [id, tenantId, createHash("sha256").update(id).digest("hex"), at],
  );
}

async function image(
  driver,
  tenantId,
  captureId,
  {
    id,
    digest,
    name,
    main = false,
    source = "astro-sync",
    title = null,
    generated = null,
    role = null,
  },
) {
  await driver.run(
    `INSERT INTO capture_variants
       (id, capture_id, tenant_id, sha256, byte_size, original_name, source,
        is_main, is_public, created_at, width, height, title,
        generated_title_json, role)
     VALUES (?, ?, ?, ?, 19000000, ?, ?, ?, 0, ?, 2946, 2955, ?, ?, ?)`,
    [
      id,
      captureId,
      tenantId,
      digest,
      name,
      source,
      main ? 1 : 0,
      at,
      title,
      generated ? JSON.stringify(generated) : null,
      role,
    ],
  );
}

onBothBackends(
  "migration 135: Astro Sync's linear renders sent as variants become files of their capture, the main image and the rest untouched",
  async (driver) => {
    const tenantId = randomUUID();
    await seedSpace(driver, tenantId, randomUUID(), at);
    const ic1805 = randomUUID();
    const alone = randomUUID();
    await capture(driver, tenantId, ic1805);
    await capture(driver, tenantId, alone);
    await image(driver, tenantId, ic1805, {
      id: "main",
      digest: sha(1),
      name: "IC1805_dualband.png",
      main: true,
    });
    // By its name.
    await image(driver, tenantId, ic1805, {
      id: "by-name",
      digest: sha(2),
      name: "IC1805_linear.tif",
    });
    // By its generated title (in Japanese, a finish after the name), any
    // name.
    await image(driver, tenantId, ic1805, {
      id: "by-title",
      digest: sha(3),
      name: "IC1805_stack.TIFF",
      generated: { en: "No processing", ja: "処理なし" },
    });
    // Not linear: a PNG titled « Sans traitement », a TIFF of the phone, a
    // milestone, another render.
    await image(driver, tenantId, ic1805, {
      id: "png",
      digest: sha(4),
      name: "IC1805_linear.png",
      title: "Sans traitement",
    });
    await image(driver, tenantId, ic1805, {
      id: "phone",
      digest: sha(5),
      name: "IC1805_linear.tif",
      source: "phone",
    });
    await image(driver, tenantId, ic1805, {
      id: "milestone",
      digest: sha(6),
      name: "IC1805_linear.tif",
      role: "progression",
    });
    await image(driver, tenantId, ic1805, {
      id: "hoo",
      digest: sha(7),
      name: "IC1805_hoo.tif",
      generated: { en: "HOO" },
    });
    // A linear render that is the main image of its capture: kept.
    await image(driver, tenantId, alone, {
      id: "alone-main",
      digest: sha(8),
      name: "IC1805_linear.tif",
      main: true,
    });
    await driver.run(
      `INSERT INTO capture_sky_solutions
         (image_id, capture_id, tenant_id, sha256, solution_json, source,
          created_at, updated_at)
       VALUES ('by-name', ?, ?, ?, '{}', 'astap', ?, ?)`,
      [ic1805, tenantId, sha(2), at, at],
    );

    await reclassify(driver);
    await reclassify(driver);

    const files = (
      await driver.query(
        "SELECT id, capture_id, role, original_name, content_type, sha256, width, height, bit_depth, created_at FROM capture_attachments WHERE tenant_id = ? ORDER BY id",
        [tenantId],
      )
    ).rows.map((row) => ({
      ...row,
      width: Number(row.width),
      height: Number(row.height),
    }));
    assert.deepEqual(
      files.map((row) => [row.id, row.capture_id, row.role, row.sha256]),
      [
        ["by-name", ic1805, "linear", sha(2)],
        ["by-title", ic1805, "linear", sha(3)],
      ],
    );
    assert.deepEqual(
      [
        files[0].content_type,
        files[0].width,
        files[0].height,
        files[0].bit_depth,
        files[0].created_at,
      ],
      ["image/tiff", 2946, 2955, null, at],
    );
    const images = (
      await driver.query(
        "SELECT id FROM capture_variants WHERE tenant_id = ? ORDER BY id",
        [tenantId],
      )
    ).rows.map((row) => row.id);
    assert.deepEqual(images, [
      "alone-main",
      "hoo",
      "main",
      "milestone",
      "phone",
      "png",
    ]);
    assert.equal(
      (
        await driver.query(
          "SELECT COUNT(*) AS count FROM capture_sky_solutions WHERE image_id = 'by-name'",
        )
      ).rows[0].count * 1,
      0,
    );
    // The derived files of the two images go; their originals stay.
    const tasks = (
      await driver.query(
        "SELECT sha256, scope FROM capture_file_deletions WHERE tenant_id = ? ORDER BY sha256",
        [tenantId],
      )
    ).rows;
    assert.deepEqual(
      tasks.map((row) => [row.sha256, row.scope]),
      [
        [sha(2), "derived"],
        [sha(3), "derived"],
      ],
    );
    // The storage counts the same bytes.
    const store = await createCaptureRepository({ driver, migrate: false });
    assert.equal(await store.usedBytes(tenantId), 8 * 19000000);
    // The main image left is named for the log.
    const owner = await createOwnerCaptureService({ driver });
    assert.deepEqual(
      (await owner.linearMainImages()).filter(
        (found) => found.tenantId === tenantId,
      ),
      [
        {
          tenantId,
          captureId: alone,
          imageId: "alone-main",
          originalName: "IC1805_linear.tif",
        },
      ],
    );
  },
);

onBothBackends(
  "migration 135 reads « Sans traitement » in the ten languages Astro Sync writes, as the owner's title too",
  async (driver) => {
    assert.equal(LINEAR_RENDER_TITLES.length, 10);
    const tenantId = randomUUID();
    await seedSpace(driver, tenantId, randomUUID(), at);
    const captureId = randomUUID();
    await capture(driver, tenantId, captureId);
    await image(driver, tenantId, captureId, {
      id: "main",
      digest: sha(100),
      name: "final.jpg",
      main: true,
    });
    for (const [index, title] of LINEAR_RENDER_TITLES.entries())
      await image(driver, tenantId, captureId, {
        id: `t${index}`,
        digest: sha(200 + index),
        name: `stack-${index}.tif`,
        ...(index % 2 ? { title } : { generated: { xx: `${title} · doux` } }),
      });
    await reclassify(driver);
    assert.equal(
      Number(
        (
          await driver.query(
            "SELECT COUNT(*) AS count FROM capture_attachments WHERE tenant_id = ?",
            [tenantId],
          )
        ).rows[0].count,
      ),
      10,
    );
  },
);
