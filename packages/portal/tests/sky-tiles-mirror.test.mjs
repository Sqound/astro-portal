import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { readUstarEntries } from "portal/sky-tiles/tar.js";
import {
  createSkyTileMirror,
  partPathOf,
  resetSkyTileMirror,
  skyTileMirrorConcurrency,
  skyTileMirrorDirectory,
  skyTileMirrorEnabled,
  skyTileExtraRoot,
  skyTileExtraRootMaxOrder,
  skyTileMirrorMaxBytes,
  skyTileUpstreamUserAgent,
} from "portal/sky-tiles/mirror.js";

import {
  createFakeHipsUpstream,
  unreachableUpstreamUrl,
} from "./helpers/fake-hips-upstream.mjs";

const survey = {
  id: "dss-colour",
  format: "jpg",
  maxOrder: 9,
  archiveChunkDelta: 4,
};

/** No delay in tests: the mirror's own backoff would otherwise make an
 * "upstream keeps failing" test take several real seconds. */
const fastSleep = () => Promise.resolve();

async function tempDirectory(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

/**
 * The mirror persists its usage and archive indexes in background `.then`
 * chains (a `.part` file renamed into place) that may still be running when
 * a test reaches its `finally`. A plain recursive `rm` then races with those
 * writes and fails with ENOTEMPTY on a slow CI runner; the linear-backoff
 * retries built into `fs.rm` absorb that window.
 */
function removeTempDirectory(directory) {
  return rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 50,
  });
}

test("environment resolution: directory, concurrency, max bytes and user agent all have safe, documented defaults", async () => {
  const had = { ...process.env };
  try {
    delete process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_DIR;
    delete process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_CONCURRENCY;
    delete process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_MAX_BYTES;
    delete process.env.ASTRO_PORTAL_UPSTREAM_USER_AGENT;
    delete process.env.ASTRO_PORTAL_SKY_TILE_MIRROR;
    process.env.ASTRO_PORTAL_SERVICE_DIR = "/tmp/astro-portal-fixture-service";
    assert.ok(skyTileMirrorDirectory().endsWith("sky-tiles"));
    assert.equal(skyTileMirrorConcurrency(), 4);
    assert.equal(skyTileMirrorMaxBytes(), 4 * 1024 * 1024 * 1024);
    assert.ok(skyTileUpstreamUserAgent().startsWith("astro-portal/"));
    assert.ok(
      !skyTileUpstreamUserAgent().includes(["", "Users", ""].join("/")),
    );
    assert.equal(skyTileMirrorEnabled(), true);

    process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_DIR =
      "/tmp/astro-portal-fixture-mirror";
    process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_CONCURRENCY = "7";
    process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_MAX_BYTES = "12345";
    process.env.ASTRO_PORTAL_UPSTREAM_USER_AGENT = "custom-agent/1.0";
    process.env.ASTRO_PORTAL_SKY_TILE_MIRROR = "off";
    assert.equal(skyTileMirrorDirectory(), "/tmp/astro-portal-fixture-mirror");
    assert.equal(skyTileMirrorConcurrency(), 7);
    assert.equal(skyTileMirrorMaxBytes(), 12345);
    assert.equal(skyTileUpstreamUserAgent(), "custom-agent/1.0");
    assert.equal(skyTileMirrorEnabled(), false);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in had)) delete process.env[key];
    }
    Object.assign(process.env, had);
  }
});

