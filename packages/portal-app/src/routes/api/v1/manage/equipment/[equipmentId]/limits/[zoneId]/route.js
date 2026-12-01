import { publishChange } from "portal/api/change-bus.js";
import {
  clientInstanceIdFrom,
  deviceOrSessionWriteV1Access,
} from "../../../../../../../../lib/v1/access.js";
import { jsonBody } from "../../../../../../../../lib/v1/manage-equipment-service.js";
import {
  mountLimitFailure,
  pathParam,
  requireMountLimitService,
} from "../../../../../../../../lib/v1/mount-limit-service.js";
import { v1Json } from "../../../../../../../../lib/v1/response.js";

/**
 * PUT /v1/manage/equipment/{id}/limits/{zoneId} `{ zone, updatedAt }`
 * (POSITIONS-LIMITES-RESTE-02): creates or changes one zone of the mount.
 * The latest `updatedAt` wins, zone by zone: `{ outcome: "applied" |
 * "superseded" | "deleted", zone }` — `superseded` returns the later zone
 * kept, `deleted` says the zone was deleted and never comes back.
 */
export async function PUT(request, { params }) {
  const access = await deviceOrSessionWriteV1Access(request);
  if (access.response) return access.response;
  const { body, response } = await jsonBody(request);
  if (response) return response;
  try {
    const service = await requireMountLimitService();
    const result = await service.putZone({
      tenantId: access.tenantId,
      mountId: await pathParam(params, "equipmentId"),
      zoneId: await pathParam(params, "zoneId"),
      body,
    });
    if (result.outcome === "applied")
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

/**
 * DELETE /v1/manage/equipment/{id}/limits/{zoneId}[?deletedAt=…]: deletes
 * the zone for good (its id stays as a tombstone, a late write never brings
 * it back), `{ outcome: "deleted", zone }`.
 */
export async function DELETE(request, { params }) {
  const access = await deviceOrSessionWriteV1Access(request);
  if (access.response) return access.response;
  try {
    const service = await requireMountLimitService();
    const deletedAt = new URL(request.url).searchParams.get("deletedAt");
    const result = await service.deleteZone({
      tenantId: access.tenantId,
      mountId: await pathParam(params, "equipmentId"),
      zoneId: await pathParam(params, "zoneId"),
      deletedAt,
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
