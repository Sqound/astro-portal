"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { message } from "portal/i18n.js";
import { WebDialog } from "../dialog/WebDialog.js";
import { eveningShort, fill } from "./journal-list-view.js";
import {
  COMPARE_GROUPS,
  compareRows,
  nightFiguresOf,
} from "./night-compare.js";
import { requestJson, responseData } from "./portal-fetch.js";

/**
 * JOURNAL-COMPLET-CODE-04 (C2): « Comparer deux nuits » on the Journal. A
 * tertiary link above the list turns the cards into choices (a box on each
 * night the person may compare: the finished ones, with a session); two are
 * chosen, then « Comparer ces deux nuits » (the primary of the bar) opens the
 * table of their figures — the time used, the frames kept, the median FWHM, the
 * sky background, the guiding RMS, the sky said, the seeing, the transparency —
 * read from the two sessions' own page (`GET /v1/sessions/{id}`). A figure a
 * night does not hold is « — ». Nothing is written.
 */
const CompareContext = createContext(null);

export function JournalCompareProvider({
  lines = [],
  locale = "en",
  children,
}) {
  const [selecting, setSelecting] = useState(false);
  const [chosen, setChosen] = useState([]);
  const [opened, setOpened] = useState(false);
  const toggle = (sessionId) =>
    setChosen((current) =>
      current.includes(sessionId)
        ? current.filter((id) => id !== sessionId)
        : // A third choice replaces the first one.
          [...current, sessionId].slice(-2),
    );
  const value = {
    lines,
    locale,
    selecting,
    chosen,
    toggle,
    start: () => setSelecting(true),
    stop: () => {
      setSelecting(false);
      setChosen([]);
    },
    open: () => setOpened(true),
    close: () => setOpened(false),
  };
  return (
    <CompareContext.Provider value={value}>
      <CompareBar />
      {children}
      {opened ? <CompareDialog /> : null}
    </CompareContext.Provider>
  );
}

function useCompare() {
  return useContext(CompareContext);
}

/** The tertiary link above the list, then the bar while choosing. */
function CompareBar() {
  const compare = useCompare();
  const { locale } = compare;
  if (compare.lines.length < 2) return null;
  if (!compare.selecting)
    return (
      <div className="journal-compare-entry">
        <button
          type="button"
          className="btn-link"
          data-testid="journal-compare-start"
          onClick={compare.start}
        >
          {message(locale, "compareAction")}
        </button>
      </div>
    );
  return (
    <div
      className="journal-compare-bar"
      data-testid="journal-compare-bar"
      role="group"
      aria-label={message(locale, "compareAction")}
    >
      <p className="journal-compare-hint">
        {message(locale, "compareHint")}{" "}
        <span data-testid="journal-compare-count">
          {fill(message(locale, "compareChosen"), {
            count: compare.chosen.length,
          })}
        </span>
      </p>
      <button
        type="button"
        className="btn-primary"
        data-testid="journal-compare-show"
        disabled={compare.chosen.length !== 2}
        onClick={compare.open}
      >
        {message(locale, "compareShow")}
      </button>
      <button
        type="button"
        className="btn-link"
        data-testid="journal-compare-cancel"
        onClick={compare.stop}
      >
        {message(locale, "nightPageCancel")}
      </button>
    </div>
  );
}

/** The box at the head of a card, drawn only while choosing. */
export function CompareCheck({ sessionId }) {
  const compare = useCompare();
  if (!compare?.selecting) return null;
  if (!compare.lines.some((line) => line.sessionId === sessionId)) return null;
  const on = compare.chosen.includes(sessionId);
  // A toggle: the secondary look when chosen, a tertiary otherwise.
  return (
    <button
      type="button"
      className={`${on ? "btn-secondary" : "btn-tertiary"} journal-compare-choice`}
      data-testid={`journal-compare-choice-${sessionId}`}
      aria-pressed={on}
      onClick={() => compare.toggle(sessionId)}
    >
      {on ? "✓ " : ""}
      {message(compare.locale, on ? "compareChosenCard" : "compareChoose")}
    </button>
  );
}