test("a tile is fetched once from upstream, written atomically, and served with a sha-256 ETag", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 2048 });
  const directory = await tempDirectory("astro-mirror-tile-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };

    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 17,
      extension: "jpg",
    });
    assert.equal(result.status, "ready");
    assert.equal(result.fresh, true);
    assert.equal(upstream.requestCount, 1);
    assert.equal(upstream.requests[0].path, "/Norder3/Dir0/Npix17.jpg");
    assert.match(upstream.requests[0].headers["user-agent"], /^astro-portal\//);

    const bytes = await readFile(result.path);
    assert.equal(bytes.length, 2048);
    const etag = await mirror.fileEtag(result.path);
    assert.equal(
      etag,
      `"sha256-${createHash("sha256").update(bytes).digest("hex")}"`,
    );

    // No `.part` sibling survives a successful write.
    await assert.rejects(readFile(`${result.path}.part`));

    // A second request for the exact same tile costs zero upstream calls.
    const second = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 17,
      extension: "jpg",
    });
    assert.equal(second.status, "ready");
    assert.equal(second.fresh, false);
    assert.equal(upstream.requestCount, 1);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("concurrent upstream fetches never exceed the configured concurrency", async () => {
  const upstream = await createFakeHipsUpstream({
    tileBytes: 512,
    latencyMs: 30,
  });
  const directory = await tempDirectory("astro-mirror-concurrency-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      sleepImpl: fastSleep,
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const pixels = Array.from({ length: 24 }, (unused, index) => index);
    await Promise.all(
      pixels.map((pix) =>
        mirror.ensureTile({
          survey: testSurvey,
          order: 3,
          pix,
          extension: "jpg",
        }),
      ),
    );
    assert.equal(upstream.requestCount, 24);
    assert.ok(
      upstream.maxConcurrent <= 4,
      `observed ${upstream.maxConcurrent} concurrent upstream requests`,
    );
    assert.ok(
      upstream.maxConcurrent >= 2,
      "the test is meaningless if nothing ran concurrently at all",
    );
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("a durably failing upstream answers sky_tiles_upstream_unavailable with a Retry-After estimate, never looping tightly", async () => {
  const upstream = await createFakeHipsUpstream({
    tileBytes: 512,
    failuresBeforeSuccess: 1000,
    failureStatus: 503,
  });
  const directory = await tempDirectory("astro-mirror-tile-failure-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      retry: { attempts: 3, baseDelayMs: 1, maxDelayMs: 2 },
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 5,
      extension: "jpg",
    });
    assert.equal(result.status, "unavailable");
    assert.equal(result.code, "sky_tiles_upstream_unavailable");
    assert.ok(result.retryAfterSeconds > 0);
    // Exactly `attempts` upstream attempts were made, not an unbounded loop.
    assert.equal(upstream.requestCount, 3);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("an order-5 archive builds from 256 tiles, answering `building` immediately and `ready` once complete, with correct entries", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 300 });
  const directory = await tempDirectory("astro-mirror-archive-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      sleepImpl: fastSleep,
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const addresses = Array.from({ length: 256 }, (unused, index) => ({
      order: 5,
      pix: 512 + index,
    }));

    const first = await mirror.ensureArchive({
      survey: testSurvey,
      order: 5,
      chunkOrder: 1,
      chunkPix: 2,
      addresses,
    });
    assert.equal(first.status, "building");
    assert.equal(first.code, "sky_tiles_archive_building");
    assert.equal(first.total, 256);
    assert.ok(first.retryAfterSeconds > 0);

    // A second call while it is still building must not start a second
    // build: same shape, and it never re-requests tiles already in flight.
    const second = await mirror.ensureArchive({
      survey: testSurvey,
      order: 5,
      chunkOrder: 1,
      chunkPix: 2,
      addresses,
    });
    assert.equal(second.status, "building");

    let ready;
    for (let attempt = 0; attempt < 3000; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      ready = await mirror.ensureArchive({
        survey: testSurvey,
        order: 5,
        chunkOrder: 1,
        chunkPix: 2,
        addresses,
      });
      if (ready.status === "ready") break;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
    }
    assert.equal(ready.status, "ready");
    assert.equal(upstream.requestCount, 256);

    const archiveBytes = await readFile(ready.path);
    const entries = readUstarEntries(archiveBytes);
    assert.equal(entries.length, 256);
    entries.forEach((entry, index) => {
      assert.equal(entry.name, `Norder5/Dir0/Npix${512 + index}.jpg`);
      assert.equal(entry.size, 300);
    });

    const etag = await mirror.fileEtag(ready.path);
    assert.equal(
      etag,
      `"sha256-${createHash("sha256").update(archiveBytes).digest("hex")}"`,
    );

    // A brand-new request for the same archive now costs zero more upstream
    // calls: it is simply served from disk.
    const cached = await mirror.ensureArchive({
      survey: testSurvey,
      order: 5,
      chunkOrder: 1,
      chunkPix: 2,
      addresses,
    });
    assert.equal(cached.status, "ready");
    assert.equal(upstream.requestCount, 256);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("an archive is built from tiles already in the cache, without re-fetching them", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 200 });
  const directory = await tempDirectory("astro-mirror-archive-reuse-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      sleepImpl: fastSleep,
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const addresses = Array.from({ length: 256 }, (unused, index) => ({
      order: 5,
      pix: 0 + index,
    }));

    // Pre-fetch the first 10 tiles individually, exactly as a client
    // browsing the map before downloading an archive might.
    for (let index = 0; index < 10; index += 1) {
      // eslint-disable-next-line no-await-in-loop
      await mirror.ensureTile({
        survey: testSurvey,
        order: 5,
        pix: index,
        extension: "jpg",
      });
    }
    assert.equal(upstream.requestCount, 10);

    let ready;
    for (let attempt = 0; attempt < 3000; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      ready = await mirror.ensureArchive({
        survey: testSurvey,
        order: 5,
        chunkOrder: 0,
        chunkPix: 0,
        addresses,
      });
      if (ready.status === "ready") break;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
    }
    assert.equal(ready.status, "ready");
    // Only the 246 tiles that were not already cached were fetched.
    assert.equal(upstream.requestCount, 256);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("a durably failing archive build answers unavailable with a cooldown, and does not restart on the very next call", async () => {
  const upstream = await createFakeHipsUpstream({
    tileBytes: 200,
    failuresBeforeSuccess: 1000,
  });
  const directory = await tempDirectory("astro-mirror-archive-failure-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
      archiveFailureCooldownSeconds: 30,
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const addresses = [{ order: 5, pix: 512 }];

    let outcome;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      outcome = await mirror.ensureArchive({
        survey: testSurvey,
        order: 5,
        chunkOrder: 1,
        chunkPix: 2,
        addresses,
      });
      if (outcome.status === "unavailable") break;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
    }
    assert.equal(outcome.status, "unavailable");
    assert.equal(outcome.code, "sky_tiles_upstream_unavailable");
    assert.ok(outcome.retryAfterSeconds > 0);

    const requestsAfterFailure = upstream.requestCount;
    const immediateRetry = await mirror.ensureArchive({
      survey: testSurvey,
      order: 5,
      chunkOrder: 1,
      chunkPix: 2,
      addresses,
    });
    assert.equal(immediateRetry.status, "unavailable");
    // Still within the cooldown: no new build was started.
    assert.equal(upstream.requestCount, requestsAfterFailure);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

/** A crashed writer's leftover: a `.part` of another process, last touched
 * [ageMs] ago (`partPathOf` names every write after its process). */
async function leftoverPart(path, bytes, ageMs = 2 * 60 * 60 * 1000) {
  const part = `${path}.4242-7.part`;
  await writeFile(part, bytes);
  const then = new Date(Date.now() - ageMs);
  await utimes(part, then, then);
  return part;
}

async function gone(path, { timeoutMs = 5000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await readFile(path);
    } catch {
      return true;
    }
    if (Date.now() > deadline) return false;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
}

test("an orphaned .part file from a previous crash is ignored, not served, and removed by the inventory", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 128 });
  const directory = await tempDirectory("astro-mirror-orphan-part-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const finalPath = join(
      directory,
      "tiles",
      survey.id,
      "Norder3",
      "Dir0",
      "Npix9.jpg",
    );
    await mkdir(join(directory, "tiles", survey.id, "Norder3", "Dir0"), {
      recursive: true,
    });
    const part = await leftoverPart(
      finalPath,
      Buffer.from("stale half-written garbage"),
    );

    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 9,
      extension: "jpg",
    });
    assert.equal(result.status, "ready");
    const bytes = await readFile(result.path);
    assert.equal(bytes.length, 128);
    assert.ok(await gone(part), "the leftover is removed");
    assert.equal(upstream.requestCount, 1);
    // No `.part` of this write survives it either.
    const names = await readdir(dirname(finalPath));
    assert.deepEqual(names, ["Npix9.jpg"]);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("the disk cache evicts least-recently-used tiles once over its byte budget", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 1000 });
  const directory = await tempDirectory("astro-mirror-eviction-");
  try {
    // Room for about 3 tiles; fetching 6 must evict the oldest.
    const mirror = createSkyTileMirror({
      directory,
      maxBytes: 3200,
      evictionTargetRatio: 0.9,
      sleepImpl: fastSleep,
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    for (let pix = 0; pix < 6; pix += 1) {
      // eslint-disable-next-line no-await-in-loop
      await mirror.ensureTile({
        survey: testSurvey,
        order: 3,
        pix,
        extension: "jpg",
      });
    }
    const oldest = join(
      directory,
      "tiles",
      survey.id,
      "Norder3",
      "Dir0",
      "Npix0.jpg",
    );
    const newest = join(
      directory,
      "tiles",
      survey.id,
      "Norder3",
      "Dir0",
      "Npix5.jpg",
    );
    await assert.rejects(
      readFile(oldest),
      "the least-recently-used tile must have been evicted",
    );
    await readFile(newest); // must still exist
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("evicting an archive from disk also drops it from the archive index, so a stale ready never lingers", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 64 });
  const directory = await tempDirectory("astro-mirror-archive-eviction-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const lowAddresses = [];
    for (let order = 0; order <= 3; order += 1) {
      for (let pix = 0; pix < 12 * 4 ** order; pix += 1)
        lowAddresses.push({ order, pix });
    }
    const built = await waitForArchive(mirror, {
      survey: testSurvey,
      order: 3,
      chunkOrder: 3,
      chunkPix: 0,
      addresses: lowAddresses,
    });
    assert.equal(built.status, "ready");
    const readyBefore = await mirror.tierState({
      survey: testSurvey,
      maxOrder: 3,
      archiveChunkDelta: 4,
    });
    assert.equal(readyBefore.state, "ready");

    // A real (not `fastSleep`-scaled) gap, so the next tile is unambiguously
    // newer on disk than everything the first mirror already built —
    // eviction below must remove the OLDER archive and its component
    // tiles, never the brand-new one.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));

    // A fresh mirror instance over the SAME directory (an eviction budget
    // this tight can only ever be hit by a later process, or a later
    // config change — never mid-build by the instance that just finished),
    // with a byte budget far below what the archive and its component
    // tiles already occupy on disk.
    //
    // `inventoryWaitMs`: a first write waits for the inventory of the cache
    // (1 365 tiles and an archive here) only 250 ms by default, then goes on
    // without evicting — the inventory evicts later, in the background, after
    // this test has looked. Under load the walk took longer than that and
    // the test failed; waiting for the inventory itself (it settles the race
    // as soon as it is done) makes the eviction happen before the assertions.
    const tightMirror = createSkyTileMirror({
      directory,
      maxBytes: 2000,
      evictionTargetRatio: 0.5,
      sleepImpl: fastSleep,
      inventoryWaitMs: 120_000,
    });
    await tightMirror.ensureTile({
      survey: testSurvey,
      order: 5,
      pix: 12000,
      extension: "jpg",
    });

    await assert.rejects(
      readFile(built.path),
      "the archive itself must have been evicted",
    );
    const afterEviction = await tightMirror.tierState({
      survey: testSurvey,
      maxOrder: 3,
      archiveChunkDelta: 4,
    });
    assert.deepEqual(
      afterEviction,
      { state: "on-demand" },
      "a removed archive must not still report ready from a stale index entry",
    );
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("tierState reports ready with the EXACT combined archive size only once every archive a tier needs exists on disk", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 64 });
  const directory = await tempDirectory("astro-mirror-tier-state-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };

    assert.deepEqual(
      await mirror.tierState({
        survey: testSurvey,
        maxOrder: 3,
        archiveChunkDelta: 4,
      }),
      { state: "on-demand" },
    );

    const lowAddresses = [];
    for (let order = 0; order <= 3; order += 1) {
      for (let pix = 0; pix < 12 * 4 ** order; pix += 1)
        lowAddresses.push({ order, pix });
    }
    const ready = await waitForArchive(mirror, {
      survey: testSurvey,
      order: 3,
      chunkOrder: 3,
      chunkPix: 0,
      addresses: lowAddresses,
    });
    assert.equal(ready.status, "ready");
    const essentialState = await mirror.tierState({
      survey: testSurvey,
      maxOrder: 3,
      archiveChunkDelta: 4,
    });
    assert.equal(essentialState.state, "ready");
    assert.equal(essentialState.exactBytes, ready.size);
    // The comfort tier additionally needs the order-4/5 archives, which do
    // not exist yet.
    assert.deepEqual(
      await mirror.tierState({
        survey: testSurvey,
        maxOrder: 5,
        archiveChunkDelta: 4,
      }),
      { state: "on-demand" },
    );
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("tierState's ready/exactBytes is served from the small on-disk archive index once populated, not re-stat'd on every call", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 64 });
  const directory = await tempDirectory("astro-mirror-tier-index-fast-path-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const lowAddresses = [];
    for (let order = 0; order <= 3; order += 1) {
      for (let pix = 0; pix < 12 * 4 ** order; pix += 1)
        lowAddresses.push({ order, pix });
    }
    const built = await waitForArchive(mirror, {
      survey: testSurvey,
      order: 3,
      chunkOrder: 3,
      chunkPix: 0,
      addresses: lowAddresses,
    });
    assert.equal(built.status, "ready");
    const archivePath = built.path;

    const firstCheck = await mirror.tierState({
      survey: testSurvey,
      maxOrder: 3,
      archiveChunkDelta: 4,
    });
    assert.equal(firstCheck.state, "ready");

    // Remove the archive file directly, bypassing the mirror's own eviction
    // (which would also clear the index) — the only way to prove the FAST
    // path really trusts the index rather than re-`stat`-ing the file on
    // every call: if it had re-`stat`-ed, this would now answer `on-demand`.
    await rm(archivePath, { force: true });
    const stillReady = await mirror.tierState({
      survey: testSurvey,
      maxOrder: 3,
      archiveChunkDelta: 4,
    });
    assert.equal(
      stillReady.state,
      "ready",
      "the fast index path must not have re-stat'd the now-missing file",
    );
    assert.equal(stillReady.exactBytes, firstCheck.exactBytes);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("tierState self-heals its archive index for an archive that already existed on disk before the index did", async () => {
  const directory = await tempDirectory("astro-mirror-tier-index-heal-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: "http://127.0.0.1:1/" };
    // Placed directly, as if built by an older mirror version that never
    // wrote an archive index, or copied in from another instance's cache.
    const archivePath = join(
      directory,
      "archives",
      survey.id,
      "Norder3",
      "Chunk3",
      "0.tar",
    );
    await mkdir(join(directory, "archives", survey.id, "Norder3", "Chunk3"), {
      recursive: true,
    });
    await writeFile(archivePath, Buffer.alloc(12345, 7));

    const result = await mirror.tierState({
      survey: testSurvey,
      maxOrder: 3,
      archiveChunkDelta: 4,
    });
    assert.equal(result.state, "ready");
    assert.equal(result.exactBytes, 12345);

    const index = JSON.parse(
      await readFile(
        join(directory, "archive-index", `${testSurvey.id}.json`),
        "utf8",
      ),
    );
    assert.equal(index.archives["Norder3/Chunk3/0.tar"], 12345);
  } finally {
    await removeTempDirectory(directory);
  }
});

test("observedMeanTileBytes is PER ORDER: falls back to the documented constant per order until enough tiles at THAT order have been seen", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 500 });
  const directory = await tempDirectory("astro-mirror-observed-mean-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      minimumObservedTilesForMean: 3,
      sleepImpl: fastSleep,
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    assert.equal(
      await mirror.observedMeanTileBytes(testSurvey.id, 3, 37683),
      37683,
    );
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 1,
      extension: "jpg",
    });
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 2,
      extension: "jpg",
    });
    assert.equal(
      await mirror.observedMeanTileBytes(testSurvey.id, 3, 37683),
      37683,
      "still below the threshold",
    );
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 3,
      extension: "jpg",
    });
    assert.equal(
      await mirror.observedMeanTileBytes(testSurvey.id, 3, 37683),
      500,
    );
    // A DIFFERENT order's own threshold is entirely independent: nothing
    // has been observed at order 4 yet, so it still falls back.
    assert.equal(
      await mirror.observedMeanTileBytes(testSurvey.id, 4, 92750),
      92750,
    );

    // Persisted across a fresh mirror instance over the same directory.
    const reopened = createSkyTileMirror({
      directory,
      minimumObservedTilesForMean: 3,
      sleepImpl: fastSleep,
    });
    assert.equal(
      await reopened.observedMeanTileBytes(testSurvey.id, 3, 37683),
      500,
    );

    const byOrder = await reopened.observedMeanTileBytesByOrder(testSurvey.id, {
      3: 37683,
      4: 92750,
    });
    assert.deepEqual(byOrder, { 3: 500, 4: 92750 });
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("two mirror instances sharing one directory (the prepare:sky-tile-pack CLI and a live server, concretely) merge observed per-order stats instead of clobbering each other", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 400 });
  const directory = await tempDirectory("astro-mirror-observed-cross-process-");
  try {
    const mirrorA = createSkyTileMirror({
      directory,
      minimumObservedTilesForMean: 1,
      sleepImpl: fastSleep,
    });
    const mirrorB = createSkyTileMirror({
      directory,
      minimumObservedTilesForMean: 1,
      sleepImpl: fastSleep,
    });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };

    // "Process A" (e.g. the prep script) fetches 3 tiles at order 3 first,
    // finishing — and writing its own accumulated total to disk — well
    // before "process B" ever runs.
    for (let pix = 0; pix < 3; pix += 1) {
      // eslint-disable-next-line no-await-in-loop
      await mirrorA.ensureTile({
        survey: testSurvey,
        order: 3,
        pix,
        extension: "jpg",
      });
    }
    // "Process B" (the live server) fetches 2 DIFFERENT tiles at the same
    // order, from an instance that never saw A's own in-memory state.
    for (let pix = 3; pix < 5; pix += 1) {
      // eslint-disable-next-line no-await-in-loop
      await mirrorB.ensureTile({
        survey: testSurvey,
        order: 3,
        pix,
        extension: "jpg",
      });
    }

    // Either instance, asked fresh, must see the FULL 5-tile total — not
    // just the 3 (or 2) it fetched itself: a naive write would have had
    // B's own total overwrite A's outright.
    assert.equal(await mirrorA.observedMeanTileBytes(testSurvey.id, 3, 0), 400);
    assert.equal(await mirrorB.observedMeanTileBytes(testSurvey.id, 3, 0), 400);
    const raw = JSON.parse(
      await readFile(join(directory, "stats", `${testSurvey.id}.json`), "utf8"),
    );
    assert.equal(raw.byOrder["3"].count, 5);
    assert.equal(raw.byOrder["3"].totalBytes, 2000);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("an old, pre-per-order stats file ({ count, totalBytes }) is read without error and simply ignored, never crashing the mean lookup", async () => {
  const directory = await tempDirectory("astro-mirror-observed-old-format-");
  try {
    await mkdir(join(directory, "stats"), { recursive: true });
    await writeFile(
      join(directory, "stats", `${survey.id}.json`),
      JSON.stringify({ count: 9001, totalBytes: 123456789 }),
    );
    const mirror = createSkyTileMirror({
      directory,
      minimumObservedTilesForMean: 1,
      sleepImpl: fastSleep,
    });
    assert.equal(
      await mirror.observedMeanTileBytes(survey.id, 3, 43507),
      43507,
      "the old aggregate has no per-order breakdown, so it must be ignored",
    );
  } finally {
    await removeTempDirectory(directory);
  }
});

