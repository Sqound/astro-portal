import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { shippedLocales } from "portal/locales.js";
import { message } from "portal/i18n.js";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";
import { recommendationFilteredCards } from "../src/recommendations.js";
import { targetDoneIndex } from "../src/target-done-state.js";

// ALREADY-CAPTURED-FILTER-01, the portal: the bookmark in three states on the
// cards of the Planifier and the Catalogue, the « Déjà faite » filter of both,
// the legend of the Catalogue's ⓘ, in the ten languages.

await registerJsx();
const {
  TargetDoneContext,
  TargetDoneLegend,
  TargetDoneMark,
  targetDoneFilterOptions,
  useTargetDoneState,
} = await import("planner/components/TargetDoneMark.js");

const render = (element) => renderToStaticMarkup(element);
const css = await readFile(
  new URL("../../portal-app/styles/portal.css", import.meta.url),
  "utf8",
);
const page = await readFile(
  new URL("../src/components/PlannerPage.js", import.meta.url),
  "utf8",
);

test("the bookmark names its state and is drawn for a target done only", () => {
  for (const [state, key] of [
    ["photo", "plannerAlreadyCaptured"],
    ["visual", "plannerAlreadyObserved"],
    ["both", "plannerAlreadyBoth"],
  ]) {
    const html = render(createElement(TargetDoneMark, { state, locale: "fr" }));
    assert.match(html, new RegExp(`class="target-done-mark is-${state}"`));
    assert.match(html, new RegExp(`aria-label="${message("fr", key)}"`));
  }
  assert.equal(
    render(createElement(TargetDoneMark, { state: "none", locale: "fr" })),
    "",
  );
  // Beside its words (legend), the mark is silent.
  assert.match(
    render(
      createElement(TargetDoneMark, {
        state: "photo",
        locale: "fr",
        label: false,
      }),
    ),
    /aria-hidden="true"/,
  );
});

