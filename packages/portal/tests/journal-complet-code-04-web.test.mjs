// JOURNAL-COMPLET-CODE-04 on the web: « Plus à refaire » (A2), the link to
// the plan (A3), then the table of two nights (C2) and a target on all its
// nights (C3). The phone app has the same test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { messages } from "../dist/i18n.js";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const loadJsxModule = (path) => import(`portal/${path}`);
const plain = (text) =>
  text.replaceAll("\u00a0", " ").replaceAll("\u202f", " ");

const LOCALES = [
  "de",
  "en",
  "es",
  "fr",
  "it",
  "ja",
  "pt-BR",
  "ru",
  "zh-Hans",
  "zh-Hant",
];
const MARKED = [
  {
    targetId: "ic1805",
    label: "IC 1805",
    state: "planned",
    redo: true,
    redoReason: "128 poses rejetées",
  },
  { targetId: "m45", label: "M45", state: "planned", redo: true },
  { targetId: "m31", label: "M31", state: "planned" },
];

function everyLanguage(keys) {
  for (const key of keys)
    for (const locale of LOCALES) {
      const text = messages[locale]?.[key];
      assert.ok(text, `${locale} ${key}`);
      for (const holder of messages.en[key].match(/\{[a-z]+\}/g) ?? [])
        assert.ok(text.includes(holder), `${locale} ${key} ${holder}`);
      // The footnote explains the sign « — » itself.
      assert.doesNotMatch(
        text,
        key === "compareFootnote" ? /;/ : /;|—/,
        `${locale} ${key}`,
      );
    }
}

test("A2: a marked line carries « Plus à refaire », a read-only one does not", async () => {
  const { RedoLines } = await loadJsxModule("components/sessions/RedoLines.js");
  const writable = plain(
    renderToStaticMarkup(
      createElement(RedoLines, {
        sessionId: "s1",
        targets: MARKED,
        locale: "fr",
      }),
    ),
  );
  assert.equal((writable.match(/data-testid="redo-retire"/g) ?? []).length, 2);
  assert.match(writable, /Plus à refaire/);
  // The name of the target in bold, the reason under it.
  assert.match(
    writable,
    /<b class="redo-line-name">IC 1805<\/b><span class="redo-line-reason">128 poses rejetées<\/span>/,
  );
  assert.doesNotMatch(writable, /M31/);
  const readOnly = plain(
    renderToStaticMarkup(
      createElement(RedoLines, {
        sessionId: "s1",
        targets: MARKED,
        locale: "fr",
        readOnly: true,
      }),
    ),
  );
  assert.doesNotMatch(readOnly, /redo-retire/);
  assert.match(readOnly, /<b class="redo-line-name">M45<\/b>/);
  assert.doesNotMatch(readOnly, /M45<\/b><span class="redo-line-reason"/);
});

test("A2: the action is a tertiary link and the page of a session carries it", async () => {
  const { SessionNightCards } = await loadJsxModule(
    "components/sessions/SessionNightCards.js",
  );
  const html = plain(
    renderToStaticMarkup(
      createElement(SessionNightCards, {
        locale: "fr",
        reports: [],
        events: [],
        redoTargets: MARKED,
        sessionId: "s1",
        onRedoChange: () => {},
      }),
    ),
  );
  assert.match(html, /class="btn-link redo-line-action"/);
  assert.doesNotMatch(html, /btn-secondary redo/);
  // A3: the link to the planner, where the marked targets lead.
  assert.match(html, /href="\/fr\/planner"/);
  assert.match(html, /Voir « À refaire » dans mon plan/);
  const none = renderToStaticMarkup(
    createElement(SessionNightCards, {
      locale: "fr",
      reports: [],
      events: [],
      redoTargets: [],
      sessionId: "s1",
    }),
  );
  assert.equal(none, "");
});

test("A2/A3: the new texts exist in the ten languages", () => {
  everyLanguage([
    "redoRetire",
    "redoRetired",
    "redoUndo",
    "redoFailed",
    "redoSeePlan",
  ]);
});