// ------------------------------------------------ upstream-root fallback
//
// 2026-09-20: the CDS's primary HiPS host stopped accepting connections
// entirely, which — before `upstreamRoots` and the connect/total timeout
// split below — meant every tile request paid this file's *old* single-host
// retry loop in full (four attempts at the old 15 s timeout, plus backoff)
// before answering `503`. These tests exercise the fallback and the
// per-host breaker against real local sockets (an actually-refused
// connection, and a host that accepts but never answers), never the CDS,
// with every delay small and injected so the whole block runs in
// milliseconds.

test("a primary root that refuses the connection outright fails over to a healthy secondary immediately", async () => {
  const deadRoot = await unreachableUpstreamUrl();
  const secondary = await createFakeHipsUpstream({ tileBytes: 777 });
  const directory = await tempDirectory("astro-mirror-fallback-refused-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      upstreamConnectTimeoutMs: 200,
      upstreamTimeoutMs: 500,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: deadRoot,
      upstreamRoots: [deadRoot, secondary.url],
    };
    const started = Date.now();
    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 1,
      extension: "jpg",
    });
    const elapsedMs = Date.now() - started;
    assert.equal(result.status, "ready");
    assert.equal(secondary.requestCount, 1);
    assert.ok(
      elapsedMs < 200,
      `a refused connection should fail over near-instantly, took ${elapsedMs}ms`,
    );
  } finally {
    await secondary.close();
    await removeTempDirectory(directory);
  }
});

test("a primary root that connects but never answers fails over once its connect timeout elapses, well under the full response timeout", async () => {
  const hangingRoot = await createFakeHipsUpstream({ latencyMs: 60000 });
  const secondary = await createFakeHipsUpstream({ tileBytes: 321 });
  const directory = await tempDirectory("astro-mirror-fallback-hang-");
  try {
    const connectTimeoutMs = 40;
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      upstreamConnectTimeoutMs: connectTimeoutMs,
      upstreamTimeoutMs: 60000,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: hangingRoot.url,
      upstreamRoots: [hangingRoot.url, secondary.url],
    };
    const started = Date.now();
    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 2,
      extension: "jpg",
    });
    const elapsedMs = Date.now() - started;
    assert.equal(result.status, "ready");
    assert.equal(hangingRoot.requestCount, 1, "the primary was tried once");
    assert.equal(secondary.requestCount, 1);
    // "moins de délai de connexion + marge": the fallback must not wait
    // anywhere near `upstreamTimeoutMs` (60 s) — only the short connect
    // timeout plus a generous margin for the test machine itself.
    assert.ok(
      elapsedMs < connectTimeoutMs + 2000,
      `expected well under ${connectTimeoutMs + 2000}ms, took ${elapsedMs}ms`,
    );
  } finally {
    await hangingRoot.close();
    await secondary.close();
    await removeTempDirectory(directory);
  }
});

test("properties falls over to a secondary root exactly like a tile does", async () => {
  const deadRoot = await unreachableUpstreamUrl();
  const secondary = await createFakeHipsUpstream({});
  const directory = await tempDirectory("astro-mirror-fallback-properties-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      upstreamConnectTimeoutMs: 200,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: deadRoot,
      upstreamRoots: [deadRoot, secondary.url],
    };
    const result = await mirror.ensureProperties({ survey: testSurvey });
    assert.equal(result.status, "ready");
    const text = await readFile(result.path, "utf8");
    assert.match(text, /hips_version/);
    assert.equal(secondary.requestCount, 1);
  } finally {
    await secondary.close();
    await removeTempDirectory(directory);
  }
});

test("after the configured number of consecutive connection failures, the primary is skipped outright — no further attempt reaches it", async () => {
  // A host that *accepts* every connection but never answers. Whether the
  // mirror tried it is counted where the attempt starts, on the mirror's own
  // `fetchImpl` (the real `fetch`, counted by origin): the host's own
  // `requestCount` is not that proof. When the event loop is held past the
  // connect timeout right after a request leaves (the gate's load, w110),
  // the timer aborts it before the connection is even made: the mirror
  // rightly counts a failure, the host never sees the request.
  const primary = await createFakeHipsUpstream({ latencyMs: 60000 });
  const secondary = await createFakeHipsUpstream({ tileBytes: 111 });
  const directory = await tempDirectory("astro-mirror-breaker-opens-");
  const attempts = new Map();
  const fetchImpl = (url, init) => {
    const origin = new URL(url).origin;
    attempts.set(origin, (attempts.get(origin) ?? 0) + 1);
    return fetch(url, init);
  };
  const primaryOrigin = new URL(primary.url).origin;
  const secondaryOrigin = new URL(secondary.url).origin;
  // Long enough that skipping the primary is told from paying for it even
  // on a loaded machine (a skip costs a few milliseconds, the timeout this).
  const connectTimeoutMs = 1000;
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      fetchImpl,
      upstreamConnectTimeoutMs: connectTimeoutMs,
      upstreamTimeoutMs: 60000,
      hostBreakerFailureThreshold: 2,
      hostBreakerBaseCooldownSeconds: 60,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: primary.url,
      upstreamRoots: [primary.url, secondary.url],
    };
    // Two different tiles, each paying the primary's connect timeout once —
    // the breaker's own failure count is per host, across requests, not per
    // retry inside one request.
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 10,
      extension: "jpg",
    });
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 11,
      extension: "jpg",
    });
    assert.equal(
      attempts.get(primaryOrigin),
      2,
      "both failures were attempts against the host",
    );
    assert.equal(attempts.get(secondaryOrigin), 2);
    assert.equal(secondary.requestCount, 2);

    // The third, distinct tile must not pay the primary's connect timeout
    // again: the breaker is open, so the mirror goes straight to the
    // secondary.
    const started = Date.now();
    const third = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 12,
      extension: "jpg",
    });
    const elapsedMs = Date.now() - started;
    assert.equal(third.status, "ready");
    assert.equal(
      attempts.get(primaryOrigin),
      2,
      "the breaker must skip the primary outright once open",
    );
    assert.equal(attempts.get(secondaryOrigin), 3);
    assert.equal(secondary.requestCount, 3);
    assert.ok(
      elapsedMs < connectTimeoutMs,
      `skipping an open breaker must not pay the connect timeout, took ${elapsedMs}ms`,
    );
  } finally {
    await primary.close();
    await secondary.close();
    await removeTempDirectory(directory);
  }
});

