"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { WebConfirmDialog } from "portal/components/dialog/WebDialog.js";
import { LoadingState } from "portal/components/LoadingState.js";
import { changePortal, loadPortal, shownAddress } from "./portal-client.js";
import {
  changeGallery,
  createGallery,
  deleteGallery,
  galleryFromSearch,
  galleryQuery,
  loadGalleries,
  loadGallery,
} from "./galleries-client.js";
import { headerStale } from "../header-refresh.js";
import { managePath } from "./manage-copy.js";
import { portalCopyFor } from "./portal-copy.js";
import { galleriesCopyFor } from "./galleries-copy.js";
import { OFFERED_CORE_MODES } from "../../private-gallery/offered-modes.js";

/**
 * The tab « Galeries privées » of « Mon espace »: the list of the space's
 * galleries (« Toutes mes captures » first, automatic, never deleted), each
 * row its mode in gold, its name, its count, « Copier l’adresse » when
 * someone may open it and « Modifier », always in the same column; « Nouvelle
 * galerie » at the head; the public name under the list. A gallery's screen
 * (`?gallery={id}`, `?gallery=new` for a new one): its name, what it
 * contains (« Toutes mes captures » or « Une sélection », the selection
 * chosen in « Captures »), « Qui peut voir cette galerie ? », its address
 * while it has one, « Enregistrer » and « Supprimer la galerie » with its
 * confirmation.
 *
 * A composition that opens spaces may add a mode (`portalMode`, below) to
 * « Toutes mes captures »: its row follows what the service offers
 * (`modes[mode]`): `available` — a row like the others; `locked` — the row
 * dotted, its text grey, its padlock and the composition's badge, leading
 * to the offers; absent — the rows of a private server. Where the space is
 * at its limit of galleries and an offer would open more (a mode is
 * `locked`), « Nouvelle galerie » carries the padlock and the badge and
 * leads to the offers; a gallery beyond the limit after an offer stopped is
 * said suspended, nothing deleted. Whatever the page draws, the service
 * refuses what it withholds.
 *
 * `portalMode` is `{ mode, words(locale) -> { title, help, publicNameHelp },
 * badge(text), zone({ locale, fetcher, csrf, leaves }) }`: the name of that
 * mode, the words of its row, the badge it draws on its locked rows (with
 * the offers' word `subscriptionBadge` of the composition's copy), and the
 * zone the composition draws under the rows while the mode is chosen and
 * `available`.
 */

