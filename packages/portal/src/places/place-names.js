// Reduced GeoNames gazetteer ("place names"): towns and villages with their
// names in the planned languages, a position and a time zone, kept in one
// read-only SQLite file. It backs the last-resort stage of the address search
// (see ../planner/geocoder-offline.js) and is also offered as an optional
// offline-pack component (see ../offline-pack/place-names.js).
//
// Source: GeoNames (https://www.geonames.org/), Creative Commons Attribution
// 4.0. The file is an adaptation of the `cities*` dumps and their alternate
// names; `metadata` states the source, the licence and the extraction date.
import { DatabaseSync } from "node:sqlite";

export const placeNamesFormat = 1;
export const placeNamesFileName = "place-names.sqlite";
export const placeNamesAttribution = "GeoNames, geonames.org";
export const placeNamesLicense = "CC BY 4.0";
export const placeNamesLicenseUrl =
  "https://creativecommons.org/licenses/by/4.0/";

// One bit per language in `names.langs` / `names.display`. `local` is the
// name GeoNames itself uses for the place, `ascii` its plain-ASCII spelling.
const BITS = Object.freeze({
  fr: 1,
  en: 2,
  ja: 4,
  de: 8,
  es: 16,
  it: 32,
  "pt-BR": 64,
  ru: 128,
  "zh-Hans": 256,
  "zh-Hant": 512,
  local: 1024,
  ascii: 2048,
});
export const PLACE_NAME_BITS = BITS;
/**
 * The ten languages of the application, in the fixed order of their bits (the
 * file's format): read from [BITS], not written as a second list (the locale
 * registry is the only literal list of the shipped locales; the tests check
 * that this one covers it).
 */
export const PLACE_NAME_LOCALES = Object.freeze(
  Object.keys(BITS).filter((key) => key !== "local" && key !== "ascii"),
);
const ALL_LOCALE_BITS = PLACE_NAME_LOCALES.reduce(
  (mask, locale) => mask | BITS[locale],
  0,
);

/** The bit of a locale tag (`pt-BR`, `zh-Hant`, a bare `zh`...), 0 if none. */
export function placeNameLocaleBit(locale) {
  const tag = String(locale ?? "");
  if (BITS[tag] && PLACE_NAME_LOCALES.includes(tag)) return BITS[tag];
  const lower = tag.toLowerCase();
  if (lower === "pt" || lower.startsWith("pt-")) return BITS["pt-BR"];
  if (
    lower === "zh-hant" ||
    lower === "zh-tw" ||
    lower === "zh-hk" ||
    lower === "zh-mo"
  )
    return BITS["zh-Hant"];
  if (lower === "zh" || lower.startsWith("zh-")) return BITS["zh-Hans"];
  const base = lower.split(/[-_]/)[0];
  return PLACE_NAME_LOCALES.includes(base) ? BITS[base] : 0;
}

/**
 * How a language code of GeoNames' alternate names lands in the ten locales:
 * `{ bits, specific }`, or `null` for a language that is not kept. A bare
 * `pt` and a bare `zh` do not say which variant they are (Brazilian or
 * European Portuguese, Simplified or Traditional Chinese): they are kept for
 * both Chinese scripts and for pt-BR, but a name tagged for exactly one
 * variant always wins as the name to show.
 */
export function geonamesLanguage(code) {
  const tag = String(code ?? "").trim();
  switch (tag) {
    case "pt-BR":
      return { bits: BITS["pt-BR"], specific: true };
    case "pt":
      return { bits: BITS["pt-BR"], specific: false };
    case "zh":
      return { bits: BITS["zh-Hans"] | BITS["zh-Hant"], specific: false };
    case "zh-Hans":
    case "zh-CN":
    case "zh-SG":
    case "zh-MY":
      return { bits: BITS["zh-Hans"], specific: true };
    case "zh-Hant":
    case "zh-TW":
    case "zh-HK":
    case "zh-MO":
      return { bits: BITS["zh-Hant"], specific: true };
    case "fr":
    case "en":
    case "ja":
    case "de":
    case "es":
    case "it":
    case "ru":
      return { bits: BITS[tag], specific: true };
    default: {
      // A regional variant of a language kept as is (en-GB, de-CH, fr-CA).
      const match = /^(fr|en|de|es|it)-[A-Za-z]{2}$/.exec(tag);
      return match ? { bits: BITS[match[1]], specific: true } : null;
    }
  }
}

