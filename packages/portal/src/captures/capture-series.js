import { localeEntry, shippedLocales } from "astro-contracts/locales";

/**
 * A series of poses (CAPTURES-SERIES-1): the light frames of one night and
 * one target taken with the same filter, exposure, gain and binning. Astro
 * Sync stacks one series at a time and never assembles two exposures; the
 * service keeps **one capture per session, target and series**.
 *
 * `series` as an upload declares it and a capture carries it:
 * `{ filter, exposureSeconds, gain, binning, frames, totalSeconds }` —
 * `filter` the name the frames carry (`null`: no filter), `exposureSeconds`
 * one frame's exposure (> 0), `gain` an integer or `null`, `binning` an
 * integer from 1 (1 = 1×1), `frames` and `totalSeconds` what the series
 * holds (`null` when unknown). The first four make the key; the last two
 * only describe it (a series that grows keeps its key).
 *
 * Every function here is pure: the service, the contract's cases
 * (`astro-contracts/fixtures/spec/capture-series-*.json`) and the phone read
 * the same rules.
 */

export class SeriesError extends Error {
  constructor(message) {
    super(message);
    this.name = "SeriesError";
  }
}

const SERIES_KEYS = new Set([
  "filter",
  "exposureSeconds",
  "gain",
  "binning",
  "frames",
  "totalSeconds",
]);

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The series an upload declares, checked and normalised (`SeriesError` on a
 * malformed one); `null` for `null`/`undefined` (no series: the rule of
 * before).
 */
export function seriesInput(value) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw new SeriesError("series is an object.");
  for (const key of Object.keys(value))
    if (!SERIES_KEYS.has(key))
      throw new SeriesError(`Unexpected series property "${key}".`);
  const filter = value.filter ?? null;
  if (
    filter !== null &&
    (typeof filter !== "string" ||
      filter.trim().length < 1 ||
      filter.length > 40)
  )
    throw new SeriesError("series.filter is a text of 1 to 40 characters.");
  const { exposureSeconds } = value;
  if (
    typeof exposureSeconds !== "number" ||
    !Number.isFinite(exposureSeconds) ||
    exposureSeconds <= 0 ||
    exposureSeconds > 86400
  )
    throw new SeriesError("series.exposureSeconds is more than 0 s.");
  const gain = value.gain ?? null;
  if (
    gain !== null &&
    (!Number.isSafeInteger(gain) || gain < -1000 || gain > 100000)
  )
    throw new SeriesError("series.gain is an integer or null.");
  const binning = value.binning ?? 1;
  if (!Number.isSafeInteger(binning) || binning < 1 || binning > 16)
    throw new SeriesError("series.binning is an integer from 1 to 16.");
  const frames = value.frames ?? null;
  if (
    frames !== null &&
    (!Number.isSafeInteger(frames) || frames < 1 || frames > 1_000_000)
  )
    throw new SeriesError("series.frames is a positive integer or null.");
  const totalSeconds = value.totalSeconds ?? null;
  if (
    totalSeconds !== null &&
    (typeof totalSeconds !== "number" ||
      !Number.isFinite(totalSeconds) ||
      totalSeconds < 0 ||
      totalSeconds > 100_000_000)
  )
    throw new SeriesError("series.totalSeconds is a duration or null.");
  return {
    filter: filter === null ? null : filter.trim(),
    exposureSeconds,
    gain,
    binning,
    frames,
    totalSeconds,
  };
}

/** A number written without a useless decimal part (`30`, `0.5`). */
const plain = (value) => String(Math.round(value * 1000) / 1000);

/**
 * The key of a series: filter (case-insensitive), exposure, gain and
 * binning — `IRCUT|30|200|1`; `null` without a series. Two uploads of the
 * same key go to the same capture.
 */
export function seriesKey(series) {
  if (!isObject(series)) return null;
  const exposure = Number(series.exposureSeconds);
  if (!Number.isFinite(exposure) || exposure <= 0) return null;
  const filter = (series.filter ?? "").trim().toUpperCase() || "-";
  const gain =
    series.gain === null || series.gain === undefined
      ? "-"
      : plain(Number(series.gain));
  const binning = Number(series.binning ?? 1) || 1;
  return `${filter}|${plain(exposure)}|${gain}|${binning}`;
}

