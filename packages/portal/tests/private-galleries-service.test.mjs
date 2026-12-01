import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  PrivateGalleryError,
  createPrivateGalleryService,
} from "../dist/private-gallery/private-gallery.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { defaultGalleryId } from "../dist/persistence/gallery-repository.js";
import { onBothBackends } from "./helpers/both-backends.mjs";
import { withServices } from "./helpers/journal-space.mjs";
import { WEB, image } from "./helpers/metadata-space.mjs";

// Several private galleries per space, through the gallery's service, on
// SQLite and PostgreSQL: what a visitor of each gallery may see (its
// captures only, the public ones only in `open`, nothing of the space's
// other galleries, one « not found » for everything refused), the owner's
// functions the web's screens will call, a composition's limit and what it
// does when an offer stops, and the captures leaving the galleries with
// their deletion. Every name is invented; no file is served (the media
// read answers `null` without a thumbnail, as it does for an unknown
// address, which is all the gate tests need).

const at = "2026-11-18T09:00:00.000Z";
const ORIGIN = "https://portal.example.test";
const NOT_FOUND = { access: { outcome: "not_found" } };

async function space(driver, label) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, label, at, `Membre ${label}`],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${label.toLowerCase()}@exemple.test`, "scrypt$test", at],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [randomUUID(), tenantId, userId, "owner", at],
  );
  return {
    tenantId,
    userId,
    email: `${label.toLowerCase()}@exemple.test`,
    administrator: false,
  };
}

let order = 0;
/** A capture of the space; `changes` its columns. */
async function capture(driver, owner, changes = {}) {
  const id = changes.id ?? randomUUID();
  order += 1;
  const row = {
    status: "uploaded",
    stage: "finalized",
    visibility: "private",
    original_name: `${id}.png`,
    sha256: `sha-${id}`,
    created_at: `2026-11-${String(order).padStart(2, "0")}T21:00:00.000Z`,
    ...changes,
    id,
    tenant_id: owner.tenantId,
  };
  const columns = Object.keys(row);
  await driver.run(
    `INSERT INTO captures (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    columns.map((column) => row[column]),
  );
  return id;
}

const refused = (code, status) => (error) => {
  assert.ok(error instanceof PrivateGalleryError, String(error));
  assert.equal(error.code, code);
  if (status) assert.equal(error.status, status);
  return true;
};

const tokenOf = (gallery) => gallery.address.split("/p/")[1];
const idsOf = (answer) => answer.view.captures.map((entry) => entry.id);

/** The five ways of reaching a capture through a gallery, by a viewer. */
async function reach(service, token, captureId, viewer) {
  return {
    capture: await service.capture({ token, captureId, viewer }),
    media: await service.media({ token, captureId, viewer }),
    image: await service.shownImage({ token, captureId, viewer }),
    reportable: await service.reportableCapture({ token, captureId, viewer }),
  };
}
const UNREACHED = {
  capture: NOT_FOUND,
  media: null,
  image: null,
  reportable: null,
};

/** A space with five captures: two private, two public, a draft. */
async function peopled(driver) {
  const owner = await space(driver, "Camille");
  const stranger = await space(driver, "Noe");
  const captures = {
    privateOne: await capture(driver, owner),
    privateTwo: await capture(driver, owner),
    publicOne: await capture(driver, owner, { visibility: "public" }),
    publicTwo: await capture(driver, owner, { visibility: "public" }),
    removed: await capture(driver, owner, {
      visibility: "public",
      removed_from_gallery_at: at,
    }),
    draft: await capture(driver, owner, { stage: "draft" }),
  };
  return { owner, stranger, captures };
}

