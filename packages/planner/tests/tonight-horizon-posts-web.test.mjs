// Tonight on the web: the suggestions of « Ce
// soir » carry the posts of the place they are seen from when some of them
// only see it (`visibleFrom`), the row writes « Visible depuis Jardin
// seulement », the line under « À voir ce soir » « Maison · 2 horizons ·
// combinés » — the phone's texts, in every shipped language. A place of one
// horizon: nothing new.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { shippedLocales } from "astro-contracts/locales";
import { message } from "portal/i18n.js";
import { placeHorizonDefaultName } from "portal/planner/horizon-mask.js";
import {
  tonightCombinedHorizonsLine,
  tonightSuggestions,
  tonightVisibleOnlyFromLine,
} from "../src/tonight-suggestions.js";
import { at, base, candidate } from "./helpers/suggestion-cases.mjs";

const mask = (altitude) => ({
  enabled: true,
  points: Array.from({ length: 36 }, (_, index) => ({
    azimuth: index * 10,
    altitude: altitude(index * 10),
  })),
});
// The balcony sees nothing west of south (a wall up to 50°); the garden
// sees low everywhere.
const balcony = {
  id: "balcony",
  name: "Balcon",
  mask: mask((az) => (az >= 200 && az <= 340 ? 50 : 10)),
};
const garden = { id: "garden", name: "Jardin", mask: mask(() => 15) };
const place = (horizons) => ({
  id: "maison",
  name: "Maison",
  latitude: 45,
  longitude: -30,
  horizons,
});

// Every candidate in the south, high; the first one low in the west.
const west = (entry) => ({
  ...entry,
  card: {
    ...entry.card,
    series: entry.card.series.map((point) => ({
      ...point,
      altitude: 30,
      azimuth: 280,
    })),
  },
});
const south = (entry) => ({
  ...entry,
  card: {
    ...entry.card,
    series: entry.card.series.map((point) => ({ ...point, azimuth: 180 })),
  },
});
const candidates = base.candidates.map((entry, index) =>
  index === 0 ? west(entry) : south(entry),
);
const options = (horizons) => ({
  ...base,
  candidates,
  place: place(horizons),
  date: "2026-10-14",
  night: {
    darkStart: base.night.start,
    darkEnd: base.night.end,
    moonSeries: [],
  },
});

test("two horizons: the target behind the balcony's wall is seen from the garden only; the others name no post", () => {
  const proposal = tonightSuggestions(options([balcony, garden]));
  const westRow = proposal.candidates.find(({ id }) => id === "t00");
  assert.ok(westRow, "the west target is suggested (the combined mask)");
  assert.deepEqual(
    westRow.visibleFrom.map(({ id }) => id),
    ["garden"],
  );
  assert.equal(
    tonightVisibleOnlyFromLine("fr", westRow.visibleFrom),
    "Visible depuis Jardin seulement",
  );
  for (const row of proposal.candidates)
    if (row.id !== "t00") assert.equal(row.visibleFrom, null, row.id);
  assert.equal(
    tonightCombinedHorizonsLine("fr", place([balcony, garden])),
    "Maison · 2 horizons · combinés",
  );
});

test("one horizon, or a plan's copy: no post named, no line", () => {
  for (const one of [
    place([balcony]),
    {
      ...place(undefined),
      horizon: { id: "garden", name: "Jardin" },
      horizonMask: garden.mask,
    },
  ]) {
    const proposal = tonightSuggestions({ ...options([]), place: one });
    for (const row of proposal.candidates) assert.equal(row.visibleFrom, null);
    assert.equal(tonightCombinedHorizonsLine("fr", one), null);
  }
});

test("the neutral « Horizon » is translated, the stored names are not; several posts in the place's order", () => {
  assert.equal(
    tonightVisibleOnlyFromLine("de", [
      { id: "a", name: placeHorizonDefaultName },
    ]),
    "Nur von Horizont aus sichtbar",
  );
  assert.equal(
    tonightVisibleOnlyFromLine("fr", [
      { id: "a", name: "Jardin" },
      { id: "b", name: "Toit" },
    ]),
    "Visible depuis Jardin, Toit seulement",
  );
  assert.equal(
    tonightVisibleOnlyFromLine("ja", [
      { id: "a", name: "庭" },
      { id: "b", name: "屋根" },
    ]),
    "庭、屋根からのみ見えます",
  );
  assert.equal(tonightVisibleOnlyFromLine("fr", null), null);
  assert.equal(tonightVisibleOnlyFromLine("fr", []), null);
});

test("Russian counts its horizons (2 to 4, 5 and 6)", () => {
  const posts = (count) =>
    Array.from({ length: count }, (_, index) => ({
      ...garden,
      id: `post-${index}`,
      name: `Пост ${index + 1}`,
    }));
  assert.equal(
    tonightCombinedHorizonsLine("ru", place(posts(3))),
    "Maison · 3 горизонта · объединены",
  );
  assert.equal(
    tonightCombinedHorizonsLine("ru", place(posts(5))),
    "Maison · 5 горизонтов · объединены",
  );
});

test("the texts exist in every shipped language, with their placeholders", () => {
  for (const locale of shippedLocales()) {
    assert.match(message(locale, "tonightVisibleOnlyFrom"), /\{posts\}/);
    for (const key of [
      "tonightCombinedHorizonsFew",
      "tonightCombinedHorizonsMany",
      "tonightCombinedHorizonsOther",
    ]) {
      assert.match(message(locale, key), /\{place\}/, `${locale} ${key}`);
      assert.match(message(locale, key), /\{count\}/, `${locale} ${key}`);
    }
    assert.ok(message(locale, "tonightHorizonDefaultName"));
    assert.notEqual(
      tonightCombinedHorizonsLine(locale, place([balcony, garden])),
      null,
    );
  }
});

test("the page writes both lines from these helpers", () => {
  const source = readFileSync(
    new URL("../src/components/TonightPage.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /data-testid="tonight-combined-horizons"/);
  assert.match(source, /tonightCombinedHorizonsLine\(locale, place\)/);
  assert.match(
    source,
    /data-testid=\{`tonight-visible-from-\$\{candidate\.id\}`\}/,
  );
  assert.match(source, /candidate\.visibleFrom/);
});

// The window the rule reads is the suggestion's own.
test("a post that sees the target only outside its window is not named", () => {
  const only = candidate("solo", { from: 0, to: 720 });
  only.card.series = [
    { time: at(0), altitude: 30, azimuth: 280 },
    { time: at(360), altitude: 60, azimuth: 180 },
  ];
  const proposal = tonightSuggestions({
    ...options([balcony, garden]),
    candidates: [only],
  });
  const row = proposal.candidates[0];
  assert.ok(row);
  assert.ok(row.windowStart);
  // The engine's best window: when it holds the west sample, the garden
  // alone sees the target there; otherwise both see it in the south.
  const holdsWest =
    Date.parse(row.windowStart) <= Date.parse(at(0)) &&
    Date.parse(row.windowEnd) >= Date.parse(at(0));
  const holdsSouth =
    Date.parse(row.windowStart) <= Date.parse(at(360)) &&
    Date.parse(row.windowEnd) >= Date.parse(at(360));
  assert.equal(row.visibleFrom === null, holdsSouth || !holdsWest);
});
