import { stat } from "node:fs/promises";

import { optionalDeviceV1Access } from "../../../../../../lib/v1/access.js";
import { v1Error } from "../../../../../../lib/v1/response.js";
import { installedTargetPhotosArchive } from "../../../../../../lib/target-photos-pack.server.js";
import { packFileResponse } from "portal/offline-pack/file-response.js";

const archiveFile = /^(best|extended|all-[0-9]{2})\.tar$/u;

function targetPhotosNotFound() {
  return v1Error(
    Object.assign(
      new Error("No such archive of target photos is built on this portal."),
      { code: "offline_pack_target_photos_not_found", status: 404 },
    ),
  );
}

/**
 * `GET /v1/offline-pack/target-photos/{part}.tar`: one archive of the
 * `target-photos` component of `GET /v1/offline-pack`
 * (`portal-app/lib/target-photos-pack.server.js`): the catalogue's pictures,
 * the very files the image routes answer one by one, in a ustar archive.
 * Guest access, like the manifest and the pictures themselves. The `ETag` is
 * the SHA-256 of the bytes, the digest the manifest states
 * (`"sha256-<hex>"`), `Range` is honoured and `Cache-Control: no-transform`
 * is set (`packFileResponse`); a request through the download host
 * (`ASTRO_PORTAL_DOWNLOAD_ORIGIN`) is answered here as any other.
 *
 * Nothing taken from the path reaches the filesystem: the part must be one
 * `state.json` lists, and the file is the one it names. An archive that is
 * not built yet, or whose file is not there with the size it says, is `404`
 * (the manifest does not list it either). This route never builds.
 */
export async function GET(request, { params }) {
  const { file } = await params;
  const match = archiveFile.exec(String(file));
  if (!match) return targetPhotosNotFound();

  const access = await optionalDeviceV1Access(request, { synchronize: false });
  if (access.response) return access.response;

  const archive = await installedTargetPhotosArchive(match[1]);
  if (!archive) return targetPhotosNotFound();
  let info;
  try {
    info = await stat(archive.path);
  } catch {
    return targetPhotosNotFound();
  }
  if (!info.isFile() || info.size !== archive.bytes)
    return targetPhotosNotFound();

  const etag = `"sha256-${archive.sha256}"`;
  const header = request.headers.get("if-none-match");
  if (header?.split(",").some((candidate) => candidate.trim() === etag))
    return new Response(null, { status: 304, headers: { ETag: etag } });
  return packFileResponse(request, {
    body: { path: archive.path, size: archive.bytes },
    etag,
    contentType: "application/x-tar",
  });
}
