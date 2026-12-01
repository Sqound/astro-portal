import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  GALLERY_ITEMS_BATCH_MAX,
  createGalleryRepository,
  defaultGalleryId,
} from "../dist/persistence/gallery-repository.js";
import { PortalRepositoryError } from "../dist/persistence/portal-repository.js";
import { onBothBackends, seedSpace } from "./helpers/both-backends.mjs";

// The private galleries of a space (migration 156), on SQLite and on
// PostgreSQL: the default gallery made from the space's columns and kept in
// line with them while an older version of the code may write them, the
// other galleries, their selections, their deletion, their export. Every
// name is invented.

const at = "2026-11-18T09:00:00.000Z";
// The address a space had before the galleries (invented).
const BEFORE_ADDRESS = "BeforeTheGalleries000001";

async function spaceWithCaptures(driver, count = 3) {
  const tenantId = randomUUID();
  await seedSpace(driver, tenantId, null, at);
  const captureIds = [];
  for (let index = 0; index < count; index += 1) {
    const id = randomUUID();
    await driver.run(
      `INSERT INTO captures (id, tenant_id, status, stage, visibility, created_at)
       VALUES (?, ?, 'uploaded', 'finalized', 'private', ?)`,
      [id, tenantId, at],
    );
    captureIds.push(id);
  }
  return { tenantId, captureIds };
}

const refusedWith = (code) => (error) => {
  assert.ok(error instanceof PortalRepositoryError, String(error));
  assert.equal(error.code, code);
  return true;
};

const organization = async (driver, tenantId) =>
  (
    await driver.query(
      "SELECT portal_token, portal_mode, portal_name, portal_name_refused_at FROM organizations WHERE id = ?",
      [tenantId],
    )
  ).rows[0];

onBothBackends(
  "the default gallery: made at the first read from the space's columns, one per space, never twice",
  async (driver) => {
    const galleries = await createGalleryRepository({ driver });
    // A space that had its address, mode and name before.
    const { tenantId } = await spaceWithCaptures(driver, 0);
    await driver.run(
      "UPDATE organizations SET portal_token = ?, portal_mode = 'link', portal_name = ? WHERE id = ?",
      [BEFORE_ADDRESS, "Ciel d’automne", tenantId],
    );
    const both = await Promise.all([
      galleries.ensureDefault(tenantId),
      galleries.ensureDefault(tenantId),
    ]);
    assert.deepEqual(both[0], both[1]);
    assert.deepEqual(both[0], {
      id: defaultGalleryId(tenantId),
      tenantId,
      token: BEFORE_ADDRESS,
      isDefault: true,
      name: "Ciel d’automne",
      nameRefusedAt: null,
      mode: "link",
      content: "all",
      position: 0,
      createdAt: at,
      updatedAt: at,
    });
    assert.equal(await galleries.count(tenantId), 1);

    // A space without an address yet: one is minted, written to its column
    // too, as before.
    const fresh = await spaceWithCaptures(driver, 0);
    const minted = await galleries.ensureDefault(fresh.tenantId);
    assert.match(minted.token, /^[A-Za-z0-9_-]{24}$/);
    assert.equal(minted.mode, "none");
    assert.equal(
      (await organization(driver, fresh.tenantId)).portal_token,
      minted.token,
    );
    assert.equal(await galleries.ensureDefault(randomUUID()), null);
    assert.deepEqual(await galleries.list(randomUUID()), []);
    await galleries.close();
  },
);

