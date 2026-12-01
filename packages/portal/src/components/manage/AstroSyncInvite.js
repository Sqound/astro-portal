"use client";

import { useSyncExternalStore } from "react";
import {
  readAstroSyncInviteDismissed,
  writeAstroSyncInviteDismissed,
} from "../../captures/astro-sync-invite.js";
import { astroSyncPageUrl } from "../../captures/astro-sync-link.js";

// Whether this browser closed the invitation (the same mechanism as the
// welcome block of the gallery): storage that refuses is no reason to keep
// it, a closing is kept for the life of the page and, where the browser
// allows it, for the next ones.
const listeners = new Set();
let closedInThisPage = false;

const browserStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
const subscribe = (listener) => {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
};
const snapshot = () =>
  closedInThisPage || readAstroSyncInviteDismissed(browserStorage());

export const useAstroSyncInviteDismissed = () =>
  useSyncExternalStore(subscribe, snapshot, () => false);

export function dismissAstroSyncInvite() {
  closedInThisPage = true;
  writeAstroSyncInviteDismissed(browserStorage());
  for (const listener of listeners) listener();
}

/** For the tests: forgets this page's closing. */
export function resetAstroSyncInvite() {
  closedInThisPage = false;
  for (const listener of listeners) listener();
}

const ExternalIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />
  </svg>
);

/**
 * The invitation of « Ajouter une capture » (step « Image » of the tab's own
 * box): Astro Sync in a few words and one link to its page (a new tab, the
 * lowest level of link), with a cross that hides it for good in this
 * browser. A named region (`section` with its title as name). Draws nothing once closed.
 *
 * - `copy`: the tab's words (`astroSyncInvite*`).
 * - `onClosed`: for the tests, called after the closing is recorded.
 */
export function AstroSyncInvite({ copy, locale = "en", onClosed = () => {} }) {
  const closed = useAstroSyncInviteDismissed();
  if (closed) return null;
  return (
    <section
      className="capture-astro-sync-invite"
      aria-labelledby="capture-astro-sync-invite-title"
      data-testid="astro-sync-invite"
    >
      <div className="capture-astro-sync-invite-text">
        <h3 id="capture-astro-sync-invite-title">
          {copy.astroSyncInviteTitle}
        </h3>
        <p>{copy.astroSyncInviteBody}</p>
        <a
          className="btn-link"
          href={astroSyncPageUrl(locale)}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="astro-sync-invite-link"
        >
          <ExternalIcon />
          {copy.astroSyncInviteLink}
        </a>
      </div>
      <button
        type="button"
        className="btn-link capture-astro-sync-invite-close"
        aria-label={copy.astroSyncInviteHide}
        title={copy.astroSyncInviteHide}
        data-testid="astro-sync-invite-close"
        onClick={() => {
          dismissAstroSyncInvite();
          onClosed();
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </section>
  );
}