test("a host breaker closes once a probe against it succeeds, after its cooldown elapses", async () => {
  const deadRoot = await unreachableUpstreamUrl();
  const deadRootPort = Number(new URL(deadRoot).port);
  const secondary = await createFakeHipsUpstream({ tileBytes: 222 });
  const directory = await tempDirectory("astro-mirror-breaker-closes-");
  let recovered;
  try {
    let clockMs = 1_000_000;
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      now: () => clockMs,
      upstreamConnectTimeoutMs: 200,
      hostBreakerFailureThreshold: 1,
      hostBreakerBaseCooldownSeconds: 60,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: deadRoot,
      upstreamRoots: [deadRoot, secondary.url],
    };

    // Opens the breaker on the very first (refused) attempt.
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 20,
      extension: "jpg",
    });
    assert.equal(secondary.requestCount, 1);

    // Still within the cooldown: the (still-dead) primary is skipped.
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 21,
      extension: "jpg",
    });
    assert.equal(secondary.requestCount, 2);

    // The cooldown elapses, and the host actually recovers — a fresh fake
    // upstream bound to the exact port nothing was listening on before.
    clockMs += 61_000;
    recovered = await createFakeHipsUpstream({
      tileBytes: 333,
      port: deadRootPort,
    });

    const afterRecovery = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 22,
      extension: "jpg",
    });
    assert.equal(afterRecovery.status, "ready");
    assert.equal(
      recovered.requestCount,
      1,
      "the cooldown having elapsed, the primary must be tried again",
    );
    assert.equal(
      secondary.requestCount,
      2,
      "a successful primary must not fall over to the secondary",
    );

    // The breaker is now fully closed: a later tile keeps using the primary
    // without paying for another cooldown.
    const again = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 23,
      extension: "jpg",
    });
    assert.equal(again.status, "ready");
    assert.equal(recovered.requestCount, 2);
    assert.equal(secondary.requestCount, 2);
  } finally {
    await secondary.close();
    if (recovered) await recovered.close();
    await removeTempDirectory(directory);
  }
});

test("when every configured root is down, the mirror answers unavailable in a bounded time — not the old single-host retry storm", async () => {
  const deadRootA = await unreachableUpstreamUrl();
  const deadRootB = await unreachableUpstreamUrl();
  const directory = await tempDirectory("astro-mirror-all-down-");
  try {
    const connectTimeoutMs = 30;
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      upstreamConnectTimeoutMs: connectTimeoutMs,
      upstreamTimeoutMs: 60000,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: deadRootA,
      upstreamRoots: [deadRootA, deadRootB],
    };
    const started = Date.now();
    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 30,
      extension: "jpg",
    });
    const elapsedMs = Date.now() - started;
    assert.equal(result.status, "unavailable");
    assert.equal(result.code, "sky_tiles_upstream_unavailable");
    assert.ok(result.retryAfterSeconds > 0);
    // Two dead roots, refused near-instantly: nowhere close to the four
    // attempts times the old 15 s timeout (see
    // docs/SKY_TILES_MIRROR.md#mirrored-upstream-roots).
    assert.ok(
      elapsedMs < connectTimeoutMs + 2000,
      `expected a bounded failure, took ${elapsedMs}ms`,
    );
  } finally {
    await removeTempDirectory(directory);
  }
});

test("dss-colour walks CDS, then CDS-bis, then the IRSA, STScI and CASDA roots, then the ESASky root last, the breakers skipping the two dead hosts once open", async () => {
  // The real table's order first: both CDS hosts, the IRSA, the STScI,
  // CASDA, then ESASky, last.
  const { skyBackdropSurveys } = await import("portal/sky-tiles/surveys.js");
  assert.deepEqual(skyBackdropSurveys["dss-colour"].upstreamRoots, [
    "https://alasky.cds.unistra.fr/DSS/DSSColor/",
    "https://alaskybis.cds.unistra.fr/DSS/DSSColor/",
    "https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color/",
    "https://stpubdata.s3.us-east-1.amazonaws.com/mast/skybackgrounds/DSSColor/",
    "https://casda.csiro.au/hips/DSS2/color/",
    "https://skies.esac.esa.int/DSSColor/",
  ]);
  // Two hosts that accept and never answer (their `requestCount` tells
  // whether the breaker let a request through), then the healthy last root.
  const cds = await createFakeHipsUpstream({ latencyMs: 60000 });
  const cdsBis = await createFakeHipsUpstream({ latencyMs: 60000 });
  const esac = await createFakeHipsUpstream({ tileBytes: 555 });
  const directory = await tempDirectory("astro-mirror-three-roots-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      upstreamConnectTimeoutMs: 20,
      upstreamTimeoutMs: 60000,
      hostBreakerFailureThreshold: 2,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: cds.url,
      upstreamRoots: [cds.url, cdsBis.url, esac.url],
    };
    for (const pix of [50, 51, 52, 53]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await mirror.ensureTile({
        survey: testSurvey,
        order: 3,
        pix,
        extension: "jpg",
      });
      assert.equal(result.status, "ready");
      assert.equal(result.size, 555);
    }
    // Two failures each open both breakers: the last two tiles went
    // straight to ESASky.
    assert.equal(cds.requestCount, 2);
    assert.equal(cdsBis.requestCount, 2);
    assert.equal(esac.requestCount, 4);
    // The order is kept: CDS first, CDS-bis second, ESASky last.
    assert.deepEqual(
      [cds, cdsBis, esac].map((host) => host.requests[0].path),
      [
        "/Norder3/Dir0/Npix50.jpg",
        "/Norder3/Dir0/Npix50.jpg",
        "/Norder3/Dir0/Npix50.jpg",
      ],
    );
  } finally {
    await cds.close();
    await cdsBis.close();
    await esac.close();
    await removeTempDirectory(directory);
  }
});

test("dss2-red is mirrored from the two CDS hosts, then the IRSA, and never named by the offline pack", async () => {
  const { defaultSkyBackdropSurveyId, skyBackdropSurveys } =
    await import("../src/sky-tiles/surveys.js");
  const red = skyBackdropSurveys["dss2-red"];
  assert.equal(red.id, "dss2-red");
  assert.equal(red.hipsId, "CDS/P/DSS2/red");
  assert.equal(red.format, "jpg");
  assert.equal(red.maxOrder, 9);
  assert.equal(red.tileWidth, 512);
  assert.equal(red.upstreamRoot, red.upstreamRoots[0]);
  assert.deepEqual(red.upstreamRoots, [
    "https://alasky.cds.unistra.fr/DSS/DSS2Merged/",
    "https://alaskybis.cds.unistra.fr/DSS/DSS2Merged/",
    "https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/red/",
  ]);
  assert.ok(!red.upstreamRoots.some((root) => root.includes("esac")));
  for (const survey of [red, skyBackdropSurveys["dss-colour"]]) {
    assert.equal(survey.tilingLicense, "ODbL-1.0");
    assert.equal(survey.imageryLicense, "STScI DSS terms: CC BY-NC-SA 4.0");
    assert.match(survey.imageryCopyright, /STFC/);
    assert.match(survey.imageryCopyright, /Anglo-Australian Observatory Board/);
  }
  assert.equal(
    red.imageryCopyright,
    skyBackdropSurveys["dss-colour"].imageryCopyright,
  );
  assert.equal(defaultSkyBackdropSurveyId, "dss-colour");
  // The wide survey is mirrored too, never named by the pack.
  assert.deepEqual(Object.keys(skyBackdropSurveys).sort(), [
    "cta-fram-colour",
    "dss-colour",
    "dss2-red",
  ]);
});

test("cta-fram-colour is relayed from the CDS's two hosts alone, PNG to order 5, credited to its institute", async () => {
  const { defaultSkyBackdropSurveyId, skyBackdropSurveys } =
    await import("portal/sky-tiles/surveys.js");
  const wide = skyBackdropSurveys["cta-fram-colour"];
  assert.equal(wide.hipsId, "fzu.cz/P/CTA-FRAM/survey/color");
  assert.equal(wide.format, "png");
  assert.equal(wide.maxOrder, 5);
  assert.equal(wide.tileWidth, 512);
  assert.deepEqual(wide.upstreamRoots, [
    "https://alasky.cds.unistra.fr/fzu.cz/fzu.cz_P_CTA-FRAM_survey_color/",
    "https://alaskybis.cds.unistra.fr/fzu.cz/fzu.cz_P_CTA-FRAM_survey_color/",
  ]);
  assert.equal(wide.upstreamRoot, wide.upstreamRoots[0]);
  assert.match(
    wide.imageryCopyright,
    /Institute of Physics, Czech Academy of Sciences/,
  );
  assert.notEqual(defaultSkyBackdropSurveyId, "cta-fram-colour");
});

test("a CTA-FRAM tile deposited in the cache is served without asking anyone; one missing asks the CDS alone and is absent", async () => {
  const { skyBackdropSurveys } = await import("portal/sky-tiles/surveys.js");
  const wide = skyBackdropSurveys["cta-fram-colour"];
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    return new Response("page unavailable", { status: 404 });
  };
  const directory = await tempDirectory("astro-mirror-cta-");
  try {
    const deposited = join(
      directory,
      "tiles",
      "cta-fram-colour",
      "Norder1",
      "Dir0",
      "Npix17.png",
    );
    await mkdir(dirname(deposited), { recursive: true });
    await writeFile(deposited, Buffer.alloc(64, 3));
    const mirror = createSkyTileMirror({
      directory,
      fetchImpl,
      sleepImpl: fastSleep,
    });
    const served = await mirror.ensureTile({
      survey: wide,
      order: 1,
      pix: 17,
      extension: "png",
    });
    assert.equal(served.status, "ready");
    assert.equal(served.size, 64);
    assert.deepEqual(asked, []);
    const missing = await mirror.ensureTile({
      survey: wide,
      order: 1,
      pix: 18,
      extension: "png",
    });
    assert.equal(missing.status, "absent");
    assert.ok(asked.length > 0);
    assert.ok(
      asked.every((url) =>
        /^https:\/\/alasky(bis)?\.cds\.unistra\.fr\/fzu\.cz\//.test(url),
      ),
      asked.join(" "),
    );
  } finally {
    await removeTempDirectory(directory);
  }
});

