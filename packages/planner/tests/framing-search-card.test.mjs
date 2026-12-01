import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

// PLANCHE-CIBLES-CARTES-01, screen A2, on the web: each result of the framing
// editor's search is a rich card -- the tile, the name and common name,
// « type · constellation », the night of altitude in filigree behind it and a
// dot where the present falls. Synthetic place (45° N), synthetic rows.
await registerJsx();
const { FramingSearchResultRow } =
  await import("planner/components/FramingTargetSearch.js");
const { decodeTargetIndex, framingSearchTarget } =
  await import("planner/framing-target-search.js");
const { framingSearchCurve, framingSearchNowPoint, framingSearchPosition } =
  await import("planner/framing-search-curve.js");

const { message } = await import("portal/i18n.js");

const css = readFileSync(
  new URL("../../portal-app/styles/portal.css", import.meta.url),
  "utf8",
);

const location = { latitude: "45", longitude: "0", timeZone: "Etc/UTC" };
const night = {
  start: "2026-11-25T18:00:00.000Z",
  end: "2026-11-26T05:00:00.000Z",
};
const inside = Date.parse("2026-11-25T23:00:00.000Z");
const outside = Date.parse("2026-11-25T12:00:00.000Z");

const document = {
  total: 4,
  types: [
    ["Galaxie", "Galaxie"],
    ["Lune", "Satellite"],
    ["Planète", "Planète"],
  ],
  constellations: [["Sculpteur", "Sculpteur"]],
  fields: [
    "id",
    "designation",
    "name",
    "ra",
    "dec",
    "sizeArcmin",
    "magnitude",
    "type",
    "constellation",
  ],
  rows: [
    // Rises and sets at 45° N.
    [
      "ngc253",
      "NGC 253",
      "Galaxie du Sculpteur",
      0.79,
      -25.3,
      [28, 6.8],
      7.6,
      0,
      0,
    ],
    // Never rises at 45° N (declination -80).
    ["south", "NGC 1", "Australe", 3, -80, [5], 9, 0, 0],
    ["solar-system-moon", "Lune", null, null, null, [], null, 1, null],
    ["solar-system-jupiter", "Jupiter", null, null, null, [], null, 2, null],
  ],
};
const entries = decodeTargetIndex(document).targets.map((row) => ({
  row,
  target: framingSearchTarget(row, new Date("2026-11-25T21:00:00Z")),
}));
const byId = Object.fromEntries(entries.map((e) => [e.row.id, e]));

function render(id, { withCurve = true, nowMs = inside } = {}) {
  const entry = byId[id];
  const curve = withCurve
    ? framingSearchCurve({ target: entry.target, location, night })
    : null;
  return {
    curve,
    markup: renderToStaticMarkup(
      createElement(FramingSearchResultRow, {
        entry,
        locale: "fr",
        onChoose: () => {},
        query: "",
        curve,
        nowMs,
      }),
    ),
  };
}

test("a result is one rich card: tile, name, type and constellation, curve", () => {
  const { curve, markup } = render("ngc253");
  assert.ok(curve, "a target that rises has a curve");
  assert.match(
    markup,
    /class="object-pictogram-frame planner-framing-search-tile/,
  );
  assert.match(markup, /NGC 253/);
  assert.match(markup, /Galaxie du Sculpteur/);
  assert.match(markup, /Galaxie/);
  assert.match(markup, /Sculpteur/);
  assert.match(
    markup,
    /<svg class="planner-availability"[^>]*aria-hidden="true"/,
  );
  assert.match(markup, /Magnitude/);
});

