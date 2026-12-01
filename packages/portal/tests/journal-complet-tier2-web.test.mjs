// JOURNAL-COMPLET-CODE-02 (tier 2) on the
// web: « Conditions de la nuit » (five optional touches), the note of a target
// and « À refaire » at the debriefing, and what the pages say of them. The
// phone app has the same test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { messages } from "../dist/i18n.js";
import * as facts from "../dist/components/sessions/condition-facts.js";
import * as digest from "../dist/components/sessions/night-digest.js";
import {
  buildDebriefDecisionBody,
  targetAdjustmentsFromChecklist,
} from "../dist/components/sessions/debrief-decision.js";
import { momentRowsToDecision } from "../dist/components/sessions/debrief-moment.js";
import {
  addedEventsBody,
  eventReplacementsBody,
  reportForm,
} from "../dist/components/sessions/session-rework.js";
import { sessionReports } from "../dist/components/sessions/session-page-model.js";
import { reportText } from "../dist/components/sessions/session-page-view.js";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const loadJsxModule = (path) => import(`portal/${path}`);
const plain = (text) => text.replaceAll(" ", " ").replaceAll(" ", " ");

let number = 0;
const event = (type, at, payload = {}, extra = {}) => ({
  eventId: `t${(number += 1)}`,
  type,
  recordedAt: new Date(at).toISOString(),
  payload,
  ...extra,
});
const at = (hour, minute) => Date.UTC(2026, 8, 26, hour, minute);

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

test("no touch, no event; every touch lands in one condition payload", () => {
  assert.equal(facts.conditionsEvent(facts.emptyConditions(), at(20, 0)), null);
  assert.equal(facts.conditionsAreEmpty(facts.emptyConditions()), true);
  // « Non » to the dew is a touch, like any other.
  assert.equal(
    facts.conditionsAreEmpty({ ...facts.emptyConditions(), dew: false }),
    false,
  );
  const body = facts.conditionsEvent(
    { sky: "hazy", transparency: 4, seeing: 3, wind: "light", dew: true },
    at(20, 0),
  );
  assert.deepEqual(body, {
    type: "condition",
    at: new Date(at(20, 0)).toISOString(),
    payload: {
      sky: "hazy",
      transparency: 4,
      seeing: 3,
      wind: "light",
      dew: true,
    },
  });
  assert.deepEqual(
    facts.conditionsEvent({ ...facts.emptyConditions(), seeing: 5 }, at(20, 0))
      .payload,
    { seeing: 5 },
  );
});

test("every scale figure has its word in the ten languages", () => {
  for (const locale of LOCALES)
    for (const scale of ["transparency", "seeing"])
      for (const figure of facts.CONDITION_SCALE) {
        const word = facts.scaleWord(locale, scale, figure);
        assert.ok(
          word && !word.startsWith("nightCond"),
          `${locale} ${scale} ${figure}`,
        );
      }
  assert.equal(facts.scaleWord("fr", "transparency", 4), "Bonne");
  assert.equal(facts.scaleWord("fr", "seeing", 4), "Bon");
  // The words are short enough to sit under a figure at 390 px.
  for (const locale of LOCALES)
    for (const figure of facts.CONDITION_SCALE)
      assert.ok(facts.scaleWord(locale, "seeing", figure).length <= 12, locale);
});

test("the touches draw large, removable choices", async () => {
  const { ConditionsFields } = await loadJsxModule(
    "components/sessions/ConditionsFields.js",
  );
  const html = renderToStaticMarkup(
    createElement(ConditionsFields, {
      locale: "fr",
      value: {
        sky: "clear",
        transparency: 4,
        seeing: 3,
        wind: "light",
        dew: true,
      },
      onChange() {},
    }),
  );
  for (const id of [
    "condition-sky-clear",
    "condition-sky-hazy",
    "condition-sky-cloudy",
    "condition-transparency-4",
    "condition-seeing-3",
    "condition-wind-light",
    "condition-dew-yes",
  ])
    assert.match(html, new RegExp(`data-testid="${id}"`), id);
  // Five figures per scale, three skies, three winds, two dew answers.
  assert.equal((html.match(/condition-choice/g) ?? []).length >= 16, true);
  assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 5);
  assert.match(plain(html), /Transparence/);
  assert.match(plain(html), /Bonne/);
  assert.match(plain(html), /Rosée/);
});