/**
 * The total seconds of a series: what it says, else frames × exposure, else
 * 0 (unknown).
 */
export function seriesSeconds(series) {
  if (!isObject(series)) return 0;
  const total = Number(series.totalSeconds);
  if (series.totalSeconds !== null && Number.isFinite(total) && total >= 0)
    return total;
  const frames = Number(series.frames);
  const exposure = Number(series.exposureSeconds);
  if (Number.isFinite(frames) && Number.isFinite(exposure))
    return frames * exposure;
  return 0;
}

/**
 * The series of an image that Astro Sync named after its family
 * (`IRCUT_30s_g200_raw_strong.png`, `Ha_300s_g100_bin2_polished.png`):
 * filter, exposure, gain and binning, with neither frames nor total — or
 * `null` when the name says none. Reads the images sent before images
 * carried their series (the « Séparer par série » of a capture sent before).
 */
export function seriesFromImageName(name) {
  if (typeof name !== "string") return null;
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/\.[A-Za-z]+$/, "");
  const tokens = base.split("_");
  const at = tokens.findIndex(
    (token, index) =>
      /^\d+(?:\.\d+)?s$/.test(token) &&
      /^g-?\d+$/.test(tokens[index + 1] ?? ""),
  );
  if (at < 0) return null;
  const exposureSeconds = Number(tokens[at].slice(0, -1));
  const gain = Number(tokens[at + 1].slice(1));
  if (!(exposureSeconds > 0) || !Number.isInteger(gain)) return null;
  const bin = /^bin(\d+)(?:x\d+)?$/.exec(tokens[at + 2] ?? "");
  // The filter is the word before the exposure (`M45_2026-10-10_IRCUT_30s_…`:
  // the target and the date come first); a date or nothing there: none.
  const before = at > 0 ? tokens[at - 1] : null;
  const filter =
    !before || /^\d{4}-\d{2}-\d{2}$/.test(before) || before === "nofilter"
      ? null
      : before;
  return {
    filter,
    exposureSeconds,
    gain,
    binning: bin ? Number(bin[1]) : 1,
    frames: null,
    totalSeconds: null,
  };
}

/**
 * Whether a series read from an image's name is the same as `series`: its
 * exposure, gain and binning (a name tells its filter only roughly).
 */
export function sameNamedSeries(named, series) {
  if (!isObject(named) || !isObject(series)) return false;
  return (
    Math.abs(Number(named.exposureSeconds) - Number(series.exposureSeconds)) <
      1e-6 &&
    (named.gain ?? null) === (series.gain ?? null) &&
    Number(named.binning ?? 1) === Number(series.binning ?? 1)
  );
}

const NBSP = " ";

/** The decimal separator of a locale (`,` in French, `.` in English). */
function decimalOf(locale) {
  return (
    localeEntry(String(locale ?? "en"))?.typography?.decimalSeparator ?? "."
  );
}

