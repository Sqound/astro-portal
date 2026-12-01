import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";

import {
  HeavyWorkBusyError,
  createHeavyWorkGate,
  heavyWorkGate,
  heavyWorkSettings,
  heavyWorkStats,
  isHeavyWorkBusy,
  resetHeavyWorkGate,
  runHeavyWork,
} from "portal/heavy-work/gate.js";
import { createSkyCutoutService } from "portal/sky-cutout/service.js";
import { createSkyTileMirror } from "portal/sky-tiles/mirror.js";
import { createTargetFieldImageService } from "portal/target-field-image/service.js";

import { createFakeHipsUpstream } from "./helpers/fake-hips-upstream.mjs";

// The process's gate of heavy work: its places, its line and its wait, the
// refusal past them, the place given back however a work ends, the line
// left by a client that went away, and the routes' services that answer a
// refusal with their own `503` code instead of failing.

/** A work that ends when told: `{ work, finish, fail, started }`. */
function held() {
  let finish;
  let fail;
  let started = false;
  const done = new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return {
    work: () => {
      started = true;
      return done;
    },
    finish: (value) => finish(value),
    fail: (error) => fail(error),
    get started() {
      return started;
    },
  };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Timers the test moves by hand. */
function manualTimers() {
  const timers = new Set();
  return {
    setTimer(callback, ms) {
      const timer = { callback, ms };
      timers.add(timer);
      return timer;
    },
    clearTimer(timer) {
      timers.delete(timer);
    },
    fire() {
      for (const timer of [...timers]) {
        timers.delete(timer);
        timer.callback();
      }
    },
    get count() {
      return timers.size;
    },
  };
}

test("no more works run at once than the gate has places", async () => {
  const gate = createHeavyWorkGate({ slots: 2, maxWaiting: 10 });
  const works = [held(), held(), held(), held()];
  const runs = works.map((one) => gate.run("sky-cutout", one.work));
  await turn();
  assert.deepEqual(
    works.map((one) => one.started),
    [true, true, false, false],
  );
  assert.equal(gate.stats().running, 2);
  assert.equal(gate.stats().waiting, 2);
  works[0].finish("a");
  await turn();
  // One place given back, one place taken: never three.
  assert.deepEqual(
    works.map((one) => one.started),
    [true, true, true, false],
  );
  assert.equal(gate.stats().running, 2);
  works[1].finish("b");
  works[2].finish("c");
  await turn();
  assert.equal(works[3].started, true);
  works[3].finish("d");
  assert.deepEqual(await Promise.all(runs), ["a", "b", "c", "d"]);
  const stats = gate.stats();
  assert.equal(stats.running, 0);
  assert.equal(stats.waiting, 0);
  assert.equal(stats.started, 4);
  assert.equal(stats.peakRunning, 2);
  assert.equal(stats.peakWaiting, 2);
  assert.equal(stats.kinds["sky-cutout"].started, 4);
});

test("past the length of its line, the gate refuses at once, with a pause to tell", async () => {
  const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 2 });
  const first = held();
  const running = gate.run("sky-cutout", first.work);
  const waiting = [held(), held()].map((one) =>
    gate.run("sky-cutout", one.work),
  );
  const refusedAt = performance.now();
  await assert.rejects(
    gate.run("sky-cutout", () => "never"),
    (error) => {
      assert.ok(error instanceof HeavyWorkBusyError);
      assert.ok(isHeavyWorkBusy(error));
      assert.equal(error.reason, "queue_full");
      assert.ok(error.retryAfterSeconds >= 2 && error.retryAfterSeconds <= 30);
      return true;
    },
  );
  assert.ok(performance.now() - refusedAt < 50, "refused without waiting");
  assert.equal(gate.stats().refused, 1);
  assert.equal(gate.stats().kinds["sky-cutout"].refused, 1);
  first.finish();
  await running;
  gate.stats();
  // The two that waited still run: the refusal took nothing from them.
  await turn();
  assert.equal(gate.stats().running, 1);
  void waiting;
});

test("a line of zero refuses whatever finds every place taken", async () => {
  const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 0 });
  const first = held();
  const running = gate.run("field-image", first.work);
  await assert.rejects(
    gate.run("field-image", () => 1),
    {
      reason: "queue_full",
    },
  );
  first.finish(1);
  assert.equal(await running, 1);
  assert.equal(await gate.run("field-image", () => 2), 2);
});

