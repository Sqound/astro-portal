// JOURNAL-COMPLET-CODE-03 (C1) — « Exporter cette nuit »: the notebook of a
// night as text, as a printable page (saved as a PDF by the browser's own
// print window, nothing added to the dependencies) and the frames one by one
// as a CSV. Worked out from what the page already holds, without React and
// without the network, so a test reads it. Numbers and dates follow the
// locale; the place is the name the person typed, never a coordinate.

import { message } from "../../i18n.js";
import { sketchModeEnabled } from "../../night-images/sketch-mode.js";
import { durationText, labelValueSeparator } from "../../written-forms.js";
import {
  conditionFactSentences,
  conditionsOfReports,
  windChoiceLabel,
} from "./condition-facts.js";
import { numberText, say } from "./night-detail-view.js";
import { redoEntries, redoSentences } from "./night-digest.js";

const finite = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const minutesText = (seconds, locale) =>
  finite(seconds) === null || seconds <= 0
    ? "—"
    : durationText(Math.max(1, Math.round(seconds / 60)), locale);

const median = (values) => {
  const sorted = values.filter((v) => finite(v) !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** The frames of an analysis report (`report.quality[]`), in time order. */
export function exportFrames(report) {
  const rows = Array.isArray(report?.quality) ? report.quality : [];
  return rows
    .map((row) => ({ row, at: Date.parse(row?.timestampUtc) }))
    .filter((entry) => Number.isFinite(entry.at))
    .sort((a, b) => a.at - b.at)
    .map(({ row }, index) => ({
      pose: index + 1,
      timestampUtc: new Date(row.timestampUtc).toISOString(),
      target: typeof row.targetId === "string" ? row.targetId : "",
      filter: row.filter ?? "",
      exposureSeconds: finite(row.exposureSeconds),
      gain: finite(row.gain),
      sensorTempC: finite(row.sensorTempC),
      kept: row.rejected !== true,
      rejectReason:
        row.rejected === true
          ? typeof row.rejectReason === "string"
            ? row.rejectReason
            : "manual"
          : "",
      fwhmPixels: finite(row.fwhmPixels),
      eccentricity: finite(row.eccentricity),
      rmsArcsec: finite(row.rmsTotalArcsec),
    }));
}

const CSV_COLUMNS =
  "pose timestamp_utc target filter exposure_s gain sensor_temp_c kept reject_reason fwhm_px eccentricity rms_arcsec".split(
    " ",
  );

const csvCell = (value) => {
  if (value === null || value === undefined) return "";
  const text = String(value);
  // A cell that a spreadsheet would read as a formula is written as text.
  const safe =
    /^[=+\-@\t\r]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text;
  return /[",\r\n;]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/**
 * The frames, one per line: stable column names (the file is data, read by a
 * program or a spreadsheet), `.` as the decimal mark, UTC instants, `true` /
 * `false` for « gardée ». A figure the report does not hold is an empty cell,
 * never a zero. UTF-8 with its mark, lines ended `\r\n`.
 */
export function nightFramesCsv(frames = []) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const frame of frames)
    lines.push(
      [
        frame.pose,
        frame.timestampUtc,
        frame.target,
        frame.filter,
        frame.exposureSeconds,
        frame.gain,
        frame.sensorTempC,
        frame.kept,
        frame.rejectReason,
        frame.fwhmPixels,
        frame.eccentricity,
        frame.rmsArcsec,
      ]
        .map(csvCell)
        .join(","),
    );
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** What the snapshots of the night's weather say, in a few lines. */
export function weatherLines(snapshot, locale) {
  const hourly = snapshot?.hourly;
  if (!hourly?.time?.length) return [];
  const column = (name) =>
    (hourly[name] ?? []).filter((value) => finite(value) !== null);
  const lines = [];
  const cloud = column("cloud_cover");
  if (cloud.length)
    lines.push(
      say(locale, "exportWeatherCloud", {
        value: numberText(
          cloud.reduce((a, b) => a + b, 0) / cloud.length,
          locale,
          0,
        ),
      }),
    );
  const temperature = column("temperature_2m");
  if (temperature.length)
    lines.push(
      say(locale, "exportWeatherTemp", {
        min: numberText(Math.min(...temperature), locale, 0),
        max: numberText(Math.max(...temperature), locale, 0),
      }),
    );
  const wind = column("wind_speed_10m");
  if (wind.length)
    lines.push(
      say(locale, "exportWeatherWind", {
        value: numberText(Math.max(...wind), locale, 0),
      }),
    );
  return lines;
}

/** The `weather_snapshot` events of a session, as `{ forecast, lived }`. */
export function weatherOfEvents(events = []) {
  const found = { forecast: null, lived: null };
  for (const event of events)
    if (event?.type === "weather_snapshot" && event.payload?.kind in found)
      found[event.payload.kind] ??= event.payload;
  return found;
}

/**
 * The model of the notebook: sections of lines, each already in the
 * locale. `cards` are the page's target cards, `reports` its reports,
 * `frames` those of `exportFrames`.
 */
export function nightExportModel({
  locale = "en",
  dateText = "",
  placeName = null,
  equipment = null,
  cards = [],
  reports = [],
  note = "",
  targets = [],
  frames = [],
  incidents = [],
  usefulSeconds = null,
  weather = { forecast: null, lived: null },
  guidingRms = null,
  skyLine = null,
  targetNoteList = [],
  images = [],
} = {}) {
  const sections = [];
  const head = [];
  if (placeName)
    head.push(
      `${message(locale, "exportPlace")}${labelValueSeparator(locale)}${placeName}`,
    );
  if (equipment)
    head.push(
      `${message(locale, "exportEquipment")}${labelValueSeparator(locale)}${equipment}`,
    );
  if (finite(usefulSeconds) !== null && usefulSeconds > 0)
    head.push(
      say(locale, "exportUsefulTime", {
        value: minutesText(usefulSeconds, locale),
      }),
    );
  if (head.length) sections.push({ title: null, lines: head });

  const targetLines = cards
    .filter((card) => card.state !== "removed")
    .map((card) => {
      const parts = [
        say(locale, "exportTargetLine", {
          target: card.label,
          planned: minutesText(card.plannedSeconds, locale),
          done: minutesText(card.acquiredSeconds, locale),
        }),
      ];
      if (finite(card.frameCount) !== null)
        parts.push(
          say(locale, "exportFramesLabel", {
            count: numberText(card.frameCount, locale, 0),
          }),
        );
      if (card.filter)
        parts.push(say(locale, "exportFilterLabel", { filter: card.filter }));
      return parts.join(" · ");
    });
  if (targetLines.length)
    sections.push({
      title: message(locale, "sessionPageTargetsTitle"),
      lines: targetLines,
    });

  const conditions = [
    ...(skyLine ? [skyLine] : []),
    ...conditionFactSentences(conditionsOfReports(reports), locale),
  ];
  if (conditions.length)
    sections.push({
      title: message(locale, "nightCardConditionsTitle"),
      lines: conditions,
    });

  const kept = frames.filter((frame) => frame.kept);
  const quality = [];
  if (frames.length)
    quality.push(
      say(locale, "exportQualityKept", {
        kept: numberText(kept.length, locale, 0),
        total: numberText(frames.length, locale, 0),
      }),
    );
  const fwhm = median(kept.map((frame) => frame.fwhmPixels));
  if (fwhm !== null)
    quality.push(
      say(locale, "exportQualityFwhm", { value: numberText(fwhm, locale, 1) }),
    );
  const rms = finite(guidingRms) ?? median(kept.map((f) => f.rmsArcsec));
  if (rms !== null)
    quality.push(
      say(locale, "exportQualityRms", { value: numberText(rms, locale, 2) }),
    );
  if (quality.length)
    sections.push({
      title: message(locale, "exportQualityTitle"),
      lines: quality,
    });

  if (String(note).trim())
    sections.push({
      title: message(locale, "nightCardNoteTitle"),
      lines: [String(note).trim()],
    });

  const targetNotes = targetNoteList.map(
    ({ target, text }) => `${target}${labelValueSeparator(locale)}${text}`,
  );
  if (targetNotes.length) sections.push({ title: null, lines: targetNotes });

  const redo = redoSentences(targets, locale);
  if (redo.length)
    sections.push({ title: message(locale, "redoMark"), lines: redo });
  if (incidents.length)
    sections.push({
      title: message(locale, "exportIncidentsTitle"),
      lines: incidents,
    });

  for (const [kind, key] of [
    ["forecast", "exportWeatherForecast"],
    ["lived", "exportWeatherLived"],
  ]) {
    const lines = weatherLines(weather?.[kind], locale);
    if (lines.length) sections.push({ title: message(locale, key), lines });
  }
  return {
    title: say(locale, "exportNightOf", { date: dateText }),
    locale,
    sections,
    notebook: notebookOf({
      locale,
      placeName,
      equipment,
      cards,
      reports,
      note,
      targets,
      usefulSeconds,
      skyLine,
      quality,
      incidents,
      weather,
    }),
    // The photos and sketches of the night, for the printable page only:
    // never in the text, never in the CSV.
    images: images.filter((image) => image?.src),
  };
}

/** What a sentence says after its label (the whole sentence without it). */
const afterLabel = (label, sentence) => {
  if (!sentence.toLowerCase().startsWith(label.toLowerCase())) return sentence;
  const after = sentence.slice(label.length);
  // Only a label followed by a space or a colon is a label (« 空は薄雲あり »
  // keeps its whole sentence).
  if (!/^[\s:：]/u.test(after)) return sentence;
  const rest = after.replace(/^[\s:：]+/u, "");
  return rest || sentence;
};

/**
 * The notebook laid out for the printable page (board
 * PLANCHE-JOURNAL-PALIER3-FORME-01, section 6): the place under the title, a
 * band of figures, the table of the targets, the conditions as label and
 * value, then lists. Only what the text already says: the same data, in
 * another shape.
 */
function notebookOf({
  locale,
  placeName,
  equipment,
  cards,
  reports,
  note,
  targets,
  usefulSeconds,
  skyLine,
  quality,
  incidents,
  weather,
}) {
  const shown = cards.filter((card) => card.state !== "removed");
  const subtitle = [placeName, equipment].filter(Boolean).join(" · ");
  const conditions = conditionsOfReports(reports);
  // « 4 sur 5 », « 5段階中4 »: the language's own sentence without its label.
  const scaleOf = (kind, value) => {
    const label = message(
      locale,
      kind === "seeing" ? "nightCondSeeing" : "nightCondTransparency",
    );
    const sentence = message(
      locale,
      kind === "seeing" ? "nightCondLivedSeeing" : "nightCondLivedTransparency",
    ).replaceAll("{value}", String(value));
    return afterLabel(label, sentence);
  };
  const frameTotal = shown.some((card) => finite(card.frameCount) !== null)
    ? shown.reduce((sum, card) => sum + (finite(card.frameCount) ?? 0), 0)
    : null;
  const stats = [];
  if (finite(usefulSeconds) !== null && usefulSeconds > 0)
    stats.push({
      value: minutesText(usefulSeconds, locale),
      label: message(locale, "compareUseful"),
    });
  if (frameTotal)
    stats.push({
      value: numberText(frameTotal, locale, 0),
      label: message(locale, "nightPageColumnFrames"),
    });
  if (shown.length)
    stats.push({
      value: numberText(shown.length, locale, 0),
      label: message(locale, "sessionPageTargetsTitle"),
    });
  if (conditions.transparency)
    stats.push({
      value: scaleOf("transparency", conditions.transparency),
      label: message(locale, "nightCondTransparency"),
    });

  const sections = [];
  if (shown.length)
    sections.push({
      kind: "table",
      title: message(locale, "sessionPageTargetsTitle"),
      headers: [
        message(locale, "nightPageColumnTarget"),
        message(locale, "nightSummaryPlanned"),
        message(locale, "exportColDone"),
        message(locale, "nightPageColumnFrames"),
        message(locale, "nightPageColumnFilter"),
      ],
      rows: shown.map((card) => [
        card.label,
        minutesText(card.plannedSeconds, locale),
        minutesText(card.acquiredSeconds, locale),
        finite(card.frameCount) === null
          ? "—"
          : numberText(card.frameCount, locale, 0),
        card.filter || "—",
      ]),
    });

  const skyLabel = message(locale, "sessionPageEventSky");
  const facts = [];
  if (skyLine)
    facts.push({ label: skyLabel, value: afterLabel(skyLabel, skyLine) });
  if (conditions.transparency)
    facts.push({
      label: message(locale, "nightCondTransparency"),
      value: scaleOf("transparency", conditions.transparency),
    });
  if (conditions.seeing)
    facts.push({
      label: message(locale, "nightCondSeeing"),
      value: scaleOf("seeing", conditions.seeing),
    });
  if (conditions.wind)
    facts.push({
      label: message(locale, "nightCondWind"),
      value: windChoiceLabel(locale, conditions.wind),
    });
  if (conditions.dew !== null)
    facts.push({
      label: message(locale, "nightCondDew"),
      value: message(
        locale,
        conditions.dew ? "nightCondDewYes" : "nightCondDewNo",
      ),
    });
  if (facts.length)
    sections.push({
      kind: "facts",
      title: message(locale, "nightCardConditionsTitle"),
      rows: facts,
    });

  const list = (title, items) => {
    if (items.length) sections.push({ kind: "list", title, items });
  };
  list(
    message(locale, "exportQualityTitle"),
    quality.map((text) => ({ strong: null, text })),
  );
  list(
    message(locale, "redoMark"),
    redoEntries(targets, locale).map((entry) => ({
      strong: entry.label,
      text: entry.reason ? `${labelValueSeparator(locale)}${entry.reason}` : "",
    })),
  );
  if (String(note).trim())
    list(message(locale, "nightCardNoteTitle"), [
      { strong: null, text: String(note).trim() },
    ]);
  list(
    message(locale, "exportIncidentsTitle"),
    incidents.map((text) => ({ strong: null, text })),
  );
  for (const [kind, key] of [
    ["forecast", "exportWeatherForecast"],
    ["lived", "exportWeatherLived"],
  ])
    list(
      message(locale, key),
      weatherLines(weather?.[kind], locale).map((text) => ({
        strong: null,
        text,
      })),
    );
  return { subtitle: subtitle || null, stats, sections };
}

/** The notebook as plain text. */
export function nightExportText(model) {
  const out = [model.title, "=".repeat(Math.min(60, model.title.length)), ""];
  for (const section of model.sections) {
    if (section.title) out.push(section.title);
    for (const line of section.lines)
      out.push(section.title ? `- ${line}` : line);
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

const escapeHtml = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const PRINT_STYLE = (footer) =>
  `@page{size:A4;margin:16mm 16mm 20mm;@bottom-left{content:"OmnAstro";font:8.5pt Helvetica,Arial,sans-serif;color:#555}@bottom-right{content:${footer};font:8.5pt Helvetica,Arial,sans-serif;color:#555}}` +
  `html{background:#fff;color:#000}` +
  `body{font:10pt/1.4 Helvetica,Arial,sans-serif;margin:0 auto;max-width:178mm;padding:16px;color:#000}` +
  `.brand{margin:0 0 3pt;font-size:8pt;letter-spacing:.18em;text-transform:uppercase;color:#555}` +
  `h1{font-size:22pt;line-height:1.15;margin:0 0 4pt;font-weight:800}` +
  `.place{margin:0 0 10pt;font-size:10.5pt}` +
  `.rule{border:0;border-top:2pt solid #000;margin:0 0 10pt}` +
  `.stats{display:flex;border:1.2pt solid #000;margin:0 0 4pt;break-inside:avoid}.stats div{flex:1;padding:6pt 9pt}.stats div+div{border-left:1pt solid #000}.stats strong{display:block;font-size:17pt;line-height:1.2}.stats span{font-size:8.5pt;color:#555}` +
  `h2{font-size:9.5pt;letter-spacing:.12em;text-transform:uppercase;margin:16pt 0 0;padding-bottom:4pt;border-bottom:1.2pt solid #000;break-after:avoid}` +
  `section{break-inside:auto}` +
  `table{width:100%;border-collapse:collapse}thead{display:table-header-group}th{font-size:8.5pt;text-align:left;color:#555;padding:4pt 5pt;border-bottom:1pt solid #000}td{padding:5pt;border-bottom:.6pt solid #c9cdd3;vertical-align:top;overflow-wrap:anywhere}tr{break-inside:avoid}` +
  `th.n,td.n{text-align:right;white-space:nowrap}td.first{font-weight:700}` +
  `dl{margin:0}.fact{display:flex;gap:8pt;padding:2.5pt 0;break-inside:avoid}.fact dt{flex:0 0 38mm;font-weight:700}.fact dd{margin:0;flex:1;overflow-wrap:anywhere}` +
  `ul{margin:0;padding:0;list-style:none}li{display:flex;gap:6pt;padding:2.5pt 0;break-inside:avoid;overflow-wrap:anywhere}li:before{content:"•"}` +
  `.band{display:flex;flex-wrap:wrap;gap:8pt;padding-top:6pt}figure{margin:0;width:41mm;break-inside:avoid}figure img{display:block;width:41mm;height:30mm;object-fit:cover;border:.5pt solid #000}figcaption{font-size:8.5pt;color:#555;margin-top:2pt;overflow-wrap:anywhere}`;

/** The content of a margin box that says « Page 1 sur 2 », in the language. */
const pageFooterContent = (locale) => {
  const template = message(locale, "exportPageOf");
  const parts = template.split(/\{page\}|\{total\}/);
  const order = [...template.matchAll(/\{(page|total)\}/g)].map(
    (match) => match[1],
  );
  const css = (text) =>
    text ? `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : "";
  const out = [];
  parts.forEach((part, index) => {
    if (part) out.push(css(part));
    if (index < order.length)
      out.push(order[index] === "page" ? "counter(page)" : "counter(pages)");
  });
  return out.join(" ");
};

const notebookHtml = (model) => {
  const { notebook, locale } = model;
  const images = model.images ?? [];
  const band = images.length
    ? `<section class="images"><h2>${escapeHtml(message(locale, sketchModeEnabled() ? "nightImagesSectionTitle" : "nightImagesSectionTitlePhotos"))}</h2><div class="band">${images
        .map(
          (image) =>
            `<figure><img src="${escapeHtml(image.src)}" alt="${escapeHtml(
              image.caption ||
                message(
                  locale,
                  image.kind === "sketch"
                    ? "nightImagesAltSketch"
                    : "nightImagesAltPhoto",
                ),
            )}">${image.caption ? `<figcaption>${escapeHtml(image.caption)}</figcaption>` : ""}</figure>`,
        )
        .join("")}</div></section>`
    : "";
  const stats = notebook.stats.length
    ? `<div class="stats">${notebook.stats
        .map(
          (stat) =>
            `<div><strong>${escapeHtml(stat.value)}</strong><span>${escapeHtml(stat.label)}</span></div>`,
        )
        .join("")}</div>`
    : "";
  const section = (entry) => {
    const title = `<h2>${escapeHtml(entry.title)}</h2>`;
    if (entry.kind === "table")
      return `<section>${title}<table class="targets"><thead><tr>${entry.headers
        .map(
          (header, index) =>
            `<th${index >= 1 && index <= 3 ? ' class="n"' : ""}>${escapeHtml(header)}</th>`,
        )
        .join("")}</tr></thead><tbody>${entry.rows
        .map(
          (row) =>
            `<tr>${row
              .map(
                (cell, index) =>
                  `<td${index === 0 ? ' class="first"' : index <= 3 ? ' class="n"' : ""}>${escapeHtml(cell)}</td>`,
              )
              .join("")}</tr>`,
        )
        .join("")}</tbody></table></section>`;
    if (entry.kind === "facts")
      return `<section>${title}<dl>${entry.rows
        .map(
          (row) =>
            `<div class="fact"><dt>${escapeHtml(row.label)}</dt><dd>${escapeHtml(row.value)}</dd></div>`,
        )
        .join("")}</dl></section>`;
    return `<section>${title}<ul>${entry.items
      .map(
        (item) =>
          `<li><span>${item.strong ? `<strong>${escapeHtml(item.strong)}</strong>` : ""}${escapeHtml(item.text)}</span></li>`,
      )
      .join("")}</ul></section>`;
  };
  return `<p class="brand">OmnAstro</p><h1>${escapeHtml(model.title)}</h1>${
    notebook.subtitle
      ? `<p class="place">${escapeHtml(notebook.subtitle)}</p>`
      : ""
  }<hr class="rule">${stats}${band}${notebook.sections.map(section).join("")}`;
};

/**
 * The notebook as a page made to be printed (board
 * PLANCHE-JOURNAL-PALIER3-FORME-01, section 6): black on white, a title, the
 * place as typed, a band of figures, a table of the targets whose rows are
 * never cut and whose column titles come back on the next page, the
 * conditions as label and value, « À refaire », the notes, the band of
 * photos, and a footer with the page number. No colour, no script. The
 * browser's print window saves it as a PDF.
 */
export function nightExportHtml(model) {
  let body;
  if (model.notebook) body = notebookHtml(model);
  else {
    const sections = model.sections.map(
      (section) =>
        `<section>${section.title ? `<h2>${escapeHtml(section.title)}</h2>` : ""}<ul>${section.lines
          .map((line) => `<li><span>${escapeHtml(line)}</span></li>`)
          .join("")}</ul></section>`,
    );
    body = `<h1>${escapeHtml(model.title)}</h1>${sections.join("")}`;
  }
  return `<!doctype html><html lang="${escapeHtml(model.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(model.title)}</title><style>${PRINT_STYLE(pageFooterContent(model.locale))}</style></head><body>${body}</body></html>`;
}
