import { webSessionV1Access } from "../../../../../../../../lib/v1/access.js";
import {
  localeOf,
  ownerCaptureFailure,
  requireOwnerCaptureService,
} from "../../../../../../../../lib/v1/owner-capture-service.js";
import { v1Json } from "../../../../../../../../lib/v1/response.js";

const idsOf = async (params) => {
  try {
    const found = await params;
    return {
      captureId: decodeURIComponent(found?.captureId || ""),
      attachmentId: decodeURIComponent(found?.attachmentId || ""),
    };
  } catch {
    return { captureId: "", attachmentId: "" };
  }
};

/**
 * DELETE /v1/manage/captures/{id}/attachments/{attachmentId}: « Supprimer ce
 * fichier », a file attached to a capture (the linear file) and its bytes.
 * The owner's web session with its CSRF token only; a device token is
 * refused (`web_session_required`). Answers the capture as
 * `GET /v1/manage/captures/{id}` gives it.
 */
export async function DELETE(request, { params }) {
  const access = await webSessionV1Access(request, { write: true });
  if (access.response) return access.response;
  try {
    return v1Json({
      capture: await (
        await requireOwnerCaptureService()
      ).deleteAttachment({
        tenantId: access.tenantId,
        userId: access.userId,
        ...(await idsOf(params)),
        locale: localeOf(request),
      }),
    });
  } catch (error) {
    return ownerCaptureFailure(error);
  }
}