test("a request that waits past the gate's wait is refused and leaves the line", async () => {
  const timers = manualTimers();
  const gate = createHeavyWorkGate({
    slots: 1,
    maxWaiting: 4,
    maxWaitMs: 1000,
    ...timers,
  });
  const first = held();
  const running = gate.run("sky-cutout", first.work);
  const late = held();
  const waiting = gate.run("sky-cutout", late.work);
  assert.equal(timers.count, 1);
  timers.fire();
  await assert.rejects(waiting, { reason: "wait_exceeded" });
  assert.equal(gate.stats().waiting, 0);
  first.finish();
  await running;
  await turn();
  assert.equal(late.started, false, "a refused work never runs");
  assert.equal(gate.stats().running, 0);
});

test("a work that fails gives its place back, and the next one runs", async () => {
  const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 4 });
  const failing = held();
  const next = held();
  const first = gate.run("capture", failing.work);
  const second = gate.run("capture", next.work);
  failing.fail(new Error("decode failed"));
  await assert.rejects(first, /decode failed/);
  await turn();
  assert.equal(next.started, true);
  next.finish("ok");
  assert.equal(await second, "ok");
  const stats = gate.stats();
  assert.equal(stats.failed, 1);
  assert.equal(stats.running, 0);
  // A work that throws at once gives its place back too.
  await assert.rejects(
    gate.run("capture", () => {
      throw new Error("at once");
    }),
    /at once/,
  );
  assert.equal(gate.stats().running, 0);
});

test("a client that goes away leaves the line; one gone already is never queued", async () => {
  const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 4 });
  const first = held();
  const running = gate.run("sky-cutout", first.work);
  const client = new AbortController();
  const gone = held();
  const waiting = gate.run("sky-cutout", gone.work, { signal: client.signal });
  const after = held();
  const later = gate.run("sky-cutout", after.work);
  assert.equal(gate.stats().waiting, 2);
  client.abort();
  await assert.rejects(waiting, { reason: "aborted" });
  assert.equal(gate.stats().waiting, 1);
  first.finish();
  await running;
  await turn();
  assert.equal(gone.started, false, "the work of a client gone never runs");
  assert.equal(after.started, true, "the next one takes the place");
  after.finish();
  await later;
  assert.equal(gate.stats().abandoned, 1);
  const goneBefore = new AbortController();
  goneBefore.abort();
  await assert.rejects(
    gate.run("sky-cutout", () => "never", { signal: goneBefore.signal }),
    { reason: "aborted" },
  );
  assert.equal(gate.stats().running, 0);
  assert.equal(gate.stats().waiting, 0);
});

test("an accepted work waits in the background: never refused, never timed out", async () => {
  const timers = manualTimers();
  const gate = createHeavyWorkGate({
    slots: 1,
    maxWaiting: 0,
    maxWaitMs: 10,
    ...timers,
  });
  const first = held();
  const running = gate.run("sky-cutout", first.work);
  const capture = held();
  const background = gate.run("capture", capture.work, { background: true });
  assert.equal(timers.count, 0, "no wait ceiling for a background work");
  // The line is held by a background work: a request is still refused.
  await assert.rejects(
    gate.run("sky-cutout", () => 1),
    {
      reason: "queue_full",
    },
  );
  first.finish();
  await running;
  await turn();
  assert.equal(capture.started, true);
  capture.finish("processed");
  assert.equal(await background, "processed");
});

test("the settings come from the environment, with the measured defaults", () => {
  assert.deepEqual(heavyWorkSettings({}), {
    slots: 2,
    maxWaiting: 32,
    maxWaitMs: 20000,
  });
  assert.deepEqual(
    heavyWorkSettings({
      ASTRO_PORTAL_HEAVY_WORK_SLOTS: "3",
      ASTRO_PORTAL_HEAVY_WORK_QUEUE: "0",
      ASTRO_PORTAL_HEAVY_WORK_WAIT_MS: "5000",
    }),
    { slots: 3, maxWaiting: 0, maxWaitMs: 5000 },
  );
  assert.deepEqual(
    heavyWorkSettings({
      ASTRO_PORTAL_HEAVY_WORK_SLOTS: "0",
      ASTRO_PORTAL_HEAVY_WORK_QUEUE: "-1",
      ASTRO_PORTAL_HEAVY_WORK_WAIT_MS: "soon",
    }),
    { slots: 2, maxWaiting: 32, maxWaitMs: 20000 },
  );
});

