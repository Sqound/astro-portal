/**
 * The builder process itself (`archive-builder.js`): a mirror of its own over
 * the service's directory, which builds the archives the service process asks
 * for and reports their progress, their bytes and their end.
 *
 * Its mirror never evicts and never walks the cache (the service process
 * keeps the byte budget, with what this one reports), and paces its
 * background builds to its processor share. It exits when the service
 * process goes away.
 */

import { pathToFileURL } from "node:url";

import { createCpuPacer } from "./archive-builder.js";
import { createSkyTileMirror } from "./mirror.js";

const progressIntervalMs = 250;

let mirror = null;
let ready = null;
const builds = new Map(); // id -> live build state

function send(message) {
  if (process.connected) process.send(message);
}

function figuresOf(build) {
  return {
    done: build.done,
    total: build.total,
    unchecked: build.unchecked,
    upstreamRemaining: build.upstreamRemaining,
    fetched: build.fetched,
    pace: mirror.upstreamPace(),
  };
}

function reported(error) {
  return {
    message: error?.message,
    permanent: error?.permanent,
    status: error?.status,
    connectionFailure: error?.connectionFailure,
    retryableStatus: error?.retryableStatus,
    exhausted: error?.exhausted,
    retryAfterSeconds: error?.retryAfterSeconds,
    syscall: error?.syscall,
    code: error?.code,
  };
}

const progressTimer = setInterval(() => {
  for (const [id, build] of builds)
    send({ type: "progress", id, figures: figuresOf(build) });
}, progressIntervalMs);
progressTimer.unref();

async function initialize({ directory, concurrency, cpuShare, fetchModule }) {
  const fetchImpl = fetchModule
    ? (await import(pathToFileURL(fetchModule).href)).default
    : fetch;
  mirror = createSkyTileMirror({
    directory,
    concurrency,
    fetchImpl,
    maxBytes: Number.POSITIVE_INFINITY,
    measureDirectoryBytes: async () => 0,
    pace: createCpuPacer(cpuShare),
    onBytesAdded: (delta) => send({ type: "bytes", delta }),
  });
}

async function build(id, request) {
  await ready;
  try {
    const begun = await mirror.buildArchive(request, {
      window: request.window ?? null,
    });
    if (begun.status === "ready") {
      send({ type: "done", id, size: begun.size });
      return;
    }
    builds.set(id, begun.build);
    // Said at once when the build knows which tiles it has to fetch: the
    // service's first answer about the archive waits for that
    // (`archiveCheckWaitMs`), not for the next progress beat.
    send({ type: "progress", id, figures: figuresOf(begun.build) });
    void begun.build.checked.then(() => {
      if (builds.has(id))
        send({ type: "progress", id, figures: figuresOf(begun.build) });
    });
    const built = await begun.build.promise;
    send({ type: "done", id, size: built.size });
  } catch (error) {
    send({ type: "failed", id, error: reported(error) });
  } finally {
    builds.delete(id);
  }
}

process.on("message", (message) => {
  if (message?.type === "init") ready = initialize(message);
  else if (message?.type === "build") void build(message.id, message.request);
});
process.on("disconnect", () => process.exit(0));
