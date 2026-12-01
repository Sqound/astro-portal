import { readJsonBody } from "portal/api/json-body.js";
import { eitherV1WriteAccess } from "../../../../../../../lib/v1/access.js";
import {
  nightImageFailure,
  requireNightImageService,
} from "../../../../../../../lib/v1/night-image-service.js";
import { syntheticSessionRefusal } from "../../../../../../../lib/v1/synthetic-session.js";
import { v1Error, v1Json } from "../../../../../../../lib/v1/response.js";

/**
 * `PATCH /v1/sessions/{id}/images/{imageId}`: the kind, the caption, the time
 * taken or the place in the night's order of an image.
 */
export async function PATCH(request, { params }) {
  const access = await eitherV1WriteAccess(request);
  if (access.response) return access.response;
  let body;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    return v1Error(error, {
      code: "invalid_request",
      message: "A JSON object is required.",
      status: 400,
    });
  }
  try {
    const { id, imageId } = await params;
    const synthetic = syntheticSessionRefusal(id, { write: true });
    if (synthetic) return synthetic;
    return v1Json(
      await (
        await requireNightImageService()
      ).update({
        tenantId: access.tenantId,
        userId: access.userId,
        sessionId: id,
        imageId,
        changes: body,
      }),
    );
  } catch (error) {
    return nightImageFailure(error);
  }
}

/** `DELETE /v1/sessions/{id}/images/{imageId}`: the image and its files. */
export async function DELETE(request, { params }) {
  const access = await eitherV1WriteAccess(request);
  if (access.response) return access.response;
  try {
    const { id, imageId } = await params;
    const synthetic = syntheticSessionRefusal(id, { write: true });
    if (synthetic) return synthetic;
    return v1Json(
      await (
        await requireNightImageService()
      ).remove({
        tenantId: access.tenantId,
        userId: access.userId,
        sessionId: id,
        imageId,
      }),
    );
  } catch (error) {
    return nightImageFailure(error);
  }
}
