// HORIZONS-04-WEB, as drawn: the one selector of a place's horizons in its
// three modes (planches H, K, L), the place's sheet with its horizons (F),
// the tag « 2 horizons » of « Mes lieux », « Horizon de ce plan » in
// « Choisir un lieu » (H), the editor's line of the horizon edited (K), the
// viewers with « Combiné » and the horizons in grey behind it (L). A place
// with one horizon shows nothing new. Synthetic places.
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

test("the selector's three modes: « Combiné » first in view, none in choice, « + Nouvel horizon » and the pencil in edit", () => {
  const view = render(PlaceHorizonSelector, {
    locale: "fr",
    place: col,
    mode: "view",
    selectedId: null,
  });
  assert.deepEqual(chips(view), ["Combiné*", "Balcon", "Jardin"]);
  const choice = render(PlaceHorizonSelector, {
    locale: "fr",
    place: col,
    mode: "choice",
    selectedId: "h-jardin",
    label: "Horizon de ce plan",
  });
  assert.deepEqual(chips(choice), ["Balcon", "Jardin*"]);
  assert.match(textOf(choice), /^Horizon de ce plan/);
  const edit = render(PlaceHorizonSelector, {
    locale: "fr",
    horizons: col.horizons,
    mode: "edit",
    selectedId: "h-balcon",
    onAdd() {},
    onRename() {},
  });
  assert.deepEqual(chips(edit), ["Balcon*", "Jardin"]);
  assert.match(textOf(edit), /\+ Nouvel horizon/);
  assert.match(edit, /aria-label="Renommer l’horizon"/);
});

test("a place with one horizon shows no selector, but in the editor; at six, no « Nouvel horizon »", () => {
  for (const mode of ["view", "choice"])
    assert.equal(
      render(PlaceHorizonSelector, { locale: "fr", place: lac, mode }),
      "",
    );
  const edit = render(PlaceHorizonSelector, {
    locale: "fr",
    place: lac,
    mode: "edit",
    selectedId: "lac:horizon",
    onAdd() {},
  });
  // The name nobody gave is « Horizon » in the page's language.
  assert.deepEqual(chips(edit), ["Horizon*"]);
  const ja = render(PlaceHorizonSelector, {
    locale: "ja",
    place: lac,
    mode: "edit",
    selectedId: "lac:horizon",
  });
  assert.deepEqual(chips(ja), ["地平線*"]);
  const six = Array.from({ length: 6 }, (_, index) => ({
    id: `h${index}`,
    name: `H${index}`,
    mask: mask(0, 10, 5),
  }));
  assert.doesNotMatch(
    render(PlaceHorizonSelector, {
      locale: "fr",
      horizons: six,
      mode: "edit",
      selectedId: "h0",
      onAdd() {},
    }),
    /Nouvel horizon/,
  );
});

test("the viewer of a place's horizon: « Combiné » with the horizons in grey behind; a plan's copy draws its one horizon alone", () => {
  const library = render(PlannerHorizonViewer, {
    locale: "fr",
    place: col,
    onClose() {},
  });
  assert.deepEqual(chips(library), ["Combiné*", "Balcon", "Jardin"]);
  assert.equal(library.match(/data-horizon-ghost/g)?.length, 2);
  const onPlan = render(PlannerHorizonViewer, {
    locale: "fr",
    place: col,
    horizonId: "h-jardin",
    onClose() {},
  });
  assert.deepEqual(chips(onPlan), ["Combiné", "Balcon", "Jardin*"]);
  assert.equal(onPlan.includes("data-horizon-ghost"), false);
  const copy = {
    ...col,
    horizons: undefined,
    horizon: { id: "h-balcon", name: "Balcon" },
    horizonMask: balcon.mask,
  };
  const plan = render(PlannerHorizonViewer, {
    locale: "fr",
    place: copy,
    onClose() {},
  });
  assert.equal(plan.includes("place-horizon-selector"), false);
});