const FOLDS = new Map([
  ["ß", "ss"],
  ["æ", "ae"],
  ["œ", "oe"],
  ["ø", "o"],
  ["đ", "d"],
  ["ł", "l"],
  ["ð", "d"],
  ["þ", "th"],
  ["ı", "i"],
]);

/**
 * The search key of a name: lower case, accents and punctuation gone, spaces
 * collapsed. The Japanese voicing marks are kept (が is not か); Han
 * characters are left as written (Simplified and Traditional are not folded).
 */
export function placeNameKey(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/(?![゙゚])\p{M}/gu, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ßæœøđłðþı]/g, (character) => FOLDS.get(character))
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
}

/** The first key above every key that starts with `prefix`. */
export function placeNameKeyUpperBound(prefix) {
  return `${prefix}\u{10ffff}`;
}

const DEGREE_UNITS = 100_000;
const toUnits = (degrees) => Math.round(degrees * DEGREE_UNITS);
const fromUnits = (units) => units / DEGREE_UNITS;

const SCHEMA = [
  "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID",
  "CREATE TABLE zones (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
  "CREATE TABLE regions (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
  // lat / lon in 1e-5 degrees (about one metre).
  "CREATE TABLE places (id INTEGER PRIMARY KEY, lat INTEGER NOT NULL, lon INTEGER NOT NULL, country TEXT NOT NULL, region INTEGER, population INTEGER NOT NULL, zone INTEGER NOT NULL)",
  // One row per distinct search key of a place. `langs`: the languages the
  // spelling belongs to; `display`: the languages the place is shown under
  // this spelling in (every language has exactly one such row per place).
  "CREATE TABLE names (place_id INTEGER NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, langs INTEGER NOT NULL, display INTEGER NOT NULL, PRIMARY KEY (place_id, name)) WITHOUT ROWID",
  "CREATE INDEX names_key ON names (key, place_id, langs)",
  "CREATE INDEX places_lat ON places (lat)",
];

// What a reader of each language sees when the place has no name in its
// language: the English name for the Latin-script languages (far likelier to
// be readable than a local Arabic or Thai name), else the local name.
const DISPLAY_FALLBACK = Object.freeze({
  fr: ["en"],
  de: ["en"],
  es: ["en"],
  it: ["en"],
  "pt-BR": ["en"],
});

function candidateRank(candidate) {
  // Lower is better: a name tagged for exactly the variant, then the
  // preferred one, then not a short form, then GeoNames' own order.
  return (
    (candidate.specific ? 0 : 8) +
    (candidate.preferred ? 0 : 4) +
    (candidate.short ? 2 : 0)
  );
}

/**
 * Builds the SQLite file at `output` from three GeoNames dumps, each given as
 * a function returning lines (an array, or an async iterable such as a
 * readline stream). The function is called only when its input is read: a
 * stream opened earlier would lose the lines emitted before anyone listened.
 * A test feeds a few rows, the build script a streamed 780 MB file. The bytes
 * depend only on the input.
 *
 * @param {{
 *   output: string,
 *   cities: () => AsyncIterable<string> | Iterable<string>,
 *   alternates: () => AsyncIterable<string> | Iterable<string>,
 *   admin1: () => AsyncIterable<string> | Iterable<string>,
 *   source: { file: string, date: string, url?: string },
 * }} input
 */
