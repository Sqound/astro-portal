// The screens of the photos and sketches of a night on the web: the card (the
// empty state, the strip and its count, the full night, a night that only
// reads), the debriefing's waiting images, the mark of the Journal's card and
// the band of the printable notebook. Rendered on the server, with invented
// data; the clicks and the dialogs are in the capture script.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { messages } from "../dist/i18n.js";
import {
  SKETCH_MODE_COMPILED,
  sketchModeEnabled,
} from "../dist/night-images/sketch-mode.js";
import {
  nightExportHtml,
  nightExportModel,
  nightExportText,
} from "../src/components/sessions/night-export.js";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const loadJsxModule = (path) => import(`portal/${path}`);
const plain = (text) => text.replaceAll(" ", " ").replaceAll(" ", " ");

const item = (extra = {}) => ({
  sessionId: "00000000-0000-4000-8000-000000000001",
  planId: null,
  title: "Nuit",
  state: "executed",
  startedAt: "2026-09-26T20:00:00.000Z",
  finishedAt: "2026-09-26T23:00:00.000Z",
  eveningDate: "2026-09-26",
  targets: [],
  ...extra,
});

test("the empty card says why to add, with the privacy line, and offers one file chooser", async () => {
  const { NightImagesCard } = await loadJsxModule(
    "components/sessions/NightImagesCard.js",
  );
  const html = plain(
    renderToStaticMarkup(
      createElement(NightImagesCard, { locale: "fr", draft: [] }),
    ),
  );
  // CROQUIS-DESACTIVER-01: the sketch mode is off, the card is « Photos de la
  // nuit » and its sentence does not speak of sketches.
  assert.match(html, /Photos de la nuit/);
  assert.doesNotMatch(html, /Photos et croquis|croquis/i);
  assert.match(html, /Gardez le contexte de la nuit/);
  assert.match(html, /Ce ne sont pas des captures/);
  assert.match(
    html,
    /Le lieu enregistré dans la photo est retiré\. L’image reste privée\./,
  );
  assert.match(html, /class="btn-secondary"[^>]*>Choisir une image</);
  assert.match(html, /Déposez une image ici/);
  assert.doesNotMatch(html, /\d \/ \d/);
});

test("with images the card shows the strip, the count, a secondary add button and names every thumbnail", async () => {
  const { NightImagesCard } = await loadJsxModule(
    "components/sessions/NightImagesCard.js",
  );
  const draft = [
    {
      key: "a",
      file: {},
      kind: "photo",
      caption: "Le montage",
      previewUrl: "blob:a",
    },
    { key: "b", file: {}, kind: "sketch", caption: "", previewUrl: "blob:b" },
    { key: "c", file: {}, kind: "photo", caption: "", previewUrl: "blob:c" },
  ];
  const markup = renderToStaticMarkup(
    createElement(NightImagesCard, { locale: "fr", draft }),
  );
  const html = plain(markup);
  assert.match(html, /3 \/ 6/);
  assert.doesNotMatch(html, /Gardez le contexte de la nuit/);
  assert.match(html, /class="btn-secondary"[^>]*>Ajouter une image</);
  // A name for every thumbnail button: the caption, else the kind.
  assert.match(markup, /aria-label="Le montage"/);
  assert.match(markup, /aria-label="Croquis de la nuit"/);
  assert.match(markup, /aria-label="Photo de la nuit"/);
  assert.match(html, /Ajoutées à la nuit au moment de créer la session/);
});

test("six images: no add button, one sentence says why; a night that only reads has no button", async () => {
  const { NightImagesCard } = await loadJsxModule(
    "components/sessions/NightImagesCard.js",
  );
  const draft = Array.from({ length: 6 }, (_, index) => ({
    key: `k${index}`,
    file: {},
    kind: "photo",
    caption: "",
    previewUrl: `blob:${index}`,
  }));
  const full = plain(
    renderToStaticMarkup(
      createElement(NightImagesCard, { locale: "fr", draft }),
    ),
  );
  assert.match(full, /6 \/ 6/);
  assert.doesNotMatch(full, /Ajouter une image/);
  assert.match(full, /Cette nuit a déjà 6 images\. Supprimez-en une/);
  const reading = plain(
    renderToStaticMarkup(
      createElement(NightImagesCard, {
        locale: "fr",
        draft: draft.slice(0, 2),
        readOnly: true,
      }),
    ),
  );
  assert.match(reading, /2 \/ 6/);
  assert.doesNotMatch(reading, /btn-secondary|Ajouter une image/);
});

test("the Journal's card carries the small mark with the count, never a thumbnail, nothing for none", async () => {
  const { JournalSessionCard } = await loadJsxModule(
    "components/sessions/JournalSessionCard.js",
  );
  const render = (extra) =>
    renderToStaticMarkup(
      createElement(JournalSessionCard, {
        item: item(extra),
        locale: "fr",
        digest: null,
      }),
    );
  const marked = render({ imageCount: 3 });
  assert.match(marked, /journal-image-mark/);
  // An icon drawn as an SVG, never a character of the text.
  assert.match(marked, /<svg class="journal-image-mark-icon"/);
  assert.match(marked, /<span aria-hidden="true">3<\/span>/);
  assert.doesNotMatch(marked, /▣/);
  assert.match(marked, /aria-label="3 images"/);
  assert.match(render({ imageCount: 1 }), /aria-label="1 image"/);
  assert.doesNotMatch(render({ imageCount: 0 }), /journal-image-mark/);
  assert.doesNotMatch(render({}), /journal-image-mark/);
});