test("the place's details of « Cette nuit » carry the same selector (planche L)", () => {
  const markup = render(PlannerPlaceDetails, {
    locale: "fr",
    place: col,
    onEdit() {},
    onClose() {},
  });
  assert.deepEqual(chips(markup), ["Combiné*", "Balcon", "Jardin"]);
  assert.ok(
    markup.indexOf("place-horizon-selector") >
      markup.indexOf("L’horizon tel que vous le voyez"),
    "under « L’horizon tel que vous le voyez… »",
  );
  const single = render(PlannerPlaceDetails, {
    locale: "fr",
    place: lac,
    onEdit() {},
    onClose() {},
  });
  assert.equal(single.includes("place-horizon-selector"), false);
});

test("« Mes lieux »: « 2 horizons » for a place that holds two, « Horizon relevé » for one", () => {
  assert.deepEqual(placeHorizonTag(col), { kind: "several", count: 2 });
  assert.deepEqual(placeHorizonTag(lac), { kind: "recorded", count: 1 });
  assert.deepEqual(
    placeHorizonTag({ ...lac, horizonStatus: "unverified" }).kind,
    "toRecord",
  );
  const card = (place) =>
    textOf(
      render(MyPlaceCard, {
        locale: "fr",
        place,
        reference: null,
        isDefault: false,
        onOpen() {},
        skyOverride: null,
        measures: { status: "none" },
      }),
    );
  assert.match(card(col), /2 horizons/);
  assert.doesNotMatch(card(col), /Horizon relevé/);
  assert.match(card(lac), /Horizon relevé/);
});

test("the sheet of one of my places: « Horizons : 2 relevés », the selector, the list with rename and remove, « Relever un autre horizon » a secondary", () => {
  const actions = {
    onRename() {},
    onRemove() {},
    onRecordAnother() {},
  };
  const sheet = (place, horizons = actions) =>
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
  const markup = sheet(col);
  const text = textOf(markup);
  assert.match(text, /Horizons : 2 relevés/);
  assert.deepEqual(chips(markup), ["Combiné*", "Balcon", "Jardin"]);
  assert.match(text, /Carte combinée : ce que « Cette nuit » lit/);
  assert.match(text, /Balcon Relevé à la main le 2 nov\. · jusqu’à 30°/);
  assert.match(text, /Jardin Relevé à la main le 12 oct\. · jusqu’à 34°/);
  assert.equal(
    markup.match(/data-testid="place-horizon-row-rename"/g).length,
    2,
  );
  assert.equal(
    markup.match(/data-testid="place-horizon-row-remove"/g).length,
    2,
  );
  assert.match(
    markup,
    /class="btn-secondary places-horizon-record-another"[^>]*>Relever un autre horizon</,
  );
  // One horizon: the card says it as before, the list offers the second.
  const single = sheet(lac);
  assert.match(textOf(single), /Horizon : relevé/);
  assert.equal(single.includes("place-horizon-selector"), false);
  assert.match(textOf(single), /Relever un autre horizon/);
  // Six: the line that says so instead of the button.
  const six = {
    ...col,
    horizons: Array.from({ length: 6 }, (_, index) => ({
      id: `h${index}`,
      name: `H${index}`,
      mask: mask(index * 10, index * 10 + 10, 5 + index),
    })),
  };
  six.horizonMask = combineHorizonMasks(six.horizons);
  const full = textOf(sheet(six));
  assert.match(full, /Six horizons au plus pour un lieu\./);
  assert.doesNotMatch(full, /Relever un autre horizon/);
  // Without the gestures (a suggestion's sheet), no list.
  assert.equal(sheet(col, null).includes("place-horizon-list"), false);
});

