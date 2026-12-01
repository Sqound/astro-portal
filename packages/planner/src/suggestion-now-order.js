// CIBLES-PROPOSEES-CODE-01 (ETUDE-CIBLES-PROPOSEES-02, P8 and P10, decided by
// the owner on 22/11/2026): once the night has begun, the order a list of
// suggestions is shown in. Our note still chooses the targets (the engine's
// list, by note); this only decides which of them come first right now:
//
//   1. the targets usable now (their window, made from now, holds the present
//      moment and is not about to close) come first, the others keep their
//      own order behind them;
//   2. among the usable ones, those at `highDegrees` (40°) or more first, then
//      the lower ones;
//   3. inside each part, by the note in percent plus `altitudeWeight` (0.5)
//      times the height now, the height counted up to `altitudeCapDegrees`
//      (80°) only (no bonus near the zenith); ties go to the higher target,
//      then to the engine's rank, then to the id;
//   4. read in that order, a target takes a place at the head only when no
//      target of the head stands in its sector of `sectorDegrees` (45°) of
//      azimuth and fewer than `perType` (2) of the head are of its type; the
//      others (« held ») follow the head, in the same order.
//
// The window already says the place's mask, its minimum height, the Moon and
// the mount's limits (`withHorizonMask`): nothing here reads them again. The
// targets of a « difficult » visual verdict keep the end of the list, where
// the engine put them. Pure and deterministic: the same items, the same
// order. The phone app runs the same rule, pinned by the fixture
// `suggestion-now-order`.

export const suggestionNowRule = Object.freeze({
  // How many of the engine's list (two pages of ten) the head is chosen in.
  candidates: 20,
  highDegrees: 40,
  altitudeWeight: 0.5,
  altitudeCapDegrees: 80,
  sectorDegrees: 45,
  perSector: 1,
  perType: 2,
});

const finite = (value) => typeof value === "number" && Number.isFinite(value);

const instant = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/**
 * Where a target stands at `at` (epoch ms or ISO) from its night `series`
 * (`[{ time, altitude, azimuth }]`): the altitude and the azimuth read as
 * straight lines between the two samples around `at` (the azimuth the short
 * way round north), `null` outside the series or without a usable sample.
 */
export function suggestionPositionAt(series, at) {
  const moment = instant(at);
  if (moment === null) return null;
  const points = (Array.isArray(series) ? series : [])
    .map((point) => ({
      time: instant(point?.time),
      altitude: point?.altitude,
      azimuth: point?.azimuth,
    }))
    .filter(
      (point) =>
        point.time !== null && finite(point.altitude) && finite(point.azimuth),
    )
    .sort((left, right) => left.time - right.time);
  if (!points.length) return null;
  if (moment < points[0].time || moment > points[points.length - 1].time)
    return null;
  for (let index = 0; index < points.length; index += 1) {
    const after = points[index];
    if (moment > after.time) continue;
    if (moment === after.time || index === 0)
      return { altitude: after.altitude, azimuth: normal(after.azimuth) };
    const before = points[index - 1];
    const share = (moment - before.time) / (after.time - before.time);
    let turn = after.azimuth - before.azimuth;
    if (turn > 180) turn -= 360;
    if (turn < -180) turn += 360;
    return {
      altitude: before.altitude + (after.altitude - before.altitude) * share,
      azimuth: normal(before.azimuth + turn * share),
    };
  }
  return null;
}

function normal(azimuth) {
  const turned = azimuth % 360;
  return turned < 0 ? turned + 360 : turned;
}

/** The sector of `sectorDegrees` of azimuth `azimuth` falls in (0 to 7). */
export function suggestionSector(azimuth) {
  return Math.floor(normal(azimuth) / suggestionNowRule.sectorDegrees);
}

// Whether `item` can be pointed now: its window (made from now) begins at
// this moment and is not one of the short ones the list keeps for its end.
function usableNow(item) {
  return (
    item?.fromNow === true &&
    (item.endsInMinutes === null || item.endsInMinutes === undefined) &&
    item.visualDifficult !== true &&
    finite(item.now?.altitude) &&
    finite(item.now?.azimuth)
  );
}

