import { deviceOrSessionReadV1Access } from "../../../../../lib/v1/access.js";
import {
  dataExportFailure,
  requireDataExportService,
} from "../../../../../lib/v1/data-export-service.js";
import { v1Json } from "../../../../../lib/v1/response.js";

/**
 * `GET /v1/data-export/galleries`: the box « Galeries » of « Exporter mes
 * données » for the credential's own space, as its `galleries.json` holds
 * it in the ZIP (`export/data-export-galleries.schema.json`) — each
 * gallery's name, content, mode, dates and chosen captures, never its
 * address. The application reads it to add the box to the file it makes
 * from what the phone holds; a service without this route answers `404`,
 * and the application then leaves the box out.
 */
export async function GET(request) {
  const access = await deviceOrSessionReadV1Access(request);
  if (access.response) return access.response;
  try {
    return v1Json(
      await (
        await requireDataExportService()
      ).galleries({ tenantId: access.tenantId }),
    );
  } catch (error) {
    return dataExportFailure(error);
  }
}
