import { stellariumCode, stellariumLocales } from "astro-contracts/locales";

const loaders = new Map();

// The locales whose names Stellarium translates: the shipped locales but the
// default one, that have a sky-culture translation (the registry says so).
function translatedLocale(locale) {
  return stellariumLocales().includes(locale) ? locale : null;
}

// Stellarium translates names before drawing them on its WebGL canvas.  Keep
// those dictionaries behind our own endpoint: the public upstream source does
// not grant browsers CORS access, while this lets the portal cache the result
// and retain the original international name if it is temporarily unavailable.
export function loadStellariumTranslations(locale) {
  const language = translatedLocale(locale);
  if (language === null) return Promise.resolve({});
  if (!loaders.has(language)) {
    loaders.set(
      language,
      fetch(`/api/stellarium/translations/${language}`, {
        // The server cache keeps this inexpensive.  Do not pin a browser to
        // an older dictionary when a localized label mapping is improved.
        cache: "no-store",
      })
        .then((response) => (response.ok ? response.json() : {}))
        .catch(() => ({})),
    );
  }
  return loaders.get(language);
}

export function translateStellariumLabel(translations, _domain, label) {
  return translations?.[label] || label;
}

// The engine draws with one font per slot and has no fallback between fonts,
// and its own Noto Sans has no ideograph: the Japanese and Chinese names are
// drawn with the regional face of Noto Sans CJK cut to what their dictionary
// writes (`scripts/build-stellarium-fonts.mjs`).  Only the face of the
// displayed language is ever requested.
const cjkRegions = { ja: "jp", zh_CN: "sc", zh_TW: "tc" };

/**
 * The font files of the sky map for `locale`, `{ regular, bold }` as URLs of
 * the portal itself, or `null` when the engine's own Noto Sans is enough.
 */
export function stellariumCjkFonts(locale) {
  const region =
    cjkRegions[translatedLocale(locale) ? stellariumCode(locale) : ""];
  if (!region) return null;
  const face = (weight) =>
    `/vendor/stellarium/fonts/NotoSansCJK${region}-${weight}.subset.otf`;
  return { regular: face("Regular"), bold: face("Bold") };
}
