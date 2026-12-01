// JOURNAL-COMPLET-CODE-01 (tier 1) on the
// web: what a night lived read from what is already stored — the digest of a
// night, the line under a card of the Journal, the search and the filters
// « Cible » and « Lieu », and the three cards of the page of a session. The
// phone app has the same test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { messages } from "../dist/i18n.js";
import * as digest from "../dist/components/sessions/night-digest.js";
import { journalFilters } from "../dist/components/sessions/journal-list-view.js";
import { sessionReports } from "../dist/components/sessions/session-page-model.js";
import { sessionDeviceLines } from "../dist/components/sessions/session-device-lines.js";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const loadJsxModule = (path) => import(`portal/${path}`);
const plain = (text) =>
  text.replaceAll("\u00a0", " ").replaceAll("\u202f", " ");

let number = 0;
const event = (type, at, payload = {}, extra = {}) => ({
  eventId: `e${(number += 1)}`,
  type,
  recordedAt: new Date(at).toISOString(),
  payload,
  ...extra,
});
const at = (hour, minute, day = 26) => Date.UTC(2026, 8, day, hour, minute);

const NIGHT = () => [
  event("condition", at(21, 5), { sky: "clear" }),
  event("pause", at(22, 0), { cause: "wind" }),
  event("resume", at(22, 11)),
  event("condition", at(23, 10), { sky: "hazy" }),
  event("equipment_issue", at(23, 30), { description: "Câble débranché" }),
  event("equipment_issue", at(23, 50), { description: "Buée sur le tube" }),
  event("note", at(23, 55), { text: "Rosée après minuit, pare-buée mis." }),
];

test("the digest reads the sky, the pauses, the incidents and the note from the events alone", () => {
  const found = digest.nightDigestOfEvents(NIGHT(), {
    windowEnd: new Date(at(23, 59)).toISOString(),
  });
  assert.deepEqual(
    found.sky.map((entry) => entry.sky),
    ["clear", "hazy"],
  );
  assert.equal(found.pauseCount, 1);
  assert.equal(found.pausedMs, 11 * 60_000);
  assert.equal(found.incidentCount, 2);
  assert.equal(found.note, "Rosée après minuit, pare-buée mis.");
  assert.match(found.words, /Câble débranché/);
  assert.equal(digest.digestIsEmpty(found), false);
});

test("the night's own note wins over a note said in the field", () => {
  const found = digest.nightDigestOfEvents(NIGHT(), {
    note: "  Bonne nuit. ",
  });
  assert.equal(found.note, "Bonne nuit.");
});

test("a night that said nothing has no digest, a sky said again is no change", () => {
  assert.equal(digest.digestIsEmpty(digest.nightDigestOfEvents([])), true);
  const found = digest.nightDigestOfEvents([
    event("condition", at(21, 0), { sky: "clear" }),
    event("condition", at(21, 30), { sky: "mostly_clear" }),
    event("condition", at(22, 0), { sky: "overcast" }),
  ]);
  assert.deepEqual(
    found.sky.map((entry) => entry.sky),
    ["clear", "cloudy"],
  );
});

test("the line, in French and in English", () => {
  const found = digest.nightDigestOfEvents(NIGHT(), {
    windowEnd: new Date(at(23, 59)).toISOString(),
  });
  assert.equal(
    plain(digest.digestLine(found, "fr")),
    "Ciel dégagé puis voilé vers 23:10 UTC · 1 pause de 11 min · 2 incidents",
  );
  assert.equal(
    plain(digest.digestLine(found, "en")),
    "Sky clear then hazy around 23:10 UTC · 1 pause of 11 min · 2 incidents",
  );
  assert.equal(plain(digest.quoteNote("Rosée", "fr")), "« Rosée »");
  assert.equal(digest.digestLine(digest.nightDigestOfEvents([]), "fr"), null);
});

test("the plural of the line follows the language", () => {
  const two = {
    sky: [],
    pauseCount: 2,
    pausedMs: 25 * 60_000,
    incidentCount: 0,
    note: null,
  };
  assert.equal(plain(digest.digestLine(two, "fr")), "2 pauses, 25 min en tout");
  assert.equal(
    digest.digestLine({ ...two, pauseCount: 21 }, "ru").includes("пауза"),
    true,
  );
});

test("every sentence of the tier exists in the ten languages", () => {
  const keys = Object.keys(messages.fr).filter((key) =>
    /^(journalDigest|journalNoteQuote|nightCard|journalSearch|journalFilter(Target|Place|AllTargets|AllPlaces))/.test(
      key,
    ),
  );
  assert.ok(keys.length >= 20, `${keys.length} keys`);
  for (const [locale, catalogue] of Object.entries(messages))
    for (const key of keys)
      assert.equal(
        typeof catalogue[key],
        "string",
        `${key} is missing in ${locale}`,
      );
});

const line = (extra) => ({
  sessionId: "s1",
  eveningDate: "2026-09-26",
  state: "executed",
  placeName: "Col des Mélèzes",
  targets: [
    { targetId: "m31", label: "M31" },
    { targetId: "m45", label: "M45", state: "removed" },
  ],
  ...extra,
});

