import { PrivateGalleryView } from "portal/components/gallery/PrivateGallery.js";
import {
  galleryArrival,
  galleryRefusalPage,
  galleryRequest,
  privateGalleryMetadata,
} from "../../../../lib/private-gallery-pages.server.js";
import { enabledServiceExtension } from "../../../../lib/service-extensions.js";

/**
 * `/{locale}/p/{portalToken}`: the private gallery of a space at its random
 * address — `PrivatePortal` when the gate opens, the composition's own gates
 * for the refusals it makes, and gate 3 — one `404` page — for an unknown or
 * replaced address or a gallery shared with nobody. Never indexed (`robots`, and
 * `X-Robots-Tag` from the shell's configuration), never a referrer.
 */
export const generateMetadata = privateGalleryMetadata;

export default async function Page({ params }) {
  const { locale, portalToken } = await params;
  const { service, viewer } = await galleryRequest();
  const { access, view } = await service.gallery({
    token: portalToken,
    viewer,
    locale,
  });
  if (access.outcome !== "open")
    return await galleryRefusalPage({ access, locale, token: portalToken });
  return (
    <PrivateGalleryView
      locale={locale}
      token={portalToken}
      view={view}
      arrival={await galleryArrival({ view, locale })}
      // Where its owner changes this gallery: the screen of a gallery other
      // than « Toutes mes captures » (never in the view, never to a visitor).
      ownerGalleryId={
        view.audience?.role === "owner" && !access.gallery?.isDefault
          ? (access.gallery?.id ?? null)
          : null
      }
      // The words of the mode a composition adds, for its owner only: a
      // private server has two modes and passes none.
      audienceWords={
        view.audience?.role === "owner"
          ? (enabledServiceExtension("gallery.audience")?.modeWords?.(locale) ??
            null)
          : null
      }
    />
  );
}
