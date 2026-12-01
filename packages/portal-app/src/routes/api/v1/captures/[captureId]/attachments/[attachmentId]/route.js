import { packFileResponse } from "portal/offline-pack/file-response.js";
import { captureStore } from "portal/uploads/capture-store.js";
import {
  USER_FILE_SECURITY_HEADERS,
  attachmentDisposition,
} from "portal/uploads/media-type.js";
import { deviceOrSessionReadV1Access } from "../../../../../../../lib/v1/access.js";
import {
  ownerCaptureFailure,
  requireOwnerCaptureService,
} from "../../../../../../../lib/v1/owner-capture-service.js";
import { v1Error } from "../../../../../../../lib/v1/response.js";

function withSecurityHeaders(response) {
  for (const [name, value] of Object.entries(USER_FILE_SECURITY_HEADERS))
    response.headers.set(name, value);
  return response;
}

const idsOf = async (params) => {
  try {
    const found = await params;
    return {
      captureId: decodeURIComponent(found?.captureId || ""),
      attachmentId: decodeURIComponent(found?.attachmentId || ""),
    };
  } catch {
    return { captureId: "", attachmentId: "" };
  }
};

/**
 * GET /v1/captures/{id}/attachments/{attachmentId}: the bytes of a file
 * attached to a capture of the space, for its owner — a device token of the
 * space (the phone, Astro Sync) or the web session (« Télécharger » of the
 * zone « Fichier linéaire »); never a visitor, never a gallery. Always a
 * download under the name it was sent with, of the type read from its
 * bytes, `nosniff` and the sandboxing policy, never kept by a cache. One
 * byte range is honoured (`206`/`416`; `If-Range` on the ETag, the file's
 * digest), so a long download resumes; `ETag` and
 * `X-Astro-Attachment-Sha256` name its SHA-256. 404 `capture_not_found`, 404
 * `attachment_not_found` (also for bytes no longer stored).
 */
export async function GET(request, { params }) {
  const access = await deviceOrSessionReadV1Access(request);
  if (access.response) return access.response;
  let found;
  try {
    found = await (
      await requireOwnerCaptureService()
    ).attachmentFile({ tenantId: access.tenantId, ...(await idsOf(params)) });
  } catch (error) {
    return withSecurityHeaders(ownerCaptureFailure(error));
  }
  const { reference, attachment } = found;
  const store = captureStore();
  let size;
  try {
    const info = await store.stat(reference);
    if (!info) throw new Error("not stored");
    size = info.size;
  } catch {
    return withSecurityHeaders(
      v1Error(null, {
        code: "attachment_not_found",
        message: "The bytes of this file are not stored.",
        status: 404,
      }),
    );
  }
  const response = packFileResponse(request, {
    body: {
      size,
      open: async (start, end) => {
        const read = await store.read(reference, { start, end });
        if (!read) throw new Error("The file is no longer stored.");
        return read.stream;
      },
    },
    etag: `"${attachment.sha256}"`,
    contentType: attachment.contentType,
    cacheControl: "private, no-store",
  });
  response.headers.set(
    "Content-Disposition",
    attachmentDisposition(attachment.originalName),
  );
  response.headers.set("X-Astro-Attachment-Sha256", attachment.sha256);
  return withSecurityHeaders(response);
}
