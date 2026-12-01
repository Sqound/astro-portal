const noStore = { "Cache-Control": "no-store" };

export function v1Json(body, { status = 200, headers = {} } = {}) {
  return Response.json(body, {
    status,
    headers: { ...noStore, ...headers },
  });
}

export function v1Error(
  error,
  {
    code = "request_failed",
    message = "The request could not be completed.",
    status = 400,
  } = {},
) {
  const conflict =
    Number.isInteger(error?.serverRevision) && error?.serverPayload
      ? {
          serverRevision: error.serverRevision,
          serverPayload: error.serverPayload,
        }
      : {};
  return v1Json(
    {
      error: {
        code: error?.code || code,
        message: error?.message || message,
      },
      ...conflict,
    },
    { status: error?.status || status },
  );
}

/** A route that does not exist on this kind of service. */
export function v1NotFound() {
  return v1Json(
    { error: { code: "not_found", message: "Not found." } },
    { status: 404 },
  );
}

export function v1Unavailable() {
  return v1Error(
    Object.assign(new Error("Private API authentication is unavailable."), {
      code: "authentication_unavailable",
      status: 503,
    }),
  );
}

/**
 * How long a client waits before it asks again when the service could not
 * check its credential (`v1CredentialUncheckable`): the pause of the
 * sign-in's own `service_starting` (`portal/spaces/http.js`).
 */
export const CREDENTIAL_RETRY_SECONDS = 10;

/**
 * The service could not check a credential — its database did not answer
 * in time, or anything else that is not a refusal (`isAuthenticationRefusal`
 * of `portal/auth/auth-service.js`). The contract's `service_starting`
 * (api/v1.md, « Refusals »): nothing was checked nor used, the client keeps
 * its credential and tries again after `Retry-After`. Never a `401`: a `401`
 * erases the application's copy of the space.
 */
export function v1CredentialUncheckable({
  retryAfterSeconds = CREDENTIAL_RETRY_SECONDS,
  now = new Date(),
} = {}) {
  return v1Json(
    {
      error: {
        code: "service_starting",
        message: "The service is starting. Try again in a moment.",
      },
      retryAt: new Date(now.getTime() + retryAfterSeconds * 1000).toISOString(),
    },
    {
      status: 503,
      headers: { "Retry-After": String(retryAfterSeconds) },
    },
  );
}

/**
 * The service has no room for a heavy work now (its gate is full,
 * `portal/heavy-work/gate.js`): `503` with the gate's `Retry-After`, under
 * the contract's `service_starting` (« try again after `Retry-After` »), the
 * one code of a passing unavailability every client already waits on — the
 * application, Astro Sync and the portal. Nothing was done.
 */
export function v1HeavyWorkBusy({
  retryAfterSeconds = 5,
  now = new Date(),
} = {}) {
  const seconds = Math.max(1, Math.round(retryAfterSeconds));
  return v1Json(
    {
      error: {
        code: "service_starting",
        message: "The service is busy. Try again in a moment.",
      },
      retryAt: new Date(now.getTime() + seconds * 1000).toISOString(),
    },
    {
      status: 503,
      headers: { "Retry-After": String(seconds) },
    },
  );
}
