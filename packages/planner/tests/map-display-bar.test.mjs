// The sky map's bar with its names: every cell says what it is and what state
// it is in, the two switches of the sky itself (the names of the stars, the Sun,
// the Moon and the planets), what this device keeps of them, the first click on
// the map that only folds the bar, and the keyboard.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import {
  constellationModes,
  defaultMapDisplay,
  mapDisplayStorageKey,
  readMapDisplay,
  writeMapDisplay,
} from "../src/map-display-settings.js";

await registerJsx();
const { PlannerNightSkyMap } =
  await import("planner/components/PlannerNightSkyMap.js");

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const source = read("../src/components/PlannerNightSkyMap.js");
const dist = read("../dist/components/PlannerNightSkyMap.js");
const css = read("../../portal-app/styles/portal.css");

const memoryStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    values,
  };
};

const render = (locale) =>
  renderToStaticMarkup(
    createElement(PlannerNightSkyMap, {
      locale,
      cards: [],
      location: { latitude: 44.5, longitude: 6.5, timeZone: "Europe/Paris" },
      night: null,
      field: null,
    }),
  );

const between = (text, from, to) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `${from} is in the file`);
  const end = text.indexOf(to, start);
  assert.ok(end > start, `${to} follows ${from}`);
  return text.slice(start, end);
};

// What the mobile application writes for the same cells, word for word.
const words = {
  fr: {
    constellations: "Constellations",
    starNames: "Noms d’étoiles",
    targets: "Cibles",
    solarSystem: "Soleil, Lune, planètes",
    brightness: "Luminosité du ciel",
    coordinates: "Coordonnées",
    resetZoom: "Zoom par défaut",
    fold: "Replier",
    shown: "Affichés",
    lines: "Traits",
    labeled: "Étiquettes",
  },
  en: {
    constellations: "Constellations",
    starNames: "Star names",
    targets: "Targets",
    solarSystem: "Sun, Moon, planets",
    brightness: "Sky brightness",
    coordinates: "Coordinates",
    resetZoom: "Default zoom",
    fold: "Fold",
    shown: "Shown",
    lines: "Lines",
    labeled: "Labels",
  },
  de: {
    constellations: "Sternbilder",
    starNames: "Sternnamen",
    targets: "Ziele",
    solarSystem: "Sonne, Mond, Planeten",
    brightness: "Himmelshelligkeit",
    coordinates: "Koordinaten",
    resetZoom: "Standardzoom",
    fold: "Einklappen",
    shown: "Angezeigt",
    lines: "Linien",
    labeled: "Beschriftungen",
  },
  es: {
    constellations: "Constelaciones",
    starNames: "Nombres de estrellas",
    targets: "Objetivos",
    solarSystem: "Sol, Luna, planetas",
    brightness: "Brillo del cielo",
    coordinates: "Coordenadas",
    resetZoom: "Zoom predeterminado",
    fold: "Plegar",
    shown: "Visibles",
    lines: "Líneas",
    labeled: "Etiquetas",
  },
  it: {
    constellations: "Costellazioni",
    starNames: "Nomi delle stelle",
    targets: "Obiettivi",
    solarSystem: "Sole, Luna, pianeti",
    brightness: "Luminosità del cielo",
    coordinates: "Coordinate",
    resetZoom: "Zoom predefinito",
    fold: "Chiudi",
    shown: "Visibili",
    lines: "Linee",
    labeled: "Etichette",
  },
  "pt-BR": {
    constellations: "Constelações",
    starNames: "Nomes das estrelas",
    targets: "Alvos",
    solarSystem: "Sol, Lua, planetas",
    brightness: "Brilho do céu",
    coordinates: "Coordenadas",
    resetZoom: "Zoom padrão",
    fold: "Recolher",
    shown: "Exibidos",
    lines: "Linhas",
    labeled: "Rótulos",
  },
  ja: {
    constellations: "星座",
    starNames: "恒星名",
    targets: "ターゲット",
    solarSystem: "太陽・月・惑星",
    brightness: "空の明るさ",
    coordinates: "座標",
    resetZoom: "標準ズーム",
    fold: "閉じる",
    shown: "表示",
    lines: "線",
    labeled: "ラベル",
  },
  ru: {
    constellations: "Созвездия",
    starNames: "Названия звёзд",
    targets: "Цели",
    solarSystem: "Солнце, Луна, планеты",
    brightness: "Яркость неба",
    coordinates: "Координаты",
    resetZoom: "Масштаб по умолчанию",
    fold: "Свернуть",
    shown: "Показаны",
    lines: "Линии",
    labeled: "Подписи",
  },
  "zh-Hans": {
    constellations: "星座",
    starNames: "恒星名称",
    targets: "目标",
    solarSystem: "太阳、月球、行星",
    brightness: "天空亮度",
    coordinates: "坐标",
    resetZoom: "默认缩放",
    fold: "收起",
    shown: "已显示",
    lines: "连线",
    labeled: "标签",
  },
  "zh-Hant": {
    constellations: "星座",
    starNames: "恆星名稱",
    targets: "目標",
    solarSystem: "太陽、月球、行星",
    brightness: "天空亮度",
    coordinates: "座標",
    resetZoom: "預設縮放",
    fold: "收起",
    shown: "已顯示",
    lines: "連線",
    labeled: "標籤",
  },
};

