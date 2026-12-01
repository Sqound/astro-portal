import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPlanResourceService } from "../dist/api/plan-resources.js";
import {
  pendingPlanPermission,
  planStatusCountsTowardNight,
} from "../dist/capabilities/provider.js";
import { createDatabaseDriver } from "../dist/persistence/database.js";
import { applyMigrations } from "../dist/persistence/migration-runner.js";

// NIGHT-SEQ-1: « one plan at a time for a night » without advanced planning.
// Only a plan still planned or running holds its night -- a pending plan
// whose night was not closed on a device (`closedAs`); a plan that is over
// (executed, partial, abandoned, archived, or pending with a closure, as a
// plan finished on a phone and not debriefed yet stays) frees it for the
// next one. A plan taken up again (its closure taken away) holds its night
// again, which a later plan of the night still planned or running refuses.
// The numeric guard still counts every pending plan. Synthetic places only.

// After the evening of 2030-01-01, past midnight (UTC): the night has begun,
// so a device may close it.
const at = "2030-01-02T00:30:00.000Z";
const night = "2030-01-01";
const profile = (multiple, limit = 1000) => ({
  "planner.multiple": multiple,
  "planner.mosaic": false,
  "pointing.solve": false,
  "sync.plan_limit": limit,
  "gallery.private": false,
  "capture.variant_limit": 0,
  "analysis.logs": false,
  "analysis.progression": false,
  "storage.max_file_bytes": 0,
  "storage.quota_bytes": 0,
  "portal.invitations": false,
  "capture.count_limit": 9007199254740991,
  "capture.public": true,
  "history.retention_days": 7,
});

test("the shared rule: only a pending plan without a closure holds the night", () => {
  assert.equal(planStatusCountsTowardNight("pending"), true);
  assert.equal(planStatusCountsTowardNight("pending", undefined), true);
  for (const closedAs of ["executed", "partial", "abandoned", "archived"])
    assert.equal(planStatusCountsTowardNight("pending", closedAs), false);
  for (const status of ["executed", "partial", "abandoned", "archived"])
    assert.equal(planStatusCountsTowardNight(status), false);

  const ask = (plans, extra = {}, capabilities = profile(false)) =>
    pendingPlanPermission({ capabilities, plans, date: night, ...extra });
  const plan = (id, fields = {}) => ({
    id,
    date: night,
    status: "pending",
    ...fields,
  });
  assert.equal(ask([plan("a", { status: "executed" })]), "allowed");
  assert.equal(ask([plan("a", { status: "partial" })]), "allowed");
  assert.equal(ask([plan("a", { closedAs: "partial" })]), "allowed");
  assert.equal(ask([plan("a")]), "night");
  assert.equal(ask([plan("a", { closedAs: "partial" }), plan("b")]), "night");
  // A taken up again while B is planned: refused; once B is over: allowed.
  assert.equal(
    ask([plan("a", { closedAs: "partial" }), plan("b")], { planId: "a" }),
    "night",
  );
  assert.equal(
    ask(
      [plan("a", { closedAs: "partial" }), plan("b", { closedAs: "executed" })],
      {
        planId: "a",
      },
    ),
    "allowed",
  );
  // A plan written closed holds nothing.
  assert.equal(ask([plan("a")], { closedAs: "executed" }), "allowed");
  // The numeric guard is unchanged: a closed pending plan is still a slot.
  assert.equal(
    pendingPlanPermission({
      capabilities: profile(false, 1),
      plans: [plan("a", { closedAs: "partial" })],
      date: "2030-01-02",
    }),
    "guard",
  );
  assert.equal(
    pendingPlanPermission({
      capabilities: profile(false, 1),
      plans: [plan("a", { date: "2030-01-02" })],
      date: night,
      closedAs: "partial",
    }),
    "guard",
  );
  // Advanced planning: nothing changes.
  assert.equal(ask([plan("a"), plan("b")], {}, profile(true)), "allowed");
});

