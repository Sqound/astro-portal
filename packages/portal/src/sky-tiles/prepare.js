/**
 * The background preparation of a sky-backdrop tier: a task that builds, one
 * after the other, every archive of a tier the mirror does not have yet, in
 * the order the mobile application downloads them — the low-order archive,
 * then order by order, pixel by pixel (`tierArchiveAddresses`) — and reports
 * its progress. A service whose mirror is empty otherwise builds an archive
 * only when somebody asks for it, about one a minute from the CDS, and stops
 * building as soon as nobody asks: the phone waited on a `503` for each
 * archive in turn, unable to say why.
 *
 * What it is, and is not:
 *
 * - One task at a time for the whole service, whatever its number of
 *   replicas: the replica that holds the lease of the shared disk
 *   (`preparation-store.js`) prepares, the others read what it writes there
 *   and answer the same state. A request for a tier it already covers —
 *   tiers are cumulative: comfort holds everything standard does — joins it;
 *   a larger one waits in `queued` and starts by itself, skipping every
 *   archive already there. A request made to another replica is written on
 *   the shared disk, and the holder takes it up at its next beat.
 * - It survives a restart. What was asked for stays on the shared disk until
 *   it is complete; a holder that stops renewing its lease (killed, scaled
 *   in, restarted) loses it once it expires, and the next replica that looks
 *   — at a `GET`, at its own start (`resume`), or when the lease it saw
 *   expires — takes it and goes on, from the archives already built and the
 *   tiles an interrupted archive left behind. `idle` is only ever said of a
 *   tier nobody asked for.
 * - It never takes the service's processor. The archives are built by the
 *   mirror's builder process, at the lowest priority (`archive-builder.js`),
 *   through the mirror's own connection limit and host breakers, with a small
 *   window of tiles requested ahead, so an archive asked for directly is
 *   built ahead of it (`mirror.js`).
 * - It never loops on a failure. A CDS that does not answer puts it in
 *   `waiting` with the cause and the time of the next attempt (30 s, doubling
 *   up to 5 min, and at least as long as the breaker's cooldown); a tile the
 *   CDS refuses for good ends it in `failed`, until asked again.
 * - The archives of a tier being prepared are protected from the byte
 *   budget's eviction (`mirror.protectArchives`), and a tier that could not
 *   fit in the configured budget is refused up front
 *   (`sky_backdrop_tier_exceeds_mirror_limit`), never started and evicted
 *   from under itself.
 *
 * Time, the timers, the mirror and the shared store are injected, so that the
 * tests drive them — two preparers over one directory are two replicas.
 */

import { join } from "node:path";

import {
  archiveRelativePath,
  archiveTileAddresses,
  archiveTileCount,
  tierArchiveAddresses,
} from "./geometry.js";
import { skyTileMirror } from "./mirror.js";
import { createPreparationStore } from "./preparation-store.js";
import {
  defaultSkyBackdropSurveyId,
  dssColourMeanTileBytesByOrder,
  skyBackdropArchiveChunkDelta,
  skyBackdropSurveys,
  skyBackdropTierDefinitions,
} from "./surveys.js";
import { skyBackdropTierFit } from "./tier-fit.js";

