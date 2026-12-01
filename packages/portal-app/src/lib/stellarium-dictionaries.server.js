import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { stellariumCode } from "astro-contracts/locales";
import { serviceDir } from "./config.server.js";

// The sky-map name dictionaries are static data kept in the repository
// (`scripts/build-stellarium-i18n.mjs` builds them): nothing is fetched from
// a third party when the portal serves a request.
const dictionaryRoot = path.join(serviceDir, "public/vendor/stellarium/i18n");
const westernSkyculturePath = path.join(
  serviceDir,
  "public/vendor/stellarium/skydata/skycultures/western/index.json",
);

const dictionaries = new Map();
let constellationNamesPromise;

async function loadConstellationNames() {
  constellationNamesPromise ??= readFile(westernSkyculturePath, "utf8").then(
    (source) =>
      JSON.parse(source).constellations.flatMap((constellation) => {
        const { english, native } = constellation.common_name || {};
        return english && native ? [[english, native]] : [];
      }),
  );
  return constellationNamesPromise;
}

async function buildDictionary(locale) {
  const [source, constellationNames] = await Promise.all([
    readFile(
      path.join(dictionaryRoot, `${stellariumCode(locale)}.json`),
      "utf8",
    ),
    loadConstellationNames(),
  ]);
  const dictionary = JSON.parse(source);
  // The engine asks for a constellation's English common name ("Giraffe"),
  // while the catalogues commonly index its IAU name ("Camelopardalis").
  // Complete that bridge here instead of teaching the canvas component about
  // individual constellations.
  for (const [englishName, nativeName] of constellationNames) {
    dictionary[englishName] ??= dictionary[nativeName] || nativeName;
  }
  const body = JSON.stringify(dictionary);
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
  return { dictionary, body, etag };
}

/**
 * The dictionary of a locale the registry gives a Stellarium code to:
 * `{ dictionary, body, etag }`, read from disk once.
 */
export function loadStellariumDictionary(locale) {
  if (!dictionaries.has(locale)) {
    const loading = buildDictionary(locale);
    // A failed read is not remembered: the next request tries again.
    loading.catch(() => dictionaries.delete(locale));
    dictionaries.set(locale, loading);
  }
  return dictionaries.get(locale);
}