const Icon = ({ children, size = 18, ...props }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    {children}
  </svg>
);
const CopyIcon = (props) => (
  <Icon {...props}>
    <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
    <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
  </Icon>
);
const ExternalIcon = (props) => (
  <Icon {...props}>
    <path d="M14 4.5h5.5V10M19.5 4.5L11 13" />
    <path d="M17 13.5V18a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8.5A1.5 1.5 0 0 1 6 7h4.5" />
  </Icon>
);
const RefreshIcon = (props) => (
  <Icon {...props}>
    <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
    <path d="M19.5 4.5v4h-4" />
  </Icon>
);
const ChevronIcon = (props) => (
  <Icon {...props}>
    <path d="M9.5 6l6 6-6 6" />
  </Icon>
);
const BackIcon = (props) => (
  <Icon {...props}>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </Icon>
);
const EyeOffIcon = (props) => (
  <Icon {...props}>
    <path d="M3 3l18 18" />
    <path d="M10.6 6.2A9.8 9.8 0 0 1 12 6c5 0 8.5 4.6 9 6-.3.8-1.2 2.3-2.7 3.6M6.5 7.6C4.7 8.8 3.4 10.6 3 12c.5 1.4 4 6 9 6 1.4 0 2.6-.3 3.7-.8" />
    <path d="M9.9 10a3 3 0 0 0 4.1 4.2" />
  </Icon>
);
const WarningIcon = (props) => (
  <Icon {...props}>
    <path d="M12 4l9 15.5H3z" />
    <path d="M12 10v4M12 17h.01" />
  </Icon>
);
/** The padlock of whatever opens a purchase. */
export const LockIcon = (props) => (
  <Icon {...props}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Icon>
);
export const PlusIcon = (props) => (
  <Icon {...props}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

/** The order of the modes on the page: the core's three, then a composition's. */
export const PORTAL_MODE_ORDER = Object.freeze(["none", "link", "open"]);

/**
 * The rows « Qui peut voir cette galerie ? » draws, from the modes the
 * service offers the gallery (`modes`) and its mode (`mode`).
 */
export function shownModes(settings, portalMode = null) {
  const modes = settings?.modes || {};
  const order = portalMode
    ? [...PORTAL_MODE_ORDER, portalMode.mode]
    : PORTAL_MODE_ORDER;
  return order
    .filter((mode) => modes[mode])
    .map((mode) => ({
      mode,
      locked: modes[mode] === "locked",
      selected: settings.mode === mode,
    }));
}

/**
 * Whether the zone of the composition's mode is drawn: that mode chosen and
 * available — never on its locked row, never on a private server.
 */
export const portalZoneShown = (settings, portalMode = null) =>
  Boolean(portalMode) &&
  settings?.mode === portalMode.mode &&
  settings?.modes?.[portalMode.mode] === "available";

/** Whether a mode gives the gallery an address someone may open. */
export const modeHasAddress = (mode) => mode !== "none";

/**
 * « Nouvelle galerie » as the list draws it: `create` (the space may have
 * one more), `locked` (at its limit, and an offer would open more: the
 * padlock and the badge, a link to the offers), or `full` (at its limit,
 * nothing to buy: the button unavailable and the line that says so).
 */
export function newGalleryState(list, offersHref = null) {
  if (list?.canCreate) return "create";
  const sold = (list?.galleries ?? []).some((gallery) =>
    Object.values(gallery.modes ?? {}).includes("locked"),
  );
  return sold && offersHref ? "locked" : "full";
}

function NameField({
  id,
  label,
  optional = null,
  help,
  value,
  max,
  error,
  rulesHref,
  rulesLabel,
  disabled,
  required = false,
  onChange,
}) {
  const helpId = `${id}-help`;
  return (
    <div className={`portal-name-field${error ? " is-refused" : ""}`}>
      <label htmlFor={id} className="portal-field-label">
        {label}
        {optional ? (
          <>
            {" "}
            <span className="portal-field-optional">{optional}</span>
          </>
        ) : null}
      </label>
      <input
        id={id}
        type="text"
        className="portal-name-input"
        value={value}
        maxLength={max}
        autoComplete="off"
        disabled={disabled}
        required={required}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={helpId}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <>
          <p id={helpId} className="portal-name-error" role="alert">
            {error}
          </p>
          {rulesHref ? (
            <a className="btn-link portal-rules-link" href={rulesHref}>
              {rulesLabel}
              <ChevronIcon size={16} />
            </a>
          ) : null}
        </>
      ) : (
        <p id={helpId} className="account-muted portal-field-help">
          {help}
        </p>
      )}
    </div>
  );
}

/**
 * One row of « Qui peut voir cette galerie ? » or « Que contient cette
 * galerie ? »: a radio row, or — `locked` — the dotted row with its padlock
 * and badge, one way to the offers, never a choice.
 */
function ModeRow({
  row,
  title,
  help,
  badge = null,
  name,
  offersHref,
  busy,
  onChoose,
  children = null,
}) {
  const content = (
    <span className="portal-mode-text">
      <span className="portal-mode-title">
        {row.locked ? (
          <LockIcon size={16} className="portal-mode-lock" />
        ) : null}
        {title}
      </span>
      <span className="portal-mode-help">{help}</span>
      {row.locked ? badge : null}
      {children}
    </span>
  );
  if (row.locked)
    return (
      <a
        className={`portal-mode is-locked${row.selected ? " is-selected" : ""}`}
        href={offersHref ?? undefined}
        data-mode={row.mode}
      >
        <span className="portal-mode-radio" aria-hidden="true" />
        {content}
      </a>
    );
  return (
    <label
      className={`portal-mode${row.selected ? " is-selected" : ""}`}
      data-mode={row.mode}
    >
      <input
        type="radio"
        className="portal-mode-input"
        name={name}
        value={row.mode}
        checked={row.selected}
        disabled={busy}
        onChange={() => onChoose(row.mode)}
      />
      <span className="portal-mode-radio" aria-hidden="true" />
      {content}
    </label>
  );
}

