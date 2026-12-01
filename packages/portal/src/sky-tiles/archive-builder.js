/**
 * The builder process of the sky-tile mirror: every archive is built by a
 * child Node process, at the lowest scheduling priority, instead of on the
 * event loop that answers the service's requests and its health probes.
 *
 * Why (OFFLINE-PACK-RESILIENCE-01, 08/11/2026): the hosted service runs on a
 * container of half a processor. Preparing the « comfort » tier there took the
 * whole of it for three minutes — each new tile costs about 3 ms of processor
 * on a developer's machine (TLS and `fetch` ≈ 45 %, the kernel's writes ≈ 40 %,
 * streams, tar and files ≈ 15 %), several times that on the container, and the
 * encrypted SMB share adds its own — the liveness probe went unanswered, the
 * container was restarted in the middle of every phone's download, and the
 * first download of a person who had just installed the app ended on
 * « Échec ». Here the service process only relays: it keeps the single flight
 * of each archive, its progress and the byte budget (`mirror.js`,
 * `startDelegatedBuild`); the child fetches, writes and appends — niced to the
 * lowest priority, so that the scheduler always gives the service's own
 * threads the processor first, and paced (`createCpuPacer`) so that a
 * background build never takes more than a share of one processor even when
 * nothing else asks for it.
 *
 * One child per service process, started at the first archive and stopped
 * after a minute without one; a child that dies fails the builds it held
 * (the preparation waits and asks again, a phone is told `Retry-After`), and
 * the next build starts a new one. Nothing here keeps the service process
 * alive: the child is unreferenced while it has nothing to do.
 */

import { spawn } from "node:child_process";
import { setPriority } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The niceness of the builder process: the lowest priority there is. */
export const archiveBuilderNiceness = 19;

/** `ASTRO_PORTAL_SKY_TILE_BUILDER=inline` builds the archives on the
 * service's own event loop, as before (a machine with processors to spare,
 * or a platform that forbids child processes); `process`, the default,
 * builds them in the builder process. */
export function skyTileBuilderMode() {
  return process.env.ASTRO_PORTAL_SKY_TILE_BUILDER === "inline"
    ? "inline"
    : "process";
}

const defaultCpuShare = 0.25;

/** `ASTRO_PORTAL_SKY_TILE_BUILDER_CPU_SHARE`: the share of ONE processor a
 * background build may use (0 to 1, default 0.25) — half of the hosted
 * container's half processor, well above what the CDS's pace needs. */
export function skyTileBuilderCpuShare() {
  const raw = Number(process.env.ASTRO_PORTAL_SKY_TILE_BUILDER_CPU_SHARE);
  return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : defaultCpuShare;
}

/** The child's own module, beside this one — resolved from this file's path,
 * not with `new URL(…, import.meta.url)`, the form a bundler would try to
 * inline (`session-events/registry.js`). */
export function defaultArchiveBuilderModule() {
  return join(
    dirname(fileURLToPath(import.meta.url)),
    "archive-builder-child.js",
  );
}

/**
 * Keeps a process under [share] of one processor: awaited between two
 * pieces of work, it sleeps for as long as the processor time used since the
 * window began exceeds [share] of the time gone by. Windows of [windowMs].
 */
export function createCpuPacer(
  share,
  {
    cpuUsage = () => process.cpuUsage(),
    now = () => performance.now(),
    sleep = (milliseconds) =>
      new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds)),
    windowMs = 1000,
  } = {},
) {
  const cpuMs = () => {
    const usage = cpuUsage();
    return (usage.user + usage.system) / 1000;
  };
  let windowStart = now();
  let cpuStart = cpuMs();
  return async function pace() {
    const elapsed = now() - windowStart;
    const used = cpuMs() - cpuStart;
    const owed = used / share - elapsed;
    if (owed > 0) await sleep(owed);
    if (now() - windowStart >= windowMs) {
      windowStart = now();
      cpuStart = cpuMs();
    }
  };
}

/** A failure the child reported, rebuilt with the fields the mirror and the
 * preparation classify it by (`prepare.js`, `classify`). */
function rebuiltError(reported) {
  return Object.assign(
    new Error(reported?.message || "The archive build failed."),
    {
      permanent: reported?.permanent,
      status: reported?.status,
      connectionFailure: reported?.connectionFailure,
      retryableStatus: reported?.retryableStatus,
      exhausted: reported?.exhausted,
      retryAfterSeconds: reported?.retryAfterSeconds,
      syscall: reported?.syscall,
      code: reported?.code,
    },
  );
}