onBothBackends(
  "a selection: a visitor sees its captures only, and nothing of the space's other galleries",
  async (driver) => {
    const { owner, stranger, captures } = await peopled(driver);
    const service = await createPrivateGalleryService({ driver });
    const friend = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "Pour un ami",
      mode: "link",
      confirmVerifiers: true,
    });
    const secret = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "Projet secret",
    });
    await service.addToGallery({
      ...owner,
      galleryId: friend.id,
      captureIds: [captures.privateOne, captures.publicOne, captures.draft],
    });
    await service.addToGallery({
      ...owner,
      galleryId: secret.id,
      captureIds: [captures.privateTwo],
    });
    const token = tokenOf(friend);
    for (const viewer of [null, stranger]) {
      const seen = await service.gallery({ token, viewer });
      assert.equal(seen.access.outcome, "open");
      assert.deepEqual(idsOf(seen), [captures.publicOne, captures.privateOne]);
      assert.equal(seen.view.portalName, "Pour un ami");
      assert.equal(seen.view.publicName, "Membre Camille");
      assert.deepEqual(seen.view.audience, { role: "visitor", mode: null });
      // Nothing of the other galleries: neither their names, addresses,
      // ids, number, nor the default one's.
      const text = JSON.stringify(seen.view);
      const all = await service.listGalleries({ ...owner, origin: ORIGIN });
      for (const other of all.galleries.filter((g) => g.id !== friend.id)) {
        assert.equal(text.includes(other.id), false);
        assert.equal(text.includes(tokenOf(other)), false);
        if (other.name) assert.equal(text.includes(other.name), false);
      }
      assert.equal(text.includes(friend.id), false, "not even its own id");
      assert.equal(/default:|galleryId|galleries/.test(text), false);
      // A capture outside the selection, or a draft in it: as unknown.
      for (const captureId of [
        captures.privateTwo,
        captures.publicTwo,
        captures.draft,
      ])
        assert.deepEqual(
          await reach(service, token, captureId, viewer),
          UNREACHED,
          captureId,
        );
      assert.equal(
        (
          await service.capture({
            token,
            captureId: captures.privateOne,
            viewer,
          })
        ).access.outcome,
        "open",
      );
    }
    // The owner sees the selection, the draft he chose included.
    const mine = await service.gallery({ token, viewer: owner });
    assert.deepEqual(idsOf(mine), [captures.publicOne, captures.privateOne]);
    assert.equal(
      (
        await service.capture({
          token,
          captureId: captures.draft,
          viewer: owner,
        })
      ).access.outcome,
      "open",
    );
    assert.deepEqual(
      await service.capture({
        token,
        captureId: captures.privateTwo,
        viewer: owner,
      }),
      NOT_FOUND,
    );
    // The default gallery still shows every capture to its owner.
    const all = await service.listGalleries({ ...owner, origin: ORIGIN });
    const everything = await service.gallery({
      token: tokenOf(all.galleries[0]),
      viewer: owner,
    });
    assert.equal(everything.view.captures.length, 5);
  },
);

onBothBackends(
  "« Ouverte sur ma page »: its public captures only, to everyone, its owner included",
  async (driver) => {
    const { owner, stranger, captures } = await peopled(driver);
    const service = await createPrivateGalleryService({ driver });
    const messier = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "Messier 2026",
      mode: "open",
    });
    await service.addToGallery({
      ...owner,
      galleryId: messier.id,
      captureIds: Object.values(captures),
    });
    const token = tokenOf(messier);
    for (const viewer of [null, stranger, owner])
      assert.deepEqual(idsOf(await service.gallery({ token, viewer })), [
        captures.publicTwo,
        captures.publicOne,
      ]);
    for (const viewer of [null, owner])
      for (const captureId of [
        captures.privateOne,
        captures.removed,
        captures.draft,
      ])
        assert.deepEqual(
          (await reach(service, token, captureId, viewer)).capture,
          NOT_FOUND,
        );
    // A capture made private leaves it, and stays in its selection.
    await driver.run(
      "UPDATE captures SET visibility = 'private' WHERE id = ?",
      [captures.publicTwo],
    );
    assert.deepEqual(idsOf(await service.gallery({ token })), [
      captures.publicOne,
    ]);
    assert.equal(
      (await service.selectionOf({ ...owner, galleryId: messier.id })).length,
      6,
    );
    assert.equal(
      (await service.ownerGallery({ ...owner, galleryId: messier.id }))
        .captureCount,
      1,
    );
    // « Toutes mes captures » in `open`: every public capture, still none
    // of the private ones.
    await service.updateGallery({
      ...owner,
      galleryId: defaultGalleryId(owner.tenantId),
      changes: { mode: "open" },
    });
    const all = await service.listGalleries({ ...owner, origin: ORIGIN });
    assert.deepEqual(
      idsOf(await service.gallery({ token: tokenOf(all.galleries[0]) })),
      [captures.publicOne],
    );
    // A closed space (its owner disabled): nothing is public of it.
    await driver.run("UPDATE users SET disabled_at = ? WHERE id = ?", [
      at,
      owner.userId,
    ]);
    assert.deepEqual(idsOf(await service.gallery({ token })), []);
  },
);