function CompareDialog() {
  const compare = useCompare();
  const { locale } = compare;
  const [state, setState] = useState({ status: "loading", nights: null });
  useEffect(() => {
    let current = true;
    const lines = compare.chosen
      .map((id) => compare.lines.find((line) => line.sessionId === id))
      .filter(Boolean)
      .sort((a, b) => String(a.eveningDate).localeCompare(b.eveningDate));
    Promise.all(
      lines.map(async (line) =>
        nightFiguresOf(
          line,
          await responseData(
            await requestJson(
              `/api/v1/sessions/${encodeURIComponent(line.sessionId)}`,
            ),
            message(locale, "compareFailed"),
          ),
        ),
      ),
    )
      .then((nights) => current && setState({ status: "ready", nights }))
      .catch(() => current && setState({ status: "failed", nights: null }));
    return () => {
      current = false;
    };
    // The two nights are chosen once the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [left, right] = state.nights ?? [];
  return (
    <WebDialog
      className="journal-compare-dialog"
      bodyClassName="journal-compare-body"
      title={message(locale, "compareTitle")}
      closeLabel={message(locale, "infoClose")}
      onClose={compare.close}
      closeOnBackdrop
    >
      <div data-testid="journal-compare-dialog">
        {state.status === "loading" ? (
          <p role="status">{message(locale, "compareLoading")}</p>
        ) : state.status === "failed" ? (
          <p role="alert">{message(locale, "compareFailed")}</p>
        ) : (
          <CompareTable left={left} right={right} locale={locale} />
        )}
      </div>
    </WebDialog>
  );
}

/**
 * The table itself (drawn from two `nightFiguresOf`): three groups, the unit
 * written once in grey in the label, the figures aligned to the right, and on
 * each row the better figure in bold with a ★ (the sign and the weight say it,
 * never the colour). No ★ for « Ciel », the wind, the dew, an equal figure or
 * a missing one.
 */
export function CompareTable({ left, right, locale = "en" }) {
  const rows = compareRows(left, right, locale);
  const best = message(locale, "compareBestSpoken");
  const cell = (row, side) => (
    <td
      className={`is-figure${row.best === side ? " is-best" : ""}`}
      data-best={row.best === side ? "true" : undefined}
    >
      {row.best === side ? <span aria-hidden="true">★ </span> : null}
      {row[side]}
      {row.best === side ? (
        <span className="visually-hidden">, {best}</span>
      ) : null}
    </td>
  );
  return (
    <>
      <table className="journal-compare-table">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">
                {message(locale, "compareTitle")}
              </span>
            </th>
            <th scope="col" className="is-figure">
              {eveningShort(left.eveningDate, locale)}
            </th>
            <th scope="col" className="is-figure">
              {eveningShort(right.eveningDate, locale)}
            </th>
          </tr>
        </thead>
        {COMPARE_GROUPS.map((group) => {
          const inGroup = rows.filter((row) => row.group === group.key);
          if (!inGroup.length) return null;
          return (
            <tbody key={group.key} data-group={group.key}>
              <tr className="journal-compare-group">
                <th scope="colgroup" colSpan={3}>
                  {message(locale, group.label)}
                </th>
              </tr>
              {inGroup.map((row) => (
                <tr key={row.key} data-row={row.key}>
                  <th scope="row">
                    {row.label}
                    {row.unit ? (
                      <span className="journal-compare-unit"> {row.unit}</span>
                    ) : null}
                  </th>
                  {cell(row, "left")}
                  {cell(row, "right")}
                </tr>
              ))}
            </tbody>
          );
        })}
      </table>
      <p className="journal-compare-footnote">
        <span data-testid="journal-compare-best-note">
          {message(locale, "compareBestNote")}
        </span>{" "}
        {message(locale, "compareFootnote")}
      </p>
    </>
  );
}
