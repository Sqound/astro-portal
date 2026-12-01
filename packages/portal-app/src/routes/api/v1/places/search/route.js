import { optionalDeviceV1Access } from "../../../../../lib/v1/access.js";
import { v1Error, v1Json } from "../../../../../lib/v1/response.js";
import { searchPlannerPlacesDetailed } from "portal/planner/location.server.js";

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 240;

/**
 * Public free-text address search: the same lookup (searchPlannerPlaces: Photon,
 * then the public Nominatim, then the local gazetteer of towns and villages)
 * the web planner's location route performs for its "search" operation —
 * identical minimum length, result cap and 30-minute cache, since both call
 * the same function. A supplied bearer must still be valid — see
 * optionalDeviceV1Access. The body never says which stage answered (the
 * response contract has no such field); the `X-Geocoder-Source` header does.
 * When every stage fails there is no degraded result, so it answers 503.
 */
export async function GET(request) {
  const access = await optionalDeviceV1Access(request, { synchronize: false });
  if (access.response) return access.response;
  const params = new URL(request.url).searchParams;
  const length = (params.get("q") || "").trim().length;
  if (length < MIN_QUERY_LENGTH || length > MAX_QUERY_LENGTH)
    return v1Error(
      Object.assign(
        new Error("Enter an address or place name (2–240 characters)."),
        { code: "invalid_request", status: 400 },
      ),
    );
  try {
    const { results, source } = await searchPlannerPlacesDetailed(
      params.get("q"),
      params.get("locale") || "en",
    );
    return v1Json({ results }, { headers: { "X-Geocoder-Source": source } });
  } catch (error) {
    return v1Error(
      Object.assign(new Error("Address search is temporarily unavailable."), {
        code: "place_search_unavailable",
        status: 503,
      }),
    );
  }
}