onBothBackends(
  "one « not found » for an unknown address, a gallery shared with nobody, a mode no composition serves",
  async (driver) => {
    const { owner, stranger, captures } = await peopled(driver);
    const service = await createPrivateGalleryService({ driver });
    const nobody = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "Personne",
    });
    await service.addToGallery({
      ...owner,
      galleryId: nobody.id,
      captureIds: [captures.privateOne],
    });
    // A gallery left in a composition's mode, read without the composition.
    const invited = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "Club",
    });
    await driver.run("UPDATE galleries SET mode = 'invited' WHERE id = ?", [
      invited.id,
    ]);
    const unknown = "NoGalleryHoldsThisToken0";
    for (const viewer of [null, stranger]) {
      const expected = await service.gallery({ token: unknown, viewer });
      assert.deepEqual(expected, NOT_FOUND);
      for (const gallery of [nobody, invited]) {
        assert.deepEqual(
          await service.gallery({ token: tokenOf(gallery), viewer }),
          expected,
        );
        assert.deepEqual(
          await reach(service, tokenOf(gallery), captures.privateOne, viewer),
          UNREACHED,
        );
      }
    }
    // Its owner opens both.
    for (const gallery of [nobody, invited])
      assert.equal(
        (await service.gallery({ token: tokenOf(gallery), viewer: owner }))
          .access.outcome,
        "open",
      );
    // Another space's owner is a stranger to them.
    const theirs = await service.listGalleries({ ...stranger, origin: ORIGIN });
    assert.equal(theirs.galleries.length, 1);
  },
);

