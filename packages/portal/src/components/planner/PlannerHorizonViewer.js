"use client";
import { useState } from "react";
import { PlannerHorizonEditor } from "./PlannerHorizonEditor.js";
import { PlaceHorizonSelector } from "./PlaceHorizonSelector.js";
import { plannerFlowMessage as flow } from "../../planner/flow-messages.js";
import { shownHorizon } from "../../planner/place-horizon-edits.js";
import { WebDialog } from "../dialog/WebDialog.js";

// The shared web dialog shell (`WebDialog`) opens, stacks and closes this,
// and hands the focus back to the button that opened it. Read only: a place
// of the library with several horizons has the selector « Combiné · Balcon ·
// Jardin » above its map (planche L), on « Combiné » or on `horizonId`; a
// plan's copy of its place has one horizon, drawn alone.
export function PlannerHorizonViewer({
  locale,
  place,
  horizonId = null,
  onClose,
}) {
  const [shownId, setShownId] = useState(horizonId);
  const shown = shownHorizon(place, shownId);
  return (
    <WebDialog
      className="planner-place-dialog planner-horizon-viewer"
      closeLabel={flow(locale, "close")}
      closeOnBackdrop
      eyebrow={flow(locale, "viewHorizon")}
      onClose={onClose}
      title={place.name || flow(locale, "position")}
    >
      <PlaceHorizonSelector
        locale={locale}
        place={place}
        mode="view"
        selectedId={shownId}
        onChange={setShownId}
      />
      <PlannerHorizonEditor
        locale={locale}
        mask={shown.mask}
        ghostMasks={shown.ghosts}
        readOnly
      />
    </WebDialog>
  );
}
