import {
  clientInstanceIdFrom,
  deviceOrSessionReadV1Access,
  eitherV1WriteAccess,
} from "../../../../../../lib/v1/access.js";
import {
  nightImageFailure,
  readImageUpload,
  requireNightImageService,
} from "../../../../../../lib/v1/night-image-service.js";
import { syntheticSessionRefusal } from "../../../../../../lib/v1/synthetic-session.js";
import { v1Json } from "../../../../../../lib/v1/response.js";

/**
 * `GET /v1/sessions/{id}/images`: the photos and sketches of a night, in
 * order, with the limits (`session-image.schema.json`). A device token of
 * the space or the owner's web session; never gated by a capability.
 */
export async function GET(request, { params }) {
  const access = await deviceOrSessionReadV1Access(request);
  if (access.response) return access.response;
  try {
    const { id } = await params;
    const synthetic = syntheticSessionRefusal(id, { write: false });
    if (synthetic) return synthetic;
    return v1Json(
      await (
        await requireNightImageService()
      ).list({ tenantId: access.tenantId, sessionId: id }),
    );
  } catch (error) {
    return nightImageFailure(error);
  }
}

/**
 * `POST /v1/sessions/{id}/images`: one image added to a night, as
 * `multipart/form-data` with a `metadata` part (`clientId`, `kind`, `caption`,
 * `takenAt`) and a `file` part (JPEG, PNG or WebP, 10 MB at most). The
 * service removes every metadata of the image (the place included) before it
 * stores it. 201 with the image; 200 with the image already written for the
 * same `clientId` (the offline queue sent it twice).
 */
export async function POST(request, { params }) {
  const access = await eitherV1WriteAccess(request);
  if (access.response) return access.response;
  try {
    const { id } = await params;
    const synthetic = syntheticSessionRefusal(id, { write: true });
    if (synthetic) return synthetic;
    const { metadata, bytes } = await readImageUpload(request);
    const { image, created } = await (
      await requireNightImageService()
    ).add({
      tenantId: access.tenantId,
      userId: access.userId,
      sessionId: id,
      metadata,
      bytes,
      originClientInstanceId: clientInstanceIdFrom(request),
    });
    return v1Json(image, { status: created ? 201 : 200 });
  } catch (error) {
    return nightImageFailure(error);
  }
}
