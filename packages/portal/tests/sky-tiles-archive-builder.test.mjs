import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { getPriority, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  archiveBuilderNiceness,
  createCpuPacer,
  createProcessArchiveBuilder,
} from "portal/sky-tiles/archive-builder.js";
import { archiveTileAddresses } from "portal/sky-tiles/geometry.js";
import { createSkyTileMirror } from "portal/sky-tiles/mirror.js";
import { createSkyBackdropPreparer } from "portal/sky-tiles/prepare.js";
import { readUstarEntries } from "portal/sky-tiles/tar.js";

import cpuHeavyFetch from "./helpers/cpu-heavy-fetch.mjs";
import { createFakeHipsUpstream } from "./helpers/fake-hips-upstream.mjs";

// OFFLINE-PACK-RESILIENCE-01 (08/11/2026): preparing the « comfort » tier took
// the whole of the hosted container's half processor for three minutes, its
// liveness probe went unanswered and the container was restarted in the
// middle of every phone's download. The archives are now built by a child
// process at the lowest priority; here, each tile's fetch costs the processor
// what it costs there (`cpu-heavy-fetch.mjs`), and an ordinary request — the
// stand-in for the probe — is timed while a tier is prepared.

const cpuHeavyFetchModule = join(
  dirname(fileURLToPath(import.meta.url)),
  "helpers",
  "cpu-heavy-fetch.mjs",
);
const spinMs = 120;
process.env.ASTRO_TEST_FETCH_CPU_MS = String(spinMs);

const survey = {
  id: "dss-colour",
  format: "jpg",
  maxOrder: 9,
  upstreamRoot: "https://cds.invalid/hips/",
  upstreamRoots: ["https://cds.invalid/hips/"],
};
// The low-order archive alone at delta 1: the twelve tiles of order 0.
const tinyTier = [{ id: "tiny", maxOrder: 0 }];

function tempDirectory(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

function removeTempDirectory(directory) {
  return rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 50,
  });
}

/** A builder factory whose instance the test can see (its child's pid). */
function observedBuilder(options) {
  const factory = createProcessArchiveBuilder(options);
  const seen = { instance: null };
  return {
    seen,
    archiveBuilder: (hooks) => {
      seen.instance = factory(hooks);
      return seen.instance;
    },
  };
}

const probeClient = join(
  dirname(fileURLToPath(import.meta.url)),
  "helpers",
  "probe-client.mjs",
);

/** The probe's stand-in: a server here answering `ok` at once, asked every
 * 20 ms from another process — as the platform asks — while [run] runs.
 * Resolves with the slowest answer. */
async function slowestAnswerDuring(run) {
  const server = createServer((request, response) => response.end("ok"));
  await new Promise((resolvePromise) =>
    server.listen(0, "127.0.0.1", resolvePromise),
  );
  const probe = fork(probeClient, [
    `http://127.0.0.1:${server.address().port}/healthz`,
  ]);
  const report = new Promise((resolvePromise) =>
    probe.on("message", (message) => {
      if (message?.slowest !== undefined) resolvePromise(message.slowest);
    }),
  );
  await new Promise((resolvePromise) => probe.once("message", resolvePromise));
  try {
    await run();
  } finally {
    probe.send("stop");
  }
  const slowest = await report;
  await new Promise((resolvePromise) => server.close(resolvePromise));
  return slowest;
}

async function prepareTinyTier(mirror) {
  const preparer = createSkyBackdropPreparer({
    mirror,
    survey: () => survey,
    tiers: tinyTier,
    archiveChunkDelta: 1,
    meanTileBytesByOrder: { 0: 2000 },
  });
  try {
    const started = await preparer.prepare("tiny");
    assert.equal(started.state, "running");
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const state = await preparer.status("tiny");
      if (state.state === "complete") return state;
      assert.ok(
        ["running", "queued"].includes(state.state),
        `${state.state} (${state.reason})`,
      );
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
    }
  } finally {
    preparer.dispose();
  }
}

test("built on the event loop, a preparation whose tiles cost the processor holds an ordinary request (the incident)", async (t) => {
  const directory = await tempDirectory("astro-builder-inline-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      fetchImpl: cpuHeavyFetch,
    });
    const slowest = await slowestAnswerDuring(() => prepareTinyTier(mirror));
    t.diagnostic(`slowest answer: ${Math.round(slowest)} ms`);
    assert.ok(
      slowest >= spinMs * 0.8,
      `the slowest answer took ${Math.round(slowest)} ms`,
    );
  } finally {
    await removeTempDirectory(directory);
  }
});

test("built by the builder process, the same preparation leaves an ordinary request answered at once", async (t) => {
  const directory = await tempDirectory("astro-builder-process-");
  const { seen, archiveBuilder } = observedBuilder({
    directory,
    concurrency: 4,
    cpuShare: 1,
    fetchModule: cpuHeavyFetchModule,
  });
  const mirror = createSkyTileMirror({
    directory,
    concurrency: 4,
    archiveBuilder,
  });
  try {
    let niceness = null;
    const slowest = await slowestAnswerDuring(async () => {
      const done = prepareTinyTier(mirror);
      // While it builds, the child runs at the lowest priority.
      for (let attempt = 0; attempt < 200 && niceness === null; attempt += 1) {
        if (seen.instance?.pid) niceness = getPriority(seen.instance.pid);
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
      }
      const state = await done;
      assert.deepEqual(state.archives, { ready: 1, total: 1 });
    });
    t.diagnostic(`slowest answer: ${Math.round(slowest)} ms`);
    assert.equal(niceness, archiveBuilderNiceness);
    assert.ok(
      slowest < spinMs * 0.6,
      `the slowest answer took ${Math.round(slowest)} ms (a tile costs ${spinMs} ms)`,
    );
  } finally {
    mirror.dispose();
    await removeTempDirectory(directory);
  }
});

