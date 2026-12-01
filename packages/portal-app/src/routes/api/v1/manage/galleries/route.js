import {
  galleryRoute,
  requireOfferedMode,
  withModes,
} from "../../../../../lib/v1/manage-galleries.js";

/**
 * GET /v1/manage/galleries: the private galleries of the web session's
 * space, « Toutes mes captures » first, then in their order of creation —
 * `{ galleries, limit, canCreate }`, each gallery with the modes it may be
 * given (`modes`). A web session only.
 */
export async function GET(request) {
  return await galleryRoute(request, {}, async ({ service, owner, origin }) => {
    const list = await service.listGalleries({ ...owner, origin });
    return {
      ...list,
      galleries: await Promise.all(
        list.galleries.map((gallery) => withModes(service, owner, gallery)),
      ),
    };
  });
}

/**
 * POST /v1/manage/galleries `{ name?, content?, mode?, confirmVerifiers? }`:
 * « Nouvelle galerie » — a selection shared with nobody unless the body says
 * otherwise; `403 gallery_limit_reached` beyond the space's limit (with
 * `limit`), `422 name_forbidden` for a name holding a refused word. Answers
 * `{ gallery }`. A web session with its CSRF token.
 */
export async function POST(request) {
  return await galleryRoute(
    request,
    { write: true, withBody: true },
    async ({ service, owner, origin, body }) => {
      await requireOfferedMode(service, owner, {
        mode: body.mode,
        isDefault: false,
      });
      const gallery = await service.createGallery({
        ...owner,
        origin,
        name: body.name ?? null,
        ...(body.content !== undefined ? { content: body.content } : {}),
        ...(body.mode !== undefined ? { mode: body.mode } : {}),
        confirmVerifiers: body.confirmVerifiers === true,
      });
      return { gallery: await withModes(service, owner, gallery) };
    },
  );
}