test("with both CDS hosts and ESASky down, the IRSA serves the colour and the red tiles, at their own path", async () => {
  const { skyBackdropSurveys } = await import("portal/sky-tiles/surveys.js");
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    if (String(url).includes("cds.unistra.fr"))
      return new Response("page unavailable", { status: 404 });
    if (String(url).includes("esac.esa.int"))
      throw Object.assign(new Error("connect timeout"), {
        name: "TimeoutError",
      });
    return new Response(Buffer.alloc(321, 7));
  };
  const directory = await tempDirectory("astro-mirror-irsa-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      fetchImpl,
      sleepImpl: fastSleep,
    });
    for (const [id, irsa] of [
      ["dss-colour", "color"],
      ["dss2-red", "red"],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await mirror.ensureTile({
        survey: skyBackdropSurveys[id],
        order: 9,
        pix: 1000123,
        extension: "jpg",
      });
      assert.equal(result.status, "ready", id);
      assert.equal(result.size, 321, id);
      assert.ok(
        asked.includes(
          `https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/${irsa}/Norder9/Dir1000000/Npix1000123.jpg`,
        ),
        id,
      );
    }
  } finally {
    await removeTempDirectory(directory);
  }
});

test("a survey without upstreamRoots keeps working from its single upstreamRoot alone (backward compatibility)", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 999 });
  const directory = await tempDirectory("astro-mirror-single-root-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    assert.equal(testSurvey.upstreamRoots, undefined);
    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 40,
      extension: "jpg",
    });
    assert.equal(result.status, "ready");
    assert.equal(upstream.requestCount, 1);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("total upstream concurrency stays within the configured limit even when every tile also pays a refused primary", async () => {
  const deadRoot = await unreachableUpstreamUrl();
  const secondary = await createFakeHipsUpstream({
    tileBytes: 256,
    latencyMs: 15,
  });
  const directory = await tempDirectory("astro-mirror-fallback-concurrency-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      sleepImpl: fastSleep,
      upstreamConnectTimeoutMs: 200,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: deadRoot,
      upstreamRoots: [deadRoot, secondary.url],
    };
    const pixels = Array.from({ length: 16 }, (unused, index) => index);
    await Promise.all(
      pixels.map((pix) =>
        mirror.ensureTile({
          survey: testSurvey,
          order: 3,
          pix,
          extension: "jpg",
        }),
      ),
    );
    assert.equal(secondary.requestCount, 16);
    assert.ok(
      secondary.maxConcurrent <= 4,
      `observed ${secondary.maxConcurrent} concurrent upstream requests, expected ≤ 4`,
    );
  } finally {
    await secondary.close();
    await removeTempDirectory(directory);
  }
});

test("the default (process-wide) mirror singleton is memoized and can be reset for tests", async () => {
  const directory = await tempDirectory("astro-mirror-singleton-");
  const had = process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_DIR;
  try {
    process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_DIR = directory;
    resetSkyTileMirror();
    const { skyTileMirror } = await import("portal/sky-tiles/mirror.js");
    const first = skyTileMirror();
    const second = skyTileMirror();
    assert.equal(first, second);
    resetSkyTileMirror();
    const third = skyTileMirror();
    assert.notEqual(first, third);
  } finally {
    if (had === undefined) delete process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_DIR;
    else process.env.ASTRO_PORTAL_SKY_TILE_MIRROR_DIR = had;
    resetSkyTileMirror();
    await removeTempDirectory(directory);
  }
});

// ── Interrupted builds and what the portal announces ─────────────────────────
//
// When the mirror is cold, every archive of a backdrop tier is built on
// demand from the CDS, and a process that restarts loses the build in
// progress. What remains on disk is whatever tiles were already fetched, and
// possibly a `.part` file.

// Bounded by wall-clock time, not by a count of polls: a slow host builds
// the same archive in more polls, and the assertion on `ready` stays whole.
async function waitForArchive(mirror, request, { timeoutMs = 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let outcome;
  do {
    // eslint-disable-next-line no-await-in-loop
    outcome = await mirror.ensureArchive(request);
    if (outcome.status === "ready") return outcome;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  } while (Date.now() < deadline);
  return outcome;
}

function order5Archive(testSurvey) {
  return {
    survey: testSurvey,
    order: 5,
    chunkOrder: 1,
    chunkPix: 0,
    addresses: Array.from({ length: 256 }, (unused, index) => ({
      order: 5,
      pix: index,
    })),
  };
}

test("two writers of one file never share a .part, and the .part of a write still running is left alone", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 128 });
  const directory = await tempDirectory("astro-mirror-live-part-");
  try {
    const first = partPathOf("/share/tiles/Npix9.jpg");
    const second = partPathOf("/share/tiles/Npix9.jpg");
    assert.notEqual(first, second);
    assert.ok(first.startsWith(`/share/tiles/Npix9.jpg.${process.pid}-`));
    assert.ok(first.endsWith(".part"));

    // Another replica is writing this tile right now (a minute old).
    const tileDirectory = join(
      directory,
      "tiles",
      survey.id,
      "Norder3",
      "Dir0",
    );
    await mkdir(tileDirectory, { recursive: true });
    const live = await leftoverPart(
      join(tileDirectory, "Npix9.jpg"),
      Buffer.from("half"),
      60 * 1000,
    );
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const result = await mirror.ensureTile({
      survey: { ...survey, upstreamRoot: upstream.url },
      order: 3,
      pix: 9,
      extension: "jpg",
    });
    assert.equal(result.status, "ready");
    assert.equal((await readFile(result.path)).length, 128);
    assert.equal(await gone(live, { timeoutMs: 300 }), false);
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("a build interrupted by a restart resumes from the tiles already fetched, past an empty leftover .part", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 200 });
  const directory = await tempDirectory("astro-mirror-resume-");
  try {
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    // The process that was building: 100 of the 256 tiles made it to disk.
    const before = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    for (let pix = 0; pix < 100; pix += 1)
      // eslint-disable-next-line no-await-in-loop
      await before.ensureTile({
        survey: testSurvey,
        order: 5,
        pix,
        extension: "jpg",
      });
    assert.equal(upstream.requestCount, 100);
    // Killed mid-write: an empty archive `.part` and an empty tile `.part`.
    const archiveDirectory = join(
      directory,
      "archives",
      survey.id,
      "Norder5",
      "Chunk1",
    );
    await mkdir(archiveDirectory, { recursive: true });
    const archivePart = await leftoverPart(
      join(archiveDirectory, "0.tar"),
      Buffer.alloc(0),
    );
    const tileDirectory = join(
      directory,
      "tiles",
      survey.id,
      "Norder5",
      "Dir0",
    );
    const tilePart = await leftoverPart(
      join(tileDirectory, "Npix150.jpg"),
      Buffer.alloc(0),
    );

    // The restarted process.
    const after = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const ready = await waitForArchive(after, order5Archive(testSurvey));
    assert.equal(
      upstream.requestCount,
      256,
      "only the 156 missing tiles were fetched again",
    );
    const entries = readUstarEntries(await readFile(ready.path));
    assert.equal(entries.length, 256);
    assert.ok(entries.every((entry) => entry.size === 200));
    assert.ok(await gone(archivePart));
    assert.ok(await gone(tilePart));
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("an archive whose tiles are all on disk announces a Retry-After of seconds, not the upstream estimate", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 200 });
  const directory = await tempDirectory("astro-mirror-retry-local-");
  try {
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    const before = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    for (let pix = 0; pix < 256; pix += 1)
      // eslint-disable-next-line no-await-in-loop
      await before.ensureTile({
        survey: testSurvey,
        order: 5,
        pix,
        extension: "jpg",
      });

    const after = createSkyTileMirror({
      directory,
      concurrency: 4,
      sleepImpl: fastSleep,
    });
    const first = await after.ensureArchive(order5Archive(testSurvey));
    await waitForArchive(after, order5Archive(testSurvey));
    assert.equal(upstream.requestCount, 256);
    if (first.status === "building") {
      // `main` announced 256 × 0.9 s / 4 = 58 s here, for a build that
      // needs no upstream request at all.
      assert.ok(
        first.retryAfterSeconds <= 5,
        `Retry-After ${first.retryAfterSeconds} s for an archive built from disk`,
      );
      assert.equal(first.upstreamRemaining, 0);
    }
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("the Retry-After of a cold archive follows the pace the upstream really has", async () => {
  const directory = await tempDirectory("astro-mirror-retry-pace-");
  try {
    // A deterministic upstream: each tile "takes" three seconds on the
    // mirror's own clock.
    let clock = 1_000_000;
    // Once the pace is observed, the archive's tiles wait for the test to
    // have read its first answer: tiles that answer at once would otherwise
    // be fetched before the build has even checked the disk.
    let gate = null;
    let release = () => {};
    const fetchImpl = async () => {
      if (gate) await gate;
      clock += 3000;
      return new Response(Buffer.alloc(100, 1));
    };
    const testSurvey = {
      ...survey,
      upstreamRoot: "https://upstream.invalid/",
    };
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 1,
      fetchImpl,
      now: () => clock,
      sleepImpl: fastSleep,
    });
    // Sixteen tiles observed at that pace.
    for (let pix = 1000; pix < 1016; pix += 1)
      // eslint-disable-next-line no-await-in-loop
      await mirror.ensureTile({
        survey: testSurvey,
        order: 5,
        pix,
        extension: "jpg",
      });
    gate = new Promise((resolveGate) => {
      release = resolveGate;
    });
    const first = await mirror.ensureArchive(order5Archive(testSurvey));
    release();
    await waitForArchive(mirror, order5Archive(testSurvey));
    assert.equal(first.status, "building");
    // 256 tiles to fetch, one at a time, three seconds each: about 768 s,
    // where `main` still announced its fixed 0.9 s per tile (230 s).
    assert.ok(
      first.retryAfterSeconds >= 600 && first.retryAfterSeconds <= 900,
      `Retry-After ${first.retryAfterSeconds} s`,
    );
  } finally {
    await removeTempDirectory(directory);
  }
});

