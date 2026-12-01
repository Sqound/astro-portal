import { readJsonBody } from "portal/api/json-body.js";
import { eitherV1WriteAccess } from "../../../../../../lib/v1/access.js";
import {
  debriefFailure,
  requireDebriefService,
} from "../../../../../../lib/v1/debrief-service.js";
import { v1Error, v1Json } from "../../../../../../lib/v1/response.js";
import { syntheticSessionRefusal } from "../../../../../../lib/v1/synthetic-session.js";

/**
 * `PUT /v1/sessions/{id}/redo`: retires (`redo: false`) or puts back
 * (`redo: true`, with a short `redoReason`) the mark « À refaire » of a target
 * of the night's debriefing, by hand. Writes the stored debriefing only: no
 * event, no notification. By the owner's web session (with its CSRF token) or a
 * device token of the space. Answers `{ targetId, redo, redoReason? }`.
 */
export async function PUT(request, { params }) {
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
    const { id } = await params;
    const synthetic = syntheticSessionRefusal(id, { write: true });
    if (synthetic) return synthetic;
    return v1Json(
      await (
        await requireDebriefService()
      ).setRedo({ tenantId: access.tenantId, sessionId: id, body }),
    );
  } catch (error) {
    return debriefFailure(error);
  }
}
