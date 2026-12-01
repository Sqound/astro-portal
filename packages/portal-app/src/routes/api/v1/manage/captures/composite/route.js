import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { readJsonBody } from "portal/api/json-body.js";
import {
  CompositeError,
  parseCompositeRequest,
} from "portal/captures/composite-layout.js";
import {
  USER_FILE_SECURITY_HEADERS,
  attachmentDisposition,
} from "portal/uploads/media-type.js";
import {
  captureCallerOf,
  webSessionV1Access,
} from "../../../../../../lib/v1/access.js";
import { requireCaptureCompositeService } from "../../../../../../lib/v1/capture-composite-service.js";
import {
  localeOf,
  ownerCaptureFailure,
} from "../../../../../../lib/v1/owner-capture-service.js";
import { uploadResourceFailure } from "../../../../../../lib/v1/upload-resource-service.js";
import { v1Json } from "../../../../../../lib/v1/response.js";

/** A refusal of the composite, with the capture it names. */
function compositeFailure(error) {
  if (error instanceof CompositeError)
    return v1Json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.captureId ? { captureId: error.captureId } : {}),
          ...(error.limit ? { limit: error.limit } : {}),
        },
      },
      { status: error.status },
    );
  // The upload's own refusals (the quota) keep their body and `storage`.
  if (error?.name === "UploadResourceError")
    return uploadResourceFailure(error);
  return ownerCaptureFailure(error);
}

/**
 * POST /v1/manage/captures/composite `{ captureIds, grid?, caption?,
 * title?, size?, format?, keep? }` (`composite-layout.js`): « Composer une
 * planche » of 1 to 16 captures of the space of the web session, each
 * from its shared copy, private ones included (the file goes to their
 * owner alone).
 *
 * - `keep` false: the file itself, `image/png` or `image/tiff`, as an
 *   attachment under a clean name (`planche-2026-11-07.png`), never kept
 *   on the server nor counted in the space (`private, no-store`). Its
 *   dimensions are in `X-Composite-Width` / `X-Composite-Height`.
 * - `keep` true: the PNG becomes a capture of the space through the
 *   ordinary upload (quota, thumbnail, automatic check), `201 { capture,
 *   storage }` (`200` with `deduplicated` when the same bytes are already
 *   there).
 *
 * Refusals: `400 invalid_request`, `400 composite_too_many_images`, `404
 * capture_not_found` (a capture of another space included), `409
 * capture_not_composable` (no image a gallery can show), `429
 * composite_busy` (one composite at a time on a server), `503
 * composite_timed_out`, the upload's `409 storage_quota_reached`. A web
 * session with its CSRF token only.
 */
export async function POST(request) {
  const access = await webSessionV1Access(request, { write: true });
  if (access.response) return access.response;
  let settings;
  try {
    settings = parseCompositeRequest(await readJsonBody(request));
  } catch (error) {
    return compositeFailure(
      error instanceof CompositeError
        ? error
        : new CompositeError("invalid_request", "The body is a JSON object."),
    );
  }
  const locale = localeOf(request);
  try {
    const service = await requireCaptureCompositeService();
    if (settings.keep) {
      const kept = await service.keep({
        tenantId: access.tenantId,
        userId: access.userId,
        locale,
        request: settings,
        caller: captureCallerOf(access),
      });
      return v1Json(
        {
          capture: kept.capture,
          storage: kept.storage,
          deduplicated: kept.deduplicated,
        },
        { status: kept.status },
      );
    }
    const made = await service.render({
      tenantId: access.tenantId,
      locale,
      request: settings,
    });
    const stream = createReadStream(made.path);
    // The file leaves the temporary directory once sent, or abandoned.
    stream.once("close", () => void rm(made.path, { force: true }));
    return new Response(Readable.toWeb(stream), {
      status: 200,
      headers: {
        "Content-Type": made.contentType,
        "Content-Length": String(made.byteSize),
        "Content-Disposition": attachmentDisposition(made.fileName),
        "Cache-Control": "private, no-store",
        "X-Composite-Width": String(made.width),
        "X-Composite-Height": String(made.height),
        ...USER_FILE_SECURITY_HEADERS,
      },
    });
  } catch (error) {
    return compositeFailure(error);
  }
}
