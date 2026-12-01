import { serveNightImage } from "../../../../../../../../lib/v1/night-image-file-route.js";

/**
 * `GET /v1/sessions/{id}/images/{imageId}/thumbnail`: its thumbnail (WebP, 768 px at most).
 */
export const GET = (request, context) =>
  serveNightImage(request, context, { thumbnail: true });
