import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { combineHorizonMasks } from "portal/planner/horizon-mask.js";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
globalThis.__createElement = createElement;
const DIALOG = `data:text/javascript,${encodeURIComponent(
  'const h = globalThis.__createElement; export const WebDialog = ({ title, eyebrow, children, footer }) => h("div", { className: "web-dialog-stand-in" }, h("p", null, eyebrow), h("h2", null, title), h("div", { className: "web-dialog-body" }, children), h("footer", null, footer)); export const WebConfirmDialog = () => null;',
)}`;
const EMPTY = "data:text/javascript,export default {};";
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) return { url: EMPTY, shortCircuit: true };
    if (/dialog\/WebDialog\.js$/.test(specifier))
      return { url: DIALOG, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { PlannerHorizonViewer } =
  await import("portal/components/planner/PlannerHorizonViewer.js");
const { PlannerPlaceDetails } =
  await import("portal/components/planner/PlannerPlaceDetails.js");
const { PlannerPlaceDialog } =
  await import("portal/components/planner/PlannerPlaceDialog.js");
const { PlacePickerSheet } =
  await import("planner/components/PlacePickerSheet.js");
const { MyPlaceCard } = await import("planner/components/PlacesView.js");
const { PlaceSuggestedDetail } =
  await import("planner/components/PlaceSuggestedDetail.js");
const { placeHorizonTag } = await import("planner/places-rules.js");

const { horizonOldLine, horizonSurveyLine } =
  await import("planner/places-copy.js");

// HORIZON-PROVENANCE-01, the portal's side: the same line as the phone (where
// a horizon comes from, its panels, its sure sectors), the same states, in the
// ten catalogues; it displays, it never surveys. Synthetic places.
const textOf = (markup) =>
  markup
    .replace(/<[^>]+>/g, "\u0001")
    .replace(/\u0001+/g, " ")
    .replace(/&#x27;/g, "’")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const chips = (markup) =>
  [
    ...markup.matchAll(
      /role="radio" aria-checked="(true|false)"[^>]*>([^<]*)</g,
    ),
  ].map(([, checked, name]) => `${name}${checked === "true" ? "*" : ""}`);

const surveyed = (at, extra = () => ({}), altitude = 12) => ({
  enabled: true,
  points: Array.from({ length: 36 }, (_, index) => ({
    azimuth: index * 10,
    altitude: altitude + (index === 18 ? 22 : 0),
    surveyedAt: at,
    ...extra(index),
  })),
});
const AT = "2026-11-12T12:00:00.000Z";
const jardin = {
  id: "h-jardin",
  name: "Jardin",
  mask: surveyed(AT, (index) => ({
    surveyMethod: "auto-mount",
    ...(index < 2 ? { surveyQuality: "uncertain" } : {}),
  })),
  lastSurvey: {
    at: AT,
    method: "auto-mount",
    panels: 12,
    azimuthSource: "mount",
  },
};
const balcon = {
  id: "h-balcon",
  name: "Balcon",
  mask: surveyed("2026-11-02T20:00:00.000Z"),
};
const vieux = {
  id: "h-vieux",
  name: "Toit",
  mask: surveyed("2024-09-12T10:00:00.000Z"),
};
const vierge = {
  id: "h-vierge",
  name: "Cour",
  mask: {
    enabled: true,
    points: Array.from({ length: 36 }, (_, index) => ({
      azimuth: index * 10,
      altitude: 0,
    })),
  },
};
const place = (horizons, id = "col") => ({
  id,
  name: "Col des Mélèzes",
  latitude: "45",
  longitude: "-30",
  timeZone: "UTC",
  kind: "viewpoint",
  horizons,
  horizonMask: combineHorizonMasks(horizons),
  horizonStatus: "verified",
});
const client = {
  known: async () => ({ place: null }),
  suggested: async () => ({ places: [] }),
};
const sheet = (horizons) =>
  textOf(
    render(PlaceSuggestedDetail, {
      locale: "fr",
      client,
      linked: place(horizons),
      places: [place(horizons)],
      owned: {
        isDefault: false,
        usage: { pendingPlans: [], pastPlans: [] },
        actions: {
          onEdit() {},
          onMakeDefault() {},
          onDelete() {},
          horizons: {},
        },
      },
      onBack() {},
      onViewHorizon() {},
    }),
  );

test("by hand, automatic with the mount, never surveyed: the line of each, in French and English", () => {
  assert.equal(
    horizonSurveyLine("fr", balcon, "UTC"),
    "Relevé à la main le 2 nov.",
  );
  assert.equal(
    horizonSurveyLine("fr", jardin, "UTC"),
    "Relevé automatique avec la monture le 12 nov. · 12 panneaux · 34/36 secteurs sûrs",
  );
  assert.equal(
    horizonSurveyLine("en", jardin, "UTC"),
    "Recorded automatically with the mount on Nov 12 · 12 panels · 34/36 sectors sure",
  );
  assert.equal(horizonSurveyLine("fr", vierge, "UTC"), null);
  assert.equal(horizonOldLine("fr", vierge), null);
  for (const [method, words] of [
    ["auto-hand", /^Relevé automatique le 12 nov\. · 36\/36/],
    ["auto-telescope", /^Relevé automatique avec le télescope le 12 nov\./],
    ["still-image", /^Relevé sur image fixe le 12 nov\. · 36\/36/],
  ])
    assert.match(
      horizonSurveyLine(
        "fr",
        {
          ...jardin,
          lastSurvey: { ...jardin.lastSurvey, method, panels: 0 },
          mask: surveyed(AT, () => ({ surveyMethod: method })),
        },
        "UTC",
      ),
      words,
    );
});

test("« Horizon relevé il y a N mois » past 18 months, not before", () => {
  const at = "2025-05-10T10:00:00.000Z";
  const old = { ...balcon, mask: surveyed(at) };
  assert.equal(
    horizonOldLine("fr", old, new Date("2026-11-10T10:00:00.000Z")),
    null,
  );
  assert.equal(
    horizonOldLine("fr", old, new Date("2026-11-14T10:00:00.000Z")),
    "Horizon relevé il y a 18 mois",
  );
  assert.equal(
    horizonOldLine("en", old, new Date("2027-03-14T10:00:00.000Z")),
    "Horizon recorded 22 months ago",
  );
});

test("every catalogue has the words, and no placeholder is left unfilled", () => {
  for (const locale of [
    "en",
    "fr",
    "de",
    "es",
    "it",
    "pt-BR",
    "ru",
    "ja",
    "zh-Hans",
    "zh-Hant",
  ]) {
    for (const horizon of [balcon, jardin]) {
      const line = horizonSurveyLine(locale, horizon, "UTC");
      assert.ok(line && !/[{}]/.test(line), `${locale}: ${line}`);
      assert.doesNotMatch(line, /^placeSurvey/, locale);
    }
    const old = horizonOldLine(
      locale,
      vieux,
      new Date("2027-03-14T10:00:00.000Z"),
    );
    assert.ok(old && !/[{}]/.test(old) && /\d/.test(old), `${locale}: ${old}`);
  }
  assert.notEqual(
    horizonSurveyLine("de", jardin, "UTC"),
    horizonSurveyLine("fr", jardin, "UTC"),
  );
});

test("the sheet of one of my places: each row says where its horizon comes from; the old one says its age", () => {
  const text = sheet([balcon, jardin, vieux]);
  assert.match(text, /Balcon Relevé à la main le 2 nov\. · jusqu’à 34°/);
  assert.match(
    text,
    /Jardin Relevé automatique avec la monture le 12 nov\. · 12 panneaux · 34\/36 secteurs sûrs · jusqu’à 34°/,
  );
  assert.match(
    text,
    /Toit Relevé à la main le 12 sept\. · jusqu’à 34° · Horizon relevé il y a \d+ mois/,
  );
});

test("one horizon: its line under « N points relevés », and the old warning when it is old", () => {
  const single = textOf(
    render(PlaceSuggestedDetail, {
      locale: "fr",
      client,
      linked: place([jardin]),
      places: [place([jardin])],
      owned: {
        isDefault: false,
        usage: { pendingPlans: [], pastPlans: [] },
        actions: { onEdit() {}, onMakeDefault() {}, onDelete() {} },
      },
      onBack() {},
      onViewHorizon() {},
    }),
  );
  assert.match(
    single,
    /points? relevés? Relevé automatique avec la monture le 12 nov\. · 12 panneaux · 34\/36 secteurs sûrs/,
  );
  assert.doesNotMatch(single, /Horizon relevé il y a/);
  const marked = render(PlaceSuggestedDetail, {
    locale: "fr",
    client,
    linked: place([vieux]),
    places: [place([vieux])],
    owned: {
      isDefault: false,
      usage: { pendingPlans: [], pastPlans: [] },
      actions: { onEdit() {}, onMakeDefault() {}, onDelete() {} },
    },
    onBack() {},
    onViewHorizon() {},
  });
  assert.match(marked, /data-place-horizon-survey/);
  assert.match(marked, /data-place-horizon-old/);
  // No button to survey on the portal: it only displays.
  assert.doesNotMatch(textOf(marked), /Relever à nouveau/);
});

test("the plan's horizon choice shows the same line", () => {
  const markup = textOf(
    render(PlacePickerSheet, {
      locale: "fr",
      open: true,
      client,
      places: [place([balcon, jardin])],
      selectedId: "col",
      horizonId: "h-jardin",
      onClose() {},
      onChoose() {},
    }),
  );
  assert.match(markup, /Relevé automatique avec la monture le 12 nov\./);
});
