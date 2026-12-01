// HORIZON-RIGHTS-01 on the web: a second horizon for a place is
// « Planification avancée ». Where it is sold and not held (`horizonsHeld` /
// `horizonAddHeld`: `{ chip, open }`), « Relever un autre horizon » of the
// place's sheet and « + Nouvel horizon » of the editor carry its chip and open
// its offers instead of adding; the editor does not open on a new horizon.
// With the right (or where nothing is sold), nothing changes. Synthetic
// places.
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
const { PlaceHorizonSelector } =
  await import("portal/components/planner/PlaceHorizonSelector.js");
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

const mask = (from, to, altitude, at = null) => ({
  enabled: true,
  points: Array.from({ length: 36 }, (_, index) => {
    const azimuth = index * 10;
    const raised = azimuth >= from && azimuth <= to;
    return {
      azimuth,
      altitude: raised ? altitude : 0,
      ...(raised && at ? { surveyedAt: at } : {}),
    };
  }),
});
const balcon = {
  id: "h-balcon",
  name: "Balcon",
  mask: mask(120, 180, 30, "2026-11-02T20:00:00.000Z"),
};
const jardin = {
  id: "h-jardin",
  name: "Jardin",
  mask: mask(60, 100, 34, "2026-10-12T20:00:00.000Z"),
};
const col = {
  id: "col",
  name: "Col des Mélèzes",
  latitude: "45",
  longitude: "-30",
  timeZone: "Etc/GMT+2",
  kind: "viewpoint",
  horizons: [balcon, jardin],
  horizonMask: combineHorizonMasks([balcon, jardin]),
  horizonStatus: "verified",
};
const lac = {
  id: "lac",
  name: "Camping du Lac Noir",
  latitude: "45.4",
  longitude: "-30.4",
  timeZone: "Etc/GMT+2",
  kind: "campsite",
  horizons: [{ id: "lac:horizon", name: "Horizon", mask: mask(0, 30, 12) }],
  horizonMask: mask(0, 30, 12),
  horizonStatus: "verified",
};
const client = {
  known: async () => ({ place: null }),
  suggested: async () => ({ places: [] }),
};

const CHIP = createElement("span", { className: "held-chip-stand-in" }, "PA");
const held = (opened) => ({ chip: CHIP, open: () => opened.push("offers") });

test("the place's sheet: « Relever un autre horizon » carries the chip and opens the offers without the right", () => {
  const sheet = (place, horizons) =>
    render(PlaceSuggestedDetail, {
      locale: "fr",
      client,
      linked: place,
      places: [place],
      owned: {
        isDefault: false,
        usage: { pendingPlans: [], pastPlans: [] },
        actions: { onEdit() {}, onMakeDefault() {}, onDelete() {}, horizons },
      },
      onBack() {},
      onViewHorizon() {},
    });
  const base = { onRename() {}, onRemove() {}, onRecordAnother() {} };
  const open = sheet(lac, base);
  assert.equal(open.includes("held-chip-stand-in"), false);
  assert.equal(open.includes('data-held="true"'), false);
  const locked = sheet(lac, { ...base, recordAnotherChip: CHIP });
  assert.match(
    locked,
    /data-testid="place-horizon-record-another" data-held="true">Relever un autre horizon<span class="held-chip-stand-in">PA</,
  );
});

test("the editor: « + Nouvel horizon » carries the chip without the right; « Relever un autre horizon » does not open on a new horizon", () => {
  const opened = [];
  const markup = render(PlannerPlaceDialog, {
    locale: "fr",
    place: lac,
    places: [lac],
    autoLocate: false,
    newHorizon: true,
    horizonAddHeld: held(opened),
    onSave() {},
    onClose() {},
  });
  assert.deepEqual(chips(markup), ["Horizon*"]);
  assert.match(
    markup,
    /data-testid="place-horizon-add" data-held="true">\+ Nouvel horizon<span class="held-chip-stand-in">PA</,
  );
  // With the right: a new horizon, no chip.
  const open = render(PlannerPlaceDialog, {
    locale: "fr",
    place: lac,
    places: [lac],
    autoLocate: false,
    newHorizon: true,
    onSave() {},
    onClose() {},
  });
  assert.deepEqual(chips(open), ["Horizon", "Horizon 2*"]);
  assert.equal(open.includes("held-chip-stand-in"), false);
});

test("the selector: the chip's touch opens the offers, never adds", () => {
  const opened = [];
  const added = [];
  const element = PlaceHorizonSelector({
    locale: "fr",
    place: lac,
    mode: "edit",
    selectedId: "lac:horizon",
    onChange() {},
    onAdd: () => added.push("added"),
    addHeld: held(opened),
  });
  const find = (node) => {
    if (!node || typeof node !== "object") return null;
    if (node.props?.["data-testid"] === "place-horizon-add") return node;
    const children = [node.props?.children].flat(Infinity);
    for (const child of children) {
      const hit = find(child);
      if (hit) return hit;
    }
    return null;
  };
  find(element).props.onClick();
  assert.deepEqual(opened, ["offers"]);
  assert.deepEqual(added, []);
});
