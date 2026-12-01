import {
  galleryRoute,
  requireOfferedMode,
  withModes,
} from "../../../../../../lib/v1/manage-galleries.js";

const idOf = async (context) => String((await context.params).galleryId);

/**
 * GET /v1/manage/galleries/{galleryId}: one gallery of the space, `{ gallery,
 * selection }` — `selection` the ids of the captures it holds when it is a
 * selection (empty otherwise). `404 gallery_not_found` for a gallery the
 * space does not have.
 */
export async function GET(request, context) {
  const galleryId = await idOf(context);
  return await galleryRoute(request, {}, async ({ service, owner, origin }) => {
    const gallery = await service.ownerGallery({ ...owner, galleryId, origin });
    return {
      gallery: await withModes(service, owner, gallery),
      selection:
        gallery.content === "selection"
          ? await service.selectionOf({ ...owner, galleryId })
          : [],
    };
  });
}

/**
 * PATCH /v1/manage/galleries/{galleryId}: any of `{ name, content, mode }`
 * (`confirmVerifiers: true` to become `link`), or `{ regenerateToken: true }`
 * alone. « Toutes mes captures » starts as `content: "all"` and
 * may become a selection and back. Answers `{ gallery }`.
 */
export async function PATCH(request, context) {
  const galleryId = await idOf(context);
  return await galleryRoute(
    request,
    { write: true, withBody: true },
    async ({ service, owner, origin, body }) => {
      const current = await service.ownerGallery({
        ...owner,
        galleryId,
        origin,
      });
      await requireOfferedMode(service, owner, {
        mode: body.mode === current.mode ? undefined : body.mode,
        isDefault: current.default,
      });
      const gallery = await service.updateGallery({
        ...owner,
        galleryId,
        origin,
        changes: body,
      });
      return { gallery: await withModes(service, owner, gallery) };
    },
  );
}

/**
 * DELETE /v1/manage/galleries/{galleryId}: « Supprimer la galerie » — the
 * gallery, its selection and what the composition keeps of it (its
 * invitations); the captures stay. Never « Toutes mes captures » (`409
 * default_gallery`). Answers `{ deleted, id }`.
 */
export async function DELETE(request, context) {
  const galleryId = await idOf(context);
  return await galleryRoute(
    request,
    { write: true },
    async ({ service, owner }) =>
      await service.deleteGallery({ ...owner, galleryId }),
  );
}
