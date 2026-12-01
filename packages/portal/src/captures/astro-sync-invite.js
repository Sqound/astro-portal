/**
 * The Astro Sync invitation of « Ajouter une capture »: when it is drawn,
 * and how this browser remembers that it was closed. Nothing is written in
 * the space.
 */

/** The key under which this browser remembers that the invitation was closed. */
export const ASTRO_SYNC_INVITE_STORAGE_KEY =
  "astro-portal:astro-sync-invite-dismissed";

/**
 * Whether this browser closed the invitation. Storage can be missing or
 * refuse (a private window, blocked site data): then it was not.
 */
export function readAstroSyncInviteDismissed(storage) {
  try {
    return storage?.getItem(ASTRO_SYNC_INVITE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remembers the closing; `false` when the storage refused. */
export function writeAstroSyncInviteDismissed(storage) {
  try {
    storage.setItem(ASTRO_SYNC_INVITE_STORAGE_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

/**
 * What the list says of the space's Astro Sync (`astroSyncLinked` of the
 * first page: `true` when a live device of the space is an Astro Sync,
 * `false` when none is, `null` when the service could not tell). Only an
 * answer of `false` shows the invitation: until it is known, and when it
 * cannot be, nothing is drawn.
 */
export const astroSyncInviteOffered = (page) => page?.astroSyncLinked === false;
