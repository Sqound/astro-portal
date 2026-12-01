import { message } from "portal/i18n.js";
import {
  nightImageCountKey,
  nightImageCountOfLine,
} from "portal/night-images/night-images-client.js";
import { ImageOrPictogram } from "../ObjectPictogram.js";
import { JournalOutcomeChip } from "./JournalOutcomeChip.js";
import { JournalSessionMenu } from "./JournalSessionMenu.js";
import { CompareCheck } from "./JournalCompare.js";
import { RedoLines } from "./RedoLines.js";
import { JournalQuality } from "./JournalQuality.js";
import { JournalTargetRows } from "./JournalTargetRows.js";
import { digestLine, quoteNote, redoSentences } from "./night-digest.js";
import {
  cardHeading,
  eveningText,
  fill,
  journalLineHref,
  pictogramTargetOf,
  promiseText,
  targetThumbnailSrc,
  totalBlock,
  hoursZoneOf,
  visibleTargets,
} from "./journal-list-view.js";

/**
 * A session of the Journal, in the form of the old journal's card (boards
 * `JournalSessionsWeb` state 1, `JournalSessionsWebMore`): the evening in small
 * gold capitals, the place and the instrument, the outcome — and « Mesurée par
 * Astro Sync », « importée », the multi-night plan's name when it has one —,
 * the total on the right; then « Qualité des captures » when Astro Sync
 * measured, the targets with their thumbnails, and « Voir la session ».
 *
 * A night **to debrief** shows the promise (dashed thumbnails, what was
 * planned) and « Débriefer cette session »; both it and « Voir la session » lead
 * to the page of the session (or, for a plan carried out without the
 * application, to the debriefing of the plan, which makes the session). A
 * session not carried out keeps its reason under its total. A night of a
 * private server's catalogue (`readOnly`) has a page that only reads
 * (« Voir la session »).
 *
 * Buttons: « Voir la session » the
 * secondary of the card (a card has no primary), « Débriefer cette session »
 * the secondary too, in the blue of the badge « À débriefer » (one blue « Débriefer » on every surface), « Voir la fiche de … »
 * links. The ⋯ at the top right opens the menu of the session:
 * « Voir la session », « Débriefer cette session », then « Supprimer la
 * session ».
 */
export function JournalSessionCard({
  item,
  curves = null,
  slots = null,
  pictures = null,
  planLine = "",
  digest = null,
  locale = "en",
}) {
  const promise = item.state === "to_debrief";
  const total = totalBlock(item, locale);
  // The small mark of the photos and sketches of the night, never a thumbnail.
  const imageCount = nightImageCountOfLine(item);
  const href = journalLineHref(locale, item);
  // A session the person named is called by its name.
  const heading = cardHeading(item, locale);
  // JOURNAL-COMPLET-CODE-01 (A5): what the night lived, in a line, and its
  // note quoted — nothing for a night that has nothing to say.
  const lived = promise ? null : digestLine(digest, locale, hoursZoneOf(item));
  const quoted = promise ? null : (digest?.note ?? null);
  // « À refaire »: the targets the debriefing marked, with their reason.
  const redo = promise ? [] : redoSentences(item.targets, locale);
  return (
    <article
      className={`session-card journal-session is-${item.state}`}
      data-state={item.state}
      data-session={item.sessionId ?? ""}
      data-plan={item.planId ?? ""}
    >
      <div className="session-card-heading">
        <div>
          <CompareCheck sessionId={item.sessionId} />
          <p className="eyebrow">{eveningText(item.eveningDate, locale)}</p>
          {planLine ? (
            <p className="journal-session-plan-line">{planLine}</p>
          ) : null}
          {heading.title ? (
            <h2
              className={`journal-session-place${heading.named ? " journal-session-title" : ""}`}
            >
              {heading.title}
            </h2>
          ) : null}
          {heading.line ? (
            <p className="journal-session-place-line">{heading.line}</p>
          ) : null}
          <div className="journal-session-chips">
            <JournalOutcomeChip
              state={item.state}
              locale={locale}
              guidedEvening={item.guidedEvening === true}
            />
            {item.origin === "import" && (
              <span className="journal-badge is-import">
                {message(locale, "journalOriginImported")}
              </span>
            )}
            {item.measured && (
              <span className="journal-badge is-measured">
                {message(locale, "sessionMeasuredBadge")}
              </span>
            )}
            {item.projectName && (
              <span className="journal-badge is-plan">
                {fill(message(locale, "journalMultiNightLabel"), {
                  plan: item.projectName,
                })}
              </span>
            )}
          </div>
        </div>
        <div className="session-card-side">
          {imageCount ? (
            <span
              className="journal-image-mark"
              data-image-count={imageCount}
              role="img"
              aria-label={fill(
                message(locale, nightImageCountKey(locale, imageCount)),
                { count: imageCount },
              )}
            >
              <svg
                className="journal-image-mark-icon"
                viewBox="0 0 16 16"
                width="14"
                height="14"
                aria-hidden="true"
                focusable="false"
              >
                <rect
                  x="1.5"
                  y="2.5"
                  width="13"
                  height="11"
                  rx="1.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.3"
                />
                <circle cx="5.5" cy="6" r="1.2" fill="currentColor" />
                <path
                  d="M2.5 12.5l3.5-3.5 2.5 2.5 2-2 3 3"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinejoin="round"
                />
              </svg>
              <span aria-hidden="true">{imageCount}</span>
            </span>
          ) : null}
          <div className="session-totals">
            <strong>{total.figure}</strong>
            {total.line ? <span>{total.line}</span> : null}
          </div>
          <JournalSessionMenu item={item} href={href} locale={locale} />
        </div>
      </div>
      {promise ? (
        <div className="journal-promise">
          <span className="journal-promise-thumbs" aria-hidden="true">
            {visibleTargets(item)
              .slice(0, 3)
              .map((target) => (
                <ImageOrPictogram
                  key={target.targetId}
                  src={targetThumbnailSrc(target, pictures)}
                  target={pictogramTargetOf(
                    pictures,
                    target.targetId,
                    target.label,
                  )}
                  locale={locale}
                  named={false}
                  className="journal-promise-thumb"
                />
              ))}
          </span>
          <span className="journal-promise-text">
            {promiseText(item, locale, slots)}
          </span>
          <a
            className="btn-secondary is-debrief journal-debrief-action"
            href={href}
          >
            {message(locale, "journalDebriefSession")}
          </a>
        </div>
      ) : (
        <>
          <JournalQuality item={item} curves={curves} locale={locale} />
          {lived || quoted || redo.length ? (
            <div className="journal-digest" data-testid="journal-digest">
              {lived ? (
                <p
                  className="journal-digest-line"
                  data-testid="journal-digest-line"
                >
                  {lived}
                </p>
              ) : null}
              <RedoLines
                sessionId={item.sessionId}
                targets={item.targets ?? []}
                locale={locale}
                readOnly={item.origin === "catalogue"}
                lineClassName="journal-digest-line is-redo"
              />
              {quoted ? (
                <p
                  className="journal-digest-note"
                  data-testid="journal-digest-note"
                >
                  {quoteNote(quoted, locale)}
                </p>
              ) : null}
            </div>
          ) : null}
          <JournalTargetRows item={item} pictures={pictures} locale={locale} />
          {item.sessionId || item.planId ? (
            <div className="journal-session-footer">
              <a className="btn-secondary journal-see-session" href={href}>
                {message(locale, "planSeeSession")}
              </a>
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}