/** The body of the confirmation before « Accessible à tous ». */
export function LinkDialogBody({ copy, locale = "en", body = null }) {
  return (
    <div className="capture-dialog-body">
      <p>{body ?? copy.linkBody}</p>
      {copy.linkNotice ? (
        <div className="capture-notice" role="status">
          <WarningIcon className="capture-notice-icon" />
          <div className="capture-notice-text">
            <p className="capture-notice-title">{copy.linkNotice}</p>
            {/* Who looks, why, and where the rules are written. */}
            {copy.publishingRulesPath ? (
              <p>
                <a
                  className="btn-link portal-rules-link"
                  href={`/${locale}${copy.publishingRulesPath}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {copy.publishingRules}
                  <ChevronIcon size={16} />
                </a>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The body of the confirmation of a new address. */
export function RegenerateDialogBody({ copy }) {
  return (
    <div className="capture-dialog-body">
      <p>{copy.regenerateBody}</p>
    </div>
  );
}

/** The failure notice of the tab, when a change did not go through. */
function Failure({ text }) {
  return text ? (
    <div className="capture-notice is-bad" role="alert">
      <WarningIcon className="capture-notice-icon" />
      <div className="capture-notice-text">
        <p className="capture-notice-title">{text}</p>
      </div>
    </div>
  ) : null;
}

/** The words of a mode: the core's, or the composition's. */
function modeWords(mode, tab, portalMode, locale) {
  if (portalMode && mode === portalMode.mode) {
    const words = portalMode.words(locale);
    return { title: words.title, help: words.help };
  }
  return { title: tab.modes[mode] ?? null, help: tab.modeHelp[mode] ?? "" };
}

/** The name a gallery is listed with. */
export const galleryName = (gallery, copy) =>
  gallery.name ||
  (gallery.default
    ? gallery.content === "selection"
      ? copy.mainName
      : copy.allName
    : copy.unnamed);

/**
 * One row of the list: the mode in gold (the mode served, « Partagée avec
 * personne » while the gallery is suspended), the name, its line, the count,
 * then « Copier l’adresse » (while someone may open it) and « Modifier »,
 * « Modifier » always in the last column.
 */
export function GalleryRow({
  gallery,
  copy,
  tab,
  portalMode,
  locale,
  editHref,
  onEdit,
  onCopy,
}) {
  const served = gallery.servedMode ?? gallery.mode;
  const words = modeWords(served, tab, portalMode, locale);
  return (
    <li
      className="space-list-row gallery-row"
      data-gallery={gallery.default ? "default" : "selection"}
      data-mode={served}
    >
      <a
        className="space-list-main"
        href={editHref}
        onClick={(event) => {
          if (!onEdit) return;
          event.preventDefault();
          onEdit();
        }}
      >
        {words.title ? (
          <span className="space-list-eyebrow">{words.title}</span>
        ) : null}
        <span className="space-list-title">
          <span className="space-list-name">{galleryName(gallery, copy)}</span>
        </span>
        {gallery.default && gallery.content !== "selection" ? (
          <span className="space-list-line">{copy.allSub}</span>
        ) : null}
        {gallery.suspended ? (
          <span className="space-list-line gallery-row-suspended">
            {copy.suspended}
          </span>
        ) : null}
      </a>
      <span className="space-list-meta">
        <b>{copy.count(gallery.captureCount)}</b>
      </span>
      <span className="space-list-actions gallery-row-actions">
        {modeHasAddress(served) ? (
          <button
            type="button"
            className="btn-tertiary portal-copy"
            onClick={onCopy}
          >
            <CopyIcon />
            {copy.copyAddress}
          </button>
        ) : null}
        <a
          className="btn-secondary gallery-edit"
          href={editHref}
          onClick={(event) => {
            if (!onEdit) return;
            event.preventDefault();
            onEdit();
          }}
        >
          {copy.edit}
        </a>
      </span>
    </li>
  );
}

/** « Nouvelle galerie », in the state `newGalleryState` gives. */
export function NewGalleryAction({
  state,
  copy,
  badge = null,
  offersHref = null,
  onCreate,
}) {
  if (state === "locked")
    return (
      <span className="gallery-new is-locked">
        <a className="btn-secondary gallery-new-button" href={offersHref}>
          <LockIcon />
          {copy.newGallery}
        </a>
        {badge}
      </span>
    );
  return (
    <span className="gallery-new">
      <button
        type="button"
        className="btn-secondary gallery-new-button"
        disabled={state !== "create"}
        onClick={() => onCreate?.()}
      >
        <PlusIcon />
        {copy.newGallery}
      </button>
    </span>
  );
}

/**
 * The heading of the tab, its help under the title and the action at its
 * right (the line « jamais indexée » is said at the foot of the list).
 */
function Heading({ copy, action = null }) {
  return (
    <div className="captures-head">
      <div className="captures-heading">
        <div className="captures-title-row">
          <h2>{copy.title}</h2>
        </div>
        <p className="account-muted captures-help">{copy.help}</p>
      </div>
      {action}
    </div>
  );
}

/**
 * The list as a function of its state (`PortalTab` keeps it): `status`
 * (loading · ready · failed), `list` (the service's answer), `publicName`
 * (being typed), `nameError`, `busy`, `failure`. Exported for the tests,
 * which draw every state from fixtures.
 */
export function GalleriesListView({
  locale = "en",
  state,
  actions,
  portalMode = null,
  offersHref = null,
}) {
  const copy = galleriesCopyFor(locale);
  const tab = portalCopyFor(locale);
  const ids = useId().replace(/[^\w-]/g, "");
  const list = state.list;
  const newState = newGalleryState(list, offersHref);
  const badge =
    portalMode && tab.subscriptionBadge
      ? (portalMode.badge?.(tab.subscriptionBadge) ?? null)
      : null;
  const action =
    state.status === "ready" ? (
      <NewGalleryAction
        state={newState}
        copy={copy}
        badge={badge}
        offersHref={offersHref}
        onCreate={() => actions.open("new")}
      />
    ) : null;
  if (state.status !== "ready")
    return (
      <section
        className="account-panel manage-portal manage-galleries"
        aria-label={copy.title}
        aria-busy={state.status === "loading"}
      >
        <Heading copy={copy} />
        {state.status === "loading" ? (
          <LoadingState>{copy.loading}</LoadingState>
        ) : (
          <div className="captures-failure">
            <p className="account-muted">{copy.loadFailed}</p>
            <div className="capture-actions">
              <button
                type="button"
                className="btn-link"
                onClick={actions.reload}
              >
                {copy.retry}
              </button>
            </div>
          </div>
        )}
      </section>
    );
  const line =
    newState === "locked"
      ? (copy.galleryLimitLine ?? null)
      : newState === "full"
        ? copy.limitReached
        : list.limit === null
          ? copy.unlimited
          : null;
  const rulesHref = tab.publishingRulesPath
    ? `/${locale}${tab.publishingRulesPath}`
    : null;
  return (
    <section
      className="account-panel space-lists manage-portal manage-galleries"
      aria-label={copy.title}
    >
      <Heading copy={copy} action={action} />
      <Failure text={state.failure} />
      {line ? <p className="account-muted gallery-limit-line">{line}</p> : null}
      <ul className="space-list gallery-list">
        {list.galleries.map((gallery) => (
          <GalleryRow
            key={gallery.id}
            gallery={gallery}
            copy={copy}
            tab={tab}
            portalMode={portalMode}
            locale={locale}
            editHref={galleryQuery(gallery.id)}
            onEdit={() => actions.open(gallery.id)}
            onCopy={() => actions.copy(gallery.address)}
          />
        ))}
      </ul>
      <form
        className="portal-names gallery-public-name"
        onSubmit={(event) => {
          event.preventDefault();
          actions.savePublicName();
        }}
      >
        <NameField
          id={`${ids}-public-name`}
          label={tab.publicNameLabel}
          optional={tab.optional}
          help={portalMode?.words(locale)?.publicNameHelp ?? tab.publicNameHelp}
          value={state.publicName}
          max={60}
          error={
            state.nameError?.field === "publicName" && tab.nameForbidden
              ? tab.nameForbidden(state.nameError.word)
              : null
          }
          rulesHref={rulesHref}
          rulesLabel={tab.publishingRules}
          disabled={state.busy}
          onChange={actions.editPublicName}
        />
        <div className="portal-names-actions">
          <button type="submit" className="btn-secondary" disabled={state.busy}>
            {copy.save}
          </button>
        </div>
      </form>
      <p className="account-muted portal-noindex">
        <EyeOffIcon />
        <span>{tab.noIndex}</span>
      </p>
    </section>
  );
}

/**
 * A gallery's screen as a function of its state: `gallery` (the service's,
 * `null` for a new one), `selection` (its captures' ids), `draft` (`{ name,
 * content, mode }` being chosen), `nameError`, `dialog` (`link` ·
 * `regenerate` · `delete`), `busy`, `failure`. Exported for the tests.
 */
export function GalleryEditView({
  locale = "en",
  state,
  actions,
  zone = null,
  portalMode = null,
  offersHref = null,
}) {
  const copy = galleriesCopyFor(locale);
  const tab = portalCopyFor(locale);
  const ids = useId().replace(/[^\w-]/g, "");
  const { gallery, draft, busy } = state;
  const isNew = !gallery;
  const isDefault = Boolean(gallery?.default);
  const rulesHref = tab.publishingRulesPath
    ? `/${locale}${tab.publishingRulesPath}`
    : null;
  const back = (
    <a
      className="btn-link capture-back gallery-back"
      href={managePath(locale, "portal")}
      onClick={(event) => {
        event.preventDefault();
        actions.open(null);
      }}
    >
      <BackIcon />
      {copy.back}
    </a>
  );
  if (state.status !== "ready")
    return (
      <section
        className="account-panel manage-portal manage-gallery"
        aria-label={copy.editTitle}
        aria-busy={state.status === "loading"}
      >
        {back}
        {state.status === "loading" ? (
          <LoadingState>{copy.loading}</LoadingState>
        ) : (
          <div className="captures-failure">
            <p className="account-muted">{copy.loadFailed}</p>
            <div className="capture-actions">
              <button
                type="button"
                className="btn-link"
                onClick={actions.reload}
              >
                {copy.retry}
              </button>
            </div>
          </div>
        )}
      </section>
    );
  const modes =
    gallery?.modes ??
    Object.fromEntries(OFFERED_CORE_MODES.map((mode) => [mode, "available"]));
  const settings = { modes, mode: draft.mode };
  const badge =
    portalMode && tab.subscriptionBadge
      ? (portalMode.badge?.(tab.subscriptionBadge) ?? null)
      : null;
  const selection = draft.content === "selection";
  const helpOf = (mode) =>
    mode === "link" && selection
      ? copy.linkHelpSelection
      : modeWords(mode, tab, portalMode, locale).help;
  const savedMode = gallery?.mode;
  // What the people who reach the gallery see, said once, in the words of the
  // content and of the mode being chosen (the address, or the invitations).
  const sharingKind =
    draft.mode === "link"
      ? "Link"
      : portalMode && draft.mode === portalMode.mode
        ? "Invited"
        : null;
  const sharedNote = sharingKind
    ? copy[`note${selection ? "Sel" : "All"}${sharingKind}`]
    : null;
  return (
    <section
      className="account-panel manage-portal manage-gallery"
      aria-label={isNew ? copy.newTitle : copy.editTitle}
      data-mode={savedMode ?? draft.mode}
    >
      {back}
      <div className="captures-head">
        <div className="captures-heading">
          <div className="captures-title-row">
            <h2>{isNew ? copy.newTitle : copy.editTitle}</h2>
          </div>
          {isDefault && !selection ? (
            <p className="account-muted captures-help">{copy.allSub}</p>
          ) : null}
        </div>
      </div>
      <Failure text={state.failure} />
      <form
        className="portal-names"
        onSubmit={(event) => {
          event.preventDefault();
          actions.save();
        }}
      >
        <NameField
          id={`${ids}-name`}
          label={copy.nameLabel}
          optional={isDefault ? tab.optional : null}
          help={isDefault ? copy.defaultNameHelp : copy.nameHelp}
          value={draft.name}
          max={80}
          required={!isDefault}
          error={
            state.nameError?.missing
              ? copy.nameRequired
              : state.nameError && tab.nameForbidden
                ? tab.nameForbidden(state.nameError.word)
                : null
          }
          rulesHref={state.nameError?.missing ? null : rulesHref}
          rulesLabel={tab.publishingRules}
          disabled={busy}
          onChange={actions.editName}
        />
      </form>
      <fieldset className="portal-modes gallery-contents" disabled={busy}>
        <legend className="portal-modes-title">{copy.contentTitle}</legend>
        <ModeRow
          row={{ mode: "all", locked: false, selected: !selection }}
          title={copy.contentAll}
          help={copy.contentAllHelp}
          name={`${ids}-content`}
          busy={busy}
          onChoose={() => actions.chooseContent("all")}
        />
        <ModeRow
          row={{ mode: "selection", locked: false, selected: selection }}
          title={copy.contentSel}
          help={copy.contentSelHelp}
          name={`${ids}-content`}
          busy={busy}
          onChoose={() => actions.chooseContent("selection")}
        >
          {selection && !isNew ? (
            <span className="portal-address-actions gallery-choose">
              <a
                className="btn-tertiary gallery-choose-button"
                href={`${managePath(locale, "captures")}${galleryQuery(gallery.id, { choose: true })}`}
                onClick={(event) => {
                  event.preventDefault();
                  actions.choose();
                }}
              >
                {copy.chooseCaptures}
              </a>
              <span className="account-muted">
                {copy.chosen(state.selection.length)}
              </span>
            </span>
          ) : null}
        </ModeRow>
      </fieldset>
      <fieldset className="portal-modes" disabled={busy}>
        <legend className="portal-modes-title">{tab.whoTitle}</legend>
        {shownModes(settings, portalMode).map((row) => {
          const words = modeWords(row.mode, tab, portalMode, locale);
          return (
            <ModeRow
              key={row.mode}
              row={row}
              title={words.title}
              help={helpOf(row.mode)}
              badge={portalMode && row.mode === portalMode.mode ? badge : null}
              name={`${ids}-mode`}
              offersHref={offersHref}
              busy={busy}
              onChoose={actions.chooseMode}
            />
          );
        })}
      </fieldset>
      {sharedNote ? (
        <p className="account-muted captures-help portal-sharing-note">
          {sharedNote}
        </p>
      ) : null}
      {gallery && modeHasAddress(savedMode) ? (
        <div className="portal-address">
          <label htmlFor={`${ids}-address`} className="portal-address-label">
            {tab.addressLabel}
          </label>
          <input
            id={`${ids}-address`}
            className="portal-address-field"
            type="text"
            readOnly
            value={shownAddress(gallery.address)}
            onFocus={(event) => event.target.select()}
          />
          <div className="portal-address-actions">
            <button
              type="button"
              className="btn-tertiary portal-copy"
              onClick={() => actions.copy(gallery.address)}
            >
              <CopyIcon />
              {tab.copyAddress}
            </button>
            <a
              className="btn-link portal-open"
              href={gallery.address}
              target="_blank"
              rel="noopener noreferrer"
            >
              {tab.openAddress}
              <ExternalIcon size={16} />
            </a>
          </div>
          <button
            type="button"
            className="btn-link portal-regenerate"
            disabled={busy}
            onClick={actions.askRegenerate}
          >
            <RefreshIcon />
            {tab.regenerate}
          </button>
        </div>
      ) : null}
      {gallery && portalZoneShown({ ...settings, mode: savedMode }, portalMode)
        ? zone
        : null}
      <div className="gallery-edit-actions">
        {gallery && !isDefault ? (
          <span className="gallery-delete">
            <button
              type="button"
              className="btn-link is-destructive"
              disabled={busy}
              onClick={actions.askDelete}
            >
              {copy.deleteGallery}
            </button>
            <span className="account-muted portal-field-help">
              {copy.deleteNote}
            </span>
          </span>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="btn-primary gallery-save"
          disabled={busy}
          onClick={actions.save}
        >
          {isNew ? copy.create : copy.save}
        </button>
      </div>

      {state.dialog === "link" ? (
        <WebConfirmDialog
          title={tab.linkTitle}
          cancelLabel={tab.cancel}
          closeLabel={tab.close}
          confirmLabel={tab.linkConfirm}
          busy={busy}
          onCancel={actions.closeDialog}
          onConfirm={actions.confirmLink}
          tone="plain"
          className="portal-link-dialog"
        >
          <LinkDialogBody
            copy={tab}
            locale={locale}
            body={selection ? copy.linkBodySelection : null}
          />
        </WebConfirmDialog>
      ) : null}
      {state.dialog === "regenerate" ? (
        <WebConfirmDialog
          title={tab.regenerateTitle}
          cancelLabel={tab.cancel}
          closeLabel={tab.close}
          confirmLabel={tab.regenerateConfirm}
          busy={busy}
          onCancel={actions.closeDialog}
          onConfirm={actions.regenerate}
          tone="plain"
          className="portal-regenerate-dialog"
        >
          <RegenerateDialogBody copy={tab} />
        </WebConfirmDialog>
      ) : null}
      {state.dialog === "delete" && gallery ? (
        <WebConfirmDialog
          title={copy.deleteTitle(galleryName(gallery, copy))}
          cancelLabel={copy.cancel}
          closeLabel={copy.close}
          confirmLabel={copy.deleteGallery}
          busy={busy}
          onCancel={actions.closeDialog}
          onConfirm={actions.remove}
          className="gallery-delete-dialog"
        >
          <div className="capture-dialog-body">
            <p>{copy.deleteBody}</p>
          </div>
        </WebConfirmDialog>
      ) : null}
    </section>
  );
}

const draftOf = (gallery) => ({
  name: gallery?.name ?? "",
  content: gallery?.content ?? "selection",
  mode: gallery?.mode ?? "none",
});

/** The screen an address names: the list, a gallery, or a new one. */
const screenOf = (search) => galleryFromSearch(search)?.id ?? null;

/**
 * The tab. `fetcher` is the page's `fetch`; `csrf` gives the session's
 * token; `leaves(outcome)` is the page's way out when the session ended;
 * `navigate(href)` leaves the tab (the choice of a selection's captures is
 * in « Captures »).
 */
export function PortalTab({
  locale = "en",
  fetcher = (...args) => fetch(...args),
  csrf = () => "",
  leaves = () => false,
  clipboard = null,
  offersHref = null,
  portalMode = null,
  navigate = (href) => {
    window.location.assign(href);
  },
}) {
  const copy = galleriesCopyFor(locale);
  const [screen, setScreen] = useState(() =>
    typeof window === "undefined" ? null : screenOf(window.location.search),
  );
  const [list, setList] = useState({
    status: "loading",
    list: null,
    publicName: "",
    nameError: null,
    busy: false,
    failure: null,
  });
  const [edit, setEdit] = useState({
    status: "loading",
    gallery: null,
    selection: [],
    draft: draftOf(null),
    nameError: null,
    dialog: null,
    busy: false,
    failure: null,
  });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const patchList = useCallback(
    (changes) => setList((current) => ({ ...current, ...changes })),
    [],
  );
  const patchEdit = useCallback(
    (changes) => setEdit((current) => ({ ...current, ...changes })),
    [],
  );

  const loadList = useCallback(async () => {
    patchList({ status: "loading", failure: null });
    const [outcome, portal] = await Promise.all([
      loadGalleries(fetcher),
      loadPortal(fetcher),
    ]);
    if (!alive.current || leaves(outcome) || leaves(portal)) return;
    if (outcome.kind === "ok")
      patchList({
        status: "ready",
        list: outcome,
        publicName:
          portal.kind === "ok" ? (portal.settings.publicName ?? "") : "",
        nameError: null,
      });
    else patchList({ status: "failed" });
  }, [fetcher, leaves, patchList]);

  const loadEdit = useCallback(
    async (id) => {
      if (id === "new") {
        setEdit({
          status: "ready",
          gallery: null,
          selection: [],
          draft: draftOf(null),
          nameError: null,
          dialog: null,
          busy: false,
          failure: null,
        });
        return;
      }
      patchEdit({ status: "loading", failure: null, dialog: null });
      const outcome = await loadGallery(fetcher, id);
      if (!alive.current || leaves(outcome)) return;
      if (outcome.kind === "ok")
        setEdit({
          status: "ready",
          gallery: outcome.gallery,
          selection: outcome.selection ?? [],
          draft: draftOf(outcome.gallery),
          nameError: null,
          dialog: null,
          busy: false,
          failure: null,
        });
      else patchEdit({ status: "failed" });
    },
    [fetcher, leaves, patchEdit],
  );

  useEffect(() => {
    if (screen) void loadEdit(screen);
    else void loadList();
  }, [screen, loadEdit, loadList]);

  useEffect(() => {
    const back = () => setScreen(screenOf(window.location.search));
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  /** Opens a gallery's screen (`id`, `"new"`) or the list (`null`). */
  const open = (id) => {
    if (typeof window !== "undefined")
      window.history.pushState(
        null,
        "",
        id ? galleryQuery(id) : window.location.pathname,
      );
    setScreen(id);
  };

  const copyAddress = (address) => {
    const target =
      clipboard ||
      (typeof navigator !== "undefined" ? navigator.clipboard : null);
    if (target?.writeText && address)
      void target.writeText(address).catch(() => {});
  };

  /** A refusal of a change, as the screen says it. */
  function refused(outcome, { onName } = {}) {
    if (outcome.kind === "refused" && outcome.code === "name_forbidden") {
      onName({ field: outcome.field, word: outcome.word });
      return true;
    }
    return false;
  }

  const listActions = {
    reload: () => void loadList(),
    open,
    copy: copyAddress,
    editPublicName: (value) =>
      setList((current) => ({
        ...current,
        publicName: value,
        nameError: null,
      })),
    savePublicName: async () => {
      patchList({ busy: true, failure: null });
      const outcome = await changePortal(fetcher, {
        change: { publicName: list.publicName },
        csrf: csrf(),
      });
      if (!alive.current || leaves(outcome)) return;
      if (outcome.kind === "ok") {
        headerStale();
        patchList({
          busy: false,
          publicName: outcome.settings.publicName ?? "",
          nameError: null,
        });
        return;
      }
      if (
        refused(outcome, {
          onName: (nameError) => patchList({ busy: false, nameError }),
        })
      )
        return;
      patchList({ busy: false, failure: copy.changeFailed });
    },
  };

  /** Sends the screen's changes: a new gallery, or the fields that moved. */
  async function save({ confirmVerifiers = false } = {}) {
    const { gallery, draft } = edit;
    const name = draft.name.trim();
    if (!gallery?.default && !name) {
      patchEdit({ nameError: { missing: true } });
      return;
    }
    const change = {};
    if (!gallery)
      Object.assign(change, { name, content: draft.content, mode: draft.mode });
    else {
      if (name !== (gallery.name ?? "")) change.name = name;
      if (draft.content !== gallery.content) change.content = draft.content;
      if (draft.mode !== gallery.mode) change.mode = draft.mode;
    }
    // « Accessible à tous par son adresse »: the confirmation first, before
    // anything changes.
    if (
      change.mode === "link" &&
      gallery?.mode !== "link" &&
      !confirmVerifiers
    ) {
      patchEdit({ dialog: "link", failure: null });
      return;
    }
    if (confirmVerifiers) change.confirmVerifiers = true;
    if (gallery && !Object.keys(change).length) {
      open(null);
      return;
    }
    patchEdit({ busy: true, failure: null });
    const outcome = gallery
      ? await changeGallery(fetcher, { id: gallery.id, change, csrf: csrf() })
      : await createGallery(fetcher, { change, csrf: csrf() });
    if (!alive.current || leaves(outcome)) return;
    if (outcome.kind === "ok") {
      if (outcome.gallery.default) headerStale();
      // A new selection goes on to the choice of its captures.
      // The default gallery that becomes a selection too: its captures are
      // the next thing to choose.
      if (
        outcome.gallery.content === "selection" &&
        (!gallery || (gallery.default && gallery.content !== "selection"))
      ) {
        navigate(
          `${managePath(locale, "captures")}${galleryQuery(outcome.gallery.id, { choose: true })}`,
        );
        return;
      }
      patchEdit({ busy: false, dialog: null });
      open(null);
      return;
    }
    if (
      refused(outcome, {
        onName: (nameError) =>
          patchEdit({ busy: false, dialog: null, nameError }),
      })
    )
      return;
    patchEdit({ busy: false, dialog: null, failure: copy.changeFailed });
  }

  const editActions = {
    reload: () => void loadEdit(screen),
    open,
    copy: copyAddress,
    editName: (value) =>
      setEdit((current) => ({
        ...current,
        draft: { ...current.draft, name: value },
        nameError: null,
      })),
    chooseContent: (content) =>
      setEdit((current) => ({
        ...current,
        draft: { ...current.draft, content },
      })),
    chooseMode: (mode) =>
      setEdit((current) => ({
        ...current,
        draft: { ...current.draft, mode },
      })),
    choose: () =>
      navigate(
        `${managePath(locale, "captures")}${galleryQuery(edit.gallery.id, { choose: true })}`,
      ),
    save: () => void save(),
    confirmLink: () => void save({ confirmVerifiers: true }),
    askRegenerate: () => patchEdit({ dialog: "regenerate", failure: null }),
    askDelete: () => patchEdit({ dialog: "delete", failure: null }),
    closeDialog: () =>
      setEdit((current) =>
        current.busy ? current : { ...current, dialog: null },
      ),
    regenerate: async () => {
      patchEdit({ busy: true, failure: null });
      const outcome = await changeGallery(fetcher, {
        id: edit.gallery.id,
        change: { regenerateToken: true },
        csrf: csrf(),
      });
      if (!alive.current || leaves(outcome)) return;
      if (outcome.kind === "ok") {
        if (outcome.gallery.default) headerStale();
        patchEdit({ busy: false, dialog: null, gallery: outcome.gallery });
        return;
      }
      patchEdit({ busy: false, dialog: null, failure: copy.changeFailed });
    },
    remove: async () => {
      patchEdit({ busy: true, failure: null });
      const outcome = await deleteGallery(fetcher, {
        id: edit.gallery.id,
        csrf: csrf(),
      });
      if (!alive.current || leaves(outcome)) return;
      if (outcome.kind === "ok") {
        patchEdit({ busy: false, dialog: null });
        open(null);
        return;
      }
      patchEdit({ busy: false, dialog: null, failure: copy.changeFailed });
    },
  };

  if (screen)
    return (
      <GalleryEditView
        locale={locale}
        state={edit}
        actions={editActions}
        portalMode={portalMode}
        offersHref={offersHref}
        zone={
          portalMode ? portalMode.zone({ locale, fetcher, csrf, leaves }) : null
        }
      />
    );
  return (
    <GalleriesListView
      locale={locale}
      state={list}
      actions={listActions}
      portalMode={portalMode}
      offersHref={offersHref}
    />
  );
}
