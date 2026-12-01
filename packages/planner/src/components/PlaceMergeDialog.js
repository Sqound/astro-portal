// « Fusionner ces lieux » on the web: the
// same content, words and order as the phone's sheet — the two places side by
// side (name, last edit, horizon, sky measures), the name and settings kept
// (preset on the place edited most recently), the horizons kept (all of
// them: nothing to choose), what is repointed (only what really points to the
// place absorbed), « Fusionner » (level 1) and « Annuler » (link). A dialog
// of 560 px on a wide page, a sheet from the bottom on a narrow one
// (`portal.css`, `.places-merge-dialog`).
import { WebDialog } from "portal/components/dialog/WebDialog.js";
import { message } from "portal/i18n.js";
import { placeHorizons } from "portal/planner/horizon-mask.js";
import { horizonShownName } from "portal/planner/place-horizon-edits.js";
import { mergedPlace } from "portal/planner/place-merge.js";
import { placeSkyMeasures } from "portal/sky-brightness-source.js";
import { useId, useState } from "react";
import {
  duplicateDistanceLabel,
  placesText,
  surveyDayLabel,
} from "../places-copy.js";
import { placeHorizonTag, placeLabel } from "../places-rules.js";
import { PlaceTag } from "./PlacesParts.js";
import { horizonRowLine } from "./PlaceSuggestedDetail.js";
import { usePlaceSkyMeasuresOfPage } from "./SkyBrightnessParts.js";

/** The place of [a] and [b] edited most recently (`editedAt`), [a] on a tie. */
export function mostRecentlyEdited(a, b) {
  return String(b?.editedAt ?? "") > String(a?.editedAt ?? "") ? b : a;
}

const countKey = (prefix, count) =>
  `${prefix}${count === 0 ? "Zero" : count === 1 ? "One" : "Many"}`;

function PlaceSide({ locale, place, measures }) {
  const tag = placeHorizonTag(place);
  const recorded = tag.kind !== "toRecord";
  return (
    <div className="places-merge-side" data-place-id={place.id}>
      <strong>{placeLabel(place)}</strong>
      {place.editedAt && (
        <span className="places-muted">
          {placesText(locale, "placesMergeEdited", {
            date: surveyDayLabel(locale, place.editedAt, place.timeZone),
          })}
        </span>
      )}
      <span className="places-tags">
        <PlaceTag tone={recorded ? "success" : "warning"}>
          {tag.kind === "several"
            ? placesText(locale, "placesHorizonsCount", { count: tag.count })
            : message(
                locale,
                recorded ? "placesHorizonRecorded" : "placesHorizonToRecord",
              )}
        </PlaceTag>
      </span>
      <span>
        {placesText(locale, countKey("placesMergeSkyMeasures", measures), {
          count: measures,
        })}
      </span>
    </div>
  );
}

/**
 * The dialog for [first] and [second], [metres] apart. `defaultPlaceId` is
 * the default place, `usageOf(place)` its `{ pendingPlans }`; `onMerge(keptId,
 * absorbedId)` merges (and may answer a promise), `onCancel` closes.
 */