onBothBackends(
  "the owner's functions: list, create, rename, content, mode, address, delete, add and take out",
  async (driver) => {
    const { owner, stranger, captures } = await peopled(driver);
    const words = [];
    const service = await createPrivateGalleryService({
      driver,
      nameRefusal: async ({ names }) => {
        words.push(names);
        return names.portalName?.includes("interdit")
          ? { field: "portalName", word: "interdit" }
          : null;
      },
    });
    let list = await service.listGalleries({ ...owner, origin: ORIGIN });
    assert.equal(list.limit, null, "a private server has no limit");
    assert.equal(list.canCreate, true);
    assert.deepEqual(
      list.galleries.map(
        ({ address: _address, createdAt: _c, updatedAt: _u, ...rest }) => rest,
      ),
      [
        {
          id: defaultGalleryId(owner.tenantId),
          default: true,
          name: null,
          nameRefusedAt: null,
          content: "all",
          mode: "none",
          servedMode: "none",
          suspended: false,
          // Every finalized capture the team did not refuse, the one taken
          // out of the public gallery included (it is the owner's).
          captureCount: 5,
        },
      ],
    );
    assert.match(
      list.galleries[0].address,
      /^https:\/\/portal\.example\.test\/p\/[A-Za-z0-9_-]{24}$/,
    );

    const created = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "  Nuits d’été  ",
    });
    assert.equal(created.name, "Nuits d’été", "trimmed");
    assert.equal(created.content, "selection");
    assert.equal(created.mode, "none");
    assert.equal(created.captureCount, 0);
    await assert.rejects(
      service.createGallery({ ...owner, name: "Un nom interdit" }),
      refused("name_forbidden", 422),
    );
    await assert.rejects(
      service.createGallery({ ...owner, mode: "link" }),
      refused("confirmation_required", 409),
    );
    await assert.rejects(
      service.createGallery({ ...owner, mode: "invited" }),
      refused("invalid_request", 400),
      "no composition, no third mode",
    );
    await assert.rejects(
      service.createGallery({ ...owner, content: "some" }),
      refused("invalid_request", 400),
    );
    await assert.rejects(
      service.createGallery({ ...owner, name: "a".repeat(81) }),
      refused("invalid_request", 400),
    );

    // Changes.
    const renamed = await service.updateGallery({
      ...owner,
      origin: ORIGIN,
      galleryId: created.id,
      changes: { name: "Été", content: "all", mode: "open" },
    });
    assert.deepEqual(
      [renamed.name, renamed.content, renamed.mode, renamed.captureCount],
      ["Été", "all", "open", 2],
    );
    await assert.rejects(
      service.updateGallery({
        ...owner,
        galleryId: created.id,
        changes: { mode: "link" },
      }),
      refused("confirmation_required", 409),
    );
    const linked = await service.updateGallery({
      ...owner,
      origin: ORIGIN,
      galleryId: created.id,
      changes: { mode: "link", confirmVerifiers: true },
    });
    assert.equal(linked.mode, "link");
    const moved = await service.updateGallery({
      ...owner,
      origin: ORIGIN,
      galleryId: created.id,
      changes: { regenerateToken: true },
    });
    assert.notEqual(moved.address, linked.address);
    assert.deepEqual(
      await service.gallery({ token: tokenOf(linked) }),
      NOT_FOUND,
      "the former address leads nowhere",
    );
    await assert.rejects(
      service.updateGallery({
        ...owner,
        galleryId: created.id,
        changes: { regenerateToken: true, name: "x" },
      }),
      refused("invalid_request", 400),
    );
    // « Toutes mes captures » may become a selection, and back.
    for (const content of ["selection", "all"])
      assert.equal(
        (
          await service.updateGallery({
            ...owner,
            galleryId: defaultGalleryId(owner.tenantId),
            changes: { content },
          })
        ).content,
        content,
      );

    // The selection.
    await service.updateGallery({
      ...owner,
      galleryId: created.id,
      changes: { content: "selection" },
    });
    const added = await service.addToGallery({
      ...owner,
      galleryId: created.id,
      captureIds: [captures.privateOne, captures.privateTwo],
    });
    assert.equal(added.added, 2);
    assert.equal(added.gallery.captureCount, 2);
    const out = await service.removeFromGallery({
      ...owner,
      galleryId: created.id,
      captureIds: [captures.privateTwo],
    });
    assert.equal(out.removed, 1);
    assert.equal(out.gallery.captureCount, 1);
    await assert.rejects(
      service.addToGallery({
        ...owner,
        galleryId: defaultGalleryId(owner.tenantId),
        captureIds: [captures.privateOne],
      }),
      refused("default_gallery", 409),
    );
    const placed = await service.galleriesOfCapture({
      ...owner,
      captureId: captures.privateOne,
    });
    assert.deepEqual(placed, {
      all: [
        { id: defaultGalleryId(owner.tenantId), default: true, name: null },
      ],
      selections: [{ id: created.id, default: false, name: "Été" }],
    });

    // Another space reaches none of it.
    for (const call of [
      () => service.ownerGallery({ ...stranger, galleryId: created.id }),
      () =>
        service.updateGallery({
          ...stranger,
          galleryId: created.id,
          changes: { name: "x" },
        }),
      () =>
        service.addToGallery({
          ...stranger,
          galleryId: created.id,
          captureIds: [],
        }),
      () => service.deleteGallery({ ...stranger, galleryId: created.id }),
      () => service.selectionOf({ ...stranger, galleryId: created.id }),
    ])
      await assert.rejects(call(), refused("gallery_not_found", 404));

    // Deleted: never the default one; its captures stay.
    await assert.rejects(
      service.deleteGallery({
        ...owner,
        galleryId: defaultGalleryId(owner.tenantId),
      }),
      refused("default_gallery", 409),
    );
    assert.deepEqual(
      await service.deleteGallery({ ...owner, galleryId: created.id }),
      { deleted: true, id: created.id },
    );
    list = await service.listGalleries({ ...owner, origin: ORIGIN });
    assert.equal(list.galleries.length, 1);
    assert.equal(list.galleries[0].captureCount, 5);
  },
);

/** A composition's seam with the third mode and a limit the test moves. */
function composition(state) {
  return {
    mode: "invited",
    allowed: async () => state.subscribed,
    offered: async () => (state.subscribed ? "available" : "locked"),
    require: async () => {
      if (!state.subscribed)
        throw new PrivateGalleryError(
          "portal_invitations_unavailable",
          "No.",
          403,
        );
    },
    gate: async ({ space }) => {
      if (!state.subscribed) return null;
      state.gated.push(space.galleryId);
      return { outcome: "no_access", mode: "invited" };
    },
    galleryLimit: async () => (state.subscribed ? state.limit : 1),
  };
}

