import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPlaceResourceService } from "../dist/api/place-resources.js";
import { nightSharePlanPayload } from "../dist/link/night-share.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { normalizePlanResourcePayload } from "../dist/persistence/planner-state-repository.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";

// Several horizons for one place, as the service keeps them
// (HORIZONS-01-MODEL; `v1.md` « Places », « Several horizons »): the horizons
// stored and their combined mask derived, the place stored before the field
// read as one « Horizon », the safeguard for an application older than the
// field, the bounds of a write; the plan's copy of its place (one horizon)
// and the night share. On SQLite and, when a throwaway database is given, on
// PostgreSQL.

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-horizons.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const caseOf = (list, name) => list.find((entry) => entry.case === name);
const two = caseOf(fixture.places, "two-horizons");
const legacy = caseOf(fixture.places, "stored-before");
const resurveyed = caseOf(fixture.maskWrites, "resurveyed");
const sameSky = caseOf(fixture.maskWrites, "same-sky");
const [balcon, jardin] = two.place.horizons;

const NOW = "2026-11-07T10:00:00.000Z";
const later = (minutes) =>
  new Date(Date.parse(NOW) + minutes * 60_000).toISOString();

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

const body = (editedAt, extra = {}) => ({
  name: "Maison",
  latitude: 45,
  longitude: 6,
  timeZone: "Europe/Paris",
  editedAt,
  ...extra,
});

async function exercise(driver) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  await seedIdentity(driver, tenantId, userId);
  const clock = { now: NOW };
  const service = await createPlaceResourceService({
    driver,
    now: () => clock.now,
  });
  const write = (placeId, value) =>
    service.write({ tenantId, userId, placeId, body: value });
  const get = (placeId) => service.get({ tenantId, placeId });

  // Two posts: the horizons kept, the mask derived (a stale one ignored).
  let answer = await write(
    "place-two",
    body(later(1), {
      horizons: [balcon, jardin],
      horizonMask: legacy.place.horizonMask,
    }),
  );
  assert.equal(answer.applied, true);
  assert.deepEqual(answer.place.horizons, [balcon, jardin]);
  assert.deepEqual(answer.place.horizonMask, two.combined);
  assert.deepEqual((await get("place-two")).horizonMask, two.combined);

  // An older application writes the same sky (without the dates): nothing
  // of the horizons changes.
  answer = await write(
    "place-two",
    body(later(2), { name: "Maison (renommée)", horizonMask: sameSky.mask }),
  );
  assert.equal(answer.place.name, "Maison (renommée)");
  assert.deepEqual(answer.place.horizons, sameSky.expected);
  assert.deepEqual(answer.place.horizonMask, two.combined);

  // It surveyed again: its mask goes to the first horizon, the second stays.
  answer = await write(
    "place-two",
    body(later(3), { horizonMask: resurveyed.mask }),
  );
  assert.deepEqual(answer.place.horizons, resurveyed.expected);

  // A place stored before the field (its details written as they were):
  // read with one horizon « Horizon », its mask unchanged.
  await driver.run(
    "INSERT INTO known_locations (id, tenant_id, client_id, details_json, created_at, updated_at, edited_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
    [
      randomUUID(),
      tenantId,
      "place-legacy",
      JSON.stringify({
        id: "place-legacy",
        name: "Mélèzes",
        latitude: 45,
        longitude: 6,
        timeZone: "Europe/Paris",
        horizonMask: legacy.place.horizonMask,
      }),
      NOW,
      NOW,
      NOW,
    ],
  );
  const stored = await get("place-legacy");
  assert.deepEqual(stored.horizons, [
    {
      id: "place-legacy:horizon",
      name: "Horizon",
      mask: legacy.place.horizonMask,
    },
  ]);
  assert.deepEqual(stored.horizonMask, legacy.place.horizonMask);
  // Written again by an older application: the same horizon, same id.
  answer = await write(
    "place-legacy",
    body(later(4), { name: "Mélèzes", horizonMask: resurveyed.mask }),
  );
  assert.deepEqual(
    answer.place.horizons.map(({ id, name }) => ({ id, name })),
    [{ id: "place-legacy:horizon", name: "Horizon" }],
  );
  assert.deepEqual(answer.place.horizonMask, resurveyed.mask);

  // A place without horizon keeps its mask as written (`null`).
  answer = await write("place-none", body(later(5), { horizonMask: null }));
  assert.deepEqual(answer.place.horizons, []);
  assert.equal(answer.place.horizonMask, null);

  // The import of a device's places: a recorded mask is one horizon.
  const imported = await service.importPlaces({
    tenantId,
    userId,
    body: {
      places: [
        {
          id: "place-imported",
          ...body(later(6), { horizonMask: legacy.place.horizonMask }),
        },
      ],
    },
  });
  assert.deepEqual(
    imported.places
      .find((entry) => entry.id === "place-imported")
      .horizons.map(({ id }) => id),
    ["place-imported:horizon"],
  );

  // The bounds of a write: six at most, each id once, each one whole.
  const refused = async (horizons, label) =>
    await assert.rejects(
      write("place-bad", body(later(7), { horizons })),
      (error) => {
        assert.equal(error.code, "invalid_request", label);
        return true;
      },
      label,
    );
  const post = (index) => ({ ...balcon, id: `post-${index}` });
  await refused([1, 2, 3, 4, 5, 6, 7].map(post), "seven horizons");
  await refused([balcon, { ...jardin, id: balcon.id }], "an id twice");
  await refused([{ ...balcon, name: " " }], "a blank name");
  await refused(
    [{ ...balcon, mask: { enabled: true, points: [] } }],
    "a mask of no point",
  );
  answer = await write(
    "place-six",
    body(later(8), { horizons: [1, 2, 3, 4, 5, 6].map(post) }),
  );
  assert.equal(answer.place.horizons.length, 6);
}