test("a chosen answer is removed by a second touch", async () => {
  const { ConditionsFields } = await loadJsxModule(
    "components/sessions/ConditionsFields.js",
  );
  const calls = [];
  const tree = ConditionsFields({
    locale: "fr",
    value: { ...facts.emptyConditions(), wind: "calm", seeing: 2 },
    onChange: (patch) => calls.push(patch),
  });
  const buttons = [];
  // Function components are called, host elements walked.
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node.type === "function") return walk(node.type(node.props));
    if (node.props?.["data-testid"] && node.props.onClick)
      buttons.push(node.props);
    walk(node.props?.children);
  };
  walk(tree);
  const wind = buttons.find(
    (props) => props["data-testid"] === "condition-wind-calm",
  );
  wind.onClick();
  assert.deepEqual(calls.at(-1), { wind: null });
  buttons
    .find((props) => props["data-testid"] === "condition-wind-strong")
    .onClick();
  assert.deepEqual(calls.at(-1), { wind: "strong" });
});

test("the debriefing body carries the target note, À refaire and its reason", () => {
  const { targetRows } = momentRowsToDecision([
    {
      key: "a",
      itemId: "item-a",
      targetId: "ic1805",
      kind: "planned",
      result: "done",
      removed: false,
      reason: "",
      start: "",
      end: "",
      frames: "",
      exposure: "",
      base: Date.UTC(2026, 8, 26, 20),
      zone: "UTC",
      note: `  ${"x".repeat(320)}  `,
      redo: true,
      redoReason: "Étoiles non rondes",
    },
    {
      key: "b",
      itemId: "item-b",
      targetId: "m45",
      kind: "planned",
      result: "skipped",
      removed: false,
      reason: "weather",
      start: "",
      end: "",
      frames: "",
      exposure: "",
      base: Date.UTC(2026, 8, 26, 20),
      zone: "UTC",
      redo: true,
      redoReason: "",
    },
    {
      key: "c",
      itemId: "item-c",
      targetId: "m31",
      kind: "planned",
      result: "done",
      removed: false,
      reason: "",
      start: "",
      end: "",
      frames: "",
      exposure: "",
      base: Date.UTC(2026, 8, 26, 20),
      zone: "UTC",
    },
  ]);
  const adjustments = targetAdjustmentsFromChecklist(targetRows);
  assert.equal(adjustments[0].redo, true);
  assert.equal(adjustments[0].redoReason, "Étoiles non rondes");
  assert.equal(adjustments[0].note.length, 300);
  // Done with a note is « modified »: the service says the note is the person's own.
  assert.equal(adjustments[0].state, "modified");
  assert.equal(adjustments[1].redo, true);
  assert.equal("redoReason" in adjustments[1], false);
  assert.equal("redo" in adjustments[2], false);
  assert.equal("note" in adjustments[2], false);
  const body = buildDebriefDecisionBody({
    outcome: "partial",
    targetRows,
    addedEvents: [
      facts.conditionsEvent(
        { ...facts.emptyConditions(), dew: false },
        at(20, 0),
      ),
    ],
  });
  assert.equal(body.addedEvents[0].payload.dew, false);
  assert.equal(body.sessionAdjustments.targets.length, 3);
});

test("a removed target is never marked À refaire", () => {
  const rows = targetAdjustmentsFromChecklist([
    {
      targetId: "i",
      checked: false,
      removed: true,
      redo: true,
      redoReason: "x",
    },
  ]);
  assert.equal("redo" in rows[0], false);
});

test("an « État du ciel » added after the fact carries the touches, and editing it shows them", () => {
  const draft = {
    added: [
      {
        id: "d1",
        kind: "sky",
        at: at(21, 0),
        sky: "clear",
        text: null,
        transparency: 4,
        seeing: 3,
        wind: "calm",
        dew: false,
      },
    ],
    moves: {},
  };
  const [body] = addedEventsBody(draft);
  assert.deepEqual(body.payload, {
    sky: "clear",
    transparency: 4,
    seeing: 3,
    wind: "calm",
    dew: false,
  });
  const report = {
    kind: "sky",
    at: at(21, 0),
    sky: "clear",
    payload: { sky: "clear", seeing: 2, wind: "strong", dew: true },
  };
  const form = reportForm(report);
  assert.equal(form.seeing, 2);
  assert.equal(form.wind, "strong");
  assert.equal(form.dew, true);
  assert.equal(form.transparency, null);
  // Removing a touch in the form removes it in the replacement.
  const { event } = eventReplacementsBody({
    replacements: { e1: { ...form, wind: null, payload: report.payload } },
  })[0];
  assert.equal("wind" in event.payload, false);
  assert.equal(event.payload.seeing, 2);
});

