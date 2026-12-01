// CAPTURES-SERIES-2: the screens of « une capture par série » on the web —
// the pills « Principale de la cible » / « Série secondaire », the line of a
// series under a capture's name, the card of a target that lists every
// capture of the target (the main one first), the private gallery's order,
// and « Séparer par série » / « Regrouper » (planche 5, variant B) with the
// words of TEXTES.md, to the character (no-break spaces compared as plain
// ones). The data reproduce the night of M45: IRCUT 429 × 30 s (3 h 34) and
// IRCUT 36 × 10 s (6 min), gain 200, four renders each.
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { shippedLocales } from "astro-contracts/locales";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import {
  generatedTitleOf,
  mainCaptureFirst,
  separationSummary,
  seriesName,
  seriesRoleOf,
  seriesFromImageName,
  seriesTitles,
  seriesWithLineFigures,
} from "../dist/captures/capture-series.js";
import * as model from "../dist/components/sessions/session-page-model.js";

await registerJsx();
const { CaptureCard, SeriesRolePill } =
  await import("portal/components/manage/CapturesTab.js");
const { SeriesSeparationRow, separationWords } =
  await import("portal/components/manage/CaptureVariants.js");
const { capturesCopy, capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");
const { metadataCopyFor } =
  await import("portal/components/manage/capture-metadata-copy.js");
const { SessionTargetCard } =
  await import("portal/components/sessions/SessionTargetCard.js");

const fr = capturesCopyFor("fr");
const plain = (text) => String(text).replace(/[  ]/g, " ");
const textOf = (html) =>
  plain(
    html
      .replace(/<[^>]+>/g, "|")
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"'),
  );

const LONG = {
  filter: "IRCUT",
  exposureSeconds: 30,
  gain: 200,
  binning: 1,
  frames: 429,
  totalSeconds: 12870,
};
const SHORT = {
  filter: "IRCUT",
  exposureSeconds: 10,
  gain: 200,
  binning: 1,
  frames: 36,
  totalSeconds: 360,
};
const LINES = [
  {
    filter: "IRCUT",
    frameCount: 429,
    exposureSeconds: 30,
    gain: 200,
    integrationSeconds: 12870,
  },
  {
    filter: "IRCUT",
    frameCount: 36,
    exposureSeconds: 10,
    gain: 200,
    integrationSeconds: 360,
  },
];
// The capture sent on 13/11: eight images, named after their family, no
// series of their own (images sent before CAPTURES-SERIES-1).
const mixedImages = [
  ...[8, 7, 3, 2].map((n, i) => ({
    id: `long-${n}`,
    main: i === 0,
    originalName: `IRCUT_30s_g200_${n}.png`,
  })),
  ...[1, 4, 3, 2].map((n) => ({
    id: `short-${n}`,
    main: false,
    originalName: `IRCUT_10s_g200_${n}.png`,
  })),
];

test("the sheet « Séparer cette capture par série ? » says what TEXTES.md says", () => {
  const summary = separationSummary({ images: mixedImages, lines: LINES });
  assert.equal(summary.keeps.imageCount, 4);
  assert.equal(summary.keeps.series.frames, 429);
  assert.deepEqual(
    summary.leaves.map((entry) => [entry.series.frames, entry.imageCount]),
    [[36, 4]],
  );
  assert.equal(
    plain(seriesName(summary.keeps.series, "fr")),
    "IRCUT 30 s × 429",
  );
  const words = separationWords({
    capture: {
      variants: mixedImages,
      metadata: { acquisition: { lines: LINES } },
    },
    copy: fr,
    locale: "fr",
  });
  assert.equal(
    plain(words.mixed),
    "Cette capture contient deux séries de poses, non assemblées : IRCUT 30 s × 429 (3 h 34, 4 images) et IRCUT 10 s × 36 (6 min, 4 images).",
  );
  assert.equal(
    plain(words.effect),
    "La série de 6 min devient une capture à part, dans la même session et sur la même cible, avec ses 4 images. La capture d’origine garde la série de 3 h 34. Rien n’est supprimé ; « Regrouper » défait la séparation.",
  );
  assert.equal(
    plain(words.keeps),
    "Vos titres, vos notes et vos réglages de publication restent sur la capture d’origine.",
  );
  // One series only: nothing to separate, no sheet.
  assert.equal(
    separationSummary({ images: mixedImages.slice(0, 4), lines: LINES }),
    null,
  );
});

test("« 2 séries de poses dans cette capture » + « Séparer par série » only when the images mix series; « Regrouper » after a separation", () => {
  const row = (capture, props = {}) =>
    renderToStaticMarkup(
      createElement(SeriesSeparationRow, { capture, copy: fr, ...props }),
    );
  const mixed = textOf(row({ seriesCount: 2 }));
  assert.match(mixed, /2 séries de poses dans cette capture/);
  assert.match(mixed, /Séparer par série/);
  assert.doesNotMatch(mixed, /Regrouper/);
  assert.equal(row({}), "", "one series: no line");
  assert.equal(row({ seriesCount: 2 }, { readOnly: true }), "");
  const separated = textOf(row({ separated: true }));
  assert.match(separated, /Regrouper/);
  assert.doesNotMatch(separated, /Séparer par série/);
  // The buttons are tertiary (the button levels: no primary in « Variantes »).
  assert.match(row({ seriesCount: 2 }), /class="btn-tertiary"/);
});

test("the pills: « Principale de la cible », « Série secondaire », none without a series", () => {
  const pill = (capture) =>
    textOf(
      renderToStaticMarkup(
        createElement(SeriesRolePill, { capture, copy: fr }),
      ),
    );
  assert.equal(seriesRoleOf({ series: LONG, targetMain: true }), "main");
  assert.equal(seriesRoleOf({ series: SHORT, targetMain: false }), "secondary");
  assert.equal(seriesRoleOf({ targetMain: true }), null);
  assert.match(
    pill({ series: LONG, targetMain: true }),
    /Principale de la cible/,
  );
  assert.match(pill({ series: SHORT, targetMain: false }), /Série secondaire/);
  assert.equal(pill({}), "");
  assert.equal(
    metadataCopyFor("fr").titleFromSeries,
    "Titre d’après la série de poses de la capture.",
  );
});

test("the list « Captures »: the two cards of M45 are told apart by the line of their series", () => {
  const card = (series, id) =>
    textOf(
      renderToStaticMarkup(
        createElement(
          "ul",
          null,
          createElement(CaptureCard, {
            capture: {
              id,
              targetIds: ["m45"],
              originalName: "IRCUT_30s_g200_8.jpg",
              byteSize: 100000,
              stage: "draft",
              visibility: "private",
              createdAt: "2026-11-14T03:11:00.000Z",
              state: { state: "private" },
              preview: true,
              thumbnail: true,
              hasImage: true,
              tags: [],
              targets: [
                {
                  id: "m45",
                  source: "catalogue",
                  designation: "M45",
                  aliases: [],
                },
              ],
              detail: {
                targets: [{ id: "m45", designation: "M45", name: "Pléiades" }],
                night: "2026-10-07",
              },
              series,
              generatedTitle: seriesTitles({ target: "M45", series }),
            },
            copy: fr,
            locale: "fr",
          }),
        ),
      ),
    );
  assert.match(card(LONG, "a"), /429 × 30 s · 3 h 34/);
  assert.match(card(SHORT, "b"), /36 × 10 s · 6 min/);
  assert.doesNotMatch(card(null, "c"), / × /);
  assert.equal(
    plain(
      generatedTitleOf(
        { generatedTitle: seriesTitles({ target: "M45", series: LONG }) },
        "fr",
      ),
    ),
    "M45 · 429 × 30 s · 3 h 34",
  );
});

test("the card of a target in its session lists every capture of the target, the main one first", () => {
  const captureCards = {
    long: {
      id: "long",
      stage: "draft",
      visibility: "private",
      thumbnail: true,
      series: LONG,
      generatedTitle: seriesTitles({ target: "M45", series: LONG }),
      targetMain: true,
      title: null,
    },
    short: {
      id: "short",
      stage: "draft",
      visibility: "private",
      thumbnail: true,
      series: SHORT,
      generatedTitle: seriesTitles({ target: "M45", series: SHORT }),
      targetMain: false,
      title: null,
    },
  };
  const target = {
    targetId: "m45",
    label: "M45",
    planItemId: "m45",
    state: "planned",
    outcome: "done",
    reason: null,
    // The journal names the oldest capture with an image: the short series,
    // sent first here.
    captureId: "short",
  };
  const [card] = model.sessionCards({
    targets: [target],
    captureCards,
    onlineTargets: [
      {
        targetId: "m45",
        captures: [
          { id: "long", mainImage: { id: "i1" } },
          { id: "short", mainImage: { id: "i2" } },
        ],
      },
    ],
  });
  assert.equal(card.capture.id, "long", "the main capture of the target first");
  assert.deepEqual(
    card.otherCaptures.map((entry) => entry.id),
    ["short"],
  );
  const html = renderToStaticMarkup(
    createElement(
      "ul",
      null,
      createElement(SessionTargetCard, { locale: "fr", card }),
    ),
  );
  const text = textOf(html);
  const first = text.indexOf("M45 · 429 × 30 s · 3 h 34");
  const second = text.indexOf("M45 · 36 × 10 s · 6 min");
  assert.ok(first >= 0 && second > first, text);
  assert.match(text, /Principale de la cible/);
  assert.match(text, /Série secondaire/);
  assert.equal((html.match(/Voir la fiche/g) ?? []).length, 2);
  // Without online captures, the card of before: one capture, no pill.
  const [alone] = model.sessionCards({ targets: [target], captureCards });
  assert.equal(alone.capture.id, "short");
  assert.deepEqual(alone.otherCaptures, []);
  const before = textOf(
    renderToStaticMarkup(
      createElement(
        "ul",
        null,
        createElement(SessionTargetCard, { locale: "fr", card: alone }),
      ),
    ),
  );
  assert.doesNotMatch(before, /Principale de la cible/);
});

test("the private gallery puts the main capture of a target first, in the place of its newest capture", () => {
  const rows = [
    { id: "other", created_at: "2026-11-14T05:00:00Z" },
    {
      id: "short",
      session_id: "s1",
      target_id: "m45",
      created_at: "2026-11-14T04:00:00Z",
      series_json: JSON.stringify(SHORT),
      target_main: 0,
    },
    {
      id: "long",
      session_id: "s1",
      target_id: "m45",
      created_at: "2026-11-14T03:00:00Z",
      series_json: JSON.stringify(LONG),
      target_main: 0,
    },
    { id: "older", created_at: "2026-11-01T00:00:00Z" },
  ];
  assert.deepEqual(
    mainCaptureFirst(rows).map((row) => row.id),
    ["other", "long", "short", "older"],
  );
  // The owner's choice wins over the longest series.
  rows[1].target_main = 1;
  assert.deepEqual(
    mainCaptureFirst(rows).map((row) => row.id),
    ["other", "short", "long", "older"],
  );
});

test("every language of the portal has the words of the series of poses", () => {
  const keys = [
    "seriesMain",
    "seriesSecondary",
    "seriesMakeMain",
    "seriesCount",
    "seriesSeparate",
    "seriesSeparateTitle",
    "seriesItem",
    "seriesSeparateMixed",
    "seriesSeparateEffect",
    "seriesSeparateKeeps",
    "seriesSeparateConfirm",
    "seriesRegroup",
  ];
  for (const locale of shippedLocales()) {
    const copy = capturesCopy[locale];
    assert.ok(copy, locale);
    for (const key of keys) assert.ok(copy[key], `${locale} ${key}`);
    assert.ok(metadataCopyFor(locale).titleFromSeries, locale);
    const effect = copy.seriesSeparateEffect("6 min", 1, 4, "3 h 34");
    assert.match(effect, /6 min/);
    assert.match(effect, /3 h 34/);
    const written = keys
      .map((key) =>
        typeof copy[key] === "function"
          ? copy[key](2, "IRCUT 10 s", 4, "3 h 34")
          : copy[key],
      )
      .join(" ");
    for (const word of [/gratuit/i, /libre/i, /sans achat/i])
      assert.doesNotMatch(written, word);
  }
  assert.equal(
    fr.seriesMakeMain,
    "Faire de cette capture la principale de la cible",
  );
  assert.equal(
    plain(fr.seriesSeparateTitle),
    "Séparer cette capture par série ?",
  );
});

test("a series read from an image's name takes the frames and total of the capture's line: « M45 · 36 × 10 s · 6 min », not « M45 · 10 s »", () => {
  const named = seriesFromImageName("IRCUT_10s_g200_4.png");
  assert.equal(
    plain(seriesTitles({ target: "M45", series: named }).fr),
    "M45 · 10 s",
  );
  const described = seriesWithLineFigures(named, LINES);
  assert.equal(described.frames, 36);
  assert.equal(described.totalSeconds, 360);
  assert.equal(
    plain(seriesTitles({ target: "M45", series: described }).fr),
    "M45 · 36 × 10 s · 6 min",
  );
  // A series that knows its figures keeps them; no line: unchanged.
  assert.deepEqual(seriesWithLineFigures(LONG, LINES), LONG);
  assert.deepEqual(seriesWithLineFigures(named, []), named);
});

test("two series of the same length: the sheet names the one that leaves and the one kept", () => {
  const L = {
    filter: "L",
    exposureSeconds: 30,
    gain: 100,
    binning: 1,
    frames: 60,
    totalSeconds: 1800,
  };
  const HA = {
    filter: "Ha",
    exposureSeconds: 60,
    gain: 100,
    binning: 1,
    frames: 30,
    totalSeconds: 1800,
  };
  const words = separationWords({
    capture: {
      variants: [
        { id: "m", main: true, originalName: "M81_L.jpg", series: L },
        { id: "h", main: false, originalName: "M81_Ha.jpg", series: HA },
      ],
      series: L,
    },
    copy: fr,
    locale: "fr",
  });
  assert.equal(
    plain(words.effect),
    "La série de 30 min (Ha 60 s × 30) devient une capture à part, dans la même session et sur la même cible, avec son image. La capture d’origine garde la série de 30 min (L 30 s × 60). Rien n’est supprimé ; « Regrouper » défait la séparation.",
  );
});
