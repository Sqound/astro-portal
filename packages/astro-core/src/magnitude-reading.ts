// CATALOGUE-MAG-V-CODE-01: the visual magnitude of a target, measured or
// estimated (CATALOGUE-MAG-V-01's rule), and how every screen reads and
// writes a target's magnitude.
//
// The catalogue gives a magnitude and its band (`magnitude`, `magnitudeBand`:
// « V », or OpenNGC's « B » when it has no visual one, never converted), and
// beside them, when it has one, the visual magnitude and its nature:
// `magnitudeV` and `magnitudeVKind` (`measured` | `estimated`); a planner
// candidate carries them as `integratedMagnitude`, `integratedMagnitudeBand`,
// `integratedMagnitudeV` and `integratedMagnitudeVKind`. A catalogue, an app
// or a portal without the two V fields behaves exactly as it always did.
//
// The application reads the same way: both are held to the same cases
// (`fixtures/visual-magnitude-reading.json`).

type Source = Record<string, unknown> | null | undefined;

export type VisualMagnitudeKind = "measured" | "estimated";

/** How a magnitude is written: « mag 7,6 », « V ≈ 12,6 (estimée) », « mag. B 11,1 ». */
export type MagnitudeReading = {
  value: number;
  kind: "measured" | "estimated" | "blue";
};

const present = (raw: unknown): boolean =>
  raw !== null && raw !== undefined && raw !== "";

/**
 * The visual magnitude of the first of [sources] that carries one, with its
 * nature; null when none does. A value without a known nature is not a
 * visual magnitude.
 */
export function visualMagnitudeOf(
  ...sources: Source[]
): { value: number; kind: VisualMagnitudeKind } | null {
  for (const source of sources) {
    const raw = source?.integratedMagnitudeV ?? source?.magnitudeV;
    const kind = source?.integratedMagnitudeVKind ?? source?.magnitudeVKind;
    if (!present(raw)) continue;
    const value = Number(raw);
    if (Number.isFinite(value) && (kind === "measured" || kind === "estimated"))
      return { value, kind };
  }
  return null;
}

/**
 * The magnitude « plus brillante que N » compares: the visual magnitude
 * (measured, else estimated), else the magnitude the catalogue gives, as it
 * is. Null when the target has none.
 */
export function effectiveMagnitude(...sources: Source[]): number | null {
  const visual = visualMagnitudeOf(...sources);
  if (visual) return visual.value;
  for (const source of sources) {
    const raw = source?.integratedMagnitude ?? source?.magnitude;
    if (!present(raw)) continue;
    const value = Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function isBlue(sources: Source[]): boolean {
  for (const source of sources) {
    const band = source?.integratedMagnitudeBand ?? source?.magnitudeBand;
    if (band === "B") return true;
    if (band === "V") return false;
  }
  return false;
}

/**
 * How a target's magnitude is to be written: `measured` (« mag 7,6 »),
 * `estimated` (« V ≈ 12,6 (estimée) ») or `blue` (« mag. B 11,1 »); null
 * with no magnitude. An estimated visual magnitude is never read as a
 * measured one.
 */
export function magnitudeReading(
  ...sources: Source[]
): MagnitudeReading | null {
  const visual = visualMagnitudeOf(...sources);
  if (visual) return { value: visual.value, kind: visual.kind };
  for (const source of sources) {
    const raw = source?.integratedMagnitude ?? source?.magnitude;
    if (!present(raw)) continue;
    const value = Number(raw);
    if (Number.isFinite(value))
      return { value, kind: isBlue(sources) ? "blue" : "measured" };
  }
  return null;
}

/**
 * The message that writes a magnitude of [reading]: the blue one, the
 * estimated one (`short`: « V ≈ 12,6 » where the room is short, a list row
 * or a map marker; else « V ≈ 12,6 (estimée) »), or [measuredKey], the
 * screen's own wording of a measured magnitude. The one place that picks it,
 * so that no screen writes an estimate as a measure.
 */
export function magnitudeValueKey(
  reading: MagnitudeReading | null | undefined,
  measuredKey: string,
  { short = false }: { short?: boolean } = {},
): string {
  if (reading?.kind === "blue") return "magnitudeBlueValue";
  if (reading?.kind === "estimated")
    return short ? "magnitudeEstimatedShort" : "magnitudeEstimatedValue";
  return measuredKey;
}

/** `magnitudeValueKey` for a tile's or a fact's label; the value is written
 * apart, with `magnitudeValueText`. */
export function magnitudeLabelKey(
  reading: MagnitudeReading | null | undefined,
  measuredKey: string,
): string {
  if (reading?.kind === "blue") return "magnitudeBlueLabel";
  if (reading?.kind === "estimated") return "magnitudeEstimatedLabel";
  return measuredKey;
}

/** [text] (the value, already formatted) with the sign of an estimate in
 * front of it when [reading] is one: « ≈ 12,6 ». */
export function magnitudeValueText(
  reading: MagnitudeReading | null | undefined,
  text: string,
): string {
  return reading?.kind === "estimated" ? `≈ ${text}` : text;
}

/**
 * The visual magnitude a catalogue entry's imported `source` record carries,
 * as the two fields the entry exposes (`magnitudeV`, `magnitudeVKind`): a
 * finite number and its nature, and only while [stored], the magnitude the
 * entry holds, is still the source's own (an administrator's value, or a
 * correction, replaces the source's, and the source's V no longer applies).
 * Empty from a source that has none.
 */
export function visualMagnitudeFromSource(
  source: Source,
  stored: unknown,
): { magnitudeV?: number; magnitudeVKind?: VisualMagnitudeKind } {
  const visual = visualMagnitudeOf({
    magnitudeV: source?.magnitudeV,
    magnitudeVKind: source?.magnitudeVKind,
  });
  if (!visual) return {};
  if (present(stored) && Number(source?.magnitude) !== Number(stored))
    return {};
  return { magnitudeV: visual.value, magnitudeVKind: visual.kind };
}