export function PlaceMergeDialog({
  locale,
  first,
  second,
  metres,
  defaultPlaceId = null,
  usageOf = (place) => place.usage ?? { pendingPlans: [], pastPlans: [] },
  onMerge,
  onCancel,
}) {
  const recent = mostRecentlyEdited(first, second);
  const pair = [recent, recent.id === first.id ? second : first];
  const [keptId, setKeptId] = useState(recent.id);
  const [merging, setMerging] = useState(false);
  const group = `places-merge-${useId().replace(/[^\w-]/g, "")}`;
  const kept = pair.find((place) => place.id === keptId);
  const absorbed = pair.find((place) => place.id !== keptId);
  const pageMeasures = usePlaceSkyMeasuresOfPage();
  const measuresOf = (place) => placeSkyMeasures(pageMeasures, place.id);
  // One measure per night once merged: the nights of both.
  const nights = new Set(
    [...measuresOf(kept), ...measuresOf(absorbed)]
      .map((measure) => measure?.night)
      .filter(Boolean),
  ).size;
  const merge = mergedPlace(kept, absorbed);
  const keptHorizons = placeHorizons(kept);
  const absorbedHorizons = placeHorizons(absorbed);
  const pendingPlans = usageOf(absorbed)?.pendingPlans ?? [];
  const defaultPoints = defaultPlaceId === absorbed.id;
  const repointed = placesText(locale, "placesMergeRepointed", {
    from: placeLabel(absorbed),
    to: placeLabel(kept),
  });
  const confirm = async () => {
    setMerging(true);
    try {
      await onMerge(kept.id, absorbed.id);
    } finally {
      setMerging(false);
    }
  };
  return (
    <WebDialog
      className="places-merge-dialog"
      ariaLabel={message(locale, "placesMergeTitle")}
      title={message(locale, "placesMergeTitle")}
      titleAs="h3"
      closeLabel={message(locale, "placePickerClose")}
      closeOnBackdrop
      closeDisabled={merging}
      onClose={onCancel}
      footer={
        <>
          <button
            type="button"
            className="btn-link"
            onClick={onCancel}
            disabled={merging}
          >
            {message(locale, "plannerCancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="places-merge-confirm"
            onClick={confirm}
            disabled={merging}
          >
            {message(locale, "placesMergeAction")}
          </button>
        </>
      }
    >
      <p className="places-muted">
        {placesText(locale, "placesMergeLead", {
          distance: duplicateDistanceLabel(locale, metres),
        })}
      </p>
      <div className="places-merge-sides">
        {pair.map((place) => (
          <PlaceSide
            key={place.id}
            locale={locale}
            place={place}
            measures={measuresOf(place).length}
          />
        ))}
      </div>
      <fieldset className="places-merge-keep">
        <legend>{message(locale, "placesMergeKeepTitle")}</legend>
        {pair.map((place) => (
          <label key={place.id} className="places-merge-choice">
            <input
              type="radio"
              name={group}
              value={place.id}
              checked={keptId === place.id}
              disabled={merging}
              onChange={() => setKeptId(place.id)}
            />
            <span>
              {placeLabel(place)}
              {place.id === recent.id && (
                <small>{message(locale, "placesMergeMostRecent")}</small>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      {keptHorizons.length > 0 && absorbedHorizons.length > 0 ? (
        <section className="places-merge-section">
          <h4>{message(locale, "placesMergeHorizonsTitle")}</h4>
          <ul className="places-merge-horizons">
            {merge.place.horizons.map((horizon) => (
              <li key={horizon.id}>
                <strong>
                  {horizonShownName(
                    horizon.name,
                    message(locale, "placeHorizonDefaultName"),
                  )}
                </strong>
                <small>{horizonRowLine(locale, horizon, kept.timeZone)}</small>
              </li>
            ))}
          </ul>
          <p className="places-muted">
            {message(locale, "placesMergeHorizonsTogether")}
          </p>
        </section>
      ) : keptHorizons.length > 0 || absorbedHorizons.length > 0 ? (
        <p className="places-muted" data-testid="places-merge-horizon-one">
          {placesText(locale, "placesMergeHorizonOne", {
            name: placeLabel(keptHorizons.length > 0 ? kept : absorbed),
          })}
        </p>
      ) : null}
      {merge.dropped.length > 0 && (
        <p className="places-muted" data-testid="places-merge-dropped">
          {placesText(locale, "placesMergeHorizonsDropped", {
            names: merge.dropped.map((horizon) => horizon.name).join(", "),
          })}
        </p>
      )}
      {defaultPoints || pendingPlans.length > 0 ? (
        <section className="places-merge-section">
          <h4>{message(locale, "placesMergeRepointTitle")}</h4>
          {defaultPoints && (
            <p
              className="places-merge-repoint"
              data-testid="places-merge-repoint-default"
            >
              <strong>{message(locale, "placesMergeRepointDefault")}</strong>
              <span>{repointed}</span>
            </p>
          )}
          {pendingPlans.length > 0 && (
            <p
              className="places-merge-repoint"
              data-testid="places-merge-repoint-plans"
            >
              <strong>
                {placesText(
                  locale,
                  pendingPlans.length === 1
                    ? "placesMergeRepointPlansOne"
                    : "placesMergeRepointPlansMany",
                  { count: pendingPlans.length },
                )}
              </strong>
              <span>{repointed}</span>
            </p>
          )}
        </section>
      ) : (
        <p className="places-muted" data-testid="places-merge-repoint-nothing">
          {placesText(locale, "placesMergeRepointNothing", {
            name: placeLabel(absorbed),
          })}
        </p>
      )}
      <p className="places-muted">
        {[
          message(locale, "placesMergeFrozen"),
          ...(nights > 0
            ? [
                placesText(
                  locale,
                  nights === 1
                    ? "placesMergeMeasuresKeptOne"
                    : "placesMergeMeasuresKeptMany",
                  { count: nights },
                ),
              ]
            : []),
        ].join(" ")}
      </p>
    </WebDialog>
  );
}
