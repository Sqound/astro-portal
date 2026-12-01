import { optionalDeviceV1Access } from "../../../../../../lib/v1/access.js";
import { v1Error } from "../../../../../../lib/v1/response.js";
import { installedPlaceNames } from "../../../../../../lib/place-names.server.js";
import { placeNamesFileName } from "portal/offline-pack/place-names.js";
import { packFileResponse } from "portal/offline-pack/file-response.js";

function placeNamesNotFound() {
  return v1Error(
    Object.assign(
      new Error("No offline-pack place names are installed on this portal."),
      { code: "offline_pack_place_names_not_found", status: 404 },
    ),
  );
}

/**
 * `GET /v1/offline-pack/place-names/place-names.sqlite`: the one file of the
 * `place-names` component of `GET /v1/offline-pack`
 * (portal-app/lib/offline-pack.server.js): towns and villages with their
 * names in the ten languages (GeoNames, CC BY 4.0). Guest access, like the
 * manifest: public, portal-wide data. The `ETag` is the SHA-256 of the
 * bytes, the component's own `checksum`; `Range` is honoured and
 * `Cache-Control: no-transform` is set, like every pack file
 * (`packFileResponse`). A whitelist of one name: nothing derived from the
 * path segment reaches the filesystem.
 */
export async function GET(request, { params }) {
  const { file } = await params;
  if (file !== placeNamesFileName) return placeNamesNotFound();

  const access = await optionalDeviceV1Access(request, { synchronize: false });
  if (access.response) return access.response;

  const installed = await installedPlaceNames();
  if (!installed) return placeNamesNotFound();

  const etag = `"sha256-${installed.checksum}"`;
  const header = request.headers.get("if-none-match");
  if (header?.split(",").some((candidate) => candidate.trim() === etag))
    return new Response(null, { status: 304, headers: { ETag: etag } });
  return packFileResponse(request, {
    body: { path: installed.path, size: installed.size },
    etag,
    contentType: "application/vnd.sqlite3",
  });
}
