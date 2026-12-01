// JOURNAL-COMPLET-CODE-02 (B1 and B2): the
// five touches of « Conditions de la nuit » — the sky, the transparency and
// the seeing (1 to 5, each with its word), the wind and the dew — as the
// plain object the forms keep, the `condition` event they become
// (`session-events/condition.schema.json`) and the sentences a page says
// them in. The phone app has its twin. Every touch is
// optional: nothing chosen, no event.

import { message } from "../../i18n.js";

/** The three skies of the card (the app's three one-tap states). */
export const CONDITION_SKIES = ["clear", "hazy", "cloudy"];
export const CONDITION_WINDS = ["calm", "light", "strong"];
export const CONDITION_SCALE = [1, 2, 3, 4, 5];

const SKY_KEY = {
  clear: "nightCondSkyClear",
  hazy: "nightCondSkyHazy",
  cloudy: "nightCondSkyCloudy",
};
const WIND_KEY = {
  calm: "nightCondWindCalm",
  light: "nightCondWindLight",
  strong: "nightCondWindStrong",
};
const LIVED_WIND_KEY = {
  calm: "nightCondLivedWindCalm",
  light: "nightCondLivedWindLight",
  strong: "nightCondLivedWindStrong",
};

export const skyChoiceLabel = (locale, sky) => message(locale, SKY_KEY[sky]);
export const windChoiceLabel = (locale, wind) =>
  message(locale, WIND_KEY[wind]);
/** The word under a figure of a scale (`transparency` or `seeing`). */
export const scaleWord = (locale, scale, value) =>
  message(
    locale,
    `nightCond${scale === "seeing" ? "Seeing" : "Transparency"}${value}`,
  );

/** Nothing said yet. */
export const emptyConditions = () => ({
  sky: null,
  transparency: null,
  seeing: null,
  wind: null,
  dew: null,
});

/** Whether none of the five touches was made. */
export const conditionsAreEmpty = (value) =>
  !value ||
  (!value.sky &&
    !value.transparency &&
    !value.seeing &&
    !value.wind &&
    value.dew !== true &&
    value.dew !== false);

/**
 * The `payload` of the `condition` event the touches make, or `null` without
 * any touch. `notes` and `cause` are never written here (they belong to
 * « Ajouter un événement »).
 */
export function conditionsPayload(value) {
  if (conditionsAreEmpty(value)) return null;
  return {
    ...(value.sky ? { sky: value.sky } : {}),
    ...(Number.isInteger(value.transparency)
      ? { transparency: value.transparency }
      : {}),
    ...(Number.isInteger(value.seeing) ? { seeing: value.seeing } : {}),
    ...(value.wind ? { wind: value.wind } : {}),
    ...(value.dew === true || value.dew === false ? { dew: value.dew } : {}),
  };
}

/**
 * The wire `addedEvents[]` entry of the night's conditions, posed at `at` (an
 * instant inside the window of the night), or `null` without a touch.
 */
export function conditionsEvent(value, at) {
  const payload = conditionsPayload(value);
  if (!payload) return null;
  return {
    type: "condition",
    at: new Date(at).toISOString(),
    payload,
  };
}

const inRange = (value) =>
  Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;

/**
 * What a night says of its transparency, seeing, wind and dew: the latest of
 * each among the reports of the sky (`report.payload` of `sessionReports`).
 */
export function conditionsOfReports(reports = []) {
  const found = { transparency: null, seeing: null, wind: null, dew: null };
  const sky = reports
    .filter((report) => report.kind === "sky" && report.payload)
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  for (const { payload } of sky) {
    found.transparency = inRange(payload.transparency) ?? found.transparency;
    found.seeing = inRange(payload.seeing) ?? found.seeing;
    if (payload.wind in WIND_KEY) found.wind = payload.wind;
    if (typeof payload.dew === "boolean") found.dew = payload.dew;
  }
  return found;
}

const fill = (template, values) =>
  Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  );

/** « Transparence 4 sur 5 », « Seeing 3 sur 5 », « Vent faible », « Rosée constatée ». */
export function conditionFactSentences(facts, locale) {
  const lines = [];
  if (facts.transparency)
    lines.push(
      fill(message(locale, "nightCondLivedTransparency"), {
        value: facts.transparency,
      }),
    );
  if (facts.seeing)
    lines.push(
      fill(message(locale, "nightCondLivedSeeing"), { value: facts.seeing }),
    );
  if (facts.wind) lines.push(message(locale, LIVED_WIND_KEY[facts.wind]));
  if (facts.dew === true) lines.push(message(locale, "nightCondLivedDewYes"));
  else if (facts.dew === false)
    lines.push(message(locale, "nightCondLivedDewNo"));
  return lines;
}

/** The facts of one `condition` payload, said in a line of the journal. */
export const conditionPayloadSentence = (payload, locale) =>
  conditionFactSentences(
    {
      transparency: inRange(payload?.transparency),
      seeing: inRange(payload?.seeing),
      wind: payload?.wind in WIND_KEY ? payload.wind : null,
      dew: typeof payload?.dew === "boolean" ? payload.dew : null,
    },
    locale,
  ).join(" · ");