export async function buildPlaceNames({
  output,
  cities,
  alternates,
  admin1,
  source,
}) {
  const regionNames = new Map();
  for await (const line of admin1()) {
    const [code, name] = line.split("\t");
    if (code && name) regionNames.set(code, name);
  }

  const places = new Map();
  for await (const line of cities()) {
    if (!line) continue;
    const f = line.split("\t");
    const id = Number(f[0]);
    const latitude = Number(f[4]);
    const longitude = Number(f[5]);
    if (
      !Number.isInteger(id) ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    )
      continue;
    places.set(id, {
      id,
      name: f[1],
      ascii: f[2],
      latitude,
      longitude,
      country: f[8],
      region: regionNames.get(`${f[8]}.${f[10]}`) ?? null,
      population: Number(f[14]) || 0,
      zone: f[17] || "",
      // locale bit -> candidates; every name with its language bits
      names: [],
    });
  }

  for await (const line of alternates()) {
    const f = line.split("\t");
    const place = places.get(Number(f[1]));
    if (!place) continue;
    const language = geonamesLanguage(f[2]);
    if (!language || !f[3]) continue;
    // Historic and colloquial spellings are not what a person types.
    if (f[6] === "1" || f[7] === "1") continue;
    place.names.push({
      name: f[3],
      bits: language.bits,
      specific: language.specific,
      preferred: f[4] === "1",
      short: f[5] === "1",
    });
  }

  const database = new DatabaseSync(output);
  try {
    database.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;");
    for (const statement of SCHEMA) database.exec(statement);
    const zoneIds = new Map();
    const regionIds = new Map();
    const insertZone = database.prepare(
      "INSERT INTO zones (id, name) VALUES (?, ?)",
    );
    const insertRegion = database.prepare(
      "INSERT INTO regions (id, name) VALUES (?, ?)",
    );
    const insertPlace = database.prepare(
      "INSERT INTO places (id, lat, lon, country, region, population, zone) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const insertName = database.prepare(
      "INSERT INTO names (place_id, key, name, langs, display) VALUES (?, ?, ?, ?, ?)",
    );
    const idFor = (map, insert, value) => {
      if (!map.has(value)) {
        map.set(value, map.size + 1);
        insert.run(map.size, value);
      }
      return map.get(value);
    };

    database.exec("BEGIN");
    const counts = { places: 0, names: 0, perLocale: {} };
    for (const locale of PLACE_NAME_LOCALES) counts.perLocale[locale] = 0;
    for (const place of [...places.values()].sort((a, b) => a.id - b.id)) {
      // Every distinct spelling of the place, with the languages it belongs
      // to (two spellings may share a search key: "Tōkyō" and "Tokyo").
      const spellings = new Map();
      const add = (name, bits) => {
        if (!placeNameKey(name)) return;
        const existing = spellings.get(name);
        if (existing) existing.langs |= bits;
        else spellings.set(name, { name, langs: bits, display: 0 });
      };
      add(place.name, BITS.local);
      add(place.ascii, BITS.ascii);
      for (const entry of place.names) add(entry.name, entry.bits);

      // The spelling each language is shown the place under.
      const best = (bit) =>
        place.names
          .filter((entry) => entry.bits & bit)
          .map((entry, order) => ({ ...entry, order }))
          .sort(
            (a, b) => candidateRank(a) - candidateRank(b) || a.order - b.order,
          )[0];
      for (const locale of PLACE_NAME_LOCALES) {
        const own = best(BITS[locale]);
        if (own) counts.perLocale[locale] += 1;
        let chosen = own?.name;
        if (!chosen)
          for (const fallback of DISPLAY_FALLBACK[locale] ?? []) {
            chosen = best(BITS[fallback])?.name;
            if (chosen) break;
          }
        const entry =
          spellings.get(chosen ?? place.name) ?? spellings.get(place.name);
        if (entry) entry.display |= BITS[locale];
      }

      insertPlace.run(
        place.id,
        toUnits(place.latitude),
        toUnits(place.longitude),
        place.country,
        place.region ? idFor(regionIds, insertRegion, place.region) : null,
        place.population,
        idFor(zoneIds, insertZone, place.zone),
      );
      for (const entry of spellings.values()) {
        insertName.run(
          place.id,
          placeNameKey(entry.name),
          entry.name,
          entry.langs,
          entry.display,
        );
        counts.names += 1;
      }
      counts.places += 1;
    }
    const meta = database.prepare(
      "INSERT INTO metadata (key, value) VALUES (?, ?)",
    );
    const metadata = {
      format: String(placeNamesFormat),
      kind: "place-names",
      source: "GeoNames",
      sourceUrl: source.url ?? "https://www.geonames.org/",
      sourceFile: source.file,
      sourceDate: source.date,
      license: placeNamesLicense,
      licenseUrl: placeNamesLicenseUrl,
      attribution: placeNamesAttribution,
      locales: PLACE_NAME_LOCALES.join(","),
      places: String(counts.places),
      names: String(counts.names),
    };
    for (const [key, value] of Object.entries(metadata)) meta.run(key, value);
    database.exec("COMMIT");
    database.exec("VACUUM");
    return { ...counts, metadata };
  } finally {
    database.close();
  }
}

const EARTH_RADIUS_KM = 6371.0088;

