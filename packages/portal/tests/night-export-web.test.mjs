import assert from "node:assert/strict";
import test from "node:test";
import {
  exportFrames,
  nightExportHtml,
  nightExportModel,
  nightExportText,
  nightFramesCsv,
  weatherOfEvents,
} from "../src/components/sessions/night-export.js";

const report = {
  quality: [
    {
      timestampUtc: "2026-10-04T20:05:00Z",
      exposureSeconds: 180,
      filter: "L",
      gain: 100,
      sensorTempC: -10.1,
      fwhmPixels: 2.6,
      rmsTotalArcsec: 0.9,
    },
    {
      timestampUtc: "2026-10-04T20:00:00Z",
      exposureSeconds: 180,
      filter: 'Hα, "fort"',
      rejected: true,
      rejectReason: "clouds",
    },
    { timestampUtc: "not a date" },
  ],
};

const cards = [
  {
    label: "M 31",
    state: "planned",
    plannedSeconds: 7200,
    acquiredSeconds: 5400,
    frameCount: 30,
    filter: "L",
  },
  { label: "M 45", state: "removed" },
];

const base = {
  dateText: "4 octobre 2026",
  placeName: "Col des Mélèzes",
  equipment: "Lunette 80 mm",
  cards,
  reports: [
    {
      kind: "sky",
      at: 1,
      payload: {
        sky: "clear",
        seeing: 3,
        transparency: 4,
        wind: "light",
        dew: true,
      },
    },
  ],
  note: "Rosée après minuit",
  targets: [
    { targetId: "m31", redo: true, redoReason: "Cadrage", state: "done" },
  ],
  frames: exportFrames(report),
  incidents: ["1 incident"],
  usefulSeconds: 5400,
};

test("the frames are read in time order, a figure the report lacks stays empty", () => {
  const frames = exportFrames(report);
  assert.deepEqual(
    frames.map((frame) => [frame.pose, frame.kept, frame.fwhmPixels]),
    [
      [1, false, null],
      [2, true, 2.6],
    ],
  );
  const csv = nightFramesCsv(frames);
  const lines = csv.replace("﻿", "").trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^pose,timestamp_utc,target,filter,exposure_s/);
  // Quoted, not read as a formula, the missing figures empty and no zero.
  assert.ok(lines[1].includes('"Hα, ""fort"""'));
  assert.ok(lines[1].endsWith(",false,clouds,,,"));
  assert.ok(
    lines[2].startsWith(
      "2,2026-10-04T20:05:00.000Z,,L,180,100,-10.1,true,,2.6,,0.9",
    ),
  );
  assert.equal(nightFramesCsv([]).startsWith("﻿"), true);
});

test("the notebook says the night, the place as typed, no coordinate", () => {
  const model = nightExportModel({ locale: "fr", ...base });
  const text = nightExportText(model);
  assert.match(text, /Carnet de la nuit du 4 octobre 2026/);
  assert.match(text, /Lieu\s?: Col des Mélèzes/);
  assert.match(text, /M\s31\s?:\sprévu 2\sh, fait 1\sh\s30/);
  assert.match(text, /Poses\s?: 30/);
  assert.match(text, /Transparence 4 sur 5/);
  assert.match(text, /Seeing 3 sur 5/);
  assert.match(text, /Poses gardées\s?: 1 sur 2/);
  assert.match(text, /Rosée après minuit/);
  assert.match(text, /à refaire/);
  assert.doesNotMatch(text, /M 45/);
  assert.doesNotMatch(text, /\d+[.,]\d{3,}\s*°|latitude|longitude/i);
});

test("the printable page is black on white, escaped and carries its language", () => {
  const model = nightExportModel({
    locale: "en",
    ...base,
    placeName: "<b>Home</b>",
  });
  const html = nightExportHtml(model);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /color:#000/);
  assert.match(html, /&lt;b&gt;Home&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<script/);
});

test("the weather of the session is told when it holds it, else nothing", () => {
  const events = [
    {
      type: "weather_snapshot",
      payload: {
        kind: "lived",
        hourly: {
          time: [1, 2],
          cloud_cover: [20, 40],
          temperature_2m: [4.2, 9.8],
          wind_speed_10m: [5, 12],
        },
      },
    },
  ];
  const weather = weatherOfEvents(events);
  assert.equal(weather.forecast, null);
  const text = nightExportText(
    nightExportModel({ locale: "fr", ...base, weather }),
  );
  assert.match(text, /Météo vécue/);
  assert.match(text, /Nuages\s?: 30 % en moyenne/);
  assert.doesNotMatch(text, /Météo prévue/);
  assert.doesNotMatch(
    nightExportText(nightExportModel({ locale: "fr", ...base })),
    /Météo/,
  );
});

