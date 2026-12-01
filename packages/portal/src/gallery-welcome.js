import { astroSyncDownloadUrl } from "./captures/astro-sync-link.js";
import { gallerySourceOf } from "./gallery-state.js";
import { signInHrefFor } from "./sign-in-href.js";

/**
 * The welcome block of the home page: who it is for, where its buttons lead,
 * and how the choice to close it is kept.
 */

/**
 * What the home page draws above its gallery for the person who asks, or
 * `null` for no block. Decided on the server, once, from the sign-in status
 * (`GET /api/auth/status`'s shape):
 *
 * - a member knows the place: no block;
 * - a server that signs nobody in has no space to create or to enter: none;
 * - the operator's own file gallery (`source: "files"`) is theirs to
 *   present: none;
 * - a visitor: `signInHref`, the service's own sign-in page (it creates the
 *   space of an address that has none) bringing the person back to the home
 *   page; `createSpace`, whether the button says « Créer mon espace » (where
 *   spaces are open) or « Se connecter » (a server that closes the creation,
 *   a club's); `appHref`, the download page of the site, only where spaces
 *   are open: a server of someone else says nothing of the hosted service
 *   and draws no link to the editor's site.
 */
export function welcomeBlockFor({
  locale,
  source,
  authentication,
  enabled,
  spacesOpen,
}) {
  if (gallerySourceOf(source) === "files") return null;
  if (!enabled) return null;
  if (authentication?.authenticated) return null;
  const open = Boolean(spacesOpen);
  return {
    signInHref: signInHrefFor(authentication, `/${locale}`),
    createSpace: open && authentication?.spaceCreation !== "closed",
    appHref: open ? astroSyncDownloadUrl(locale) : null,
  };
}

/** The key under which this browser remembers that the block was closed. */
export const WELCOME_STORAGE_KEY = "astro-portal:welcome-dismissed";
/** Set on `<html>` before the first paint when the block was closed. */
export const WELCOME_DISMISSED_ATTRIBUTE = "data-welcome-dismissed";

/**
 * Whether this browser closed the block. Storage can be missing or refuse
 * (a private window, blocked site data): then it was not, and the page
 * renders as if nothing were stored.
 */
export function readWelcomeDismissed(storage) {
  try {
    return storage?.getItem(WELCOME_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remembers the closing; `false` when the storage refused. */
export function writeWelcomeDismissed(storage) {
  try {
    storage.setItem(WELCOME_STORAGE_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs in the page right before the block, while the HTML is still being
 * read: a browser that closed the block marks `<html>`, and the style sheet
 * hides the block before the first paint, so that it neither shows nor
 * jumps. The same guarded read as `readWelcomeDismissed`.
 */
export const welcomeBootScript = `try{if(localStorage.getItem(${JSON.stringify(WELCOME_STORAGE_KEY)})==="1")document.documentElement.setAttribute(${JSON.stringify(WELCOME_DISMISSED_ATTRIBUTE)},"")}catch(e){}`;
