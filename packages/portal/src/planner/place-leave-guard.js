import {
  horizonMaskRecorded,
  normaliseHorizonMask,
  placeHorizons,
} from "./horizon-mask.js";
import { horizonEditorHorizons } from "./place-horizon-edits.js";
import { emptyHorizon, placeCoordinates } from "./state.js";

// The horizon the place editor works on: the mask, on the 10° grid, switched
// on (the editor always edits an enabled mask).
const editedMask = (mask) =>
  JSON.stringify({
    ...normaliseHorizonMask(mask || emptyHorizon()),
    enabled: true,
  });

// Whether the editor's horizons (`draft.horizons`, the one being edited in
// `draft.horizonMask`) differ from the place's, horizon by horizon: a mask
// or a name changed, a horizon gone, or a new one with something recorded
// (a new horizon left blank loses nothing).
function horizonsChanged(place, draft) {
  const before = new Map(
    placeHorizons(place).map((horizon) => [horizon.id, horizon]),
  );
  const now = horizonEditorHorizons(draft);
  if (now.filter((horizon) => before.has(horizon.id)).length !== before.size)
    return true;
  return now.some((horizon) => {
    const was = before.get(horizon.id);
    if (!was) return horizonMaskRecorded(horizon.mask);
    return (
      was.name !== horizon.name ||
      editedMask(was.mask) !== editedMask(horizon.mask)
    );
  });
}

/**
 * Whether closing the place editor now would lose something the person did:
 * a new place, as soon as a position is chosen; a place being edited, once its position or
 * its horizon differ from what it opened with — for a place with horizons,
 * any of them.
 *
 * `place` is the place the editor opened on (`null` for a new one), `draft`
 * the place being written.
 */
export function placeHasUnsavedChoices({ place, draft }) {
  const now = placeCoordinates(draft);
  if (!place) return Boolean(now);
  const before = placeCoordinates(place);
  const moved =
    Boolean(now) !== Boolean(before) ||
    (now &&
      before &&
      (now.latitude !== before.latitude || now.longitude !== before.longitude));
  if (moved) return true;
  if (Array.isArray(draft.horizons) && draft.horizons.length)
    return horizonsChanged(place, draft);
  return editedMask(draft.horizonMask) !== editedMask(place.horizonMask);
}
