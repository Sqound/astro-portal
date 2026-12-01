"use client";
import { useState } from "react";
import { WebDialog } from "../dialog/WebDialog.js";
import { message } from "../../i18n.js";
import {
  placeHorizonLimit,
  placeHorizonNameLimit,
  placeHorizons,
} from "../../planner/horizon-mask.js";
import { horizonShownName } from "../../planner/place-horizon-edits.js";

/** The words of a horizon's name: its own, or « Horizon » in the language. */
export function horizonNameText(locale, name) {
  return horizonShownName(name, message(locale, "placeHorizonDefaultName"));
}

/**
 * The one selector of a place's horizons (HORIZONS-04-WEB, planches H, K, L),
 * chips in a row, in three modes:
 *
 * - `choice` (H, the plan's horizon chosen with its place): one chip per
 *   horizon, no « Combiné »; `selectedId` is the plan's;
 * - `view` (L, the place's sheet and the horizon's viewer): « Combiné »
 *   first (`selectedId` `null`), then one chip per horizon; it changes what
 *   is shown, it writes nothing;
 * - `edit` (K, the place editor's line): one chip per horizon, then
 *   « Nouvel horizon » (`onAdd`, not offered at six) and the pencil that
 *   renames the chosen one (`onRename`). HORIZON-RIGHTS-01: `addHeld`
 *   (`{ chip, open }`, from the planner where « Planification avancée » is
 *   sold and not held) carries its chip after « Nouvel horizon » and opens
 *   its offers instead of adding.
 *
 * `horizons` are the place's (`placeHorizons`), or `place` gives them.
 * Nothing is drawn for a place with one horizon or none, but in `edit` with
 * one. `label` names the row (« Horizon de ce plan », « Horizon »).
 */
export function PlaceHorizonSelector({
  locale,
  place = null,
  horizons: given = null,
  selectedId = null,
  mode = "view",
  label = null,
  onChange,
  onAdd = null,
  onRename = null,
  addHeld = null,
}) {
  const horizons = given ?? placeHorizons(place);
  if (horizons.length < (mode === "edit" ? 1 : 2)) return null;
  const chips = [
    ...(mode === "view"
      ? [{ id: null, name: message(locale, "placeHorizonCombined") }]
      : []),
    ...horizons.map((horizon) => ({
      id: horizon.id,
      name: horizonNameText(locale, horizon.name),
    })),
  ];
  const groupLabel = label ?? message(locale, "placeHorizonSelectorLabel");
  return (
    <div
      className={`place-horizon-selector is-${mode}`}
      data-testid="place-horizon-selector"
      data-mode={mode}
    >
      {label ? (
        <span className="place-horizon-selector-label">{label}</span>
      ) : null}
      <div
        className="place-horizon-chips"
        role="radiogroup"
        aria-label={groupLabel}
      >
        {chips.map((chip) => {
          const selected = chip.id === selectedId;
          return (
            <button
              key={chip.id ?? "combined"}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`place-horizon-chip${selected ? " is-selected" : ""}`}
              data-horizon-id={chip.id ?? "combined"}
              onClick={() => {
                if (!selected) onChange?.(chip.id);
              }}
            >
              {chip.name}
            </button>
          );
        })}
      </div>
      {mode === "edit" && onAdd && horizons.length < placeHorizonLimit ? (
        <button
          type="button"
          className="btn-link place-horizon-add"
          data-testid="place-horizon-add"
          data-held={addHeld ? "true" : undefined}
          onClick={addHeld ? addHeld.open : onAdd}
        >
          + {message(locale, "placeHorizonNew")}
          {addHeld ? addHeld.chip : null}
        </button>
      ) : null}
      {mode === "edit" && onRename && selectedId ? (
        <button
          type="button"
          className="btn-link place-horizon-rename"
          data-testid="place-horizon-rename"
          aria-label={message(locale, "placeHorizonRename")}
          title={message(locale, "placeHorizonRename")}
          onClick={() => onRename(selectedId)}
        >
          <PencilGlyph />
        </button>
      ) : null}
    </div>
  );
}

export function PencilGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="place-horizon-glyph"
    >
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="m13.5 6.5 4 4" />
    </svg>
  );
}

export function BinGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="place-horizon-glyph"
    >
      <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />
    </svg>
  );
}

/**
 * « Nom de l’horizon »: one field (100 characters), « Annuler » a link,
 * « Enregistrer » the primary. `onSave(name)` gets the trimmed name.
 */
export function HorizonNameDialog({ locale, name = "", onCancel, onSave }) {
  const [value, setValue] = useState(name);
  const text = value.trim();
  return (
    <WebDialog
      className="planner-confirmation-dialog place-horizon-name-dialog"
      title={message(locale, "placeHorizonNameTitle")}
      titleAs="h3"
      closeLabel={message(locale, "plannerCancel")}
      closeOnBackdrop
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn-link" onClick={onCancel}>
            {message(locale, "plannerCancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="place-horizon-name-save"
            disabled={!text}
            onClick={() => onSave(text)}
          >
            {message(locale, "placeHorizonNameSave")}
          </button>
        </>
      }
    >
      <input
        type="text"
        className="place-horizon-name-input"
        aria-label={message(locale, "placeHorizonNameTitle")}
        maxLength={placeHorizonNameLimit}
        value={value}
        data-autofocus=""
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && text) {
            event.preventDefault();
            onSave(text);
          }
        }}
      />
    </WebDialog>
  );
}

/**
 * The confirmation of removing one horizon: « Retirer » in the destructive
 * tint, « Annuler » a link; the sentence says what stays, and, for the last
 * horizon, that the place's horizon will be to record.
 */
export function HorizonRemoveDialog({
  locale,
  name,
  last = false,
  onCancel,
  onConfirm,
}) {
  return (
    <WebDialog
      className="planner-confirmation-dialog"
      title={message(locale, "placeHorizonRemoveTitle").replace(
        "{name}",
        horizonNameText(locale, name),
      )}
      titleAs="h3"
      closeLabel={message(locale, "plannerCancel")}
      closeOnBackdrop
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn-link" onClick={onCancel}>
            {message(locale, "plannerCancel")}
          </button>
          <button
            type="button"
            className="btn-primary is-destructive"
            data-testid="place-horizon-remove-confirm"
            onClick={onConfirm}
          >
            {message(locale, "placeHorizonRemoveConfirm")}
          </button>
        </>
      }
    >
      <p>
        {message(
          locale,
          last ? "placeHorizonRemoveLastBody" : "placeHorizonRemoveBody",
        )}
      </p>
    </WebDialog>
  );
}
