import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import {
  nightSigilWords,
  tonightScoreSheetWords,
  tonightVerdictWords,
} from "planner/tonight-words.js";

await registerJsx();
const { NightSigilButton, ScoreSheetBody, ScoreSheetTitle, VerdictSection } =
  await import("planner/components/NightDetailParts.js");

// The small ≈ after the title of the night's note (NIGHT-SCORE-CODE-01): the
// numbers come from the verdicts the shared fixtures record, the same ones
// the phone proves its own sheet against.
const fixtures = JSON.parse(
  readFileSync(
    new URL(
      "../../astro-contracts/fixtures/night-verdict.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const result = (id) => fixtures.cases.find((entry) => entry.id === id).result;
const better = result("outlook-better-is-carried-without-changing-the-score");
const worse = result("outlook-worse-is-carried");
const left = result("outlook-not-uncertain-is-left-out");
const at = (value) => String(value);

test("the words of the sheet say better, the models by name, why and what to do", () => {
  const sigil = nightSigilWords(better, { locale: "fr" });
  const sheet = sigil.sheet;
  assert.equal(sigil.label, "Note incertaine. Ouvrir l’explication");
  assert.equal(sheet.title, "Les modèles météo hésitent");
  assert.equal(sheet.phrase, "Cette nuit est peut-être meilleure que sa note.");
  assert.equal(
    sheet.models.count,
    "1 modèle sur 4 voit une nuit exploitable, c’est-à-dire une note d’au moins 64 sur 100.",
  );
  assert.equal(sheet.models.optimist, "Le plus optimiste : JMA, 80 sur 100.");
  assert.equal(sheet.models.pessimist, "Le plus pessimiste : GFS, 0 sur 100.");
  assert.match(
    sheet.why.text,
    /et elle ne change pas\. Ici, 3 modèles sur 4 voient beaucoup de nuages/,
  );
  assert.match(sheet.why.text, /JMA voit une nuit exploitable/);
  assert.match(sheet.todo.text, /avant de renoncer/);
  assert.equal(sheet.hourly, "Voir l’heure par heure");
  assert.equal(sheet.calc, "Le calcul de la note");
  // The Moon is not said.
  assert.ok(!JSON.stringify(sigil).includes("Lune"));
});

test("the words say worse the other way, and the English singular and plural", () => {
  const sheet = nightSigilWords(worse, { locale: "fr" }).sheet;
  assert.equal(
    sheet.phrase,
    "Cette nuit est peut-être moins bonne que sa note.",
  );
  assert.match(sheet.why.text, /3 modèles sur 4 voient un ciel dégagé/);
  assert.match(sheet.why.text, /ICON voit plus de nuages/);
  assert.match(sheet.todo.text, /avant de vous installer/);
  const en = nightSigilWords(better, { locale: "en" }).sheet;
  assert.match(en.models.count, /^1 model out of 4 sees a usable night/);
  assert.match(en.why.text, /3 models out of 4 see a lot of cloud/);
  const ru = nightSigilWords(worse, { locale: "ru" }).sheet;
  assert.match(ru.models.count, /3 из 4 моделей/);
});

test("no sign when the models agree, and none without the outlook", () => {
  assert.equal(nightSigilWords(left, { locale: "fr" }), null);
  assert.equal(
    nightSigilWords({ level: "poor", score: 13 }, { locale: "fr" }),
    null,
  );
  assert.equal(tonightVerdictWords(left, { locale: "fr", at }).sigil, null);
  assert.ok(tonightVerdictWords(better, { locale: "fr", at }).sigil);
  assert.ok(
    tonightScoreSheetWords(better, { locale: "fr", at, hours: [] }).sigil,
  );
});

test("the card draws the sign after the word; the calendar and the old word draw none", () => {
  const words = {
    verdict: tonightVerdictWords(better, { locale: "fr", at }),
  };
  const markup = renderToStaticMarkup(
    createElement(VerdictSection, { words, locale: "fr", onRetry: () => {} }),
  );
  assert.match(
    markup,
    /<button type="button" class="tonight-sigil" data-testid="tonight-verdict-sigil" aria-label="Note incertaine\. Ouvrir l’explication"><span aria-hidden="true">≈<\/span><\/button>/,
  );
  assert.ok(!markup.includes("tonight-verdict-uncertain"));
  assert.ok(!markup.includes("incertaine</p>"));
  // The card's own label no longer carries the old word.
  assert.match(markup, /aria-label="[^"]*Nuit défavorable\. /);
  const calm = renderToStaticMarkup(
    createElement(VerdictSection, {
      words: { verdict: tonightVerdictWords(left, { locale: "fr", at }) },
      locale: "fr",
      onRetry: () => {},
    }),
  );
  assert.ok(!calm.includes("tonight-sigil"));
});

test("the header of the note's sheet carries the sign, the body does not", () => {
  const sheet = tonightScoreSheetWords(better, {
    locale: "fr",
    at,
    hours: [],
  });
  const title = renderToStaticMarkup(createElement(ScoreSheetTitle, { sheet }));
  assert.match(title, /data-testid="tonight-score-sigil"/);
  const body = renderToStaticMarkup(
    createElement(ScoreSheetBody, { sheet, locale: "fr" }),
  );
  assert.ok(!body.includes("tonight-sigil"));
  assert.ok(!body.includes("tonight-score-uncertain"));
  const plain = tonightScoreSheetWords(left, { locale: "fr", at, hours: [] });
  assert.ok(
    !renderToStaticMarkup(
      createElement(ScoreSheetTitle, { sheet: plain }),
    ).includes("tonight-sigil"),
  );
  assert.ok(
    renderToStaticMarkup(
      createElement(NightSigilButton, {
        sigil: { label: "x" },
        onClick: () => {},
      }),
    ).includes('aria-label="x"'),
  );
});

test("the two stylesheets rules keep a 44 px zone and the warning colour", () => {
  const css = readFileSync(
    new URL("../../portal-app/styles/portal.css", import.meta.url),
    "utf8",
  );
  const rule = css.slice(css.indexOf(".tonight-sigil {"));
  const block = rule.slice(0, rule.indexOf("}"));
  assert.match(block, /width: 44px/);
  assert.match(block, /min-height: 44px/);
  assert.match(block, /color: var\(--warning\)/);
});
