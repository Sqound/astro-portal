"use client";

import { useEffect, useRef, useState } from "react";
import { WebDialog } from "portal/components/dialog/WebDialog.js";
import {
  COMPOSITE_COLOURS,
  COMPOSITE_GRIDS,
  COMPOSITE_MARK,
  COMPOSITE_SIZES,
  compositeLayout,
  estimatedCompositeBytes,
} from "../../captures/composite-layout.js";
import { captureMediaPath } from "./captures-client.js";
import { dimensions, fileSize } from "./captures-format.js";
import { compositeCaption, storageLine } from "./captures-list.js";
import { managePath } from "./manage-copy.js";

/**
 * « Composer une planche »: the sheet opened from the selection of the
 * list. The settings (grid, caption, title, size, format) and a preview
 * the browser draws small from the thumbnails, with the geometry of the
 * file (`composite-layout.js`); « Générer » asks the server for the file
 * (`POST /api/v1/manage/captures/composite`), PNG, TIFF or both — two
 * requests, two download buttons, never an archive. Then two ways out:
 * « Télécharger … » (the file stays in the browser, nothing on the server)
 * or « Garder comme une capture » (the server makes the PNG again and keeps
 * it in the space, the estimate said before). Not on the phone application
 * (PARITE: a file of tens of megabytes is shared from a computer).
 */

export const COMPOSITE_FORMAT_CHOICES = Object.freeze(["png", "tiff", "both"]);

/** The formats a choice asks for, PNG first. */
export const formatsOf = (choice) =>
  choice === "both" ? ["png", "tiff"] : [choice === "tiff" ? "tiff" : "png"];

export const DEFAULT_COMPOSITE_SETTINGS = Object.freeze({
  grid: "auto",
  caption: "both",
  title: "",
  size: "screen",
  format: "png",
});

/** « 4 096 px », grouped as the page writes numbers. */
const pixels = (value, locale) =>
  `${new Intl.NumberFormat(locale).format(value).replace(/[  ]/g, " ")} px`;

/**
 * What the sheet says before anything is made: the layout of the file, the
 * estimated size of each format and of what « Garder » adds to the space,
 * and whether the space has room for it (`room`: `false` only for a space
 * with a quota that the estimate exceeds).
 */
export function compositeSheetModel({
  captures,
  settings,
  storage,
  locale,
  copy,
}) {
  const layout = compositeLayout({
    count: captures.length,
    grid: settings.grid,
    caption: settings.caption,
    title: settings.title.trim(),
    width: COMPOSITE_SIZES[settings.size],
  });
  const formats = formatsOf(settings.format);
  const estimates = Object.fromEntries(
    formats.map((format) => [format, estimatedCompositeBytes(layout, format)]),
  );
  const total = formats.reduce((sum, format) => sum + estimates[format], 0);
  const kept = estimatedCompositeBytes(layout, "png");
  const line = storageLine(storage);
  const left =
    line && Number.isFinite(line.left)
      ? line.left
      : line?.kind === "count" && Number.isFinite(line.quota)
        ? Math.max(0, line.quota - line.used)
        : null;
  const countFull =
    line?.kind === "count" && Number(line.count) >= Number(line.limit);
  return {
    layout,
    formats,
    estimates,
    estimateText: copy.compositeEstimate(fileSize(total, locale)),
    keptText: fileSize(kept, locale),
    room: !countFull && (left === null || kept <= left),
    previewLine: copy.compositePreview(
      captures.length,
      layout.columns,
      layout.rows,
    ),
  };
}

/** The name a download is saved under: the server's, else a plain one. */
export function fileNameOf(disposition, fallback) {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition || "")?.[1];
  if (encoded)
    try {
      return decodeURIComponent(encoded);
    } catch {
      // The plain name below.
    }
  return /filename="([^"]+)"/i.exec(disposition || "")?.[1] || fallback;
}

/** The words of a refusal of the server. */
export function compositeFailureWords(code, copy, { keep = false } = {}) {
  if (code === "composite_busy") return copy.compositeBusy;
  if (code === "composite_timed_out") return copy.compositeTimedOut;
  if (code === "storage_quota_reached" || code === "capture_limit_reached")
    return copy.compositeKeepNoRoom;
  return keep ? copy.compositeKeepFailed : copy.compositeFailed;
}