/** Great-circle distance in kilometres. */
export function distanceKilometres(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Opens a place-names file read-only. Throws when the file is not one (wrong
 * kind or format), so a caller can treat that like an absent file.
 */
export function openPlaceNames(path) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const metadata = Object.fromEntries(
      database
        .prepare("SELECT key, value FROM metadata")
        .all()
        .map((row) => [row.key, row.value]),
    );
    if (
      metadata.kind !== "place-names" ||
      Number(metadata.format) !== placeNamesFormat
    )
      throw new Error("Not a place-names file.");
    const regions = new Map(
      database
        .prepare("SELECT id, name FROM regions")
        .all()
        .map((row) => [row.id, row.name]),
    );
    const zones = new Map(
      database
        .prepare("SELECT id, name FROM zones")
        .all()
        .map((row) => [row.id, row.name]),
    );
    const placeById = database.prepare(
      "SELECT id, lat, lon, country, region, population, zone FROM places WHERE id = ?",
    );
    const displayFor = database.prepare(
      "SELECT name FROM names WHERE place_id = ? AND (display & ?) != 0 LIMIT 1",
    );
    const exactRows = database.prepare(
      "SELECT place_id, langs FROM names WHERE key = ?",
    );
    const prefixRows = database.prepare(
      "SELECT place_id, langs FROM names WHERE key >= ? AND key < ?",
    );
    const populationOf = database.prepare(
      "SELECT population FROM places WHERE id = ?",
    );
    const band = database.prepare(
      "SELECT id, lat, lon FROM places WHERE lat >= ? AND lat <= ?",
    );

    const describe = (row, locale) => {
      const bit = placeNameLocaleBit(locale) || BITS.en;
      const shown =
        displayFor.get(row.id, bit)?.name ??
        displayFor.get(row.id, BITS.local)?.name ??
        "";
      return {
        id: row.id,
        name: shown,
        latitude: fromUnits(row.lat),
        longitude: fromUnits(row.lon),
        country: row.country,
        region: row.region ? (regions.get(row.region) ?? null) : null,
        population: row.population,
        timeZone: zones.get(row.zone) || null,
      };
    };

    return {
      metadata,
      /**
       * Places whose name starts with `query` (or equals it), best first: a
       * name in the reader's language before one in another language, an
       * exact name before a longer one, then the larger population.
       */
      search(query, locale, limit = 10) {
        const key = placeNameKey(String(query ?? "").split(",")[0]);
        if (!key) return [];
        const bit = placeNameLocaleBit(locale);
        const best = new Map();
        const consider = (rows, exact) => {
          for (const row of rows) {
            const rank = (exact ? 0 : 2) + (row.langs & bit ? 0 : 1);
            const known = best.get(row.place_id);
            if (known === undefined || rank < known)
              best.set(row.place_id, rank);
          }
        };
        consider(exactRows.all(key), true);
        consider(prefixRows.all(key, placeNameKeyUpperBound(key)), false);
        return [...best.entries()]
          .map(([id, rank]) => ({
            id,
            rank,
            population: populationOf.get(id)?.population ?? 0,
          }))
          .sort(
            (a, b) =>
              a.rank - b.rank || b.population - a.population || a.id - b.id,
          )
          .slice(0, limit)
          .map((entry) => describe(placeById.get(entry.id), locale));
      },
      /**
       * The place nearest to a point, with its distance in kilometres, or
       * `null` beyond `maxKilometres`.
       */
      nearest(latitude, longitude, locale, maxKilometres = 500) {
        const point = { latitude, longitude };
        let best = null;
        // Widen the latitude band until a place is found whose distance is
        // certainly the smallest (a band of d degrees holds everything
        // within d * 111 km of the point's parallel).
        for (const radius of [0.25, 1, 4, 16, 64, 180]) {
          const rows = band.all(
            toUnits(Math.max(-90, latitude - radius)),
            toUnits(Math.min(90, latitude + radius)),
          );
          best = null;
          for (const row of rows) {
            const distance = distanceKilometres(point, {
              latitude: fromUnits(row.lat),
              longitude: fromUnits(row.lon),
            });
            if (!best || distance < best.distance)
              best = { id: row.id, distance };
          }
          if (best && best.distance <= radius * 111) break;
        }
        if (!best || best.distance > maxKilometres) return null;
        return {
          ...describe(placeById.get(best.id), locale),
          distanceKilometres: best.distance,
        };
      },
      close() {
        database.close();
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}

export { ALL_LOCALE_BITS as placeNameAllLocaleBits };
