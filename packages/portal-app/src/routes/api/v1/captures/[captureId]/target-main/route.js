import { deviceOrSessionWriteV1Access } from "../../../../../../lib/v1/access.js";
import {
  localeOf,
  ownerCaptureFailure,
  requireOwnerCaptureService,
} from "../../../../../../lib/v1/owner-capture-service.js";
import { v1Json } from "../../../../../../lib/v1/response.js";

const captureIdOf = async (params) => {
  try {
    return decodeURIComponent((await params)?.captureId || "");
  } catch {
    return "";
  }
};

/**
 * POST /v1/captures/{id}/target-main (« Faire de cette capture la principale de la cible » for the owner's phone,
 * CAPTURES-SERIES-2): the device counterpart of
 * `POST /v1/manage/captures/{id}/target-main` — one function behind two routes
 * (`setTargetMain` of `owner-captures.js`). Either credential (the web session with
 * its CSRF token), no body; the same answer and refusals
 * (`403 entitlement_read_only`, `404 capture_not_found`).
 */
export async function POST(request, { params }) {
  const access = await deviceOrSessionWriteV1Access(request);
  if (access.response) return access.response;
  try {
    const service = await requireOwnerCaptureService();
    return v1Json(
      await service.setTargetMain({
        tenantId: access.tenantId,
        userId: access.userId,
        captureId: await captureIdOf(params),
        locale: localeOf(request),
      }),
    );
  } catch (error) {
    return ownerCaptureFailure(error);
  }
}
