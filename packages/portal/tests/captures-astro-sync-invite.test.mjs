// The Astro Sync invitation of « Ajouter une capture »: where it is drawn,
// its ten languages, its link and its cross, the browser's memory of the
// cross, and the one read that says the space has an Astro Sync.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { shippedLocales } from "astro-contracts/locales";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import { createOwnerCaptureService } from "../dist/captures/owner-captures.js";
import { createCaptureRepository } from "../dist/persistence/capture-repository.js";
import { capturePathFor } from "../dist/uploads/capture-storage.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { OPEN_SOURCE_PROFILE } from "../dist/capabilities/profiles.js";
import {
  ASTRO_SYNC_INVITE_STORAGE_KEY,
  astroSyncInviteOffered,
  readAstroSyncInviteDismissed,
  writeAstroSyncInviteDismissed,
} from "../dist/captures/astro-sync-invite.js";
import { astroSyncPageUrl } from "../dist/captures/astro-sync-link.js";

await registerJsx();
const { AddStepBody, addStepParts } =
  await import("portal/components/manage/CaptureAddDialog.js");
const { AstroSyncInvite } =
  await import("portal/components/manage/AstroSyncInvite.js");
const { capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");
const fr = capturesCopyFor("fr");
const en = capturesCopyFor("en");

const base = (changes = {}) => ({
  step: "files",
  files: [],
  choices: {},
  pinned: null,
  edit: null,
  notice: null,
  busy: false,
  night: null,
  target: null,
  ...changes,
});
function box({
  copy = fr,
  locale = "fr",
  invite = true,
  state = base(),
  initial = null,
} = {}) {
  const { title, body, footer } = addStepParts({
    state,
    patch: () => {},
    copy,
    locale,
    astroSyncInvite: invite,
    initial,
  });
  return renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement("h2", null, title),
      createElement(AddStepBody, {
        copy,
        step: state.step,
        notice: null,
        body,
        filing: !initial?.target,
      }),
      createElement("footer", null, footer),
    ),
  );
}
const plain = (markup) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "’")
    .replace(/\s+/g, " ");

test("the invitation is drawn by default at step « Image », between « brouillon, privée » and the buttons, in its French words", () => {
  const markup = box();
  const text = plain(markup);
  for (const words of [
    "Astro Sync envoie vos nuits pour vous",
    "Il retrouve vos nuits dans vos dossiers, empile vos poses, puis envoie l’image à votre espace avec les statistiques de la nuit et la solution de ciel. Gratuit et open source. Les statistiques en ligne dépendent de votre offre.",
    "Découvrir Astro Sync",
  ])
    assert.ok(text.includes(words), words);
  assert.match(
    markup,
    /<section[^>]*aria-labelledby="capture-astro-sync-invite-title"/,
  );
  assert.match(markup, /aria-label="Masquer"/);
  const draft = markup.indexOf("Elle sera ajoutée en brouillon, privée.");
  const invite = markup.indexOf('data-testid="astro-sync-invite"');
  const footer = markup.indexOf("<footer");
  assert.ok(draft > 0 && draft < invite && invite < footer);
  // Choisir un fichier stays the only primary, and takes the first focus.
  assert.equal((markup.match(/btn-primary/g) || []).length, 1);
  assert.match(markup, /btn-primary"[^>]*data-autofocus/);
});

test("the invitation's link is the lowest level (a link, a new tab) to the site's Astro Sync page, in the page's language", () => {
  const markup = box();
  assert.match(
    markup,
    /<a class="btn-link" href="https:\/\/www\.planastro\.space\/fr\/astro-sync\/" target="_blank" rel="noopener noreferrer"/,
  );
  assert.match(
    box({ copy: en, locale: "en" }),
    /href="https:\/\/www\.planastro\.space\/en\/astro-sync\/"/,
  );
  assert.equal(
    astroSyncPageUrl("xx"),
    "https://www.planastro.space/en/astro-sync/",
  );
  for (const locale of shippedLocales())
    assert.equal(
      astroSyncPageUrl(locale),
      `https://www.planastro.space/${locale}/astro-sync/`,
    );
  // The cross is a link-level button, never a second primary or tertiary.
  assert.match(
    markup,
    /<button type="button" class="btn-link capture-astro-sync-invite-close" aria-label="Masquer"/,
  );
});

test("the invitation is absent when not offered, at the other steps, and in the box of a session's page", () => {
  assert.ok(!box({ invite: false }).includes("astro-sync-invite"));
  for (const step of ["filing", "confirm"]) {
    const markup = box({
      state: base({
        step,
        file: { name: "m31.jpg" },
        files: [],
        target: { id: "m31", designation: "M31" },
      }),
      initial:
        step === "confirm"
          ? { target: { id: "m31", designation: "M31" } }
          : null,
    });
    assert.ok(!markup.includes("astro-sync-invite"), step);
  }
  // « Envoyer depuis la page d'une session »: the box opened on a target.
  const session = box({
    state: base({
      step: "image",
      target: { id: "m31", designation: "M31" },
      night: { sessionId: "s", night: "2026-10-20", place: "Tourmalet" },
    }),
    initial: { target: { id: "m31", designation: "M31" } },
  });
  assert.ok(!session.includes("astro-sync-invite"));
  assert.ok(session.includes("Elle sera ajoutée en brouillon, privée."));
});

test("the ten languages have the four words, without semicolon or em dash, and the French and English are the reference", () => {
  assert.equal(shippedLocales().length, 10);
  const keys = [
    "astroSyncInviteTitle",
    "astroSyncInviteBody",
    "astroSyncInviteLink",
    "astroSyncInviteHide",
  ];
  const seen = new Set();
  for (const locale of shippedLocales()) {
    const copy = capturesCopyFor(locale);
    for (const key of keys) {
      assert.equal(typeof copy[key], "string", `${locale} ${key}`);
      assert.ok(copy[key].length >= 2, `${locale} ${key}`);
      assert.ok(!/[;；—]/.test(copy[key]), `${locale} ${key}`);
    }
    // The title names the application, the body is not the title.
    assert.ok(copy.astroSyncInviteTitle.includes("Astro Sync"), locale);
    seen.add(copy.astroSyncInviteTitle);
    if (locale !== "en")
      assert.notEqual(
        copy.astroSyncInviteTitle,
        en.astroSyncInviteTitle,
        locale,
      );
    const markup = renderToStaticMarkup(
      createElement(AstroSyncInvite, { copy, locale }),
    );
    assert.ok(markup.includes(`/${locale}/astro-sync/`), locale);
    assert.ok(markup.includes(copy.astroSyncInviteHide), locale);
  }
  assert.equal(seen.size, 10);
  assert.equal(en.astroSyncInviteTitle, "Astro Sync sends your nights for you");
  assert.equal(
    en.astroSyncInviteBody,
    "It finds your nights in your folders, stacks your frames, then sends the image to your space with the night’s statistics and the sky solution. Free and open source. The statistics shown online depend on your offer.",
  );
  assert.equal(en.astroSyncInviteLink, "Discover Astro Sync");
  assert.equal(en.astroSyncInviteHide, "Hide");
  assert.equal(fr.astroSyncInviteHide, "Masquer");
});

test("the browser's memory of the cross: kept in this browser only, and a storage that refuses changes nothing", () => {
  const stored = new Map();
  const storage = {
    getItem: (key) => (stored.has(key) ? stored.get(key) : null),
    setItem: (key, value) => void stored.set(key, value),
  };
  assert.equal(readAstroSyncInviteDismissed(storage), false);
  assert.equal(writeAstroSyncInviteDismissed(storage), true);
  assert.equal(stored.get(ASTRO_SYNC_INVITE_STORAGE_KEY), "1");
  assert.equal(readAstroSyncInviteDismissed(storage), true);
  const refusing = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
  };
  assert.equal(readAstroSyncInviteDismissed(refusing), false);
  assert.equal(writeAstroSyncInviteDismissed(refusing), false);
  assert.equal(readAstroSyncInviteDismissed(null), false);
  assert.equal(writeAstroSyncInviteDismissed(null), false);
});