onBothBackends(
  "a composition's limit: creation refused beyond it; after the offer stops nothing is deleted, the galleries beyond it are served to nobody, and come back with it",
  async (driver) => {
    const { owner, captures } = await peopled(driver);
    const state = { subscribed: false, limit: 3, gated: [] };
    const service = await createPrivateGalleryService({
      driver,
      extraMode: () => composition(state),
    });
    let list = await service.listGalleries({ ...owner, origin: ORIGIN });
    assert.equal(list.limit, 1);
    assert.equal(list.canCreate, false);
    await assert.rejects(
      service.createGallery({ ...owner, name: "Une de trop" }),
      (error) =>
        refused("gallery_limit_reached", 403)(error) &&
        error.details.limit === 1,
    );
    state.subscribed = true;
    const first = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "Première",
      mode: "link",
      confirmVerifiers: true,
    });
    const second = await service.createGallery({
      ...owner,
      origin: ORIGIN,
      name: "Seconde",
      mode: "invited",
    });
    await assert.rejects(
      service.createGallery({ ...owner, name: "Quatrième" }),
      refused("gallery_limit_reached", 403),
    );
    await service.addToGallery({
      ...owner,
      galleryId: first.id,
      captureIds: [captures.privateOne],
    });
    assert.deepEqual(idsOf(await service.gallery({ token: tokenOf(first) })), [
      captures.privateOne,
    ]);
    // The composition's gate is asked for its own mode, with the gallery.
    assert.deepEqual(
      (await service.gallery({ token: tokenOf(second), viewer: null })).access,
      { outcome: "no_access", mode: "invited" },
    );
    assert.deepEqual(state.gated, [second.id]);

    // The offer stops.
    state.subscribed = false;
    const rowsBefore = (
      await driver.query(
        "SELECT id, mode, content, token FROM galleries WHERE tenant_id = ? ORDER BY id",
        [owner.tenantId],
      )
    ).rows;
    list = await service.listGalleries({ ...owner, origin: ORIGIN });
    assert.deepEqual(
      list.galleries.map((g) => [g.name, g.mode, g.servedMode, g.suspended]),
      [
        [null, "none", "none", false],
        ["Première", "link", "none", true],
        ["Seconde", "invited", "none", true],
      ],
    );
    assert.equal(list.canCreate, false);
    for (const gallery of [first, second]) {
      assert.deepEqual(
        await service.gallery({ token: tokenOf(gallery) }),
        NOT_FOUND,
      );
      // Its owner still opens it.
      assert.equal(
        (await service.gallery({ token: tokenOf(gallery), viewer: owner }))
          .access.outcome,
        "open",
      );
    }
    assert.deepEqual(
      (
        await driver.query(
          "SELECT id, mode, content, token FROM galleries WHERE tenant_id = ? ORDER BY id",
          [owner.tenantId],
        )
      ).rows,
      rowsBefore,
      "nothing is deleted nor rewritten",
    );
    assert.equal(
      (await service.selectionOf({ ...owner, galleryId: first.id })).length,
      1,
    );

    // The offer comes back: so do they.
    state.subscribed = true;
    assert.deepEqual(idsOf(await service.gallery({ token: tokenOf(first) })), [
      captures.privateOne,
    ]);
    list = await service.listGalleries({ ...owner, origin: ORIGIN });
    assert.deepEqual(
      list.galleries.map((g) => [g.servedMode, g.suspended]),
      [
        ["none", false],
        ["link", false],
        ["invited", false],
      ],
    );
    // A lower limit keeps the oldest galleries, the default one first.
    state.limit = 2;
    list = await service.listGalleries({ ...owner, origin: ORIGIN });
    assert.deepEqual(
      list.galleries.map((g) => g.suspended),
      [false, false, true],
    );
  },
);

onBothBackends(
  "a capture deleted leaves every gallery; one regrouped hands its galleries to the capture it went back to",
  async (driver) => {
    await withServices(driver, {}, async ({ owner, space, send }) => {
      const service = await createPrivateGalleryService({ driver });
      const ids = { tenantId: space.tenantId, userId: space.userId };
      const sent = await send(image("gone", 120), {}, WEB);
      const captureId = sent.body.capture.id;
      const one = await service.createGallery({ ...ids, name: "Une" });
      const two = await service.createGallery({ ...ids, name: "Deux" });
      for (const gallery of [one, two])
        await service.addToGallery({
          ...ids,
          galleryId: gallery.id,
          captureIds: [captureId],
        });
      await owner.remove({ tenantId: space.tenantId, captureId });
      for (const gallery of [one, two])
        assert.deepEqual(
          await service.selectionOf({ ...ids, galleryId: gallery.id }),
          [],
        );
      assert.equal(
        Number(
          (
            await driver.query(
              "SELECT COUNT(*) AS total FROM gallery_items WHERE capture_id = ?",
              [captureId],
            )
          ).rows[0].total,
        ),
        0,
      );

      // « Regrouper »: the capture a separation made, chosen by a gallery,
      // goes; the gallery then holds the capture its images came back to.
      const origin = randomUUID();
      const holder = randomUUID();
      for (const [id, splitFrom] of [
        [origin, null],
        [holder, origin],
      ])
        await driver.run(
          `INSERT INTO captures (id, tenant_id, status, stage, visibility, created_at, split_from_id)
           VALUES (?, ?, 'uploaded', 'finalized', 'private', ?, ?)`,
          [id, space.tenantId, at, splitFrom],
        );
      await driver.run(
        `INSERT INTO capture_variants (id, capture_id, tenant_id, sha256, byte_size, original_name, created_at, is_main, split_from_capture_id)
         VALUES (?, ?, ?, ?, 1, 'away.png', ?, 1, ?)`,
        [randomUUID(), holder, space.tenantId, "a".repeat(64), at, origin],
      );
      await service.addToGallery({
        ...ids,
        galleryId: one.id,
        captureIds: [holder],
      });
      const repository = await createCaptureRepository({ driver });
      const back = await repository.regroupSeries(space.tenantId, origin);
      assert.deepEqual(back.captureIds, [origin, holder]);
      assert.deepEqual(
        await service.selectionOf({ ...ids, galleryId: one.id }),
        [origin],
      );
      await repository.close?.();
    });
  },
);

