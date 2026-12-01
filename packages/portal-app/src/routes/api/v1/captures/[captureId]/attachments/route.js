import { deviceOrSessionReadV1Access } from "../../../../../../lib/v1/access.js";
import {
  ownerCaptureFailure,
  requireOwnerCaptureService,
} from "../../../../../../lib/v1/owner-capture-service.js";
import { v1Json } from "../../../../../../lib/v1/response.js";

/**
 * GET /v1/captures/{id}/attachments: the files attached to one capture of
 * the space (`capture-attachment.schema.json` `list`, newest first) — the
 * linear file of « Sans traitement », a file to download, never an image. A
 * device token of the space or the owner's web session; another space's
 * capture is 404 `capture_not_found`.
 */
export async function GET(request, { params }) {
  const access = await deviceOrSessionReadV1Access(request);
  if (access.response) return access.response;
  let captureId = "";
  try {
    captureId = decodeURIComponent((await params)?.captureId || "");
  } catch {
    captureId = "";
  }
  try {
    return v1Json({
      attachments: await (
        await requireOwnerCaptureService()
      ).attachments({ tenantId: access.tenantId, captureId }),
    });
  } catch (error) {
    return ownerCaptureFailure(error);
  }
}
