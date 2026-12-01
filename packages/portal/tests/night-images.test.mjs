// The photos and sketches of a night (NUIT-IMAGES-01): sent, listed, read as
// a thumbnail and in full, refused (type, size, number, quota, read-only
// window), stripped of every metadata (a GPS position included, on an image
// made here that carries one), reordered, deleted with their files, deleted
// with their night, counted in the space's bytes and not in the captures,
// and carried by the data export as a list. On SQLite and, when
// ASTRO_PORTAL_TEST_DATABASE_URL is set, on PostgreSQL. Every image is made
// here, with a fictional position (12°34′56″ N, 98°7′6″ E, in the sea).
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import sharp from "sharp";
import { createNightImageService } from "../dist/api/night-images.js";
import { createSessionTrashService } from "../dist/api/session-trash.js";
import { createDataExportService } from "../dist/data-export/service.js";
import { OPEN_SOURCE_PROFILE } from "../dist/capabilities/profiles.js";
import { staticProfile } from "../dist/capabilities/provider.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { SESSION_IMAGES_DOWN_SQL } from "../dist/persistence/migrations.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import {
  NIGHT_IMAGE_MAX_BYTES,
  NIGHT_IMAGES_COUNT_AS_CAPTURES,
  NIGHT_IMAGES_PER_NIGHT,
  NightImageError,
  sanitizedNightImage,
} from "../dist/sessions/night-images.js";
import { captureStore } from "../dist/uploads/capture-store.js";

const at = "2026-11-21T20:00:00.000Z";
const GPS = {
  IFD0: {
    Make: "FakePhoneMaker",
    Model: "FakePhone 9",
    ImageDescription: "Chez Camille",
  },
  IFD3: {
    GPSLatitudeRef: "N",
    GPSLatitude: "12/1 34/1 56/1",
    GPSLongitudeRef: "E",
    GPSLongitude: "98/1 7/1 6/1",
  },
};

/** A photo of a phone: noise-free gradient, with EXIF (and a position). */
async function photo({
  width = 640,
  height = 480,
  exif = GPS,
  orientation,
} = {}) {
  let pipeline = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 30, g: 60, b: 120 },
    },
  }).jpeg({ quality: 90 });
  if (exif) pipeline = pipeline.withExif(exif);
  if (orientation) pipeline = pipeline.withMetadata({ orientation });
  return await pipeline.toBuffer();
}
const png = async () =>
  await sharp({
    create: { width: 200, height: 100, channels: 3, background: "#ddd" },
  })
    .png()
    .toBuffer();
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const meta = (label, extra = {}) => ({
  clientId: `client-${label}-aaaa`,
  kind: "photo",
  ...extra,
});
const refusal = async (promise, code, status) =>
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof NightImageError, String(error));
    assert.equal(error.code, code);
    if (status) assert.equal(error.status, status);
    return true;
  });

async function seedSpace(driver) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, "Col des Étoiles", at, "Camille"],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "test-only", at],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)",
    [randomUUID(), tenantId, userId, at],
  );
  return { tenantId, userId };
}

async function seedSession(driver, tenantId) {
  const id = randomUUID();
  await driver.run(
    "INSERT INTO observation_sessions (id, tenant_id, started_at, created_at, status) VALUES (?, ?, ?, ?, 'finished')",
    [id, tenantId, at, at],
  );
  return id;
}

async function withEngine(engine, fn, { provider = null, maxPerNight } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "astro-night-images-"));
  const previous = process.env.ASTRO_PORTAL_CAPTURES_DIR;
  process.env.ASTRO_PORTAL_CAPTURES_DIR = join(directory, "captures");
  let driver;
  if (engine === "postgres") {
    const url = process.env.ASTRO_PORTAL_TEST_DATABASE_URL;
    if (!/\/astro_test(?:_[0-9a-z_]+)?(?:\?|$)/.test(url))
      throw new Error(
        "ASTRO_PORTAL_TEST_DATABASE_URL must target astro_test_<name>.",
      );
    driver = PostgresDriver.open(url);
    await driver.run("DROP SCHEMA public CASCADE");
    await driver.run("CREATE SCHEMA public");
  } else {
    driver = createDatabaseDriver({
      databasePath: join(directory, "portal.sqlite"),
    });
  }
  await applyMigrations(driver, engine);
  const service = await createNightImageService({
    driver,
    dialect: engine,
    entitlementProvider: provider ?? staticProfile({ ...OPEN_SOURCE_PROFILE }),
    maxPerNight,
  });
  const space = await seedSpace(driver);
  const sessionId = await seedSession(driver, space.tenantId);
  const add = async (bytes, metadata, id = sessionId) =>
    await service.add({
      tenantId: space.tenantId,
      userId: space.userId,
      sessionId: id,
      metadata,
      bytes,
    });
  const read = async (stream) => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  try {
    await fn({ driver, service, space, sessionId, add, read, directory });
  } finally {
    await service.close();
    await driver.close();
    if (previous === undefined) delete process.env.ASTRO_PORTAL_CAPTURES_DIR;
    else process.env.ASTRO_PORTAL_CAPTURES_DIR = previous;
    await rm(directory, { force: true, recursive: true });
  }
}