test("« Choisir un lieu »: « Horizon de ce plan » under the chosen place with several horizons, preset on the plan's; nothing for one horizon", () => {
  const picker = (props) =>
    render(PlacePickerSheet, {
      locale: "fr",
      places: [lac, col],
      client,
      onChoose() {},
      onUsePosition() {},
      onAddByHand() {},
      onOpenMine() {},
      onAddSuggestion: async () => null,
      onClose() {},
      ...props,
    });
  const onPlan = picker({ selectedId: "col", selectedHorizonId: "h-jardin" });
  const block = onPlan.slice(onPlan.indexOf("places-picker-horizon"));
  assert.deepEqual(chips(block), ["Balcon", "Jardin*"]);
  assert.match(
    textOf(block),
    /Horizon de ce plan Balcon Jardin Relevé à la main le 12 oct\. · jusqu’à 34° Le plan lira cet horizon, et lui seul\./,
  );
  assert.equal(block.includes("Combiné"), false);
  // No plan's horizon: the latest plan's at the place, else the most
  // recently surveyed.
  const fresh = picker({ selectedId: "col" });
  assert.deepEqual(chips(fresh.slice(fresh.indexOf("places-picker-horizon"))), [
    "Balcon*",
    "Jardin",
  ]);
  const used = picker({
    selectedId: "col",
    plans: [
      {
        date: "2026-11-01",
        location: { id: "col", horizon: { id: "h-jardin", name: "Jardin" } },
      },
    ],
  });
  assert.deepEqual(chips(used.slice(used.indexOf("places-picker-horizon"))), [
    "Balcon",
    "Jardin*",
  ]);
  assert.equal(
    picker({ selectedId: "lac" }).includes("places-picker-horizon"),
    false,
  );
});

test("the editor's horizon line (planche K): « Relever un autre horizon » opens it at « Horizon » on a new horizon among the others", () => {
  const markup = render(PlannerPlaceDialog, {
    locale: "fr",
    place: col,
    places: [col],
    autoLocate: false,
    newHorizon: true,
    onSave() {},
    onClose() {},
  });
  assert.match(markup, /aria-current="step"><strong>2</);
  assert.deepEqual(chips(markup), ["Balcon", "Jardin", "Horizon 3*"]);
  assert.match(textOf(markup), /\+ Nouvel horizon/);
  assert.ok(
    markup.indexOf("place-horizon-selector") <
      markup.indexOf('class="planner-place-horizon"'),
    "the line stands above the editor",
  );
});

const { MultiNightDetail } =
  await import("planner/projects/components/MultiNightDetail.js");
const { CreateDialog } =
  await import("planner/projects/components/MultiNightDialogs.js");
const { multiNightDocumentFromPlan } =
  await import("planner/projects/components/model.js");
const { planPlaceCopy } = await import("portal/planner/horizon-mask.js");
const projectsHost = (knownLocations) => ({
  locale: "fr",
  knownLocations,
  integrationFor: () => null,
  equipmentName: () => "",
  capabilities: {},
  access: "open",
  plans: [],
  openPlan() {},
  framings: [],
  constraints: {},
  equipment: {},
});

test("a multi-night plan says « Horizon : Balcon » under its place when that place has several horizons; nothing for one", () => {
  const detail = (knownLocations, horizon) =>
    textOf(
      render(MultiNightDetail, {
        host: projectsHost(knownLocations),
        view: {
          project: {
            id: "p1",
            place: {
              name: "Col des Mélèzes",
              latitude: 45,
              longitude: -30,
              horizon,
            },
            equipment: {},
          },
          progress: {
            acquiredMinutes: 0,
            goalMinutes: 360,
            nights: [],
            remainingMinutes: 360,
          },
          plansById: {},
        },
        season: null,
        target: null,
      }),
    );
  assert.match(
    detail([col], { id: "h-balcon", name: "Balcon" }),
    /Col des Mélèzes Horizon : Balcon/,
  );
  assert.doesNotMatch(
    detail([{ ...lac, latitude: "45", longitude: "-30" }], {
      id: "lac:horizon",
      name: "Horizon",
    }),
    /Horizon : /,
  );
});

test("a new multi-night plan chooses its horizon with its place, and its document carries that horizon", () => {
  const markup = render(CreateDialog, {
    host: projectsHost([col]),
    onClose() {},
    initialStep: "blank",
  });
  const block = markup.slice(markup.indexOf("place-horizon-selector"));
  assert.match(textOf(block), /Horizon du plan multi-nuits Balcon Jardin/);
  assert.deepEqual(chips(block), ["Balcon*", "Jardin"]);
  assert.equal(
    render(CreateDialog, {
      host: projectsHost([lac]),
      onClose() {},
      initialStep: "blank",
    }).includes("place-horizon-selector"),
    false,
  );
  const body = multiNightDocumentFromPlan({
    plan: { location: planPlaceCopy(col, "h-jardin") },
    target: { id: "m31", name: "M31" },
    goalMinutes: 360,
  });
  assert.deepEqual(body.place.horizon, { id: "h-jardin", name: "Jardin" });
});