test("nothing is kept until the person chooses, and the defaults show the whole sky", () => {
  const storage = memoryStorage();
  assert.deepEqual(readMapDisplay(storage), defaultMapDisplay);
  assert.deepEqual(defaultMapDisplay, {
    constellations: "lines",
    starNames: true,
    solarSystem: true,
  });
  assert.equal(storage.values.size, 0);
});

test("a choice is kept in this browser and the others stay as they were", () => {
  const storage = memoryStorage();
  assert.equal(writeMapDisplay({ starNames: false }, storage), true);
  assert.equal(writeMapDisplay({ constellations: "art" }, storage), true);
  assert.deepEqual(readMapDisplay(storage), {
    constellations: "art",
    starNames: false,
    solarSystem: true,
  });
  assert.equal(writeMapDisplay({ solarSystem: false }, storage), true);
  assert.deepEqual(readMapDisplay(storage), {
    constellations: "art",
    starNames: false,
    solarSystem: false,
  });
  // One key, in this browser: the portal has no call that could send it.
  assert.deepEqual([...storage.values.keys()], [mapDisplayStorageKey]);
});

test("a stored value that makes no sense falls back to its default alone", () => {
  const stored = JSON.stringify({
    constellations: "everything",
    starNames: false,
    solarSystem: "yes",
  });
  assert.deepEqual(
    readMapDisplay(memoryStorage({ [mapDisplayStorageKey]: stored })),
    { constellations: "lines", starNames: false, solarSystem: true },
  );
  for (const raw of ["not json", "null", "[]", '"text"', "42"])
    assert.deepEqual(
      readMapDisplay(memoryStorage({ [mapDisplayStorageKey]: raw })),
      defaultMapDisplay,
    );
  assert.deepEqual(constellationModes, ["off", "lines", "art"]);
});

test("a storage that refuses leaves the map working with its defaults", () => {
  const refusing = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  };
  assert.deepEqual(readMapDisplay(refusing), defaultMapDisplay);
  assert.equal(writeMapDisplay({ starNames: false }, refusing), false);
  assert.deepEqual(readMapDisplay(null), defaultMapDisplay);
});

test("a change that is not a setting is not kept", () => {
  const storage = memoryStorage();
  writeMapDisplay({ constellations: "everything", starNames: "no" }, storage);
  assert.deepEqual(readMapDisplay(storage), defaultMapDisplay);
});

