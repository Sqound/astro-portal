import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { createDataExportService } from "../dist/data-export/service.js";
import {
  createGalleryRepository,
  defaultGalleryId,
} from "../dist/persistence/gallery-repository.js";
import { readDataExport } from "../dist/data-import/reader.js";
import { schemaErrors } from "../dist/data-import/schema-check.js";
import { onBothBackends, seedSpace } from "./helpers/both-backends.mjs";

// The box « Galeries » of « Exporter mes données », on SQLite and on
// PostgreSQL: each gallery of the space by its name, content, mode, dates
// and chosen captures, never its address; the default gallery as its
// space's columns make it, without a write; a gallery deleted no longer
// there; another space's galleries never. Every name is invented.

const at = "2026-11-18T09:00:00.000Z";
const contracts = new URL("../../astro-contracts/", import.meta.url);
const schema = async (path) =>
  JSON.parse(await readFile(new URL(`schemas/${path}`, contracts), "utf8"));

/** The entries of a ZIP the service wrote, by name. */
function entriesOf(bytes) {
  const buffer = Buffer.from(bytes);
  const end = buffer.length - 22;
  const entries = new Map();
  let offset = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < buffer.readUInt16LE(end + 10); index += 1) {
    const packed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extra = buffer.readUInt16LE(offset + 30);
    const comment = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26);
    const method = buffer.readUInt16LE(local + 8);
    const raw = buffer.subarray(start, start + packed);
    entries.set(
      name,
      (method === 8 ? inflateRawSync(raw) : raw).toString("utf8"),
    );
    offset += 46 + nameLength + extra + comment;
  }
  return entries;
}

async function space(driver, captures = 0) {
  const tenantId = randomUUID();
  await seedSpace(driver, tenantId, null, at);
  const captureIds = [];
  for (let index = 0; index < captures; index += 1) {
    const id = randomUUID();
    await driver.run(
      `INSERT INTO captures (id, tenant_id, status, stage, visibility, title, target_id, created_at)
       VALUES (?, ?, 'uploaded', 'finalized', 'private', ?, ?, ?)`,
      [id, tenantId, `Capture ${index + 1}`, index ? null : "m31", at],
    );
    captureIds.push(id);
  }
  return { tenantId, captureIds };
}

const addresses = async (driver, tenantId) => [
  ...(
    await driver.query("SELECT token FROM galleries WHERE tenant_id = ?", [
      tenantId,
    ])
  ).rows.map((row) => row.token),
  ...(
    await driver.query("SELECT portal_token FROM organizations WHERE id = ?", [
      tenantId,
    ])
  ).rows
    .map((row) => row.portal_token)
    .filter(Boolean),
];

onBothBackends(
  "a space whose gallery was never read: its default gallery, made as its first read would, nothing written",
  async (driver) => {
    const service = await createDataExportService({ driver });
    const { tenantId } = await space(driver);
    await driver.run(
      "UPDATE organizations SET portal_mode = 'link', portal_name = ? WHERE id = ?",
      ["Ciel d’automne", tenantId],
    );
    const document = await service.galleries({ tenantId });
    assert.deepEqual(document.galleries, [
      {
        id: defaultGalleryId(tenantId),
        default: true,
        name: "Ciel d’automne",
        content: "all",
        mode: "link",
        createdAt: at,
        updatedAt: at,
        captures: [],
      },
    ]);
    assert.deepEqual(
      schemaErrors(
        await schema("export/data-export-galleries.schema.json"),
        document,
      ),
      [],
    );
    // A read only: no gallery row, no address minted.
    assert.deepEqual(await addresses(driver, tenantId), []);
  },
);

