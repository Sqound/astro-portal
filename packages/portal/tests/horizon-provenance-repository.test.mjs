import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPlaceResourceService } from "../dist/api/place-resources.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { PostgresDriver } from "../dist/persistence/postgres-driver.js";

// HORIZON-PROVENANCE-01: the service keeps `surveyMethod` / `surveyQuality`
// on a point and `lastSurvey` on a horizon, refuses what is not one, and
// still reads and writes a place that has none of them. SQLite and, when a
// throwaway database is given, PostgreSQL. No migration: horizons live in the
// place's JSON details.

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-provenance.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const horizonOf = (id) => fixture.horizons.find((entry) => entry.id === id);
const auto = horizonOf("h-auto");
const hand = horizonOf("h-hand");

const NOW = "2026-11-13T10:00:00.000Z";
const later = (minutes) =>
  new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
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
  await driver.run(
    "INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)",
    [tenantId, "Observatory", NOW],
  );
  await driver.run(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
    [userId, `${userId}@example.test`, "scrypt$test", NOW],
  );
  await driver.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [randomUUID(), tenantId, userId, "owner", NOW],
  );
  const service = await createPlaceResourceService({
    driver,
    now: () => NOW,
  });
  const write = (placeId, value) =>
    service.write({ tenantId, userId, placeId, body: value });
  const get = (placeId) => service.get({ tenantId, placeId });

  // Written and read back whole: the provenance of the points and the summary.
  let answer = await write(
    "place-prov",
    body(later(1), { horizons: [hand, auto] }),
  );
  assert.deepEqual(answer.place.horizons, [hand, auto]);
  assert.equal(answer.place.horizons[1].lastSurvey.panels, 12);
  assert.deepEqual((await get("place-prov")).horizons, [hand, auto]);
  // The combined mask keeps the lowest point with its provenance.
  const high = {
    id: "h-high",
    name: "Toit",
    mask: {
      enabled: true,
      points: Array.from({ length: 36 }, (_, index) => ({
        azimuth: index * 10,
        altitude: 40,
      })),
    },
  };
  answer = await write(
    "place-comb",
    body(later(1), { horizons: [high, auto] }),
  );
  assert.equal(answer.place.horizonMask.points[5].surveyMethod, "auto-mount");
  assert.equal(answer.place.horizonMask.points[5].surveyQuality, "uncertain");
  assert.equal(answer.place.horizonMask.points[8].surveyQuality, "sure");

  // An application older than the field writes the same sky: nothing is lost.
  answer = await write(
    "place-prov",
    body(later(2), {
      horizonMask: (await get("place-prov")).horizonMask,
    }),
  );
  assert.deepEqual(answer.place.horizons, [hand, auto]);

  // It surveyed again: the first horizon takes the mask; the second, which
  // that did not touch, keeps its `lastSurvey`; the first, whose sky changed,
  // loses the one it had.
  const sky = structuredClone((await get("place-prov")).horizonMask);
  sky.points[0] = { azimuth: 0, altitude: 33, surveyedAt: later(3) };
  const withSummary = {
    ...hand,
    lastSurvey: {
      at: hand.mask.points[18].surveyedAt,
      method: "manual",
      panels: 0,
    },
  };
  await write("place-old", body(later(3), { horizons: [withSummary, auto] }));
  answer = await write("place-old", body(later(4), { horizonMask: sky }));
  assert.equal("lastSurvey" in answer.place.horizons[0], false);
  assert.equal(answer.place.horizons[0].mask.points[0].altitude, 33);
  assert.deepEqual(answer.place.horizons[1], auto);

  // A place written without any of the new fields reads as before.
  answer = await write(
    "place-plain",
    body(later(5), {
      horizons: [
        {
          id: "h-plain",
          name: "Cour",
          mask: {
            enabled: true,
            points: Array.from({ length: 36 }, (_, index) => ({
              azimuth: index * 10,
              altitude: 2,
              ...(index === 18 ? { surveyedAt: later(5) } : {}),
            })),
          },
        },
      ],
    }),
  );
  assert.equal("lastSurvey" in answer.place.horizons[0], false);
  assert.equal(
    "surveyMethod" in answer.place.horizons[0].mask.points[18],
    false,
  );

  // What is not provenance is refused.
  const refused = async (horizons, label) =>
    await assert.rejects(
      write("place-bad", body(later(6), { horizons })),
      (error) => {
        assert.equal(error.code, "invalid_request", label);
        return true;
      },
      label,
    );
  const withPoint = (extra) => ({
    ...hand,
    mask: {
      ...hand.mask,
      points: hand.mask.points.map((point, index) =>
        index === 18 ? { ...point, ...extra } : point,
      ),
    },
  });
  await refused([withPoint({ surveyMethod: "drone" })], "an unknown method");
  await refused([withPoint({ surveyQuality: "great" })], "an unknown quality");
  for (const lastSurvey of [
    { ...auto.lastSurvey, method: "drone" },
    { ...auto.lastSurvey, panels: -1 },
    { ...auto.lastSurvey, panels: 1.5 },
    { ...auto.lastSurvey, at: "hier" },
    { ...auto.lastSurvey, azimuthSource: "gps" },
    "now",
  ])
    await refused([{ ...auto, lastSurvey }], JSON.stringify(lastSurvey));
  // `null` is « none ».
  answer = await write(
    "place-null",
    body(later(7), { horizons: [{ ...hand, lastSurvey: null }] }),
  );
  assert.equal("lastSurvey" in answer.place.horizons[0], false);
}

test("the provenance of a survey, kept and refused, on scratch SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-horizon-prov-"));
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
  "the provenance of a survey, kept and refused, on PostgreSQL",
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
