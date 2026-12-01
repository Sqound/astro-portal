// JOURNAL-COMPLET-CODE-01 (tier 1): what a
// night lived, in a few facts, read from what is already stored: the sky it
// went through, its pauses, its incidents and its note. Nothing is entered for
// it and no field of the contract is added. The phone app has its twin: the
// facts are the same, the sentences are written here in the page's language.
//
// Two readers: the card of the Journal's list (`digest`, worked out where the
// page is made from the night's events and note, and handed to the card) and
// the three cards of the page of a session under its figures (« Note de la
// nuit », « Conditions vécues », « Ce qui a coincé »). A card exists only
// when the night has something to say: no empty card.

import { message } from "../../i18n.js";
import { clockText, durationText } from "../../written-forms.js";
import { nightPassages, sessionReports } from "./session-page-model.js";

const fill = (template, values) =>
  Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value ?? "")),
    template,
  );

/** The three states of the sky a night goes through. */
export function skyStateOf(wire) {
  if (wire === "clear" || wire === "mostly_clear") return "clear";
  if (wire === "cloudy" || wire === "mostly_cloudy" || wire === "overcast")
    return "cloudy";
  return "hazy";
}

const INCIDENT_KINDS = new Set(["incident", "guidingTimeout", "guidingSpikes"]);

/**
 * The digest of a night from its reports (`sessionReports`): `{ note, sky:
 * [{ sky, at }], pauseCount, pausedMs, incidentCount, words }`. `note` is the
 * night's own note when `note` is given (`night.notes`), else the last note
 * said on the whole night; the notes of a target are searched (`words`), never
 * quoted.
 */
export function nightDigestOfReports(reports, { note = null } = {}) {
  const sorted = [...reports].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const sky = [];
  const words = [];
  let pauseCount = 0;
  let pausedMs = 0;
  let incidentCount = 0;
  let wholeNightNote = null;
  for (const report of sorted) {
    if (report.kind === "sky") {
      // A condition that names no sky (only a seeing, a wind) changes none.
      if (report.sky) {
        const state = skyStateOf(report.sky);
        if (!sky.length || sky[sky.length - 1].sky !== state)
          sky.push({ sky: state, at: report.at });
      }
      if (report.text) words.push(report.text);
    } else if (report.kind === "pause") {
      pauseCount += 1;
      if (report.until !== null && report.until > report.at)
        pausedMs += report.until - report.at;
    } else if (INCIDENT_KINDS.has(report.kind)) {
      incidentCount += 1;
      if (report.text) words.push(report.text);
    } else if (report.kind === "note") {
      const text = String(report.text ?? "").trim();
      if (text) {
        words.push(text);
        if (!report.targetKey) wholeNightNote = text;
      }
    }
  }
  const own = typeof note === "string" ? note.trim() : "";
  if (own) words.push(own);
  return {
    note: own || wholeNightNote,
    sky,
    pauseCount,
    pausedMs,
    incidentCount,
    words: words.join(" "),
  };
}

/** The digest of a night from its (effective) events and its note. */
export function nightDigestOfEvents(
  events = [],
  { note = null, windowEnd = null } = {},
) {
  const reports = sessionReports({
    events,
    passages: nightPassages(events, windowEnd),
    windowEnd,
  });
  return nightDigestOfReports(reports, { note });
}

/** Whether the night has nothing to say of the three facts and no note. */
export const digestIsEmpty = (digest) =>
  !digest ||
  (!digest.note &&
    !digest.sky.length &&
    digest.pauseCount === 0 &&
    digest.incidentCount === 0);

const SKY_WORDS = {
  clear: "journalDigestSkyClear",
  hazy: "journalDigestSkyHazy",
  cloudy: "journalDigestSkyCloudy",
};

function pluralKey(locale, key, count) {
  const category = new Intl.PluralRules(locale).select(count);
  const suffix = { one: "One", few: "Few" }[category];
  return suffix ? `${key}${suffix}` : key;
}

const countedWith = (locale, key, count, values = {}) =>
  fill(message(locale, pluralKey(locale, key, count)), {
    count: new Intl.NumberFormat(locale).format(count),
    ...values,
  });

