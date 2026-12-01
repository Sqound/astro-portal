"use client";

import { useEffect, useState } from "react";
import { getAccountExtensions } from "portal/account/extensions.js";
import { message } from "portal/i18n.js";
import { eveningShort, fill, journalLineHref } from "./journal-list-view.js";
import {
  DIRECTION_KEY,
  DIRECTION_SIGN,
  targetQualityView,
  targetWeatherView,
} from "./night-compare.js";
import { requestJson, responseData } from "./portal-fetch.js";

/**
 * C3: a target on all its nights, under the statistics of its dialog and free
 * of their right (PLANCHE-JOURNAL-PALIER3-FORME-01). « Qualité nuit après
 * nuit »: the median FWHM from the first measured night to the last in big
 * figures with its direction said in words and in a sign (never by colour
 * alone), a small curve, then the table of the nights (« — » for a figure the
 * night lacks, ★ on the best night, each row opens its night). « Prévu contre
 * vécu »: the mean gap of the clouds in words and, per night, two bars (empty:
 * the forecast, full: the lived) with the gap in words. The note of the
 * multi-night plan stands in a card of its own. Read from
 * `GET /v1/journal/targets/{id}/nights`; the right to the nights of a
 * multi-night plan is read by the service (`held.multiNight`), never guessed.
 */
export function TargetNights({ targetId, locale = "en" }) {
  const [state, setState] = useState({ status: "loading", body: null });
  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const body = await responseData(
          await requestJson(
            `/api/v1/journal/targets/${encodeURIComponent(targetId)}/nights`,
          ),
          message(locale, "targetNightsFailed"),
        );
        if (current) setState({ status: "ready", body });
      } catch {
        if (current) setState({ status: "failed", body: null });
      }
    })();
    return () => {
      current = false;
    };
  }, [targetId, locale]);
  return (
    <section className="target-nights" data-testid="target-nights">
      {state.status === "loading" ? (
        <p className="target-nights-hint" role="status">
          {message(locale, "targetNightsLoading")}
        </p>
      ) : state.status === "failed" ? (
        <p className="target-nights-hint" role="alert">
          {message(locale, "targetNightsFailed")}
        </p>
      ) : (
        <TargetNightsView body={state.body} locale={locale} />
      )}
    </section>
  );
}

/** What the answer says (a test draws it from a fixed answer). */
export function TargetNightsView({ body, locale = "en" }) {
  const quality = targetQualityView(body.nights, locale);
  const weather = targetWeatherView(body.nights, locale);
  return (
    <>
      <h3 className="target-nights-title">
        {message(locale, "targetNightsTitle")}
      </h3>
      <p className="target-nights-hint">
        {message(locale, "targetNightsHint")}
      </p>
      <QualityCards quality={quality} locale={locale} />
      <h3 className="target-nights-title">
        {message(locale, "targetNightsForecastTitle")}
      </h3>
      <WeatherCards weather={weather} body={body} locale={locale} />
      {body.held?.multiNight ? (
        <HeldMultiNight count={body.held.multiNight} locale={locale} />
      ) : null}
      {body.truncated ? (
        <p className="target-nights-note">
          {fill(message(locale, "targetNightsTruncated"), {
            count: body.nights.length,
          })}
        </p>
      ) : null}
    </>
  );
}

function Pill({ sign, children, testId }) {
  return (
    <span className="target-nights-pill" data-testid={testId}>
      <span aria-hidden="true">{sign}</span> {children}
    </span>
  );
}

function QualityCards({ quality, locale }) {
  if (quality.measuredCount === 0)
    return (
      <div className="journal-stat-panel target-nights-card">
        <b data-testid="target-nights-no-measure">
          {message(locale, "targetNightsNoMeasureTitle")}
        </b>
        <p className="target-nights-note">
          {message(locale, "targetNightsNoMeasureBody")}
        </p>
      </div>
    );
  const senseText = quality.direction
    ? message(locale, DIRECTION_KEY[quality.direction])
    : null;
  const headline = quality.direction
    ? `${quality.firstText} → ${quality.lastText} px`
    : `${quality.lastText} px`;
  const spoken = quality.direction
    ? fill(message(locale, "targetNightsHeadlineSpoken"), {
        first: quality.firstText,
        last: quality.lastText,
        sense: senseText,
      })
    : `${message(locale, "compareFwhm")}, ${quality.lastText} px`;
  return (
    <>
      <div
        className="journal-stat-tile target-nights-headline"
        data-testid="target-nights-headline"
        role="group"
        aria-label={spoken}
      >
        <span className="journal-stat-tile-label" aria-hidden="true">
          {message(locale, "compareFwhm")}
        </span>
        <b className="journal-stat-tile-value" aria-hidden="true">
          {headline}
        </b>
        {quality.direction ? (
          <Pill
            sign={DIRECTION_SIGN[quality.direction]}
            testId="target-nights-direction"
          >
            {senseText}
          </Pill>
        ) : null}
        <span className="journal-stat-tile-detail">
          {quality.direction
            ? fill(message(locale, "targetNightsMeasuredOf"), {
                measured: quality.measuredCount,
                total: quality.total,
              })
            : message(locale, "targetNightsOneMeasure")}
        </span>
      </div>
      {quality.direction ? (
        <QualityCurve quality={quality} locale={locale} />
      ) : null}
      <QualityTable quality={quality} locale={locale} />
    </>
  );
}

