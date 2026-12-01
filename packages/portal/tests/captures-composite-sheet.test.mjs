// « Composer une planche » on the web: the
// sheet — preview, grid, caption, title, size, PNG / TIFF / both, the
// estimate, « Générer » in the primary; once made, « Télécharger … » per
// format, « Garder comme une capture (≈ … sur votre espace) », « Modifier la
// composition » — at 1 440 and 390 px; its words in the ten languages.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { shippedLocales } from "astro-contracts/locales";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const {
  CompositeSheetActions,
  CompositeSheetBody,
  DEFAULT_COMPOSITE_SETTINGS,
  compositeFailureWords,
  compositeSheetModel,
  fileNameOf,
  formatsOf,
} = await import("portal/components/manage/CaptureCompositeSheet.js");
const { capturesCopy, capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");

const fr = capturesCopyFor("fr");
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const plain = (text) => String(text).replace(/[  ]/g, " ");
const textOf = (markup) =>
  plain(
    markup
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " "),
  );
const has = (text, ...sentences) => {
  for (const sentence of sentences)
    assert.ok(
      text.includes(sentence),
      `« ${sentence} » missing from: ${text.slice(0, 1500)}`,
    );
};
const lacks = (text, ...sentences) => {
  for (const sentence of sentences)
    assert.ok(!text.includes(sentence), `« ${sentence} » should be absent`);
};