onBothBackends(
  "the box « Galeries »: names, contents, modes, dates and chosen captures, never an address, the same in the ZIP and on its route",
  async (driver) => {
    const service = await createDataExportService({ driver });
    const galleries = await createGalleryRepository({ driver });
    const { tenantId, captureIds } = await space(driver, 3);
    const other = await space(driver, 1);
    await galleries.ensureDefault(tenantId);
    const messier = await galleries.create(tenantId, {
      name: "Messier 2026",
      content: "selection",
      mode: "link",
    });
    await galleries.addCaptures(tenantId, messier.id, [
      captureIds[0],
      captureIds[2],
    ]);
    const everything = await galleries.create(tenantId, {
      name: "Pour un ami",
      content: "all",
      mode: "none",
    });
    const elsewhere = await galleries.create(other.tenantId, {
      name: "Ailleurs",
      content: "selection",
    });
    await galleries.addCaptures(other.tenantId, elsewhere.id, other.captureIds);

    const archive = await service.archive({
      tenantId,
      parts: ["galleries", "plans"],
      date: "2026-11-18",
    });
    const entries = entriesOf(archive.bytes);
    assert.deepEqual(
      [...entries.keys()],
      ["README.md", "plans.json", "galleries.json"],
    );
    assert.match(
      entries.get("README.md"),
      /^formatVersion: 1\nexportedAt: .+\nparts: plans\naddedParts: galleries\n\n/,
    );
    const file = JSON.parse(entries.get("galleries.json"));
    assert.deepEqual(
      schemaErrors(
        await schema("export/data-export-galleries.schema.json"),
        file,
      ),
      [],
    );
    assert.deepEqual(
      file.galleries.map(({ id, default: main, name, content, mode }) => ({
        id,
        main,
        name,
        content,
        mode,
      })),
      [
        {
          id: defaultGalleryId(tenantId),
          main: true,
          name: null,
          content: "all",
          mode: "none",
        },
        {
          id: messier.id,
          main: false,
          name: "Messier 2026",
          content: "selection",
          mode: "link",
        },
        {
          id: everything.id,
          main: false,
          name: "Pour un ami",
          content: "all",
          mode: "none",
        },
      ],
    );
    const chosen = file.galleries[1].captures;
    assert.deepEqual(
      chosen.map(({ id, title, targetId }) => ({ id, title, targetId })),
      [
        { id: captureIds[0], title: "Capture 1", targetId: "m31" },
        { id: captureIds[2], title: "Capture 3", targetId: null },
      ],
    );
    for (const capture of chosen) {
      assert.equal(capture.createdAt, at);
      assert.match(capture.addedAt, /^\d{4}-\d{2}-\d{2}T/);
    }
    assert.deepEqual(file.galleries[0].captures, []);
    assert.deepEqual(file.galleries[2].captures, []);

    // Never an address, nor anything of another space.
    const text = [...entries.values()].join("\n");
    const tokens = await addresses(driver, tenantId);
    assert.equal(tokens.length >= 3, true);
    for (const token of tokens) assert.equal(text.includes(token), false);
    assert.equal(text.includes("token"), false);
    assert.equal(text.includes(elsewhere.id), false);
    assert.equal(text.includes(other.captureIds[0]), false);

    // The route's document is the file's box.
    const alone = await service.galleries({ tenantId });
    assert.equal(alone.part, "galleries");
    assert.deepEqual(alone.galleries, file.galleries);

    // The summary counts it, with what it adds to the file.
    const summary = await service.summary({ tenantId, date: "2026-11-18" });
    assert.equal(summary.parts.galleries.count, 3);
    assert.ok(summary.parts.galleries.estimatedBytes > 76);
    const routes = await schema("api/data-export.schema.json");
    assert.deepEqual(
      schemaErrors({ ...routes.$defs.summary, $defs: routes.$defs }, summary),
      [],
    );

    // A private portal's import leaves the box aside: nothing to recreate
    // (the captures are not in the file), nothing reported as unknown.
    const read = readDataExport(Buffer.from(archive.bytes));
    assert.deepEqual(Object.keys(read.documents), ["plans"]);
    assert.deepEqual(read.unknownFiles, []);
    assert.equal(read.absent.includes("galleries"), false);
  },
);

onBothBackends(
  "export and erasure agree: a gallery deleted, a capture taken out, the space's columns written by an older version",
  async (driver) => {
    const service = await createDataExportService({ driver });
    const galleries = await createGalleryRepository({ driver });
    const { tenantId, captureIds } = await space(driver, 2);
    await galleries.ensureDefault(tenantId);
    const kept = await galleries.create(tenantId, { name: "Gardée" });
    const gone = await galleries.create(tenantId, { name: "Supprimée" });
    await galleries.addCaptures(tenantId, kept.id, captureIds);
    await galleries.addCaptures(tenantId, gone.id, captureIds);
    assert.equal(
      (await service.summary({ tenantId })).parts.galleries.count,
      3,
    );

    await galleries.remove(tenantId, gone.id);
    await galleries.removeCaptures(tenantId, kept.id, [captureIds[1]]);
    // An older version of the code writes the default gallery's columns.
    await driver.run(
      "UPDATE organizations SET portal_mode = 'link', portal_name = ? WHERE id = ?",
      ["Nom d’avant", tenantId],
    );

    const { galleries: exported } = await service.galleries({ tenantId });
    assert.deepEqual(
      exported.map((gallery) => gallery.name),
      ["Nom d’avant", "Gardée"],
    );
    assert.equal(exported[0].mode, "link");
    assert.deepEqual(
      exported[1].captures.map((capture) => capture.id),
      [captureIds[0]],
    );
    assert.equal(JSON.stringify(exported).includes(gone.id), false);
    assert.equal(
      (await service.summary({ tenantId })).parts.galleries.count,
      2,
    );
  },
);