test("after a restart, a build never waits for the inventory of the whole cache", async () => {
  const upstream = await createFakeHipsUpstream({ tileBytes: 200 });
  const directory = await tempDirectory("astro-mirror-inventory-");
  try {
    const testSurvey = { ...survey, upstreamRoot: upstream.url };
    // An inventory as slow as a network file system is for tens of thousands
    // of tiles.
    let inventories = 0;
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      measureDirectoryBytes: async () => {
        inventories += 1;
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 3000));
        return 0;
      },
    });
    const started = Date.now();
    const tile = await mirror.ensureTile({
      survey: testSurvey,
      order: 5,
      pix: 7,
      extension: "jpg",
    });
    assert.equal(tile.status, "ready");
    assert.ok(
      Date.now() - started < 1000,
      `the first tile waited ${Date.now() - started} ms for the inventory`,
    );
    assert.ok(
      inventories <= 2,
      "the inventory is walked once, in the background",
    );
  } finally {
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("a tier is ready as soon as every archive it needs exists, whoever built them", async () => {
  const directory = await tempDirectory("astro-mirror-tier-ready-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = { ...survey, upstreamRoot: "http://127.0.0.1:1/" };
    // The standard tier (orders 0..4): the low-order archive plus the twelve
    // order-4 archives.
    const archives = [
      ["Norder3", "Chunk3", "0.tar"],
      ...Array.from({ length: 12 }, (unused, chunkPix) => [
        "Norder4",
        "Chunk0",
        `${chunkPix}.tar`,
      ]),
    ];
    let total = 0;
    for (const [index, [order, chunk, name]] of archives.entries()) {
      const archiveDirectory = join(
        directory,
        "archives",
        survey.id,
        order,
        chunk,
      );
      // eslint-disable-next-line no-await-in-loop
      await mkdir(archiveDirectory, { recursive: true });
      const size = 1000 + index;
      // eslint-disable-next-line no-await-in-loop
      await writeFile(join(archiveDirectory, name), Buffer.alloc(size));
      total += size;
      // eslint-disable-next-line no-await-in-loop
      const state = await mirror.tierState({
        survey: testSurvey,
        maxOrder: 4,
        archiveChunkDelta: 4,
      });
      if (index < archives.length - 1)
        assert.deepEqual(state, { state: "on-demand" }, `${index + 1} of 13`);
      else assert.deepEqual(state, { state: "ready", exactBytes: total });
    }
  } finally {
    await removeTempDirectory(directory);
  }
});

test("a root answering a 404 page for every path (an outage) is passed over: the next root serves the tile", async () => {
  // What the CDS's primary host answered on 2026-11-15 for both DSS surveys.
  const outage = await createFakeHipsUpstream({
    failuresBeforeSuccess: 1000,
    failureStatus: 404,
  });
  const healthy = await createFakeHipsUpstream({ tileBytes: 333 });
  const directory = await tempDirectory("astro-mirror-outage-404-");
  let time = 1_000_000;
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      now: () => time,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: outage.url,
      upstreamRoots: [outage.url, healthy.url],
    };
    const result = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 7,
      extension: "jpg",
    });
    assert.equal(result.status, "ready");
    assert.equal(result.size, 333);
    // A 404 is never retried on the same host, nor counted by its breaker.
    assert.equal(outage.requestCount, 1);
    assert.equal(healthy.requestCount, 1);
    // Proven in an outage (the next root had the tile): passed over for a
    // while, the next tiles go straight to the root that serves them.
    const second = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 8,
      extension: "jpg",
    });
    assert.equal(second.status, "ready");
    assert.equal(outage.requestCount, 1, "the outage root is passed over");
    assert.equal(healthy.requestCount, 2);
    time += 121_000;
    await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 9,
      extension: "jpg",
    });
    assert.equal(outage.requestCount, 2, "asked again once the pause ran out");
  } finally {
    await outage.close();
    await healthy.close();
    await removeTempDirectory(directory);
  }
});

test("a tile every root says it does not have is absent, not unavailable", async () => {
  const first = await createFakeHipsUpstream({ tileBody: () => null });
  const second = await createFakeHipsUpstream({ tileBody: () => null });
  const directory = await tempDirectory("astro-mirror-absent-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const result = await mirror.ensureTile({
      survey: {
        ...survey,
        upstreamRoot: first.url,
        upstreamRoots: [first.url, second.url],
      },
      order: 3,
      pix: 9,
      extension: "jpg",
    });
    assert.equal(result.status, "absent");
    assert.equal(result.code, "sky_tiles_tile_absent");
    assert.equal(first.requestCount, 1);
    assert.equal(second.requestCount, 1);
  } finally {
    await first.close();
    await second.close();
    await removeTempDirectory(directory);
  }
});

test("a 404 from one root and no answer from the other is unavailable, never absent", async () => {
  const outage = await createFakeHipsUpstream({ tileBody: () => null });
  const dead = await unreachableUpstreamUrl();
  const directory = await tempDirectory("astro-mirror-404-and-dead-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    for (const roots of [
      [outage.url, dead],
      [dead, outage.url],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await mirror.ensureTile({
        survey: { ...survey, upstreamRoot: roots[0], upstreamRoots: roots },
        order: 3,
        pix: 10,
        extension: "jpg",
      });
      assert.equal(result.status, "unavailable", roots.join(" then "));
      assert.equal(result.code, "sky_tiles_upstream_unavailable");
      assert.ok(result.retryAfterSeconds > 0);
    }
  } finally {
    await outage.close();
    await removeTempDirectory(directory);
  }
});

test("a tile request answers within its deadline, and the tile its fetch brings is served next time", async () => {
  const slow = await createFakeHipsUpstream({ latencyMs: 400, tileBytes: 55 });
  const directory = await tempDirectory("astro-mirror-tile-deadline-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      tileRequestDeadlineMs: 50,
      upstreamConnectTimeoutMs: 5000,
      upstreamTimeoutMs: 5000,
    });
    const testSurvey = { ...survey, upstreamRoot: slow.url };
    const request = { survey: testSurvey, order: 3, pix: 11, extension: "jpg" };
    const started = Date.now();
    const first = await mirror.ensureTile(request);
    const elapsedMs = Date.now() - started;
    assert.equal(first.status, "unavailable");
    assert.equal(first.code, "sky_tiles_upstream_unavailable");
    assert.equal(first.retryAfterSeconds, 30);
    assert.ok(elapsedMs < 400, `answered after ${elapsedMs} ms`);
    // The fetch went on: a later request with time to wait joins it rather
    // than asking the upstream again.
    mirror.tileRequestDeadlineMs = 10_000;
    const second = await mirror.ensureTile(request);
    assert.equal(second.status, "ready");
    assert.equal(second.size, 55);
    assert.equal(slow.requestCount, 1, "the tile was fetched once");
  } finally {
    await slow.close();
    await removeTempDirectory(directory);
  }
});

test("a root passed over after an outage page never makes a tile absent: the other roots' refusal is unavailable", async () => {
  const outage = await createFakeHipsUpstream({
    failuresBeforeSuccess: 1000,
    failureStatus: 404,
  });
  const second = await createFakeHipsUpstream({
    tileBody: (path) =>
      path.includes("Npix11.") ? null : Buffer.alloc(222, 1),
  });
  const directory = await tempDirectory("astro-mirror-outage-absent-");
  try {
    const mirror = createSkyTileMirror({ directory, sleepImpl: fastSleep });
    const testSurvey = {
      ...survey,
      upstreamRoot: outage.url,
      upstreamRoots: [outage.url, second.url],
    };
    const tile = (pix) =>
      mirror.ensureTile({
        survey: testSurvey,
        order: 3,
        pix,
        extension: "jpg",
      });
    assert.equal((await tile(10)).status, "ready");
    const result = await tile(11);
    assert.equal(result.status, "unavailable");
    assert.equal(outage.requestCount, 1);
  } finally {
    await outage.close();
    await second.close();
    await removeTempDirectory(directory);
  }
});

/** A download host in front of the service: answers the tiles it holds
 * (`paths`), `404` otherwise, and records each request's path and headers. */