const detailOf = (extra = {}) => ({
  qualitySummary: {
    night: {
      fwhmPixels: 2.9,
      fwhmArcsec: null,
      eccentricity: 0.4,
      skyBackgroundAdu: 1240,
      skyBackgroundNoiseAdu: 12,
      starCount: 300,
      measuredFrames: 112,
    },
  },
  posesSummary: { total: 120, kept: 112 },
  guidingSummary: { rmsTotalArcsec: 0.95 },
  events: {
    events: [
      {
        eventId: "e1",
        type: "condition",
        recordedAt: "2026-09-26T21:10:00.000Z",
        payload: { sky: "clear", seeing: 3, wind: "light" },
      },
    ],
  },
  ...extra,
});
const lineOf = (eveningDate, extra = {}) => ({
  sessionId: `s-${eveningDate}`,
  eveningDate,
  acquiredSeconds: 6600,
  placeTimeZone: null,
  state: "executed",
  ...extra,
});

test("C2: the table says every figure of the night and « — » for one it lacks, never zero", async () => {
  const { nightFiguresOf, compareRows } = await loadJsxModule(
    "components/sessions/night-compare.js",
  );
  const full = nightFiguresOf(lineOf("2026-09-26"), detailOf());
  const bare = nightFiguresOf(lineOf("2026-10-07", { acquiredSeconds: 0 }), {
    qualitySummary: { night: { measuredFrames: 0 } },
    posesSummary: { total: 0, kept: 0 },
    guidingSummary: null,
    events: { events: [] },
  });
  const rows = Object.fromEntries(
    compareRows(full, bare, "fr").map((row) => [row.key, row]),
  );
  assert.equal(plain(rows.useful.left), "1 h 50");
  assert.equal(rows.useful.right, "—");
  assert.equal(plain(rows.kept.left), "112 sur 120");
  assert.equal(rows.kept.right, "—");
  // The unit is written once, in the label, never in the cell.
  assert.equal(rows.fwhm.left, "2,9");
  assert.equal(rows.fwhm.unit, "px");
  assert.equal(rows.fwhm.right, "—");
  assert.equal("fwhmArcsec" in rows, false);
  assert.equal(plain(rows.skyBackground.left), "1 240");
  assert.equal(rows.skyBackground.unit, "ADU");
  assert.equal(rows.skyBackground.right, "—");
  assert.equal(plain(rows.rms.left), "0,95");
  assert.equal(rows.rms.unit, "″");
  assert.equal(rows.rms.right, "—");
  // Nothing is judged when a figure is missing.
  for (const row of Object.values(rows)) assert.equal(row.best, null, row.key);
  assert.match(rows.sky.left, /dégagé/i);
  assert.equal(rows.sky.right, "—");
  assert.equal(rows.seeing.left, "3");
  assert.equal(plain(rows.seeing.unit), "sur 5");
  assert.equal(rows.seeing.right, "—");
  assert.equal(rows.transparency.left, "—");
  // The wind is a row only when one night said it.
  assert.equal(rows.wind.left, "Faible");
  assert.equal(rows.wind.right, "—");
  assert.equal("dew" in rows, false);
  for (const row of Object.values(rows))
    for (const cell of [row.left, row.right])
      assert.doesNotMatch(cell, /^0( |$)/, `${row.key} ${cell}`);
});

test("C2: the better figure of each row gets the ★ and the bold, never « Ciel », an equal or a missing figure", async () => {
  const { nightFiguresOf, compareRows, betterSide } = await loadJsxModule(
    "components/sessions/night-compare.js",
  );
  const a = nightFiguresOf(lineOf("2026-09-26", { acquiredSeconds: 6600 }), {
    ...detailOf(),
    qualitySummary: {
      night: {
        fwhmPixels: 2.9,
        fwhmArcsec: 5.8,
        skyBackgroundAdu: 1240,
        measuredFrames: 112,
      },
    },
  });
  const b = nightFiguresOf(lineOf("2026-10-07", { acquiredSeconds: 19800 }), {
    ...detailOf(),
    qualitySummary: {
      night: {
        fwhmPixels: 2.5,
        fwhmArcsec: 5.0,
        skyBackgroundAdu: 1180,
        measuredFrames: 118,
      },
    },
    posesSummary: { total: 120, kept: 118 },
    guidingSummary: null,
    events: {
      events: [
        {
          eventId: "e2",
          type: "condition",
          recordedAt: "2026-10-07T21:10:00.000Z",
          payload: { sky: "veiled", seeing: 4 },
        },
      ],
    },
  });
  const rows = Object.fromEntries(
    compareRows(a, b, "fr").map((row) => [row.key, row]),
  );
  assert.equal(rows.useful.best, "right"); // more time is better
  assert.equal(rows.kept.best, "right"); // a higher share kept
  assert.equal(rows.fwhm.best, "right"); // a smaller FWHM
  assert.equal(rows.fwhmArcsec.best, "right");
  assert.equal(rows.skyBackground.best, "right");
  assert.equal(rows.rms.best, null); // one night lacks it
  assert.equal(rows.sky.best, null); // « Ciel » is never judged
  assert.equal(rows.transparency.best, null);
  assert.equal(rows.seeing.best, "right"); // 4 against 3
  assert.equal(betterSide(2, 2, true), null);
  assert.equal(betterSide(null, 2, true), null);
  assert.equal(betterSide(1, 2, true), "left");
  // Two figures that read the same are equal: judged on what is shown.
  assert.equal(betterSide(3.12, 3.08, true, 1), null);
  assert.equal(betterSide(3.12, 3.02, true, 1), "right");
  assert.deepEqual(
    [...new Set(Object.values(rows).map((row) => row.group))],
    ["acquisition", "images", "guidingSky"],
  );
});