for (const [locale, word] of Object.entries(words)) {
  test(`${locale}: every cell of the bar carries its name and its state, as on the phone`, () => {
    const markup = render(locale);
    const bar = between(
      markup,
      'class="planner-night-map-controls',
      "planner-night-map-overlays",
    );
    for (const key of [
      "constellations",
      "starNames",
      "targets",
      "solarSystem",
      "brightness",
      "coordinates",
      "resetZoom",
      "fold",
      "shown",
      "lines",
      "labeled",
    ])
      assert.ok(bar.includes(word[key]), `${locale}: « ${word[key]} »`);
    // The two cells of the sky itself are on at the start, and their reading
    // names the cell and the state.
    const starNames = between(bar, "is-star-names-toggle", "</button>");
    assert.match(starNames, /is-active/);
    assert.match(starNames, new RegExp(`aria-label="[^"]*${word.starNames}`));
    const solarSystem = between(bar, "is-solar-system-toggle", "</button>");
    assert.match(solarSystem, /is-active/);
    assert.match(
      solarSystem,
      new RegExp(`aria-label="[^"]*${word.solarSystem}`),
    );
  });
}

test("the order of the nine rows is the validated one", () => {
  const bar = between(
    render("fr"),
    'class="planner-night-map-controls',
    "planner-night-map-overlays",
  );
  const order = [
    "planner-night-map-zoom-row",
    "is-constellation-toggle",
    "is-star-names-toggle",
    "is-marker-toggle",
    "is-solar-system-toggle",
    "is-bortle",
    "is-coordinates",
    "is-reset",
    "planner-night-map-controls-handle",
  ].map((marker) => bar.indexOf(marker));
  assert.ok(order.every((index) => index >= 0));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
});

test("the bar and its rows are named for assistive technology", () => {
  const bar = between(
    render("fr"),
    'class="planner-night-map-controls',
    "planner-night-map-overlays",
  );
  assert.match(
    bar,
    /role="group"[^>]*aria-label="Contrôles de la carte du ciel"/,
  );
  // Every cell is a real button, reachable with the keyboard.
  assert.ok(!/<div[^>]*(?:role="button"|onclick)/i.test(bar));
  assert.match(bar, /<button[^>]*type="button"/);
  assert.match(
    bar,
    /aria-label="Noms d’étoiles, Affichés"/,
    "the cell reads its name and its state",
  );
  assert.match(bar, /aria-label="Soleil, Lune, planètes, Affichés"/);
  // What a click does is the tooltip, which the description reads.
  assert.match(bar, /title="Noms d’étoiles affichés, les masquer"/);
  assert.match(bar, /aria-label="Constellations, Traits"/);
  assert.match(bar, /aria-label="Cibles, Étiquettes"/);
  assert.match(bar, /aria-label="Coordonnées, Masquées"/);
});

test("the new words follow the writing rules: no semicolon, no long dash", () => {
  const start = source.indexOf("const copy = {");
  const block = source.slice(start, source.indexOf("\n};\n", start));
  const keys =
    /^ {4}(foldBar|cell\w+|constellations(?:Hidden|Lines|Art)|starNames\w*|targets(?:Labeled|Markers|Hidden)|solarSystem\w*|coordinates(?:Shown|Hidden)): (.*)$/gm;
  let found = 0;
  for (const [, key, value] of block.matchAll(keys)) {
    found += 1;
    assert.ok(!/[;\u2014]/u.test(value), `${key}: ${value}`);
  }
  // Ten languages, twenty-four new keys each.
  assert.equal(found, 240);
});

test("the first click on the map only folds the open bar", () => {
  for (const [name, text] of [
    ["src", source],
    ["dist", dist],
  ]) {
    const select = between(
      text,
      "const selectAtPoint = (point, fallbackTargetId) => {",
      "const found = markerCandidatesAt(point);",
    );
    assert.match(select, /controlsExpandedRef\.current/, name);
    assert.match(
      select,
      /collapseControls\(\);\s*return;/,
      `${name}: it folds and goes no further`,
    );
    // A click on a ring, a click on the bare sky and a tap all end in this one
    // function; a keyboard activation does not, and a drag never gets there.
    assert.match(text, /selectAtPoint\(event, target\.id\)/, name);
    assert.match(text, /selectAtPoint\(event, null\)/, name);
    assert.match(text, /selectAtPointRef\.current\?\.\(touch\)/, name);
    const click = between(
      text,
      "const handleCanvasClick = (event) => {",
      "selectAtPoint(event, null);",
    );
    assert.match(
      click,
      /if \(moved > 8\)\s*return;/,
      `${name}: a drag is no click`,
    );
  }
});

