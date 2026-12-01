import { publishChange } from "portal/api/change-bus.js";
import {
  clientInstanceIdFrom,
  deviceOrSessionReadV1Access,
  deviceOrSessionWriteV1Access,
} from "../../../../../../../lib/v1/access.js";
import { jsonBody } from "../../../../../../../lib/v1/manage-equipment-service.js";
import {
  mountLimitFailure,
  pathParam,
  requireMountLimitService,
} from "../../../../../../../lib/v1/mount-limit-service.js";
import { v1Json } from "../../../../../../../lib/v1/response.js";

/**
 * GET /v1/manage/equipment/{id}/limits (POSITIONS-LIMITES-RESTE-02): the
 * limits measured on a mount of the space, `{ mountId, zones, deleted,
 * settings }`; `deleted` keeps the ids of the zones deleted for good. A web
 * session, or a paired device. Free: never gated by an offer.
 */
export async function GET(request, { params }) {
  const access = await deviceOrSessionReadV1Access(request);
  if (access.response) return access.response;
  try {
    const service = await requireMountLimitService();
    return v1Json(
      await service.read({
        tenantId: access.tenantId,
        mountId: await pathParam(params, "equipmentId"),
      }),
    );
  } catch (error) {
    return mountLimitFailure(error);
  }
}

/**
 * PUT /v1/manage/equipment/{id}/limits `{ settings, updatedAt }`: the two
 * speeds of the mount's trial; the latest write
 * wins, `{ outcome: "applied" | "superseded", settings }`.
 */
export async function PUT(request, { params }) {
  const access = await deviceOrSessionWriteV1Access(request);
  if (access.response) return access.response;
  const { body, response } = await jsonBody(request);
  if (response) return response;
  try {
    const service = await requireMountLimitService();
    const result = await service.putSettings({
      tenantId: access.tenantId,
      mountId: await pathParam(params, "equipmentId"),
      body,
    });
    publishChange({
      tenantId: access.tenantId,
      domains: ["equipment"],
      originClientInstanceId: clientInstanceIdFrom(request),
    });
    return v1Json(result);
  } catch (error) {
    return mountLimitFailure(error);
  }
}
