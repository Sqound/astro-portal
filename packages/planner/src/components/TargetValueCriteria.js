"use client";

import { useEffect, useState } from "react";
import { WebDialog } from "portal/components/dialog/WebDialog.js";
import { countedText } from "portal/components/filters/FilterControls.js";
import { message } from "portal/i18n.js";
import {
  constellationByKey,
  constellationKeys,
  foldConstellationName,
} from "astro-core/constellations.js";
import {
  normalizeTargetValues,
  targetFullMoonArcmin,
  targetMagnitudeChoices,
  targetSizeChoices,
} from "astro-core/target-value-filters.js";
import {
  constellationLabel,
  criteriaCountedText,
  targetValueArcmin,
} from "../target-value-words.js";

// SEARCH-CRITERIA-CODE-01: the three criteria every list of targets shares —
// constellation, magnitude, apparent size — drawn once, with the pills of
// « Filtrer les suggestions » (`filter-choice`, « Toutes » at the head, taken
// ones pressed), and used the same way by « Filtrer les suggestions » and,
// behind one « Critères » button, the Catalogue. The judgement is
// `astro-core/target-value-filters.js`, the one the application uses.

const choiceButton = ({
  key,
  label,
  selected,
  onClick,
  attributes = {},
  extra = null,
}) => (
  <button
    key={key}
    type="button"
    className={`filter-choice${selected ? " is-selected" : ""}`}
    aria-pressed={selected}
    onClick={onClick}
    {...attributes}
  >
    {extra ? (
      <span
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          lineHeight: 1.2,
        }}
      >
        <span>{label}</span>
        <span
          className="suggest-filter-hours"
          style={{ fontSize: "0.8em", fontWeight: 400 }}
        >
          {extra}
        </span>
      </span>
    ) : (
      label
    )}
  </button>
);

const fill = (template, values) =>
  Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value ?? "")),
    template,
  );

/**
 * The three sections. `onChange` is told the new criteria at every touch;
 * `onAddConstellation` opens the list of constellations. `fit`
 * (`{ instrument, arcmin }`): the pill « Tient dans le champ » (none without
 * an equipment). `noMagnitude` and `noSize`: how many targets are left out
 * for want of the value, said under the pills once a limit is set (`null`:
 * not counted here).
 */