onBothBackends(
  "the modes a gallery may take, and a capture's selections set at once from its page",
  async (driver) => {
    const { owner, stranger, captures } = await peopled(driver);
    // A private server: the core's offered modes on every gallery —
    // « Ouverte sur ma page » waits for the public page (`OFFERED_CORE_MODES`).
    const service = await createPrivateGalleryService({ driver });
    const core = { none: "available", link: "available" };
    assert.deepEqual(
      await service.galleryModes({ ...owner, isDefault: true }),
      core,
    );
    assert.deepEqual(
      await service.galleryModes({ ...owner, isDefault: false }),
      core,
    );
    // A composition's mode: on « Toutes mes captures » only.
    const composed = await createPrivateGalleryService({
      driver,
      extraMode: () => ({
        mode: "invited",
        offered: async () => "locked",
        require: async () => {},
        gate: async () => null,
      }),
    });
    assert.deepEqual(
      await composed.galleryModes({ ...owner, isDefault: true }),
      { ...core, invited: "locked" },
    );
    assert.deepEqual(
      await composed.galleryModes({ ...owner, isDefault: false }),
      core,
    );

    const one = await service.createGallery({ ...owner, name: "Une" });
    const two = await service.createGallery({ ...owner, name: "Deux" });
    const theirs = await service.createGallery({
      ...stranger,
      name: "Ailleurs",
    });
    const answer = await service.setCaptureGalleries({
      ...owner,
      captureId: captures.publicOne,
      galleryIds: [one.id, two.id],
    });
    assert.deepEqual(
      answer.selections.map((entry) => entry.name),
      ["Une", "Deux"],
    );
    assert.equal(answer.all.length, 1);
    assert.equal(answer.all[0].default, true);
    const fewer = await service.setCaptureGalleries({
      ...owner,
      captureId: captures.publicOne,
      galleryIds: [two.id],
    });
    assert.deepEqual(
      fewer.selections.map((entry) => entry.id),
      [two.id],
    );
    assert.deepEqual(
      await service.selectionOf({ ...owner, galleryId: one.id }),
      [],
    );
    // Another space's gallery, « Toutes mes captures », another space's
    // capture, a list that is not one: refused, nothing written.
    await assert.rejects(
      service.setCaptureGalleries({
        ...owner,
        captureId: captures.publicOne,
        galleryIds: [theirs.id],
      }),
      refused("gallery_not_found", 404),
    );
    await assert.rejects(
      service.setCaptureGalleries({
        ...owner,
        captureId: captures.publicOne,
        galleryIds: [defaultGalleryId(owner.tenantId)],
      }),
      refused("gallery_not_found", 404),
    );
    await assert.rejects(
      service.setCaptureGalleries({
        ...stranger,
        captureId: captures.publicOne,
        galleryIds: [],
      }),
      refused("capture_not_found", 404),
    );
    await assert.rejects(
      service.setCaptureGalleries({
        ...owner,
        captureId: captures.publicOne,
        galleryIds: "all",
      }),
      refused("invalid_request", 400),
    );
    assert.deepEqual(
      await service.selectionOf({ ...owner, galleryId: two.id }),
      [captures.publicOne],
    );
    await service.close();
    await composed.close();
  },
);
