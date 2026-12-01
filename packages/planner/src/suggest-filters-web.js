// The suggestion filters on the web: the filters of the
// suggestions kept in this browser (localStorage, like the photo / visual
// mode: never sent to a server, never part of a space or of a plan), their
// words — the summary fused into the line under « À voir ce soir », the
// badges of the bar « Filtres » — and the line under the title. The rules
// (pool, periods, mask) are `suggest-filters.js`, shared with the app.
import { message } from "portal/i18n.js";
import { countedText } from "portal/components/filters/FilterControls.js";
import {
  normalizeSuggestFilters,
  suggestFilterDefaults,
  suggestFiltersActiveCount,
  suggestModes,
} from "./suggest-filters.js";
import {
  constellationLabel,
  targetValueFilterParts,
} from "./target-value-words.js";

// One key per mode (photo, visual), as the application: a mode that has none
// reads the key of before (`suggestFiltersStorageKey`, never rewritten, no
// message). The settings of a mode are written whole, their defaults being
// the mode's (`suggestFilterDefaults`).
export const suggestFiltersStorageKey = "astro-portal:suggest:filters:v1";
export const suggestFiltersModeStorageKey = (mode) =>
  `${suggestFiltersStorageKey}:${mode === "visual" ? "visual" : "photo"}`;

const store = () => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

const listeners = new Set();

function parsed(storage, key) {
  const raw = storage?.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

/**
 * The settings of `mode` kept in this browser: its own key, else the key of
 * before, else the defaults.
 */
export function readSuggestFilters(mode = "photo", storage = store()) {
  try {
    const own = parsed(storage, suggestFiltersModeStorageKey(mode));
    return normalizeSuggestFilters(
      own ?? parsed(storage, suggestFiltersStorageKey),
    );
  } catch {
    return normalizeSuggestFilters(null);
  }
}

/**
 * Keeps the settings `filters` of `mode`; answers whether they could be kept.
 * The page is told either way: settings that cannot be written hold for this
 * page.
 */
export function writeSuggestFilters(
  filters,
  mode = "photo",
  storage = store(),
) {
  const value = normalizeSuggestFilters(filters);
  let kept = true;
  try {
    storage.setItem(suggestFiltersModeStorageKey(mode), JSON.stringify(value));
  } catch {
    kept = false;
  }
  for (const listener of [...listeners]) listener(value, mode);
  return kept;
}

/**
 * Calls `listener(filters, mode)` when the settings of a mode change, in this
 * page or in another tab; answers the function that stops it.
 */
export function subscribeSuggestFilters(
  listener,
  target = typeof window !== "undefined" ? window : null,
) {
  const onStorage = (event) => {
    if (event?.key === null) {
      for (const mode of suggestModes) listener(readSuggestFilters(mode), mode);
      return;
    }
    for (const mode of suggestModes)
      if (event?.key === suggestFiltersModeStorageKey(mode))
        listener(readSuggestFilters(mode), mode);
  };
  listeners.add(listener);
  target?.addEventListener?.("storage", onStorage);
  return () => {
    listeners.delete(listener);
    target?.removeEventListener?.("storage", onStorage);
  };
}

const fill = (template, values) =>
  Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value ?? "")),
    template,
  );

const familyKey = {
  nebulae: "suggestFiltersNebulae",
  clusters: "suggestFiltersClusters",
  galaxies: "suggestFiltersGalaxies",
};
const periodKey = {
  start: "suggestFiltersStart",
  middle: "suggestFiltersMiddle",
  end: "suggestFiltersEnd",
};
const periodLongKey = {
  start: "suggestFiltersStartLong",
  middle: "suggestFiltersMiddleLong",
  end: "suggestFiltersEndLong",
};

const doneKey = {
  show: "suggestSettingsShow",
  after: "suggestSettingsAfter",
  hide: "suggestSettingsHide",
};
const difficultKey = {
  after: "suggestSettingsAfter",
  same: "suggestSettingsSame",
  hide: "suggestSettingsHide",
};
const sortKey = {
  score: "plannerSortScore",
  altitude: "plannerSortAltitude",
  margin: "plannerSortMargin",
  window: "plannerSortWindow",
  early: "plannerSortEarly",
};
export const suggestDoneWord = (locale, value) =>
  message(locale, doneKey[value] ?? doneKey.show);
export const suggestDifficultWord = (locale, value) =>
  message(locale, difficultKey[value] ?? difficultKey.after);
export const suggestSortWord = (locale, value) =>
  message(locale, sortKey[value] ?? sortKey.score);

/**
 * The settings of the ranking that depart from the default of the mode, one
 * `{ id, category, value, reset }` each (`reset` is the setting put back to
 * its default): « Cibles déjà faites : Mettre après ». The summary and the
 * badges are made of them.
 */
function suggestRankingParts(locale, raw, mode) {
  const filters = normalizeSuggestFilters(raw);
  const base = suggestFilterDefaults(mode);
  const departs = (key, fallback) =>
    (filters[key] ?? fallback) !== (base[key] ?? fallback);
  return [
    departs("doneTargets", "show") && {
      id: "doneTargets",
      category: message(locale, "suggestSettingsDone"),
      value: suggestDoneWord(locale, filters.doneTargets),
      reset: { doneTargets: base.doneTargets ?? "show" },
    },
    departs("diversify", true) && {
      id: "diversify",
      category: message(locale, "suggestSettingsDiversifyShort"),
      value: message(locale, "suggestSettingsOff"),
      reset: { diversify: base.diversify ?? true },
    },
    departs("otherPlans", "hide") && {
      id: "otherPlans",
      category: message(locale, "suggestSettingsOtherPlansShort"),
      value: message(locale, "suggestSettingsShow"),
      reset: { otherPlans: base.otherPlans ?? "hide" },
    },
    mode === "visual" &&
      departs("visualDifficult", "after") && {
        id: "visualDifficult",
        category: message(locale, "suggestSettingsDifficultShort"),
        value: suggestDifficultWord(locale, filters.visualDifficult),
        reset: { visualDifficult: base.visualDifficult ?? "after" },
      },
    departs("sortBy", "score") && {
      id: "sortBy",
      category: message(locale, "suggestSettingsSortBy"),
      value: suggestSortWord(locale, filters.sortBy),
      reset: { sortBy: base.sortBy ?? "score" },
    },
  ].filter(Boolean);
}

