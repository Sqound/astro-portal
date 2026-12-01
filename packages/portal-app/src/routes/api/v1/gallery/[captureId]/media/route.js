import { captureStore } from "portal/uploads/capture-store.js";
import {
  USER_FILE_SECURITY_HEADERS,
  userFileHeaders,
} from "portal/uploads/media-type.js";
import { capturedFileResponse } from "../../../../../../lib/media.server.js";
import {
  galleryFailure,
  galleryNotFound,
  requirePublicGalleryService,
} from "../../../../../../lib/v1/public-gallery-service.js";

function notFound() {
  const response = galleryNotFound();
  for (const [name, value] of Object.entries(USER_FILE_SECURITY_HEADERS))
    response.headers.set(name, value);
  return response;
}

/**
 * What a versioned address is kept for: a day by a browser, an hour at the
 * edge (Cloudflare), never revalidated while it lasts.
 */
const IMMUTABLE_MEDIA_CACHE = "public, max-age=86400, s-maxage=3600, immutable";

/**
 * GET /v1/gallery/{captureId}/media: the published file of a public capture
 * — the shared copy, without EXIF, XMP or IPTC (so without position),
 * 4096 px at most — never the original bytes; `?variant=thumbnail` its
 * thumbnail (the shared copy while it has none). Served as a person's
 * file is everywhere: its type from its bytes, `nosniff`, the sandboxing
 * policy. Any identifier that is not a public capture answers the same 404.
 *
 * Caching. The gallery's addresses carry `?v=` — the first 12 hex of the
 * image's SHA-256 (`public-capture-view.js`, `mediaVersion`). The derived
 * files of one image never change, so while `v` names the image served and
 * the file asked for is the one served (not the shared copy standing in for
 * a thumbnail not written yet, which the thumbnail replaces), the answer is
 * `IMMUTABLE_MEDIA_CACHE`: the image no longer crosses the container at each
 * display. Without `v`, or with another one (an address of before, an image
 * replaced), `no-cache` as before.
 *
 * The window this opens, accepted: a capture taken out of the public
 * gallery stops being served by this route at once, but a copy may stay at
 * most 1 h at the Cloudflare edge (`s-maxage`) and 24 h in a browser that
 * has already shown it (`max-age`). No purge of the edge is wired in this
 * repository (Cloudflare is the operator's), so none is called on removal.
 */
export async function GET(request, { params }) {
  let captureId = "";
  try {
    captureId = decodeURIComponent((await params)?.captureId || "");
  } catch {
    return notFound();
  }
  const search = new URL(request.url).searchParams;
  const variant = search.get("variant") === "thumbnail" ? "thumbnail" : "image";
  let media;
  try {
    media = await (
      await requirePublicGalleryService()
    ).media({
      captureId,
      variant,
      // An alternative image its owner made public.
      imageId: search.get("imageId") || null,
    });
  } catch (error) {
    return galleryFailure(error);
  }
  if (!media) return notFound();
  const reference = {
    tenantId: media.tenantId,
    sha256: media.sha256,
    file: media.file,
  };
  let head;
  try {
    head = await captureStore().head(reference);
  } catch {
    head = null;
  }
  if (!head) return notFound();
  const turn = media.orientation ?? 0;
  // The address carries the quarter turns it was made for (`o`): a copy kept
  // before the owner turned the capture is never the one served now.
  const immutable =
    media.variant === variant &&
    /^[0-9a-f]{12}$/.test(search.get("v") || "") &&
    media.sha256.startsWith(search.get("v")) &&
    Number(search.get("o") || 0) === turn;
  return capturedFileResponse(
    reference,
    userFileHeaders({
      head,
      fileName:
        media.variant === "thumbnail" ? "thumbnail.webp" : "capture.jpg",
      imageCacheControl: immutable ? IMMUTABLE_MEDIA_CACHE : "no-cache",
      attachmentCacheControl: "no-store",
    }),
    request,
    undefined,
    { turn },
  );
}
