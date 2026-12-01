import { message } from "../../i18n.js";
import { RedoLines } from "./RedoLines.js";
import { causeLabel } from "./night-summary-view.js";
import {
  digestIsEmpty,
  digestPausesSentence,
  digestSkySentence,
  nightDigestOfReports,
  quoteNote,
  redoSentences,
} from "./night-digest.js";
import {
  conditionFactSentences,
  conditionsOfReports,
} from "./condition-facts.js";
import { instrumentView } from "./SessionInstrument.js";
import { sessionInstrumentSummary } from "./session-instrument-lines.js";
import {
  deviceLineText,
  reportClock,
  reportText,
} from "./session-page-view.js";

// JOURNAL-COMPLET-CODE-01 (A6): the three
// cards under the figures of the page of a session — « Note de la nuit »,
// « Conditions vécues » and « Ce qui a coincé » —, read from what the page
// already holds (the reports, the pointing devices' lines, the instrument's
// samples, the night's note). A card the night has nothing to say for is not
// drawn. The phone app has its twin.

/** The pointing devices' lines that mean something got stuck. */
const TROUBLE_DEVICE_KINDS = new Set([
  "linkLost",
  "gotoRefused",
  "alignRefused",
  "parkRefused",
  "helpFailed",
  "helpRefused",
  "helpLost",
]);

const INSTRUMENT_CARDS = new Set(["frames", "pointing", "hygrometry"]);

const lower = (text, locale) =>
  locale.startsWith("de") ? text : text.toLocaleLowerCase(locale);

/**
 * The lines of « Conditions vécues »: the sky, the pauses with their causes,
 * and what the smart telescope's hygrometer read (the dew point), as the
 * instrument section says it.
 */
export function nightConditionLines({
  reports = [],
  events = [],
  note = null,
  locale = "en",
  zone = null,
} = {}) {
  const digest = nightDigestOfReports(reports, { note });
  const causes = [
    ...new Set(
      reports
        .filter((report) => report.kind === "pause" && report.cause)
        .map((report) => lower(causeLabel(locale, report.cause), locale)),
    ),
  ];
  const pauses = digestPausesSentence(digest, locale);
  const dew = instrumentView(events, locale, zone)?.cards.find(
    (card) => card.id === "hygrometry",
  );
  return [
    digestSkySentence(digest, locale, zone),
    ...conditionFactSentences(conditionsOfReports(reports), locale),
    pauses
      ? causes.length
        ? `${pauses} (${causes.join(", ")})`
        : pauses
      : null,
    dew ? [dew.label, dew.value, dew.detail].filter(Boolean).join(" · ") : null,
  ].filter(Boolean);
}

/**
 * The lines of « Ce qui a coincé »: the links lost, the pointing refused or
 * given up, the frames rejected and why, the incidents reported.
 */
export function nightTroubleLines({
  reports = [],
  events = [],
  deviceLines = [],
  locale = "en",
  zone = null,
} = {}) {
  const lines = deviceLines
    .filter((line) => TROUBLE_DEVICE_KINDS.has(line.kind))
    .map((line) => deviceLineText(line, locale, zone));
  const instrument = instrumentView(events, locale, zone);
  const rejected = sessionInstrumentSummary(events)?.frames?.rejected ?? 0;
  for (const card of instrument?.cards ?? []) {
    if (!INSTRUMENT_CARDS.has(card.id) || card.id === "hygrometry") continue;
    // The frames card is a trouble only when some were rejected.
    if (card.id === "frames" && !(rejected > 0)) continue;
    lines.push([card.value, card.detail].filter(Boolean).join(" · "));
  }
  for (const report of reports) {
    if (
      report.kind === "incident" ||
      report.kind === "guidingTimeout" ||
      report.kind === "guidingSpikes"
    ) {
      const text =
        report.kind === "incident"
          ? [message(locale, "sessionPageEventKindIncident"), report.text]
              .filter(Boolean)
              .join(" · ")
          : reportText(report, locale, zone);
      if (text) lines.push(`${reportClock(report, zone)} · ${text}`);
    }
  }
  return lines;
}

/**
 * The cards. `note` is the night's own note; `onEditNote` (when the person may
 * write the night) adds « Modifier la note », which opens the field of the
 * notes; `onDetail` is « Voir le détail » under « Ce qui a coincé ».
 */
export function SessionNightCards({
  locale = "en",
  reports = [],
  events = [],
  deviceLines = [],
  note = null,
  zone = null,
  onEditNote = null,
  onDetail = null,
  redoTargets = [],
  sessionId = null,
  onRedoChange = null,
}) {
  const redo = redoSentences(redoTargets, locale);
  const digest = nightDigestOfReports(reports, { note });
  const quoted = digest.note;
  const conditions = nightConditionLines({
    reports,
    events,
    note,
    locale,
    zone,
  });
  const trouble = nightTroubleLines({
    reports,
    events,
    deviceLines,
    locale,
    zone,
  });
  if (!quoted && !conditions.length && !trouble.length && !redo.length)
    return null;
  return (
    <div className="session-night-cards" data-testid="session-night-cards">
      {quoted ? (
        <section
          className="night-card session-night-card"
          data-testid="session-note-card"
        >
          <h2>{message(locale, "nightCardNoteTitle")}</h2>
          <p className="session-night-note" data-testid="session-notes">
            {quoteNote(quoted, locale)}
          </p>
          {onEditNote ? (
            <div className="night-card-actions">
              <button
                type="button"
                className="btn-link"
                data-testid="session-note-edit"
                onClick={onEditNote}
              >
                {message(locale, "nightCardNoteEdit")}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
      {conditions.length ? (
        <section
          className="night-card session-night-card"
          data-testid="session-conditions-card"
        >
          <h2>{message(locale, "nightCardConditionsTitle")}</h2>
          {conditions.map((line) => (
            <p className="session-night-line" key={line}>
              {line}
            </p>
          ))}
        </section>
      ) : null}
      {redo.length ? (
        <section
          className="night-card session-night-card"
          data-testid="session-redo-card"
        >
          <h2>{message(locale, "redoMark")}</h2>
          <RedoLines
            sessionId={sessionId}
            targets={redoTargets}
            locale={locale}
            readOnly={!sessionId || !onRedoChange}
            onChange={onRedoChange}
          />
          {/* A3: the suggestions of the planner put these targets first. */}
          <div className="night-card-actions">
            <a
              className="btn-link"
              data-testid="session-redo-plan-link"
              href={`/${locale}/planner`}
            >
              {message(locale, "redoSeePlan")}
            </a>
          </div>
        </section>
      ) : null}
      {trouble.length ? (
        <section
          className="night-card session-night-card"
          data-testid="session-trouble-card"
        >
          <h2>{message(locale, "nightCardTroubleTitle")}</h2>
          {trouble.slice(0, 4).map((line) => (
            <p className="session-night-line" key={line}>
              {line}
            </p>
          ))}
          {onDetail ? (
            <div className="night-card-actions">
              <button
                type="button"
                className="btn-link"
                data-testid="session-trouble-detail"
                onClick={onDetail}
              >
                {message(locale, "nightCardTroubleDetail")}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export { digestIsEmpty };
