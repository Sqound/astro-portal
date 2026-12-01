import { webSessionV1Access } from "../../../../../../../lib/v1/access.js";
import {
  localeOf,
  ownerCaptureFailure,
  requireOwnerCaptureService,
} from "../../../../../../../lib/v1/owner-capture-service.js";
import { v1Json } from "../../../../../../../lib/v1/response.js";

const captureIdOf = async (params) => {
  try {
    return decodeURIComponent((await params)?.captureId || "");
  } catch {
    return "";
  }
};

/**
 * POST /v1/manage/captures/{id}/separate (CAPTURES-SERIES-1, `separateBySeries` of
 * `owner-captures.js`): a web session with its CSRF token, no body.
 * `403 entitlement_read_only`, `404 capture_not_found`.
 */
export async function POST(request, { params }) {
  const access = await webSessionV1Access(request, { write: true });
  if (access.response) return access.response;
  try {
    const service = await requireOwnerCaptureService();
    return v1Json(
      await service.separateBySeries({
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
