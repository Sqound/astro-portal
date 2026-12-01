// JOURNAL-COMPLET-CODE-04 (C2, C3): the figures a night gives to a comparison
// and the rows of the table of two nights, worked out without React or the
// network so that a test reads them. A figure the night does not hold is
// `null` and is told « — », never zero. The phone app has its twin.

import { message } from "../../i18n.js";
import { conditionsOfReports } from "./condition-facts.js";
import { digestSkySentence, nightDigestOfReports } from "./night-digest.js";
import { durationOf, fill, hoursZoneOf } from "./journal-list-view.js";
import { sessionReports } from "./session-page-model.js";

/** The lines the person may compare: finished nights with a session. */
export const comparableLines = (sessions = []) =>
  sessions
    .filter(
      (item) =>
        item.sessionId &&
        item.state !== "to_debrief" &&
        item.origin !== "catalogue",
    )
    // Only what the table reads travels to the browser.
    .map((item) => ({
      sessionId: item.sessionId,
      eveningDate: item.eveningDate,
      acquiredSeconds: item.acquiredSeconds ?? null,
      placeTimeZone: item.placeTimeZone ?? null,
      state: item.state,
    }));
const NO_VALUE = "—";
const finite = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * What a night gives to the table: from its line of the Journal (`item`) and
 * its detail (`GET /v1/sessions/{id}`, which holds the summaries of its
 * analysis and its effective events).
 */
export function nightFiguresOf(item, detail = null) {
  const quality = detail?.qualitySummary?.night ?? null;
  const measured = quality && (quality.measuredFrames ?? 0) > 0;
  const poses = detail?.posesSummary ?? null;
  const events = detail?.events?.events ?? [];
  const reports = sessionReports({ events, passages: [] });
  const digest = nightDigestOfReports(reports, {
    note: detail?.night?.notes?.value ?? null,
  });
  return {
    sessionId: item?.sessionId ?? null,
    eveningDate: item?.eveningDate ?? null,
    zone: hoursZoneOf(item),
    usefulSeconds:
      finite(item?.acquiredSeconds) !== null && item.acquiredSeconds > 0
        ? item.acquiredSeconds
        : null,
    framesKept: poses && (poses.total ?? 0) > 0 ? poses.kept : null,
    framesTotal: poses && (poses.total ?? 0) > 0 ? poses.total : null,
    fwhmPixels: measured ? finite(quality.fwhmPixels) : null,
    fwhmArcsec: measured ? finite(quality.fwhmArcsec) : null,
    skyBackground: measured ? finite(quality.skyBackgroundAdu) : null,
    rms: finite(detail?.guidingSummary?.rmsTotalArcsec),
    digest,
    ...conditionsOfReports(reports),
  };
}

const numberOf = (locale, value, digits) =>
  new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);

/** The figure alone, the unit being written once in the label. */
const plainFigure = (locale, value, digits) =>
  value === null || value === undefined
    ? NO_VALUE
    : numberOf(locale, value, digits);

/**
 * The better of two figures: `"left"`, `"right"`, or `null` when one is
 * missing or they are equal (nothing is judged then). `lowerIsBetter` says the
 * direction.
 */
export function betterSide(left, right, lowerIsBetter, digits = null) {
  if (finite(left) === null || finite(right) === null) return null;
  // Judged on what is shown: two figures that read the same are equal.
  if (digits !== null) {
    const factor = 10 ** digits;
    left = Math.round(left * factor) / factor;
    right = Math.round(right * factor) / factor;
  }
  if (left === right) return null;
  return left < right === lowerIsBetter ? "left" : "right";
}

/**
 * The rows of the table of two nights, in three groups (Acquisition, Images,
 * Guiding and sky): `{ key, group, label, unit, left, right, best }`, the
 * texts already in the locale, the unit apart (written once, in grey, in the
 * label) and `best` the side holding the better figure of the row (`null` for
 * « Ciel », the wind, the dew, an equal figure or a missing one). The
 * arcsecond row is drawn only when one of the two nights has the scale; the
 * wind and the dew rows only when one of them said it.
 */
