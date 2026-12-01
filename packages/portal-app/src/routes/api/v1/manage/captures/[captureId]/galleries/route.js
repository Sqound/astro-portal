import { galleryRoute } from "../../../../../../../lib/v1/manage-galleries.js";

const idOf = async (context) => String((await context.params).captureId);

/**
 * GET /v1/manage/captures/{captureId}/galleries: the zone « Galeries » of a
 * capture's page — `{ all, selections }`, the galleries that show every
 * capture and the selections that hold this one (`{ id, default, name }`).
 */
export async function GET(request, context) {
  const captureId = await idOf(context);
  return await galleryRoute(
    request,
    {},
    async ({ service, owner }) =>
      await service.galleriesOfCapture({ ...owner, captureId }),
  );
}

/**
 * PUT /v1/manage/captures/{captureId}/galleries `{ galleryIds }`: the
 * selections that hold the capture afterwards (« Ajouter à une galerie »),
 * every other selection leaves it out. `404 capture_not_found`, `404
 * gallery_not_found` for a selection the space does not have. Answers as
 * `GET`.
 */
export async function PUT(request, context) {
  const captureId = await idOf(context);
  return await galleryRoute(
    request,
    { write: true, withBody: true },
    async ({ service, owner, body }) =>
      await service.setCaptureGalleries({
        ...owner,
        captureId,
        galleryIds: body.galleryIds,
      }),
  );
}