test("the notebook exists in the ten languages", () => {
  const seen = new Set();
  for (const locale of [
    "fr",
    "en",
    "de",
    "es",
    "it",
    "ja",
    "pt-BR",
    "ru",
    "zh-Hans",
    "zh-Hant",
  ]) {
    const text = nightExportText(nightExportModel({ locale, ...base }));
    assert.doesNotMatch(text, /\{[a-z]+\}/, locale);
    assert.doesNotMatch(text, /undefined/, locale);
    seen.add(text.split("\n")[0]);
  }
  assert.equal(seen.size, 10);
});

test("the printable notebook is set out: figures, a table of the targets with its column titles, conditions as label and value, a footer with the page number", () => {
  const model = nightExportModel({
    locale: "fr",
    ...base,
    skyLine: "Ciel dégagé puis voilé vers 00:40",
    images: [{ src: "data:image/png;base64,AAAA", caption: "Le montage" }],
  });
  const html = nightExportHtml(model);
  // The place under the title, then the band of figures, the band of photos,
  // the targets, the conditions, « À refaire », the notes.
  const order = [
    "<h1>",
    "Col des Mélèzes · Lunette 80 mm",
    'class="stats"',
    "Photos de la nuit",
    "<h2>Cibles</h2>",
    "<h2>Conditions vécues</h2>",
    "<h2>À refaire</h2>",
    "<h2>Note de la nuit</h2>",
  ].map((needle) => html.indexOf(needle));
  assert.ok(
    order.every((at, index) => at > (order[index - 1] ?? -1)),
    `order of the blocks: ${order.join(",")}`,
  );
  // Figures: useful time, frames, targets, transparency.
  assert.match(html, /<strong>1\sh\s30<\/strong><span>Temps utile<\/span>/);
  assert.match(html, /<strong>30<\/strong><span>Poses<\/span>/);
  assert.match(html, /<strong>1<\/strong><span>Cibles<\/span>/);
  assert.match(html, /<strong>4 sur 5<\/strong><span>Transparence<\/span>/);
  // A table: its titles in a repeated header, a row per target.
  assert.match(html, /<thead><tr><th>Cible<\/th><th class="n">Prévu<\/th>/);
  assert.match(html, /<th class="n">Fait<\/th><th class="n">Poses<\/th>/);
  assert.match(html, /<td class="first">M 31<\/td>/);
  assert.match(html, /thead\{display:table-header-group\}/);
  assert.match(html, /tr\{break-inside:avoid\}/);
  assert.doesNotMatch(html, /M 45/);
  // Conditions as label and value: the label is not said twice.
  assert.match(html, /<dt>Ciel<\/dt><dd>dégagé puis voilé vers 00:40<\/dd>/);
  assert.match(html, /<dt>Seeing<\/dt><dd>3 sur 5<\/dd>/);
  assert.match(html, /<dt>Vent<\/dt><dd>Faible<\/dd>/);
  assert.match(html, /<dt>Rosée<\/dt><dd>Oui<\/dd>/);
  // « À refaire »: the name in bold, the reason after it.
  assert.match(html, /<strong>m31<\/strong>\s?: Cadrage/);
  // The footer: the name and « Page n sur m ».
  assert.match(
    html,
    /@bottom-right\{content:"Page " counter\(page\) " sur " counter\(pages\)/,
  );
  // Black on white, nothing coloured, no script.
  assert.match(html, /color:#000/);
  assert.doesNotMatch(html, /<script/);
  // The text of the notebook is the same as before: lines, no table.
  const text = nightExportText(model);
  assert.match(text, /M\s31\s?:\sprévu 2\sh, fait 1\sh\s30/);
  assert.doesNotMatch(text, /<|counter\(/);
});

test("the footer of the page says its number in each of the ten languages", async () => {
  const { messages } = await import("../dist/i18n.js");
  for (const locale of Object.keys(messages)) {
    const model = nightExportModel({ locale, ...base });
    const html = nightExportHtml(model);
    assert.match(
      html,
      /@bottom-right\{content:[^}]*counter\(page\)[^}]*counter\(pages\)/,
      locale,
    );
    for (const key of ["exportColDone", "exportPageOf"]) {
      assert.ok(messages[locale][key], `${locale}: ${key}`);
      assert.doesNotMatch(messages[locale][key], /[;—]/, `${locale}: ${key}`);
    }
    assert.match(messages[locale].exportPageOf, /\{page\}.*\{total\}/, locale);
  }
});
