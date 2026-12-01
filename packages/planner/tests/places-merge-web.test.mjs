// PLACES-MERGE-01 on the web: the mention « 2 lieux à 12 m » on each place of
// a pair less than 20 m apart and « Fusionner… » at the end of its duplicate
// line (one line per pair now), the dialog « Fusionner ces lieux » (preset on
// the most recent place, every horizon kept, only what really points to the
// absorbed place), the client's `POST …/merge` and the store's merge shown at
// once then read again. Synthetic places; no network.
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
globalThis.__createElement = createElement;
const DIALOG = `data:text/javascript,${encodeURIComponent(
  'const h = globalThis.__createElement; export const WebDialog = ({ title, children, footer }) => h("div", { className: "web-dialog-stand-in" }, h("h2", null, title), h("div", { className: "web-dialog-body" }, children), h("footer", null, footer)); export const WebConfirmDialog = () => null;',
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
const { MyPlacesList } = await import("planner/components/PlacesView.js");
const { PlaceMergeDialog } =
  await import("planner/components/PlaceMergeDialog.js");
const { createSpacePlacesClient } = await import("planner/places-client.js");
const { createSpacePlacesStore } = await import("planner/space-places.js");

const textOf = (markup) =>
  markup
    .replace(/<[^>]+>/g, "\u0001")
    .replace(/\u0001+/g, " ")
    .replace(/&#x27;/g, "’")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const metre = 1 / 111195.08;
const mask = (azimuth, altitude, at) => ({
  enabled: true,
  points: Array.from({ length: 36 }, (_, index) => ({
    azimuth: index * 10,
    altitude: index * 10 === azimuth ? altitude : 0,
    ...(at ? { surveyedAt: at } : {}),
  })),
});
const col = {
  id: "col",
  name: "Col des Mélèzes",
  latitude: "45",
  longitude: "6.5",
  timeZone: "Europe/Paris",
  horizonStatus: "verified",
  horizonMask: mask(180, 12, "2026-11-05T19:00:00.000Z"),
  editedAt: "2026-11-05T19:00:00.000Z",
};
const clic = {
  id: "clic",
  name: "Mélèzes (clic sur la carte)",
  latitude: String(45 + 12 * metre),
  longitude: "6.5",
  timeZone: "Europe/Paris",
  horizonStatus: "unverified",
  editedAt: "2026-11-02T10:00:00.000Z",
};
const jardin = {
  id: "jardin",
  name: "Jardin de la maison",
  latitude: "44",
  longitude: "5",
  timeZone: "Europe/Paris",
  horizonStatus: "verified",
  horizons: [
    {
      id: "h-jardin",
      name: "Horizon",
      mask: mask(200, 14, "2026-10-12T20:00:00.000Z"),
    },
  ],
  editedAt: "2026-10-12T20:00:00.000Z",
};
const balcon = {
  id: "balcon",
  name: "Balcon",
  latitude: String(44 + 15 * metre),
  longitude: "5",
  timeZone: "Europe/Paris",
  horizonStatus: "verified",
  horizons: [
    {
      id: "h-balcon",
      name: "Horizon",
      mask: mask(0, 30, "2026-11-02T21:00:00.000Z"),
    },
  ],
  editedAt: "2026-11-02T21:00:00.000Z",
};
const parking = {
  id: "parking",
  name: "Parking",
  latitude: String(44 + 75 * metre),
  longitude: "5",
  timeZone: "Europe/Paris",
  horizonStatus: "unverified",
};

test("one duplicate line per pair; « Fusionner… » and the mention only for a pair less than 20 m apart", () => {
  const opened = [];
  const markup = renderToStaticMarkup(
    createElement(MyPlacesList, {
      locale: "fr",
      places: [col, clic, jardin, balcon, parking],
      defaultId: "col",
      skies: {},
      onOpen: () => {},
      onNewPlace: () => {},
      onMerge: (...args) => opened.push(args),
    }),
  );
  const text = textOf(markup);
  assert.equal(
    (text.match(/Deux lieux semblent identiques/g) ?? []).length,
    4,
    "col·clic, jardin·balcon, jardin·parking, balcon·parking",
  );
  assert.equal((markup.match(/places-merge-link-/g) ?? []).length, 2);
  for (const id of ["col", "clic", "jardin", "balcon"])
    assert.match(markup, new RegExp(`places-merge-mention-${id}"`), id);
  assert.doesNotMatch(markup, /places-merge-mention-parking/);
  assert.match(text, /2 lieux à 12 m/);
  assert.match(text, /2 lieux à 15 m/);
  // Without the gesture (a page that cannot merge), nothing is offered.
  const plain = renderToStaticMarkup(
    createElement(MyPlacesList, {
      locale: "fr",
      places: [col, clic],
      defaultId: "col",
      skies: {},
      onOpen: () => {},
      onNewPlace: () => {},
    }),
  );
  assert.doesNotMatch(plain, /places-merge-/);
});

