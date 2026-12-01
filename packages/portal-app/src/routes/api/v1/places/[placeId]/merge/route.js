import {
  clientInstanceIdFrom,
  deviceOrSessionWriteV1Access,
} from "../../../../../../lib/v1/access.js";
import {
  placeResourceFailure,
  requirePlaceResourceService,
} from "../../../../../../lib/v1/place-resource-service.js";
import { v1Error, v1Json } from "../../../../../../lib/v1/response.js";
import { readJsonBody } from "portal/api/json-body.js";

/**
 * `POST /v1/places/{placeId}/merge` `{ absorbedPlaceId, editedAt }`: the
 * absorbed place becomes the kept one (`placeId`), in one transaction — its
 * horizons, sky measures, the default place and the plans to execute that
 * used it come along (v1.md, « Places », « Merge »). `200` `{ place, applied,
 * repointed, droppedHorizons }`; a replay answers `applied: false`.
 */
export async function POST(request, { params }) {
  const access = await deviceOrSessionWriteV1Access(request);
  if (access.response) return access.response;
  let body;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    return v1Error(error, {
      code: "invalid_request",
      message: "A JSON { absorbedPlaceId, editedAt } is required.",
      status: 400,
    });
  }
  const { placeId } = await params;
  try {
    return v1Json(
      await (
        await requirePlaceResourceService()
      ).merge({
        tenantId: access.tenantId,
        userId: access.userId,
        placeId,
        body,
        originClientInstanceId: clientInstanceIdFrom(request),
      }),
    );
  } catch (error) {
    return placeResourceFailure(error);
  }
}
