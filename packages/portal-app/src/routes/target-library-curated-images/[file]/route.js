import { stat } from "node:fs/promises";
import { join } from "node:path";

import { isHeavyWorkBusy } from "portal/heavy-work/gate.js";

import { targetLibraryCuratedPhotoImagesDir } from "../../../lib/config.server.js";
import { fileResponse } from "../../../lib/media.server.js";
import { v1HeavyWorkBusy } from "../../../lib/v1/response.js";
import {
  reducedSelectedPhotoFile,
  selectedPhotoCopiesDirectory,
} from "../../../lib/selected-photo-copies.server.js";

const headers = { "Cache-Control": "public, max-age=31536000, immutable" };

let warned = false;

/**
 * A selected photograph (NSF NOIRLab), as its reduced copy: 2 000 px at most
 * on its longer side, sRGB, JPEG quality 82 (`selected-photo-copies.server.js`),
 * the very file the offline pack's archives hold. The original stays in
 * its folder and is never served. The catalogue gives this address with the
 * recipe's revision in its query (`?v=…`, `target-library.server.js`), so a
 * copy cached under the address of an original is never taken for it.
 */
export async function GET(request, { params }) {
  const { file } = await params;
  if (!/^noirlab-[a-z0-9_.-]+\.jpg$/i.test(file || ""))
    return new Response("Image introuvable", { status: 404 });
  const original = join(targetLibraryCuratedPhotoImagesDir, file);
  const info = await stat(original).catch(() => null);
  if (!info?.isFile())
    return new Response("Image introuvable", { status: 404 });
  let copy;
  try {
    copy = await reducedSelectedPhotoFile(original, { original: info });
  } catch (error) {
    // The heavy-work service did not make the copy in time (busy, starting,
    // silent): nothing is wrong with the photograph, the client tries again
    // after `Retry-After` (`service_starting`, as for a full gate).
    if (isHeavyWorkBusy(error) || error?.code === "heavy_work_not_ready")
      return v1HeavyWorkBusy({ retryAfterSeconds: error.retryAfterSeconds });
    if (!warned) {
      warned = true;
      console.warn(
        `A selected photograph could not be reduced (${file}): ${error?.message}`,
      );
    }
    return new Response("Image introuvable", { status: 404 });
  }
  return fileResponse(
    selectedPhotoCopiesDirectory(),
    [copy.name],
    headers,
    request,
  );
}

export const HEAD = GET;
