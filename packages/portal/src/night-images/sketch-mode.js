// CROQUIS-DESACTIVER-01: the sketch mode is off in the 1.3.0 (the owner,
// 22/11/2026), on the web as in the app. Off, the card of a night's images is
// « Photos de la nuit », its sentence does not speak of sketches and nothing
// lets one make an image a sketch; an image already of kind `sketch` is still
// shown. To bring it back for the 1.4.0: change `false` to `true`.
export const SKETCH_MODE_COMPILED = false;

/** Whether the sketch mode exists in this build; only a test overrides it. */
export function sketchModeEnabled() {
  const override = globalThis.__planastroSketchModeTestOverride;
  return typeof override === "boolean" ? override : SKETCH_MODE_COMPILED;
}
