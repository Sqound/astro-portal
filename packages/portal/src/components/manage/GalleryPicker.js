"use client";

import { useEffect, useRef, useState } from "react";
import { WebConfirmDialog } from "portal/components/dialog/WebDialog.js";
import { LoadingState } from "portal/components/LoadingState.js";
import {
  changeSelection,
  galleryQuery,
  loadCaptureGalleries,
  loadGalleries,
  setCaptureGalleries,
} from "./galleries-client.js";
import { galleriesCopyFor } from "./galleries-copy.js";
import { OPEN_MODE_OFFERED } from "../../private-gallery/offered-modes.js";
import { managePath } from "./manage-copy.js";
import { portalCopyFor } from "./portal-copy.js";
import {
  LockIcon,
  PlusIcon,
  galleryName,
  newGalleryState,
} from "./PortalTab.js";
import { Switch } from "./Switch.js";

/**
 * « Ajouter à une galerie » (planche PA3): the zone « Galeries » of a
 * capture's page in « Mon espace » — the galleries that hold it and the
 * secondary « Ajouter à une galerie » — and its dialog, one switch per
 * gallery: « Toutes mes captures » (and every gallery of all the captures)
 * on and fixed, each selection on while it holds the capture. From the
 * list « Captures » (several captures chosen), the switches start off and
 * « Ajouter » adds the captures to the selections switched on. « Nouvelle
 * galerie » leads to the gallery's screen, or — at the space's limit where
 * an offer would open more — carries the padlock and the offer's badge and
 * leads to the offers. A private capture is said absent from a gallery
 * « Ouverte sur ma page » while that mode is offered (`OPEN_MODE_OFFERED`).
 */

