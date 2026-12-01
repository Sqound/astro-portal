// CAPTURES-PORTAL-02: « Orientation », the quarter turns the owner gives the
// whole capture — a display instruction: the original keeps its bytes and its
// digest; the derived files, the public addresses and the viewers' sizes follow.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import { schemaErrors } from "../../astro-contracts/tests/schema-assert.mjs";
import { createPublicGalleryService } from "../dist/captures/public-gallery.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { createPrivateGalleryService } from "../dist/private-gallery/private-gallery.js";
import { capturePathFor } from "../dist/uploads/capture-storage.js";
import { captureStore } from "../dist/uploads/capture-store.js";
import { onBothBackends } from "./helpers/both-backends.mjs";
import { refusal, withServices } from "./helpers/journal-space.mjs";
import { SYNC, image } from "./helpers/metadata-space.mjs";

await registerJsx();
const { turnedPoint, turnedAnnotations } =
  await import("portal/components/plate-solving/PlateOverlay.js");
const { turnedSize } = await import("portal/captures/public-capture-view.js");

const schema = (name) =>
  readFile(
    new URL(`../../astro-contracts/schemas/api/${name}`, import.meta.url),
    "utf8",
  ).then(JSON.parse);
const at = "2026-10-14T09:00:00.000Z";

// ——— the owner's service ———

onBothBackends(
  "orientation starts at 0, is written by the web and by a device (a quarter turn per step), persists, never conflicts with itself, and leaves the original intact",
  async (driver) => {
    await withServices(driver, {}, async ({ owner, space, send }) => {
      const bytes = image(`o-${randomUUID()}`);
      const created = (await send(bytes, {}, SYNC)).body.capture;
      const common = {
        tenantId: space.tenantId,
        userId: space.userId,
        captureId: created.id,
      };
      const first = await owner.get(common);
      assert.equal(first.orientation, 0);
      const listed = (await owner.list({ ...common })).captures.find(
        (item) => item.id === created.id,
      );
      assert.equal(listed.orientation, 0);
      const right = await owner.update({
        ...common,
        changes: { orientation: 90 },
      });
      assert.equal(right.orientation, 90);
      assert.equal(right.revision, first.revision + 1);
      const device = await owner.update({
        ...common,
        changes: { orientation: 270 },
        by: "device",
        ifMatch: right.revision,
      });
      assert.equal(device.orientation, 270);
      // The same value again moves nothing.
      const same = await owner.update({
        ...common,
        changes: { orientation: 270 },
      });
      assert.equal(same.revision, device.revision);
      // Back to the original orientation.
      const back = await owner.update({
        ...common,
        changes: { orientation: 0 },
      });
      assert.equal(back.orientation, 0);
      assert.equal(
        Number(
          (
            await driver.query(
              "SELECT orientation FROM captures WHERE id = ?",
              [created.id],
            )
          ).rows[0].orientation,
        ),
        0,
      );
      // Only the quarter turns.
      for (const value of [45, 360, -90, "90", null, 91]) {
        const bad = await refusal(
          owner.update({ ...common, changes: { orientation: value } }),
        );
        assert.equal(bad.code, "invalid_request", String(value));
      }
      // One change per call.
      const two = await refusal(
        owner.update({
          ...common,
          changes: { orientation: 90, qualityPublic: false },
        }),
      );
      assert.equal(two.code, "invalid_request");
      // Another space's owner turns nothing.
      const other = await refusal(
        owner.update({
          tenantId: randomUUID(),
          userId: space.userId,
          captureId: created.id,
          changes: { orientation: 90 },
        }),
      );
      assert.equal(other.code, "capture_not_found");
      assert.equal((await owner.get(common)).orientation, 0);
      // The original: same digest, same size, whatever the turn; the derived
      // files carry the turn, the original never does.
      await owner.update({ ...common, changes: { orientation: 180 } });
      const row = (
        await driver.query(
          "SELECT sha256, byte_size FROM captures WHERE id = ?",
          [created.id],
        )
      ).rows[0];
      assert.equal(
        row.sha256,
        createHash("sha256").update(bytes).digest("hex"),
      );
      assert.equal(Number(row.byte_size), bytes.length);
      const original = await owner.media({ ...common, variant: "original" });
      assert.equal(original.file, "original");
      assert.equal(original.orientation, undefined);
      assert.equal(original.sha256, row.sha256);
      const preview = await owner.media({ ...common, variant: "preview" });
      assert.equal(preview.orientation, 180);
      assert.equal(preview.sha256, row.sha256);
    });
  },
);

