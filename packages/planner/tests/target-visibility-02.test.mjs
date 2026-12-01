// The verdict of « Prévisualiser » on the cases of the study, the pair really
// chosen, the badge « Idéal » / « Meilleur réglage de votre matériel ».
import assert from "node:assert/strict";
import test from "node:test";
import { visualSuitability } from "../src/planner.js";
import {
  targetPreviewVerdictTier,
  targetPreviewVisibility,
} from "../src/target-preview.js";
import {
  targetPreviewIdeal,
  targetPreviewIdealBadge,
} from "../src/target-preview-advice.js";
import {
  visualDataLink,
  visualDataLinkByDesignation,
} from "../src/visual-model.js";

// Sky-Watcher Skymax 127 (127 mm, 1 500 mm) with a Plössl of `focal` mm
// (52°), as `resolveEquipment` gives it.
const skymax = (focal = 25, filters = []) => {
  const magnification = 1500 / focal;
  return {
    mode: "visual",
    apertureMm: 127,
    focalLengthMm: 1500,
    eyepieceFocalLengthMm: focal,
    apparentFieldDegrees: 52,
    magnification,
    exitPupilMm: 127 / magnification,
    visualFieldDiameterDegrees: 52 / magnification,
    filters: filters.map((filter) => filter.name),
    filterProfiles: filters,
  };
};
const uhc = { id: "uhc", name: "UHC", family: "uhc" };
const oiii = { id: "oiii", name: "OIII", family: "oiii" };
const plossl = (focal) => ({
  id: `plossl-${focal}`,
  name: `Plössl ${focal} mm`,
  focalLengthMm: focal,
  apparentFieldDegrees: 52,
});

// The catalogue's rows (OpenNGC, `magnitudeBand` V; NGC 2175 as CATALOGUE-DATA-03
// leaves it: LBN 854's 40 x 30', the cluster's magnitude withheld), as the
// library has them.
const row = (id, designation, typeKey, magnitude, size) => ({
  id,
  designation,
  integratedMagnitude: magnitude,
  apparentSizeArcmin: size,
  skyTarget: { typeKey },
  tags: [],
});
const m42 = row(
  "openngc-ngc1976",
  "M 42",
  "Nébuleuse en émission",
  4,
  [90, 60],
);
const m13 = row(
  "openngc-ngc6205",
  "M 13",
  "Amas globulaire",
  5.8,
  [16.5, 16.5],
);
const m33 = row("openngc-ngc0598", "M 33", "Galaxie", 5.79, [62.09, 36.73]);
const m27 = row(
  "openngc-ngc6853",
  "M 27",
  "Nébuleuse planétaire",
  7.4,
  [6.7, 6.7],
);
const ngc2175 = row(
  "openngc-ngc2175",
  "NGC 2175",
  "Nébuleuse en émission",
  null,
  [40, 30],
);
const ngc2174 = row(
  "openngc-ngc2174",
  "NGC 2174",
  "Nébuleuse en émission",
  null,
  [40, 30],
);
// A faint emission nebula with a magnitude (B band), difficult under a
// Bortle 4 sky: the pair posed decides between difficult and unlikely.
const ic5070 = row(
  "openngc-ic5070",
  "IC 5070",
  "Nébuleuse en émission",
  8,
  [60, 50],
);
const veil = row(
  "openngc-ngc6960",
  "NGC 6960",
  "Rémanent de supernova",
  7,
  [210, 160],
);

const tierOf = (target, profile, bortleClass, sqm = null) =>
  targetPreviewVerdictTier(
    visualSuitability(target, profile, undefined, { bortleClass, sqm }),
    target,
  );

test("the study's cases: M 42 everywhere, M 13 in a city, M 33 difficult from Bortle 5", () => {
  for (const bortle of [1, 4, 5, 7, 8])
    assert.equal(
      tierOf(m42, skymax(), bortle).tier,
      "visible",
      `M 42 B${bortle}`,
    );
  assert.equal(tierOf(m13, skymax(), 8).tier, "visible");
  assert.equal(tierOf(m13, skymax(10), 8).tier, "visible");
  assert.equal(tierOf(m33, skymax(), 4).tier, "visible");
  for (const bortle of [5, 7, 8])
    assert.notEqual(
      tierOf(m33, skymax(), bortle).tier,
      "visible",
      `M 33 B${bortle}`,
    );
  // A filter does not help a galaxy.
  assert.notEqual(tierOf(m33, skymax(25, [uhc]), 5).tier, "visible");
});

