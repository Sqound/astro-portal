"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { message } from "portal/i18n.js";
import { sketchModeEnabled } from "portal/night-images/sketch-mode.js";
import {
  NIGHT_IMAGE_ACCEPT,
  NIGHT_IMAGE_CAPTION_MAX,
  NIGHT_IMAGE_LIMITS_FALLBACK,
  changeNightImage,
  checkNightImageFile,
  deleteNightImage,
  listNightImages,
  newNightImageClientId,
  nightImageCountKey,
  nightImageFileUrl,
  nightImageRefusalKey,
  nightImageThumbnailUrl,
  reduceNightImage,
  uploadNightImage,
} from "portal/night-images/night-images-client.js";
import { WebDialog } from "../dialog/WebDialog.js";
import { say } from "./night-detail-view.js";

// The card « Photos et croquis de la nuit »: on the page of a session and in
// the debriefing, between « Cibles » and what follows. Two modes with the same
// look:
//  - `sessionId` given: the images are the service's (list, add, caption,
//    delete) and the browser reads them through the session cookie.
//  - `draft` given (the debriefing of a night that has no session yet): the
//    images wait in the page, in memory, and `uploadDraftImages` sends them
//    once the debriefing has made the session. Nothing leaves the browser
//    before.
// Buttons: « Choisir une image » and « Ajouter une image » are secondaries,
// « Ajouter » the primary of its dialog, « Annuler », « Fermer » and
// « Légender » links or tertiaries, « Supprimer cette image » a destructive
// tertiary with its own confirmation.

const kindLabelKey = (kind) =>
  kind === "sketch" ? "nightImagesKindSketch" : "nightImagesKindPhoto";

const altOf = (locale, image) =>
  image.caption ||
  message(
    locale,
    image.kind === "sketch" ? "nightImagesAltSketch" : "nightImagesAltPhoto",
  );

/** The sentence of a refusal, in words: the key of its reason, or the generic one. */
export function refusalSentence(locale, error) {
  const key =
    nightImageRefusalKey(error?.reason || error?.code) ||
    "nightImagesRefusalOther";
  return message(locale, key);
}

/**
 * Sends the images a debriefing kept to the session it has just made, one
 * after the other. Answers the sentences of the ones that did not go (an empty
 * list when all went), so the page can say what really happened.
 */
export async function uploadDraftImages(sessionId, draft, locale, env) {
  const failures = [];
  for (const item of draft) {
    try {
      await uploadNightImage(
        sessionId,
        item.file,
        {
          kind: item.kind,
          caption: item.caption,
          takenAt: item.takenAt,
          clientId: item.key,
        },
        env,
      );
    } catch (error) {
      failures.push(refusalSentence(locale, error));
    }
  }
  return failures;
}