/** A duration as the series writes it: `45 s`, `6 min`, `3 h 34`, `2 h`. */
export function seriesDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total < 60) return `${total}${NBSP}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}${NBSP}min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest
    ? `${hours}${NBSP}h${NBSP}${String(rest).padStart(2, "0")}`
    : `${hours}${NBSP}h`;
}

/** One frame's exposure: `30 s`, `0,5 s` in French. */
export function seriesExposure(exposureSeconds, locale = "en") {
  return `${plain(Number(exposureSeconds)).replace(".", decimalOf(locale))}${NBSP}s`;
}

/**
 * The line of a series under a capture's name (`429 × 30 s · 3 h 34`): the
 * frames when known, the exposure, the total when known.
 */
export function seriesLine(series, locale = "en") {
  if (!isObject(series)) return null;
  const exposure = seriesExposure(series.exposureSeconds, locale);
  const frames = Number.isSafeInteger(series.frames) ? series.frames : null;
  const seconds = seriesSeconds(series);
  const parts = [frames ? `${frames} × ${exposure}` : exposure];
  if (seconds > 0) parts.push(seriesDuration(seconds));
  return parts.join(" · ");
}

/**
 * The title the service generates for a capture of a series
 * (`M45 · 429 × 30 s · 3 h 34`): the target's name, then the series line.
 * The owner's title, when written, takes its place on every screen.
 */
export function seriesTitle({ target, series, locale = "en" }) {
  const line = seriesLine(series, locale);
  if (!line) return null;
  const name = typeof target === "string" ? target.trim() : "";
  return name ? `${name} · ${line}` : line;
}

/** The generated title in every language the service ships. */
export function seriesTitles({ target, series }) {
  if (!isObject(series)) return null;
  return Object.fromEntries(
    shippedLocales().map((locale) => [
      locale,
      seriesTitle({ target, series, locale }),
    ]),
  );
}

/**
 * The main capture of a target in a session (decision 3): the one the owner
 * chose (`targetMain: true`), else the one of the longest series in total
 * seconds, the oldest at equal time. `captures`: `[{ id, createdAt, series,
 * targetMain }]` of one session and one target. Answers its `id`, or `null`
 * for none.
 */
export function targetMainCaptureId(captures) {
  if (!Array.isArray(captures) || !captures.length) return null;
  const chosen = captures.filter((capture) => capture.targetMain === true);
  const pool = chosen.length ? chosen : captures;
  const sorted = [...pool].sort((a, b) => {
    const byTime = seriesSeconds(b.series) - seriesSeconds(a.series);
    if (byTime) return byTime;
    const byDate = String(a.createdAt ?? "").localeCompare(
      String(b.createdAt ?? ""),
    );
    return byDate || String(a.id).localeCompare(String(b.id));
  });
  return sorted[0].id;
}

/**
 * The captures a space counts for `capture.count_limit` (decision 1): one
 * per session and target, whatever its series — two series of M45 of one
 * night count as one. A capture without a session or target (a definition,
 * an image of a multi-night plan) counts alone. `captures`: `[{ id,
 * sessionId, targetIds, projectId }]`.
 */
export function countedCaptures(captures) {
  const groups = new Set();
  for (const capture of captures ?? []) groups.add(countGroupOf(capture));
  return groups.size;
}

/** The group a capture counts in (`countedCaptures`). */
export function countGroupOf(capture) {
  const target = capture?.targetIds?.[0] ?? capture?.targetId ?? null;
  if (capture?.sessionId && target && !capture?.projectId)
    return `night:${capture.sessionId}:${target}`;
  return `capture:${capture?.id}`;
}

/**
 * Where an upload of a session and a target goes (the rule of one capture
 * per session, target and series). `captures`: the captures of that session
 * and target that already have an image, `[{ id, createdAt, series,
 * targetMain, mainImageName }]`; `series`: what the upload declares (`null`
 * for a client that sends none). Answers:
 *
 * - `{ captureId, adopt: false }`: the capture of the same series;
 * - `{ captureId, adopt: true }`: a capture without a series (sent before, or
 *   by a phone) whose main image is of that series or says none — it takes
 *   the series;
 * - `{ captureId: null }`: a new capture (a new series);
 * - without a series: the main capture of the target (`targetMainCaptureId`),
 *   which is the only one as long as nothing sent a series — the rule of
 *   before.
 */
export function captureForUpload({ captures, series }) {
  const held = Array.isArray(captures) ? captures : [];
  if (!held.length) return { captureId: null, adopt: false };
  const key = seriesKey(series);
  if (!key) return { captureId: targetMainCaptureId(held), adopt: false };
  const byDate = [...held].sort(
    (a, b) =>
      String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) ||
      String(a.id).localeCompare(String(b.id)),
  );
  const same = byDate.find((capture) => seriesKey(capture.series) === key);
  if (same) return { captureId: same.id, adopt: false };
  const open = byDate.find((capture) => {
    if (seriesKey(capture.series)) return false;
    const named = seriesFromImageName(capture.mainImageName);
    return named === null || sameNamedSeries(named, series);
  });
  if (open) return { captureId: open.id, adopt: true };
  return { captureId: null, adopt: false };
}

/**
 * The plan of « Séparer par série » for a capture (decision 5, variant B):
 * which images leave for which series. `images`: `[{ id, main,
 * originalName, series }]` (`series` the one the image was sent with, else
 * read from its name); `captureSeries`: the capture's own. The capture keeps
 * the series of its main image (or its own); each other series named by an
 * image goes to a capture of its own; an image whose series is unknown
 * stays. Answers `{ keeps, groups: [{ key, series, imageIds }] }`, `groups`
 * empty when there is nothing to separate (one series or none known).
 */
export function separationPlan({ images, captureSeries = null }) {
  const list = Array.isArray(images) ? images : [];
  const seriesOf = (image) =>
    seriesKey(image.series)
      ? image.series
      : seriesFromImageName(image.originalName);
  const main = list.find((image) => image.main) ?? null;
  const keeps =
    (main && seriesOf(main)) ??
    (seriesKey(captureSeries) ? captureSeries : null);
  const keptKey = seriesKey(keeps);
  const groups = new Map();
  for (const image of list) {
    const series = seriesOf(image);
    const key = seriesKey(series);
    if (!key || key === keptKey || image.main) continue;
    if (!groups.has(key)) groups.set(key, { key, series, imageIds: [] });
    groups.get(key).imageIds.push(image.id);
  }
  const sorted = [...groups.values()].sort((a, b) =>
    a.key.localeCompare(b.key),
  );
  if (keptKey) return { keeps, groups: sorted };
  if (sorted.length < 2) return { keeps: null, groups: [] };
  // A main image whose series is unknown: the capture keeps the series that
  // holds the most images (the first by key at a tie), the others leave.
  const kept = [...sorted].sort(
    (a, b) => b.imageIds.length - a.imageIds.length,
  )[0];
  return {
    keeps: kept.series,
    groups: sorted.filter((group) => group !== kept),
  };
}

/** How many series an owner sees in a capture (« 2 séries de poses »). */
export function seriesCountOf({ images, captureSeries = null }) {
  const plan = separationPlan({ images, captureSeries });
  return plan.groups.length + (plan.keeps ? 1 : 0);
}

/**
 * The generated title of a capture in `locale` (`generatedTitle` as the
 * service serves it, one text per language), English where the language
 * lacks it; `null` for a capture without a series.
 */
export function generatedTitleOf(capture, locale = "en") {
  const titles = capture?.generatedTitle;
  if (!isObject(titles)) return null;
  const text = titles[locale] ?? titles.en ?? Object.values(titles)[0];
  return typeof text === "string" && text.trim() ? text : null;
}

/**
 * The role of a capture among the captures of its target in its session
 * (CAPTURES-SERIES-2, pills of planches 1 to 3): `"main"` (« Principale de
 * la cible ») or `"secondary"` (« Série secondaire ») for a capture of a
 * series, `null` for a capture without one (no pill: the screens of before).
 */
export function seriesRoleOf(capture) {
  if (!isObject(capture?.series)) return null;
  if (capture.targetMain === true) return "main";
  if (capture.targetMain === false) return "secondary";
  return null;
}

/**
 * The series a line of « Intégrations » describes (`{ filter, frameCount,
 * exposureSeconds, gain, integrationSeconds }`), for the sheet of
 * « Séparer par série »: the line of the same exposure, gain and filter.
 */
function lineOfSeries(series, lines) {
  const list = Array.isArray(lines) ? lines : [];
  const same = list.filter(
    (line) =>
      Math.abs(Number(line?.exposureSeconds) - Number(series.exposureSeconds)) <
        1e-6 &&
      (series.gain === null ||
        series.gain === undefined ||
        line?.gain === null ||
        line?.gain === undefined ||
        Number(line.gain) === Number(series.gain)),
  );
  if (same.length < 2) return same[0] ?? null;
  const filter = (series.filter ?? "").trim().toUpperCase();
  return (
    same.find(
      (line) =>
        String(line.filter ?? "")
          .trim()
          .toUpperCase() === filter,
    ) ?? same[0]
  );
}

/**
 * What the sheet « Séparer cette capture par série ? » says (planche 5,
 * variant B): the series the capture keeps and the ones that leave, each
 * with its frames and total when the capture's lines tell them, and how
 * many images go with it. `images`, `captureSeries` as `separationPlan`;
 * `lines` the capture's lines of « Intégrations ». `null` when there is
 * nothing to separate.
 */
export function separationSummary({ images, captureSeries = null, lines }) {
  const list = Array.isArray(images) ? images : [];
  const plan = separationPlan({ images: list, captureSeries });
  if (!plan.keeps || !plan.groups.length) return null;
  const described = (series, imageCount) => {
    const line = lineOfSeries(series, lines);
    const frames = Number.isSafeInteger(series.frames)
      ? series.frames
      : Number.isSafeInteger(line?.frameCount)
        ? line.frameCount
        : null;
    const total =
      seriesSeconds(series) || Number(line?.integrationSeconds) || 0;
    return {
      series: {
        ...series,
        filter: series.filter ?? line?.filter ?? null,
        frames,
        totalSeconds: total > 0 ? total : null,
      },
      imageCount,
    };
  };
  const leaving = new Set(plan.groups.flatMap((group) => group.imageIds));
  return {
    keeps: described(
      plan.keeps,
      list.filter((image) => !leaving.has(image.id)).length,
    ),
    leaves: plan.groups.map((group) =>
      described(group.series, group.imageIds.length),
    ),
  };
}

/**
 * One series as the sheet of « Séparer par série » names it: `IRCUT 30 s ×
 * 429` (the filter when known, the exposure, the frames when known).
 */
export function seriesName(series, locale = "en") {
  if (!isObject(series)) return "";
  const exposure = seriesExposure(series.exposureSeconds, locale);
  const frames = Number.isSafeInteger(series.frames) ? series.frames : null;
  return [series.filter, frames ? `${exposure} × ${frames}` : exposure]
    .filter(Boolean)
    .join(" ");
}

/**
 * Rows of captures (`{ id, session_id, target_id, project_id, created_at,
 * series_json, target_main }`, newest first) with, inside each session and
 * target that has several captures of series, the main capture of the target
 * first (decision 3 of CAPTURES-SERIES-1: « la principale passe la première
 * dans la galerie privée »), the group keeping the place of its newest row.
 * Rows without a series keep their order.
 */
export function mainCaptureFirst(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const parse = (text) => {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const groupOf = (row) =>
    row.series_json && row.session_id && row.target_id && !row.project_id
      ? `${row.session_id}:${row.target_id}`
      : null;
  const groups = new Map();
  for (const row of list) {
    const key = groupOf(row);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const placed = new Set();
  const out = [];
  for (const row of list) {
    const key = groupOf(row);
    if (!key) {
      out.push(row);
      continue;
    }
    if (placed.has(key)) continue;
    placed.add(key);
    const members = groups.get(key);
    const mainId = targetMainCaptureId(
      members.map((member) => ({
        id: member.id,
        createdAt: member.created_at,
        series: parse(member.series_json),
        targetMain: Number(member.target_main) === 1,
      })),
    );
    out.push(
      ...members.filter((member) => member.id === mainId),
      ...members.filter((member) => member.id !== mainId),
    );
  }
  return out;
}

/**
 * A series read from an image's name (no frames, no total) with the frames
 * and total of the capture's line of the same exposure and gain (CAPTURES-
 * SERIES-2: « Séparer par série » names « M45 · 36 × 10 s · 6 min », not
 * « M45 · 10 s »). `lines`: `[{ filter, frameCount, exposureSeconds, gain,
 * integrationSeconds }]`. A series that knows its figures keeps them.
 */
export function seriesWithLineFigures(series, lines) {
  if (!isObject(series)) return series;
  const line = lineOfSeries(series, lines);
  if (!line) return series;
  const frames =
    series.frames ??
    (Number.isSafeInteger(line.frameCount) && line.frameCount > 0
      ? line.frameCount
      : null);
  const total =
    series.totalSeconds ??
    (Number(line.integrationSeconds) > 0
      ? Number(line.integrationSeconds)
      : frames
        ? frames * Number(series.exposureSeconds)
        : null);
  return {
    ...series,
    filter: series.filter ?? (line.filter || null),
    frames,
    totalSeconds: total,
  };
}
