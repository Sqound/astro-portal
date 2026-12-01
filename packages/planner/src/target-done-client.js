import {
  requestJson,
  responseData,
} from "portal/components/sessions/portal-fetch.js";

// ALREADY-CAPTURED-FILTER-01: the targets the captures of the signed-in space
// name (`GET /api/v1/captures`, the most recent first, walked by `before`),
// the same list the app keeps on the device — so a capture sent from the
// phone marks its target on the portal as it does in the app. At most
// [cap] captures, the app's own ceiling.
export async function loadSpaceCapturedKeys({
  read = async (path) =>
    responseData(await requestJson(path), "captures_failed"),
  cap = 2000,
} = {}) {
  const keys = [];
  let before = null;
  let count = 0;
  for (;;) {
    const query = new URLSearchParams({ limit: "200", order: "recent" });
    if (before) query.set("before", before);
    const page = await read(`/api/v1/captures?${query}`);
    const captures = page.captures || [];
    for (const capture of captures) {
      keys.push(...(capture.targetIds || []));
      for (const target of capture.targets || [])
        keys.push(target.id, target.designation, ...(target.aliases || []));
    }
    count += captures.length;
    if (
      !captures.length ||
      !page.hasMore ||
      !page.nextBefore ||
      page.nextBefore === before ||
      count >= cap
    )
      break;
    before = page.nextBefore;
  }
  return keys.filter((key) => typeof key === "string" && key);
}
