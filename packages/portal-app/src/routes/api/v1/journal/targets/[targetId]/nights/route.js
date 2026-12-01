import { eitherV1Access } from "../../../../../../../lib/v1/access.js";
import { capabilitiesOfAccess } from "../../../../../../../lib/v1/access-capabilities.js";
import { journalFailure } from "../../../../../../../lib/v1/journal-service.js";
import { v1Json } from "../../../../../../../lib/v1/response.js";
import { targetNightsBody } from "../../../../../../../lib/v1/target-nights.js";

/**
 * GET /v1/journal/targets/{targetId}/nights — one target on all its nights
 * (`journal.schema.json`, `targetNights`): for each night the target was shot,
 * the figures of the night (frames kept, median FWHM, sky background, guiding
 * RMS), the sky the person said and the forecast and weather lived frozen in
 * the session, the newest night first (40 at most). Additive. **Never held by
 * the statistics' right**: either credential, any profile; only the nights of a
 * multi-night plan need `planner.mosaic` (« Planification avancée »), and a
 * profile without it gets them counted in `held.multiNight`, never listed.
 */
export async function GET(request, { params }) {
  const access = await eitherV1Access(request);
  if (access.response) return access.response;
  try {
    const { targetId } = await params;
    let multiNightAllowed = false;
    try {
      multiNightAllowed =
        (await capabilitiesOfAccess(access))?.["planner.mosaic"] === true;
    } catch {
      multiNightAllowed = false;
    }
    return v1Json(
      await targetNightsBody({
        tenantId: access.tenantId,
        userId: access.userId,
        targetId: decodeURIComponent(String(targetId)),
        multiNightAllowed,
      }),
    );
  } catch (error) {
    return journalFailure(error);
  }
}
