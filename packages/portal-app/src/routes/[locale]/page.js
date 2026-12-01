import { headers } from "next/headers";
import { GalleryPage } from "portal/components/gallery/GalleryPage.js";
import { galleryViewFromRoute } from "portal/gallery-state.js";
import { welcomeBootScript } from "portal/gallery-welcome.js";
import { gallerySource } from "../../lib/config.server.js";
import { homeWelcome } from "../../lib/home-welcome.server.js";

// The home page: the public gallery of every space, or the operator's file
// gallery when `ASTRO_PORTAL_GALLERY_SOURCE=files` (read at each request:
// the shells declare the page dynamic). A visitor of a server that signs
// people in finds the welcome block above it, decided here for the person
// who asks (a member, the file gallery and a server that signs nobody in
// have none); only the closing of the block is the browser's own, and the
// script before the page hides it before the first paint when it was closed.

export default async function Page({ params, searchParams }) {
  const { locale } = await params;
  const { view } = await searchParams;
  const source = gallerySource();
  const welcome = await homeWelcome({
    requestHeaders: await headers(),
    locale,
    source,
  });
  return (
    <>
      {welcome ? (
        <script dangerouslySetInnerHTML={{ __html: welcomeBootScript }} />
      ) : null}
      <GalleryPage
        locale={locale}
        initialView={galleryViewFromRoute(view)}
        source={source}
        welcome={welcome}
      />
    </>
  );
}