onBothBackends(
  "what an older version of the code writes in the space's columns wins, and the default gallery follows",
  async (driver) => {
    const galleries = await createGalleryRepository({ driver });
    const { tenantId } = await spaceWithCaptures(driver, 0);
    const first = await galleries.ensureDefault(tenantId);
    // The older version changes the mode, the name, then a new address.
    await driver.run(
      "UPDATE organizations SET portal_mode = 'link', portal_name = ?, portal_name_refused_at = NULL WHERE id = ?",
      ["Nuits d’été", tenantId],
    );
    const followed = await galleries.get(tenantId, first.id);
    assert.equal(followed.mode, "link");
    assert.equal(followed.name, "Nuits d’été");
    await driver.run("UPDATE organizations SET portal_token = ? WHERE id = ?", [
      "ReplacedByAnOlderVersion",
      tenantId,
    ]);
    // The former address leads nowhere, the new one to the gallery.
    assert.equal(await galleries.byToken(first.token), null);
    const byNew = await galleries.byToken("ReplacedByAnOlderVersion");
    assert.equal(byNew.id, first.id);
    assert.equal(byNew.mode, "link");
    // The name refused in the space's columns (as before): the gallery
    // loses it too, with the date.
    await driver.run(
      "UPDATE organizations SET portal_name = NULL, portal_name_refused_at = ? WHERE id = ?",
      [at, tenantId],
    );
    const refused = await galleries.get(tenantId, first.id);
    assert.equal(refused.name, null);
    assert.equal(refused.nameRefusedAt, at);

    // The new code writes the space's columns first, then the gallery.
    await galleries.update(tenantId, first.id, { name: "Été" });
    assert.equal((await organization(driver, tenantId)).portal_name, "Été");
    assert.equal(
      (await organization(driver, tenantId)).portal_name_refused_at,
      null,
    );
    const token = await galleries.regenerateToken(tenantId, first.id);
    assert.equal((await organization(driver, tenantId)).portal_token, token);
    assert.equal(
      (await galleries.byToken("ReplacedByAnOlderVersion")) === null,
      true,
    );
    // `open` reads `none` there, and stays `open` here.
    await galleries.update(tenantId, first.id, { mode: "open" });
    assert.equal((await organization(driver, tenantId)).portal_mode, "none");
    assert.equal((await galleries.get(tenantId, first.id)).mode, "open");
    assert.equal((await galleries.byToken(token)).mode, "open");
    // The gallery's row written by hand and cut before the space's columns
    // (a write cut in two): the columns win at the next read.
    await driver.run("UPDATE galleries SET mode = 'invited' WHERE id = ?", [
      first.id,
    ]);
    assert.equal((await galleries.get(tenantId, first.id)).mode, "none");
    await galleries.close();
  },
);

onBothBackends(
  "several galleries: each with its own address, mode and content; « Toutes mes captures » keeps all and stays",
  async (driver) => {
    const galleries = await createGalleryRepository({ driver });
    const { tenantId } = await spaceWithCaptures(driver, 0);
    const other = await spaceWithCaptures(driver, 0);
    const messier = await galleries.create(tenantId, {
      name: "Messier 2026",
      mode: "open",
    });
    const friend = await galleries.create(tenantId, {
      name: "Pour un ami",
      mode: "link",
      content: "all",
    });
    assert.equal(messier.content, "selection");
    assert.equal(messier.isDefault, false);
    assert.notEqual(messier.token, friend.token);
    assert.deepEqual(
      (await galleries.list(tenantId)).map((gallery) => gallery.name),
      [null, "Messier 2026", "Pour un ami"],
      "the default one first, then by creation",
    );
    assert.equal(await galleries.count(tenantId), 3);
    // Bounded by the space.
    assert.equal(await galleries.get(other.tenantId, messier.id), null);
    assert.equal(
      await galleries.update(other.tenantId, messier.id, { name: "x" }),
      null,
    );
    assert.equal(await galleries.remove(other.tenantId, messier.id), false);

    // Renamed, emptied, its content and mode changed.
    const renamed = await galleries.update(tenantId, messier.id, {
      name: "Messier",
      content: "all",
      mode: "none",
    });
    assert.equal(renamed.name, "Messier");
    assert.equal(renamed.content, "all");
    assert.equal(renamed.mode, "none");
    assert.equal(
      (await galleries.update(tenantId, messier.id, { name: "" })).name,
      null,
    );
    await assert.rejects(
      galleries.update(tenantId, messier.id, { name: "星".repeat(81) }),
      refusedWith("invalid_request"),
    );
    await assert.rejects(
      galleries.update(tenantId, messier.id, { mode: "invited" }),
      refusedWith("invalid_request"),
      "a composition's mode only when it names it",
    );
    assert.equal(
      (
        await galleries.update(tenantId, messier.id, {
          mode: "invited",
          extraModes: ["invited"],
        })
      ).mode,
      "invited",
    );
    await assert.rejects(
      galleries.update(tenantId, messier.id, { content: "some" }),
      refusedWith("invalid_request"),
    );
    // The default gallery starts with every capture and may become a
    // selection and back; it is never deleted.
    const all = defaultGalleryId(tenantId);
    assert.equal(
      (await galleries.update(tenantId, all, { content: "selection" })).content,
      "selection",
    );
    assert.equal(
      (await galleries.update(tenantId, all, { content: "all" })).content,
      "all",
    );
    await assert.rejects(
      galleries.remove(tenantId, all),
      refusedWith("default_gallery"),
    );
    // A new address: the former stops at once.
    const before = friend.token;
    const after = await galleries.regenerateToken(tenantId, friend.id);
    assert.equal(await galleries.byToken(before), null);
    assert.equal((await galleries.byToken(after)).id, friend.id);
    // Its space's columns are the default gallery's alone.
    assert.equal(
      (await organization(driver, tenantId)).portal_token,
      (await galleries.ensureDefault(tenantId)).token,
    );
    await galleries.close();
  },
);