const CURVE = { width: 320, height: 96, pad: 16 };

function QualityCurve({ quality, locale }) {
  const { width, height, pad } = CURVE;
  const rows = quality.rows;
  const values = quality.points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || 1;
  const x = (index) =>
    rows.length === 1
      ? width / 2
      : pad + (index / (rows.length - 1)) * (width - pad * 2);
  // The lower the figure, the LOWER the point (y grows downward): the stars
  // are the finer, as the legend says.
  const y = (value) =>
    pad + 6 + (1 - (value - low) / span) * (height - pad * 2 - 6);
  const path = quality.points
    .map((point, i) => `${i ? "L" : "M"}${x(point.index)} ${y(point.value)}`)
    .join(" ");
  const labelled = new Set();
  const stride = Math.max(1, Math.ceil(rows.length / 4));
  rows.forEach((_, index) => {
    if (index % stride === 0 || index === rows.length - 1) labelled.add(index);
  });
  const first = quality.points[0];
  const last = quality.points[quality.points.length - 1];
  const alt = fill(message(locale, "targetNightsCurveAlt"), {
    first: quality.firstText,
    last: quality.lastText,
    count: quality.measuredCount,
  });
  return (
    <figure className="journal-stat-tile target-nights-curve">
      <svg
        viewBox={`0 0 ${width} ${height + 18}`}
        role="img"
        aria-label={alt}
        data-testid="target-nights-curve"
      >
        <path d={path} fill="none" strokeWidth="2" className="tn-line" />
        {quality.points.map((point) => (
          <circle
            key={point.index}
            cx={x(point.index)}
            cy={y(point.value)}
            r={point === last ? 5 : 3.5}
            className={point === last ? "tn-dot is-last" : "tn-dot"}
          />
        ))}
        {[first, last].map((point, i) => (
          <text
            key={i}
            x={x(point.index)}
            y={y(point.value) - 9}
            textAnchor="middle"
            className="tn-value"
          >
            {new Intl.NumberFormat(locale, {
              maximumFractionDigits: 1,
            }).format(Math.round(point.value * 10) / 10)}
          </text>
        ))}
        {rows.map((row, index) =>
          labelled.has(index) ? (
            <text
              key={row.sessionId}
              x={x(index)}
              y={height + 12}
              textAnchor={
                index === 0
                  ? "start"
                  : index === rows.length - 1
                    ? "end"
                    : "middle"
              }
              className="tn-axis"
            >
              {eveningShort(row.eveningDate, locale)}
            </text>
          ) : null,
        )}
      </svg>
      <figcaption className="target-nights-note">
        {message(locale, "targetNightsCurveNote")}
      </figcaption>
    </figure>
  );
}

function QualityTable({ quality, locale }) {
  return (
    <div className="journal-stat-tile target-nights-table">
      <div className="target-nights-row is-head" aria-hidden="true">
        <span>{message(locale, "targetNightsColNight")}</span>
        <span className="is-figure">FWHM px</span>
        <span className="is-figure">{message(locale, "compareKept")}</span>
        <span />
      </div>
      <ul className="target-nights-list" data-testid="target-nights-quality">
        {quality.rows.map((row) => {
          const date = eveningShort(row.eveningDate, locale);
          const none = message(locale, "targetNightsNoValueSpoken");
          return (
            <li key={row.sessionId}>
              <a
                className="target-nights-row"
                href={journalLineHref(locale, { sessionId: row.sessionId })}
                data-testid={`target-night-${row.sessionId}`}
                aria-label={`${fill(message(locale, "targetNightsRowSpoken"), {
                  date,
                  fwhm: row.fwhmValue === null ? none : `${row.fwhm} px`,
                  kept: row.kept === "—" ? none : row.kept,
                })}${row.best ? `, ${message(locale, "targetNightsBestNight")}` : ""}. ${fill(message(locale, "targetNightsOpenNight"), { date })}`}
              >
                <span>{date}</span>
                <span
                  className={`is-figure${row.best ? " is-best" : ""}`}
                  data-best={row.best ? "true" : undefined}
                >
                  {row.best ? <span aria-hidden="true">★ </span> : null}
                  {row.fwhm}
                </span>
                <span className="is-figure">{row.kept}</span>
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="journal-stat-chevron"
                >
                  <path d="M9 5l7 7-7 7" />
                </svg>
              </a>
            </li>
          );
        })}
      </ul>
      <p className="target-nights-note" data-testid="target-nights-legend">
        {quality.hasBest
          ? `★ ${message(locale, "targetNightsBestNight")}. `
          : quality.measuredCount === 1 && quality.total >= 1
            ? `${message(locale, "targetNightsNoStar")} `
            : ""}
        {quality.hasGap ? message(locale, "compareFootnote") : ""}
      </p>
    </div>
  );
}

