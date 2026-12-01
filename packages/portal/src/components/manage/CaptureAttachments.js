"use client";

import { WebConfirmDialog } from "../dialog/WebDialog.js";
import { InfoLine } from "../dialog/InfoButton.js";
import { attachmentPath } from "./captures-client.js";
import { dimensions, fileKind, fileSize } from "./captures-format.js";

/**
 * The files attached to a capture on its owner's detail: one zone
 * « Fichier linéaire » per file, under « Fichier ». A
 * file to download, never an image: no thumbnail, no visibility, never the
 * main image. The zone has no primary: « Télécharger (TIFF, 19 Mo) » is its
 * secondary, « Supprimer ce fichier » a tertiary in the destructive tint
 * of the button rules; one line + ⓘ says what the file is.
 */

const DownloadIcon = () => (
  <svg
    aria-hidden="true"
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" />
  </svg>
);

/** « TIFF 16 bits », or the kind alone when the depth is unknown. */
export function attachmentKind(attachment, copy) {
  const kind = fileKind(attachment.originalName);
  return kind && attachment.bitDepth
    ? copy.linearKind(kind, attachment.bitDepth)
    : kind;
}

export function LinearFileZone({
  capture,
  attachment,
  copy,
  locale,
  busy,
  readOnly = false,
  onDelete,
}) {
  const size = fileSize(attachment.byteSize, locale);
  const facts = [
    attachment.originalName,
    attachmentKind(attachment, copy),
    size,
    dimensions(attachment.width, attachment.height, locale),
  ].filter(Boolean);
  return (
    <section
      className="capture-zone capture-file-zone capture-linear-zone"
      aria-label={copy.linearZone}
    >
      <div className="capture-zone-head">
        <div>
          <h3 className="capture-zone-title">{copy.linearZone}</h3>
          <p className="capture-zone-value">{facts.join(" · ")}</p>
        </div>
        <div className="capture-zone-actions">
          {readOnly ? null : (
            <button
              type="button"
              className="btn-tertiary is-destructive"
              disabled={busy}
              onClick={() => onDelete(attachment)}
            >
              {copy.deleteAttachment}
            </button>
          )}
          <a
            className="btn-secondary capture-download"
            href={attachmentPath(capture.id, attachment.id)}
            download={attachment.originalName}
          >
            <DownloadIcon />
            {copy.downloadLinear(fileKind(attachment.originalName), size)}
          </a>
        </div>
      </div>
      <InfoLine
        locale={locale}
        className="capture-zone-line"
        text={copy.linearLine}
        title={copy.linearZone}
        body={copy.linearInfo}
      />
    </section>
  );
}

/** What « Supprimer ce fichier ? » says: the file, and what is freed. */
export function DeleteAttachmentDialogBody({ attachment, copy, locale }) {
  const size = fileSize(attachment.byteSize, locale);
  return (
    <div className="capture-dialog-body">
      <p>{copy.deleteAttachmentBody(attachment.originalName, size)}</p>
      <p>{copy.deleteAttachmentKeeps(size)}</p>
    </div>
  );
}

/** « Supprimer ce fichier ? »: the primary in the red tint. */
export function DeleteAttachmentDialog({
  attachment,
  copy,
  locale,
  busy,
  onCancel,
  onConfirm,
}) {
  return (
    <WebConfirmDialog
      title={copy.deleteAttachmentTitle}
      cancelLabel={copy.cancel}
      closeLabel={copy.close}
      confirmLabel={copy.deleteAttachment}
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
      tone="danger"
    >
      <DeleteAttachmentDialogBody
        attachment={attachment}
        copy={copy}
        locale={locale}
      />
    </WebConfirmDialog>
  );
}
