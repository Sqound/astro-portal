// The header of the private gallery: who looks (`view.audience`), and the
// header drawn from it. The owner reads the exact mode of their gallery; a
// visitor by the address and an invited person read why they see it and
// nothing of the mode, the list of the invited or the owner.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { shippedLocales } from "astro-contracts/locales";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import { createPrivateGalleryService } from "../dist/private-gallery/private-gallery.js";
import { onBothBackends } from "./helpers/both-backends.mjs";

await registerJsx();
const { PrivateGalleryView } =
  await import("portal/components/gallery/PrivateGallery.js");
const { privateGalleryCopyFor } =
  await import("portal/components/gallery/private-gallery-copy.js");
const { portalCopyFor } =
  await import("portal/components/manage/portal-copy.js");

const ADDRESS = "sample-address";
const at = "2026-11-03T17:58:00.000Z";
const text = (markup) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[  ]/g, " ")
    .trim();

async function space(driver, label, publicName = null) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const email = `${label.toLowerCase()}@exemple.test`;
  await driver.run(
    "INSERT INTO organizations (id, name, created_at, public_name) VALUES (?, ?, ?, ?)",
    [tenantId, label, at, publicName],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, email, "scrypt$test", at],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)",
    [randomUUID(), tenantId, userId, at],
  );
  return { tenantId, userId, email };
}

/** A composition's third mode, as the hosted service adds it. */
function invitedSeam({ held = () => true, admitted = [] } = {}) {
  return {
    mode: "invited",
    allowed: async () => held(),
    offered: async () => (held() ? "available" : "locked"),
    require: async () => {},
    gate: async ({ space: of, viewer }) => {
      if (!held()) return null;
      if (!viewer) return { outcome: "sign_in", mode: "invited" };
      return admitted.includes(viewer.email)
        ? { outcome: "open", role: "invited", canReport: true, mode: "invited" }
        : { outcome: "no_access", mode: "invited" };
    },
    firstVisit: async () => ({ opened: false, spaceCreated: false }),
  };
}

async function setMode(service, owner, mode) {
  await service.settings({ ...owner, origin: "https://p.test" });
  const set = await service.update({
    ...owner,
    changes: mode === "link" ? { mode, confirmVerifiers: true } : { mode },
    origin: "https://p.test",
  });
  return new URL(set.address).pathname.split("/").pop();
}

onBothBackends(
  "the owner's view carries the exact mode and the role, whatever the mode",
  async (driver) => {
    const camille = await space(driver, "Camille");
    const service = await createPrivateGalleryService({
      driver,
      extraMode: () => invitedSeam(),
    });
    for (const mode of ["none", "link", "invited"]) {
      const token = await setMode(service, camille, mode);
      const { view } = await service.gallery({ token, viewer: camille });
      assert.deepEqual(view.audience, { role: "owner", mode }, mode);
    }
  },
);

onBothBackends(
  "an owner in invited mode whose composition lost the mode is described as shared with nobody",
  async (driver) => {
    const camille = await space(driver, "Camille");
    let held = true;
    const service = await createPrivateGalleryService({
      driver,
      extraMode: () => invitedSeam({ held: () => held }),
    });
    const token = await setMode(service, camille, "invited");
    held = false;
    const { view } = await service.gallery({ token, viewer: camille });
    assert.deepEqual(view.audience, { role: "owner", mode: "none" });
  },
);

onBothBackends(
  "a private server has two modes: an owner is never described as invited",
  async (driver) => {
    const camille = await space(driver, "Camille");
    const service = await createPrivateGalleryService({ driver });
    for (const mode of ["none", "link"]) {
      const token = await setMode(service, camille, mode);
      const { view } = await service.gallery({ token, viewer: camille });
      assert.deepEqual(view.audience, { role: "owner", mode });
    }
  },
);