export function TargetValueCriteriaSections({
  locale,
  values: raw,
  onChange,
  onAddConstellation,
  fit = null,
  noMagnitude = null,
  noSize = null,
  idPrefix = "criteria",
}) {
  const values = normalizeTargetValues(raw);
  const set = (patch) =>
    onChange(normalizeTargetValues({ ...values, ...patch }));
  const sizeSet =
    values.sizeMinArcmin !== null || values.sizeMaxArcmin !== null;
  const fitOn = Boolean(fit) && values.sizeMaxArcmin === fit.arcmin;
  const all = message(locale, "searchCriteriaAll");
  const sizeRow = (field, label, chosen) => (
    <>
      <p className="planner-autofill-muted" data-criteria={`${field}-label`}>
        {label}
      </p>
      <div className="filter-choices">
        {choiceButton({
          key: "all",
          label: all,
          selected: chosen === null,
          onClick: () => set({ [field]: null }),
          attributes: { "data-criteria": `${field}-all` },
        })}
        {targetSizeChoices.map((size) =>
          choiceButton({
            key: size,
            label: targetValueArcmin(size, locale),
            selected: chosen === size,
            onClick: () => set({ [field]: chosen === size ? null : size }),
            attributes: { "data-criteria": `${field}-${size}` },
          }),
        )}
      </div>
    </>
  );
  return (
    <>
      <fieldset className="filter-group" data-criteria="constellation">
        <legend>{message(locale, "searchCriteriaConstellation")}</legend>
        <div className="filter-choices">
          {choiceButton({
            key: "all",
            label: all,
            selected: !values.constellations.length,
            onClick: () => set({ constellations: [] }),
            attributes: { "data-criteria": "constellation-all" },
          })}
          {values.constellations.map((key) =>
            choiceButton({
              key,
              label: constellationLabel(locale, key),
              selected: true,
              onClick: () =>
                set({
                  constellations: values.constellations.filter(
                    (other) => other !== key,
                  ),
                }),
              attributes: { "data-criteria": `constellation-${key}` },
            }),
          )}
          <button
            type="button"
            className="filter-choice filter-choice-add"
            data-criteria="constellation-add"
            onClick={onAddConstellation}
          >
            + {message(locale, "searchCriteriaConstellationAdd")}
          </button>
        </div>
      </fieldset>
      <fieldset className="filter-group" data-criteria="magnitude">
        <legend>
          {message(locale, "searchCriteriaMagnitude")}{" "}
          <span style={{ fontWeight: 400 }}>
            {message(locale, "searchCriteriaMagnitudeAside")}
          </span>
        </legend>
        <div className="filter-choices">
          {choiceButton({
            key: "all",
            label: all,
            selected: values.magnitudeMax === null,
            onClick: () => set({ magnitudeMax: null }),
            attributes: { "data-criteria": "magnitude-all" },
          })}
          {[
            [targetMagnitudeChoices[0], "searchCriteriaMagnitudeNakedEye"],
            [targetMagnitudeChoices[1], "searchCriteriaMagnitudeBinoculars"],
            [targetMagnitudeChoices[2], "searchCriteriaMagnitudeTelescope"],
          ].map(([magnitude, word]) =>
            choiceButton({
              key: magnitude,
              label: message(locale, "searchCriteriaSummaryMagnitude").replace(
                "{value}",
                String(magnitude),
              ),
              extra: message(locale, word),
              selected: values.magnitudeMax === magnitude,
              onClick: () =>
                set({
                  magnitudeMax:
                    values.magnitudeMax === magnitude ? null : magnitude,
                }),
              attributes: { "data-criteria": `magnitude-${magnitude}` },
            }),
          )}
        </div>
        <p
          className="planner-autofill-muted"
          data-testid={`${idPrefix}-magnitude-help`}
        >
          {message(locale, "searchCriteriaMagnitudeHelp")}
        </p>
        {values.magnitudeMax !== null && noMagnitude ? (
          <p
            className="planner-autofill-muted"
            data-testid={`${idPrefix}-magnitude-unknown`}
          >
            {criteriaCountedText(
              locale,
              "searchCriteriaMagnitudeUnknown",
              noMagnitude,
            )}
          </p>
        ) : null}
      </fieldset>
      <fieldset className="filter-group" data-criteria="size">
        <legend>
          {message(locale, "searchCriteriaSize")}{" "}
          <span style={{ fontWeight: 400 }}>
            {message(locale, "searchCriteriaSizeAside")}
          </span>
        </legend>
        {sizeRow(
          "sizeMinArcmin",
          message(locale, "searchCriteriaSizeLarger"),
          values.sizeMinArcmin,
        )}
        {sizeRow(
          "sizeMaxArcmin",
          message(locale, "searchCriteriaSizeSmaller"),
          fitOn ? null : values.sizeMaxArcmin,
        )}
        {fit ? (
          <div className="filter-choices">
            {choiceButton({
              key: "fits",
              label: message(locale, "searchCriteriaSizeFits"),
              extra: fill(message(locale, "searchCriteriaSizeFitsSub"), {
                instrument: fit.instrument,
                value: targetValueArcmin(fit.arcmin, locale),
              }),
              selected: fitOn,
              onClick: () => set({ sizeMaxArcmin: fitOn ? null : fit.arcmin }),
              attributes: { "data-criteria": "size-fits" },
            })}
          </div>
        ) : null}
        <p
          className="planner-autofill-muted"
          data-testid={`${idPrefix}-size-help`}
        >
          {fill(message(locale, "searchCriteriaSizeHelp"), {
            moon: targetValueArcmin(targetFullMoonArcmin, locale),
          })}
        </p>
        {sizeSet && noSize ? (
          <p
            className="planner-autofill-muted"
            data-testid={`${idPrefix}-size-unknown`}
          >
            {criteriaCountedText(locale, "searchCriteriaSizeUnknown", noSize)}
          </p>
        ) : null}
      </fieldset>
    </>
  );
}

/**
 * The list of constellations to tick: a search field (without accents or
 * case), « Choisies · N » first, then « Toutes les constellations »; a row is
 * the name in the language of the page and the Latin name under it.
 */