test("the pages say the touches in the page's language", () => {
  const events = [
    event("condition", at(21, 0), {
      sky: "clear",
      transparency: 4,
      seeing: 3,
      wind: "light",
      dew: true,
    }),
  ];
  const reports = sessionReports({ events, passages: [] });
  assert.deepEqual(
    facts
      .conditionFactSentences(facts.conditionsOfReports(reports), "fr")
      .map(plain),
    [
      "Transparence 4 sur 5",
      "Seeing 3 sur 5",
      "Vent faible",
      "Rosée constatée",
    ],
  );
  assert.match(
    plain(reportText(reports[0], "en")),
    /Transparency 4 of 5 · Seeing 3 of 5 · Light wind · Dew formed/,
  );
  // « Non » is said too.
  assert.deepEqual(
    facts.conditionFactSentences(
      { transparency: null, seeing: null, wind: null, dew: false },
      "en",
    ),
    ["No dew"],
  );
});

test("a condition that names no sky changes none in the digest", () => {
  const found = digest.nightDigestOfEvents(
    [
      event("condition", at(21, 0), { sky: "clear" }),
      event("condition", at(22, 0), { seeing: 2 }),
    ],
    { windowEnd: new Date(at(23, 0)).toISOString() },
  );
  assert.deepEqual(
    found.sky.map((entry) => entry.sky),
    ["clear"],
  );
});

test("the night cards read the touches and the marked targets", async () => {
  const { SessionNightCards, nightConditionLines } = await loadJsxModule(
    "components/sessions/SessionNightCards.js",
  );
  const events = [event("condition", at(21, 0), { seeing: 4, dew: true })];
  const reports = sessionReports({ events, passages: [] });
  assert.deepEqual(
    nightConditionLines({ reports, events, locale: "fr" }).map(plain),
    ["Seeing 4 sur 5", "Rosée constatée"],
  );
  const html = plain(
    renderToStaticMarkup(
      createElement(SessionNightCards, {
        locale: "fr",
        reports,
        events,
        redoTargets: [
          {
            targetId: "ic1805",
            label: "IC 1805",
            state: "planned",
            redo: true,
            redoReason: "128 poses rejetées",
          },
          {
            targetId: "m45",
            label: "M45",
            state: "planned",
            redo: true,
            redoReason: null,
          },
          { targetId: "m31", label: "M31", state: "planned" },
        ],
      }),
    ),
  );
  assert.match(html, /session-redo-card/);
  assert.match(
    html,
    /<b class="redo-line-name">IC 1805<\/b><span class="redo-line-reason">128 poses rejetées<\/span>/,
  );
  assert.match(html, /<b class="redo-line-name">M45<\/b><\/span>/);
  assert.doesNotMatch(html, /M31 ·/);
});

test("the card of the Journal lists the targets marked À refaire", async () => {
  const { JournalSessionCard } = await loadJsxModule(
    "components/sessions/JournalSessionCard.js",
  );
  const item = {
    sessionId: "00000000-0000-4000-8000-000000000001",
    planId: null,
    title: "Nuit",
    state: "executed",
    startedAt: "2026-09-26T20:00:00.000Z",
    finishedAt: "2026-09-26T23:00:00.000Z",
    eveningDate: "2026-09-26",
    targets: [
      {
        targetId: "ic1805",
        label: "IC 1805",
        state: "planned",
        redo: true,
        redoReason: "étoiles non rondes",
      },
    ],
  };
  const html = plain(
    renderToStaticMarkup(
      createElement(JournalSessionCard, { item, locale: "fr", digest: null }),
    ),
  );
  assert.match(
    html,
    /<b class="redo-line-name">IC 1805<\/b><span class="redo-line-reason">étoiles non rondes<\/span>/,
  );
  assert.match(html, /data-testid="redo-line"/);
});

test("the ten languages have every new text, with its placeholders", () => {
  const keys = Object.keys(messages.en).filter((key) =>
    /^(nightCond|redo|targetNoteHint)/.test(key),
  );
  assert.ok(keys.length >= 38);
  for (const locale of LOCALES)
    for (const key of keys) {
      const text = messages[locale]?.[key];
      assert.ok(text, `${locale} ${key}`);
      for (const holder of messages.en[key].match(/\{[a-z]+\}/g) ?? [])
        assert.ok(text.includes(holder), `${locale} ${key} ${holder}`);
      assert.doesNotMatch(text, /;|—/, `${locale} ${key}`);
    }
  // Tutoiement in German, Spanish and Italian, vouvoiement elsewhere.
  assert.match(messages.de.nightCondHint, /Tippe/);
  assert.match(messages.es.nightCondHint, /Toca/);
  assert.match(messages.it.nightCondHint, /Tocca/);
  assert.match(messages.fr.nightCondHint, /Touchez/);
});