test("C2: the table draws three groups, the ★ only on the better figure and no unit in a cell", async () => {
  const { CompareTable, JournalCompareProvider, CompareCheck } =
    await loadJsxModule("components/sessions/JournalCompare.js");
  const { nightFiguresOf } = await loadJsxModule(
    "components/sessions/night-compare.js",
  );
  const html = plain(
    renderToStaticMarkup(
      createElement(CompareTable, {
        left: nightFiguresOf(lineOf("2026-09-26"), detailOf()),
        right: nightFiguresOf(lineOf("2026-10-07"), null),
        locale: "fr",
      }),
    ),
  );
  assert.match(html, /<table class="journal-compare-table"/);
  assert.match(html, /Temps utile/);
  assert.match(html, /Poses gardées/);
  assert.match(html, /RMS de guidage/);
  assert.match(html, /veut dire que la nuit n’a pas cette mesure/);
  assert.match(html, /Acquisition/);
  assert.match(html, /Guidage et ciel/);
  assert.match(html, /meilleure valeur de la ligne/);
  // The unit sits once in the label, grey, not in the cell.
  assert.match(
    html,
    /FWHM médiane<span class="journal-compare-unit"> px<\/span>/,
  );
  assert.doesNotMatch(html, /<td[^>]*>[^<]*(px|ADU)\b/);
  // A night against nothing: nothing is judged, no ★.
  assert.doesNotMatch(html, /★ <\/span>[0-9]/);
  assert.doesNotMatch(html, /data-best/);
  const better = plain(
    renderToStaticMarkup(
      createElement(CompareTable, {
        left: nightFiguresOf(
          lineOf("2026-09-26", { acquiredSeconds: 6600 }),
          detailOf(),
        ),
        right: nightFiguresOf(
          lineOf("2026-10-07", { acquiredSeconds: 19800 }),
          detailOf({ posesSummary: { total: 120, kept: 118 } }),
        ),
        locale: "fr",
      }),
    ),
  );
  // 5 h 30 against 1 h 50 and 118 against 112 frames: the ★ and the bold on the right.
  assert.match(
    better,
    /<td class="is-figure is-best" data-best="true"><span aria-hidden="true">★ <\/span>5 h 30<span class="visually-hidden">, meilleure valeur<\/span><\/td>/,
  );
  // An equal figure (same FWHM) is not judged.
  assert.match(
    better,
    /data-row="fwhm"><th scope="row">[^]*?<\/th><td class="is-figure">2,9<\/td><td class="is-figure">2,9<\/td>/,
  );
  // « Ciel » is never starred.
  assert.doesNotMatch(better, /data-row="sky">[^]*?★[^]*?<\/tr>/);
  const bar = renderToStaticMarkup(
    createElement(
      JournalCompareProvider,
      {
        locale: "fr",
        lines: [lineOf("2026-09-26"), lineOf("2026-10-07")],
      },
      createElement(CompareCheck, { sessionId: "s-2026-09-26" }),
    ),
  );
  // A tertiary link, never a button of its own look; no box before choosing.
  assert.match(bar, /class="btn-link"[^>]*data-testid="journal-compare-start"/);
  assert.doesNotMatch(bar, /journal-compare-choice/);
  const alone = renderToStaticMarkup(
    createElement(JournalCompareProvider, {
      locale: "fr",
      lines: [lineOf("2026-09-26")],
    }),
  );
  assert.equal(alone, "", "one night cannot be compared");
});