// ——— the galleries ———

async function withGalleries(exercise) {
  const directory = await mkdtemp(join(tmpdir(), "astro-orientation-"));
  process.env.ASTRO_PORTAL_CAPTURES_DIR = join(directory, "captures");
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(driver, "sqlite");
  const files = {
    sharedCopy: async ({ tenantId, sha256 }) => ({
      path: capturePathFor(tenantId, sha256),
    }),
  };
  const gallery = await createPublicGalleryService({
    driver,
    ...files,
    imageSize: async () => null,
  });
  const privateGallery = await createPrivateGalleryService({
    driver,
    ...files,
  });
  try {
    await exercise({ driver, gallery, privateGallery });
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
}

async function seed(driver) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const captureId = randomUUID();
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, "Espace de synthèse", at, "Camille"],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "test-only", at],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)",
    [randomUUID(), tenantId, userId, at],
  );
  const digest = (suffix) =>
    createHash("sha256").update(`${captureId}${suffix}`).digest("hex");
  await driver.run(
    "INSERT INTO captures (id, tenant_id, original_name, sha256, byte_size, status, stage, visibility, created_at) VALUES (?, ?, ?, ?, ?, 'uploaded', 'finalized', 'public', ?)",
    [captureId, tenantId, "M45.jpg", digest(""), 100, at],
  );
  for (const [id, suffix, isMain] of [
    [captureId, "", 1],
    [`${captureId}-v`, "-v", 0],
  ])
    await driver.run(
      "INSERT INTO capture_variants (id, capture_id, tenant_id, sha256, byte_size, original_name, width, height, source, is_main, is_public, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'astro-sync', ?, 1, ?)",
      [
        id,
        captureId,
        tenantId,
        digest(suffix),
        100,
        `${id}.jpg`,
        2160,
        3840,
        isMain,
        at,
      ],
    );
  return { tenantId, userId, captureId };
}

test("the public gallery: the files are served with the capture's turn, its addresses carry it, the contract accepts them, the sizes follow", async () => {
  await withGalleries(async ({ driver, gallery }) => {
    const space = await seed(driver);
    const get = async () =>
      await gallery.get({ captureId: space.captureId, locale: "fr" });
    const plain = await get();
    assert.equal("orientation" in plain, false);
    assert.match(plain.media.image, /\?v=[0-9a-f]{12}$/);
    assert.equal(
      (await gallery.media({ captureId: space.captureId, variant: "image" }))
        .orientation,
      0,
    );
    await driver.run("UPDATE captures SET orientation = 90 WHERE id = ?", [
      space.captureId,
    ]);
    const turned = await get();
    assert.equal(turned.orientation, 90);
    assert.match(turned.media.image, /\?v=[0-9a-f]{12}&o=90$/);
    assert.match(
      turned.media.thumbnail,
      /variant=thumbnail&v=[0-9a-f]{12}&o=90$/,
    );
    assert.match(
      turned.variants[0].media.image,
      /imageId=[^&]+&v=[0-9a-f]{12}&o=90$/,
    );
    // The variant's pixel size is the turned file's.
    assert.deepEqual(turned.variants[0].image, { width: 3840, height: 2160 });
    const contract = await schema("gallery.schema.json");
    assert.deepEqual(
      schemaErrors({ ...contract, $ref: "#/$defs/capture" }, turned),
      [],
    );
    assert.equal(
      (await gallery.media({ captureId: space.captureId, variant: "image" }))
        .orientation,
      90,
    );
    assert.equal(
      (
        await gallery.media({
          captureId: space.captureId,
          variant: "image",
          imageId: `${space.captureId}-v`,
        })
      ).orientation,
      90,
    );
  });
});