test("Escape folds the bar from any cell and hands the focus to its handle", () => {
  for (const [name, text] of [
    ["src", source],
    ["dist", dist],
  ]) {
    const handler = between(
      text,
      "const foldControlsOnEscape = (event) => {",
      "const toggleControls",
    );
    assert.match(handler, /event\.key !== "Escape"/, name);
    assert.match(
      handler,
      /bortleMenuOpenRef\.current/,
      `${name}: the list first`,
    );
    assert.match(handler, /event\.preventDefault\(\)/, name);
    assert.match(handler, /event\.stopPropagation\(\)/, name);
    assert.match(handler, /collapseControls\(\)/, name);
    assert.match(handler, /controlsHandleRef\.current\?\.focus\(\)/, name);
    assert.match(text, /onKeyDown=\{foldControlsOnEscape\}/, name);
    // Focusing the handle must not reopen the bar it just folded.
    assert.match(text, /onFocusCapture=\{revealControlsUnlessHandle\}/, name);
  }
});

test("the two switches reach the engine, at the start and when the person touches them", () => {
  assert.match(source, /core\.stars\.hints_visible = skyBodies\.starNames/);
  assert.match(source, /core\.planets\.visible = skyBodies\.solarSystem/);
  assert.match(source, /stel\.core\.stars\.hints_visible = next/);
  assert.match(source, /stel\.core\.planets\.visible = next/);
  // The streamed sky data must not undo them.
  assert.match(
    between(source, "function keepConstellationLayersEnabled(", "// A Bortle"),
    /hints_visible = skyBodiesRef\.current\.starNames[\s\S]*planets\.visible = skyBodiesRef\.current\.solarSystem/,
  );
  // Each choice is kept for this device, and only the three settings are.
  assert.match(source, /writeMapDisplay\(\{ starNames: next \}\)/);
  assert.match(source, /writeMapDisplay\(\{ solarSystem: next \}\)/);
  assert.match(source, /writeMapDisplay\(\{ constellations: next \}\)/);
  assert.match(source, /useState\(readMapDisplay\)/);
});

test("the bar is 182 px wide by 39 px rows, 174 by 36 on a narrow screen, and the legend leaves the sky there", () => {
  assert.match(
    css,
    /\.planner-night-map-controls\.is-expanded \{\n  width: 11\.4rem;/,
  );
  assert.match(css, /--planner-map-row-height: 2\.45rem;/);
  const narrow = between(
    css,
    "@media (max-width: 760px) {\n  main {",
    "@media (max-width: 480px)",
  );
  assert.match(narrow, /--planner-map-row-height: 2\.25rem;/);
  assert.match(
    narrow,
    /\.planner-night-map-controls\.is-expanded \{\n    width: 10\.9rem;/,
  );
  assert.match(narrow, /\.planner-night-map-legend \{\n    position: static;/);
  // The bar keeps the fold and the handle of before.
  assert.match(
    css,
    /\.planner-night-map-controls-group \{[^}]*max-height: 28rem/,
  );
  assert.match(css, /background: #07120df7/);
});

test("a cell name that is too long for the bar wraps instead of running out of it, in every language", () => {
  const row = between(css, ".planner-night-map-row {", "}");
  assert.match(row, /min-height: var\(--planner-map-row-height\)/);
  assert.doesNotMatch(row, /\n  height:/);
  for (const name of [
    ".planner-night-map-row-name",
    ".planner-night-map-row-state",
  ]) {
    const rule = between(css, `${name} {`, "}");
    assert.doesNotMatch(rule, /white-space: nowrap/, name);
    assert.match(rule, /overflow-wrap: anywhere/, name);
  }
  assert.match(
    between(css, ".planner-night-map-bortle {", "}"),
    /min-height: var\(--planner-map-row-height\)/,
  );
});

test("the date of the date picker has the weight of the place field, not the browser's bolder one", () => {
  assert.match(
    css,
    /\.planner-date-picker > button strong \{[^}]*font-weight: 650/,
  );
});
