"use client";

import { useSyncExternalStore } from "react";
import { message } from "portal/i18n.js";
import {
  readWelcomeDismissed,
  writeWelcomeDismissed,
} from "portal/gallery-welcome.js";
import { EmptyStateStar } from "../empty/EmptyState.js";

// Whether this browser closed the block. The server and the first render of
// the browser say « not closed » (the block is in the served HTML, hidden
// before the first paint by the script of `welcomeBootScript` when it was
// closed); the browser's own answer follows at once, without a mismatch.
// Storage that refuses is no reason to keep the block: a closing is kept for
// the life of the page and, where the browser allows it, for the next ones.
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
  closedInThisPage || readWelcomeDismissed(browserStorage());

export const useWelcomeDismissed = () =>
  useSyncExternalStore(subscribe, snapshot, () => false);

export function dismissWelcome() {
  closedInThisPage = true;
  writeWelcomeDismissed(browserStorage());
  for (const listener of listeners) listener();
}

/**
 * The welcome block of the home page, for a visitor: the title (the page's
 * level-1 heading), the hook that says the principle, one primary button
 * (« Créer mon espace », or « Se connecter » where the server closes the
 * creation) and, on the hosted service, « Découvrir l’application ». The star
 * is in filigree behind the text and leaves a phone's screen.
 *
 * - `welcome`: what the server decided (`portal/gallery-welcome.js`).
 * - `onClose`: the cross.
 */
export function WelcomeBlock({ locale, welcome, onClose }) {
  return (
    <div className="welcome-wrap" data-testid="welcome">
      <section className="welcome" aria-labelledby="welcome-title">
        <EmptyStateStar />
        <h1 id="welcome-title">{message(locale, "welcomeTitle")}</h1>
        <p className="welcome-lede">{message(locale, "welcomeLede")}</p>
        <div className="welcome-actions">
          <a
            className="btn-primary"
            href={welcome.signInHref}
            data-testid="welcome-primary"
          >
            {message(
              locale,
              welcome.createSpace
                ? "publicGalleryCreateSpace"
                : "publicGallerySignIn",
            )}
          </a>
          {welcome.appHref ? (
            <a
              className="btn-secondary"
              href={welcome.appHref}
              data-testid="welcome-app"
            >
              {message(locale, "welcomeDiscoverApp")}
            </a>
          ) : null}
        </div>
        <button
          type="button"
          className="btn-link welcome-close"
          aria-label={message(locale, "welcomeClose")}
          data-testid="welcome-close"
          onClick={onClose}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </section>
    </div>
  );
}