test("an archive built by the builder process is the one built here, and the service's mirror counts its bytes", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 300 });
  const directory = await tempDirectory("astro-builder-same-");
  const reference = await tempDirectory("astro-builder-reference-");
  const testSurvey = {
    ...survey,
    upstreamRoot: upstream.url,
    upstreamRoots: [upstream.url],
  };
  const added = [];
  const factory = createProcessArchiveBuilder({ directory, concurrency: 4 });
  const mirror = createSkyTileMirror({
    directory,
    concurrency: 4,
    archiveBuilder: (hooks) =>
      factory({
        bytesAdded: (delta) => {
          added.push(delta);
          hooks.bytesAdded(delta);
        },
      }),
  });
  const address = { order: 3, chunkOrder: 1, chunkPix: 2 };
  const request = {
    survey: testSurvey,
    ...address,
    addresses: archiveTileAddresses(address, {
      maxOrder: testSurvey.maxOrder,
      archiveChunkDelta: 2,
    }),
  };
  try {
    const begun = await mirror.buildArchive(request);
    assert.equal(begun.status, "building");
    const built = await begun.build.promise;
    assert.equal(begun.build.done, begun.build.total);
    const ready = await mirror.ensureArchive(request);
    assert.equal(ready.status, "ready");
    assert.equal(ready.size, built.size);

    const inline = createSkyTileMirror({ directory: reference });
    const local = await inline.buildArchive(request);
    const localBuilt = await local.build.promise;
    const entries = readUstarEntries(await readFile(ready.path));
    const localEntries = readUstarEntries(await readFile(localBuilt.path));
    assert.equal(entries.length, 16);
    assert.deepEqual(
      entries.map((entry) => [entry.name, entry.data.toString("hex")]),
      localEntries.map((entry) => [entry.name, entry.data.toString("hex")]),
    );
    // Sixteen tiles and the archive itself, reported to the service.
    assert.equal(
      added.reduce((sum, delta) => sum + delta, 0),
      16 * 300 + built.size,
    );
    const progress = await mirror.tierArchiveProgress({
      survey: testSurvey,
      maxOrder: 3,
      archiveChunkDelta: 2,
    });
    assert.ok(
      !progress.missing.some(
        (entry) =>
          entry.order === 3 && entry.chunkOrder === 1 && entry.chunkPix === 2,
      ),
      "the builder's index entry is read here",
    );
  } finally {
    mirror.dispose();
    await upstream.close();
    await removeTempDirectory(directory);
    await removeTempDirectory(reference);
  }
});

test("a builder process that dies fails the builds it held, and the next build starts a new one", async () => {
  const upstream = await createFakeHipsUpstream({
    tileBytes: 300,
    latencyMs: 100,
  });
  const directory = await tempDirectory("astro-builder-dies-");
  const testSurvey = {
    ...survey,
    upstreamRoot: upstream.url,
    upstreamRoots: [upstream.url],
  };
  const { seen, archiveBuilder } = observedBuilder({
    directory,
    concurrency: 1,
  });
  const mirror = createSkyTileMirror({
    directory,
    concurrency: 1,
    archiveBuilder,
  });
  const request = (chunkPix) => {
    const address = { order: 3, chunkOrder: 1, chunkPix };
    return {
      survey: testSurvey,
      ...address,
      addresses: archiveTileAddresses(address, {
        maxOrder: testSurvey.maxOrder,
        archiveChunkDelta: 2,
      }),
    };
  };
  try {
    const begun = await mirror.buildArchive(request(0));
    const firstPid = seen.instance.pid;
    assert.ok(firstPid);
    process.kill(firstPid, "SIGKILL");
    await assert.rejects(begun.build.promise, (error) => error.builderStopped);
    const again = await mirror.buildArchive(request(1));
    assert.notEqual(seen.instance.pid, firstPid);
    assert.ok(seen.instance.pid, "a new builder process");
    await again.build.promise;
  } finally {
    mirror.dispose();
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("the pacer keeps a process under its share of one processor", async () => {
  let clock = 0;
  let cpu = 0;
  const slept = [];
  const pace = createCpuPacer(0.25, {
    now: () => clock,
    cpuUsage: () => ({ user: cpu * 1000, system: 0 }),
    sleep: async (milliseconds) => {
      slept.push(Math.round(milliseconds));
      clock += milliseconds;
    },
  });
  // 10 ms of processor in 20 ms: owes 20 ms of rest at a quarter.
  clock += 20;
  cpu += 10;
  await pace();
  assert.deepEqual(slept, [20]);
  // 5 ms more in 100 ms: under its share, no rest.
  clock += 100;
  cpu += 5;
  await pace();
  assert.deepEqual(slept, [20]);
});
