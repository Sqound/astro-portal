/**
 * The switch of « Mon espace » (a capture's « Rendre publique », the rows of
 * « Ajouter à une galerie »): a check box drawn as a track, its label first.
 * `greyed` keeps it answering a touch while it looks unavailable.
 */
export function Switch({
  id,
  label,
  checked,
  disabled,
  onChange,
  greyed = false,
}) {
  return (
    <label
      className="space-calibration-switch capture-switch"
      htmlFor={id}
      data-greyed={greyed ? "" : undefined}
    >
      <span className="capture-switch-label">{label}</span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        aria-checked={checked}
        aria-disabled={greyed ? "true" : undefined}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="space-calibration-track" aria-hidden="true">
        <span />
      </span>
    </label>
  );
}