onBothBackends(
  "a selection: captures of the space only, a capture in several galleries, taken out without touching it",
  async (driver) => {
    const galleries = await createGalleryRepository({ driver });
    const { tenantId, captureIds } = await spaceWithCaptures(driver, 3);
    const other = await spaceWithCaptures(driver, 1);
    const one = await galleries.create(tenantId, { name: "Une" });
    const two = await galleries.create(tenantId, { name: "Deux" });
    assert.equal(
      await galleries.addCaptures(tenantId, one.id, [
        captureIds[2],
        captureIds[0],
        captureIds[0],
        other.captureIds[0],
        "no-such-capture",
      ]),
      2,
      "each once, never another space's",
    );
    assert.deepEqual(await galleries.captureIds(tenantId, one.id), [
      captureIds[2],
      captureIds[0],
    ]);
    assert.equal(
      await galleries.addCaptures(tenantId, one.id, [captureIds[2]]),
      0,
    );
    assert.equal(
      await galleries.addCaptures(tenantId, two.id, [captureIds[0]]),
      1,
    );
    assert.deepEqual(
      await galleries.galleryIdsOfCapture(tenantId, captureIds[0]),
      [one.id, two.id],
    );
    // Another space cannot add to it, nor read it.
    assert.equal(
      await galleries.addCaptures(other.tenantId, one.id, other.captureIds),
      null,
    );
    assert.deepEqual(await galleries.captureIds(other.tenantId, one.id), []);
    assert.equal(
      await galleries.removeCaptures(tenantId, one.id, [captureIds[0]]),
      1,
    );
    assert.deepEqual(await galleries.captureIds(tenantId, one.id), [
      captureIds[2],
    ]);
    // The capture itself is untouched.
    assert.equal(
      (
        await driver.query(
          "SELECT COUNT(*) AS total FROM captures WHERE id = ?",
          [captureIds[0]],
        )
      ).rows[0].total,
      dialectCount(driver, 1),
    );
    await assert.rejects(
      galleries.addCaptures(tenantId, one.id, "not a list"),
      refusedWith("invalid_request"),
    );
    await assert.rejects(
      galleries.addCaptures(
        tenantId,
        one.id,
        Array.from(
          { length: GALLERY_ITEMS_BATCH_MAX + 1 },
          (_, index) => `c${index}`,
        ),
      ),
      refusedWith("invalid_request"),
    );

    // Deleting a gallery takes its items, never a capture nor another
    // gallery's items; what a composition keeps about it (the invitations,
    // which the core never writes) is the composition's, called in the same
    // transaction.
    const told = [];
    assert.equal(
      await galleries.remove(tenantId, one.id, {
        removed: async (transaction, removed) => {
          told.push(removed);
          assert.equal(
            Number(
              (
                await transaction.query(
                  "SELECT COUNT(*) AS total FROM gallery_items WHERE gallery_id = ?",
                  [one.id],
                )
              ).rows[0].total,
            ),
            0,
          );
        },
      }),
      true,
    );
    assert.deepEqual(told, [{ tenantId, galleryId: one.id }]);
    assert.equal(await galleries.get(tenantId, one.id), null);
    assert.equal(await galleries.remove(tenantId, one.id), false);
    assert.deepEqual(await galleries.captureIds(tenantId, two.id), [
      captureIds[0],
    ]);
    assert.equal(
      Number(
        (
          await driver.query(
            "SELECT COUNT(*) AS total FROM captures WHERE tenant_id = ?",
            [tenantId],
          )
        ).rows[0].total,
      ),
      3,
    );

    // The export: names, modes, contents and selections, never an address.
    const exported = await galleries.exportOf(tenantId);
    assert.deepEqual(
      exported.map(({ name, default: main, mode, content, captures }) => ({
        name,
        main,
        mode,
        content,
        captures: captures.map((entry) => entry.id),
      })),
      [
        { name: null, main: true, mode: "none", content: "all", captures: [] },
        {
          name: "Deux",
          main: false,
          mode: "none",
          content: "selection",
          captures: [captureIds[0]],
        },
      ],
    );
    const text = JSON.stringify(exported);
    for (const gallery of await galleries.list(tenantId))
      assert.equal(text.includes(gallery.token), false);
    await galleries.close();
  },
);

/** `COUNT(*)` as each driver returns it. */
function dialectCount(driver, value) {
  return driver.dialect === "postgres" ? String(value) : value;
}
