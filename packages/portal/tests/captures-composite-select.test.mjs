// « Composer une planche » on the web: the
// list selects — a level-2 button, check boxes, « 6 sélectionnées », « Tout
// sélectionner », « Composer », « Annuler », a capture without an image to
// show greyed with its reason, sixteen at most — at 1 440 and 390 px.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const {
  CaptureCard,
  CapturesView,
  CompositeSelectionBar,
  compositeRefusal,
  selectAllIds,
} = await import("portal/components/manage/CapturesTab.js");
const { capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");
const { COMPOSITE_MAX_IMAGES } =
  await import("portal/captures/composite-layout.js");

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
const state = (listPage, extra = {}) => ({
  list: { status: "ready", page: listPage },
  detail: { status: "loading", capture: null },
  touched: new Set(),
  retired: new Set(),
  busy: null,
  dialog: null,
  upload: { busy: false, refusal: null },
  failure: null,
  filter: { chip: "", query: "", oldestFirst: false },
  view: "list",
  compose: null,
  ...extra,
});
const noop = () => {};
const actions = {
  startComposite: noop,
  cancelComposite: noop,
  toggleComposite: noop,
  selectComposite: noop,
  openComposite: noop,
};
const draw = (props) =>
  renderToStaticMarkup(
    createElement(CapturesView, {
      locale: "fr",
      actions,
      timeZone: "Europe/Paris",
      wide: true,
      ...props,
    }),
  );

// ——— C. The list selects ———

test("the list offers « Composer une planche » in the second level beside the order; nothing is selectable until it is pressed", () => {
  const markup = draw({ state: state(page(six())) });
  assert.match(
    markup,
    /<button type="button" class="btn-secondary captures-compose-start" aria-pressed="false">/,
  );
  has(textOf(markup), "Composer une planche", "Ajouter une capture");
  lacks(markup, "capture-card-check", "captures-select-bar");
  // The cards are links to the captures.
  assert.equal((markup.match(/<a class="capture-card-link"/g) || []).length, 6);
});

test("in the selection: the bar « 2 sélectionnées · sur 6 captures · 16 au plus », « Tout sélectionner », « Composer » in the primary, « Annuler »; check boxes on the cards; the foot « Ajouter une capture » gives way", () => {
  const captures = six();
  const markup = draw({
    state: state(page(captures), {
      compose: { ids: [captures[2].id, captures[0].id], open: false },
    }),
  });
  const text = textOf(markup);
  has(
    text,
    "2 sélectionnées",
    "sur 6 captures · 16 au plus",
    "Tout sélectionner",
    "Composer",
    "Annuler",
  );
  assert.match(markup, /class="btn-primary captures-compose"/);
  assert.match(markup, /class="btn-tertiary captures-select-all"/);
  assert.match(markup, /class="btn-link captures-select-cancel"/);
  assert.match(markup, /aria-pressed="true"/);
  lacks(text, "Ajouter une capture");
  assert.equal((markup.match(/class="capture-card-check"/g) || []).length, 6);
  assert.equal((markup.match(/checked=""/g) || []).length, 2);
  // The cards are no longer links: a touch selects.
  lacks(markup, '<a class="capture-card-link"');
  assert.match(markup, /aria-label="Sélectionner Pléiades"/);
  // Nothing selected: « Composer » waits.
  const none = draw({
    state: state(page(captures), { compose: { ids: [], open: false } }),
  });
  assert.match(
    none,
    /<button type="button" class="btn-primary captures-compose" disabled="">/,
  );
  has(textOf(none), "0 sélectionnée");
});

test("a capture without an image, or with a file no gallery shows, cannot be selected and says why; past sixteen the others wait", () => {
  const draftless = capture({ hasImage: false });
  const fits = capture({
    showable: false,
    designation: "M27",
    name: "Dumbbell",
  });
  assert.equal(compositeRefusal(draftless, fr), fr.compositeNoImage);
  assert.equal(compositeRefusal(fits, fr), fr.compositeNotShowable);
  assert.equal(compositeRefusal(capture(), fr), null);
  const markup = renderToStaticMarkup(
    createElement(
      "ul",
      null,
      createElement(CaptureCard, {
        capture: fits,
        copy: fr,
        locale: "fr",
        selection: {
          checked: false,
          reason: compositeRefusal(fits, fr),
          onToggle: noop,
        },
      }),
    ),
  );
  assert.match(markup, /class="capture-card-check" disabled=""/);
  assert.match(markup, /is-selectable is-disabled/);
  has(textOf(markup), "Ce fichier ne se montre pas : rien à composer");
  // Seventeen composable captures: the sixteenth fills the selection.
  const many = Array.from({ length: 17 }, () => capture());
  const all = many.map((one) => one.id);
  const full = draw({
    state: state(page(many), {
      compose: { ids: all.slice(0, 16), open: false },
    }),
  });
  has(textOf(full), "16 sélectionnées", "16 images au plus");
  assert.match(full, /class="btn-tertiary captures-select-all" disabled=""/);
});

test("« Tout sélectionner » keeps the order of the touches, adds the composable captures shown, sixteen at most", () => {
  const list = [
    capture(),
    capture({ hasImage: false }),
    capture(),
    capture({ showable: false }),
    capture(),
  ];
  assert.deepEqual(selectAllIds([list[4].id], list, fr), [
    list[4].id,
    list[0].id,
    list[2].id,
  ]);
  const many = Array.from({ length: 20 }, () => capture());
  assert.equal(selectAllIds([], many, fr).length, COMPOSITE_MAX_IMAGES);
});

test("the bar counts in the words of each language", () => {
  const markup = renderToStaticMarkup(
    createElement(CompositeSelectionBar, {
      count: 1,
      total: 1,
      copy: fr,
      actions,
    }),
  );
  has(textOf(markup), "1 sélectionnée", "sur 1 capture · 16 au plus");
  assert.equal(capturesCopyFor("en").compositeSelected(6), "6 selected");
  assert.equal(capturesCopyFor("de").compositeSelected(6), "6 ausgewählt");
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

test("at 1 440 px the bar of the selection sits in the flow under the filters; at 390 px it is fixed at the bottom of the screen", () => {
  assert.doesNotMatch(block(".captures-select-bar"), /position/);
  const phone = phoneBlocks.join("\n");
  assert.match(
    block("  .captures-select-bar", phone),
    /position: fixed;\s+right: 0;\s+bottom: 0;\s+left: 0;/,
  );
});