/**
 * A factory for `createSkyTileMirror({ archiveBuilder })`: given the
 * mirror's hooks (`bytesAdded`), returns `{ build(request, onProgress),
 * dispose(), pid }`. `build` resolves with `{ size }` once the archive is on
 * disk, or rejects with the build's failure.
 *
 * @param {object} options
 * @param {string} options.directory the mirror's directory.
 * @param {number} options.concurrency the child's connections to the CDS.
 * @param {number} [options.cpuShare] see `skyTileBuilderCpuShare`.
 * @param {number} [options.niceness]
 * @param {number} [options.idleExitMs] how long the child outlives its last
 *   build.
 * @param {string} [options.module] the child's module.
 * @param {string|null} [options.fetchModule] a module whose default export
 *   replaces `fetch` in the child (a test's stand-in for the CDS's cost).
 */
export function createProcessArchiveBuilder({
  directory,
  concurrency,
  cpuShare = skyTileBuilderCpuShare(),
  niceness = archiveBuilderNiceness,
  idleExitMs = 60_000,
  module = defaultArchiveBuilderModule(),
  fetchModule = null,
} = {}) {
  return function attach(hooks = {}) {
    let child = null;
    let idleTimer = null;
    let sequence = 0;
    const pending = new Map(); // id -> { resolve, reject, onProgress }

    function failAll(error) {
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
    }

    function hold(held) {
      if (!child) return;
      const method = held ? "ref" : "unref";
      child[method]();
      child.channel?.[method]?.();
    }

    function settleIdle() {
      clearTimeout(idleTimer);
      idleTimer = null;
      if (pending.size) {
        hold(true);
        return;
      }
      hold(false);
      const idle = child;
      idleTimer = setTimeout(() => {
        if (child === idle && !pending.size) {
          child = null;
          idle.kill();
        }
      }, idleExitMs);
      idleTimer.unref?.();
    }

    function start() {
      // `spawn` of Node itself with an IPC channel — `fork`, without its
      // module argument, which a bundler (Turbopack) tries to resolve as an
      // import of the route. Not the service's own flags (a test runner's,
      // a loader's): none.
      const started = spawn(process.execPath, [module], {
        serialization: "advanced",
        // Its output is the service's (descriptors 1 and 2).
        stdio: ["ignore", 1, 2, "ipc"],
      });
      try {
        setPriority(started.pid, niceness);
      } catch {
        // A platform that refuses: the pacing still bounds its share.
      }
      started.on("message", (message) => {
        if (message?.type === "bytes") {
          hooks.bytesAdded?.(message.delta);
          return;
        }
        const entry = pending.get(message?.id);
        if (!entry) return;
        if (message.type === "progress") {
          entry.onProgress?.(message.figures);
          return;
        }
        pending.delete(message.id);
        if (message.type === "done") entry.resolve({ size: message.size });
        else entry.reject(rebuiltError(message.error));
        settleIdle();
      });
      const stopped = (detail) => {
        if (child !== started) return;
        child = null;
        failAll(
          Object.assign(
            new Error(`The archive builder process stopped (${detail}).`),
            { builderStopped: true },
          ),
        );
        clearTimeout(idleTimer);
        idleTimer = null;
      };
      started.on("exit", (code, signal) =>
        stopped(signal ? `signal ${signal}` : `code ${code}`),
      );
      started.on("error", (error) => stopped(error.message));
      started.send({
        type: "init",
        directory,
        concurrency,
        cpuShare,
        fetchModule,
      });
      return started;
    }

    return {
      get pid() {
        return child?.pid ?? null;
      },
      build(request, onProgress) {
        if (!child) child = start();
        sequence += 1;
        const id = sequence;
        const settled = new Promise((resolvePromise, reject) => {
          pending.set(id, { resolve: resolvePromise, reject, onProgress });
        });
        child.send({ type: "build", id, request });
        settleIdle();
        return settled;
      },
      dispose() {
        clearTimeout(idleTimer);
        idleTimer = null;
        const running = child;
        child = null;
        failAll(
          Object.assign(new Error("The archive builder was stopped."), {
            builderStopped: true,
          }),
        );
        running?.kill();
      },
    };
  };
}