async function withPlanService(initial, run) {
  const directory = await mkdtemp(join(tmpdir(), "astro-plan-sequence-"));
  const driver = createDatabaseDriver({
    databasePath: join(directory, "portal.sqlite"),
  });
  try {
    await applyMigrations(driver, "sqlite");
    const tenantId = randomUUID(),
      userId = randomUUID();
    await driver.run(
      "INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)",
      [tenantId, "Site A", at],
    );
    await driver.run(
      "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
      [userId, `${userId}@example.test`, "test-only", at],
    );
    // The rights may change during the night (a purchase, an expiry).
    let capabilities = initial;
    const service = await createPlanResourceService({
      driver,
      entitlementProvider: {
        capabilitiesFor: async () => capabilities,
      },
      now: () => at,
    });
    // The plans are named (« a », « b »…); the service wants UUIDs.
    const ids = new Map();
    const idOf = (name) => {
      if (!ids.has(name)) ids.set(name, randomUUID());
      return ids.get(name);
    };
    const revisions = new Map();
    const write = async (name, { date = night, closedAs } = {}) => {
      const planId = idOf(name);
      const result = await service.write({
        tenantId,
        userId,
        planId,
        ifMatch: `"${revisions.get(planId) ?? 0}"`,
        payload: {
          id: name,
          date,
          name,
          status: "active",
          location: { name: "Site A", latitude: "45", longitude: "-30" },
          equipment: { mode: "imaging" },
          minAltitude: 30,
          items: [],
          ...(closedAs ? { closedAs } : {}),
        },
      });
      revisions.set(planId, result.resource.revision);
      return result;
    };
    const refusedForNight = (holders) => (error) => {
      assert.equal(error.code, "plan_limit_reached");
      assert.equal(error.status, 409);
      assert.equal(error.reason, "night");
      if (holders)
        assert.deepEqual(error.otherPlans.map((p) => p.name).sort(), holders);
      return true;
    };
    const stored = async () =>
      (
        await driver.query(
          "SELECT name AS id, status, settings_json, deleted_at FROM plans WHERE tenant_id = ? ORDER BY name",
          [tenantId],
        )
      ).rows;
    await run({
      driver,
      service,
      tenantId,
      write,
      refusedForNight,
      stored,
      setCapabilities: (next) => {
        capabilities = next;
      },
    });
  } finally {
    await driver.close();
    await rm(directory, { force: true, recursive: true });
  }
}

for (const closedAs of ["executed", "partial", "archived"]) {
  test(`a plan closed on a device as ${closedAs} (still pending for the service) frees its night`, async () => {
    await withPlanService(profile(false), async ({ write }) => {
      await write("a");
      await write("a", { closedAs });
      assert.equal((await write("b")).created, true);
    });
  });
}

test("a plan still planned holds its night: the next one is refused and named", async () => {
  await withPlanService(profile(false), async ({ write, refusedForNight }) => {
    await write("a");
    await assert.rejects(write("b"), refusedForNight(["a"]));
    // Another night is not in the way.
    assert.equal((await write("c", { date: "2030-01-02" })).created, true);
  });
});

for (const status of ["executed", "partial"]) {
  test(`a plan debriefed ${status} frees its night`, async () => {
    await withPlanService(profile(false), async ({ driver, write }) => {
      const first = await write("a");
      await driver.run("UPDATE plans SET status = ? WHERE id = ?", [
        status,
        first.resource.id,
      ]);
      assert.equal((await write("b")).created, true);
    });
  });
}

test("the numeric guard still counts a pending plan closed on a device", async () => {
  await withPlanService(profile(false, 1), async ({ write }) => {
    await write("a");
    await write("a", { closedAs: "partial" });
    await assert.rejects(write("b", { date: "2030-01-03" }), (error) => {
      assert.equal(error.code, "plan_limit_reached");
      assert.equal(error.reason, "guard");
      return true;
    });
  });
});