function WeatherCards({ weather, body, locale }) {
  if (weather.rows.length === 0)
    return (
      <div className="journal-stat-panel target-nights-card">
        <b data-testid="target-nights-no-weather">
          {message(locale, "targetNightsNoWeatherTitle")}
        </b>
        <p className="target-nights-note">
          {message(locale, "targetNightsNoWeatherBody")}
        </p>
        {weather.withoutSnapshot ? (
          <p className="target-nights-note" data-testid="target-nights-missing">
            {fill(message(locale, "targetNightsNoSnapshot"), {
              count: weather.withoutSnapshot,
            })}
          </p>
        ) : null}
      </div>
    );
  return (
    <>
      <div
        className="journal-stat-tile target-nights-headline"
        data-testid="target-nights-gap"
      >
        <span className="journal-stat-tile-label">
          {message(locale, "targetNightsWeatherLabel")}
        </span>
        <b className="journal-stat-tile-value is-sentence">
          {weather.headline}
        </b>
        <Pill sign={weather.sign}>{weather.pill}</Pill>
        <span className="journal-stat-tile-detail">{weather.comparedText}</span>
      </div>
      <div className="journal-stat-tile target-nights-bars">
        <ul className="target-nights-list" data-testid="target-nights-weather">
          {weather.rows.map((row) => {
            const date = eveningShort(row.eveningDate, locale);
            return (
              <li
                key={row.sessionId}
                className="target-nights-bar-night"
                aria-label={fill(message(locale, "targetNightsBarSpoken"), {
                  date,
                  forecast: Math.round(row.forecast),
                  lived: Math.round(row.lived),
                  gap: row.gapText,
                })}
              >
                <span className="target-nights-bar-head" aria-hidden="true">
                  <b>{date}</b>
                  <span>
                    {row.sign} {row.gapText}
                  </span>
                </span>
                <span className="target-nights-bar-line" aria-hidden="true">
                  <span className="is-name">
                    {message(locale, "targetNightsForecastBar")}
                  </span>
                  <span className="journal-stat-bar is-forecast">
                    <span style={{ width: `${clamp(row.forecast)}%` }} />
                  </span>
                  <span className="is-figure">{row.forecastText}</span>
                </span>
                <span className="target-nights-bar-line" aria-hidden="true">
                  <span className="is-name">
                    {message(locale, "targetNightsLivedBar")}
                  </span>
                  <span className="journal-stat-bar is-lived">
                    <span style={{ width: `${clamp(row.lived)}%` }} />
                  </span>
                  <span className="is-figure">{row.livedText}</span>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="target-nights-note">
          {message(locale, "targetNightsBarLegend")}
        </p>
        {weather.withoutSnapshot ? (
          <p className="target-nights-note" data-testid="target-nights-missing">
            {fill(message(locale, "targetNightsNoSnapshot"), {
              count: weather.withoutSnapshot,
            })}
          </p>
        ) : null}
      </div>
    </>
  );
}

const clamp = (value) => Math.max(0, Math.min(100, value));

/**
 * The nights of a multi-night plan the service did not give (the profile has
 * not « Planification avancée »): a card of its own after the two others. The
 * pastille and « Voir les offres » (a tertiary link) are the hosted service's,
 * registered at `journal.planningOffers`; an open server draws the sentence
 * alone.
 */
function HeldMultiNight({ count, locale }) {
  const [Offers] = getAccountExtensions("journal.planningOffers");
  return (
    <section
      className="journal-stat-lock target-nights-held"
      data-testid="target-nights-held"
    >
      {Offers ? <Offers locale={locale} part="chip" /> : null}
      <p>{fill(message(locale, "targetNightsHeldMulti"), { count })}</p>
      {Offers ? <Offers locale={locale} part="link" /> : null}
    </section>
  );
}
