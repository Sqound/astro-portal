// The part of a night a suggestion is made in. A night that is running is
// suggested from now, never from its dusk: what is already past is not
// proposed as if it were still to come. Both are pure; the span is `{ start, end }` in ISO-8601, the shape
// `autoFillNight` reads as `span`.
import { customNightSpan, customSpanOfWindow } from "./night-span.js";

const instant = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/**
 * `span` (or, without one, the night's end) narrowed to begin at `from` (epoch
 * milliseconds): the span's own start when it is later, its end (the night's)
 * kept. `span` as it was when the night cannot be read.
 */
export function suggestionSpanFrom(span, night, from) {
  const spanStart = instant(span?.start);
  const end = instant(span?.end) ?? instant(night?.end);
  if (end === null) return span ?? null;
  const floor = instant(from);
  if (floor === null) return span ?? null;
  const start = spanStart !== null && spanStart > floor ? spanStart : floor;
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
  };
}

/**
 * The span a suggestion of a night that may be running is made in: from `now`
 * to the night's end while the night runs, `null` (the whole night) before it
 * starts, and also once it is over, where nothing is left to come. `night` is
 * the dark night, `{ start, end }`.
 */
export function suggestionSpanFromNow(night, now = Date.now()) {
  const start = instant(night?.start);
  const end = instant(night?.end);
  const at = instant(now);
  if (start === null || end === null || at === null) return null;
  if (!(at > start) || !(at < end)) return null;
  return suggestionSpanFrom(null, night, at);
}

/**
 * PLANIFIER-NUIT-EN-COURS-01 (the mobile's `plannerProposalFrom`, 2026-11-29):
 * where the planner's own proposals of the plan's night may start at `now`
 * (epoch milliseconds), or `null` for the plan's span as it is. `night` is the
 * plan's dark night `{ start, end }`, `sky` its `planNightSpanSky` (`span`,
 * `start`, `end`, `darkStart`, `darkEnd`, `bounds`).
 *  - A night to come, or over: `null`, nothing changes.
 *  - The night in progress: `now`, never the dusk (the past is not proposed).
 *  - Except when the person moved the start of the night themselves (« Durée
 *    de la nuit », a custom span whose start is not the one « Définir »
 *    gives) to before `now`: that explicit choice, describing what was
 *    already done, is kept (`null`).
 */
export function plannerProposalFrom({ night, sky, now = Date.now() } = {}) {
  const start = instant(night?.start);
  const end = instant(night?.end);
  const at = instant(now);
  if (start === null || end === null || at === null) return null;
  if (!(at > start) || !(at < end)) return null;
  const customStart = instant(customSpanOfWindow(sky)?.start);
  if (customStart !== null && customStart < at) {
    const untouched = instant(customNightSpan(sky)?.start);
    if (customStart !== untouched) return null;
  }
  return at;
}

/**
 * The span the planner proposes in by itself at `now` (the suggestions and
 * their slots, a target it places): the plan's chosen `span` (`null` for the
 * whole night), narrowed to begin at `plannerProposalFrom` while the night is
 * in progress, as it is otherwise.
 */
export function plannerProposalSpan({
  span,
  night,
  sky,
  now = Date.now(),
} = {}) {
  const from = plannerProposalFrom({ night, sky, now });
  if (from === null) return span ?? null;
  return suggestionSpanFrom(span, night, from);
}

/**
 * The shortest remaining window, in minutes, a target is proposed as usual
 * with: below it the target goes to the end of the list with the time it has
 * left. The engine's own shortest slot (`autoFillRule.minimumMinutes`, 45 for a
 * photo plan, 20 for a visual one).
 */
export function shortWindowMinutes(visual) {
  return visual ? 20 : 45;
}

const minuteMs = 60000;

/**
 * The list of tonight made at `now`, when the night is running. `nowItems` is
 * the engine's list made from `now` (windows already narrowed), `nightItems`
 * the same request over the whole night; both are `items` of a proposal (each
 * with `target.id` and `bestWindow: { start, end }`), `limit` the length of a
 * page. The result keeps the order of `nowItems` except that
 *  - an item with a window left of less than `shortMinutes` goes to the end,
 *    marked `endsInMinutes` (what it has left, whole minutes, at least 1);
 *  - an item of `nightItems` the engine left out because too little of its
 *    window remains (it ends after `now`, within `shortMinutes`) is appended
 *    the same way while the page has room.
 * `fromNow` is set on an item whose window begins at `now` (the narrowed
 * start, a minute at most after it). Outside a running night, `nowItems` is
 * returned as it is. Pure; the items are copied, never changed.
 */
export function suggestionListFromNow({
  nowItems,
  nightItems = [],
  night,
  now,
  shortMinutes = 45,
  limit = 10,
}) {
  const items = Array.isArray(nowItems) ? nowItems : [];
  const start = instant(night?.start);
  const end = instant(night?.end);
  const at = instant(now);
  if (start === null || end === null || at === null) return items;
  if (!(at > start) || !(at < end)) return items;
  const windowOf = (item) => {
    const from = instant(item?.bestWindow?.start);
    const to = instant(item?.bestWindow?.end);
    return from === null || to === null ? null : { from, to };
  };
  const long = [];
  const short = [];
  const seen = new Set();
  for (const item of items) {
    seen.add(String(item?.target?.id));
    const window = windowOf(item);
    if (!window) {
      long.push(item);
      continue;
    }
    const left = (window.to - Math.max(window.from, at)) / minuteMs;
    const marked = {
      ...item,
      ...(window.from - at <= minuteMs ? { fromNow: true } : {}),
    };
    if (left < shortMinutes)
      short.push({ ...marked, endsInMinutes: Math.max(1, Math.round(left)) });
    else long.push(marked);
  }
  for (const item of Array.isArray(nightItems) ? nightItems : []) {
    if (long.length + short.length >= limit) break;
    if (seen.has(String(item?.target?.id))) continue;
    const window = windowOf(item);
    if (!window || !(window.to > at)) continue;
    const left = (window.to - at) / minuteMs;
    if (left >= shortMinutes) continue;
    seen.add(String(item?.target?.id));
    short.push({ ...item, endsInMinutes: Math.max(1, Math.round(left)) });
  }
  short.sort((a, b) => b.endsInMinutes - a.endsInMinutes);
  // VISUAL-SUGGEST-VERDICT-01: the targets of a « difficult » verdict
  // (`visualDifficult`) end the list, short windows included, each part in
  // its order.
  const listed = [...long, ...short];
  return [
    ...listed.filter((item) => item?.visualDifficult !== true),
    ...listed.filter((item) => item?.visualDifficult === true),
  ].slice(0, Math.max(limit, long.length));
}