test("the private gallery: the view carries the turn and the turned size, the media carries the turn", async () => {
  await withGalleries(async ({ driver, privateGallery }) => {
    const space = await seed(driver);
    const set = await privateGallery.update({
      tenantId: space.tenantId,
      userId: space.userId,
      changes: { mode: "link", confirmVerifiers: true },
      origin: "https://p.test",
    });
    const token = new URL(set.address).pathname.split("/").pop();
    const view = async () =>
      (await privateGallery.capture({ token, captureId: space.captureId })).view
        .capture;
    assert.equal("orientation" in (await view()), false);
    await driver.run("UPDATE captures SET orientation = 270 WHERE id = ?", [
      space.captureId,
    ]);
    const turned = await view();
    assert.equal(turned.orientation, 270);
    assert.deepEqual(turned.variants[0].image, { width: 3840, height: 2160 });
    // The shared copy exists (a store of this test's own).
    const store = captureStore({});
    await store.put(
      {
        tenantId: space.tenantId,
        sha256: createHash("sha256").update(`${space.captureId}`).digest("hex"),
        file: "shared",
      },
      (path) => writeFile(path, Buffer.from("jpeg")),
    );
    const media = await privateGallery.media({
      token,
      captureId: space.captureId,
      variant: "image",
    });
    assert.equal(media.orientation, 270);
  });
});

// ——— the viewer's maths ———

test("the sky annotations turn with the image: each quarter turn sends the corners where the image's corners go", () => {
  const solved = { width: 200, height: 100 };
  // The top-left corner goes to the top-right after 90° clockwise, to the
  // bottom-right after 180°, to the bottom-left after 270°.
  assert.deepEqual(turnedPoint(0, 0, solved, 0), { x: 0, y: 0 });
  assert.deepEqual(turnedPoint(0, 0, solved, 90), { x: 100, y: 0 });
  assert.deepEqual(turnedPoint(0, 0, solved, 180), { x: 200, y: 100 });
  assert.deepEqual(turnedPoint(0, 0, solved, 270), { x: 0, y: 200 });
  // The bottom-right corner (200, 100) opposite way.
  assert.deepEqual(turnedPoint(200, 100, solved, 90), { x: 0, y: 200 });
  assert.deepEqual(turnedPoint(200, 100, solved, 270), { x: 100, y: 0 });
  // Four quarter turns bring a point back.
  let point = { x: 37, y: 61 };
  let size = { ...solved };
  for (let turn = 0; turn < 4; turn += 1) {
    point = turnedPoint(point.x, point.y, size, 90);
    size = { width: size.height, height: size.width };
  }
  assert.deepEqual(point, { x: 37, y: 61 });
  // The list: the displayed image is 100 × 200 after 90°, so the solved file
  // was 200 × 100; the other fields are kept.
  const list = [{ pixelx: 50, pixely: 20, name: "Alcyone", vmag: 2.9 }];
  assert.deepEqual(
    turnedAnnotations(list, { naturalWidth: 100, naturalHeight: 200 }, 90),
    [{ pixelx: 80, pixely: 50, name: "Alcyone", vmag: 2.9 }],
  );
  assert.equal(
    turnedAnnotations(list, { naturalWidth: 200, naturalHeight: 100 }, 0),
    list,
  );
  assert.deepEqual(turnedSize({ width: 2160, height: 3840 }, 90), {
    width: 3840,
    height: 2160,
  });
  assert.deepEqual(turnedSize({ width: 2160, height: 3840 }, 180), {
    width: 2160,
    height: 3840,
  });
  assert.equal(turnedSize(null, 90), null);
});
