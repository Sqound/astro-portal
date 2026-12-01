/**
 * The image families that can run on the heavy-work service (a second
 * process of the same image): the sky cutouts and the targets' field images.
 *
 * Two halves live here.
 *
 * - The API side: `remoteHeavyWorkFor` says whether a family hands its work
 *   to the service (`ASTRO_PORTAL_HEAVY_WORK_URL` is set and this process is
 *   not itself the service) and gives the client, imported on first use so a
 *   single-process portal never loads it. A family takes the client as an
 *   option for its tests: `undefined` is this default, `null` is "do it
 *   here", a function is the client.
 * - The service side: `registerImageHeavyWorkKinds` registers one handler
 *   per family. A handler runs the very function the API runs without a
 *   service (the family's own `ensure`, which writes a complete result on
 *   the shared disk as before) and answers `{ bytes, contentType, meta }`.
 *   A refusal (nothing cut, answer too late) is not an error: the handler
 *   returns `{ status, retryAfterSeconds }`, which the service answers
 *   `503` with `x-heavy-work-status`, and the client gives back as
 *   `{ status, retryAfterSeconds }`. `askHeavyWork` still reads the former
 *   form, an empty answer whose `meta.outcome` names the refusal. A request
 *   that is not one throws an error whose `code` is `invalid_payload` (the
 *   service answers `400`).
 *
 * The composites ("compose a board") are not here: their inputs are the
 * owner's captures, read from the capture store, and their output is a file
 * of tens of megabytes. They stay in the API, under the gate.
 */

/** Whether this process hands its heavy work to the service. */
export function remoteHeavyWorkEnabled(env = process.env) {
  return (
    Boolean(String(env.ASTRO_PORTAL_HEAVY_WORK_URL ?? "").trim()) &&
    env.ASTRO_PORTAL_HEAVY_WORK_ROLE !== "worker"
  );
}

/** The client of the service: `remoteHeavyWork` of `./remote.js`. */
async function defaultRemoteHeavyWork(kind, payload, options) {
  const { remoteHeavyWork } = await import("./remote.js");
  return remoteHeavyWork(kind, payload, options);
}

/**
 * The client a family uses: its injected `remote` (`null` forces the local
 * path), else the default one when the environment asks for the service,
 * else `null`.
 */
export function remoteHeavyWorkFor(remote) {
  if (remote !== undefined) return remote;
  return remoteHeavyWorkEnabled() ? defaultRemoteHeavyWork : null;
}

/**
 * What a client answered, as `{ status, bytes, meta, retryAfterSeconds }`:
 * the client's own `busy` / `pending` / `unavailable` (the service's `503`
 * with `x-heavy-work-status`), or a `ready` that carries a handler's refusal
 * in `meta.outcome` (the former form, still read). A client that throws
 * `HeavyWorkBusyError` (the service does not answer) is `busy`.
 */
export async function askHeavyWork(remote, kind, payload, options) {
  let answer;
  try {
    answer = await remote(kind, payload, options);
  } catch (error) {
    if (error?.code === "heavy_work_busy")
      return {
        status: "busy",
        retryAfterSeconds: Math.max(1, error.retryAfterSeconds || 5),
      };
    throw error;
  }
  if (answer?.status === "ready" && answer.meta?.outcome)
    return {
      status: answer.meta.outcome,
      retryAfterSeconds: answer.meta.retryAfterSeconds,
    };
  return answer ?? { status: "unavailable" };
}

const refusalStatuses = new Set(["busy", "pending", "unavailable"]);

// What a family's `ensure` said instead of an image: `{ status,
// retryAfterSeconds }`, the service's « not ready » answer.
const refusal = ({ status, retryAfterSeconds }) => ({
  status: refusalStatuses.has(status) ? status : "unavailable",
  retryAfterSeconds,
});

const invalid = (message) =>
  Object.assign(new Error(message), { code: "invalid_payload" });

const contentTypeOfFormat = (format) =>
  format === "png" ? "image/png" : "image/jpeg";

/**
 * Registers the image kinds with the service (`register` is
 * `registerHeavyWorkKind` of `./worker-server.js`). `services` hands in the
 * families' services for the tests; the default ones are made on first use,
 * and never send their work on (`remote: null`): the service is the end of
 * the line.
 */
export function registerImageHeavyWorkKinds(register, services = {}) {
  let skyCutout = services.skyCutout ?? null;
  let targetFieldImage = services.targetFieldImage ?? null;

  register("sky-cutout", async (payload, { signal } = {}) => {
    const { createSkyCutoutService, parseSkyCutoutRequest } =
      await import("../sky-cutout/service.js");
    skyCutout ??= createSkyCutoutService({ remote: null });
    const parsed = parseSkyCutoutRequest({
      surveyId: payload?.surveyId,
      raDegrees: payload?.raDegrees,
      decDegrees: payload?.decDegrees,
      fov: payload?.fieldDegrees,
      size: payload?.size,
      height: payload?.height,
      projection: payload?.projection,
      rotationDegrees: payload?.rotationDegrees,
      format: payload?.format,
    });
    if (!parsed.request)
      throw invalid(`sky-cutout: invalid request (${parsed.problem}).`);
    const result = await skyCutout.ensure(parsed.request, { signal });
    if (result.status !== "ready") return refusal(result);
    return {
      bytes: result.bytes,
      contentType: contentTypeOfFormat(parsed.request.format),
      meta: {
        complete: result.complete,
        surveyId: result.surveyId,
        fallback: result.fallback,
      },
    };
  });

  register("target-field-image", async (payload) => {
    const { createTargetFieldImageService } =
      await import("../target-field-image/service.js");
    targetFieldImage ??= createTargetFieldImageService({ remote: null });
    const numbers = ["raDegrees", "decDegrees", "fieldDegrees"].map((name) =>
      Number(payload?.[name]),
    );
    if (
      typeof payload?.targetId !== "string" ||
      !payload.targetId ||
      numbers.some((value) => !Number.isFinite(value))
    )
      throw invalid("target-field-image: invalid request.");
    const [raDegrees, decDegrees, fieldDegrees] = numbers;
    const result = await targetFieldImage.ensure({
      targetId: payload.targetId,
      raDegrees,
      decDegrees,
      fieldDegrees,
      allowFallback: payload.allowFallback === true,
    });
    if (result.status !== "ready") return refusal(result);
    return {
      bytes: result.bytes,
      contentType: "image/jpeg",
      meta: { source: result.source },
    };
  });
}