let counter = 0;
/** A capture of the list, as `GET /api/v1/manage/captures` writes it. */
function capture({
  designation = "M45",
  name = "Pléiades",
  hasImage = true,
  showable = true,
} = {}) {
  counter += 1;
  const id = `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
  return {
    id,
    targetIds: [designation.toLowerCase()],
    originalName: "image.jpg",
    byteSize: 12 * MIB,
    stage: "finalized",
    visibility: "private",
    createdAt: "2026-11-06T21:02:00.000Z",
    state: { state: "private" },
    preview: true,
    thumbnail: true,
    hasImage,
    showable,
    tags: [],
    galleryLabel: "Nébuleuse",
    telescope: null,
    targets: [
      {
        id: designation.toLowerCase(),
        source: "catalogue",
        designation,
        aliases: [],
      },
    ],
    detail: {
      targets: [{ id: designation.toLowerCase(), designation, name }],
      night: "2026-11-05",
    },
  };
}
const six = () => [
  capture(),
  capture({
    designation: "IC 1396",
    name: "Nébuleuse de la Trompe d’Éléphant",
  }),
  capture({ designation: "NGC 7000", name: "Nébuleuse de l’Amérique du Nord" }),
  capture({ designation: "M42", name: "Nébuleuse d’Orion" }),
  capture({ designation: "M31", name: "Galaxie d’Andromède" }),
  capture({ designation: "IC 1805", name: "Nébuleuse du Cœur" }),
];
const page = (captures, storage = {}) => ({
  captures,
  hasMore: false,
  storage: {
    usedBytes: 1 * MIB,
    quotaBytes: 250 * GIB,
    maxFileBytes: GIB,
    captureCount: captures.length,
    ...storage,
  },
  publishing: { available: true, warningsCount: 0, blockedUntil: null },
  names: {},
  nights: [],
  places: [],
});

// ——— D. The sheet ———

const noop = () => {};
const model = (
  captures,
  settings = {},
  storage = page([]).storage,
  locale = "fr",
) =>
  compositeSheetModel({
    captures,
    settings: { ...DEFAULT_COMPOSITE_SETTINGS, ...settings },
    storage,
    locale,
    copy: capturesCopyFor(locale),
  });

test("the sheet before « Générer »: the preview's line, the grid, the caption, the title, the size in pixels, PNG / TIFF / PNG et TIFF (PNG chosen), the estimate, the note on the mark", () => {
  const captures = six();
  const sheet = model(captures);
  assert.equal(sheet.layout.columns, 3);
  assert.equal(sheet.layout.rows, 2);
  assert.deepEqual(sheet.formats, ["png"]);
  const markup = renderToStaticMarkup(
    createElement(CompositeSheetBody, {
      captures,
      copy: fr,
      locale: "fr",
      model: sheet,
      settings: DEFAULT_COMPOSITE_SETTINGS,
      phase: "edit",
      onChange: noop,
    }),
  );
  const text = textOf(markup);
  has(
    text,
    "Aperçu : 6 images, grille 3 × 2 · l’ordre est celui de la sélection",
    "Grille",
    "Automatique",
    "2 × 2",
    "3 × 3",
    "4 × 4",
    "Légende sous chaque image",
    "Nom et désignation",
    "Nom seul",
    "Aucune",
    "Titre de la planche (facultatif)",
    "Taille de sortie",
    "Pour l’écran · 4 096 px",
    "Pour l’impression · 8 192 px",
    "Format",
    "PNG",
    "TIFF",
    "PNG et TIFF",
    "Taille estimée : ",
    "La marque OmnAstro figure en petit dans le coin inférieur droit.",
  );
  lacks(text, "JPEG", "Signature");
  // The chosen values, as radios.
  assert.match(
    markup,
    /role="radio" aria-checked="true" class="is-active">Automatique/,
  );
  assert.match(
    markup,
    /role="radio" aria-checked="true" class="is-active">PNG</,
  );
  const actionsMarkup = renderToStaticMarkup(
    createElement(CompositeSheetActions, {
      copy: fr,
      locale: "fr",
      model: sheet,
      phase: "edit",
    }),
  );
  assert.match(actionsMarkup, /class="btn-primary">Générer</);
  assert.match(actionsMarkup, /class="btn-link">Annuler</);
});

test("the estimate follows the size and the format; « PNG et TIFF » asks for both", () => {
  const captures = Array.from({ length: 16 }, () => capture());
  const screen = model(captures);
  const print = model(captures, { size: "print" });
  const both = model(captures, { size: "print", format: "both" });
  assert.deepEqual(formatsOf("both"), ["png", "tiff"]);
  assert.deepEqual(formatsOf("tiff"), ["tiff"]);
  assert.deepEqual(both.formats, ["png", "tiff"]);
  assert.ok(print.estimates.png > 3.5 * screen.estimates.png);
  assert.ok(both.estimates.tiff > both.estimates.png);
  assert.match(plain(screen.estimateText), /^Taille estimée : \d+ Mo$/);
});

test("while it is made: the progress, « Fermer », « Générer » greyed; the page is never blocked", () => {
  const captures = six();
  const sheet = model(captures);
  const body = textOf(
    renderToStaticMarkup(
      createElement(CompositeSheetBody, {
        captures,
        copy: fr,
        locale: "fr",
        model: sheet,
        settings: DEFAULT_COMPOSITE_SETTINGS,
        phase: "working",
      }),
    ),
  );
  has(
    body,
    "Composition en cours…",
    "Une dizaine de secondes. « Fermer » abandonne la composition.",
  );
  lacks(body, "Grille");
  const buttons = renderToStaticMarkup(
    createElement(CompositeSheetActions, {
      copy: fr,
      locale: "fr",
      model: sheet,
      phase: "working",
    }),
  );
  assert.match(buttons, /class="btn-link">Fermer</);
  assert.match(
    buttons,
    /class="btn-primary" disabled="" aria-busy="true">Générer</,
  );
});

test("once made: « La planche est prête · 4 096 × 3 475 px · 6 images », one download per format with its size, « Garder comme une capture (≈ … sur votre espace) », « Modifier la composition »", () => {
  const captures = six();
  const sheet = model(captures, { format: "both" });
  const made = [
    {
      format: "png",
      url: "blob:png",
      bytes: 38 * MIB,
      width: 4096,
      height: 3475,
      fileName: "planche-2026-11-07.png",
    },
    {
      format: "tiff",
      url: "blob:tif",
      bytes: 52 * MIB,
      width: 4096,
      height: 3475,
      fileName: "planche-2026-11-07.tif",
    },
  ];
  const body = textOf(
    renderToStaticMarkup(
      createElement(CompositeSheetBody, {
        captures,
        copy: fr,
        locale: "fr",
        model: sheet,
        settings: DEFAULT_COMPOSITE_SETTINGS,
        phase: "ready",
        made,
      }),
    ),
  );
  has(
    body,
    "La planche est prête · 4 096 × 3 475 px · 6 images",
    "Le fichier n’est pas gardé sur le serveur : téléchargez-le, ou gardez la planche comme une capture.",
  );
  const buttons = renderToStaticMarkup(
    createElement(CompositeSheetActions, {
      copy: fr,
      locale: "fr",
      model: sheet,
      phase: "ready",
      made,
    }),
  );
  const text = textOf(buttons);
  has(
    text,
    "Télécharger le PNG (38 Mo)",
    "Télécharger le TIFF (52 Mo)",
    `Garder comme une capture (≈ ${plain(sheet.keptText)} sur votre espace)`,
    "Modifier la composition",
    "Fermer",
  );
  assert.match(
    buttons,
    /<a class="btn-primary composite-download" href="blob:png" download="planche-2026-11-07.png">/,
  );
  assert.match(buttons, /class="btn-secondary composite-keep"/);
  assert.match(buttons, /class="btn-secondary">Modifier la composition/);
});

test("a space without room for it: « Garder » greyed with the reason; once kept, the sheet says so and links to the capture", () => {
  const captures = six();
  const full = model(
    captures,
    {},
    { usedBytes: 250 * GIB - MIB, quotaBytes: 250 * GIB },
  );
  assert.equal(full.room, false);
  const buttons = renderToStaticMarkup(
    createElement(CompositeSheetActions, {
      copy: fr,
      locale: "fr",
      model: full,
      phase: "ready",
      made: [
        {
          format: "png",
          url: "blob:png",
          bytes: MIB,
          width: 4096,
          height: 3475,
          fileName: "p.png",
        },
      ],
    }),
  );
  assert.match(buttons, /class="btn-secondary composite-keep" disabled=""/);
  assert.match(
    plain(buttons),
    /title="Votre espace n’a plus la place pour la garder."/,
  );
  // A space without a quota always has room.
  assert.equal(model(captures, {}, { usedBytes: 5 * GIB }).room, true);
  const kept = { id: "kept-1" };
  const body = renderToStaticMarkup(
    createElement(CompositeSheetBody, {
      captures,
      copy: fr,
      locale: "fr",
      model: model(captures),
      settings: DEFAULT_COMPOSITE_SETTINGS,
      phase: "ready",
      made: [{ format: "png", width: 4096, height: 3475 }],
      kept,
    }),
  );
  has(
    textOf(body),
    "La planche est gardée dans vos captures, privée.",
    "Ouvrir la capture",
  );
  assert.match(body, /href="\/fr\/manage\/captures\/kept-1"/);
  const after = renderToStaticMarkup(
    createElement(CompositeSheetActions, {
      copy: fr,
      locale: "fr",
      model: model(captures),
      phase: "ready",
      made: [],
      kept,
    }),
  );
  lacks(textOf(after), "Garder comme une capture");
});

test("the server's refusals in words, and the name of a download from its header", () => {
  assert.equal(compositeFailureWords("composite_busy", fr), fr.compositeBusy);
  assert.equal(
    compositeFailureWords("composite_timed_out", fr),
    fr.compositeTimedOut,
  );
  assert.equal(
    compositeFailureWords("storage_quota_reached", fr, { keep: true }),
    fr.compositeKeepNoRoom,
  );
  assert.equal(
    compositeFailureWords("capture_not_found", fr),
    fr.compositeFailed,
  );
  assert.equal(
    compositeFailureWords(null, fr, { keep: true }),
    fr.compositeKeepFailed,
  );
  assert.equal(
    fileNameOf(
      `attachment; filename="Mes-n_buleuses-2026-11-07.png"; filename*=UTF-8''Mes-n%C3%A9buleuses-2026-11-07.png`,
      "x.png",
    ),
    "Mes-nébuleuses-2026-11-07.png",
  );
  assert.equal(fileNameOf(null, "planche.png"), "planche.png");
});

// ——— The two widths ———

const css = readFileSync(
  new URL("../../portal-app/styles/portal.css", import.meta.url),
  "utf8",
);
const block = (selector, within = css) => {
  const at = within.indexOf(`${selector} {`);
  assert.ok(at >= 0, `${selector} missing`);
  return within.slice(at, within.indexOf("}", at));
};
const phoneBlocks = [
  ...css.matchAll(/@media \(max-width: 540px\) \{([\s\S]*?)\n\}/g),
]
  .map((match) => match[1])
  .filter(
    (body) => body.includes("composite") || body.includes("captures-select"),
  );

test("at 1 440 px the sheet shows the preview beside the settings; at 390 px it takes the whole screen, one column, the download first", () => {
  assert.match(
    block(".composite-sheet"),
    /grid-template-columns: minmax\(0, 1\.25fr\) minmax\(16rem, 1fr\)/,
  );
  assert.match(
    block(".capture-composite-dialog.web-dialog-panel"),
    /width: min\(66rem, calc\(100vw - 2rem\)\)/,
  );
  const phone = phoneBlocks.join("\n");
  assert.match(
    block("  .capture-composite-dialog.web-dialog-panel", phone),
    /width: 100vw;[\s\S]*height: 100dvh;/,
  );
  assert.match(
    block("  .composite-sheet", phone),
    /grid-template-columns: minmax\(0, 1fr\)/,
  );
  assert.match(
    phone,
    /:has\(\.composite-ready\) \.composite-download \{\s+order: -1;/,
  );
});

// ——— The ten languages ———

const COMPOSITE_KEYS = Object.keys(capturesCopy.fr).filter((key) =>
  key.startsWith("composite"),
);

test("every word of « Composer une planche » exists in the ten languages, written in each; the mark is « OmnAstro » in all of them", () => {
  const locales = shippedLocales();
  assert.ok(locales.length >= 10);
  assert.ok(COMPOSITE_KEYS.length >= 40, String(COMPOSITE_KEYS.length));
  const english = capturesCopyFor("en");
  const sample = (copy, key) => {
    const value = copy[key];
    return typeof value === "function" ? value(3, 16, 2) : value;
  };
  // Words a language may share with English: the format, « Format ».
  const shared = new Set(["compositeFormat"]);
  for (const locale of locales) {
    const own = capturesCopy[locale];
    for (const key of COMPOSITE_KEYS) {
      assert.ok(key in own, `${locale}.${key}`);
      const text = String(sample(capturesCopyFor(locale), key));
      assert.ok(text.length > 0, `${locale}.${key}`);
      if (locale !== "en" && !shared.has(key))
        assert.notEqual(text, String(sample(english, key)), `${locale}.${key}`);
    }
    assert.ok(own.compositeNote.includes("OmnAstro"), locale);
    assert.ok(own.compositeSelected(6).includes("6"), locale);
    assert.ok(own.compositeDownload("TIFF", "38 Mo").includes("TIFF"), locale);
    assert.ok(own.compositeKeep("38 Mo").includes("38 Mo"), locale);
    // A composite is never offered as a JPEG.
    for (const key of COMPOSITE_KEYS)
      assert.doesNotMatch(
        String(sample(capturesCopyFor(locale), key)),
        /jpe?g/i,
      );
  }
  // The register of each language, as the rest of the tab writes it.
  assert.match(capturesCopyFor("de").compositePrivate, /\bdir\b/);
  assert.match(capturesCopyFor("es").compositePrivate, /\btuyo\b/);
  assert.match(capturesCopyFor("it").compositePrivate, /\btuo\b/);
  assert.match(capturesCopyFor("pt-BR").compositePrivate, /\bseu\b/);
  assert.match(capturesCopyFor("ru").compositePrivate, /только вам/);
  assert.match(capturesCopyFor("fr").compositePrivate, /à vous/);
});