// The note the line shows, in percent (its visual malus taken off); 0
// without a rated note.
function percent(item) {
  const total = Number(item?.score?.total);
  const max = Number(item?.score?.max);
  if (!Number.isFinite(total) || !(max > 0)) return 0;
  const malus = Number(item?.visualMalus);
  return (100 * total) / max - (malus > 0 ? malus : 0);
}

function key(item) {
  const rule = suggestionNowRule;
  return (
    percent(item) +
    rule.altitudeWeight * Math.min(item.now.altitude, rule.altitudeCapDegrees)
  );
}

function compare(left, right) {
  const difference = key(right) - key(left);
  if (difference !== 0) return difference < 0 ? -1 : 1;
  if (left.now.altitude !== right.now.altitude)
    return left.now.altitude > right.now.altitude ? -1 : 1;
  const leftRank = finite(left.rank) ? left.rank : Number.POSITIVE_INFINITY;
  const rightRank = finite(right.rank) ? right.rank : Number.POSITIVE_INFINITY;
  if (leftRank !== rightRank) return leftRank < rightRank ? -1 : 1;
  const leftId = String(left?.target?.id ?? "");
  const rightId = String(right?.target?.id ?? "");
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
}

/**
 * `items` (a list of suggestions made from now, each with `target.id`,
 * `type`, `score`, `rank`, `fromNow`, `endsInMinutes`, `visualMalus`,
 * `visualDifficult` and `now: { altitude, azimuth }`, its position at the
 * moment the list is made, or `null`) in the order the list shows them once
 * the night has begun. The items are returned as they are, never copied
 * nor changed.
 */
export function suggestionsNowOrder(items) {
  const rule = suggestionNowRule;
  const list = Array.isArray(items) ? items : [];
  const usable = list.filter(usableNow);
  const rest = list.filter((item) => !usableNow(item));
  const high = usable
    .filter((item) => item.now.altitude >= rule.highDegrees)
    .sort(compare);
  const low = usable
    .filter((item) => item.now.altitude < rule.highDegrees)
    .sort(compare);
  const head = [];
  const held = [];
  const sectors = new Map();
  const types = new Map();
  for (const item of [...high, ...low]) {
    const sector = suggestionSector(item.now.azimuth);
    const type = typeof item.type === "string" && item.type ? item.type : null;
    if (
      (sectors.get(sector) || 0) >= rule.perSector ||
      (type !== null && (types.get(type) || 0) >= rule.perType)
    ) {
      held.push(item);
      continue;
    }
    head.push(item);
    sectors.set(sector, (sectors.get(sector) || 0) + 1);
    if (type !== null) types.set(type, (types.get(type) || 0) + 1);
  }
  return [
    ...head,
    ...held,
    ...rest.filter((item) => item?.visualDifficult !== true),
    ...rest.filter((item) => item?.visualDifficult === true),
  ];
}

/**
 * The page `tier` of the list of tonight while the night runs: the engine's
 * pages are read two by two (1 and 2, 3 and 4…), the twenty targets of a
 * pair ordered by `suggestionsNowOrder`, the first ten on the odd page, the
 * others on the even one. `pages` is `[itemsOfTheOddPage, itemsOfTheEvenPage]`
 * (each the engine's own list from now); `seriesOf(id)` gives a target's night
 * series, `now` the moment the list is made at. Each item is returned with
 * `now` (its position then) added.
 */
export function suggestionNowPage({ pages, tier, seriesOf, now }) {
  const seen = new Set();
  const merged = [];
  for (const page of Array.isArray(pages) ? pages : [])
    for (const item of Array.isArray(page) ? page : []) {
      const id = String(item?.target?.id);
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push({
        ...item,
        now: suggestionPositionAt(seriesOf(id), now),
      });
    }
  const ordered = suggestionsNowOrder(merged);
  const odd = Number.isInteger(tier) && tier > 0 ? tier % 2 === 1 : true;
  return odd ? ordered.slice(0, 10) : ordered.slice(10, 20);
}

/** The first of the two engine pages page `tier` is made from (1, 3, 5…). */
export function suggestionNowPairStart(tier) {
  const page = Number.isInteger(tier) && tier > 0 ? tier : 1;
  return page % 2 === 1 ? page : page - 1;
}
