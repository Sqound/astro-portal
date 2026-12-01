// CATALOGUE-DATA-02: the photometric band of a catalogue magnitude. The
// catalogue gives a V magnitude, or OpenNGC's B magnitude when it has no
// visual one (never converted); a B magnitude is written « mag. B 11,1 », a V
// one (or one of unknown band) « mag 7,6 ». The band travels as
// `magnitudeBand` (a target's knowledge, the index's column, a sky list's
// row) or `integratedMagnitudeBand` (a planner candidate).

/** The band of the first of [sources] that names one: `"V"`, `"B"` or null. */
export function magnitudeBandOf(...sources) {
  for (const source of sources) {
    const band = source?.integratedMagnitudeBand ?? source?.magnitudeBand;
    if (band === "V" || band === "B") return band;
  }
  return null;
}

/** True when the magnitude of [sources] is a B magnitude. */
export function isBlueMagnitude(...sources) {
  return magnitudeBandOf(...sources) === "B";
}

// CATALOGUE-MAG-V-CODE-01: the visual magnitude, measured or estimated, and
// how a magnitude is read and written; the rule lives in astro-core, which
// the portal's own screens read too.
export {
  effectiveMagnitude,
  magnitudeLabelKey,
  magnitudeReading,
  magnitudeValueKey,
  magnitudeValueText,
  visualMagnitudeOf,
} from "astro-core/magnitude-reading.js";