/** One segmented choice of the sheet. */
function Choice({ label, value, options, onChange, disabled }) {
  return (
    <fieldset className="composite-choice" disabled={disabled}>
      <legend>{label}</legend>
      <div className="composite-segments" role="radiogroup" aria-label={label}>
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={value === key}
            className={value === key ? "is-active" : ""}
            onClick={() => onChange(key)}
          >
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The preview: the composite drawn small on a canvas from the thumbnails,
 * at the file's proportions — the same cells, captions, title and mark.
 */
function CompositePreview({ captures, layout, settings, copy, dimmed }) {
  const canvas = useRef(null);
  const title = settings.title.trim();
  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext?.("2d");
    if (!context) return undefined;
    let cancelled = false;
    const scale = node.width / layout.width;
    const draw = (images) => {
      if (cancelled) return;
      context.fillStyle = COMPOSITE_COLOURS.ground;
      context.fillRect(0, 0, node.width, node.height);
      context.textAlign = "center";
      context.textBaseline = "middle";
      const font = (size, bold) =>
        `${bold ? "700 " : ""}${Math.max(1, size * scale)}px "Noto Sans", Helvetica, Arial, sans-serif`;
      if (layout.title && title) {
        context.fillStyle = COMPOSITE_COLOURS.title;
        context.font = font(layout.title.font, true);
        context.fillText(
          title,
          node.width / 2,
          (layout.title.top + layout.title.height / 2) * scale,
          (layout.width - 2 * layout.margin) * scale,
        );
      }
      const cell = layout.cell * scale;
      captures.forEach((capture, index) => {
        const { left, top } = layout.cells[index];
        const x = left * scale;
        const y = top * scale;
        const image = images[index];
        if (image) {
          const side = Math.min(image.naturalWidth, image.naturalHeight);
          context.drawImage(
            image,
            (image.naturalWidth - side) / 2,
            (image.naturalHeight - side) / 2,
            side,
            side,
            x,
            y,
            cell,
            cell,
          );
        }
        if (!layout.caption) return;
        const words = compositeCaption(capture, copy);
        const lines = [
          [words.name, layout.caption.name, COMPOSITE_COLOURS.name, true],
          [
            words.designation,
            layout.caption.designation,
            COMPOSITE_COLOURS.designation,
            false,
          ],
        ];
        for (const [text, box, colour, bold] of lines) {
          if (!text || !box) continue;
          context.fillStyle = colour;
          context.font = font(box.font, bold);
          context.fillText(
            text,
            x + cell / 2,
            (top + layout.cell + box.top + box.height / 2) * scale,
            cell * 0.96,
          );
        }
      });
      context.textAlign = "right";
      context.fillStyle = COMPOSITE_COLOURS.mark;
      context.font = font(layout.mark.height, false);
      context.fillText(
        `✦ ${COMPOSITE_MARK}`,
        layout.mark.right * scale,
        (layout.mark.top + layout.mark.height / 2) * scale,
      );
    };
    const images = captures.map(() => null);
    draw(images);
    captures.forEach((capture, index) => {
      if (typeof Image === "undefined") return;
      const image = new Image();
      image.decoding = "async";
      image.onload = () => {
        images[index] = image;
        draw(images);
      };
      image.src = captureMediaPath(capture.id, {
        turn: capture.orientation,
        thumbnail: Boolean(capture.thumbnail),
        preview: !capture.thumbnail,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [captures, layout, title, copy]);
  // The canvas holds the preview at most 720 px wide: enough for the eye,
  // light for a phone.
  const width = 720;
  const height = Math.round((layout.height * width) / layout.width);
  return (
    <canvas
      ref={canvas}
      className={`composite-preview${dimmed ? " is-dimmed" : ""}`}
      width={width}
      height={height}
      role="img"
      aria-label={copy.compositeOpen}
    />
  );
}

/**
 * The body of the sheet, as a function of its state, without the dialog
 * (`WebDialog` draws nothing on the server): the preview and its line, then
 * the settings while it is being edited, the progress while it is made,
 * what was made once it is ready.
 */
export function CompositeSheetBody({
  captures,
  copy,
  locale,
  model,
  settings,
  phase,
  made = [],
  notice = null,
  kept = null,
  onChange,
  preview = null,
}) {
  const editing = phase === "edit";
  return (
    <div className={`composite-sheet is-${phase}`}>
      <div className="composite-preview-frame">
        {preview}
        <p className="composite-preview-line">{model.previewLine}</p>
      </div>
      <div className="composite-side">
        {editing ? (
          <>
            <Choice
              label={copy.compositeGrid}
              value={settings.grid}
              options={COMPOSITE_GRIDS.map((grid) => [
                grid,
                grid === "auto" ? copy.compositeGridAuto : `${grid} × ${grid}`,
              ])}
              onChange={(grid) => onChange({ grid })}
            />
            <Choice
              label={copy.compositeCaption}
              value={settings.caption}
              options={[
                ["both", copy.compositeCaptionBoth],
                ["name", copy.compositeCaptionName],
                ["none", copy.compositeCaptionNone],
              ]}
              onChange={(caption) => onChange({ caption })}
            />
            <label className="composite-title-field">
              <span>{copy.compositeTitleLabel}</span>
              <input
                type="text"
                value={settings.title}
                maxLength={80}
                onChange={(event) => onChange({ title: event.target.value })}
              />
            </label>
            <Choice
              label={copy.compositeSize}
              value={settings.size}
              options={[
                [
                  "screen",
                  copy.compositeSizeScreen(
                    pixels(COMPOSITE_SIZES.screen, locale),
                  ),
                ],
                [
                  "print",
                  copy.compositeSizePrint(
                    pixels(COMPOSITE_SIZES.print, locale),
                  ),
                ],
              ]}
              onChange={(size) => onChange({ size })}
            />
            <Choice
              label={copy.compositeFormat}
              value={settings.format}
              options={[
                ["png", "PNG"],
                ["tiff", "TIFF"],
                ["both", copy.compositeFormatBoth],
              ]}
              onChange={(format) => onChange({ format })}
            />
            <p className="composite-estimate">{model.estimateText}</p>
            <p className="composite-note">{copy.compositeNote}</p>
          </>
        ) : null}
        {phase === "working" ? (
          <div className="composite-progress" role="status">
            <p className="composite-status">{copy.compositeWorking}</p>
            <span className="composite-progress-bar" aria-hidden="true" />
            <p className="composite-note">{copy.compositeWorkingNote}</p>
          </div>
        ) : null}
        {phase === "ready" ? (
          <div className="composite-ready" role="status">
            <p className="composite-status">
              {copy.compositeReady(
                dimensions(made[0]?.width, made[0]?.height, locale),
                captures.length,
              )}
            </p>
            <p className="composite-note">
              {kept ? copy.compositeKept : copy.compositeNotKept}
            </p>
            {kept ? (
              <a
                className="btn-link"
                href={managePath(locale, "captures", kept.id)}
              >
                {copy.open}
              </a>
            ) : null}
          </div>
        ) : null}
        {notice ? (
          <p className="composite-notice" role="alert">
            {notice}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The actions of the sheet, in the four levels: « Générer » the primary
 * while it is edited; once ready « Télécharger … » the primary (one per
 * format), « Garder comme une capture » and « Modifier la composition » the
 * secondaries; « Annuler » / « Fermer » a link.
 */
export function CompositeSheetActions({
  copy,
  locale,
  model,
  phase,
  made = [],
  keeping = false,
  kept = null,
  onGenerate,
  onKeep,
  onEdit,
  onClose,
}) {
  if (phase === "ready")
    return (
      <>
        <button type="button" className="btn-link" onClick={onClose}>
          {copy.close}
        </button>
        <button type="button" className="btn-secondary" onClick={onEdit}>
          {copy.compositeEdit}
        </button>
        {kept ? null : (
          <button
            type="button"
            className="btn-secondary composite-keep"
            disabled={keeping || !model.room}
            aria-busy={keeping || undefined}
            title={model.room ? undefined : copy.compositeKeepNoRoom}
            onClick={onKeep}
          >
            {copy.compositeKeep(model.keptText)}
          </button>
        )}
        {made.map((file) => (
          <a
            key={file.format}
            className="btn-primary composite-download"
            href={file.url}
            download={file.fileName}
          >
            {copy.compositeDownload(
              file.format === "tiff" ? "TIFF" : "PNG",
              fileSize(file.bytes, locale),
            )}
          </a>
        ))}
      </>
    );
  return (
    <>
      <button type="button" className="btn-link" onClick={onClose}>
        {phase === "working" ? copy.close : copy.cancel}
      </button>
      <button
        type="button"
        className="btn-primary"
        disabled={phase === "working"}
        aria-busy={phase === "working" || undefined}
        onClick={onGenerate}
      >
        {copy.compositeGenerate}
      </button>
    </>
  );
}

/** The answer of the server: the file, or the code of its refusal. */
async function requestComposite(fetcher, { csrf, locale, body, signal }) {
  let response;
  try {
    response = await fetcher(
      `/api/v1/manage/captures/composite?${new URLSearchParams({ locale })}`,
      {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-astro-csrf": csrf },
        body: JSON.stringify(body),
        signal,
      },
    );
  } catch {
    return { ok: false, code: signal?.aborted ? "aborted" : "offline" };
  }
  if (!response.ok) {
    let code = null;
    try {
      code = (await response.json())?.error?.code ?? null;
    } catch {
      code = null;
    }
    return { ok: false, status: response.status, code };
  }
  return { ok: true, response };
}

/** The sheet itself: its dialog, its state and its two requests. */
export function CaptureCompositeSheet({
  captures,
  copy,
  locale,
  storage,
  fetcher,
  csrf,
  onClose,
  onKept,
}) {
  const [settings, setSettings] = useState(DEFAULT_COMPOSITE_SETTINGS);
  const [phase, setPhase] = useState("edit");
  const [made, setMade] = useState([]);
  const [notice, setNotice] = useState(null);
  const [keeping, setKeeping] = useState(false);
  const [kept, setKept] = useState(null);
  const work = useRef(null);
  const model = compositeSheetModel({
    captures,
    settings,
    storage,
    locale,
    copy,
  });
  const body = (extra = {}) => ({
    captureIds: captures.map((capture) => capture.id),
    grid: settings.grid,
    caption: settings.caption,
    title: settings.title.trim(),
    size: settings.size,
    ...extra,
  });
  const forget = (files) => {
    for (const file of files) URL.revokeObjectURL?.(file.url);
  };
  // The files made stay in the browser until the sheet closes.
  const madeRef = useRef(made);
  madeRef.current = made;
  useEffect(
    () => () => {
      work.current?.abort();
      forget(madeRef.current);
    },
    [],
  );

  async function generate() {
    setNotice(null);
    setKept(null);
    forget(made);
    setMade([]);
    setPhase("working");
    const controller = new AbortController();
    work.current = controller;
    const files = [];
    for (const format of formatsOf(settings.format)) {
      const answer = await requestComposite(fetcher, {
        csrf: csrf(),
        locale,
        body: body({ format }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!answer.ok) {
        forget(files);
        setPhase("edit");
        setNotice(compositeFailureWords(answer.code, copy));
        return;
      }
      const blob = await answer.response.blob();
      files.push({
        format,
        url: URL.createObjectURL(blob),
        bytes: blob.size,
        width: Number(answer.response.headers.get("x-composite-width")),
        height: Number(answer.response.headers.get("x-composite-height")),
        fileName: fileNameOf(
          answer.response.headers.get("content-disposition"),
          `${copy.compositeFileStem}.${format === "tiff" ? "tif" : "png"}`,
        ),
      });
    }
    setMade(files);
    setPhase("ready");
  }

  async function keep() {
    setNotice(null);
    setKeeping(true);
    const answer = await requestComposite(fetcher, {
      csrf: csrf(),
      locale,
      body: body({ format: "png", keep: true }),
    });
    setKeeping(false);
    if (!answer.ok) {
      setNotice(compositeFailureWords(answer.code, copy, { keep: true }));
      return;
    }
    const { capture } = await answer.response.json();
    setKept(capture);
    onKept?.(capture);
  }

  const close = () => {
    work.current?.abort();
    onClose();
  };
  return (
    <WebDialog
      className="capture-composite-dialog"
      title={copy.compositeOpen}
      closeLabel={copy.close}
      onClose={close}
      footerClassName="capture-composite-footer"
      footer={
        <>
          <p className="composite-private">{copy.compositePrivate}</p>
          <div className="composite-actions">
            <CompositeSheetActions
              copy={copy}
              locale={locale}
              model={model}
              phase={phase}
              made={made}
              keeping={keeping}
              kept={kept}
              onGenerate={generate}
              onKeep={keep}
              onEdit={() => setPhase("edit")}
              onClose={close}
            />
          </div>
        </>
      }
    >
      <CompositeSheetBody
        captures={captures}
        copy={copy}
        locale={locale}
        model={model}
        settings={settings}
        phase={phase}
        made={made}
        notice={notice}
        kept={kept}
        onChange={(changes) => setSettings((now) => ({ ...now, ...changes }))}
        preview={
          <CompositePreview
            captures={captures}
            layout={model.layout}
            settings={settings}
            copy={copy}
            dimmed={phase === "working"}
          />
        }
      />
    </WebDialog>
  );
}
