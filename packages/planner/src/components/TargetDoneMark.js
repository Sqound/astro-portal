import { createContext, useContext, useId } from "react";
import { message } from "portal/i18n.js";
import { targetDoneState } from "../target-done-state.js";

// the bookmark a card has always carried in the
// corner of its picture, coloured by how the target was done — gold
// photographed, violet observed (`--visual-accent`), gold and violet bands
// both — and absent for a target not done. In the red mode
// (`html[data-night-mode="on"]`) the filter turns every hue red, so the
// stylesheet lets the shape carry the state: solid, hatched, half and half.
// The app draws the same mark (the phone's port).

/** The index the planner read (`targetDoneIndex`), for every card below. */
export const TargetDoneContext = createContext(null);

/** The state of [target] by the index of the planner, `none` without one. */
export function useTargetDoneState(target) {
  return targetDoneState(target, useContext(TargetDoneContext));
}

/** The words of a state: the mark's accessible name, its line in the legend. */
export function targetDoneLabel(locale, state) {
  return message(
    locale,
    {
      photo: "plannerAlreadyCaptured",
      visual: "plannerAlreadyObserved",
      both: "plannerAlreadyBoth",
    }[state],
  );
}

// The Material bookmark (`Icons.bookmark`) on its 24-unit grid, the bands
// rising to the right every 3.4 units, the upper-left half for the red mode.
const bookmark = "M7 3h10a2 2 0 0 1 2 2v16l-7-3-7 3V5a2 2 0 0 1 2-2z";
const bands = Array.from({ length: 14 }, (_, index) => {
  const x = -24 + index * 3.4;
  return `M${x} 24h1.7l24-24h-1.7z`;
}).join("");
const upperLeft = "M0 0h24L0 24z";

/**
 * The bookmark of [state]; nothing for `none`. [label] false leaves it silent
 * (the legend and the filter write the words beside it).
 */
export function TargetDoneMark({
  state,
  locale,
  className = "",
  label = true,
}) {
  const clip = `target-done-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (!["photo", "visual", "both"].includes(state)) return null;
  const words = label ? targetDoneLabel(locale, state) : null;
  return (
    <svg
      className={`target-done-mark is-${state}${className ? ` ${className}` : ""}`}
      viewBox="0 0 24 24"
      data-state={state}
      role={words ? "img" : undefined}
      aria-label={words || undefined}
      aria-hidden={words ? undefined : "true"}
    >
      {words && <title>{words}</title>}
      <clipPath id={clip}>
        <path d={bookmark} />
      </clipPath>
      <path className="target-done-mark-shape" d={bookmark} />
      <g clipPath={`url(#${clip})`}>
        <path className="target-done-mark-bands" d={bands} />
        <path className="target-done-mark-half" d={upperLeft} />
      </g>
      <path className="target-done-mark-outline" d={bookmark} />
    </svg>
  );
}

/** « Marques de la cible »: the three bookmarks and their words. */
export function TargetDoneLegend({ locale }) {
  return (
    <section className="target-done-legend">
      <h3>{message(locale, "plannerTargetDoneLegend")}</h3>
      <ul>
        {["photo", "visual", "both"].map((state) => (
          <li key={state} data-state={state}>
            <TargetDoneMark state={state} locale={locale} label={false} />
            <span>{targetDoneLabel(locale, state)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The five values of « Déjà faite », for a `<select>`. */
export function targetDoneFilterOptions(locale) {
  return [
    ["", message(locale, "plannerTargetCatalogueAllTargets")],
    ["photo", message(locale, "plannerTargetDonePhoto")],
    ["visual", message(locale, "plannerTargetDoneVisual")],
    ["both", message(locale, "plannerTargetDoneBoth")],
    ["none", message(locale, "plannerTargetDoneNone")],
  ];
}
