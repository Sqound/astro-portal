import { stellariumLocales } from "astro-contracts/locales";
import { loadStellariumDictionary } from "../../../../../lib/stellarium-dictionaries.server.js";

// Cached for a week: the file only changes with a release, and the ETag
// lets a browser revalidate it for free.
const cacheControl = "public, max-age=604800, s-maxage=604800";

export async function GET(request, { params }) {
  const { locale } = await params;
  // The shipped locales but the default one that have a Stellarium
  // translation (the locale registry's `stellarium` code): English is the
  // engine's own language and has no dictionary.
  if (!stellariumLocales().includes(locale))
    return new Response("Not found", { status: 404 });

  try {
    const { body, etag } = await loadStellariumDictionary(locale);
    const headers = { "Cache-Control": cacheControl, ETag: etag };
    if (request.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers });
    return new Response(body, {
      headers: {
        ...headers,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  } catch {
    return new Response("Translations unavailable", { status: 500 });
  }
}
