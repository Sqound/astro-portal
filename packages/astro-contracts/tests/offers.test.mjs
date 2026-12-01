import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  COMPLEMENT_OF,
  COMPLEMENT_SKUS,
  bundleOwned,
  complementPurchasable,
  grantingSkuOf,
  isComplementSku,
  offerOfSku,
  offerSaleState,
  offerToSell,
} from "../dist/offers.js";

const fixture = JSON.parse(
  await readFile(new URL("../fixtures/offer-to-sell.json", import.meta.url)),
);

test("the shared table (fixtures/offer-to-sell.json) replays", () => {
  assert.ok(fixture.cases.length >= 20);
  for (const { id, args, result } of fixture.cases)
    assert.deepEqual(offerSaleState(...args), result, id);
});

test("the table of the brief, row by row", () => {
  const row = (owned) => offerSaleState(owned);
  assert.deepEqual(row([]), {
    planning: "advanced_planning",
    pointing: "advanced_pointing",
    bundle: "buy",
  });
  assert.deepEqual(row(["advanced_planning"]), {
    planning: null,
    pointing: "advanced_pointing_complement",
    bundle: "totalIsPack",
  });
  assert.deepEqual(row(["advanced_pointing"]), {
    planning: "advanced_planning_complement",
    pointing: null,
    bundle: "totalIsPack",
  });
  for (const owned of [
    ["advanced_bundle"],
    ["advanced_planning", "advanced_pointing"],
    ["advanced_planning", "advanced_pointing_complement"],
    ["advanced_pointing", "advanced_planning_complement"],
  ]) {
    assert.deepEqual(row(owned), {
      planning: null,
      pointing: null,
      bundle: "owned",
    });
    assert.equal(bundleOwned(owned), true);
  }
  for (const subscription of ["synchronization", "synchronization_advanced"])
    assert.deepEqual(row([subscription]), {
      planning: "advanced_planning",
      pointing: "advanced_pointing",
      bundle: "buy",
    });
});

test("a complement grants the rights of its full product only", () => {
  assert.equal(
    grantingSkuOf("advanced_planning_complement"),
    "advanced_planning",
  );
  assert.equal(
    grantingSkuOf("advanced_pointing_complement"),
    "advanced_pointing",
  );
  assert.equal(grantingSkuOf("advanced_bundle"), "advanced_bundle");
  assert.equal(offerOfSku("advanced_planning_complement"), "planning");
  assert.equal(offerOfSku("advanced_bundle"), null);
  assert.deepEqual(COMPLEMENT_SKUS, [
    "advanced_planning_complement",
    "advanced_pointing_complement",
  ]);
  assert.equal(isComplementSku("advanced_planning"), false);
  assert.equal(COMPLEMENT_OF.pointing.requires, "planning");
});

test("a complement's checkout opens only when the other offer is owned", () => {
  assert.equal(
    complementPurchasable("advanced_pointing_complement", []),
    false,
  );
  assert.equal(
    complementPurchasable("advanced_pointing_complement", [
      "advanced_planning",
    ]),
    true,
  );
  assert.equal(
    complementPurchasable("advanced_pointing_complement", [
      "advanced_planning",
      "advanced_pointing",
    ]),
    false,
  );
  assert.equal(
    complementPurchasable("advanced_planning_complement", ["advanced_bundle"]),
    false,
  );
  assert.equal(complementPurchasable("advanced_bundle", []), true);
  assert.equal(offerToSell("other", []), null);
});