/** One file of a ZIP, by its name (the entries are deflated or stored). */
function zipEntry(buffer, wanted) {
  const end = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(end), 0x06054b50);
  let at = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < buffer.readUInt16LE(end + 10); index += 1) {
    const method = buffer.readUInt16LE(at + 10);
    const packed = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    if (name === wanted) {
      const start =
        local +
        30 +
        buffer.readUInt16LE(local + 26) +
        buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + packed);
      return (method === 0 ? data : inflateRawSync(data)).toString("utf8");
    }
    at +=
      46 +
      nameLength +
      buffer.readUInt16LE(at + 30) +
      buffer.readUInt16LE(at + 32);
  }
  assert.fail(`${wanted} is not in the archive`);
}

const engines = ["sqlite"];
if (process.env.ASTRO_PORTAL_TEST_DATABASE_URL) engines.push("postgres");

test("the night image rules keep their numbers", () => {
  assert.equal(NIGHT_IMAGE_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(NIGHT_IMAGES_PER_NIGHT, 6);
  // They are not astro captures: the free offer's quota of captures never
  // sees them (one constant to change, here and in the service).
  assert.equal(NIGHT_IMAGES_COUNT_AS_CAPTURES, false);
});

test("sanitizedNightImage removes the position of a photo that carries one", async () => {
  const received = await photo();
  // The received image does carry the metadata (the test would prove nothing otherwise).
  const before = await sharp(received).metadata();
  assert.ok(before.exif, "the test image carries EXIF");
  assert.ok(received.includes(Buffer.from("FakePhoneMaker")));
  assert.ok(received.includes(Buffer.from("Chez Camille")));
  const stored = await sanitizedNightImage(received);
  const after = await sharp(stored.bytes).metadata();
  assert.equal(after.exif, undefined);
  assert.equal(after.xmp, undefined);
  assert.equal(after.iptc, undefined);
  assert.equal(after.orientation, undefined);
  // No trace of any field of the EXIF, nor of its header.
  for (const trace of [
    "FakePhoneMaker",
    "FakePhone 9",
    "Chez Camille",
    "Exif\0\0",
  ])
    assert.ok(!stored.bytes.includes(Buffer.from(trace)), trace);
  assert.equal(stored.contentType, "image/jpeg");
  assert.deepEqual([stored.width, stored.height], [640, 480]);
});

test("the pixels are turned by the orientation before it is removed", async () => {
  const received = await photo({
    width: 400,
    height: 200,
    exif: null,
    orientation: 6,
  });
  const stored = await sanitizedNightImage(received);
  assert.deepEqual([stored.width, stored.height], [200, 400]);
  assert.equal((await sharp(stored.bytes).metadata()).orientation, undefined);
});

test("a long side beyond 4096 px is reduced, never enlarged", async () => {
  const wide = await sharp({
    create: { width: 5000, height: 1000, channels: 3, background: "#456" },
  })
    .jpeg({ quality: 40 })
    .toBuffer();
  const stored = await sanitizedNightImage(wide);
  assert.deepEqual([stored.width, stored.height], [4096, 819]);
});

for (const engine of engines) {
  test(`${engine}: an image is sent, listed, read in full and as a thumbnail`, async () => {
    await withEngine(
      engine,
      async ({ add, service, space, sessionId, read }) => {
        const sent = await add(
          await photo({ width: 3000, height: 2000 }),
          meta("one", {
            caption: "  Le montage   ce soir  ",
            takenAt: "2026-11-21T19:42:00Z",
          }),
        );
        assert.equal(sent.created, true);
        const image = sent.image;
        assert.equal(image.kind, "photo");
        assert.equal(image.caption, "Le montage ce soir");
        assert.equal(image.takenAt, "2026-11-21T19:42:00.000Z");
        assert.equal(image.position, 0);
        assert.equal(image.visibility, "private");
        assert.equal(image.contentType, "image/jpeg");
        assert.deepEqual([image.width, image.height], [3000, 2000]);

        const sketch = await add(await png(), meta("two", { kind: "sketch" }));
        assert.equal(sketch.image.position, 1);
        assert.equal(sketch.image.contentType, "image/png");

        const listed = await service.list({
          tenantId: space.tenantId,
          sessionId,
        });
        assert.deepEqual(
          listed.images.map((entry) => entry.id),
          [image.id, sketch.image.id],
        );
        assert.deepEqual(listed.limits, {
          maxPerNight: 6,
          maxBytes: NIGHT_IMAGE_MAX_BYTES,
        });

        const full = await service.file({
          tenantId: space.tenantId,
          sessionId,
          imageId: image.id,
        });
        const bytes = await read(full.stream);
        assert.equal(full.contentType, "image/jpeg");
        assert.equal(bytes.length, image.byteSize);
        assert.equal((await sharp(bytes).metadata()).exif, undefined);

        const small = await service.file({
          tenantId: space.tenantId,
          sessionId,
          imageId: image.id,
          thumbnail: true,
        });
        const thumbnail = await read(small.stream);
        const info = await sharp(thumbnail).metadata();
        assert.equal(small.contentType, "image/webp");
        assert.equal(info.format, "webp");
        assert.equal(Math.max(info.width, info.height), 768);
        assert.ok(thumbnail.length < bytes.length);
      },
    );
  });

  test(`${engine}: a photo with a position stores no position, whatever route it takes`, async () => {
    await withEngine(
      engine,
      async ({ add, service, space, sessionId, read }) => {
        const received = await photo();
        const { image } = await add(received, meta("gps"));
        const full = await read(
          (
            await service.file({
              tenantId: space.tenantId,
              sessionId,
              imageId: image.id,
            })
          ).stream,
        );
        const thumbnail = await read(
          (
            await service.file({
              tenantId: space.tenantId,
              sessionId,
              imageId: image.id,
              thumbnail: true,
            })
          ).stream,
        );
        for (const bytes of [full, thumbnail])
          for (const trace of [
            "FakePhoneMaker",
            "Chez Camille",
            "Exif\0\0",
            "GPS",
          ])
            assert.ok(!bytes.includes(Buffer.from(trace)), trace);
        // The file on the disk is the stored copy, never what was received.
        const path = captureStore().pathOf({
          tenantId: space.tenantId,
          sha256: digest(full),
          file: "original",
        });
        assert.ok(path);
        assert.notEqual(digest(received), digest(full));
      },
    );
  });

  test(`${engine}: the same image sent twice by the queue is one image`, async () => {
    await withEngine(engine, async ({ add, service, space, sessionId }) => {
      const bytes = await photo();
      const first = await add(bytes, meta("twice"));
      const again = await add(bytes, meta("twice"));
      assert.equal(first.created, true);
      assert.equal(again.created, false);
      assert.equal(again.image.id, first.image.id);
      assert.equal(
        (await service.list({ tenantId: space.tenantId, sessionId })).images
          .length,
        1,
      );
    });
  });

  test(`${engine}: refusals — type, size, number, unreadable, night, field`, async () => {
    await withEngine(engine, async ({ add, service, space, sessionId }) => {
      await refusal(
        add(Buffer.from("GIF89a....."), meta("gif")),
        "unsupported_image_type",
        415,
      );
      await refusal(
        add(Buffer.from("not an image at all"), meta("txt")),
        "unsupported_image_type",
        415,
      );
      // HEIC (a phone's own format): not read, and said so.
      const heic = Buffer.concat([
        Buffer.from([0, 0, 0, 24]),
        Buffer.from("ftypheic"),
        Buffer.alloc(40),
      ]);
      await assert.rejects(add(heic, meta("heic")), (error) => {
        assert.equal(error.code, "unsupported_image_type");
        assert.match(error.message, /HEIC/);
        return true;
      });
      // Too large: refused before any decoding.
      await refusal(
        add(Buffer.alloc(NIGHT_IMAGE_MAX_BYTES + 1, 1), meta("big")),
        "file_too_large",
        413,
      );
      // A JPEG that is cut in the middle.
      const whole = await photo();
      await refusal(
        add(whole.subarray(0, 300), meta("cut")),
        "invalid_image",
        422,
      );
      // The fields.
      await refusal(
        add(whole, { clientId: "x", kind: "photo" }),
        "invalid_request",
        400,
      );
      await refusal(
        add(whole, meta("kind", { kind: "capture" })),
        "invalid_request",
        400,
      );
      await refusal(
        add(whole, meta("long", { caption: "é".repeat(141) })),
        "invalid_request",
        400,
      );
      await refusal(
        add(whole, meta("time", { takenAt: "yesterday" })),
        "invalid_request",
        400,
      );
      await refusal(
        add(whole, meta("future", { takenAt: "2099-01-01T00:00:00Z" })),
        "invalid_request",
        400,
      );
      await refusal(
        add(whole, { ...meta("extra"), path: "/etc/passwd" }),
        "invalid_request",
        400,
      );
      // Another night, or none.
      await refusal(
        add(whole, meta("ghost"), randomUUID()),
        "session_not_found",
        404,
      );
      // Nothing was written by any refusal.
      assert.equal(
        (await service.list({ tenantId: space.tenantId, sessionId })).images
          .length,
        0,
      );
    });
  });

  test(`${engine}: a night holds six images, the seventh is refused before it is decoded`, async () => {
    await withEngine(
      engine,
      async ({ add, service, space, sessionId, driver }) => {
        const bytes = await photo({ width: 64, height: 48, exif: null });
        for (let index = 0; index < 6; index += 1)
          await add(bytes, meta(`n${index}`));
        await refusal(add(bytes, meta("n6")), "night_image_limit_reached", 409);
        // The limit is the night's: another night of the space has its own six.
        const other = await seedSession(driver, space.tenantId);
        await add(bytes, meta("other"), other);
        assert.equal(
          (await service.list({ tenantId: space.tenantId, sessionId: other }))
            .images.length,
          1,
        );
      },
    );
  });

  test(`${engine}: a space of another tenant never reads, changes or deletes the image`, async () => {
    await withEngine(
      engine,
      async ({ add, service, space, sessionId, driver }) => {
        const { image } = await add(await photo({ exif: null }), meta("mine"));
        const stranger = await seedSpace(driver);
        const asStranger = {
          tenantId: stranger.tenantId,
          userId: stranger.userId,
          sessionId,
        };
        await refusal(service.list(asStranger), "session_not_found", 404);
        await refusal(
          service.update({
            ...asStranger,
            imageId: image.id,
            changes: { caption: "x" },
          }),
          "session_not_found",
        );
        await refusal(
          service.remove({ ...asStranger, imageId: image.id }),
          "session_not_found",
        );
        await refusal(
          service.file({ ...asStranger, imageId: image.id }),
          "session_not_found",
        );
        // And inside the right night, an image of nowhere is an unknown image.
        await refusal(
          service.file({
            tenantId: space.tenantId,
            sessionId,
            imageId: randomUUID(),
          }),
          "image_not_found",
          404,
        );
      },
    );
  });

  test(`${engine}: kind, caption, time and order change; a gap closes when one is deleted`, async () => {
    await withEngine(engine, async ({ add, service, space, sessionId }) => {
      const bytes = (label) =>
        photo({ width: 80 + label, height: 60, exif: null });
      const a = (await add(await bytes(1), meta("a"))).image;
      const b = (await add(await bytes(2), meta("b"))).image;
      const c = (await add(await bytes(3), meta("c"))).image;
      const scope = {
        tenantId: space.tenantId,
        userId: space.userId,
        sessionId,
      };
      const changed = await service.update({
        ...scope,
        imageId: a.id,
        changes: { kind: "sketch", caption: "Croquis de M42", position: 2 },
      });
      assert.equal(changed.kind, "sketch");
      assert.equal(changed.caption, "Croquis de M42");
      let order = (await service.list(scope)).images.map((entry) => [
        entry.id,
        entry.position,
      ]);
      assert.deepEqual(order, [
        [b.id, 0],
        [c.id, 1],
        [a.id, 2],
      ]);
      const cleared = await service.update({
        ...scope,
        imageId: a.id,
        changes: { caption: null },
      });
      assert.equal(cleared.caption, null);
      await refusal(
        service.update({ ...scope, imageId: a.id, changes: {} }),
        "invalid_request",
      );
      await refusal(
        service.update({ ...scope, imageId: a.id, changes: { sha256: "x" } }),
        "invalid_request",
      );
      await refusal(
        service.update({ ...scope, imageId: a.id, changes: { position: -1 } }),
        "invalid_request",
      );
      await refusal(
        service.update({
          ...scope,
          imageId: randomUUID(),
          changes: { caption: "x" },
        }),
        "image_not_found",
      );
      const removed = await service.remove({ ...scope, imageId: b.id });
      assert.deepEqual(removed, { deleted: true, id: b.id });
      order = (await service.list(scope)).images.map((entry) => [
        entry.id,
        entry.position,
      ]);
      assert.deepEqual(order, [
        [c.id, 0],
        [a.id, 1],
      ]);
      await refusal(
        service.remove({ ...scope, imageId: b.id }),
        "image_not_found",
        404,
      );
    });
  });

  test(`${engine}: deleting an image deletes its files, unless another night keeps the same photo`, async () => {
    await withEngine(
      engine,
      async ({ add, service, space, sessionId, driver, read }) => {
        const bytes = await photo({ exif: null });
        const first = (await add(bytes, meta("first"))).image;
        const stored = await read(
          (
            await service.file({
              tenantId: space.tenantId,
              sessionId,
              imageId: first.id,
            })
          ).stream,
        );
        const sha256 = digest(stored);
        const reference = {
          tenantId: space.tenantId,
          sha256,
          file: "original",
        };
        const thumbnail = { ...reference, file: "thumbnail" };
        assert.ok(await captureStore().stat(reference));
        assert.ok(await captureStore().stat(thumbnail));
        // The same photo kept on a second night.
        const second = await seedSession(driver, space.tenantId);
        const twin = await add(bytes, meta("twin"), second);
        const scope = { tenantId: space.tenantId, userId: space.userId };
        await service.remove({ ...scope, sessionId, imageId: first.id });
        assert.ok(
          await captureStore().stat(reference),
          "the second night still holds the bytes",
        );
        await service.remove({
          ...scope,
          sessionId: second,
          imageId: twin.image.id,
        });
        assert.equal(await captureStore().stat(reference), null);
        assert.equal(await captureStore().stat(thumbnail), null);
        const left = (
          await driver.query(
            "SELECT COUNT(*) AS total FROM capture_file_deletions WHERE tenant_id = ?",
            [space.tenantId],
          )
        ).rows[0];
        assert.equal(Number(left.total), 0, "the task is done and gone");
      },
    );
  });

  test(`${engine}: the erasure of a night deletes its images and their files; its trash keeps them`, async () => {
    await withEngine(
      engine,
      async ({ add, service, space, sessionId, driver, read }) => {
        const bytes = await photo({ exif: null });
        const image = (await add(bytes, meta("night"))).image;
        const stored = await read(
          (
            await service.file({
              tenantId: space.tenantId,
              sessionId,
              imageId: image.id,
            })
          ).stream,
        );
        const reference = {
          tenantId: space.tenantId,
          sha256: digest(stored),
          file: "original",
        };
        const trash = await createSessionTrashService({
          driver,
          dialect: engine,
          filesErased: ({ tenantId, digests }) =>
            service.attemptFileDeletions({ tenantId, digests }),
        });
        const scope = {
          tenantId: space.tenantId,
          userId: space.userId,
          sessionId,
        };
        await trash.remove(scope);
        // In the trash the images are kept (the night can come back), and no image is added.
        assert.equal(
          (await driver.query("SELECT COUNT(*) AS total FROM session_images"))
            .rows[0].total * 1,
          1,
        );
        assert.ok(await captureStore().stat(reference));
        await refusal(add(bytes, meta("late")), "session_not_found", 404);
        await trash.restore(scope);
        await trash.remove(scope);
        await trash.erase(scope);
        assert.equal(
          (await driver.query("SELECT COUNT(*) AS total FROM session_images"))
            .rows[0].total * 1,
          0,
        );
        assert.equal(await captureStore().stat(reference), null);
        assert.equal(
          (
            await driver.query(
              "SELECT COUNT(*) AS total FROM capture_file_deletions",
            )
          ).rows[0].total * 1,
          0,
        );
        await trash.close();
      },
    );
  });

  test(`${engine}: the images count in the space's bytes and never in its captures`, async () => {
    await withEngine(engine, async ({ add, space, sessionId, driver }) => {
      const first = (await add(await photo({ exif: null }), meta("bytes")))
        .image;
      const captures = await createCaptureRepository({
        driver,
        dialect: engine,
        migrate: false,
      });
      assert.equal(await captures.usedBytes(space.tenantId), first.byteSize);
      assert.equal(await captures.captureCount(space.tenantId), 0);
      assert.ok(sessionId);
    });
  });

  test(`${engine}: a space with no room left refuses the image with the numbers`, async () => {
    const provider = staticProfile({
      ...OPEN_SOURCE_PROFILE,
      "storage.quota_bytes": 3000,
    });
    await withEngine(
      engine,
      async ({ add }) => {
        await assert.rejects(
          add(
            await photo({ width: 1200, height: 900, exif: null }),
            meta("quota"),
          ),
          (error) => {
            assert.equal(error.code, "storage_quota_reached");
            assert.equal(error.status, 409);
            assert.equal(error.body.storage.quotaBytes, 3000);
            return true;
          },
        );
      },
      { provider },
    );
  });

  test(`${engine}: the read-only window of an ended subscription refuses every write, reading stays`, async () => {
    let readOnly = false;
    const provider = {
      capabilitiesFor: async () => ({ ...OPEN_SOURCE_PROFILE }),
      writeAccessFor: async () => ({ readOnly }),
    };
    await withEngine(
      engine,
      async ({ add, service, space, sessionId }) => {
        const image = (await add(await photo({ exif: null }), meta("window")))
          .image;
        readOnly = true;
        const scope = {
          tenantId: space.tenantId,
          userId: space.userId,
          sessionId,
        };
        await refusal(
          add(await photo({ exif: null }), meta("late")),
          "entitlement_read_only",
          403,
        );
        await refusal(
          service.update({
            ...scope,
            imageId: image.id,
            changes: { caption: "x" },
          }),
          "entitlement_read_only",
          403,
        );
        await refusal(
          service.remove({ ...scope, imageId: image.id }),
          "entitlement_read_only",
          403,
        );
        assert.equal((await service.list(scope)).images.length, 1);
        assert.ok(await service.file({ ...scope, imageId: image.id }));
      },
      { provider },
    );
  });

  test(`${engine}: « Exporter mes données » carries the list of the images, never their bytes`, async () => {
    await withEngine(engine, async ({ add, space, driver }) => {
      const { image } = await add(
        await photo({ width: 100, height: 100, exif: null }),
        meta("export", {
          kind: "sketch",
          caption: "M31 à l'oculaire",
        }),
      );
      const exporter = await createDataExportService({
        driver,
        dialect: engine,
      });
      const { bytes } = await exporter.archive({
        tenantId: space.tenantId,
        parts: ["journal"],
      });
      const journal = JSON.parse(zipEntry(bytes, "journal.json"));
      assert.equal(journal.sessions.length, 1);
      const [night] = journal.sessions;
      assert.equal(night.images.length, 1);
      assert.deepEqual(night.images[0], {
        id: image.id,
        kind: "sketch",
        caption: "M31 à l'oculaire",
        takenAt: null,
        position: 0,
        contentType: "image/jpeg",
        byteSize: image.byteSize,
        width: 100,
        height: 100,
      });
      assert.ok(!JSON.stringify(night).includes("sha256"));
    });
  });
}

test("the way down of migration 153 drops the table and the migration goes up again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-night-images-down-"));
  const drivers = [
    {
      engine: "sqlite",
      open: () =>
        createDatabaseDriver({ databasePath: join(directory, "down.sqlite") }),
    },
  ];
  if (process.env.ASTRO_PORTAL_TEST_DATABASE_URL)
    drivers.push({
      engine: "postgres",
      open: () =>
        PostgresDriver.open(process.env.ASTRO_PORTAL_TEST_DATABASE_URL),
    });
  try {
    for (const { engine, open } of drivers) {
      const driver = open();
      try {
        if (engine === "postgres") {
          await driver.run("DROP SCHEMA public CASCADE");
          await driver.run("CREATE SCHEMA public");
        }
        await applyMigrations(driver, engine);
        const present = async () =>
          Number(
            (
              await driver.query(
                engine === "postgres"
                  ? "SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_name = 'session_images'"
                  : "SELECT COUNT(*) AS total FROM sqlite_master WHERE name = 'session_images'",
              )
            ).rows[0].total,
          );
        assert.equal(await present(), 1);
        for (const statement of SESSION_IMAGES_DOWN_SQL.split(";"))
          if (statement.trim()) await driver.run(statement);
        assert.equal(await present(), 0);
        // The other tables are untouched, and the statements are safe to run again.
        for (const statement of SESSION_IMAGES_DOWN_SQL.split(";"))
          if (statement.trim()) await driver.run(statement);
        await driver
          .run("DELETE FROM schema_migrations WHERE version = 153")
          .catch(() => {});
        await applyMigrations(driver, engine);
        assert.equal(await present(), 1);
      } finally {
        await driver.close();
      }
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