const NIGHT = (eveningDate, forecast, lived, fwhm = null) => ({
  sessionId: `s-${eveningDate}`,
  eveningDate,
  acquiredSeconds: 3600,
  frameCount: 30,
  instrumentLabel: null,
  multiNight: false,
  quality: fwhm
    ? {
        fwhmPixels: fwhm,
        fwhmArcsec: null,
        eccentricity: null,
        skyBackgroundAdu: 900,
      }
    : null,
  poses: fwhm ? { kept: 28, total: 30 } : null,
  rmsTotalArcsec: fwhm ? 0.9 : null,
  conditions: {
    sky: null,
    transparency: null,
    seeing: null,
    wind: null,
    dew: null,
  },
  weather: {
    forecast: forecast === null ? null : { cloudMean: forecast },
    lived: lived === null ? null : { cloudMean: lived },
  },
});

const QUALITY_NIGHTS = [
  NIGHT("2026-10-07", 20, 45, 2.5),
  NIGHT("2026-09-26", 10, 15, 2.9),
  NIGHT("2026-09-01", null, null, null),
  NIGHT("2026-09-15", 30, null, 3),
];

test("C3: the direction of the quality is better, worse, steady, and none with one night", async () => {
  const { targetQualityView } = await loadJsxModule(
    "components/sessions/night-compare.js",
  );
  const view = targetQualityView(
    [NIGHT("2026-09-01", null, null, 3.1), ...QUALITY_NIGHTS],
    "fr",
  );
  assert.equal(view.direction, "better");
  assert.equal(view.firstText, "3,1");
  assert.equal(view.lastText, "2,5");
  assert.equal(view.measuredCount, 4);
  assert.equal(view.total, 5);
  assert.deepEqual(
    view.rows.map((row) => row.eveningDate),
    ["2026-09-01", "2026-09-01", "2026-09-15", "2026-09-26", "2026-10-07"],
  );
  const worse = targetQualityView(
    [
      NIGHT("2026-09-01", null, null, 2.5),
      NIGHT("2026-10-01", null, null, 3.1),
    ],
    "fr",
  );
  assert.equal(worse.direction, "worse");
  // Equal to one decimal: steady, and no best night.
  const steady = targetQualityView(
    [
      NIGHT("2026-09-01", null, null, 2.54),
      NIGHT("2026-10-01", null, null, 2.5),
    ],
    "fr",
  );
  assert.equal(steady.direction, "steady");
  const alone = targetQualityView([NIGHT("2026-10-07", 20, 45, 2.5)], "fr");
  assert.equal(alone.direction, null);
  assert.equal(alone.hasBest, false);
  assert.equal(alone.rows[0].best, false);
  assert.equal(alone.lastText, "2,5");
  const none = targetQualityView([NIGHT("2026-09-01", null, null)], "fr");
  assert.equal(none.measuredCount, 0);
  assert.equal(none.direction, null);
});

test("C3: the ★ stands on the best night only, « — » on a night without measure", async () => {
  const { targetQualityView } = await loadJsxModule(
    "components/sessions/night-compare.js",
  );
  const view = targetQualityView(QUALITY_NIGHTS, "fr");
  assert.deepEqual(
    view.rows.filter((row) => row.best).map((row) => row.eveningDate),
    ["2026-10-07"],
  );
  const blank = view.rows.find((row) => row.eveningDate === "2026-09-01");
  assert.equal(blank.fwhm, "—");
  assert.equal(blank.kept, "—");
  assert.equal(blank.best, false);
  // All equal: nobody wins.
  const flat = targetQualityView(
    [NIGHT("2026-09-01", 1, 1, 2.5), NIGHT("2026-09-02", 1, 1, 2.5)],
    "fr",
  );
  assert.equal(flat.hasBest, false);
});