test("several horizons of a place, kept and derived, on scratch SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-place-horizons-"));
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

test(
  "several horizons of a place, kept and derived, on PostgreSQL",
  { skip: !process.env.ASTRO_PORTAL_TEST_DATABASE_URL },
  async () => {
    const databaseUrl = process.env.ASTRO_PORTAL_TEST_DATABASE_URL;
    if (!/\/astro_test(?:_[0-9a-z_]+)?(?:\?|$)/.test(databaseUrl))
      throw new Error(
        "ASTRO_PORTAL_TEST_DATABASE_URL must target astro_test or a throwaway astro_test_<name>.",
      );
    const resetSchema = async () => {
      const reset = PostgresDriver.open(databaseUrl);
      try {
        await reset.run("DROP SCHEMA public CASCADE");
        await reset.run("CREATE SCHEMA public");
      } finally {
        await reset.close();
      }
    };
    let driver;
    try {
      await resetSchema();
      driver = createDatabaseDriver({ databaseUrl });
      await applyMigrations(driver, "postgres");
      await exercise(driver);
    } finally {
      if (driver) await driver.close();
      await resetSchema();
    }
  },
);

const planPayload = (location) => ({
  id: "plan-1",
  date: "2026-11-07",
  name: "Nuit au jardin",
  items: [],
  location,
});

test("a plan keeps one horizon of its place: the copy of the first, or of the one it names", () => {
  const library = caseOf(fixture.planCopies, "first-by-default");
  assert.deepEqual(
    normalizePlanResourcePayload(planPayload(library.place)).location,
    library.expected,
  );
  const chosen = caseOf(fixture.planCopies, "chosen");
  assert.deepEqual(
    normalizePlanResourcePayload(
      planPayload({ ...chosen.place, horizon: { id: chosen.horizonId } }),
    ).location,
    chosen.expected,
  );
  // A copy written before the field is kept as it is.
  const before = caseOf(fixture.planCopies, "copy-written-before");
  assert.deepEqual(
    normalizePlanResourcePayload(planPayload(before.place)).location,
    before.expected,
  );
});

test("the night share carries the plan's horizon: the viewer reads the same mask and can name the post", () => {
  const frozen = caseOf(fixture.planCopies, "copy-already-made").expected;
  const shared = nightSharePlanPayload(planPayload(frozen)).location;
  assert.deepEqual(shared.horizon, { id: jardin.id, name: "Jardin" });
  assert.deepEqual(shared.horizonMask, frozen.horizonMask);
  assert.equal(
    "horizons" in nightSharePlanPayload(planPayload(two.place)).location,
    false,
  );
  const malformed = nightSharePlanPayload(
    planPayload({ ...frozen, horizon: { id: jardin.id, secret: "x" } }),
  ).location;
  assert.equal("horizon" in malformed, false);
});