onBothBackends(
  "a visitor by the address and an invited person learn their role and nothing of the mode",
  async (driver) => {
    const camille = await space(driver, "Camille", "Camille");
    const lea = await space(driver, "Lea");
    const service = await createPrivateGalleryService({
      driver,
      extraMode: () => invitedSeam({ admitted: [lea.email] }),
    });
    const token = await setMode(service, camille, "link");
    const visitor = await service.gallery({ token, viewer: null });
    assert.deepEqual(visitor.view.audience, { role: "visitor", mode: null });
    // A signed-in stranger is a visitor too.
    const noe = await space(driver, "Noe");
    assert.deepEqual(
      (await service.gallery({ token, viewer: noe })).view.audience,
      { role: "visitor", mode: null },
    );
    await setMode(service, camille, "invited");
    const guest = await service.gallery({ token, viewer: lea });
    assert.deepEqual(guest.view.audience, { role: "invited", mode: null });
    // What a non-owner's view says is the role, never the mode, the list or
    // the owner's address of sign-in.
    for (const view of [visitor.view, guest.view]) {
      const json = JSON.stringify(view);
      assert.ok(!json.includes(lea.email));
      assert.ok(!json.includes(camille.email));
      assert.equal(view.audience.mode, null);
    }
    assert.ok(!JSON.stringify(visitor.view).includes('"invited"'));
    assert.ok(!JSON.stringify(visitor.view).includes('"link"'));
    // The refusals stay as they were.
    assert.equal(
      (await service.gallery({ token, viewer: noe })).access.outcome,
      "no_access",
    );
    assert.equal(
      (await service.gallery({ token, viewer: null })).access.outcome,
      "sign_in",
    );
    await setMode(service, camille, "none");
    assert.equal(
      (await service.gallery({ token, viewer: null })).access.outcome,
      "not_found",
    );
  },
);

const draw = (props) =>
  renderToStaticMarkup(
    createElement(PrivateGalleryView, {
      token: ADDRESS,
      ...props,
    }),
  );
const view = (audience, changes = {}) => ({
  portalName: null,
  publicName: null,
  captures: [],
  audience,
  ...changes,
});
// The words a composition hands for its own mode (the hosted service's are
// checked in `tests/private-gallery-header-hosted.test.mjs`).
const INVITED = {
  fr: {
    title: "Réservée aux personnes invitées",
    galleryHelp:
      "Seules les personnes que vous avez invitées, connectées à leur espace, la voient.",
  },
  en: {
    title: "Reserved for invited people",
    galleryHelp:
      "Only the people you invited, signed in to their space, see it.",
  },
};
const invitedWords = (locale) => INVITED[locale] ?? INVITED.en;

test("the owner's header: a small level-one title, the mode in bold then who sees it, the link to change it", () => {
  const expected = {
    none: {
      fr: "Partagée avec personne. Vous seul la voyez, connecté à votre espace.",
      en: "Shared with nobody. Only you see it, signed in to your space.",
    },
    link: {
      fr: "Accessible à tous par son adresse. Toute personne qui a l’adresse voit vos captures, privées et publiques.",
      en: "Open to anyone with its address. Anyone who has the address sees your captures, private and public.",
    },
    invited: {
      fr: "Réservée aux personnes invitées. Seules les personnes que vous avez invitées, connectées à leur espace, la voient.",
      en: "Reserved for invited people. Only the people you invited, signed in to their space, see it.",
    },
  };
  const titles = { fr: "Votre galerie privée", en: "Your private gallery" };
  const change = {
    fr: "Changer qui peut la voir",
    en: "Change who can see it",
  };
  for (const locale of ["fr", "en"])
    for (const mode of ["none", "link", "invited"]) {
      const html = draw({
        locale,
        view: view({ role: "owner", mode }),
        audienceWords: invitedWords(locale),
      });
      assert.ok(html.includes(`<h1>${titles[locale]}</h1>`), html);
      const words = text(html);
      assert.ok(words.includes(expected[mode][locale]), `${locale} ${mode}`);
      assert.match(
        html,
        new RegExp(`<strong>[^<]+\\.</strong>`),
        "the mode is in bold",
      );
      assert.ok(
        html.includes(
          `<a class="btn-link" href="/${locale}/manage/portal">${change[locale]}</a>`,
        ),
      );
      // The link leads to « Mon espace », not to an offer: no padlock.
      assert.ok(!/lock|padlock|cadenas/i.test(html));
    }
});

test("a named gallery keeps its name as the title, the introduction goes above it in small", () => {
  const html = draw({
    locale: "fr",
    view: view(
      { role: "owner", mode: "link" },
      { portalName: "Ciel d’automne", publicName: "Camille" },
    ),
  });
  assert.match(
    html,
    /<p class="private-gallery-kicker">Votre galerie privée<\/p><h1>Ciel d’automne<\/h1><p class="private-gallery-signature">par Camille<\/p>/,
  );
  assert.ok(text(html).includes("Accessible à tous par son adresse."));
});

