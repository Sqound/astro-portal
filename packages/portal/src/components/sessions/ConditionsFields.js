import { message } from "../../i18n.js";
import {
  CONDITION_SCALE,
  CONDITION_SKIES,
  CONDITION_WINDS,
  scaleWord,
  skyChoiceLabel,
  windChoiceLabel,
} from "./condition-facts.js";

// JOURNAL-COMPLET-CODE-02 (B1, B2): the five optional touches of « Conditions
// de la nuit », shared by the debriefing's card and by « Ajouter un
// événement » (kind « État du ciel »). A touch is a large target (gloves) and
// a second touch on the chosen answer removes it: nothing is ever required.
// The phone app has its twin.

function Choice({ selected, onChoose, children, scale = false, testId }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`condition-choice${selected ? " is-selected" : ""}${scale ? " is-scale" : ""}`}
      data-testid={testId}
      onClick={onChoose}
    >
      {children}
    </button>
  );
}

function Scale({ locale, scale, value, onChange }) {
  const label = message(
    locale,
    scale === "seeing" ? "nightCondSeeing" : "nightCondTransparency",
  );
  return (
    <div className="condition-block" data-testid={`condition-${scale}`}>
      <span className="condition-caption">{label}</span>
      <div
        className="condition-row condition-scale"
        role="radiogroup"
        aria-label={label}
      >
        {CONDITION_SCALE.map((figure) => (
          <Choice
            key={figure}
            scale
            selected={value === figure}
            testId={`condition-${scale}-${figure}`}
            onChoose={() => onChange(value === figure ? null : figure)}
          >
            <span className="condition-figure">{figure}</span>
            <span className="condition-word">
              {scaleWord(locale, scale, figure)}
            </span>
          </Choice>
        ))}
      </div>
    </div>
  );
}

/**
 * `value` is `{ sky, transparency, seeing, wind, dew }` (`emptyConditions`);
 * `onChange(patch)` receives the touch that changed. `skyChoices` limits the
 * sky row when the caller offers a finer one of its own (`false` hides it).
 */
export function ConditionsFields({ locale, value, onChange, showSky = true }) {
  const toggle = (key, next) =>
    onChange({ [key]: value[key] === next ? null : next });
  return (
    <div className="condition-fields">
      {showSky ? (
        <div
          className="condition-row"
          role="radiogroup"
          aria-label={message(locale, "sessionPageEventSky")}
        >
          {CONDITION_SKIES.map((sky) => (
            <Choice
              key={sky}
              selected={value.sky === sky}
              testId={`condition-sky-${sky}`}
              onChoose={() => toggle("sky", sky)}
            >
              {skyChoiceLabel(locale, sky)}
            </Choice>
          ))}
        </div>
      ) : null}
      <Scale
        locale={locale}
        scale="transparency"
        value={value.transparency}
        onChange={(next) => onChange({ transparency: next })}
      />
      <Scale
        locale={locale}
        scale="seeing"
        value={value.seeing}
        onChange={(next) => onChange({ seeing: next })}
      />
      <div className="condition-block" data-testid="condition-wind">
        <span className="condition-caption">
          {message(locale, "nightCondWind")}
        </span>
        <div
          className="condition-row"
          role="radiogroup"
          aria-label={message(locale, "nightCondWind")}
        >
          {CONDITION_WINDS.map((wind) => (
            <Choice
              key={wind}
              selected={value.wind === wind}
              testId={`condition-wind-${wind}`}
              onChoose={() => toggle("wind", wind)}
            >
              {windChoiceLabel(locale, wind)}
            </Choice>
          ))}
        </div>
      </div>
      <div className="condition-block" data-testid="condition-dew">
        <span className="condition-caption">
          {message(locale, "nightCondDew")}
        </span>
        <div
          className="condition-row"
          role="radiogroup"
          aria-label={message(locale, "nightCondDew")}
        >
          {[false, true].map((dew) => (
            <Choice
              key={String(dew)}
              selected={value.dew === dew}
              testId={`condition-dew-${dew ? "yes" : "no"}`}
              onChoose={() => toggle("dew", dew)}
            >
              {message(locale, dew ? "nightCondDewYes" : "nightCondDewNo")}
            </Choice>
          ))}
        </div>
      </div>
    </div>
  );
}