/** What the routes answer, as `{ code, status, details }`. */
export class SkyBackdropPrepareError extends Error {
  constructor(code, message, status, details = {}) {
    super(message);
    this.name = "SkyBackdropPrepareError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// ---------------------------------------------------------------- the limiter

/**
 * A sliding window per client: `limit` requests in `periodMs`. Same model as
 * `portal-app/routes/api/logs/route.js`'s, with its memory bounded (`maximumClients`).
 * `take` says whether one more request is allowed and, if not, in how many
 * seconds the oldest one ages out.
 */
export function createTriggerLimiter({
  limit = 10,
  periodMs = 60_000,
  now = Date.now,
  maximumClients = 500,
} = {}) {
  const attempts = new Map();
  return {
    get size() {
      return attempts.size;
    },
    take(key) {
      const timestamp = now();
      const recent = (attempts.get(key) || []).filter(
        (entry) => entry > timestamp - periodMs,
      );
      if (recent.length >= limit) {
        attempts.set(key, recent);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((recent[0] + periodMs - timestamp) / 1000),
          ),
        };
      }
      recent.push(timestamp);
      attempts.set(key, recent);
      if (attempts.size > maximumClients) {
        for (const [candidate, entries] of attempts) {
          if (!entries.some((entry) => entry > timestamp - periodMs))
            attempts.delete(candidate);
        }
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

let sharedLimiter = null;

/** The one limiter of a running process: every client may start ten
 * preparations a minute (`POST .../prepare`); reading is never limited. */
export function skyBackdropPrepareLimiter() {
  if (!sharedLimiter) sharedLimiter = createTriggerLimiter();
  return sharedLimiter;
}

// ------------------------------------------------------------------- the task

/** How long, in seconds, a client is advised to wait before reading the state
 * again. Never more than a minute: a platform may put an idle service to sleep,
 * and a preparation in progress does not count as a request — a client that
 * reads at this pace keeps it awake. */
const runningPollSeconds = 15;
const queuedPollSeconds = 30;
const waitingPollBounds = { min: 15, max: 60 };

/** Fetched tiles needed before the task's own pace replaces the mirror's. */
const minimumFetchedTilesForPace = 8;

/** How often the holder of the lease writes its state, takes up the requests
 * made to other replicas and, every third of the lease, renews it. */
const defaultHeartbeatMs = 5_000;
const defaultLeaseMs = 90_000;

function defaultSchedule(callback, milliseconds) {
  const timer = setTimeout(callback, milliseconds);
  timer.unref?.();
  return () => clearTimeout(timer);
}

const iso = (milliseconds) => new Date(milliseconds).toISOString();

/** Why a build failed, as the task reports it. */
function classify(error) {
  if (error?.permanent) return { reason: "upstream_rejected", permanent: true };
  if (
    error?.connectionFailure ||
    error?.retryableStatus !== undefined ||
    error?.exhausted
  )
    return {
      reason: "upstream_unavailable",
      retryAfterSeconds: Number(error.retryAfterSeconds) || 0,
    };
  // A file-system error (a full disk, a share that went away).
  if (error?.syscall) return { reason: "storage_error" };
  return { reason: "internal_error" };
}

/**
 * @param {object} [options]
 * @param {object} [options.mirror] a `createSkyTileMirror()` instance.
 * @param {() => object} [options.survey] the survey to prepare — resolved at
 *   each use, since the table can be patched (tests) or reloaded.
 * @param {{ id: string, maxOrder: number }[]} [options.tiers] the tiers a
 *   client may ask for, by id.
 * @param {number} [options.archiveChunkDelta]
 * @param {object} [options.meanTileBytesByOrder] the tile sizes the size
 *   check uses; the mirror's observed means by default.
 * @param {() => number} [options.now] milliseconds since the epoch.
 * @param {(callback: () => void, milliseconds: number) => () => void} [options.schedule]
 *   arms the retry timer, returns what cancels it.
 * @param {(callback: () => void, milliseconds: number) => () => void} [options.heartbeat]
 *   arms the holder's beat and a reader's look at an expiring lease.
 * @param {object} [options.store] a `createPreparationStore()` over the
 *   shared disk; one over `<mirror>/preparation/<survey>/` by default.
 * @param {{ base: number, max: number }} [options.retryBackoffSeconds]
 */
export function createSkyBackdropPreparer({
  mirror = skyTileMirror(),
  survey: surveyOf = () => skyBackdropSurveys[defaultSkyBackdropSurveyId],
  tiers = skyBackdropTierDefinitions,
  archiveChunkDelta = skyBackdropArchiveChunkDelta,
  meanTileBytesByOrder = null,
  now = () => mirror.now(),
  schedule = defaultSchedule,
  heartbeat = defaultSchedule,
  heartbeatMs = defaultHeartbeatMs,
  leaseMs = defaultLeaseMs,
  owner = undefined,
  store = createPreparationStore({
    directory: join(mirror.directory, "preparation", surveyOf().id),
    now,
    leaseMs,
    ...(owner ? { owner } : {}),
  }),
  retryBackoffSeconds = { base: 30, max: 300 },
} = {}) {
  const definitions = [...tiers].sort((a, b) => a.maxOrder - b.maxOrder);
  // This replica's tasks, while it holds the lease: queued, the one running
  // or waiting, and failed ones (kept so that reading says why, until the
  // tier is asked for again).
  const jobs = [];
  let active = null;
  let disposed = false;
  let cancelWait = null;
  // `{ generation, renewedAt }` while this replica holds the lease.
  let leadership = null;
  let leading = null;
  let cancelBeat = null;
  let cancelWatch = null;
  let publishing = Promise.resolve();

  function tierNamed(id) {
    const tier = definitions.find((entry) => entry.id === id);
    if (!tier)
      throw new SkyBackdropPrepareError(
        "sky_backdrop_tier_unknown",
        `Unknown sky-backdrop tier "${id}".`,
        404,
      );
    return tier;
  }

  const known = (id) => definitions.find((entry) => entry.id === id) ?? null;

  const covers = (larger, smaller) => larger.maxOrder >= smaller.maxOrder;

  function progressOf(tier) {
    return mirror.tierArchiveProgress({
      survey: surveyOf(),
      maxOrder: tier.maxOrder,
      archiveChunkDelta,
    });
  }

  // ------------------------------------------------------------- size check

  /**
   * Whether [tier] can fit in the mirror's byte budget, by `tier-fit.js` — the
   * rule the manifest announces a tier `unavailable` by, so that what it
   * announces is what is refused here.
   */
  async function assertFits(tier) {
    const means =
      meanTileBytesByOrder ??
      (await mirror.observedMeanTileBytesByOrder(
        surveyOf().id,
        dssColourMeanTileBytesByOrder,
      ));
    const fit = skyBackdropTierFit({
      tier,
      meanTileBytesByOrder: means,
      archiveChunkDelta,
      maxBytes: mirror.maxBytes,
      evictionTargetRatio: mirror.evictionTargetRatio,
    });
    if (fit.fits) return;
    throw new SkyBackdropPrepareError(
      "sky_backdrop_tier_exceeds_mirror_limit",
      `The "${tier.id}" tier needs about ${fit.requiredBytes} bytes of this ` +
        `portal's sky-tile mirror, whose limit is ${mirror.maxBytes} bytes ` +
        `(${fit.usableBytes} usable). Raise ` +
        `ASTRO_PORTAL_SKY_TILE_MIRROR_MAX_BYTES to at least ` +
        `${fit.minimumLimitBytes} to prepare it.`,
      409,
      {
        tier: tier.id,
        requiredBytes: fit.requiredBytes,
        limitBytes: mirror.maxBytes,
        minimumLimitBytes: fit.minimumLimitBytes,
      },
    );
  }

  // ------------------------------------------------------- the shared view

  /** Seconds per tile: what this task measured of its own builds once it
   * fetched enough tiles, the mirror's measured (or assumed) pace before. */
  function paceOf(job) {
    const build = job?.current?.build ?? null;
    const fetched = (job?.fetchedTiles ?? 0) + (build?.fetched ?? 0);
    const elapsedMs =
      (job?.buildingMs ?? 0) +
      (build && job.state === "running" ? now() - job.current.startedAt : 0);
    if (fetched >= minimumFetchedTilesForPace && elapsedMs > 0)
      return { secondsPerTile: elapsedMs / 1000 / fetched, basis: "measured" };
    return mirrorPace();
  }

  function mirrorPace() {
    const upstream = mirror.upstreamPace();
    return {
      secondsPerTile: upstream.secondsPerTile / mirror.concurrency,
      basis: upstream.measured ? "measured" : "assumed",
    };
  }

  /**
   * This replica's tasks as plain data — what it writes on the shared disk
   * and what every replica, this one included, describes a tier from, so
   * that two replicas cannot answer two different things.
   */
  function views() {
    return jobs.map((job) => ({
      tier: job.tier.id,
      maxOrder: job.tier.maxOrder,
      state: job.state,
      startedAt: job.startedAt,
      reason: job.reason,
      nextAttemptAt: job.nextAttemptAt,
      current: job.current
        ? {
            address: job.current.address,
            completed: job.current.completed,
            done: job.current.completed
              ? archiveTileCount(job.current.address, archiveChunkDelta)
              : (job.current.build?.done ?? 0),
          }
        : null,
      pace: job === active ? paceOf(job) : null,
    }));
  }

  /** Writes this replica's state for the others; one write at a time. */
  function publish() {
    if (!leadership || disposed) return publishing;
    const state = {
      owner: store.owner,
      generation: leadership.generation,
      writtenAt: now(),
      jobs: views(),
    };
    publishing = publishing.then(() => store.writeState(state)).catch(() => {});
    return publishing;
  }

  /**
   * The tasks a reader describes a tier from: this replica's own while it
   * holds the lease; otherwise the holder's, as written on the shared disk
   * (only its failures when nobody holds the lease any more). Either way,
   * each tier asked for and not taken up yet reads as queued behind them.
   */
  async function sharedViews() {
    let seen;
    if (leadership) seen = views();
    else {
      const [written, lease] = await Promise.all([
        store.readState(),
        store.lease(),
      ]);
      const listed = Array.isArray(written?.jobs) ? written.jobs : [];
      seen =
        store.held(lease) && lease.generation === written?.generation
          ? listed
          : listed.filter((view) => view.state === "failed");
    }
    const requests = await store.requests();
    for (const { tier: id } of requests) {
      const tier = known(id);
      if (!tier) continue;
      const taken = seen.some(
        (view) => view.state !== "failed" && view.maxOrder >= tier.maxOrder,
      );
      if (!taken)
        seen.push({
          tier: tier.id,
          maxOrder: tier.maxOrder,
          state: "queued",
          startedAt: null,
          reason: null,
          nextAttemptAt: null,
          current: null,
          pace: null,
        });
    }
    return { views: seen, requests };
  }

  /** The task that answers for [tier]: the running one when it covers it,
   * else the queued one that does (with its place in the queue), else a
   * failed one that did. */
  function handlerOf(tier, seen) {
    const running = seen.find(
      (view) => view.state === "running" || view.state === "waiting",
    );
    if (running && running.maxOrder >= tier.maxOrder) return { view: running };
    const queued = seen.filter((view) => view.state === "queued");
    const position = queued.findIndex((view) => view.maxOrder >= tier.maxOrder);
    if (position >= 0)
      return { view: queued[position], position: position + 1 };
    const failed = seen.find(
      (view) => view.state === "failed" && view.maxOrder >= tier.maxOrder,
    );
    return failed ? { view: failed } : null;
  }

  function currentOf(view) {
    if (!view?.current) return null;
    const { address, done } = view.current;
    const total = archiveTileCount(address, archiveChunkDelta);
    return {
      path: `/v1/sky-tiles/${surveyOf().id}/${archiveRelativePath(address)}`,
      order: address.order,
      chunkOrder: address.chunkOrder,
      chunkPix: address.chunkPix,
      tiles: { done, total },
    };
  }

  /** The state of [tier] as of this instant, from [seen] (`sharedViews`);
   * `progress` is what the mirror's archive index said a moment ago. */
  function describe(tier, progress, seen) {
    const complete = progress.ready >= progress.total;
    const handler = complete ? null : handlerOf(tier, seen);
    const view = handler?.view ?? null;
    const state = complete ? "complete" : (view?.state ?? "idle");
    const inProgress = state === "running" || state === "waiting";
    const running =
      seen.find(
        (entry) => entry.state === "running" || entry.state === "waiting",
      ) ?? null;

    let remainingSeconds = null;
    let remainingBasis = null;
    if (complete) remainingSeconds = 0;
    else if (inProgress || state === "queued") {
      const pace = running?.pace ?? mirrorPace();
      const current = running?.current;
      const currentKey = current ? archiveRelativePath(current.address) : null;
      let tiles = 0;
      for (const address of progress.missing) {
        tiles += archiveTileCount(address, archiveChunkDelta);
        if (
          currentKey &&
          !current.completed &&
          archiveRelativePath(address) === currentKey
        )
          tiles -= current.done ?? 0;
      }
      remainingSeconds = Math.max(0, Math.ceil(tiles * pace.secondsPerTile));
      remainingBasis = pace.basis;
    }

    let retryAfterSeconds = null;
    if (state === "running") retryAfterSeconds = runningPollSeconds;
    else if (state === "queued") retryAfterSeconds = queuedPollSeconds;
    else if (state === "waiting")
      retryAfterSeconds = Math.min(
        waitingPollBounds.max,
        Math.max(
          waitingPollBounds.min,
          Math.ceil((view.nextAttemptAt - now()) / 1000),
        ),
      );

    return {
      tier: tier.id,
      state,
      archives: { ready: progress.ready, total: progress.total },
      current:
        inProgress || state === "failed"
          ? currentOf(state === "failed" ? view : running)
          : null,
      remainingSeconds,
      remainingBasis,
      reason: state === "waiting" || state === "failed" ? view.reason : null,
      nextAttemptAt: state === "waiting" ? iso(view.nextAttemptAt) : null,
      runningTier: running ? running.tier : null,
      queuePosition: state === "queued" ? handler.position : null,
      retryAfterSeconds,
      startedAt: view?.startedAt != null ? iso(view.startedAt) : null,
      serverTime: iso(now()),
    };
  }

  async function describeNow(tier, progress) {
    const { views: seen } = await sharedViews();
    return describe(tier, progress, seen);
  }

  async function status(tierId) {
    const tier = tierNamed(tierId);
    if (!leadership) await resume();
    return describeNow(tier, await progressOf(tier));
  }

  // ------------------------------------------------------------- the lease

  /**
   * Takes the lease when nobody holds it, and with it every tier asked for
   * on the shared disk. One attempt at a time. Resolves whether this
   * replica now prepares; when another one does, a look is armed for the
   * moment its lease would expire unrenewed.
   */
  function lead() {
    if (disposed) return Promise.resolve(false);
    if (leadership) return Promise.resolve(true);
    if (!leading)
      leading = (async () => {
        try {
          const generation = await store.acquire();
          if (generation === null || disposed) {
            await watchLease();
            return false;
          }
          leadership = { generation, renewedAt: now() };
          cancelWatch?.();
          cancelWatch = null;
          await adoptFailures();
          await takeUpRequests();
          armBeat();
          await publish();
          return true;
        } catch {
          // The share is unreadable for now: the next look tries again.
          return false;
        } finally {
          leading = null;
        }
      })();
    return leading;
  }

  /** What the previous holder said had failed is still said, until asked
   * again. */
  async function adoptFailures() {
    const written = await store.readState();
    if (!Array.isArray(written?.jobs)) return;
    for (const view of written.jobs) {
      const tier = known(view.tier);
      if (view.state !== "failed" || !tier) continue;
      if (jobs.some((job) => job.tier.id === tier.id)) continue;
      jobs.push({
        ...newJob(tier),
        state: "failed",
        reason: view.reason,
        startedAt: view.startedAt,
        current: view.current
          ? { address: view.current.address, build: null, completed: false }
          : null,
        release: null,
      });
    }
  }

  /** Every tier asked for on the shared disk that no task of this replica
   * covers yet becomes one — in the order they were asked. */
  async function takeUpRequests() {
    for (const { tier: id } of await store.requests()) {
      const tier = known(id);
      if (!tier) {
        // eslint-disable-next-line no-await-in-loop
        await store.removeRequest(id);
        continue;
      }
      if (covered(tier)) continue;
      // eslint-disable-next-line no-await-in-loop
      const progress = await progressOf(tier);
      if (!leadership || disposed) return;
      if (progress.ready >= progress.total) {
        // eslint-disable-next-line no-await-in-loop
        await store.removeRequest(id);
        continue;
      }
      if (!covered(tier)) accept(tier, progress);
    }
  }

  /** While another replica holds the lease and something is asked for: look
   * again once its lease would have expired unrenewed. */
  async function watchLease() {
    if (cancelWatch || disposed) return;
    const [lease, requests] = await Promise.all([
      store.lease(),
      store.requests(),
    ]);
    if (!requests.length || cancelWatch || disposed) return;
    const wait = Math.max(1_000, (lease?.expiresAt ?? now()) - now() + 1_000);
    cancelWatch = heartbeat(() => {
      cancelWatch = null;
      void resume();
    }, wait);
  }

  function armBeat() {
    cancelBeat?.();
    cancelBeat = heartbeat(beat, heartbeatMs);
  }

  /** The holder's beat: renews the lease every third of it, takes up what
   * was asked of other replicas, writes its state. */
  async function beat() {
    cancelBeat = null;
    if (!leadership || disposed) return;
    try {
      if (now() - leadership.renewedAt >= store.leaseMs / 3) {
        const kept = await store.renew(leadership.generation);
        if (!kept) {
          // Another replica took over (this one stopped renewing for longer
          // than the lease): it prepares from now on.
          stepDown();
          return;
        }
        leadership.renewedAt = now();
      }
      await takeUpRequests();
      await publish();
    } catch {
      // The share did not answer this time; the next beat tries again.
    }
    if (leadership && !disposed) armBeat();
  }

  /** Stops this replica's tasks without touching the shared disk. */
  function abandonJobs() {
    cancelWait?.();
    for (const job of jobs) {
      job.abandoned = true;
      job.release?.();
      job.release = null;
    }
    jobs.length = 0;
    active = null;
  }

  function stepDown() {
    abandonJobs();
    leadership = null;
    cancelBeat?.();
    cancelBeat = null;
  }

  /** Nothing left to do: the state is written one last time (its failures
   * stay readable) and the lease given up at once. */
  async function finishLeadership() {
    if (!leadership) return;
    const { generation } = leadership;
    await publish();
    leadership = null;
    cancelBeat?.();
    cancelBeat = null;
    await store.release(generation).catch(() => {});
  }

  /** Takes over what is asked for when nobody prepares it — after a restart,
   * or when the replica that prepared it is gone. */
  async function resume() {
    if (disposed || leadership) return;
    let requests;
    try {
      requests = await store.requests();
    } catch {
      return;
    }
    if (requests.length) await lead();
  }

  // ---------------------------------------------------------------- the task

  function sleep(milliseconds) {
    return new Promise((resolvePromise) => {
      const cancel = schedule(() => {
        cancelWait = null;
        resolvePromise();
      }, milliseconds);
      cancelWait = () => {
        cancelWait = null;
        cancel();
        resolvePromise();
      };
    });
  }

  const stopped = (job) => disposed || job.abandoned;

  /** Adds what a finished (or failed) build cost to the task's own pace. */
  function settleBuild(job) {
    const { build, startedAt } = job.current;
    if (!build) return;
    job.fetchedTiles += build.fetched;
    job.buildingMs += Math.max(0, now() - startedAt);
    job.current.build = null;
  }

  /**
   * Waits before the next attempt, and says why: 30 s after a first failure,
   * doubling up to 5 min, and never less than the breaker's own cooldown when
   * the CDS host is in it. Nothing is tried meanwhile. Resolves `"stopped"`
   * if the preparer was disposed of (or lost the lease) in the meantime.
   */
  async function holdOn(job, cause) {
    job.reason = cause.reason;
    job.attempts += 1;
    const backoff = Math.min(
      retryBackoffSeconds.max,
      retryBackoffSeconds.base * 2 ** (job.attempts - 1),
    );
    const seconds = Math.max(backoff, cause.retryAfterSeconds ?? 0);
    job.state = "waiting";
    job.nextAttemptAt = now() + seconds * 1000;
    void publish();
    await sleep(seconds * 1000);
    if (stopped(job)) return "stopped";
    job.state = "running";
    job.reason = null;
    job.nextAttemptAt = null;
    void publish();
    return "resumed";
  }

  /** One archive, until it is built: a failure waits (or ends the task, when
   * the CDS refuses for good) and asks again. */
  async function buildOne(job, address) {
    const survey = surveyOf();
    const request = {
      survey,
      ...address,
      addresses: archiveTileAddresses(address, {
        maxOrder: survey.maxOrder,
        archiveChunkDelta,
      }),
    };
    job.current = {
      address,
      build: null,
      startedAt: now(),
      completed: false,
    };
    void publish();
    for (;;) {
      if (stopped(job)) return "stopped";
      let failure = null;
      try {
        const begun = await mirror.buildArchive(request);
        if (begun.status === "building") {
          job.current.build = begun.build;
          job.current.startedAt = begun.build.startedAt ?? now();
          try {
            await begun.build.promise;
          } catch (error) {
            failure = error;
          }
          settleBuild(job);
        }
      } catch (error) {
        failure = error;
      }
      if (stopped(job)) return "stopped";
      if (!failure) {
        job.attempts = 0;
        job.current.completed = true;
        return "built";
      }

      const cause = classify(failure);
      if (cause.permanent) {
        job.reason = cause.reason;
        job.state = "failed";
        return "failed";
      }
      // eslint-disable-next-line no-await-in-loop
      if ((await holdOn(job, cause)) === "stopped") return "stopped";
      job.current.startedAt = now();
    }
  }

  async function run(job) {
    try {
      for (;;) {
        if (stopped(job)) return;
        // eslint-disable-next-line no-await-in-loop
        const progress = await progressOf(job.tier);
        // Always the first archive still missing: what a client asked for
        // directly meanwhile is skipped, what was evicted is built again.
        const next = progress.missing[0];
        if (!next) {
          job.state = "complete";
          return;
        }
        const name = archiveRelativePath(next);
        if (name === job.lastBuilt) {
          // Built a moment ago, and the index still lacks it: it could not
          // be written (a full disk, a share that went away). Asking again
          // at once would spin; wait, like for any other failure.
          job.lastBuilt = null;
          // eslint-disable-next-line no-await-in-loop
          if ((await holdOn(job, { reason: "storage_error" })) === "stopped")
            return;
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const outcome = await buildOne(job, next);
        if (outcome !== "built") return;
        job.lastBuilt = name;
        void publish();
      }
    } catch (error) {
      // Not a build failure: a bug. Ended, and said so, not lost.
      job.state = "failed";
      job.reason = "internal_error";
      console.warn(
        `The sky-backdrop preparation of "${job.tier.id}" stopped: ${error?.message}`,
      );
    } finally {
      job.release?.();
      job.release = null;
      if (!job.abandoned) await settleJob(job);
    }
  }

  /** What a task's end leaves on the shared disk: a complete tier is asked
   * for no more, nor any it covers; a failed one is no more either (asking
   * again starts it again), its failure stays readable. */
  async function settleJob(job) {
    if (active === job) active = null;
    if (job.state === "complete") {
      const position = jobs.indexOf(job);
      if (position >= 0) jobs.splice(position, 1);
      for (const tier of definitions)
        if (covers(job.tier, tier))
          // eslint-disable-next-line no-await-in-loop
          await store.removeRequest(tier.id);
    } else if (job.state === "failed") await store.removeRequest(job.tier.id);
    if (disposed || !leadership) return;
    startNext();
    if (!active && !jobs.some((entry) => entry.state === "queued"))
      await finishLeadership();
    else await publish();
  }

  function launch(job) {
    active = job;
    job.state = "running";
    job.startedAt = now();
    void run(job);
  }

  function startNext() {
    if (disposed || active) return;
    const next = jobs.find((job) => job.state === "queued");
    if (next) launch(next);
  }

  function newJob(tier) {
    return {
      tier,
      state: "queued",
      startedAt: null,
      current: null,
      attempts: 0,
      reason: null,
      nextAttemptAt: null,
      fetchedTiles: 0,
      buildingMs: 0,
      lastBuilt: null,
      abandoned: false,
      release: null,
    };
  }

  /** A task of this replica covers [tier], other than a failed one. */
  function covered(tier) {
    return jobs.some((job) => job.state !== "failed" && covers(job.tier, tier));
  }

  /**
   * Accepts a task for [tier] — synchronously, so that concurrent requests
   * cannot both create one — and protects the tier's archives from eviction
   * for as long as it lives.
   */
  function accept(tier, progress) {
    for (let index = jobs.length - 1; index >= 0; index -= 1)
      if (jobs[index].state === "failed" && covers(tier, jobs[index].tier))
        jobs.splice(index, 1);
    const job = {
      ...newJob(tier),
      release: mirror.protectArchives({
        survey: surveyOf(),
        addresses: tierArchiveAddresses(tier.maxOrder, archiveChunkDelta),
      }),
    };
    jobs.push(job);
    if (!active) {
      launch(job);
      // Said from the first answer on, before the task has read the index.
      job.current = {
        address: progress.missing[0],
        build: null,
        startedAt: now(),
        completed: false,
      };
    }
  }

  async function prepare(tierId) {
    const tier = tierNamed(tierId);
    const progress = await progressOf(tier);
    const complete = progress.ready >= progress.total;
    if (complete) return describeNow(tier, progress);
    const takenUp = async () => {
      const handler = handlerOf(tier, (await sharedViews()).views);
      return Boolean(handler && handler.view.state !== "failed");
    };
    if (!(await takenUp())) {
      await assertFits(tier);
      // Asked on the shared disk first: whichever replica prepares takes it
      // up, this one or the holder of the lease at its next beat.
      await store.addRequest(tier.id);
      // From the lease to the answer nothing waits: two requests arriving
      // together find one task, not two.
      if ((await lead()) && !covered(tier)) {
        accept(tier, progress);
        void publish();
      }
    }
    return describeNow(tier, progress);
  }

  /** Stops this replica's part — a process shutting down, a mirror replaced.
   * What was asked for stays on the shared disk; the lease is given up at
   * once, for another replica (or this service's next start) to go on. */
  function dispose() {
    const held = leadership;
    disposed = true;
    abandonJobs();
    leadership = null;
    cancelBeat?.();
    cancelBeat = null;
    cancelWatch?.();
    cancelWatch = null;
    if (held) void store.release(held.generation).catch(() => {});
  }

  /** Test seam: stops like a killed process — no lease given up, nothing
   * written — so that another replica has to wait for the lease to expire. */
  function abandon() {
    disposed = true;
    abandonJobs();
    leadership = null;
    cancelBeat?.();
    cancelBeat = null;
    cancelWatch?.();
    cancelWatch = null;
  }

  return {
    mirror,
    store,
    prepare,
    status,
    resume,
    dispose,
    abandon,
    /** Resolves once the last state write has landed (tests). */
    settled: () => publishing,
  };
}

let sharedPreparer = null;

/**
 * The one preparer of a running process, over the process's own mirror. It
 * follows the mirror: a mirror that was reset (tests) gets a new preparer, the
 * old one stopped.
 */
export function skyBackdropPreparer() {
  const mirror = skyTileMirror();
  if (!sharedPreparer || sharedPreparer.mirror !== mirror) {
    sharedPreparer?.dispose();
    sharedPreparer = createSkyBackdropPreparer({ mirror });
  }
  return sharedPreparer;
}

/** Test seam, like `resetSkyTileMirror`. */
export function resetSkyBackdropPreparer() {
  sharedPreparer?.dispose();
  sharedPreparer = null;
}