/** « Ciel dégagé puis voilé vers 23:10 »; `null` when the sky was never said. */
export function digestSkySentence(digest, locale, zone = null) {
  if (!digest?.sky?.length) return null;
  // The hours of the place when it has a zone, else UTC said once more at
  // the end of the hour (the rule of the place without a time zone).
  const utc = !zone || zone === "UTC";
  const at = (instant) =>
    `${clockText(new Date(instant).toISOString(), utc ? "UTC" : zone)}${utc ? " UTC" : ""}`;
  const [first, ...changes] = digest.sky;
  return [
    fill(message(locale, "journalDigestSky"), {
      state: message(locale, SKY_WORDS[first.sky]),
    }),
    ...changes.map((change) =>
      fill(message(locale, "journalDigestSkyThen"), {
        state: message(locale, SKY_WORDS[change.sky]),
        time: at(change.at),
      }),
    ),
  ].join(" ");
}

/** « 1 pause de 11 min », « 2 pauses, 25 min en tout »; `null` without pause. */
export function digestPausesSentence(digest, locale) {
  if (!digest?.pauseCount) return null;
  const minutes = Math.max(1, Math.round(digest.pausedMs / 60000));
  return countedWith(locale, "journalDigestPauses", digest.pauseCount, {
    duration: durationText(minutes, locale),
  });
}

/** « 2 incidents »; `null` without one. */
export function digestIncidentsSentence(digest, locale) {
  if (!digest?.incidentCount) return null;
  return countedWith(locale, "journalDigestIncidents", digest.incidentCount);
}

/**
 * « Ciel dégagé puis voilé vers 23:10 · 1 pause de 11 min · 2 incidents »;
 * `null` when the night said none of the three.
 */
export function digestLine(digest, locale, zone = null) {
  const parts = [
    digestSkySentence(digest, locale, zone),
    digestPausesSentence(digest, locale),
    digestIncidentsSentence(digest, locale),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * The targets a night marks « À refaire », each as its sentence:
 * « IC 1805 · à refaire : 128 poses rejetées » (the reason is optional).
 * `targets` are the lines' targets (`target.redo`, `target.redoReason`).
 */
export function redoEntries(targets = [], locale = "en") {
  return targets
    .filter((target) => target?.redo === true && target.state !== "removed")
    .map((target) => {
      const reason = String(target.redoReason ?? "").trim();
      const label = target.label ?? target.targetId ?? "";
      return {
        targetId: target.targetId ?? null,
        label,
        reason,
        line: fill(message(locale, reason ? "redoLineReason" : "redoLine"), {
          target: label,
          reason,
        }),
      };
    });
}

export const redoSentences = (targets = [], locale = "en") =>
  redoEntries(targets, locale).map((entry) => entry.line);

/** The note as a quotation of the page's language. */
export const quoteNote = (text, locale) =>
  fill(message(locale, "journalNoteQuote"), { text });

/** The words a search of the Journal reads in a line. */
export function journalSearchText(item, digest = null) {
  return fold(
    [
      ...(item.targets ?? [])
        .filter((target) => target.state !== "removed")
        .map((target) => target.label),
      item.placeName,
      item.title,
      item.planName,
      item.projectName,
      digest?.words,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

/** A text read for a search: lower case, accents dropped, spaces folded. */
export function fold(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a line passes the search, the target and the place of the filters
 * (`q`, `target`, `place`): every word of the search must be found.
 */
export function journalLineMatches(item, filters, digest = null) {
  if (
    filters.target &&
    !(item.targets ?? []).some(
      (target) =>
        target.state !== "removed" &&
        fold(target.label) === fold(filters.target),
    )
  )
    return false;
  if (filters.place && fold(item.placeName) !== fold(filters.place))
    return false;
  const words = fold(filters.q).split(" ").filter(Boolean);
  if (words.length) {
    const hay = journalSearchText(item, digest);
    if (!words.every((word) => hay.includes(word))) return false;
  }
  return true;
}

/** The distinct targets of the lines, in code point order. */
export function journalTargetChoices(items = []) {
  const byKey = new Map();
  for (const item of items)
    for (const target of item.targets ?? [])
      if (target.state !== "removed" && target.label)
        if (!byKey.has(fold(target.label)))
          byKey.set(fold(target.label), target.label);
  return [...byKey.values()].sort();
}

/** The distinct places of the lines, in code point order. */
export function journalPlaceChoices(items = []) {
  const byKey = new Map();
  for (const item of items) {
    const name = String(item.placeName ?? "").trim();
    if (name && !byKey.has(fold(name))) byKey.set(fold(name), name);
  }
  return [...byKey.values()].sort();
}