test("a visitor by the address reads why they see it, not the mode, and has no link to the settings", () => {
  for (const [locale, kicker, why] of [
    [
      "fr",
      "Partagée avec vous",
      "Vous la voyez parce que vous avez son adresse.",
    ],
    ["en", "Shared with you", "You see it because you have its address."],
  ]) {
    const html = draw({
      locale,
      view: view({ role: "visitor", mode: null }, { publicName: "Camille" }),
    });
    const words = text(html);
    assert.ok(html.includes(`>${kicker}</p>`));
    assert.ok(words.includes(why));
    assert.ok(
      html.includes(`<h1>${privateGalleryCopyFor(locale).defaultTitle}</h1>`),
    );
    assert.ok(!html.includes("/manage/portal"));
    for (const mode of [
      portalCopyFor(locale).modes.none,
      portalCopyFor(locale).modes.link,
      invitedWords(locale).title,
    ])
      assert.ok(!words.includes(mode), mode);
  }
});

test("an invited person reads that the author gave them access", () => {
  const fr = draw({
    locale: "fr",
    view: view({ role: "invited", mode: null }),
  });
  assert.ok(
    text(fr).includes(
      "Vous la voyez parce que son auteur vous y a donné accès.",
    ),
  );
  assert.ok(fr.includes(">Partagée avec vous</p>"));
  assert.ok(!fr.includes("/manage/portal"));
  const en = draw({
    locale: "en",
    view: view({ role: "invited", mode: null }),
  });
  assert.ok(
    text(en).includes("You see it because its author gave you access."),
  );
});

test("a private server never names the invited mode: without the composition's words the line is not drawn", () => {
  for (const locale of shippedLocales()) {
    const html = draw({ locale, view: view({ role: "owner", mode: "none" }) });
    const words = text(html);
    assert.ok(words.includes(portalCopyFor(locale).modes.none), locale);
    assert.ok(!words.includes(invitedWords(locale).title), locale);
  }
  const html = draw({
    locale: "fr",
    view: view({ role: "owner", mode: "invited" }),
  });
  assert.ok(!text(html).includes("invitées"));
});

test("the header's words exist in the ten languages with no semicolon, no em dash and none of the banned words", () => {
  const frKeys = [
    "intro",
    "changeWho",
    "sharedWithYou",
    "viewerByAddress",
    "viewerInvited",
    "stop",
  ];
  const seen = new Set();
  for (const locale of shippedLocales()) {
    const copy = privateGalleryCopyFor(locale);
    for (const key of frKeys) {
      assert.ok(copy[key], `${locale} ${key}`);
      assert.ok(!/[;—]/.test(copy[key]), `${locale} ${key}`);
      assert.ok(!/gratuit|libre|sans achat|free of charge/i.test(copy[key]));
    }
    seen.add(copy.intro);
    // The registers: German, Spanish and Italian say « tu », the rest as before.
    const html = draw({
      locale,
      view: view({ role: "owner", mode: "link" }),
    });
    assert.ok(html.includes(copy.intro), locale);
    assert.ok(html.includes(copy.changeWho), locale);
  }
  assert.equal(seen.size, 10, "ten different introductions");
  assert.match(privateGalleryCopyFor("de").viewerByAddress, /^Du /);
  assert.match(privateGalleryCopyFor("es").viewerByAddress, /^La ves/);
  assert.match(privateGalleryCopyFor("it").viewerByAddress, /^La vedi/);
});

test("without an audience (old callers) the header is the former one", () => {
  const html = draw({
    locale: "fr",
    view: { portalName: null, publicName: null, captures: [] },
  });
  assert.ok(html.includes("<h1>Galerie privée</h1>"));
  assert.ok(!html.includes("private-gallery-kicker"));
  assert.ok(!html.includes("private-gallery-change"));
});

test("the public gallery and the browser tab's title are not touched", () => {
  const publicGallery = readFileSync(
    new URL("../src/components/gallery/GalleryPage.js", import.meta.url),
    "utf8",
  );
  assert.ok(!publicGallery.includes("private-gallery-copy"));
  assert.ok(!publicGallery.includes("sharedWithYou"));
  // The tab's title reads `defaultTitle`, which keeps its words.
  assert.equal(privateGalleryCopyFor("fr").defaultTitle, "Galerie privée");
  assert.equal(privateGalleryCopyFor("en").defaultTitle, "Private gallery");
});

test("the owner of an unnamed gallery is not told « par {nom} » (it is theirs); the others and the named gallery are", () => {
  const signed = (role, portalName) =>
    draw({
      locale: "fr",
      view: view(
        { role, mode: role === "owner" ? "link" : null },
        { publicName: "Camille", portalName },
      ),
    }).includes("par Camille");
  assert.equal(signed("owner", null), false);
  assert.equal(signed("owner", "Ciel d’automne"), true);
  assert.equal(signed("visitor", null), true);
  assert.equal(signed("invited", null), true);
});