test("only an answer of « no Astro Sync » offers the invitation", () => {
  assert.equal(astroSyncInviteOffered({ astroSyncLinked: false }), true);
  assert.equal(astroSyncInviteOffered({ astroSyncLinked: true }), false);
  assert.equal(astroSyncInviteOffered({ astroSyncLinked: null }), false);
  assert.equal(astroSyncInviteOffered({}), false);
  assert.equal(astroSyncInviteOffered(null), false);
});

test("the first page of the owner's list says whether the space has an Astro Sync, from a live device only", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-sync-invite-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  await applyMigrations(driver, "sqlite");
  const owner = await createOwnerCaptureService({
    driver,
    dialect: "sqlite",
    capabilities: OPEN_SOURCE_PROFILE,
    sharedCopy: async ({ tenantId, sha256 }) => ({
      path: capturePathFor(tenantId, sha256),
      created: false,
    }),
    showable: async () => true,
  });
  await createCaptureRepository({ driver, dialect: "sqlite", migrate: false });
  const at = "2026-11-20T09:00:00.000Z";
  const tenantId = randomUUID();
  const userId = randomUUID();
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, "Synthetic", at, "Camille"],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "test-only", at],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)",
    [randomUUID(), tenantId, userId, at],
  );
  const device = async (application, revokedAt = null) => {
    const id = randomUUID();
    await driver.run(
      "INSERT INTO device_tokens (id, tenant_id, user_id, label, token_hash, created_at, application, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        id,
        tenantId,
        userId,
        `${application} ${id.slice(0, 4)}`,
        randomUUID(),
        at,
        application,
        revokedAt,
      ],
    );
    return id;
  };
  const read = async (before = null) =>
    (await owner.list({ tenantId, userId, locale: "fr", before }))
      .astroSyncLinked;
  assert.equal(await read(), false);
  await device("planner");
  assert.equal(await read(), false, "an OmnAstro device is not an Astro Sync");
  await device("sync", at);
  assert.equal(await read(), false, "a detached Astro Sync does not count");
  await device("sync");
  assert.equal(await read(), true);
  // The next pages do not carry it.
  assert.equal(
    (
      await owner.list({
        tenantId,
        userId,
        locale: "fr",
        before: { createdAt: at, id: randomUUID() },
      })
    ).astroSyncLinked,
    undefined,
  );
  await driver.close?.();
});