test("C3: the forecast against the lived, the gap in words, a night without snapshot does not count", async () => {
  const { targetWeatherView } = await loadJsxModule(
    "components/sessions/night-compare.js",
  );
  const weather = targetWeatherView(QUALITY_NIGHTS, "fr");
  // Two nights hold both snapshots; the two others are counted aside.
  assert.equal(weather.rows.length, 2);
  assert.equal(weather.withoutSnapshot, 2);
  assert.equal(weather.kind, "more");
  assert.equal(
    plain(weather.headline),
    "En moyenne, 15 points de nuages de plus que prévu",
  );
  assert.equal(weather.pill, "Plus nuageux que prévu");
  assert.equal(weather.sign, "▲");
  assert.deepEqual(
    weather.rows.map((row) => [plain(row.gapText), row.sign]),
    [
      ["5 pts de plus", "▲"],
      ["25 pts de plus", "▲"],
    ],
  );
  const less = targetWeatherView(
    [NIGHT("2026-09-01", 40, 20, 3), NIGHT("2026-09-02", 30, 20, 3)],
    "fr",
  );
  assert.equal(less.kind, "less");
  assert.equal(less.sign, "▼");
  assert.match(plain(less.headline), /15 points de nuages de moins que prévu/);
  assert.equal(less.rows[0].gapText, "20 pts de moins");
  const same = targetWeatherView(
    [NIGHT("2026-09-01", 20, 20, 3), NIGHT("2026-09-02", 30, 30, 3)],
    "fr",
  );
  assert.equal(same.kind, "same");
  assert.equal(same.rows[0].gapText, "Comme prévu");
  const one = targetWeatherView([NIGHT("2026-10-07", 20, 45, 2.5)], "fr");
  assert.equal(one.single, true);
  assert.match(plain(one.headline), /^20 % prévus, 45 % vécus$/);
  assert.match(plain(one.pill), /^25 pts de plus que prévu$/);
  const nothing = targetWeatherView([NIGHT("2026-09-01", null, null)], "fr");
  assert.equal(nothing.headline, null);
  assert.equal(nothing.withoutSnapshot, 1);
});

const render = async (body, locale = "fr", extensions = []) => {
  const { TargetNightsView } = await loadJsxModule(
    "components/sessions/TargetNights.js",
  );
  const { registerAccountExtension } =
    await import("portal/account/extensions.js");
  for (const [point, component] of extensions)
    registerAccountExtension(point, component);
  return plain(
    renderToStaticMarkup(createElement(TargetNightsView, { locale, body })),
  );
};
const bodyOf = (nights, extra = {}) => ({
  targetId: "m31",
  label: "M 31",
  truncated: false,
  held: { multiNight: 0 },
  nights,
  ...extra,
});

