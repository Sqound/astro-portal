import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createPlaceResourceService,
  PLACE_HORIZONS_RIGHT_ENFORCED,
  placeWriteAddsHorizon,
} from "../dist/api/place-resources.js";
import { OPEN_SOURCE_PROFILE } from "../dist/capabilities/profiles.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";

// HORIZON-RIGHTS-01: one horizon per place for everyone, several with
// « Planification avancée » (`planner.mosaic`). The service refuses a second
// horizon by itself (`403 capability_required`), whatever the screen showed;
// a place keeps the horizons it holds when the right is gone (renamed,
// resurveyed, removed: always open). Synthetic coordinates only.
//
// HORIZON-RIGHTS-02: the guard is off for this delivery
// (`PLACE_HORIZONS_RIGHT_ENFORCED`): the published apps would lose the
// refused horizon. Its tests run with the guard forced on; a last test proves
// that, off, a second horizon sent without the right is accepted and kept.

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-horizons.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const two = fixture.places.find((entry) => entry.case === "two-horizons");
const [balcon, jardin] = two.place.horizons;

const NOW = "2026-11-14T10:00:00.000Z";
// The service's clock after every gesture: an `editedAt` is never capped.
const SERVICE_NOW = "2026-11-15T10:00:00.000Z";
const later = (minutes) =>
  new Date(Date.parse(NOW) + minutes * 60_000).toISOString();

const body = (editedAt, extra = {}) => ({
  name: "Lieu de synthèse",
  latitude: 10,
  longitude: 20,
  timeZone: "UTC",
  editedAt,
  ...extra,
});

async function seedIdentity(driver, tenantId, userId) {
  await driver.run(
    "INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)",
    [tenantId, `Observatory ${tenantId}`, NOW],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "scrypt$test", NOW],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [randomUUID(), tenantId, userId, "owner", NOW],
  );
}

test("the pure rule: more than one horizon given, one of them not held", () => {
  const stored = { horizons: [balcon] };
  assert.equal(placeWriteAddsHorizon(null, "p", [balcon]), false);
  assert.equal(placeWriteAddsHorizon(null, "p", [balcon, jardin]), true);
  assert.equal(placeWriteAddsHorizon(stored, "p", [balcon, jardin]), true);
  assert.equal(placeWriteAddsHorizon(stored, "p", [jardin]), false);
  assert.equal(
    placeWriteAddsHorizon({ horizons: [balcon, jardin] }, "p", [
      jardin,
      balcon,
    ]),
    false,
  );
  assert.equal(placeWriteAddsHorizon(stored, "p", undefined), false);
});

async function exercise(driver) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  await seedIdentity(driver, tenantId, userId);
  const withRight = await createPlaceResourceService({
    driver,
    now: () => SERVICE_NOW,
    enforceHorizonRight: true,
  });
  const without = await createPlaceResourceService({
    driver,
    now: () => SERVICE_NOW,
    enforceHorizonRight: true,
    capabilities: { ...OPEN_SOURCE_PROFILE, "planner.mosaic": false },
  });
  const write = (service, placeId, value) =>
    service.write({ tenantId, userId, placeId, body: value });

  // Place at zero: the first horizon is everyone's.
  let answer = await write(
    without,
    "place-one",
    body(later(1), {
      horizons: [balcon],
    }),
  );
  assert.equal(answer.applied, true);
  assert.equal(answer.place.horizons.length, 1);

  // One horizon held, a second one given without the right: refused, the
  // place unchanged.
  await assert.rejects(
    write(without, "place-one", body(later(2), { horizons: [balcon, jardin] })),
    (error) =>
      error.status === 403 &&
      error.code === "capability_required" &&
      error.body.capability === "planner.mosaic",
  );
  assert.deepEqual(
    (await without.get({ tenantId, placeId: "place-one" })).horizons.map(
      (h) => h.id,
    ),
    [balcon.id],
  );

  // A new place given two horizons at once: refused too.
  await assert.rejects(
    write(without, "place-new", body(later(3), { horizons: [balcon, jardin] })),
    (error) => error.status === 403 && error.code === "capability_required",
  );

  // With the right: the second horizon is kept.
  answer = await write(
    withRight,
    "place-one",
    body(later(4), {
      horizons: [balcon, jardin],
    }),
  );
  assert.equal(answer.place.horizons.length, 2);

  // The right gone: the two horizons stay, renamed or resurveyed freely,
  // one removed freely; a third refused.
  answer = await write(
    without,
    "place-one",
    body(later(5), {
      horizons: [{ ...balcon, name: "Balcon nord" }, jardin],
    }),
  );
  assert.equal(answer.applied, true);
  assert.equal(answer.place.horizons.length, 2);
  await assert.rejects(
    write(
      without,
      "place-one",
      body(later(6), {
        horizons: [
          balcon,
          jardin,
          { ...jardin, id: "terrasse", name: "Terrasse" },
        ],
      }),
    ),
    (error) => error.status === 403 && error.code === "capability_required",
  );
  answer = await write(
    without,
    "place-one",
    body(later(7), {
      horizons: [jardin],
    }),
  );
  assert.equal(answer.place.horizons.length, 1);
  // A write without `horizons` (an application older than the field) asks
  // nothing: it writes into the horizons held.
  answer = await write(
    without,
    "place-one",
    body(later(8), {
      horizonMask: jardin.mask,
    }),
  );
  assert.equal(answer.applied, true);
  assert.equal(answer.place.horizons.length, 1);
}

test("a second horizon is refused by the service without the right, on scratch SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-place-rights-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  try {
    await applyMigrations(driver, "sqlite");
    await exercise(driver);
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
});

test("the guard is off for this delivery: a second horizon sent without the right is accepted and kept", async () => {
  assert.equal(PLACE_HORIZONS_RIGHT_ENFORCED, false);
  const directory = await mkdtemp(join(tmpdir(), "astro-place-rights-off-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  try {
    await applyMigrations(driver, "sqlite");
    const tenantId = randomUUID();
    const userId = randomUUID();
    await seedIdentity(driver, tenantId, userId);
    // The default service, as the routes build it, for an account without
    // « Planification avancée ».
    const without = await createPlaceResourceService({
      driver,
      now: () => SERVICE_NOW,
      capabilities: { ...OPEN_SOURCE_PROFILE, "planner.mosaic": false },
    });
    const write = (placeId, value) =>
      without.write({ tenantId, userId, placeId, body: value });
    let answer = await write(
      "place-one",
      body(later(1), { horizons: [balcon] }),
    );
    assert.equal(answer.place.horizons.length, 1);
    answer = await write(
      "place-one",
      body(later(2), { horizons: [balcon, jardin] }),
    );
    assert.equal(answer.applied, true);
    assert.deepEqual(
      (await without.get({ tenantId, placeId: "place-one" })).horizons.map(
        (h) => h.id,
      ),
      [balcon.id, jardin.id],
    );
    answer = await write(
      "place-new",
      body(later(3), { horizons: [balcon, jardin] }),
    );
    assert.equal(answer.applied, true);
    assert.equal(
      (await without.get({ tenantId, placeId: "place-new" })).horizons.length,
      2,
    );
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
});