test("a plan taken up again is refused while a later plan of its night is planned, accepted once that plan is over", async () => {
  await withPlanService(
    profile(false),
    async ({ write, refusedForNight, stored }) => {
      await write("a");
      await write("a", { closedAs: "partial" });
      await write("b");
      // « Reprendre la nuit » on A while B is planned: refused, B named,
      // A kept closed.
      await assert.rejects(write("a"), refusedForNight(["b"]));
      const [a] = (await stored()).filter((row) => row.id === "a");
      assert.equal(JSON.parse(a.settings_json).closedAs, "partial");
      // B runs, then is over: A may be taken up again; B stays over.
      await write("b", { closedAs: "executed" });
      await write("a");
      const rows = await stored();
      assert.equal(
        JSON.parse(rows.find((row) => row.id === "a").settings_json).closedAs,
        undefined,
      );
      assert.equal(
        JSON.parse(rows.find((row) => row.id === "b").settings_json).closedAs,
        "executed",
      );
      // Never two plans running: with A running again, a third is refused.
      await assert.rejects(write("c"), refusedForNight(["a"]));
    },
  );
});

test("a plan debriefed (frozen) is not taken up again: the refusal is unchanged", async () => {
  await withPlanService(profile(false), async ({ driver, write }) => {
    const first = await write("a");
    await write("a", { closedAs: "partial" });
    await driver.run("UPDATE plans SET status = ? WHERE id = ?", [
      "partial",
      first.resource.id,
    ]);
    await assert.rejects(write("a"), (error) => {
      assert.notEqual(error.code, "plan_limit_reached");
      assert.equal(error.status, 409);
      return true;
    });
  });
});

test("past midnight the night is still the evening's: same date refused, the next date is another night", async () => {
  await withPlanService(profile(false), async ({ write, refusedForNight }) => {
    await write("a");
    // Created at 00:30 for the night of the evening: refused while A runs.
    await assert.rejects(write("b"), refusedForNight(["a"]));
    // Dated with the day after midnight: another night, as before.
    assert.equal((await write("d", { date: "2030-01-02" })).created, true);
    await write("a", { closedAs: "executed" });
    assert.equal((await write("b")).created, true);
  });
});

test("advanced planning bought during the night: two plans planned, A taken up again; nothing changes", async () => {
  await withPlanService(
    profile(false),
    async ({ write, setCapabilities, refusedForNight }) => {
      await write("a");
      await assert.rejects(write("b"), refusedForNight(["a"]));
      setCapabilities(profile(true));
      assert.equal((await write("b")).created, true);
      await write("a", { closedAs: "partial" });
      assert.equal((await write("c")).created, true);
      // Taken up again while B and C are planned: allowed with the right.
      await write("a");
    },
  );
});

test("advanced planning lapsing during the night deletes nothing; nothing new while a plan is planned", async () => {
  await withPlanService(
    profile(true),
    async ({ write, setCapabilities, refusedForNight, stored }) => {
      await write("a");
      await write("b");
      setCapabilities(profile(false));
      // Both plans stay, untouched.
      const rows = await stored();
      assert.deepEqual(
        rows.map((row) => [row.id, row.status, row.deleted_at]),
        [
          ["a", "pending", null],
          ["b", "pending", null],
        ],
      );
      // Nothing new for the night while one of them is planned.
      await assert.rejects(write("c"), refusedForNight(["a", "b"]));
      // A is over: B still holds the night; A is not taken up while B is
      // planned.
      await write("a", { closedAs: "partial" });
      await assert.rejects(write("c"), refusedForNight(["b"]));
      await assert.rejects(write("a"), refusedForNight(["b"]));
      // Both over: the night is free again.
      await write("b", { closedAs: "executed" });
      assert.equal((await write("c")).created, true);
      assert.equal((await stored()).length, 3);
    },
  );
});
