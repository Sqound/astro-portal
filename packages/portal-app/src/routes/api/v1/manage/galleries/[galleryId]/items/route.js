import { galleryRoute } from "../../../../../../../lib/v1/manage-galleries.js";

const idOf = async (context) => String((await context.params).galleryId);

const ids = (value) =>
  value === undefined ? [] : Array.isArray(value) ? value.map(String) : null;

/**
 * GET /v1/manage/galleries/{galleryId}/items: `{ captureIds }`, the captures
 * of a gallery's selection, newest first.
 */
export async function GET(request, context) {
  const galleryId = await idOf(context);
  return await galleryRoute(request, {}, async ({ service, owner }) => ({
    captureIds: await service.selectionOf({ ...owner, galleryId }),
  }));
}

/**
 * PATCH /v1/manage/galleries/{galleryId}/items `{ add?, remove? }`: captures
 * of the space added to and taken out of a selection, 500 at most each (a
 * capture of another space is left out). « Toutes mes captures » has a
 * selection only once it is one (until then `409 default_gallery`). Answers `{ added, removed, gallery }`.
 */
export async function PATCH(request, context) {
  const galleryId = await idOf(context);
  return await galleryRoute(
    request,
    { write: true, withBody: true },
    async ({ service, owner, origin, body }) => {
      const add = ids(body.add);
      const remove = ids(body.remove);
      if (!add || !remove || (!add.length && !remove.length)) {
        const { PrivateGalleryError } =
          await import("portal/private-gallery/private-gallery.js");
        throw new PrivateGalleryError(
          "invalid_request",
          "Send add, remove or both, as lists of capture ids.",
          400,
        );
      }
      let added = 0;
      let removed = 0;
      let gallery = null;
      if (add.length)
        ({ added, gallery } = await service.addToGallery({
          ...owner,
          galleryId,
          captureIds: add,
          origin,
        }));
      if (remove.length)
        ({ removed, gallery } = await service.removeFromGallery({
          ...owner,
          galleryId,
          captureIds: remove,
          origin,
        }));
      return { added, removed, gallery };
    },
  );
}