test("the card stays one single activable element, the curve being decoration", () => {
  const { markup } = render("ngc253");
  assert.equal(markup.match(/<button/g).length, 1);
  assert.equal(markup.match(/<a[\s>]/g), null);
  assert.equal(markup.match(/tabindex/g), null);
  // Nothing inside the button is another control: the tile is a plain span.
  assert.doesNotMatch(markup, /target-photo-open/);
  // Every drawing is hidden from the reader's tree.
  for (const drawing of markup.match(/<svg[^>]*>/g))
    assert.match(drawing, /aria-hidden="true"/);
  assert.match(markup, /planner-framing-search-now-layer" aria-hidden="true"/);
});

test("a target that never rises during the night has no curve", () => {
  const { curve, markup } = render("south");
  assert.equal(curve, null);
  assert.doesNotMatch(markup, /planner-availability/);
  assert.doesNotMatch(markup, /framing-search-now/);
  assert.match(markup, /data-has-curve="false"/);
});

test("without a place or a night the card has no curve and nothing invented", () => {
  const target = byId.ngc253.target;
  assert.equal(framingSearchCurve({ target, location: null, night }), null);
  assert.equal(framingSearchCurve({ target, location, night: null }), null);
  const { markup } = render("ngc253", { withCurve: false });
  assert.doesNotMatch(markup, /planner-availability/);
  assert.match(markup, /NGC 253/);
});

test("the dot of the present is on the curve inside the night only", () => {
  const { curve, markup } = render("ngc253", { nowMs: inside });
  const dot =
    /data-testid="framing-search-now" style="left:([\d.]+)%;top:([\d.]+)%"/.exec(
      markup,
    );
  assert.ok(dot, "a dot while the present is inside the night");
  const expected = framingSearchNowPoint(curve, inside);
  assert.equal(Number(dot[1]), expected.left);
  assert.equal(Number(dot[2]), expected.top);
  // 23:00 is five hours into an eleven-hour night.
  assert.ok(Math.abs(expected.left - (5 / 11) * 100) < 1);
  assert.match(markup, /class="tonight-tile-now"/);
  for (const nowMs of [outside, Date.parse(night.end) + 1, null]) {
    const away = render("ngc253", { nowMs }).markup;
    assert.doesNotMatch(away, /framing-search-now/);
    assert.match(away, /planner-availability/);
  }
});

test("the Moon and a planet have a curve from the ephemeris and their figure as tile", () => {
  for (const id of ["solar-system-moon", "solar-system-jupiter"]) {
    const { curve, markup } = render(id);
    assert.ok(curve, `${id}: its night is computed from the ephemeris`);
    assert.ok(curve.series.some((point) => point.altitude > 0));
    // No invented disc, no sky cutout: the figure of the type.
    assert.doesNotMatch(markup, /<img/);
    assert.match(markup, /data-object-pictogram="(moon|planet)"/);
  }
  assert.match(
    render("solar-system-moon").markup,
    /data-object-pictogram="moon"/,
  );
  assert.match(
    render("solar-system-jupiter").markup,
    /data-object-pictogram="planet"/,
  );
  assert.equal(
    framingSearchCurve({
      target: { id: "solar-system-sun", ephemeris: true },
      location,
      night,
    }),
    null,
  );
});

test("the filigree, the wash and the dot follow the rows of « À voir ce soir »", () => {
  assert.match(
    css,
    /\.planner-framing-search-result\s*{[^}]*isolation:\s*isolate;[^}]*overflow:\s*hidden;/,
  );
  assert.match(
    css,
    /\.planner-framing-search-result::after\s*{[^}]*z-index:\s*-1;[^}]*rgb\(21 25 22 \/ 82%\)/,
  );
  assert.match(
    css,
    /\.planner-framing-search-now-layer\s*{[^}]*inset:\s*0;[^}]*pointer-events:\s*none/,
  );
  // Two lines at most in each zone of text.
  assert.match(css, /-webkit-line-clamp:\s*2/);
  // The dot is the very marker of the tiles of « Cette nuit ».
  assert.match(
    css,
    /\.tonight-tile-now\s*{[^}]*--now-marker:\s*#ff3b30;[^}]*width:\s*12px;/,
  );
});

const positionText = (markup) =>
  /data-testid="framing-search-position">(.*?)<\/span><\/span>/s
    .exec(markup)?.[1]
    ?.replaceAll(/<\/?span[^>]*>/g, " | ");