/** The zone « Galeries » of a capture's page. */
export function CaptureGalleriesZone({
  capture,
  locale = "en",
  fetcher,
  csrf,
  leaves = () => false,
  offersHref = null,
  portalMode = null,
  readOnly = false,
}) {
  const copy = galleriesCopyFor(locale);
  const [state, setState] = useState({ status: "loading", galleries: null });
  const [open, setOpen] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function load() {
    const outcome = await loadCaptureGalleries(fetcher, capture.id);
    if (!alive.current || leaves(outcome)) return;
    setState(
      outcome.kind === "ok"
        ? { status: "ready", galleries: outcome }
        : { status: "failed", galleries: null },
    );
  }
  useEffect(() => {
    void load();
    // Once per capture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capture.id]);
  return (
    <CaptureGalleriesZoneView
      copy={copy}
      state={state}
      readOnly={readOnly}
      onAdd={() => setOpen(true)}
    >
      {open ? (
        <GalleryPickerDialog
          locale={locale}
          fetcher={fetcher}
          csrf={csrf}
          leaves={leaves}
          captureIds={[capture.id]}
          privateCapture={capture.visibility !== "public"}
          offersHref={offersHref}
          portalMode={portalMode}
          onClose={() => setOpen(false)}
          onDone={(answer) => {
            setOpen(false);
            if (answer) setState({ status: "ready", galleries: answer });
            else void load();
          }}
        />
      ) : null}
    </CaptureGalleriesZoneView>
  );
}

/** The names a capture's zone lists: the galleries of all, then its selections. */
export const zoneNames = (galleries, copy) => [
  ...(galleries?.all ?? []).map((gallery) =>
    galleryName({ ...gallery, content: "all" }, copy),
  ),
  ...(galleries?.selections ?? []).map((gallery) =>
    galleryName({ ...gallery, content: "selection" }, copy),
  ),
];

/** The zone as a function of its state. Exported for the tests. */
export function CaptureGalleriesZoneView({
  copy,
  state,
  readOnly = false,
  onAdd,
  children = null,
}) {
  const names = zoneNames(state.galleries, copy);
  return (
    <section
      className="capture-zone capture-galleries-zone"
      aria-label={copy.zoneTitle}
    >
      <div className="capture-zone-head">
        <div>
          <h3 className="capture-zone-title">{copy.zoneTitle}</h3>
          {state.status === "ready" ? (
            <>
              <p className="capture-zone-value">{names.join(", ")}</p>
              {state.galleries.selections.length ? null : (
                <p className="account-muted capture-zone-note">
                  {copy.zoneNone}
                </p>
              )}
            </>
          ) : state.status === "failed" ? (
            <p className="account-muted capture-zone-note">{copy.loadFailed}</p>
          ) : null}
        </div>
      </div>
      {readOnly ? null : (
        <div className="capture-zone-row">
          <button
            type="button"
            className="btn-secondary capture-galleries-add"
            disabled={state.status !== "ready"}
            onClick={onAdd}
          >
            <PlusIcon />
            {copy.addToGallery}
          </button>
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * The rows of the dialog: one per gallery, `{ gallery, checked, fixed }` —
 * the galleries of all fixed and on; a selection on when `chosen` holds it.
 */
export function pickerRows(list, chosen) {
  return (list?.galleries ?? []).map((gallery) => ({
    gallery,
    fixed: gallery.content === "all",
    checked: gallery.content === "all" || chosen.has(gallery.id),
  }));
}

/** The dialog as a function of its state. Exported for the tests. */
export function GalleryPickerView({
  locale = "en",
  state,
  count = 1,
  privateCapture = false,
  offersHref = null,
  portalMode = null,
  actions,
}) {
  const copy = galleriesCopyFor(locale);
  const tab = portalCopyFor(locale);
  const single = count === 1 && state.single;
  const rows = pickerRows(state.list, state.chosen);
  const selections = rows.filter((row) => !row.fixed);
  const newState = newGalleryState(state.list, offersHref);
  const badge =
    portalMode && tab.subscriptionBadge
      ? (portalMode.badge?.(tab.subscriptionBadge) ?? null)
      : null;
  return (
    <WebConfirmDialog
      title={copy.addToGallery}
      cancelLabel={copy.cancel}
      closeLabel={copy.close}
      confirmLabel={single ? copy.save : copy.sheetAdd}
      busy={state.busy || state.status !== "ready"}
      onCancel={actions.close}
      onConfirm={actions.confirm}
      tone="plain"
      className="gallery-picker-dialog"
    >
      <div className="capture-dialog-body gallery-picker">
        <p>{single ? copy.sheetBody : copy.sheetBodyMany(count)}</p>
        {state.status === "loading" ? (
          <LoadingState>{copy.loading}</LoadingState>
        ) : state.status === "failed" ? (
          <p className="account-muted">{copy.loadFailed}</p>
        ) : (
          <>
            <div className="gallery-picker-rows">
              {rows.map((row) => (
                <div
                  key={row.gallery.id}
                  className="capture-zone-row gallery-picker-row"
                >
                  <Switch
                    id={`gallery-pick-${row.gallery.id}`}
                    label={galleryName(row.gallery, copy)}
                    checked={row.checked}
                    disabled={row.fixed || state.busy}
                    greyed={row.fixed}
                    onChange={(on) => actions.toggle(row.gallery.id, on)}
                  />
                </div>
              ))}
            </div>
            {selections.length ? null : (
              <p className="account-muted">{copy.sheetNone}</p>
            )}
            <div className="gallery-picker-new">
              {newState === "locked" ? (
                <span className="gallery-new is-locked">
                  <a className="btn-tertiary" href={offersHref}>
                    <LockIcon />
                    {copy.newGallery}
                  </a>
                  {badge}
                </span>
              ) : newState === "create" ? (
                <a
                  className="btn-tertiary"
                  href={`${managePath(locale, "portal")}${galleryQuery("new")}`}
                >
                  <PlusIcon />
                  {copy.newGallery}
                </a>
              ) : null}
            </div>
            {OPEN_MODE_OFFERED && privateCapture && single ? (
              <p className="account-muted gallery-picker-note">
                {copy.sheetPrivate}
              </p>
            ) : null}
            {state.failure ? (
              <p className="portal-name-error" role="alert">
                {state.failure}
              </p>
            ) : null}
          </>
        )}
      </div>
    </WebConfirmDialog>
  );
}

/**
 * The dialog. `captureIds` the captures it adds (one from a capture's page,
 * several from the list); `onDone(answer)` once saved (`answer` the
 * capture's galleries after a single capture's change).
 */
export function GalleryPickerDialog({
  locale = "en",
  fetcher,
  csrf,
  leaves = () => false,
  captureIds,
  privateCapture = false,
  offersHref = null,
  portalMode = null,
  onClose,
  onDone,
}) {
  const copy = galleriesCopyFor(locale);
  const single = captureIds.length === 1;
  const [state, setState] = useState({
    status: "loading",
    list: null,
    chosen: new Set(),
    single,
    busy: false,
    failure: null,
  });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    (async () => {
      const [list, mine] = await Promise.all([
        loadGalleries(fetcher),
        single ? loadCaptureGalleries(fetcher, captureIds[0]) : null,
      ]);
      if (!alive.current || leaves(list) || (mine && leaves(mine))) return;
      if (list.kind !== "ok" || (mine && mine.kind !== "ok")) {
        setState((current) => ({ ...current, status: "failed" }));
        return;
      }
      setState((current) => ({
        ...current,
        status: "ready",
        list,
        chosen: new Set((mine?.selections ?? []).map((gallery) => gallery.id)),
      }));
    })();
    return () => {
      alive.current = false;
    };
    // Once, at the opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const actions = {
    close: () => {
      if (!state.busy) onClose();
    },
    toggle: (id, on) =>
      setState((current) => {
        const chosen = new Set(current.chosen);
        if (on) chosen.add(id);
        else chosen.delete(id);
        return { ...current, chosen };
      }),
    confirm: async () => {
      setState((current) => ({ ...current, busy: true, failure: null }));
      if (single) {
        const outcome = await setCaptureGalleries(fetcher, {
          captureId: captureIds[0],
          galleryIds: [...state.chosen],
          csrf: csrf(),
        });
        if (!alive.current || leaves(outcome)) return;
        if (outcome.kind === "ok") {
          onDone({ all: outcome.all, selections: outcome.selections });
          return;
        }
      } else {
        let failed = false;
        for (const id of state.chosen) {
          const outcome = await changeSelection(fetcher, {
            id,
            add: captureIds,
            csrf: csrf(),
          });
          if (!alive.current || leaves(outcome)) return;
          if (outcome.kind !== "ok") failed = true;
        }
        if (!failed) {
          onDone(null);
          return;
        }
      }
      setState((current) => ({
        ...current,
        busy: false,
        failure: copy.changeFailed,
      }));
    },
  };

  return (
    <GalleryPickerView
      locale={locale}
      state={state}
      count={captureIds.length}
      privateCapture={privateCapture}
      offersHref={offersHref}
      portalMode={portalMode}
      actions={actions}
    />
  );
}