function AddDialog({ locale, limits, count, initialFile, onAdd, onClose }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [kind, setKind] = useState("photo");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef(null);

  useEffect(() => {
    if (!file) return undefined;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const take = async (picked) => {
    if (!picked) return;
    const verdict = checkNightImageFile(picked, {
      limits,
      currentCount: count,
    });
    if (!verdict.ok && !verdict.reducible) {
      setFile(null);
      setError(message(locale, nightImageRefusalKey(verdict.reason)));
      return;
    }
    setError("");
    setFile(
      verdict.reducible
        ? await reduceNightImage(picked, { maxBytes: limits.maxBytes })
        : picked,
    );
  };

  useEffect(() => {
    if (initialFile) take(initialFile);
    // Only the file dropped on the card, once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async () => {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      await onAdd({ file, kind, caption: caption.trim() });
      onClose();
    } catch (failure) {
      setError(refusalSentence(locale, failure));
      setBusy(false);
    }
  };

  return (
    <WebDialog
      className="info-dialog night-images-dialog"
      bodyClassName="info-dialog-body"
      closeLabel={message(locale, "nightImagesCloseAction")}
      closeOnBackdrop
      title={message(locale, "nightImagesAddTitle")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-link" onClick={onClose}>
            {message(locale, "nightImagesCancelAction")}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!file || busy}
            onClick={submit}
          >
            {message(locale, "nightImagesAddAction")}
          </button>
        </>
      }
    >
      <input
        ref={input}
        type="file"
        accept={NIGHT_IMAGE_ACCEPT}
        hidden
        data-night-image-input
        onChange={(event) => take(event.target.files?.[0])}
      />
      {preview ? (
        <img
          className="night-images-preview"
          src={preview}
          alt={message(locale, "nightImagesAltPreview")}
        />
      ) : (
        <div
          className={`night-images-drop${over ? " is-over" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            take(event.dataTransfer?.files?.[0]);
          }}
        >
          <p>{message(locale, "nightImagesDropHere")}</p>
          <p className="night-images-small">
            {say(locale, "nightImagesDropLimits", {
              count: limits.maxPerNight,
              megabytes: Math.round(limits.maxBytes / (1024 * 1024)),
            })}
          </p>
        </div>
      )}
      <button
        type="button"
        className="btn-secondary"
        onClick={() => input.current?.click()}
      >
        {message(locale, "nightImagesChooseImage")}
      </button>
      {sketchModeEnabled() ? (
        <span
          className="debrief-segmented night-images-kind"
          role="radiogroup"
          aria-label={message(locale, "nightImagesAddTitle")}
        >
          {["photo", "sketch"].map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={kind === value}
              className={`debrief-segment${kind === value ? " is-selected" : ""}`}
              onClick={() => setKind(value)}
            >
              {message(locale, kindLabelKey(value))}
            </button>
          ))}
        </span>
      ) : null}
      <input
        type="text"
        className="night-images-caption"
        value={caption}
        maxLength={NIGHT_IMAGE_CAPTION_MAX}
        placeholder={message(locale, "nightImagesCaptionHint")}
        aria-label={message(locale, "nightImagesCaptionHint")}
        onChange={(event) => setCaption(event.target.value)}
      />
      <p className="night-images-small">
        {message(locale, "nightImagesPrivacyLine")}
      </p>
      {error ? (
        <p className="debrief-error" role="alert">
          {error}
        </p>
      ) : null}
    </WebDialog>
  );
}

function ConfirmDelete({ locale, onConfirm, onClose }) {
  return (
    <WebDialog
      className="info-dialog night-images-dialog"
      bodyClassName="info-dialog-body"
      closeLabel={message(locale, "nightImagesCloseAction")}
      closeOnBackdrop
      title={message(locale, "nightImagesDeleteTitle")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-link" onClick={onClose}>
            {message(locale, "nightImagesCancelAction")}
          </button>
          <button
            type="button"
            className="btn-tertiary is-destructive"
            onClick={onConfirm}
          >
            {message(locale, "nightImagesDeleteConfirm")}
          </button>
        </>
      }
    >
      <p>{message(locale, "nightImagesDeleteBody")}</p>
    </WebDialog>
  );
}

function Viewer({
  locale,
  images,
  start,
  canEdit,
  onCaption,
  onDelete,
  onClose,
}) {
  const [index, setIndex] = useState(start);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const image = images[Math.min(index, images.length - 1)];
  if (!image) return null;
  const move = (step) =>
    setIndex((current) => (current + step + images.length) % images.length);
  return (
    <>
      <WebDialog
        className="info-dialog night-images-viewer"
        bodyClassName="info-dialog-body"
        closeLabel={message(locale, "nightImagesCloseAction")}
        closeOnBackdrop
        title={say(locale, "nightImagesPositionLabel", {
          index: index + 1,
          count: images.length,
        })}
        onClose={onClose}
        footer={
          <>
            <button type="button" className="btn-link" onClick={onClose}>
              {message(locale, "nightImagesCloseAction")}
            </button>
            {canEdit ? (
              <>
                <button
                  type="button"
                  className="btn-tertiary"
                  onClick={() => {
                    setText(image.caption || "");
                    setEditing(true);
                  }}
                >
                  {message(locale, "nightImagesCaptionAction")}
                </button>
                <button
                  type="button"
                  className="btn-tertiary is-destructive"
                  onClick={() => setConfirming(true)}
                >
                  {message(locale, "nightImagesDeleteAction")}
                </button>
              </>
            ) : null}
          </>
        }
      >
        <div className="night-images-stage">
          {images.length > 1 ? (
            <button
              type="button"
              className="night-images-arrow"
              aria-label={message(locale, "nightImagesPrevious")}
              onClick={() => move(-1)}
            >
              ‹
            </button>
          ) : null}
          <img src={image.src} alt={altOf(locale, image)} />
          {images.length > 1 ? (
            <button
              type="button"
              className="night-images-arrow"
              aria-label={message(locale, "nightImagesNext")}
              onClick={() => move(1)}
            >
              ›
            </button>
          ) : null}
        </div>
        {editing ? (
          <div className="night-images-caption-edit">
            <input
              type="text"
              className="night-images-caption"
              value={text}
              maxLength={NIGHT_IMAGE_CAPTION_MAX}
              placeholder={message(locale, "nightImagesCaptionHint")}
              aria-label={message(locale, "nightImagesCaptionHint")}
              data-autofocus
              onChange={(event) => setText(event.target.value)}
            />
            <button
              type="button"
              className="btn-link"
              onClick={() => setEditing(false)}
            >
              {message(locale, "nightImagesCancelAction")}
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                await onCaption(image, text.trim());
                setEditing(false);
              }}
            >
              {message(locale, "nightImagesAddAction")}
            </button>
          </div>
        ) : image.caption ? (
          <p className="night-images-legend">{image.caption}</p>
        ) : null}
      </WebDialog>
      {confirming ? (
        <ConfirmDelete
          locale={locale}
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            setConfirming(false);
            await onDelete(image);
            if (images.length <= 1) onClose();
            else setIndex((current) => Math.max(0, current - 1));
          }}
        />
      ) : null}
    </>
  );
}

export function NightImagesCard({
  locale,
  sessionId = null,
  readOnly = false,
  draft = null,
  onDraftChange = null,
  env,
}) {
  const deferred = draft !== null;
  const [remote, setRemote] = useState([]);
  const [limits, setLimits] = useState({ ...NIGHT_IMAGE_LIMITS_FALLBACK });
  const [loaded, setLoaded] = useState(deferred);
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState(null);
  const [error, setError] = useState("");
  const input = useRef(null);
  const [firstFile, setFirstFile] = useState(null);

  useEffect(() => {
    if (deferred || !sessionId) return undefined;
    let live = true;
    listNightImages(sessionId, env)
      .then((result) => {
        if (!live) return;
        setRemote(result.images);
        setLimits(result.limits);
        setLoaded(true);
      })
      .catch(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, [deferred, sessionId, env]);

  const images = deferred
    ? draft.map((item) => ({
        id: item.key,
        kind: item.kind,
        caption: item.caption || null,
        src: item.previewUrl,
        thumb: item.previewUrl,
      }))
    : remote.map((item) => ({
        id: item.id,
        kind: item.kind,
        caption: item.caption || null,
        src: nightImageFileUrl(sessionId, item.id),
        thumb: nightImageThumbnailUrl(sessionId, item.id),
      }));

  const add = useCallback(
    async ({ file, kind, caption }) => {
      if (deferred) {
        onDraftChange([
          ...draft,
          {
            key: newNightImageClientId(),
            file,
            kind,
            caption,
            takenAt: new Date().toISOString(),
            previewUrl: URL.createObjectURL(file),
          },
        ]);
        return;
      }
      const result = await uploadNightImage(
        sessionId,
        file,
        { kind, caption, takenAt: new Date().toISOString() },
        env,
      );
      setRemote((current) => [...current, result.image]);
    },
    [deferred, draft, onDraftChange, sessionId, env],
  );

  const caption = async (image, text) => {
    setError("");
    try {
      if (deferred) {
        onDraftChange(
          draft.map((item) =>
            item.key === image.id ? { ...item, caption: text } : item,
          ),
        );
        return;
      }
      const changed = await changeNightImage(
        sessionId,
        image.id,
        { caption: text || null },
        env,
      );
      setRemote((current) =>
        current.map((item) => (item.id === image.id ? changed : item)),
      );
    } catch (failure) {
      setError(refusalSentence(locale, failure));
    }
  };

  const remove = async (image) => {
    setError("");
    try {
      if (deferred) {
        const gone = draft.find((item) => item.key === image.id);
        if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
        onDraftChange(draft.filter((item) => item.key !== image.id));
        return;
      }
      await deleteNightImage(sessionId, image.id, env);
      setRemote((current) => current.filter((item) => item.id !== image.id));
    } catch (failure) {
      setError(refusalSentence(locale, failure));
    }
  };

  if (!loaded) return null;
  const full = images.length >= limits.maxPerNight;
  const canEdit = !readOnly;
  const countText = `${images.length} / ${limits.maxPerNight}`;

  return (
    <section
      className="night-card night-images-card"
      aria-labelledby="night-images-title"
      data-night-images
    >
      <div className="night-section-head">
        <h2 id="night-images-title">
          {message(
            locale,
            sketchModeEnabled()
              ? "nightImagesSectionTitle"
              : "nightImagesSectionTitlePhotos",
          )}
        </h2>
        {images.length ? (
          <span
            className="night-images-count"
            aria-label={say(locale, nightImageCountKey(locale, images.length), {
              count: images.length,
            })}
          >
            {countText}
          </span>
        ) : null}
      </div>
      {images.length ? (
        <ul className="night-images-strip">
          {images.map((image, index) => (
            <li key={image.id}>
              <button
                type="button"
                className="night-images-thumb"
                aria-label={altOf(locale, image)}
                onClick={() => setViewing(index)}
              >
                <img src={image.thumb} alt="" loading="lazy" />
              </button>
              <span className="night-images-thumb-caption">
                {image.caption || message(locale, kindLabelKey(image.kind))}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <h3 className="night-images-interest">
            {message(locale, "nightImagesInterestTitle")}
          </h3>
          <p className="night-card-line">
            {message(
              locale,
              sketchModeEnabled()
                ? "nightImagesInterestBody"
                : "nightImagesInterestBodyPhotos",
            )}
          </p>
          {canEdit ? (
            <div
              className="night-images-drop"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const dropped = event.dataTransfer?.files?.[0];
                if (dropped) {
                  setFirstFile(dropped);
                  setAdding(true);
                }
              }}
            >
              <p>{message(locale, "nightImagesDropHere")}</p>
              <p className="night-images-small">
                {say(locale, "nightImagesDropLimits", {
                  count: limits.maxPerNight,
                  megabytes: Math.round(limits.maxBytes / (1024 * 1024)),
                })}
              </p>
            </div>
          ) : null}
        </>
      )}
      {canEdit && !full ? (
        <button
          type="button"
          className="btn-secondary"
          ref={input}
          onClick={() => {
            setFirstFile(null);
            setAdding(true);
          }}
        >
          {message(
            locale,
            images.length ? "nightImagesAddTitle" : "nightImagesChooseImage",
          )}
        </button>
      ) : null}
      {full && canEdit ? (
        <p className="night-card-line">
          {say(locale, "nightImagesRefusalNightFull", {
            count: limits.maxPerNight,
          })}
        </p>
      ) : null}
      <p className="night-images-small">
        {message(locale, "nightImagesPrivacyLine")}
      </p>
      {deferred && images.length ? (
        <p className="night-images-small" data-night-images-waiting>
          {message(locale, "nightImagesDraftNote")}
        </p>
      ) : null}
      {error ? (
        <p className="debrief-error" role="alert">
          {error}
        </p>
      ) : null}
      {adding ? (
        <AddDialog
          key={firstFile ? "dropped" : "chosen"}
          locale={locale}
          limits={limits}
          count={images.length}
          initialFile={firstFile}
          onAdd={add}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {viewing !== null && images.length ? (
        <Viewer
          locale={locale}
          images={images}
          start={viewing}
          canEdit={canEdit}
          onCaption={caption}
          onDelete={remove}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </section>
  );
}
