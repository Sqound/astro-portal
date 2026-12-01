import { serveNightImage } from "../../../../../../../../lib/v1/night-image-file-route.js";

/**
 * `GET /v1/sessions/{id}/images/{imageId}/file`: the image of the night as the service stored it (no metadata, 4096 px at most).
 */
export const GET = (request, context) =>
  serveNightImage(request, context, { thumbnail: false });
