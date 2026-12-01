"use client";

import { useState } from "react";
import { WebDialog } from "portal/components/dialog/WebDialog.js";
import { countedText } from "portal/components/filters/FilterControls.js";
import { message } from "portal/i18n.js";
import {
  normalizeSuggestFilters,
  suggestDoneTargets,
  suggestFilterCatalogues,
  suggestFilterDefaults,
  suggestFilterFamilies,
  suggestFilterPeriods,
  suggestOtherPlans,
  suggestSortKeys,
  suggestVisualDifficult,
} from "../suggest-filters.js";
import {
  suggestDifficultWord,
  suggestDoneWord,
  suggestFamilyWord,
  suggestPeriodWord,
  suggestSortWord,
} from "../suggest-filters-web.js";
import {
  ConstellationBack,
  ConstellationPicker,
  TargetValueCriteriaSections,
} from "./TargetValueCriteria.js";

// SEARCH-CRITERIA-CODE-01: the three criteria of every list — constellation,
// magnitude, apparent size — come between the types and the night
// (`TargetValueCriteria.js`), with « Tient dans le champ » when the night has
// an equipment (`fit`); « Ajouter » opens the list of constellations in the
// same dialog. `unknownOf(draft)` says how many targets are left out for want
// of a magnitude or a size.
// « Réglages des suggestions · Photo | Visuel » on the web, the same frame as
// « Filtrer les plans » (`PlanFiltersDialog`): the catalogues and the types,
// several at once (« Tous » ticks nothing — no filter); the thirds of the
// night with their hours; then « Classement » (the sheet C1 of the app):
// « Cibles déjà faites » (Montrer | Mettre après | Masquer), « Varier les
// cibles », « Cibles des autres plans de la nuit », in visual « Cibles
// difficiles avec votre instrument », and « Classer par ». The settings are
// those of the `mode` shown; « Réinitialiser » comes back to its defaults.
// « Voir N cibles » is the primary, « Réinitialiser » the link.
export function SuggestFiltersDialog({
  locale,
  filters,
  periods = null,
  clock = (iso) => iso,
  mode = "photo",
  countOf,
  fit = null,
  unknownOf = null,
  onApply,
  onClose,
}) {
  const [draft, setDraft] = useState(() => normalizeSuggestFilters(filters));
  const [picking, setPicking] = useState(false);
  const toggle = (field, value) =>
    setDraft((current) =>
      normalizeSuggestFilters({
        ...current,
        [field]: current[field].includes(value)
          ? current[field].filter((entry) => entry !== value)
          : [...current[field], value],
      }),
    );
  const choice = (key, label, selected, onClick, attributes = {}, extra) => (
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
  // A setting of the ranking: one choice among `options`, written under its
  // own key; the default is not stored (`normalizeSuggestFilters`).
  const segmented = ({ id, legend, options, current, word, help }) => (
    <fieldset className="filter-group" data-setting={id}>
      <legend>{legend}</legend>
      <div className="filter-choices">
        {options.map((value) =>
          choice(
            value,
            word(value),
            current === value,
            () =>
              setDraft((now) =>
                normalizeSuggestFilters({ ...now, [id]: value }),
              ),
            { "data-value": value },
          ),
        )}
      </div>
      {help ? <p className="planner-autofill-muted">{help}</p> : null}
    </fieldset>
  );
  const count = countOf ? countOf(draft) : null;
  return (
    <WebDialog
      className="plan-filters-dialog suggest-filters-dialog"
      bodyClassName="plan-filters-body"
      closeLabel={message(locale, "infoClose")}
      title={message(
        locale,
        picking
          ? "searchCriteriaConstellationPickerTitle"
          : mode === "visual"
            ? "suggestSettingsTitleVisual"
            : "suggestSettingsTitlePhoto",
      )}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="btn-link"
            data-testid="suggest-filters-reset"
            onClick={() => setDraft(suggestFilterDefaults(mode))}
          >
            {message(locale, "plannerPlanFilterReset")}
          </button>
          <button
            type="button"
            className="btn-primary"
            data-autofocus=""
            data-testid="suggest-filters-apply"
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
            chosen={draft.values.constellations}
            onChange={(constellations) =>
              setDraft((current) =>
                normalizeSuggestFilters({
                  ...current,
                  values: { ...current.values, constellations },
                }),
              )
            }
          />
        </>
      ) : (
        <>
          <fieldset className="filter-group">
            <legend>{message(locale, "suggestFiltersCatalogues")}</legend>
            <div className="filter-choices">
              {choice(
                "all",
                message(locale, "plannerPlanFilterAll"),
                !draft.catalogues.length,
                () => setDraft((current) => ({ ...current, catalogues: [] })),
                { "data-catalogue": "all" },
              )}
              {suggestFilterCatalogues.map((catalogue) =>
                choice(
                  catalogue,
                  catalogue,
                  draft.catalogues.includes(catalogue),
                  () => toggle("catalogues", catalogue),
                  { "data-catalogue": catalogue },
                ),
              )}
            </div>
          </fieldset>
          <fieldset className="filter-group">
            <legend>{message(locale, "suggestFiltersType")}</legend>
            <div className="filter-choices">
              {choice(
                "all",
                message(locale, "plannerPlanFilterAll"),
                !draft.families.length,
                () => setDraft((current) => ({ ...current, families: [] })),
                { "data-family": "all" },
              )}
              {suggestFilterFamilies.map((family) =>
                choice(
                  family,
                  suggestFamilyWord(locale, family),
                  draft.families.includes(family),
                  () => toggle("families", family),
                  { "data-family": family },
                ),
              )}
            </div>
          </fieldset>
          <TargetValueCriteriaSections
            locale={locale}
            values={draft.values}
            fit={fit}
            idPrefix="suggest-filter"
            noMagnitude={unknownOf ? unknownOf(draft).noMagnitude : null}
            noSize={unknownOf ? unknownOf(draft).noSize : null}
            onChange={(values) =>
              setDraft((current) =>
                normalizeSuggestFilters({ ...current, values }),
              )
            }
            onAddConstellation={() => setPicking(true)}
          />
          <fieldset className="filter-group">
            <legend>{message(locale, "suggestFiltersPeriod")}</legend>
            <div
              className="filter-choices"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
              }}
            >
              {suggestFilterPeriods.map((period, index) =>
                choice(
                  period,
                  suggestPeriodWord(locale, period),
                  draft.periods.includes(period),
                  () => toggle("periods", period),
                  { "data-period": period },
                  periods
                    ? `${clock(periods[index].start)} – ${clock(periods[index].end)}`
                    : null,
                ),
              )}
            </div>
            {periods ? (
              <p className="planner-autofill-muted">
                {message(locale, "suggestFiltersPeriodHelp")
                  .replace("{start}", clock(periods[0].start))
                  .replace("{end}", clock(periods[periods.length - 1].end))}
              </p>
            ) : null}
          </fieldset>
          <section
            className="suggest-ranking"
            data-testid="suggest-ranking"
            aria-label={message(locale, "suggestSettingsRanking")}
          >
            <h3>{message(locale, "suggestSettingsRanking")}</h3>
            {segmented({
              id: "doneTargets",
              legend: message(locale, "suggestSettingsDone"),
              options: suggestDoneTargets,
              current: draft.doneTargets ?? "show",
              word: (value) => suggestDoneWord(locale, value),
              help: message(locale, "suggestSettingsDoneHelp"),
            })}
            <fieldset className="filter-group">
              <legend>{message(locale, "suggestSettingsDiversify")}</legend>
              <div className="filter-choices">
                {choice(
                  "diversify",
                  message(locale, "suggestSettingsDiversifyShort"),
                  draft.diversify !== false,
                  () =>
                    setDraft((current) =>
                      normalizeSuggestFilters({
                        ...current,
                        diversify: current.diversify === false,
                      }),
                    ),
                  { "data-setting": "diversify" },
                )}
              </div>
              <p className="planner-autofill-muted">
                {message(locale, "suggestSettingsDiversifyHelp")}
              </p>
            </fieldset>
            {segmented({
              id: "otherPlans",
              legend: message(locale, "suggestSettingsOtherPlans"),
              options: suggestOtherPlans.toReversed(),
              current: draft.otherPlans ?? "hide",
              word: (value) => suggestDoneWord(locale, value),
            })}
            {mode === "visual"
              ? segmented({
                  id: "visualDifficult",
                  legend: message(locale, "suggestSettingsDifficult"),
                  options: suggestVisualDifficult,
                  current: draft.visualDifficult ?? "after",
                  word: (value) => suggestDifficultWord(locale, value),
                  help: message(locale, "suggestSettingsDifficultHelp"),
                })
              : null}
            {segmented({
              id: "sortBy",
              legend: message(locale, "suggestSettingsSortBy"),
              options: suggestSortKeys,
              current: draft.sortBy ?? "score",
              word: (value) => suggestSortWord(locale, value),
              help: message(locale, "suggestSettingsSortByHelp"),
            })}
          </section>
        </>
      )}
    </WebDialog>
  );
}
