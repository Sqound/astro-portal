import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPlaceResourceService } from "../dist/api/place-resources.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";
import { withHorizonPointAltitude } from "../src/planner/horizon-editor.js";
import {
  combineHorizonMasks,
  horizonAltitude,
  horizonAtLeastSectors,
  horizonVisibilityAltitude,
  normaliseHorizonMask,
} from "../src/planner/horizon-mask.js";

// HORIZON-OBSTACLE-HAUT-CODE-02: a sector « au moins » (`atLeast: true`, the
// obstacle went past the top of every image of the tour). Additive: kept on
// the 10° grid, ignored when it is not `true`, counted by every visibility
// reader as hidden up to 90° (never clear sky above the bound), drawn at its
// bound, kept by the service, and a writer that does not know it loses
// nothing. Rules: `places-at-least.json`, read by the phone's suite too.

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/fixtures/places/places-at-least.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const mask = fixture.phoneWrites.mask;

test("atLeast is kept on the 10° grid, ignored when it is not true", () => {
  assert.deepEqual(horizonAtLeastSectors(mask), fixture.atLeastSectors);
  assert.deepEqual(normaliseHorizonMask(mask), mask);
  for (const point of fixture.lenient) {
    const read = normaliseHorizonMask({
      enabled: true,
      points: mask.points.map((entry, index) => (index === 0 ? point : entry)),
    });
    assert.equal("atLeast" in read.points[0], false, JSON.stringify(point));
  }
  // A coarser grid is resampled: no sector of it is « au moins ».
  const coarse = normaliseHorizonMask({
    enabled: true,
    points: Array.from({ length: 12 }, (_, index) => ({
      azimuth: index * 30,
      altitude: 40,
      atLeast: true,
    })),
  });
  assert.deepEqual(horizonAtLeastSectors(coarse), []);
});

test("a visibility reader counts a sector « au moins » as hidden up to 90°; the drawing keeps the bound", () => {
  for (const { azimuth, drawn, visibility } of fixture.visibility) {
    assert.equal(horizonAltitude(mask, azimuth), drawn, `drawn ${azimuth}`);
    assert.equal(
      horizonVisibilityAltitude(mask, azimuth),
      visibility,
      `visibility ${azimuth}`,
    );
  }
  // A mask without the field reads the same both ways, to the bit.
  const plain = {
    enabled: true,
    points: mask.points.map(({ atLeast: _bound, ...point }) => point),
  };
  for (let azimuth = 0; azimuth < 360; azimuth += 7.5)
    assert.equal(
      horizonVisibilityAltitude(plain, azimuth),
      horizonAltitude(plain, azimuth),
    );
});

test("the permissive combined mask takes the post that hides less", () => {
  const combined = combineHorizonMasks([
    fixture.phoneWrites,
    fixture.secondPost,
  ]);
  for (const index of fixture.combined.fromSecond)
    assert.deepEqual(
      combined.points[index],
      fixture.secondPost.mask.points[index],
    );
  for (const [azimuth, altitude] of Object.entries(fixture.combined.altitudeAt))
    assert.equal(horizonAltitude(combined, Number(azimuth)), altitude);
});

test("a point moved by hand is no longer « au moins »", () => {
  const moved = withHorizonPointAltitude(
    mask,
    18,
    70,
    new Date("2026-11-22T10:00:00.000Z"),
  );
  assert.equal("atLeast" in moved.points[18], false);
  assert.equal(moved.points[17].atLeast, true);
});

const NOW = "2026-11-22T10:00:00.000Z";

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
  const service = await createPlaceResourceService({ driver, now: () => NOW });
  const body = (minutes, extra) => ({
    name: "Maison",
    latitude: 45,
    longitude: -30,
    timeZone: "Etc/GMT+2",
    editedAt: new Date(Date.parse(NOW) + minutes * 60_000).toISOString(),
    ...extra,
  });
  const write = (placeId, value) =>
    service.write({ tenantId, userId, placeId, body: value });
  const get = (placeId) => service.get({ tenantId, placeId });

  // The phone's write, read back whole: the field kept.
  let answer = await write(
    "place-tour",
    body(1, { horizons: [fixture.phoneWrites] }),
  );
  assert.deepEqual(answer.place.horizons, [fixture.serviceReturns]);
  const read = await get("place-tour");
  assert.deepEqual(read.horizons, [fixture.serviceReturns]);
  assert.deepEqual(
    horizonAtLeastSectors(read.horizonMask),
    fixture.atLeastSectors,
  );

  // An application older than the field writes the same sky back without
  // it: the horizon keeps it.
  answer = await write(
    "place-tour",
    body(2, {
      horizonMask: {
        ...read.horizonMask,
        points: read.horizonMask.points.map(
          ({ atLeast: _bound, ...point }) => point,
        ),
      },
    }),
  );
  assert.deepEqual(
    horizonAtLeastSectors(answer.place.horizons[0].mask),
    fixture.atLeastSectors,
  );

  // `false` and `null` are « absent »; anything else is refused.
  const withPoint = (extra) => ({
    ...fixture.phoneWrites,
    mask: {
      ...mask,
      points: mask.points.map((point, index) =>
        index === 18 ? { ...point, ...extra } : point,
      ),
    },
  });
  for (const atLeast of [false, null]) {
    answer = await write(
      "place-false",
      body(3, { horizons: [withPoint({ atLeast })] }),
    );
    assert.equal("atLeast" in answer.place.horizons[0].mask.points[18], false);
  }
  await assert.rejects(
    write("place-bad", body(4, { horizons: [withPoint({ atLeast: "yes" })] })),
    (error) => error.code === "invalid_request",
  );
}

test("the service keeps atLeast and refuses what is not a boolean, on scratch SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-horizon-atleast-"));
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
