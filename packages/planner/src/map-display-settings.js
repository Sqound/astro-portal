// What the sky map shows of the sky itself -- the constellations, the names of
// the stars, the Sun, the Moon and the planets -- is kept in this browser, like
// the red night mode: never sent to a server, never part of a space, of a plan
// or of a framing. A person who hides the star names for a clean sky finds the
// map as they left it the next time the planner opens.
//
// Every read and write is guarded: a storage that refuses leaves the map with
// its defaults, working.

export const mapDisplayStorageKey = "astro-portal:planner:map-display:v1";

export const constellationModes = ["off", "lines", "art"];

/** What the map shows when nothing was chosen on this device. */
export const defaultMapDisplay = Object.freeze({
  constellations: "lines",
  starNames: true,
  solarSystem: true,
});

const store = () => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

function readRaw(storage) {
  try {
    const raw = storage?.getItem(mapDisplayStorageKey);
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
}

/**
 * The display chosen on this device. Each setting is read on its own: one that
 * is missing or malformed falls back to its default and leaves the others.
 */
export function readMapDisplay(storage = store()) {
  const value = readRaw(storage);
  return {
    constellations: constellationModes.includes(value.constellations)
      ? value.constellations
      : defaultMapDisplay.constellations,
    starNames:
      typeof value.starNames === "boolean"
        ? value.starNames
        : defaultMapDisplay.starNames,
    solarSystem:
      typeof value.solarSystem === "boolean"
        ? value.solarSystem
        : defaultMapDisplay.solarSystem,
  };
}

/**
 * Keeps the settings given, merged into what is already kept; answers whether
 * they could be kept. A choice that cannot be written holds for this page.
 */
export function writeMapDisplay(changes, storage = store()) {
  try {
    const next = { ...readMapDisplay(storage) };
    if (constellationModes.includes(changes?.constellations))
      next.constellations = changes.constellations;
    if (typeof changes?.starNames === "boolean")
      next.starNames = changes.starNames;
    if (typeof changes?.solarSystem === "boolean")
      next.solarSystem = changes.solarSystem;
    storage.setItem(mapDisplayStorageKey, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}
