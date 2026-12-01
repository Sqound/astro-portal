"use client";

import { message } from "portal/i18n.js";
import { WebDialog } from "../dialog/WebDialog.js";

/**
 * JOURNAL-COMPLET-CODE-03 (C1): « Exporter cette nuit », the sheet of choice:
 * the notebook as text, the printable notebook (the browser saves it as a
 * PDF) and the frames one by one as a CSV. The three choices are secondary
 * buttons, one per line, with the file kind on the right; « Annuler » is a
 * link. Made in the browser: nothing leaves it.
 */
export function SessionExportDialog({
  locale,
  hasFrames = true,
  onChoose,
  onCancel,
}) {
  const options = [
    ["text", "exportOptionText", ".txt", true],
    ["pdf", "exportOptionPdf", ".pdf", true],
    ["csv", "exportOptionCsv", ".csv", hasFrames],
  ];
  return (
    <WebDialog
      className="session-export-dialog"
      bodyClassName="session-export-body"
      closeLabel={message(locale, "nightPageCancel")}
      title={message(locale, "exportAction")}
      onClose={onCancel}
      footer={
        <button type="button" className="btn-link" onClick={onCancel}>
          {message(locale, "nightPageCancel")}
        </button>
      }
    >
      <ul className="session-export-options">
        {options.map(([kind, key, extension, enabled]) => (
          <li key={kind}>
            <button
              type="button"
              className="btn-secondary session-export-option"
              data-export={kind}
              disabled={!enabled}
              onClick={() => onChoose(kind)}
            >
              <span>{message(locale, key)}</span>
              <span className="session-export-extension">{extension}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="session-export-hint">
        {message(locale, "exportBrowserHint")}
      </p>
      <p className="session-export-hint">
        {message(locale, "exportPrintHint")}
      </p>
      <p className="session-export-hint">{message(locale, "exportCsvHint")}</p>
    </WebDialog>
  );
}