test("M 27 stays visible in a city (a city target in the literature), its margin grows with an OIII", () => {
  const plain = visualSuitability(m27, skymax(), undefined, { bortleClass: 8 });
  const filtered = visualSuitability(m27, skymax(25, [oiii]), undefined, {
    bortleClass: 8,
  });
  assert.equal(targetPreviewVerdictTier(plain, m27).tier, "visible");
  assert.equal(targetPreviewVerdictTier(filtered, m27).tier, "visible");
  assert.ok(filtered.magnitudeMargin - plain.magnitudeMargin >= 1.9);
});

test("NGC 2175 has its own size and no magnitude: at best difficult, no link table left", () => {
  assert.deepEqual(visualDataLinkByDesignation, {});
  assert.equal(visualDataLink(ngc2175), null);
  assert.equal(visualDataLink(m42), null);
  for (const [bortle, sqm] of [
    [1, null],
    [4, null],
    [8, 18],
    [8, null],
  ])
    for (const filters of [[], [uhc]]) {
      const verdict = visualSuitability(
        ngc2175,
        skymax(25, filters),
        undefined,
        { bortleClass: bortle, sqm },
      );
      assert.equal(verdict.status, "unknown");
      assert.deepEqual(targetPreviewVerdictTier(verdict, ngc2175), {
        tier: "difficult",
        uncertain: "no-magnitude",
      });
    }
});

test("a nebula without a magnitude is difficult, never visible; a cluster without one says nothing", () => {
  const verdict = visualSuitability(ngc2174, skymax(), undefined, {
    bortleClass: 4,
  });
  assert.equal(verdict.status, "unknown");
  assert.deepEqual(targetPreviewVerdictTier(verdict, ngc2174), {
    tier: "difficult",
    uncertain: "no-magnitude",
  });
  const cluster = row("x", "X", "Amas ouvert", null, null);
  assert.equal(
    targetPreviewVerdictTier(
      visualSuitability(cluster, skymax(), undefined, { bortleClass: 4 }),
      cluster,
    ),
    null,
  );
  assert.equal(tierOf(veil, skymax(), 8).tier, "unlikely");
});

test("the pair judged is the one chosen: posing the UHC changes the verdict and the badge", () => {
  const inventory = { eyepieces: [plossl(25)], filters: [uhc] };
  const sky = { bortleClass: 4, sqm: 21.1 };
  const without = targetPreviewVisibility({
    target: ic5070,
    resolved: skymax(),
    sky,
    locale: "fr",
    inventory,
  });
  const withUhc = targetPreviewVisibility({
    target: ic5070,
    resolved: skymax(25, [uhc]),
    sky,
    locale: "fr",
    inventory,
  });
  assert.equal(without.tier, "difficult");
  assert.equal(without.uncertain, null);
  // The UHC owned but not posed: the card proposes it, no badge.
  assert.equal(without.ownChosen, false);
  assert.equal(without.advice.key, "filter");
  const card = targetPreviewIdeal({
    best: without.best,
    advice: without.advice,
    eyepieceName: "Plössl 25 mm",
    locale: "fr",
  });
  assert.equal(card.label, "Idéal avec votre matériel");
  assert.equal(card.line, "Plössl 25 mm + UHC · difficile");
  assert.equal(card.trial.filterIds[0], "uhc");
  assert.equal(
    targetPreviewIdealBadge({
      target: ic5070,
      tier: without.tier,
      ownChosen: without.ownChosen,
      locale: "fr",
    }),
    null,
  );
  // The UHC posed: the best of « Mon matériel », said by the small badge.
  assert.equal(withUhc.tier, "difficult");
  assert.equal(withUhc.ownChosen, true);
  assert.deepEqual(
    targetPreviewIdealBadge({
      target: ic5070,
      tier: withUhc.tier,
      ownChosen: withUhc.ownChosen,
      filters: [uhc],
      locale: "fr",
    }),
    { kind: "best", text: "Meilleur réglage de votre matériel" },
  );
  // « Idéal » only for a visible tier.
  const m42Visibility = targetPreviewVisibility({
    target: m42,
    resolved: skymax(),
    sky,
    locale: "fr",
    inventory,
  });
  assert.equal(m42Visibility.tier, "visible");
  assert.deepEqual(
    targetPreviewIdealBadge({
      target: m42,
      tier: m42Visibility.tier,
      ownChosen: m42Visibility.ownChosen,
      locale: "fr",
    }),
    { kind: "ideal", text: "Idéal" },
  );
});