test("the process has one gate, shared by every copy of the module", async () => {
  resetHeavyWorkGate();
  assert.equal(heavyWorkStats(), null);
  // Another instance of the module, as a route bundle of Next.js has.
  const copy = await import(
    `${new URL("../dist/heavy-work/gate.js", import.meta.url).href}?copy=${Date.now()}`
  );
  assert.equal(await runHeavyWork("capture", () => 7), 7);
  assert.equal(copy.heavyWorkGate(), heavyWorkGate());
  assert.equal(copy.heavyWorkStats().started, 1);
  resetHeavyWorkGate();
});

// ——— The services of the routes, under a full gate ———

const fullGate = async () => {
  throw new HeavyWorkBusyError("queue_full", 7);
};

test("a cutout the gate has no room for answers pending, with the gate's pause, and is not kept", async () => {
  const tile = await sharp({
    create: { width: 512, height: 512, channels: 3, background: "#406080" },
  })
    .jpeg()
    .toBuffer();
  const upstream = await createFakeHipsUpstream({ tileBody: () => tile });
  const directory = await mkdtemp(join(tmpdir(), "astro-heavy-cutout-"));
  try {
    const survey = {
      id: "dss-colour",
      hipsId: "TEST/dss-colour",
      format: "jpg",
      tileWidth: 512,
      maxOrder: 9,
      frame: "equatorial",
      upstreamRoot: upstream.url,
      upstreamRoots: [upstream.url],
    };
    const mirror = createSkyTileMirror({
      directory: join(directory, "tiles"),
      sleepImpl: () => Promise.resolve(),
      // Generous: the fake upstream is local, and a loaded machine (a whole gate
      // beside this file) can keep it from answering in 200 ms, which turned the
      // cutout « unavailable » and this test red.
      upstreamConnectTimeoutMs: 5000,
      upstreamTimeoutMs: 20_000,
    });
    const lines = [];
    const options = {
      directory: join(directory, "cutouts"),
      mirror,
      surveys: { "dss-colour": survey },
      log: (line) => lines.push(line),
      slowLogMs: () => 0,
    };
    const request = {
      surveyId: "dss-colour",
      raDegrees: 10.684,
      decDegrees: 41.269,
      fieldDegrees: 1,
      digits: 3,
      size: 640,
      height: 640,
      projection: "tan",
      rotationDegrees: 0,
      format: "jpg",
    };
    const busy = createSkyCutoutService({ ...options, heavyWork: fullGate });
    const refusedAt = performance.now();
    const refused = await busy.ensure(request);
    assert.deepEqual(refused, { status: "pending", retryAfterSeconds: 7 });
    assert.ok(performance.now() - refusedAt < 1000, "answered at once");
    assert.equal(upstream.requests?.length ?? 0, 0, "no tile was fetched");
    await busy.idle();
    assert.equal(lines.length, 0, "a refusal writes no line of its own");
    // With room, the same request is cut, through the gate.
    const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 1 });
    const open = createSkyCutoutService({ ...options, heavyWork: gate.run });
    const answer = await open.ensure(request);
    assert.equal(answer.status, "ready");
    assert.equal(answer.complete, true);
    assert.equal(gate.stats().kinds["sky-cutout"].started, 1);
    assert.equal(gate.stats().running, 0);
    await open.idle();
  } finally {
    await upstream.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});

test("a field image the gate has no room for is unavailable for the gate's pause, not paused as a failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astro-heavy-field-"));
  let fetched = 0;
  try {
    const service = createTargetFieldImageService({
      directory,
      fetch: async () => {
        fetched += 1;
        throw new Error("never reached");
      },
      heavyWork: fullGate,
    });
    const request = {
      targetId: "m31",
      raDegrees: 10.684,
      decDegrees: 41.269,
      fieldDegrees: 1,
    };
    assert.deepEqual(await service.ensure(request), {
      status: "unavailable",
      retryAfterSeconds: 7,
    });
    // Asked again: the field was not set aside, the gate is asked again.
    assert.deepEqual(await service.ensure(request), {
      status: "unavailable",
      retryAfterSeconds: 7,
    });
    assert.equal(fetched, 0);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});
