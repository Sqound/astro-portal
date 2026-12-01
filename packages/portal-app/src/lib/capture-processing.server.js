import { createCaptureRepository } from "portal/persistence/capture-repository.js";
import { galleryTeam } from "./service-extensions.js";
import { databaseDriver } from "portal/persistence/database.js";
import { recordBackendLog } from "./app-log.server.js";

/**
 * The processing of the captures in this process: the thumbnail and the
 * automatic check of every capture after its upload, on the process-owned
 * driver, its lines in the application log (Administration → Logs). The
 * upload routes call `captureCreated`; the tab « Captures » and the
 * server's start (at startup and every hour) call `pickUpPendingCaptures`
 * for the captures left without a result.
 *
 * The role of the process (`ASTRO_PORTAL_HEAVY_WORK_ROLE`,
 * `portal/heavy-work/kinds-captures.js`) decides who processes:
 *
 * - `all` (the default, and always on SQLite): this process, as it always did;
 * - `api`: nothing here; an upload, a pick-up or a recheck announces the work
 *   (`NOTIFY`) to the services of heavy work;
 * - `worker`: this process, each image claimed in the database first, and
 *   the server's start runs the listening and the sweep
 *   (`startCaptureWorkerHere`).
 *
 * `portal/captures/capture-processing.js` reaches `sharp`: it is loaded
 * here by `await import`, and the server's start loads this module by a
 * name computed at run time, so that neither enters the static import
 * graph of `server.mjs`.
 */
let shared = null;

const configured = () =>
  Boolean(
    process.env.ASTRO_PORTAL_DATABASE_PATH ||
    process.env.ASTRO_PORTAL_DATABASE_URL,
  );

const log = (level, event, message, context) =>
  recordBackendLog({ level, event, message, context });

async function processor() {
  if (!configured()) return null;
  shared ??= (async () => {
    const driver = databaseDriver();
    const work = await import("portal/heavy-work/kinds-captures.js");
    const { role } = work.heavyWorkRole({ dialect: driver.dialect });
    // The service migrated the database before serving: no second
    // migration here, whose transaction would meet a request's.
    const store = await createCaptureRepository({
      driver,
      dialect: driver.dialect,
      migrate: false,
    });
    const claims = role === "all" ? null : work.createCaptureClaims({ driver });
    const { createCaptureProcessor } =
      await import("portal/captures/capture-processing.js");
    return {
      role,
      driver,
      store,
      claims,
      work,
      processor: createCaptureProcessor({
        store,
        // The check belongs to a team: a server without one records the sky.
        checked: () => Boolean(galleryTeam()),
        log,
        ...(claims ? { claims } : {}),
      }),
    };
  })().catch((error) => {
    shared = null;
    throw error;
  });
  return await shared;
}

/**
 * The role of this process (`all`, `api`, `worker`) and why it is not the
 * one asked for (`problem`), or `null` without a database.
 */
export async function captureProcessingRole() {
  if (!configured()) return null;
  const driver = databaseDriver();
  const { heavyWorkRole } = await import("portal/heavy-work/kinds-captures.js");
  return heavyWorkRole({ dialect: driver.dialect });
}

/**
 * Queues a capture an upload created, or an alternative image an upload
 * added to one (`{ variant }`); never waits for the work. In role `api`,
 * announces it instead.
 */
export function captureCreated(tenantId, capture, { variant = null } = {}) {
  void processor()
    .then((found) => {
      if (!found) return;
      if (found.role === "api")
        return found.work.notifyCaptureWork(found.driver, { tenantId });
      return found.processor.enqueue(tenantId, capture, variant);
    })
    .catch(() => {});
}

/**
 * Queues the captures left without a result — of one space (`tenantId`),
 * or of every space. Resolves to how many were queued; never rejects. In
 * role `api`, announces the work and queues nothing (0); in role `worker`,
 * queues what this process may claim.
 */
export async function pickUpPendingCaptures({ tenantId = null } = {}) {
  try {
    const found = await processor();
    if (!found) return 0;
    if (found.role === "api") {
      await found.work.notifyCaptureWork(found.driver, { tenantId });
      return 0;
    }
    if (found.role === "worker")
      return (
        await found.work.queueClaimableCaptures({
          driver: found.driver,
          store: found.store,
          processor: found.processor,
        })
      ).queued;
    return await found.processor.pickUpPending({ tenantId });
  } catch {
    return 0;
  }
}

/**
 * Runs the automatic check again on every image (every space, or one):
 * `{ captures, images, queued }`, or `null` when this process has no
 * database. The route checks the administration and `recheckRefusal`. In
 * role `api`, `queued` is the work left the services of heavy work are told
 * of.
 */
export async function recheckCaptures({ tenantId = null } = {}) {
  const found = await processor();
  if (!found) return null;
  if (found.role === "api") {
    const cleared = await found.store.clearAutomaticChecks({ tenantId });
    await found.claims.clear({ tenantId });
    await found.work.notifyCaptureWork(found.driver, { tenantId });
    const queued = await found.work.countPendingCaptureWork(found.driver);
    return { ...cleared, queued };
  }
  return await found.processor.recheck({ tenantId });
}

/**
 * Starts the listening and the sweep of a process in role `worker`
 * (`startCaptureWorker`): `{ sweep, stop, ready }`, or `null` in another
 * role or without a database.
 */
export async function startCaptureWorkerHere(options = {}) {
  const found = await processor();
  if (!found || found.role !== "worker") return null;
  return await found.work.startCaptureWorker({
    driver: found.driver,
    store: found.store,
    claims: found.claims,
    processor: found.processor,
    log,
    ...options,
  });
}
