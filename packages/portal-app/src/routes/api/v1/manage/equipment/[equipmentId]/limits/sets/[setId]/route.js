import { publishChange } from "portal/api/change-bus.js";
import {
  clientInstanceIdFrom,
  deviceOrSessionWriteV1Access,
} from "../../../../../../../../../lib/v1/access.js";
import { jsonBody } from "../../../../../../../../../lib/v1/manage-equipment-service.js";
import {
  mountLimitFailure,
  pathParam,
  requireMountLimitService,
} from "../../../../../../../../../lib/v1/mount-limit-service.js";
import { v1Json } from "../../../../../../../../../lib/v1/response.js";

/**
 * PUT /v1/manage/equipment/{id}/limits/sets/{setId} `{ set, updatedAt }`
 * (POSITIONS-LIMITES-RESTE-02): creates or changes one named set of limits
 * of a set-up (its name, its activation, its stop distances). The latest
 * `updatedAt` wins, set by set: `{ outcome: "applied" | "superseded" |
 * "deleted", set }`.
 */
export async function PUT(request, { params }) {
  const access = await deviceOrSessionWriteV1Access(request);
  if (access.response) return access.response;
  const { body, response } = await jsonBody(request);
  if (response) return response;
  try {
    const service = await requireMountLimitService();
    const result = await service.putSet({
      tenantId: access.tenantId,
      mountId: await pathParam(params, "equipmentId"),
      setId: await pathParam(params, "setId"),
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
 * DELETE /v1/manage/equipment/{id}/limits/sets/{setId}[?deletedAt=…]:
 * deletes the set for good with its zones (their ids stay as tombstones),
 * `{ outcome: "deleted", set }`.
 */
export async function DELETE(request, { params }) {
  const access = await deviceOrSessionWriteV1Access(request);
  if (access.response) return access.response;
  try {
    const service = await requireMountLimitService();
    const deletedAt = new URL(request.url).searchParams.get("deletedAt");
    const result = await service.deleteSet({
      tenantId: access.tenantId,
      mountId: await pathParam(params, "equipmentId"),
      setId: await pathParam(params, "setId"),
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
