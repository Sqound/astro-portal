// SEARCH-CRITERIA-CODE-01: the words of the three criteria every list of
// targets shares — constellation, magnitude, apparent size — on the web:
// the name of a constellation in the language of the page, a size with its
// unit, the criteria in one line (« Cygne · mag 9 · plus de 5′ »), the
// counted sentences (« 1 cible sans magnitude connue est écartée. ») and the
// pill « Tient dans le champ » of an equipment. The rules themselves are
// `astro-core/target-value-filters.js`, shared with the application.
import {
  constellationByKey,
  constellationName,
} from "astro-core/constellations.js";
import {
  normalizeTargetValues,
  targetFitArcmin,
} from "astro-core/target-value-filters.js";
import { message } from "portal/i18n.js";
import {
  fieldOfView,
  resolveEquipment,
  resolveEquipmentProfiles,
} from "./planner.js";

const fill = (template, values) =>
  Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value ?? "")),
    template,
  );

/** The name of a constellation in `locale`, the Latin one when it has none. */
export function constellationLabel(locale, key) {
  return (
    constellationName(key, locale) ?? constellationByKey(key)?.latinName ?? key
  );
}

/** A number of arcminutes with its unit (`5′`, `1,5′`). */
export function targetValueArcmin(value, locale) {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}′`;
}

const plain = (value, locale) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);

/**
 * One piece per criterion that is set, in the order of the sheet
 * (Constellation, Magnitude, Taille).
 */
export function targetValueFilterParts(locale, raw) {
  const values = normalizeTargetValues(raw);
  const parts = [];
  if (values.constellations.length)
    parts.push(
      values.constellations
        .map((key) => constellationLabel(locale, key))
        .join(", "),
    );
  if (values.magnitudeMax !== null)
    parts.push(
      fill(message(locale, "searchCriteriaSummaryMagnitude"), {
        value: plain(values.magnitudeMax, locale),
      }),
    );
  const { sizeMinArcmin: least, sizeMaxArcmin: most } = values;
  if (least !== null && most !== null)
    parts.push(
      fill(message(locale, "searchCriteriaSummarySizeRange"), {
        min: plain(least, locale),
        max: targetValueArcmin(most, locale),
      }),
    );
  else if (least !== null)
    parts.push(
      fill(message(locale, "searchCriteriaSummarySizeMore"), {
        value: targetValueArcmin(least, locale),
      }),
    );
  else if (most !== null)
    parts.push(
      fill(message(locale, "searchCriteriaSummarySizeLess"), {
        value: targetValueArcmin(most, locale),
      }),
    );
  return parts;
}

/** The criteria in one line; `null` when none is set. */
export function targetValueFiltersSummary(locale, raw) {
  const parts = targetValueFilterParts(locale, raw);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * A counted sentence: `Zero` for none, then the language's plural
 * (`One`, `Few`, the bare key for the rest); `{count}` is written in the
 * language's digits.
 */
export function criteriaCountedText(locale, key, count) {
  const category = new Intl.PluralRules(locale).select(count);
  const suffix =
    count === 0 && message(locale, `${key}Zero`) !== `${key}Zero`
      ? "Zero"
      : { one: "One", few: "Few" }[category];
  return fill(message(locale, suffix ? `${key}${suffix}` : key), {
    count: new Intl.NumberFormat(locale).format(count),
  });
}

/**
 * « Tient dans le champ » for the equipment `selection` among `profileSets`:
 * `{ instrument, arcmin }` (its telescope and what its field holds, 68 % of
 * its short side), `null` with no field or no name to say it under.
 */
export function targetFitFieldOf(selection, profileSets) {
  if (!selection) return null;
  const arcmin = targetFitArcmin(
    fieldOfView(resolveEquipment(selection, profileSets)),
  );
  const instrument = String(
    resolveEquipmentProfiles(selection, profileSets).telescope?.name ?? "",
  ).trim();
  return arcmin && instrument ? { instrument, arcmin } : null;
}
