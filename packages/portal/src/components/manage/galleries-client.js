import { callService, failureKind } from "../space/space-client.js";

/**
 * What « Galeries privées » of « Mon espace » asks of the service (api/v1.md,
 * « The private galleries »), on the pattern of `portal-client.js`: every
 * function takes the `fetch` to use and answers `{ kind, … }` — `ok` with the
 * answer, `refused` with the service's `code` (and the `field`, `word` and
 * `limit` it gives), or one of the kinds every call shares (`offline`,
 * `unreachable`, `signed-out`, `space-deleted`, `failed`).
 */

const PATH = "/api/v1/manage/galleries";
const galleryPath = (id) => `${PATH}/${encodeURIComponent(id)}`;
const captureGalleriesPath = (captureId) =>
  `/api/v1/manage/captures/${encodeURIComponent(captureId)}/galleries`;

const REFUSALS = [400, 403, 404, 409, 422];

function outcomeOf(answer, ok) {
  if (answer.status === 200 && answer.body && ok(answer.body))
    return { kind: "ok", ...answer.body };
  if (
    REFUSALS.includes(answer.status) &&
    answer.code &&
    !["csrf_invalid", "web_session_required"].includes(answer.code)
  )
    return {
      kind: "refused",
      code: answer.code,
      field: answer.body?.error?.field ?? null,
      word: answer.body?.error?.word ?? null,
      limit: answer.body?.error?.limit ?? null,
    };
  return failureKind(answer);
}

/** `GET /api/v1/manage/galleries`: `{ galleries, limit, canCreate }`. */
export async function loadGalleries(fetcher) {
  return outcomeOf(await callService(fetcher, PATH), (body) =>
    Array.isArray(body.galleries),
  );
}

/** `GET /api/v1/manage/galleries/{id}`: `{ gallery, selection }`. */
export async function loadGallery(fetcher, id) {
  return outcomeOf(
    await callService(fetcher, galleryPath(id)),
    (body) => typeof body.gallery?.id === "string",
  );
}

/** `POST /api/v1/manage/galleries`: « Nouvelle galerie ». */
export async function createGallery(fetcher, { change, csrf }) {
  return outcomeOf(
    await callService(fetcher, PATH, { method: "POST", body: change, csrf }),
    (body) => typeof body.gallery?.id === "string",
  );
}

/** `PATCH /api/v1/manage/galleries/{id}`: a name, content, mode or address. */
export async function changeGallery(fetcher, { id, change, csrf }) {
  return outcomeOf(
    await callService(fetcher, galleryPath(id), {
      method: "PATCH",
      body: change,
      csrf,
    }),
    (body) => typeof body.gallery?.id === "string",
  );
}

/** `DELETE /api/v1/manage/galleries/{id}`: « Supprimer la galerie ». */
export async function deleteGallery(fetcher, { id, csrf }) {
  return outcomeOf(
    await callService(fetcher, galleryPath(id), { method: "DELETE", csrf }),
    (body) => body.deleted === true,
  );
}

/** `PATCH /api/v1/manage/galleries/{id}/items`: `{ add, remove }`. */
export async function changeSelection(
  fetcher,
  { id, add = [], remove = [], csrf },
) {
  return outcomeOf(
    await callService(fetcher, `${galleryPath(id)}/items`, {
      method: "PATCH",
      body: { add, remove },
      csrf,
    }),
    (body) => typeof body.gallery?.id === "string",
  );
}

/** `GET /api/v1/manage/captures/{id}/galleries`: `{ all, selections }`. */
export async function loadCaptureGalleries(fetcher, captureId) {
  return outcomeOf(
    await callService(fetcher, captureGalleriesPath(captureId)),
    (body) => Array.isArray(body.selections),
  );
}

/** `PUT /api/v1/manage/captures/{id}/galleries`: the selections that hold it. */
export async function setCaptureGalleries(
  fetcher,
  { captureId, galleryIds, csrf },
) {
  return outcomeOf(
    await callService(fetcher, captureGalleriesPath(captureId), {
      method: "PUT",
      body: { galleryIds },
      csrf,
    }),
    (body) => Array.isArray(body.selections),
  );
}

/**
 * The address of a gallery's screen in « Mon espace »: the list, a gallery
 * (`?gallery=`), or the choice of its captures in « Captures »
 * (`?gallery=…&choose=1`).
 */
export const galleryQuery = (id, { choose = false } = {}) =>
  `?gallery=${encodeURIComponent(id)}${choose ? "&choose=1" : ""}`;

/** The gallery a screen's address names, `null` for none. */
export function galleryFromSearch(search) {
  try {
    const params = new URLSearchParams(search || "");
    const id = params.get("gallery");
    return id ? { id, choose: params.get("choose") === "1" } : null;
  } catch {
    return null;
  }
}