test("by day the colour says it, in the red mode the shape", () => {
  const rule = (selector) => {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, selector);
    return css.slice(start, css.indexOf("}", start));
  };
  // Gold photographed (the old mark's gold), violet observed, violet bands
  // over the gold for both.
  assert.match(rule(".target-done-mark-shape"), /fill: var\(--accent\)/);
  assert.match(
    rule(".target-done-mark.is-visual .target-done-mark-shape"),
    /fill: var\(--visual-accent\)/,
  );
  assert.match(rule(".target-done-mark-bands"), /fill: var\(--visual-accent\)/);
  assert.match(
    rule(".target-done-mark.is-both .target-done-mark-bands"),
    /display: inline/,
  );
  assert.match(css, /--visual-accent: #c58bef;/);
  // Red mode: observed and both lose the solid shape and show bands and the
  // outline; both also the solid upper-left half; photographed stays solid.
  const night = css.slice(
    css.indexOf('html[data-night-mode="on"] .target-done-mark'),
    css.indexOf(".planner-target-done-mark {"),
  );
  assert.match(
    night,
    /\.target-done-mark\.is-visual \.target-done-mark-shape,\s*html\[data-night-mode="on"\] \.target-done-mark\.is-both \.target-done-mark-shape \{\s*display: none;/,
  );
  assert.match(night, /\.target-done-mark\.is-both \.target-done-mark-half/);
  assert.doesNotMatch(night, /is-photo/);
});

test("a card reads its state from the planner's one index", () => {
  const index = targetDoneIndex({
    capturedKeys: ["M 31"],
    history: [{ id: "m42", outcome: "observed", mode: "visual" }],
  });
  const Probe = ({ target }) => useTargetDoneState(target);
  const read = (target, value = index) =>
    render(
      createElement(
        TargetDoneContext.Provider,
        { value },
        createElement(Probe, { target }),
      ),
    );
  assert.equal(read({ id: "ngc-224", designation: "M31" }), "photo");
  assert.equal(read({ id: "m42", designation: "M42" }), "visual");
  assert.equal(read({ id: "m45", designation: "M45" }), "none");
  assert.equal(read({ id: "m42" }, null), "none");
});

test("the Planifier list: each value keeps the right targets, « Pas encore » none done", () => {
  const index = targetDoneIndex({
    capturedKeys: ["M31", "M45"],
    history: [
      { id: "m42", outcome: "observed", mode: "visual" },
      { id: "m45", outcome: "done", mode: "visual" },
    ],
  });
  const cards = ["m31", "m42", "m45", "ngc7000"].map((id) => ({
    target: { id, designation: id.toUpperCase() },
  }));
  const kept = (done) =>
    recommendationFilteredCards({ cards, done, doneIndex: index }).map(
      (card) => card.target.id,
    );
  assert.deepEqual(kept(""), ["m31", "m42", "m45", "ngc7000"]);
  assert.deepEqual(kept("photo"), ["m31", "m45"]);
  assert.deepEqual(kept("visual"), ["m42", "m45"]);
  assert.deepEqual(kept("both"), ["m45"]);
  assert.deepEqual(kept("none"), ["ngc7000"]);
});

test("the five values and the legend, in the ten languages", () => {
  for (const locale of shippedLocales()) {
    const options = targetDoneFilterOptions(locale);
    assert.deepEqual(
      options.map(([value]) => value),
      ["", "photo", "visual", "both", "none"],
    );
    for (const [, label] of options)
      assert.ok(label && !label.startsWith("planner"), `${locale}: ${label}`);
    for (const key of [
      "plannerTargetDone",
      "plannerTargetDoneLegend",
      "plannerAlreadyObserved",
      "plannerAlreadyBoth",
    ])
      assert.notEqual(message(locale, key), key, `${locale}: ${key}`);
    const legend = render(createElement(TargetDoneLegend, { locale }));
    assert.match(
      legend,
      new RegExp(message(locale, "plannerTargetDoneLegend")),
    );
    for (const state of ["photo", "visual", "both"])
      assert.match(legend, new RegExp(`data-state="${state}"`));
  }
  assert.equal(message("fr", "plannerTargetDone"), "Déjà faite");
  assert.equal(message("fr", "plannerTargetDoneNone"), "Pas encore");
});

test("the filter sits in both lists of filters, the mark on both cards, the legend in the ⓘ, nothing in Ce soir", async () => {
  // The Planifier's list and the Catalogue each carry one « Déjà faite »
  // select.
  assert.equal(page.match(/data-target-done-filter=""/g).length, 2);
  assert.match(page, /className="planner-target-done-mark"/);
  assert.match(page, /`planner-target-catalogue-done-mark\$\{/);
  // A card without a picture wears it above its catalogue line.
  assert.match(page, /<CatalogueDoneMark[^>]*inline/s);
  assert.match(page, /<TargetDoneLegend locale=\{locale\} \/>/);
  // The catalogue asks the service with the reader's keys.
  assert.match(page, /targetDoneQuery\(doneIndex, done\)/);
  const tonight = await readFile(
    new URL("../src/components/TonightPage.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(tonight, /TargetDone|target-done/);
});

test("the captures of the space are read page after page, their targets named", async () => {
  const { loadSpaceCapturedKeys } =
    await import("../src/target-done-client.js");
  const asked = [];
  const pages = {
    "": {
      captures: [{ targetIds: ["ngc-224"] }, { targetIds: [] }],
      hasMore: true,
      nextBefore: "c2",
    },
    c2: {
      captures: [
        {
          targetIds: ["m42"],
          targets: [{ id: "m42", designation: "M 42", aliases: ["NGC 1976"] }],
        },
      ],
      hasMore: false,
      nextBefore: null,
    },
  };
  const keys = await loadSpaceCapturedKeys({
    read: async (path) => {
      asked.push(path);
      return pages[
        new URL(path, "https://portal.invalid").searchParams.get("before") || ""
      ];
    },
  });
  assert.deepEqual(keys, ["ngc-224", "m42", "m42", "M 42", "NGC 1976"]);
  assert.deepEqual(asked, [
    "/api/v1/captures?limit=200&order=recent",
    "/api/v1/captures?limit=200&order=recent&before=c2",
  ]);
});