test("the dialog, preset case: the most recent place preset, its horizon kept, the default place and the plans to execute that point to the absorbed place", () => {
  const markup = renderToStaticMarkup(
    createElement(PlaceMergeDialog, {
      locale: "fr",
      first: clic,
      second: col,
      metres: 12,
      defaultPlaceId: "clic",
      usageOf: (place) =>
        place.id === "clic"
          ? {
              pendingPlans: [
                {
                  planId: "p1",
                  name: "Nuit du 12",
                  planDate: "2026-11-12",
                  status: "active",
                },
              ],
              pastPlans: [],
            }
          : { pendingPlans: [], pastPlans: [] },
      onMerge: () => {},
      onCancel: () => {},
    }),
  );
  const text = textOf(markup);
  assert.match(text, /Fusionner ces lieux/);
  assert.match(
    text,
    /Ces deux lieux sont à 12 m l’un de l’autre\. Fusionnés, il n’en reste qu’un\./,
  );
  // The more recent first, checked.
  assert.ok(text.indexOf("Col des Mélèzes") < text.indexOf("Mélèzes (clic"));
  assert.match(markup, /checked="" value="col"/);
  assert.match(text, /le plus récemment modifié/);
  assert.match(text, /Horizon : « Col des Mélèzes » en a un, il est gardé/);
  assert.match(
    text,
    /Lieu par défaut « Mélèzes \(clic sur la carte\) » → « Col des Mélèzes »/,
  );
  assert.match(
    text,
    /1 plan à exécuter « Mélèzes \(clic sur la carte\) » → « Col des Mélèzes »/,
  );
  assert.match(text, /Les plans déjà faits gardent leur lieu figé\./);
  assert.match(text, /Annuler/);
  assert.match(markup, /class="btn-primary"[^>]*>Fusionner</);
});

test("the dialog, both horizons case: both horizons kept, named after their places, nothing to choose, nothing pointing", () => {
  const text = textOf(
    renderToStaticMarkup(
      createElement(PlaceMergeDialog, {
        locale: "fr",
        first: jardin,
        second: balcon,
        metres: 15,
        defaultPlaceId: "col",
        onMerge: () => {},
        onCancel: () => {},
      }),
    ),
  );
  assert.match(
    text,
    /Horizons gardés Balcon Relevé à la main le 2 nov\. · jusqu’à 30° Jardin de la maison Relevé à la main le 12 oct\. · jusqu’à 14°/,
  );
  assert.match(text, /Rien à choisir/);
  assert.match(text, /Rien ne pointe vers « Jardin de la maison »\./);
});

test("the client posts the merge to the kept place", async () => {
  const calls = [];
  const client = createSpacePlacesClient({
    request: async (url, options) => {
      calls.push({ url, ...options });
      return new Response(
        JSON.stringify({
          place: {
            id: "col",
            name: "Col des Mélèzes",
            latitude: 45,
            longitude: 6.5,
            horizonMask: null,
            horizons: [],
            editedAt: "2026-11-07T10:00:00.000Z",
          },
          applied: true,
          repointed: { defaultPlace: true, pendingPlans: [], skyMeasures: 0 },
          droppedHorizons: [],
        }),
        { status: 200 },
      );
    },
  });
  const answer = await client.merge(
    "col",
    "clic",
    Date.parse("2026-11-07T10:00:00.000Z"),
  );
  assert.equal(calls[0].url, "/api/v1/places/col/merge");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, {
    absorbedPlaceId: "clic",
    editedAt: "2026-11-07T10:00:00.000Z",
  });
  assert.equal(answer.applied, true);
  assert.equal(answer.place.id, "col");
  assert.equal(answer.repointed.defaultPlace, true);
});

test("the store shows the merge at once (the horizons of both, the default place followed), then reads the space again; a refusal gives the list back", async () => {
  let held = [balcon, jardin];
  const merges = [];
  const client = {
    list: async () => ({
      places: held,
      defaultPlaceId: "jardin",
      defaultPlaceEditedAt: null,
    }),
    merge: async (keptId, absorbedId) => {
      merges.push([keptId, absorbedId]);
      if (absorbedId === "nope")
        throw Object.assign(new Error("x"), {
          status: 409,
          code: "place_already_merged",
        });
      held = held.filter((place) => place.id !== absorbedId);
      return { place: held[0], applied: true };
    },
  };
  const errors = [];
  const store = createSpacePlacesStore({
    client,
    storage: null,
    now: () => Date.parse("2026-11-07T10:00:00.000Z"),
    onError: (kind) => errors.push(kind),
  });
  await store.start({ email: "a@example.test" });
  const done = store.merge("balcon", "jardin");
  const shown = store.getSnapshot();
  assert.deepEqual(
    shown.places.map((place) => place.id),
    ["balcon"],
  );
  assert.deepEqual(
    shown.places[0].horizons.map((horizon) => horizon.name),
    ["Balcon", "Jardin de la maison"],
  );
  assert.equal(shown.defaultId, "balcon");
  assert.equal(await done, true);
  assert.deepEqual(merges, [["balcon", "jardin"]]);
  assert.deepEqual(
    store.getSnapshot().places.map((place) => place.id),
    ["balcon"],
  );
  assert.equal(await store.merge("balcon", "balcon"), false);
  assert.deepEqual(errors, []);
});
