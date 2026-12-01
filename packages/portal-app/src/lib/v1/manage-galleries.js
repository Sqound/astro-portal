import { readJsonBody } from "portal/api/json-body.js";
import { GALLERY_CORE_MODES } from "portal/persistence/gallery-repository.js";
import { PrivateGalleryError } from "portal/private-gallery/private-gallery.js";
import { webSessionV1Access } from "./access.js";
import {
  galleryOrigin,
  privateGalleryFailure,
  requirePrivateGalleryService,
} from "./private-gallery-service.js";
import { v1Error, v1Json } from "./response.js";

export { v1Json };

/**
 * What the routes `/api/v1/manage/galleries…` share (« Galeries privées » of
 * « Mon espace »): a web session of the space's owner (with its CSRF token
 * to write), the private gallery's service, and the owner's view of a
 * gallery with the modes it may be given (`modes`, each `available` or
 * `locked`). New routes only: the answers of `GET /v1/capabilities` and of
 * the routes the apps read are unchanged. The browser's « Mon espace » is
 * their only caller.
 */

/** The request's session, the service and the gallery's origin. */
export async function galleryOwnerRequest(request, { write = false } = {}) {
  const access = await webSessionV1Access(request, write ? { write } : {});
  if (access.response) return { response: access.response };
  const service = await requirePrivateGalleryService();
  return {
    access,
    service,
    owner: { tenantId: access.tenantId, userId: access.userId },
    origin: await galleryOrigin(request.headers),
  };
}

/** The JSON object of the body, or the v1 answer that refuses it. */
export async function galleryBody(request) {
  let body;
  try {
    body = await readJsonBody(request, { limit: 64 * 1024 });
  } catch (error) {
    return {
      response: v1Error(error, {
        code: "invalid_request",
        message: "The body is a JSON object.",
        status: 400,
      }),
    };
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return {
      response: v1Error(null, {
        code: "invalid_request",
        message: "The body is a JSON object.",
        status: 400,
      }),
    };
  return { body };
}

/** A gallery as the owner's screens read it: with the modes it may take. */
export async function withModes(service, owner, gallery) {
  return {
    ...gallery,
    modes: await service.galleryModes({
      ...owner,
      isDefault: gallery.default,
    }),
  };
}

/**
 * A mode the owner asks for a gallery that the gallery is not offered is
 * refused before the service is asked (`400 invalid_request`, field
 * `mode`): the composition's mode on a gallery other than « Toutes mes
 * captures », and a mode of the core the screens do not offer yet
 * (« Ouverte sur ma page », `OFFERED_CORE_MODES`), on any gallery. A mode
 * the service does not know is left to its own refusal; a gallery keeps the
 * mode it has (the routes do not ask again for an unchanged mode).
 */
export async function requireOfferedMode(service, owner, { mode, isDefault }) {
  if (mode === undefined || typeof mode !== "string") return;
  const modes = await service.galleryModes({ ...owner, isDefault });
  if (modes[mode]) return;
  if (!isDefault) {
    const all = await service.galleryModes({ ...owner, isDefault: true });
    if (all[mode])
      throw new PrivateGalleryError(
        "invalid_request",
        "This mode is offered to « Toutes mes captures » only.",
        400,
        { field: "mode" },
      );
  }
  if (GALLERY_CORE_MODES.includes(mode))
    throw new PrivateGalleryError(
      "invalid_request",
      `mode is ${Object.keys(modes).join(", ")}.`,
      400,
      { field: "mode" },
    );
}

/**
 * One route: the session (`write` with its CSRF token), the body when
 * `withBody`, then `work({ service, owner, origin, body })`, whose answer is
 * sent as JSON; a refusal of the gallery's service in the v1 envelope.
 */
export async function galleryRoute(
  request,
  { write = false, withBody = false } = {},
  work,
) {
  try {
    const context = await galleryOwnerRequest(request, { write });
    if (context.response) return context.response;
    let body = null;
    if (withBody) {
      const read = await galleryBody(request);
      if (read.response) return read.response;
      body = read.body;
    }
    return v1Json(await work({ ...context, body }));
  } catch (error) {
    return privateGalleryFailure(error);
  }
}