test("every word must be found, accents and case aside; a removed target is no target", () => {
  const found = digest.nightDigestOfEvents(NIGHT());
  assert.equal(
    digest.journalLineMatches(line(), { q: "MELEZES" }, found),
    true,
  );
  assert.equal(
    digest.journalLineMatches(line(), { q: "rosee minuit" }, found),
    true,
  );
  assert.equal(
    digest.journalLineMatches(line(), { q: "rosée vent" }, found),
    false,
  );
  assert.equal(digest.journalLineMatches(line(), { q: "m45" }, found), false);
  assert.equal(digest.journalLineMatches(line(), { q: "rosée" }, null), false);
  assert.equal(
    digest.journalLineMatches(line(), {
      target: "m31",
      place: "col des mélèzes",
    }),
    true,
  );
  assert.equal(digest.journalLineMatches(line(), { target: "IC 1805" }), false);
  assert.equal(digest.journalLineMatches(line(), { place: "Jardin" }), false);
});

test("the choices are the distinct targets and places of the lines", () => {
  const lines = [
    line(),
    line({
      sessionId: "s2",
      placeName: "Jardin",
      targets: [{ label: "IC 1805" }],
    }),
  ];
  assert.deepEqual(digest.journalTargetChoices(lines), ["IC 1805", "M31"]);
  assert.deepEqual(digest.journalPlaceChoices(lines), [
    "Col des Mélèzes",
    "Jardin",
  ]);
});

test("the search, the target and the place live in the address, not in the service's query", async () => {
  const { journalHref, journalServiceQuery } =
    await import("../dist/components/sessions/journal-list-view.js");
  const filters = journalFilters({ q: "rosée", target: "M31", place: "Col" });
  assert.deepEqual(
    [filters.q, filters.target, filters.place],
    ["rosée", "M31", "Col"],
  );
  assert.match(journalHref("fr", filters), /q=ros%C3%A9e&target=M31&place=Col/);
  assert.equal(journalServiceQuery(filters).toString(), "");
  assert.equal(journalFilters({}).q, "");
});

test("the three cards of the page: the note quoted, the conditions, what got stuck", async () => {
  const { SessionNightCards } = await loadJsxModule(
    "components/sessions/SessionNightCards.js",
  );
  const events = [
    ...NIGHT(),
    event("mount_connected", at(21, 0)),
    event("mount_link_lost", at(22, 30)),
    event("mount_link_back", at(22, 32)),
  ];
  const reports = sessionReports({ events });
  const html = renderToStaticMarkup(
    createElement(SessionNightCards, {
      locale: "fr",
      reports,
      events,
      deviceLines: sessionDeviceLines(events),
      note: "Rosée après minuit.",
      onEditNote: () => {},
      onDetail: () => {},
    }),
  );
  const text = plain(html.replace(/<[^>]+>/g, "\n"));
  assert.match(text, /Note de la nuit/);
  assert.match(text, /« Rosée après minuit\. »/);
  assert.match(text, /Conditions vécues/);
  assert.match(text, /Ciel dégagé puis voilé vers 23:10 UTC/);
  assert.match(text, /1 pause de 11 min \(vent\)/);
  assert.match(text, /Ce qui a coincé/);
  assert.match(text, /Liaison perdue 2 min/);
  assert.match(text, /Câble débranché/);
  assert.match(text, /Voir le détail/);
  assert.match(html, /data-testid="session-note-edit"/);
});

test("a night with nothing to say draws no card at all", async () => {
  const { SessionNightCards } = await loadJsxModule(
    "components/sessions/SessionNightCards.js",
  );
  assert.equal(
    renderToStaticMarkup(createElement(SessionNightCards, { locale: "fr" })),
    "",
  );
  const quiet = renderToStaticMarkup(
    createElement(SessionNightCards, {
      locale: "fr",
      reports: sessionReports({ events: [event("target_started", at(21, 0))] }),
      events: [],
    }),
  );
  assert.equal(quiet, "");
});

test("the card of the list carries the line and the note, and nothing when the night is silent", async () => {
  const { JournalSessionCard } = await loadJsxModule(
    "components/sessions/JournalSessionCard.js",
  );
  const found = digest.nightDigestOfEvents(NIGHT());
  const withDigest = renderToStaticMarkup(
    createElement(JournalSessionCard, {
      item: line({ acquiredSeconds: 6600 }),
      digest: found,
      locale: "fr",
    }),
  );
  assert.match(plain(withDigest), /Ciel dégagé puis voilé vers 23:10 UTC/);
  assert.match(withDigest, /data-testid="journal-digest-note"/);
  const silent = renderToStaticMarkup(
    createElement(JournalSessionCard, {
      item: line({ acquiredSeconds: 6600 }),
      digest: null,
      locale: "fr",
    }),
  );
  assert.doesNotMatch(silent, /journal-digest/);
});