export function compareRows(left, right, locale) {
  const both = [left, right];
  const sky = (night) =>
    digestSkySentence(night.digest, locale, night.zone) ?? NO_VALUE;
  const keptRatio = (n) =>
    n.framesKept === null || !n.framesTotal
      ? null
      : n.framesKept / n.framesTotal;
  const rows = [
    {
      key: "useful",
      group: "acquisition",
      label: message(locale, "compareUseful"),
      cells: both.map((n) =>
        n.usefulSeconds === null
          ? NO_VALUE
          : durationOf(n.usefulSeconds, locale),
      ),
      best: betterSide(left.usefulSeconds, right.usefulSeconds, false),
    },
    {
      key: "kept",
      group: "acquisition",
      label: message(locale, "compareKept"),
      cells: both.map((n) =>
        n.framesKept === null
          ? NO_VALUE
          : fill(message(locale, "compareKeptOf"), {
              kept: new Intl.NumberFormat(locale).format(n.framesKept),
              total: new Intl.NumberFormat(locale).format(n.framesTotal),
            }),
      ),
      best: betterSide(keptRatio(left), keptRatio(right), false),
    },
    {
      key: "fwhm",
      group: "images",
      label: message(locale, "compareFwhm"),
      unit: "px",
      cells: both.map((n) => plainFigure(locale, n.fwhmPixels, 1)),
      best: betterSide(left.fwhmPixels, right.fwhmPixels, true, 1),
    },
    ...(both.some((n) => n.fwhmArcsec !== null)
      ? [
          {
            key: "fwhmArcsec",
            group: "images",
            label: message(locale, "compareFwhm"),
            unit: "″",
            cells: both.map((n) => plainFigure(locale, n.fwhmArcsec, 1)),
            best: betterSide(left.fwhmArcsec, right.fwhmArcsec, true, 1),
          },
        ]
      : []),
    {
      key: "skyBackground",
      group: "images",
      label: message(locale, "compareSkyBackground"),
      unit: "ADU",
      cells: both.map((n) => plainFigure(locale, n.skyBackground, 0)),
      best: betterSide(left.skyBackground, right.skyBackground, true, 0),
    },
    {
      key: "rms",
      group: "guidingSky",
      label: message(locale, "compareRms"),
      unit: "″",
      cells: both.map((n) => plainFigure(locale, n.rms, 2)),
      best: betterSide(left.rms, right.rms, true, 2),
    },
    {
      key: "sky",
      group: "guidingSky",
      label: message(locale, "compareSkyState"),
      cells: both.map(sky),
      best: null,
    },
    {
      key: "transparency",
      group: "guidingSky",
      label: message(locale, "nightCondTransparency"),
      unit: message(locale, "compareScaleOutOf"),
      cells: both.map((n) => plainFigure(locale, n.transparency, 0)),
      best: betterSide(left.transparency, right.transparency, false),
    },
    {
      key: "seeing",
      group: "guidingSky",
      label: message(locale, "nightCondSeeing"),
      unit: message(locale, "compareScaleOutOf"),
      cells: both.map((n) => plainFigure(locale, n.seeing, 0)),
      best: betterSide(left.seeing, right.seeing, false),
    },
  ];
  if (both.some((n) => n.wind))
    rows.push({
      key: "wind",
      group: "guidingSky",
      label: message(locale, "nightCondWind"),
      cells: both.map((n) =>
        n.wind
          ? message(
              locale,
              {
                calm: "nightCondWindCalm",
                light: "nightCondWindLight",
                strong: "nightCondWindStrong",
              }[n.wind],
            )
          : NO_VALUE,
      ),
      best: null,
    });
  if (both.some((n) => typeof n.dew === "boolean"))
    rows.push({
      key: "dew",
      group: "guidingSky",
      label: message(locale, "nightCondDew"),
      cells: both.map((n) =>
        typeof n.dew === "boolean"
          ? message(locale, n.dew ? "nightCondDewYes" : "nightCondDewNo")
          : NO_VALUE,
      ),
      best: null,
    });
  return rows.map(({ cells, ...row }) => ({
    unit: null,
    ...row,
    left: cells[0],
    right: cells[1],
  }));
}

/** The three groups of the table, in order, with their words. */
export const COMPARE_GROUPS = [
  { key: "acquisition", label: "compareGroupAcquisition" },
  { key: "images", label: "compareGroupImages" },
  { key: "guidingSky", label: "compareGroupGuidingSky" },
];

// ----------------------------------------------------------------- C3

const orderedNights = (nights) =>
  [...nights].sort((a, b) =>
    String(a.eveningDate).localeCompare(String(b.eveningDate)),
  );
const oneDecimal = (value) => Math.round(value * 10) / 10;

/**
 * « Qualité nuit après nuit » for the nights of the answer of
 * `GET /v1/journal/targets/{id}/nights`, the oldest first. A night without
 * measure keeps its row, with « — ». `direction` is `"better"`, `"worse"`,
 * `"steady"` (the median FWHM of the last measured night against the first,
 * to one decimal) and `null` with fewer than two measured nights: one night
 * has no direction. `bestRows` hold the night(s) of the smallest FWHM, none
 * when fewer than two nights measured or all are equal.
 */
