"use client";

import { useState } from "react";
import { message } from "portal/i18n.js";
import { redoEntries } from "./night-digest.js";
import { fill } from "./journal-list-view.js";
import { requestJson, responseData } from "./portal-fetch.js";

/**
 * JOURNAL-COMPLET-CODE-04 (A2): the lines « IC 1805 · à refaire : raison » of a
 * night, each with « Plus à refaire » (a tertiary link) that retires the mark by
 * hand (`PUT /v1/sessions/{id}/redo`). A retired line turns into a sentence
 * with « Annuler », which puts the mark back with its reason. Nothing else of
 * the night is touched. `readOnly` shows the lines without the action.
 * `onChange(targetId, redo)` lets the page keep its own copy of the targets.
 */
export function RedoLines({
  sessionId,
  targets = [],
  locale = "en",
  readOnly = false,
  lineClassName = "session-redo-line",
  onChange = null,
}) {
  const [retired, setRetired] = useState({});
  const [busy, setBusy] = useState(null);
  const [failed, setFailed] = useState(false);
  const entries = redoEntries(targets, locale);
  const canWrite = Boolean(sessionId) && !readOnly;
  async function put(entry, redo) {
    setBusy(entry.targetId);
    setFailed(false);
    try {
      await responseData(
        await requestJson(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/redo`,
          {
            method: "PUT",
            body: {
              targetId: entry.targetId,
              redo,
              ...(redo && entry.reason ? { redoReason: entry.reason } : {}),
            },
          },
        ),
        message(locale, "redoFailed"),
      );
      setRetired((current) => ({ ...current, [entry.targetId]: !redo }));
      onChange?.(entry.targetId, redo);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }
  const lines = [];
  for (const entry of entries) {
    lines.push({ entry, retired: retired[entry.targetId] === true });
  }
  // A mark retired by hand leaves `targets` only when the page refreshes its
  // copy: the line stays as the sentence with « Annuler ».
  return (
    <>
      {lines.map(({ entry, retired: gone }) => (
        <p
          className={`${lineClassName} redo-line${gone ? " is-retired" : ""}`}
          key={entry.targetId ?? entry.line}
          data-testid={gone ? "redo-retired" : "redo-line"}
        >
          {gone ? (
            <span>
              {fill(message(locale, "redoRetired"), { target: entry.label })}
            </span>
          ) : (
            // The name of the target in bold, the reason under it.
            <span className="redo-line-text">
              <b className="redo-line-name">{entry.label}</b>
              {entry.reason ? (
                <span className="redo-line-reason">{entry.reason}</span>
              ) : null}
            </span>
          )}
          {canWrite && entry.targetId ? (
            <button
              type="button"
              className="btn-link redo-line-action"
              data-testid={gone ? "redo-undo" : "redo-retire"}
              disabled={busy === entry.targetId}
              onClick={() => put(entry, gone)}
            >
              {message(locale, gone ? "redoUndo" : "redoRetire")}
            </button>
          ) : null}
        </p>
      ))}
      {failed ? (
        <p className="redo-line-failed" role="alert">
          {message(locale, "redoFailed")}
        </p>
      ) : null}
    </>
  );
}
