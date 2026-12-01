import { Readable } from "node:stream";
import { USER_FILE_SECURITY_HEADERS } from "portal/uploads/media-type.js";
import { deviceOrSessionReadV1Access } from "./access.js";
import {
  nightImageFailure,
  requireNightImageService,
} from "./night-image-service.js";
import { syntheticSessionRefusal } from "./synthetic-session.js";

/**
 * The bytes of one image of a night, or its thumbnail: what the two routes
 * `…/images/{imageId}/file` and `…/thumbnail` answer. The type is the one the
 * service stored (it read it from the bytes), never a name; `nosniff` and the
 * sandboxing policy of every file a person sent; kept by the viewer's
 * browser only (`private`), never by a shared cache. A device token of the
 * space or the owner's web session.
 */
export async function serveNightImage(request, { params }, { thumbnail }) {
  const access = await deviceOrSessionReadV1Access(request);
  if (access.response) return access.response;
  try {
    const { id, imageId } = await params;
    const synthetic = syntheticSessionRefusal(id, { write: false });
    if (synthetic) return synthetic;
    const found = await (
      await requireNightImageService()
    ).file({ tenantId: access.tenantId, sessionId: id, imageId, thumbnail });
    return new Response(Readable.toWeb(found.stream), {
      headers: {
        "Content-Type": found.contentType,
        "Content-Length": String(found.size),
        "Cache-Control": "private, max-age=3600",
        ...USER_FILE_SECURITY_HEADERS,
      },
    });
  } catch (error) {
    return nightImageFailure(error);
  }
}