export const suggestFamilyWord = (locale, family) =>
  message(locale, familyKey[family]);
export const suggestPeriodWord = (locale, period) =>
  message(locale, periodKey[period]);
export const suggestPeriodLongWord = (locale, period) =>
  message(locale, periodLongKey[period]);

/**
 * The filters in use as one line (« Messier, NGC · Nébuleuses · Milieu de
 * nuit · Sans masque d'horizon »); `null` when none is.
 */
export function suggestFiltersSummary(locale, raw, mode = "photo") {
  const filters = normalizeSuggestFilters(raw);
  const parts = [
    filters.catalogues.join(", "),
    filters.families
      .map((value) => suggestFamilyWord(locale, value))
      .join(", "),
    ...targetValueFilterParts(locale, filters.values),
    filters.periods
      .map((value) => suggestPeriodLongWord(locale, value))
      .join(", "),
    ...suggestRankingParts(locale, raw, mode).map(
      (part) => `${part.category} : ${part.value}`,
    ),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * The line under « À voir ce soir » when filters are in use: « Photo ·
 * Maison · Messier · Milieu de nuit » (from the second ten « 11 à 20 · … »);
 * `null` without filters or without a place name (the line of before).
 */
export function suggestFiltersLine(
  locale,
  { mode, tier = 1, placeName, filters },
) {
  const summary = suggestFiltersSummary(locale, filters, mode);
  if (!summary || !placeName) return null;
  const line = fill(
    message(
      locale,
      mode === "visual"
        ? "suggestFiltersVisualLine"
        : "suggestFiltersPhotoLine",
    ),
    { place: placeName, filters: summary },
  );
  return tier > 1
    ? fill(message(locale, "suggestFiltersPositionsLine"), {
        from: (tier - 1) * 10 + 1,
        to: tier * 10,
        line,
      })
    : line;
}

/**
 * The badges of the bar « Filtres » (`FilterBadges`): one per category in
 * use, each taken off by its × (`onChange` gets the filters without it).
 */
export function suggestFilterBadges(locale, raw, onChange, mode = "photo") {
  const filters = normalizeSuggestFilters(raw);
  return [
    filters.catalogues.length && {
      id: "catalogues",
      category: message(locale, "suggestFiltersCatalogues"),
      value: filters.catalogues.join(", "),
      onRemove: () => onChange({ ...filters, catalogues: [] }),
    },
    filters.families.length && {
      id: "families",
      category: message(locale, "suggestFiltersTypeShort"),
      value: filters.families
        .map((value) => suggestFamilyWord(locale, value))
        .join(", "),
      onRemove: () => onChange({ ...filters, families: [] }),
    },
    filters.values.constellations.length && {
      id: "constellations",
      category: message(locale, "searchCriteriaConstellation"),
      value: filters.values.constellations
        .map((key) => constellationLabel(locale, key))
        .join(", "),
      onRemove: () =>
        onChange({
          ...filters,
          values: { ...filters.values, constellations: [] },
        }),
    },
    filters.values.magnitudeMax !== null && {
      id: "magnitude",
      category: message(locale, "searchCriteriaMagnitude"),
      value: targetValueFilterParts(locale, {
        magnitudeMax: filters.values.magnitudeMax,
      })[0],
      onRemove: () =>
        onChange({
          ...filters,
          values: { ...filters.values, magnitudeMax: null },
        }),
    },
    (filters.values.sizeMinArcmin !== null ||
      filters.values.sizeMaxArcmin !== null) && {
      id: "size",
      category: message(locale, "searchCriteriaSize"),
      value: targetValueFilterParts(locale, {
        sizeMinArcmin: filters.values.sizeMinArcmin,
        sizeMaxArcmin: filters.values.sizeMaxArcmin,
      })[0],
      onRemove: () =>
        onChange({
          ...filters,
          values: {
            ...filters.values,
            sizeMinArcmin: null,
            sizeMaxArcmin: null,
          },
        }),
    },
    filters.periods.length && {
      id: "periods",
      category: message(locale, "suggestFiltersPeriodShort"),
      value: filters.periods
        .map((value) => suggestPeriodLongWord(locale, value))
        .join(", "),
      onRemove: () => onChange({ ...filters, periods: [] }),
    },
    ...suggestRankingParts(locale, raw, mode).map((part) => ({
      id: part.id,
      category: part.category,
      value: part.value,
      onRemove: () => onChange({ ...filters, ...part.reset }),
    })),
  ].filter(Boolean);
}

/** The name of the filter icon of « À voir ce soir », with its count. */
export function suggestFiltersButtonLabel(locale, raw, mode = "photo") {
  const count = suggestFiltersActiveCount(raw, mode);
  return count
    ? countedText(locale, "suggestFiltersButtonActive", count)
    : message(locale, "suggestFiltersButton");
}