async function fakeDownloadHost(held = new Set()) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ path: request.url, headers: request.headers });
    if (held.has(request.url))
      response.writeHead(200).end(Buffer.alloc(222, 7));
    else response.writeHead(404).end("Not in the bucket\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    requests,
    root: `http://127.0.0.1:${server.address().port}/api/v1/sky-tiles/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("the extra root (a download host's object store) is asked first, with the header that keeps it from asking the service back", async () => {
  const host = await fakeDownloadHost(
    new Set(["/api/v1/sky-tiles/dss-colour/Norder3/Dir0/Npix7.jpg"]),
  );
  const upstream = await createFakeHipsUpstream({ tileBytes: 333 });
  const directory = await tempDirectory("astro-mirror-extra-root-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      extraRoot: host.root,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: upstream.url,
      upstreamRoots: [upstream.url],
    };
    const held = await mirror.ensureTile({
      survey: testSurvey,
      order: 3,
      pix: 7,
      extension: "jpg",
    });
    assert.equal(held.status, "ready");
    assert.equal(held.size, 222);
    assert.equal(upstream.requestCount, 0);
    assert.equal(host.requests[0].headers["x-astro-sky-r2-only"], "1");

    // Not held: one request to the host, never retried, then the survey's
    // root; the host is asked again for the next tile (a 404 there is not
    // an outage).
    for (const pix of [8, 9]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await mirror.ensureTile({
        survey: testSurvey,
        order: 3,
        pix,
        extension: "jpg",
      });
      assert.equal(result.status, "ready");
      assert.equal(result.size, 333);
    }
    assert.deepEqual(
      host.requests.map((request) => request.path),
      [
        "/api/v1/sky-tiles/dss-colour/Norder3/Dir0/Npix7.jpg",
        "/api/v1/sky-tiles/dss-colour/Norder3/Dir0/Npix8.jpg",
        "/api/v1/sky-tiles/dss-colour/Norder3/Dir0/Npix9.jpg",
      ],
    );
    assert.equal(upstream.requestCount, 2);
    // The upstream roots never receive the header.
    assert.ok(
      upstream.requests.every(
        (request) => !request.headers["x-astro-sky-r2-only"],
      ),
    );
  } finally {
    await host.close();
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("the extra root never decides that a tile is absent: only the survey's roots do", async () => {
  const host = await fakeDownloadHost();
  const dead = await unreachableUpstreamUrl();
  const nowhere = await createFakeHipsUpstream({ tileBody: () => null });
  const directory = await tempDirectory("astro-mirror-extra-absent-");
  try {
    for (const extraRoot of [host.root, `${dead}api/v1/sky-tiles/`]) {
      const mirror = createSkyTileMirror({
        directory,
        sleepImpl: fastSleep,
        extraRoot,
      });
      // eslint-disable-next-line no-await-in-loop
      const result = await mirror.ensureTile({
        survey: {
          ...survey,
          upstreamRoot: nowhere.url,
          upstreamRoots: [nowhere.url],
        },
        order: 3,
        pix: 11,
        extension: "jpg",
      });
      assert.equal(result.status, "absent", extraRoot);
      mirror.dispose();
    }
  } finally {
    await host.close();
    await nowhere.close();
    await removeTempDirectory(directory);
  }
});

test("ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT: unset by default, https only (http on loopback), always ending in a slash", () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(skyTileExtraRoot({}), null);
    assert.equal(
      skyTileExtraRoot({ ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT: " " }),
      null,
    );
    assert.equal(
      skyTileExtraRoot({
        ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT:
          "https://downloads.example/api/v1/sky-tiles",
      }),
      "https://downloads.example/api/v1/sky-tiles/",
    );
    assert.equal(
      skyTileExtraRoot({
        ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT:
          "http://127.0.0.1:9/api/v1/sky-tiles/",
      }),
      "http://127.0.0.1:9/api/v1/sky-tiles/",
    );
    for (const bad of [
      "http://downloads.example/api/v1/sky-tiles/",
      "https://downloads.example/api/v1/sky-tiles/?x=1",
      "not an address",
    ])
      assert.equal(
        skyTileExtraRoot({ ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT: bad }),
        null,
        bad,
      );
  } finally {
    console.warn = warn;
  }
});

/**
 * A `fetchImpl` with no network: `doomed` origins hold every request until
 * the test lets them go (a host that takes the connection and stalls); the
 * others answer at once. It counts the requests in flight to the surveys'
 * own hosts (the extra root excluded), to check the total stays polite.
 */
function laneFetch({ doomed, extraOrigin = null, absent = () => false }) {
  let releaseAll;
  const held = new Promise((resolveHeld) => {
    releaseAll = resolveHeld;
  });
  const stats = { publicActive: 0, publicMax: 0, doomedAsked: 0 };
  const fetchImpl = async (url, { signal } = {}) => {
    const origin = new URL(url).origin;
    const counted = origin !== extraOrigin;
    if (counted) {
      stats.publicActive += 1;
      stats.publicMax = Math.max(stats.publicMax, stats.publicActive);
    }
    try {
      if (doomed.has(origin)) {
        stats.doomedAsked += 1;
        await new Promise((resolveWait, reject) => {
          held.then(resolveWait);
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return new Response("synthetic outage", { status: 503 });
      }
      if (absent(url)) return new Response("not here", { status: 404 });
      return new Response(Buffer.alloc(64, 7));
    } finally {
      if (counted) stats.publicActive -= 1;
    }
  };
  return { fetchImpl, stats, release: () => releaseAll() };
}

/** Whether `promise` settles within `ms` of real time (a wide bound). */
async function settlesWithin(promise, ms) {
  let timer;
  const late = new Promise((resolveLate) => {
    timer = setTimeout(() => resolveLate("late"), ms);
  });
  try {
    return (await Promise.race([promise.then(() => "settled"), late])) ===
      "settled"
      ? true
      : false;
  } finally {
    clearTimeout(timer);
  }
}

test("a cutout's tiles never wait behind tile routes stuck on a failing host, and the hosts never see more than the slots", async () => {
  const directory = await tempDirectory("astro-mirror-lanes-");
  const lanes = laneFetch({ doomed: new Set(["https://doomed.invalid"]) });
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      fetchImpl: lanes.fetchImpl,
      sleepImpl: fastSleep,
      // Far longer than the test: only the release ends the stall.
      upstreamConnectTimeoutMs: 120_000,
      upstreamTimeoutMs: 120_000,
      tileRequestDeadlineMs: 120_000,
      retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
    });
    const failing = {
      ...survey,
      id: "cta-fram-colour",
      upstreamRoot: "https://doomed.invalid/",
      upstreamRoots: ["https://doomed.invalid/"],
    };
    const healthy = {
      ...survey,
      upstreamRoot: "https://healthy.invalid/",
      upstreamRoots: ["https://healthy.invalid/"],
    };
    // A map asking eight tiles of the failing survey: all stuck.
    const stuck = [];
    for (let pix = 0; pix < 8; pix += 1)
      stuck.push(
        mirror.ensureTile({
          survey: failing,
          order: 3,
          pix,
          extension: "png",
        }),
      );
    await new Promise((resolveTick) => setImmediate(resolveTick));
    const cutoutTiles = [];
    for (let pix = 100; pix < 106; pix += 1)
      cutoutTiles.push(
        mirror.ensureTile({
          survey: healthy,
          order: 6,
          pix,
          extension: "jpg",
          lane: "cutout",
          waitForDisk: false,
        }),
      );
    assert.equal(
      await settlesWithin(Promise.all(cutoutTiles), 10_000),
      true,
      "the cutout's tiles waited behind the stuck ones",
    );
    for (const result of await Promise.all(cutoutTiles))
      assert.equal(result.status, "ready");
    // The stuck requests hold at most the slots left to them.
    assert.ok(lanes.stats.doomedAsked <= 2, `${lanes.stats.doomedAsked}`);
    lanes.release();
    await Promise.all(stuck);
    await mirror.idle();
    assert.ok(lanes.stats.publicMax <= 4, `${lanes.stats.publicMax} at once`);
  } finally {
    lanes.release();
    await removeTempDirectory(directory);
  }
});

test("the extra root has slots of its own: never behind the surveys' hosts", async () => {
  const directory = await tempDirectory("astro-mirror-extra-lane-");
  const extraOrigin = "https://downloads.invalid";
  // The download host has the colour tiles, not the red ones: those go on
  // to the survey's host, which stalls.
  const lanes = laneFetch({
    doomed: new Set(["https://doomed.invalid"]),
    extraOrigin,
    absent: (url) => url.includes("/dss2-red/"),
  });
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      fetchImpl: lanes.fetchImpl,
      sleepImpl: fastSleep,
      upstreamConnectTimeoutMs: 120_000,
      upstreamTimeoutMs: 120_000,
      tileRequestDeadlineMs: 120_000,
      retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
      extraRoot: `${extraOrigin}/api/v1/sky-tiles/`,
    });
    const doomedRoots = {
      upstreamRoot: "https://doomed.invalid/",
      upstreamRoots: ["https://doomed.invalid/"],
    };
    const stuck = [];
    for (let pix = 0; pix < 8; pix += 1)
      stuck.push(
        mirror.ensureTile({
          survey: { ...survey, ...doomedRoots, id: "dss2-red" },
          order: 3,
          pix,
          extension: "jpg",
          lane: "cutout",
        }),
      );
    // Let every stuck tile reach the stalled host and take its slot.
    for (let turn = 0; turn < 20; turn += 1)
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolveTick) => setImmediate(resolveTick));
    assert.equal(lanes.stats.doomedAsked, 4);
    const served = mirror.ensureTile({
      survey: { ...survey, ...doomedRoots },
      order: 4,
      pix: 9,
      extension: "jpg",
      lane: "cutout",
    });
    assert.equal(await settlesWithin(served, 10_000), true);
    assert.equal((await served).status, "ready");
    lanes.release();
    await Promise.all(stuck);
    await mirror.idle();
  } finally {
    lanes.release();
    await removeTempDirectory(directory);
  }
});

/**
 * A `fetchImpl` with no network and a simulated clock for the breakers:
 * `dead` origins fail to connect (the error `fetch` throws for a refused or
 * timed-out connection), or answer once `alive` says so; the others answer.
 */
function deadHostFetch(deadOrigin) {
  const asked = { dead: 0, healthy: 0 };
  let alive = false;
  const fetchImpl = async (url) => {
    await Promise.resolve();
    if (new URL(url).origin === deadOrigin) {
      asked.dead += 1;
      if (!alive) throw new TypeError("fetch failed");
      return new Response(Buffer.alloc(32, 3));
    }
    asked.healthy += 1;
    return new Response(Buffer.alloc(48, 5));
  };
  return {
    fetchImpl,
    asked,
    revive: () => {
      alive = true;
    },
  };
}

function captureWarnings() {
  const lines = [];
  const warn = console.warn;
  console.warn = (line) => lines.push(String(line));
  return { lines, restore: () => (console.warn = warn) };
}

test("a dead host makes a burst of tiles wait once, not once per tile that already passed the breaker", async () => {
  const directory = await tempDirectory("astro-mirror-dead-burst-");
  const host = deadHostFetch("https://dead.invalid");
  const warnings = captureWarnings();
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      fetchImpl: host.fetchImpl,
      sleepImpl: fastSleep,
      now: () => 1_000_000,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: "https://dead.invalid/",
      upstreamRoots: ["https://dead.invalid/", "https://healthy.invalid/"],
    };
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        mirror.ensureTile({
          survey: testSurvey,
          order: 6,
          pix: 460 + index,
          extension: "jpg",
          waitForDisk: false,
        }),
      ),
    );
    assert.ok(results.every((result) => result.status === "ready"));
    // The first slots' worth of tiles found it dead; every tile that was
    // still waiting for a slot passed it over without asking.
    assert.ok(host.asked.dead <= 4, `${host.asked.dead} requests to it`);
    assert.equal(host.asked.healthy, 12);
    const [health] = mirror.upstreamHealth();
    assert.equal(health.origin, "https://dead.invalid");
    assert.equal(health.down, true);
    assert.equal(
      warnings.lines.filter((line) => /dead\.invalid is down/.test(line))
        .length,
      1,
    );
    await mirror.idle();
  } finally {
    warnings.restore();
    await removeTempDirectory(directory);
  }
});

test("a host down is asked by no tile for its period, then by one probe alone: still down starts a longer period, an answer brings it back", async () => {
  const directory = await tempDirectory("astro-mirror-dead-period-");
  const host = deadHostFetch("https://dead.invalid");
  const warnings = captureWarnings();
  let clock = 1_000_000;
  let pix = 1000;
  try {
    const mirror = createSkyTileMirror({
      directory,
      concurrency: 4,
      fetchImpl: host.fetchImpl,
      sleepImpl: fastSleep,
      now: () => clock,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: "https://dead.invalid/",
      upstreamRoots: ["https://dead.invalid/", "https://healthy.invalid/"],
    };
    const burst = (count) =>
      Promise.all(
        Array.from({ length: count }, () => {
          pix += 1;
          return mirror.ensureTile({
            survey: testSurvey,
            order: 7,
            pix,
            extension: "jpg",
            waitForDisk: false,
          });
        }),
      );
    // Two failures in a row: down.
    await burst(1);
    await burst(1);
    assert.equal(host.asked.dead, 2);
    assert.equal(mirror.upstreamHealth()[0].down, true);
    // Its first period (one minute): nobody asks it.
    clock += 30_000;
    await burst(8);
    clock += 29_000;
    await burst(8);
    assert.equal(host.asked.dead, 2, "asked during its period");
    // The period over: one probe among eight tiles, the others pass it over.
    clock += 2_000;
    await burst(8);
    assert.equal(host.asked.dead, 3, "one probe");
    // Still down: the next period is two minutes, from now.
    clock += 119_000;
    await burst(8);
    assert.equal(host.asked.dead, 3);
    clock += 2_000;
    await burst(8);
    assert.equal(host.asked.dead, 4, "the second probe");
    // Each probe that finds it down doubles the period, never past an hour.
    for (let probe = 0; probe < 8; probe += 1) {
      clock += 3_600_000 + 1_000;
      // eslint-disable-next-line no-await-in-loop
      await burst(4);
    }
    assert.equal(host.asked.dead, 12);
    const longest = mirror.upstreamHealth()[0].until - clock;
    assert.ok(longest <= 3_600_000, `${longest} ms`);
    assert.ok(longest > 1_800_000, `${longest} ms`);
    // It answers again: the probe brings it back, and every tile asks it.
    host.revive();
    clock += 3_600_000 + 1_000;
    await burst(1);
    assert.equal(host.asked.dead, 13);
    assert.deepEqual(mirror.upstreamHealth(), []);
    await burst(4);
    assert.equal(host.asked.dead, 17);
    assert.ok(
      warnings.lines.some((line) => /dead\.invalid answers again/.test(line)),
      warnings.lines.join("\n"),
    );
    await mirror.idle();
  } finally {
    warnings.restore();
    await removeTempDirectory(directory);
  }
});

test("one lost connection never benches a healthy host", async () => {
  const directory = await tempDirectory("astro-mirror-one-loss-");
  let lost = 1;
  let asked = 0;
  try {
    const mirror = createSkyTileMirror({
      directory,
      fetchImpl: async () => {
        asked += 1;
        if (lost-- > 0) throw new TypeError("fetch failed");
        return new Response(Buffer.alloc(16, 1));
      },
      sleepImpl: fastSleep,
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: "https://flaky.invalid/",
      upstreamRoots: ["https://flaky.invalid/"],
    };
    const tile = (pix) =>
      mirror.ensureTile({
        survey: testSurvey,
        order: 3,
        pix,
        extension: "jpg",
      });
    assert.equal((await tile(1)).status, "unavailable");
    assert.equal((await tile(2)).status, "ready");
    assert.equal((await tile(3)).status, "ready");
    assert.equal(asked, 3);
    assert.deepEqual(mirror.upstreamHealth(), []);
  } finally {
    await removeTempDirectory(directory);
  }
});

test("the extra root is not asked for an order deeper than ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT_MAX_ORDER", async () => {
  const host = await fakeDownloadHost(new Set());
  const upstream = await createFakeHipsUpstream({ tileBytes: 333 });
  const directory = await tempDirectory("astro-mirror-extra-max-order-");
  try {
    const mirror = createSkyTileMirror({
      directory,
      sleepImpl: fastSleep,
      extraRoot: host.root,
      extraRootMaxOrder: skyTileExtraRootMaxOrder({
        ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT_MAX_ORDER: "7",
      }),
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: upstream.url,
      upstreamRoots: [upstream.url],
    };
    for (const [order, pix] of [
      [7, 1000],
      [8, 4000],
      [9, 16000],
    ])
      // eslint-disable-next-line no-await-in-loop
      assert.equal(
        (
          await mirror.ensureTile({
            survey: testSurvey,
            order,
            pix,
            extension: "jpg",
          })
        ).status,
        "ready",
      );
    // Order 7 asked of the download host (a 404 there), 8 and 9 not.
    assert.deepEqual(
      host.requests.map((request) => request.path),
      ["/api/v1/sky-tiles/dss-colour/Norder7/Dir0/Npix1000.jpg"],
    );
    assert.equal(upstream.requestCount, 3);
  } finally {
    await host.close();
    await upstream.close();
    await removeTempDirectory(directory);
  }
});

test("ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT_MAX_ORDER: unset is no bound, a whole number from 0 otherwise", () => {
  const warnings = captureWarnings();
  try {
    assert.equal(skyTileExtraRootMaxOrder({}), null);
    assert.equal(
      skyTileExtraRootMaxOrder({
        ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT_MAX_ORDER: " ",
      }),
      null,
    );
    assert.equal(
      skyTileExtraRootMaxOrder({
        ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT_MAX_ORDER: "0",
      }),
      0,
    );
    assert.equal(
      skyTileExtraRootMaxOrder({
        ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT_MAX_ORDER: "8",
      }),
      8,
    );
    for (const wrong of ["-1", "7.5", "seven"])
      assert.equal(
        skyTileExtraRootMaxOrder({
          ASTRO_PORTAL_SKY_TILE_EXTRA_ROOT_MAX_ORDER: wrong,
        }),
        null,
      );
    assert.equal(warnings.lines.length, 3);
  } finally {
    warnings.restore();
  }
});

test("an archive is built only once its tiles are written to the cache: nothing it fetched is still being written when it says it is built", async () => {
  const directory = await tempDirectory("astro-mirror-archive-stores-");
  let release;
  const gate = new Promise((resolveGate) => {
    release = resolveGate;
  });
  let writesWaiting = 0;
  try {
    const mirror = createSkyTileMirror({
      directory,
      fetchImpl: async () => new Response(Buffer.alloc(40, 2)),
      sleepImpl: fastSleep,
      writeTileFile: async (path, bytes) => {
        writesWaiting += 1;
        await gate;
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
      },
    });
    const testSurvey = {
      ...survey,
      upstreamRoot: "https://healthy.invalid/",
      upstreamRoots: ["https://healthy.invalid/"],
    };
    const request = order5Archive(testSurvey);
    assert.equal((await mirror.ensureArchive(request)).status, "building");
    // Every tile is fetched and appended; their writes are held.
    for (let turn = 0; turn < 200 && writesWaiting < 256; turn += 1)
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolveTurn) => setImmediate(resolveTurn));
    assert.equal(writesWaiting, 256);
    for (let turn = 0; turn < 50; turn += 1)
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolveTurn) => setImmediate(resolveTurn));
    assert.notEqual(
      (await mirror.ensureArchive(request)).status,
      "ready",
      "built while its tiles were still being written",
    );
    release();
    assert.equal((await waitForArchive(mirror, request)).status, "ready");
    await mirror.idle();
  } finally {
    release();
    await removeTempDirectory(directory);
  }
});

test("a request never waits for its own probe, nor for long for another's", async () => {
  const directory = await tempDirectory("astro-mirror-own-probe-");
  let clock = 1_000_000;
  let mode = "dead";
  const warnings = captureWarnings();
  try {
    const mirror = createSkyTileMirror({
      directory,
      fetchImpl: async (url, { signal } = {}) => {
        if (mode === "dead") throw new TypeError("fetch failed");
        if (mode === "absent") return new Response("no", { status: 404 });
        // A probe that never answers, whatever its signal says.
        return new Promise(() => {});
      },
      sleepImpl: fastSleep,
      now: () => clock,
      upstreamConnectTimeoutMs: 200,
      upstreamTimeoutMs: 400,
    });
    const twice = {
      ...survey,
      // The same host listed twice.
      upstreamRoot: "https://twice.invalid/a/",
      upstreamRoots: ["https://twice.invalid/a/", "https://twice.invalid/b/"],
    };
    const tile = (pix) =>
      mirror.ensureTile({ survey: twice, order: 3, pix, extension: "jpg" });
    await tile(1);
    await tile(2);
    assert.equal(mirror.upstreamHealth()[0].down, true);
    // The period over, the host answers a 404: this request holds the probe
    // when it reaches the host's second root, and must not wait for itself.
    clock += 61_000;
    mode = "absent";
    const own = tile(3);
    assert.equal(await settlesWithin(own, 10_000), true, "waited for itself");
    assert.equal((await own).status, "unavailable");

    // Another request's probe that never answers: one with no other root
    // waits a bounded time, then passes the host over.
    const single = {
      ...survey,
      upstreamRoot: "https://single.invalid/",
      upstreamRoots: ["https://single.invalid/"],
    };
    mode = "dead";
    const lone = (pix) =>
      mirror.ensureTile({ survey: single, order: 3, pix, extension: "jpg" });
    await lone(10);
    await lone(11);
    clock += 61_000;
    mode = "silent";
    lone(12); // the probe, never answered
    const waiting = lone(13);
    assert.equal(await settlesWithin(waiting, 10_000), true, "waited forever");
    assert.equal((await waiting).status, "unavailable");
  } finally {
    warnings.restore();
    await removeTempDirectory(directory);
  }
});