test("C3: the cards draw the big figure, the direction in words, the curve, the table with the ★, the two bars", async () => {
  const html = await render(
    bodyOf([
      NIGHT("2026-09-01", null, null, 3.1),
      ...QUALITY_NIGHTS.slice(0, 2),
    ]),
  );
  assert.match(html, /Qualité nuit après nuit/);
  assert.match(html, /3,1 → 2,5 px/);
  // The sense in words and in a sign, never in colour alone.
  assert.match(html, /▼<\/span> Mieux : étoiles plus fines/);
  assert.match(
    html,
    /aria-label="FWHM médiane, de 3,1 à 2,5 pixels, Mieux : étoiles plus fines"/,
  );
  assert.match(html, /data-testid="target-nights-curve"/);
  assert.match(html, /role="img" aria-label="Courbe de la FWHM médiane/);
  assert.match(html, /Un point par nuit mesurée/);
  // The table: each row opens its night, the best one carries the ★.
  assert.match(html, /href="\/fr\/sessions\/s-2026-09-26"/);
  assert.match(html, /data-best="true"><span aria-hidden="true">★ <\/span>2,5/);
  assert.equal((html.match(/data-best="true"/g) ?? []).length, 1);
  assert.match(html, /★ meilleure nuit\./);
  assert.match(html, /Ouvrir la nuit du/);
  // « Prévu contre vécu »: two bars per night, empty then full, and the gap in words.
  assert.match(html, /Prévu contre vécu/);
  assert.match(html, /En moyenne, 15 points de nuages de plus que prévu/);
  assert.match(html, /Plus nuageux que prévu/);
  assert.match(html, /is-forecast/);
  assert.match(html, /is-lived/);
  assert.match(html, /Barre vide : prévu\. Barre pleine : vécu\./);
  assert.match(html, /aria-label="[^"]*prévu 10 %, vécu 15 %, 5 pts de plus"/);
  assert.match(html, /Nuits sans météo gardée, non comptées : 1/);
  // The note about the weather stands at the end of its own card.
  assert.ok(html.indexOf("non comptées : 1") > html.indexOf("Barre vide"));
});

test("C3: the curve goes DOWN with the figure: the smallest FWHM is the lowest point", async () => {
  const html = await render(
    bodyOf([
      NIGHT("2026-09-01", null, null, 3.1),
      NIGHT("2026-09-26", null, null, 2.9),
      NIGHT("2026-10-07", null, null, 2.5),
    ]),
  );
  const dots = [...html.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map(
    (match) => ({ x: Number(match[1]), y: Number(match[2]) }),
  );
  assert.equal(dots.length, 3);
  // In an SVG y grows downward: a larger y is lower on the screen. The first
  // night (3,1 px) is the highest point, the last (2,5 px) the lowest.
  assert.ok(
    dots[0].y < dots[1].y && dots[1].y < dots[2].y,
    JSON.stringify(dots),
  );
  assert.ok(dots[0].x < dots[2].x);
  // And the other way round when the stars get worse.
  const worse = await render(
    bodyOf([
      NIGHT("2026-09-01", null, null, 2.5),
      NIGHT("2026-10-07", null, null, 3.1),
    ]),
  );
  const ys = [...worse.matchAll(/<circle cx="[\d.]+" cy="([\d.]+)"/g)].map(
    (m) => Number(m[1]),
  );
  assert.ok(ys[0] > ys[1], "worse: the last, larger FWHM is the highest point");
});

test("C3: one night draws the figure without arrow, curve or ★", async () => {
  const html = await render(bodyOf([NIGHT("2026-10-07", 20, 45, 2.5)]));
  assert.match(html, /2,5 px/);
  assert.doesNotMatch(html, /→ 2,5/);
  assert.doesNotMatch(html, /target-nights-direction/);
  assert.doesNotMatch(html, /target-nights-curve/);
  assert.doesNotMatch(html, /data-best/);
  assert.match(html, /Une seule nuit mesurée/);
  assert.match(html, /Pas de ★ avec une seule nuit/);
  assert.match(html, /20 % prévus, 45 % vécus/);
  assert.match(html, /25 pts de plus que prévu/);
});

test("C3: no measure and no weather say it in a sentence, not in a table of « — »", async () => {
  const html = await render(
    bodyOf([NIGHT("2026-09-01", null, null), NIGHT("2026-09-02", null, null)]),
  );
  assert.match(html, /Aucune mesure sur ces nuits\./);
  assert.match(html, /Astro Sync/);
  assert.match(html, /Aucune nuit n’a gardé la météo\./);
  assert.match(html, /rien à comparer au vécu/);
  assert.match(html, /Nuits sans météo gardée, non comptées : 2/);
  assert.doesNotMatch(html, /target-nights-quality/);
  assert.doesNotMatch(html, /—/);
});

test("C3: the note of the multi-night plan is a card of its own, the offers only where the host registers them", async () => {
  const open = await render(
    bodyOf([NIGHT("2026-10-07", 20, 45, 2.5)], { held: { multiNight: 2 } }),
  );
  assert.match(open, /<section class="journal-stat-lock target-nights-held"/);
  assert.match(
    open,
    /Nuits d’un plan multi-nuits non comptées : 2\. La Planification avancée les ouvre\./,
  );
  // An open server sells nothing: no pastille, no link to offers.
  assert.doesNotMatch(open, /Voir les offres|advanced-chip/);
  const hosted = await render(
    bodyOf([NIGHT("2026-10-07", 20, 45, 2.5)], { held: { multiNight: 1 } }),
    "fr",
    [
      [
        "journal.planningOffers",
        ({ part }) =>
          createElement(
            part === "chip" ? "span" : "a",
            { "data-part": part },
            part === "chip" ? "Planification avancée" : "Voir les offres",
          ),
      ],
    ],
  );
  assert.match(
    hosted,
    /data-part="chip">Planification avancée<[^]*La Planification avancée les ouvre[^]*data-part="link">Voir les offres</,
  );
  const free = await render(bodyOf([NIGHT("2026-10-07", 20, 45, 2.5)]));
  assert.doesNotMatch(free, /target-nights-held/);
});

test("C2/C3: the new texts exist in the ten languages", () => {
  const keys = Object.keys(messages.en).filter((key) =>
    /^(compare|targetNights|exportCsvHint)/.test(key),
  );
  assert.ok(keys.length >= 60);
  everyLanguage(keys);
  // Tutoiement in German, Spanish and Italian, vouvoiement elsewhere.
  assert.match(messages.de.compareHint, /Wähle/);
  assert.match(messages.es.compareHint, /Elige/);
  assert.match(messages.it.compareHint, /Scegli/);
  assert.match(messages.fr.compareHint, /Choisissez/);
});