export function targetQualityView(nights = [], locale) {
  const ordered = orderedNights(nights);
  const measuredValues = ordered
    .map((night) => finite(night.quality?.fwhmPixels ?? null))
    .filter((value) => value !== null);
  const smallest = measuredValues.length ? Math.min(...measuredValues) : null;
  const allEqual =
    measuredValues.length > 0 &&
    measuredValues.every((value) => value === measuredValues[0]);
  const starred = measuredValues.length >= 2 && !allEqual ? smallest : null;
  const rows = ordered.map((night) => {
    const value = finite(night.quality?.fwhmPixels ?? null);
    return {
      sessionId: night.sessionId,
      eveningDate: night.eveningDate,
      fwhm: plainFigure(locale, value, 1),
      fwhmValue: value,
      best: starred !== null && value === starred,
      kept: night.poses
        ? fill(message(locale, "compareKeptOf"), {
            kept: new Intl.NumberFormat(locale).format(night.poses.kept),
            total: new Intl.NumberFormat(locale).format(night.poses.total),
          })
        : NO_VALUE,
    };
  });
  const measured = rows.filter((row) => row.fwhmValue !== null);
  const first = measured[0]?.fwhmValue ?? null;
  const last = measured[measured.length - 1]?.fwhmValue ?? null;
  let direction = null;
  if (measured.length >= 2) {
    const a = oneDecimal(first);
    const b = oneDecimal(last);
    direction = b < a ? "better" : b > a ? "worse" : "steady";
  }
  return {
    rows,
    total: rows.length,
    measuredCount: measured.length,
    direction,
    first,
    last,
    firstText: first === null ? null : numberOf(locale, oneDecimal(first), 1),
    lastText: last === null ? null : numberOf(locale, oneDecimal(last), 1),
    hasBest: starred !== null,
    hasGap: rows.some((row) => row.fwhmValue === null || row.kept === NO_VALUE),
    points: ordered
      .map((night, index) => ({
        index,
        eveningDate: night.eveningDate,
        value: finite(night.quality?.fwhmPixels ?? null),
      }))
      .filter((point) => point.value !== null),
  };
}

/** The sign and the words of a direction, from the message keys. */
export const DIRECTION_SIGN = { better: "▼", worse: "▲", steady: "=" };
export const DIRECTION_KEY = {
  better: "targetNightsBetter",
  worse: "targetNightsWorse",
  steady: "targetNightsSteady",
};

/** « 5 % »: a percent of cloud, in the locale. */
export const percentText = (locale, value) =>
  new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(value / 100);

/**
 * « Prévu contre vécu » for the nights of the answer: the nights holding both
 * snapshots of the weather are compared (the clouds, forecast and lived), the
 * others do not count and are said (`withoutSnapshot`). `gap` is the mean of
 * lived minus forecast, in points of cloud (`kind`: `"more"`, `"less"`,
 * `"same"` once rounded; `null` without a compared night). Each row says its
 * own gap in words with its sign, never by colour alone.
 */
export function targetWeatherView(nights = [], locale) {
  const rows = [];
  let withoutSnapshot = 0;
  for (const night of orderedNights(nights)) {
    const forecast = night.weather?.forecast?.cloudMean ?? null;
    const lived = night.weather?.lived?.cloudMean ?? null;
    if (finite(forecast) === null || finite(lived) === null) {
      withoutSnapshot += 1;
      continue;
    }
    const delta = Math.round(lived - forecast);
    const kind = delta > 0 ? "more" : delta < 0 ? "less" : "same";
    const amount = numberOf(locale, Math.abs(delta), 0);
    rows.push({
      sessionId: night.sessionId,
      eveningDate: night.eveningDate,
      forecast,
      lived,
      forecastText: percentText(locale, forecast),
      livedText: percentText(locale, lived),
      kind,
      delta,
      sign: kind === "more" ? "▲" : kind === "less" ? "▼" : "=",
      gapText: fill(
        message(
          locale,
          {
            more: "targetNightsRowMore",
            less: "targetNightsRowLess",
            same: "targetNightsRowSame",
          }[kind],
        ),
        { delta: amount },
      ),
    });
  }
  const gap = rows.length
    ? rows.reduce((sum, row) => sum + (row.lived - row.forecast), 0) /
      rows.length
    : null;
  const rounded = gap === null ? null : Math.round(gap);
  const kind =
    rounded === null
      ? null
      : rounded > 0
        ? "more"
        : rounded < 0
          ? "less"
          : "same";
  const amount = rounded === null ? "" : numberOf(locale, Math.abs(rounded), 0);
  const single = rows.length === 1;
  const headline =
    kind === null
      ? null
      : single
        ? fill(message(locale, "targetNightsOneHeadline"), {
            forecast: numberOf(locale, rows[0].forecast, 0),
            lived: numberOf(locale, rows[0].lived, 0),
          })
        : fill(
            message(
              locale,
              {
                more: "targetNightsGapMore",
                less: "targetNightsGapLess",
                same: "targetNightsGapSame",
              }[kind],
            ),
            { delta: amount },
          );
  const pill =
    kind === null
      ? null
      : single
        ? fill(
            message(
              locale,
              {
                more: "targetNightsOneMore",
                less: "targetNightsOneLess",
                same: "targetNightsPillSame",
              }[kind],
            ),
            { delta: amount },
          )
        : message(
            locale,
            {
              more: "targetNightsPillMore",
              less: "targetNightsPillLess",
              same: "targetNightsPillSame",
            }[kind],
          );
  return {
    rows,
    withoutSnapshot,
    gap,
    kind,
    single,
    sign: kind === "more" ? "▲" : kind === "less" ? "▼" : "=",
    headline,
    pill,
    comparedText:
      kind === null
        ? null
        : fill(message(locale, "targetNightsCompared"), { count: rows.length }),
  };
}
