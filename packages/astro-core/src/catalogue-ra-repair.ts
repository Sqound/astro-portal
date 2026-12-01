// Plan items frozen with a right ascension multiplied by 15.
//
// Until the 1.3.3 an item added to a plan from the catalogue read on the phone
// (the on-device index, which gives degrees) went through a conversion that
// assumed hours and multiplied the right ascension by 15 once more. The item
// kept `coordinateUnit: "degrees"`, so every reader took it at its word: M42
// at 1257.3° instead of 83.8°. The declination was right. The phone repairs
// such items when it opens its plans; this is the
// same rule for the readers that still see the plans as they were synchronised
// (the web planner). It is a reading: nothing here writes anything.
//
// An item is recognised only without doubt:
// - a catalogue target in degrees (`plannerSource: "catalogue"`,
//   `coordinateUnit: "degrees"`), not a framing (no `framingId`, no
//   `framing`), not a planet placed by the ephemeris, not already corrected
//   (`coordinateCorrection`);
// - with the catalogue: it holds the id, the declination is the catalogue's
//   and the right ascension is fifteen times the catalogue's, each to
//   `CATALOGUE_RA_REPAIR_TOLERANCE_DEGREES`; an item whose position is
//   neither the catalogue's nor fifteen times it is left as it is;
// - without the catalogue, or for an id it does not hold: only a right
//   ascension that cannot be one (360° or more, below 15 × 360°) is divided
//   by 15. A right ascension below 360° is left, since it may be a true one.
//
// A position the person typed or moved is never touched: a framing reference,
// a target with its own framing, a target added by coordinates or by a
// framing, a target served in hours.

type Coordinate = { ra: number; dec: number };
type Plain = Record<string, unknown>;

/** A catalogue position (degrees) by target id, or `null` when unknown. */
export type CatalogueCoordinateLookup = (id: string) => Coordinate | null;

/**
 * How far, in degrees, a frozen position may stand from the catalogue's (its
 * declination, and its right ascension divided by 15) and still be read as
 * the catalogue's: 0.01° (36″). Far below what separates a factor of 15 from
 * a factor of 1 for any right ascension above 0.01°.
 */
export const CATALOGUE_RA_REPAIR_TOLERANCE_DEGREES = 0.01;

/** The `reason` of the `coordinateCorrection` record a repaired target gets. */
export const CATALOGUE_RA_REPAIR_REASON = "catalogue-degrees-times-15";

const isPlain = (value: unknown): value is Plain =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The catalogue positions of `targets` (planner targets whose coordinate is in
 * degrees and whose `coordinateOrigin` is `"catalogue-hours"`: what
 * `cataloguePlannerCoordinate` gives), as a look-up. `null` when there are
 * none, which makes the repair take the case without a catalogue.
 */
export function catalogueCoordinateLookupOfTargets(
  targets: unknown,
): CatalogueCoordinateLookup | null {
  if (!Array.isArray(targets) || !targets.length) return null;
  let byId: Map<string, Coordinate> | null = null;
  return (id) => {
    if (!byId) {
      byId = new Map();
      for (const target of targets) {
        if (
          !isPlain(target) ||
          target.coordinateOrigin !== "catalogue-hours" ||
          typeof target.id !== "string" ||
          !isPlain(target.coordinate)
        )
          continue;
        const { ra, dec } = target.coordinate;
        if (
          typeof ra === "number" &&
          Number.isFinite(ra) &&
          typeof dec === "number" &&
          Number.isFinite(dec)
        )
          byId.set(target.id, { ra, dec });
      }
    }
    return byId.get(id) ?? null;
  };
}

/**
 * `target` with its right ascension divided by 15 when it is recognised as
 * frozen by the defect (see the top of this file), `null` otherwise.
 */
export function catalogueRaRepairedTarget(
  target: Plain,
  lookup: CatalogueCoordinateLookup | null | undefined,
): Plain | null {
  if (target.plannerSource !== "catalogue") return null;
  if (target.coordinateUnit !== "degrees") return null;
  if (target.framing != null || target.framingId != null) return null;
  if (target.coordinateOrigin === "ephemeris") return null;
  if (Object.hasOwn(target, "coordinateCorrection")) return null;
  const id = target.id;
  if (typeof id !== "string" || !id) return null;
  const coordinate = target.coordinate;
  if (!isPlain(coordinate)) return null;
  const { ra, dec } = coordinate;
  if (
    typeof ra !== "number" ||
    !Number.isFinite(ra) ||
    typeof dec !== "number" ||
    !Number.isFinite(dec)
  )
    return null;
  const catalogue = lookup ? lookup(id) : null;
  if (catalogue) {
    const tolerance = CATALOGUE_RA_REPAIR_TOLERANCE_DEGREES;
    if (Math.abs(dec - catalogue.dec) > tolerance) return null;
    if (Math.abs(ra / 15 - catalogue.ra) > tolerance) return null;
    // Fifteen times a right ascension of almost 0° is that right ascension:
    // nothing to tell apart, nothing worth moving.
    if (Math.abs(ra - catalogue.ra) <= tolerance) return null;
  } else if (ra < 360 || ra >= 360 * 15 || Math.abs(dec) > 90) return null;
  const previous = { ...coordinate };
  return {
    ...target,
    coordinate: { ...previous, ra: ra / 15 },
    coordinateCorrection: {
      previous,
      reason: CATALOGUE_RA_REPAIR_REASON,
    },
  };
}

/**
 * `items` (a plan's `items`) with every item `catalogueRaRepairedTarget`
 * recognises repaired, in the same order, every other entry the same object;
 * `null` when none was.
 */
export function catalogueRaRepairedItems(
  items: unknown,
  lookup: CatalogueCoordinateLookup | null | undefined,
): unknown[] | null {
  if (!Array.isArray(items)) return null;
  let changed = false;
  const next = items.map((raw) => {
    if (!isPlain(raw)) return raw;
    if (typeof raw.framingId === "string" && raw.framingId) return raw;
    if (!isPlain(raw.target)) return raw;
    const repaired = catalogueRaRepairedTarget(raw.target, lookup);
    if (!repaired) return raw;
    changed = true;
    return { ...raw, target: repaired };
  });
  return changed ? next : null;
}

/**
 * `plans` with the items of each plan repaired; the same array when nothing
 * was, and a plan with nothing to repair is the same object. Every plan is
 * read, the plans of nights done included: the phone leaves those alone
 * because repairing is a write there, and a write to a plan closed by a
 * debriefing is refused. Here it is a reading, so a closed night shows its
 * targets where they are.
 */
export function catalogueRaRepairedPlans<T>(
  plans: T[],
  lookup: CatalogueCoordinateLookup | null | undefined,
): T[] {
  if (!Array.isArray(plans)) return plans;
  let changed = false;
  const next = plans.map((plan) => {
    if (!isPlain(plan)) return plan;
    const items = catalogueRaRepairedItems(plan.items, lookup);
    if (!items) return plan;
    changed = true;
    return { ...plan, items } as T;
  });
  return changed ? next : plans;
}