test("the height and the side of now are written at the card's end", () => {
  const { curve, markup } = render("ngc253", { nowMs: inside });
  const position = framingSearchPosition(curve, inside);
  assert.equal(position.kind, "now");
  assert.ok(position.altitude > 0);
  const text = positionText(markup);
  assert.ok(text, "a position is written");
  assert.ok(text.includes(`${position.altitude}°`));
  assert.ok(
    text.includes(message("fr", `plannerFramingSearchSide${position.side}`)),
  );
  assert.match(markup, /data-has-position="true"/);
});

test("« sous l'horizon » once the target has set, « max N° » for another night", () => {
  const curve = framingSearchCurve({
    target: byId.ngc253.target,
    location,
    night,
  });
  const set = curve.series.find((point) => point.altitude < 0);
  assert.ok(set, "the target is under the horizon for part of the night");
  const below = render("ngc253", { nowMs: Date.parse(set.time) }).markup;
  assert.ok(positionText(below).includes("sous l’horizon"));
  const other = render("ngc253", { nowMs: outside }).markup;
  const highest = Math.round(Math.max(...curve.series.map((p) => p.altitude)));
  assert.ok(positionText(other).includes(`max ${highest}°`));
  assert.doesNotMatch(positionText(other), /au |à l’/);
});

test("nothing is written without a curve, a place or a night", () => {
  assert.equal(positionText(render("south").markup), undefined);
  assert.equal(
    positionText(render("ngc253", { withCurve: false }).markup),
    undefined,
  );
  assert.match(render("south").markup, /data-has-position="false"/);
  assert.equal(framingSearchPosition(null, inside), null);
});

test("the words of the position exist in every language, as the app writes them", () => {
  const keys = [
    "plannerFramingSearchBelowHorizon",
    "plannerFramingSearchHeightSide",
    "plannerFramingSearchMaxAltitude",
    ...["N", "NE", "E", "SE", "S", "SW", "W", "NW"].map(
      (side) => `plannerFramingSearchSide${side}`,
    ),
  ];
  for (const locale of [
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
  ])
    for (const key of keys) {
      const text = message(locale, key);
      assert.ok(text && text !== key, `${locale} ${key}`);
      assert.doesNotMatch(text, /[;—]/, `${locale} ${key}`);
    }
  assert.equal(
    message("fr", "plannerFramingSearchHeightSide")
      .replace("{altitude}", "19")
      .replace("{side}", message("fr", "plannerFramingSearchSideS")),
    "19° · au sud",
  );
  assert.equal(
    message("en", "plannerFramingSearchMaxAltitude"),
    "max {altitude}°",
  );
});

test("every card of a list has the same height, whatever its words", () => {
  const rule = /\.planner-framing-search-result\s*{([^}]*)}/.exec(css)[1];
  assert.match(rule, /\bheight:\s*6\.4rem;/);
  assert.doesNotMatch(rule, /min-height|max-height/);
  const heights = ["ngc253", "south", "solar-system-moon"].map((id) =>
    render(id).markup.match(/<button[^>]*style="/),
  );
  assert.deepEqual(heights, [null, null, null], "no card sets its own height");
});

test("the name takes two lines at most and a line never ends on the separator", () => {
  assert.match(
    css,
    /\.planner-framing-search-text > strong\s*{[^}]*max-height:\s*2\.6em;/,
  );
  assert.match(
    css,
    /\.planner-framing-search-text > span\s*{[^}]*max-height:\s*1\.35em;/,
  );
  assert.match(
    css,
    /\[data-apart="true"\]\s*\.planner-framing-search-separator\s*{\s*display:\s*none/,
  );
  // The constellation is the first to go from the type's line.
  assert.match(
    css,
    /\[data-wrap="false"\]\[data-apart="true"\]\s*\.planner-framing-search-second\s*{\s*visibility:\s*hidden/,
  );
  const { markup } = render("ngc253");
  assert.match(markup, /planner-framing-search-title" data-wrap="true"/);
  assert.match(markup, /planner-framing-search-kind" data-wrap="false"/);
});