export function ConstellationPicker({ locale, chosen, onChange }) {
  const [search, setSearch] = useState("");
  const needle = foldConstellationName(search);
  const rows = constellationKeys
    .map((key) => ({ key, label: constellationLabel(locale, key) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale))
    .filter(({ key, label }) => {
      if (!needle) return true;
      const row = constellationByKey(key);
      return [label, key, row?.latinName ?? "", row?.englishName ?? ""].some(
        (text) => foldConstellationName(text).includes(needle),
      );
    });
  const toggle = (key) =>
    onChange(
      chosen.includes(key)
        ? chosen.filter((other) => other !== key)
        : [...chosen, key],
    );
  const row = ({ key, label }) => (
    <label
      key={key}
      className="suggest-constellation-row"
      data-constellation={key}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.75rem",
        padding: "0.5rem 0.25rem",
      }}
    >
      <input
        type="checkbox"
        checked={chosen.includes(key)}
        onChange={() => toggle(key)}
      />
      <span style={{ display: "flex", flexDirection: "column" }}>
        <strong>{label}</strong>
        <span className="planner-autofill-muted">
          {constellationByKey(key)?.latinName ?? ""}
        </span>
      </span>
    </label>
  );
  const picked = rows.filter(({ key }) => chosen.includes(key));
  const others = rows.filter(({ key }) => !chosen.includes(key));
  return (
    <div data-testid="constellation-picker">
      <input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={message(locale, "searchCriteriaConstellationSearch")}
        aria-label={message(locale, "searchCriteriaConstellationSearch")}
        data-testid="constellation-search"
      />
      {picked.length ? (
        <fieldset className="filter-group">
          <legend>
            {fill(message(locale, "searchCriteriaConstellationChosen"), {
              count: picked.length,
            })}
          </legend>
          {picked.map(row)}
        </fieldset>
      ) : null}
      {others.length ? (
        <fieldset className="filter-group">
          <legend>
            {message(locale, "searchCriteriaConstellationListAll")}
          </legend>
          {others.map(row)}
        </fieldset>
      ) : null}
      {!picked.length && !others.length ? (
        <p className="planner-autofill-muted" data-testid="constellation-none">
          {message(locale, "searchCriteriaConstellationNoMatch")}
        </p>
      ) : null}
    </div>
  );
}

/** The back button of the page of constellations. */
export function ConstellationBack({ locale, onClick }) {
  return (
    <button
      type="button"
      className="btn-link"
      data-testid="constellation-back"
      onClick={onClick}
    >
      ← {message(locale, "searchCriteriaConstellationPickerTitle")}
    </button>
  );
}

/**
 * « Critères de la cible » (the Catalogue): the three sections, « Réinitialiser »
 * and « Voir N cibles ». `countOf(draft)`: the count for a draft (`null` while
 * not known); `countFor(draft)` the same, asked of the service (a promise).
 * `onApply(values)` is told the criteria chosen.
 */
export function TargetValueCriteriaDialog({
  locale,
  values,
  fit = null,
  countOf = null,
  countFor = null,
  onApply,
  onClose,
}) {
  const [draft, setDraft] = useState(() => normalizeTargetValues(values));
  const [picking, setPicking] = useState(false);
  // `countFor(draft)` answers the count later (the service is asked); the
  // count of an older draft is never shown for a newer one.
  const [asked, setAsked] = useState({ key: "", count: null });
  const draftKey = JSON.stringify(draft);
  useEffect(() => {
    if (!countFor) return undefined;
    let current = true;
    Promise.resolve(countFor(draft))
      .then((count) => {
        if (current) setAsked({ key: draftKey, count });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);
  const count = countOf
    ? countOf(draft)
    : asked.key === draftKey
      ? asked.count
      : null;
  return (
    <WebDialog
      className="plan-filters-dialog suggest-filters-dialog"
      bodyClassName="plan-filters-body"
      closeLabel={message(locale, "infoClose")}
      title={message(
        locale,
        picking
          ? "searchCriteriaConstellationPickerTitle"
          : "searchCriteriaSheetTitle",
      )}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="btn-link"
            data-testid="criteria-reset"
            onClick={() => setDraft(normalizeTargetValues(null))}
          >
            {message(locale, "plannerPlanFilterReset")}
          </button>
          <button
            type="button"
            className="btn-primary"
            data-autofocus=""
            data-testid="criteria-apply"
            onClick={() => onApply(draft)}
          >
            {count === null || count === undefined
              ? message(locale, "suggestFiltersApplyPending")
              : countedText(locale, "suggestFiltersApply", count)}
          </button>
        </>
      }
    >
      {picking ? (
        <>
          <ConstellationBack
            locale={locale}
            onClick={() => setPicking(false)}
          />
          <ConstellationPicker
            locale={locale}
            chosen={draft.constellations}
            onChange={(constellations) =>
              setDraft((current) =>
                normalizeTargetValues({ ...current, constellations }),
              )
            }
          />
        </>
      ) : (
        <TargetValueCriteriaSections
          locale={locale}
          values={draft}
          fit={fit}
          idPrefix="criteria"
          onChange={setDraft}
          onAddConstellation={() => setPicking(true)}
        />
      )}
    </WebDialog>
  );
}