const base = {
  dateText: "26 septembre 2026",
  placeName: "Col des Mélèzes",
  equipment: "Lunette 80/480",
  cards: [{ label: "NGC 7000", plannedSeconds: 7200, acquiredSeconds: 5400 }],
};

test("the printable notebook carries the band of images after the head lines and before the targets, with the captions; the text carries none", () => {
  const images = [
    {
      src: "data:image/png;base64,AAAA",
      caption: "Le ciel à 21 h 40",
      kind: "photo",
    },
    { src: "data:image/png;base64,BBBB", caption: null, kind: "sketch" },
  ];
  const model = nightExportModel({ locale: "fr", ...base, images });
  const html = nightExportHtml(model);
  const band = html.indexOf("Photos de la nuit");
  assert.ok(band > html.indexOf("Col des Mélèzes"), "after the head lines");
  assert.ok(band < html.indexOf("NGC 7000"), "before the targets");
  assert.match(html, /<figcaption>Le ciel à 21 h 40<\/figcaption>/);
  assert.match(html, /alt="Croquis de la nuit"/);
  const text = nightExportText(model);
  assert.doesNotMatch(text, /Photos de la nuit|data:image|Le ciel à 21 h 40/);
  const without = nightExportHtml(nightExportModel({ locale: "fr", ...base }));
  assert.doesNotMatch(without, /Photos de la nuit/);
});

test("the ten languages have every text of the screens, with their placeholders", () => {
  const keys = [
    "nightImagesAltPhoto",
    "nightImagesAltSketch",
    "nightImagesAltPreview",
    "nightImagesPrevious",
    "nightImagesNext",
    "nightImagesDraftNote",
    "nightImagesDraftFailed",
  ];
  for (const [locale, table] of Object.entries(messages)) {
    for (const key of keys) {
      assert.ok(table[key], `${locale}: ${key}`);
      assert.doesNotMatch(table[key], /[;—]/, `${locale}: ${key} punctuation`);
    }
  }
});

// CROQUIS-DESACTIVER-01 (the owner, 22/11/2026): the sketch mode is off in the
// 1.3.0, on the web as in the app.
const sketchWords = [
  /croquis/i,
  /sketch/i,
  /skizze/i,
  /boceto/i,
  /schizzo/i,
  /スケッチ/,
  /esboço/i,
  /зарисов/i,
  /草图/,
  /草圖/,
];

test("the sketch mode ships off, and a test alone can turn it on", () => {
  assert.equal(SKETCH_MODE_COMPILED, false);
  assert.equal(sketchModeEnabled(), false);
  globalThis.__planastroSketchModeTestOverride = true;
  try {
    assert.equal(sketchModeEnabled(), true);
  } finally {
    delete globalThis.__planastroSketchModeTestOverride;
  }
  assert.equal(sketchModeEnabled(), false);
});

test("the sketch mode off: the empty card, the filled card and the printable band have no word of the sketch, in the ten languages", async () => {
  const { NightImagesCard } = await loadJsxModule(
    "components/sessions/NightImagesCard.js",
  );
  const photos = [
    { key: "a", file: {}, kind: "photo", caption: "", previewUrl: "blob:a" },
  ];
  for (const locale of Object.keys(messages)) {
    const empty = renderToStaticMarkup(
      createElement(NightImagesCard, { locale, draft: [] }),
    );
    const filled = renderToStaticMarkup(
      createElement(NightImagesCard, { locale, draft: photos }),
    );
    const model = nightExportModel({
      locale,
      ...base,
      images: [
        { src: "data:image/png;base64,AAAA", caption: null, kind: "photo" },
      ],
    });
    const band = nightExportHtml(model);
    for (const [what, html] of [
      ["empty card", empty],
      ["filled card", filled],
      ["printable band", band],
    ])
      for (const word of sketchWords)
        assert.doesNotMatch(html, word, `${locale} ${what} ${word}`);
    assert.match(
      empty,
      new RegExp(messages[locale].nightImagesSectionTitlePhotos),
      locale,
    );
  }
});

test("the sketch mode on (the 1.4.0): the card and the band are « Photos et croquis de la nuit » again", async () => {
  globalThis.__planastroSketchModeTestOverride = true;
  try {
    const { NightImagesCard } = await loadJsxModule(
      "components/sessions/NightImagesCard.js",
    );
    const html = plain(
      renderToStaticMarkup(
        createElement(NightImagesCard, { locale: "fr", draft: [] }),
      ),
    );
    assert.match(html, /Photos et croquis de la nuit/);
    assert.match(html, /ou un croquis fait à l’oculaire/);
    const band = nightExportHtml(
      nightExportModel({
        locale: "fr",
        ...base,
        images: [
          { src: "data:image/png;base64,BBBB", caption: null, kind: "sketch" },
        ],
      }),
    );
    assert.match(band, /Photos et croquis de la nuit/);
  } finally {
    delete globalThis.__planastroSketchModeTestOverride;
  }
});
