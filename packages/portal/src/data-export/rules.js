/**
 * « Exporter mes données »: the rule that turns what a space (or a phone)
 * holds into the files of `planastro-export-<AAAA-MM-JJ>.zip` — one JSON per
 * ticked box and a `README.md` naming the format version. Pinned by
 * the fixtures `data-export` and `data-export-summary`.
 *
 * The rule never reads a database: its caller hands it a `source` already
 * gathered — the service from its repositories (`./service.js`), a client
 * from its local data — in this shape (every list may be
 * absent, which reads as empty):
 *
 * - `plans`: the plans, each the planner's plan (`id`, `date`, `name`,
 *   `items`, …) with the resource's own id as `resourceId` when there is one;
 * - `nights`: the planner's nights (the planner document's `nights`, each
 *   `{ id, date, location, … }` as the planner keeps it — the night a plan
 *   names by its `nightId`); a client that keeps none of its own sends an
 *   empty list;
 * - `projects`: the multi-night plans, as their resources;
 * - `places`: the personal places, each with its horizons (`horizons`, the
 *   combined `horizonMask` beside them; a place written before the field has
 *   its one `horizonMask`);
 * - `horizonProfiles`: the horizons recorded apart from a place;
 * - `equipment`: the owner's equipment inventory;
 * - `framings`: the saved framings;
 * - `sessions`: the nights executed, each with its `events`;
 * - `debriefs`: the debriefings, `{ planId, outcome, decidedAt, targets }`;
 * - `skyMeasurements`: the measured sky backgrounds, `{ placeId, measures }`;
 * - `galleries`: the private galleries of the space, each `{ id, default,
 *   name, content, mode, createdAt, updatedAt, captures }` — never its
 *   address, so that a file passed on opens no gallery (a phone sends them
 *   only when its service gave them).
 *
 * Identifiers are kept as they are: the import of a private portal finds a
 * record by its identifier and never overwrites one already there.
 */

export const DATA_EXPORT_FORMAT_VERSION = 1;

/** The file of each box inside the ZIP, in the order of the screen. */
export const DATA_EXPORT_FILES = Object.freeze({
  plans: "plans.json",
  places: "places.json",
  equipment: "equipment.json",
  framings: "framings.json",
  journal: "journal.json",
  "sky-measurements": "sky-measurements.json",
  galleries: "galleries.json",
});

/** The seven boxes, in the order of the screen and of the file. */
export const DATA_EXPORT_PARTS = Object.freeze(Object.keys(DATA_EXPORT_FILES));

/**
 * The boxes every reader of format version 1 knows: the README's `parts:`
 * line names only these. A reader written before a later box (a private
 * portal, an application of the stores) refuses a README whose `parts:`
 * names a box it does not know, but ignores a front line it does not read
 * and a JSON file the format does not name.
 */
export const DATA_EXPORT_FIRST_PARTS = Object.freeze([
  "plans",
  "places",
  "equipment",
  "framings",
  "journal",
  "sky-measurements",
]);

/**
 * The boxes added to format version 1 after it was first read: the README
 * names them on its own front line, `addedParts:`, after `parts:`.
 */
export const DATA_EXPORT_ADDED_PARTS = Object.freeze(
  DATA_EXPORT_PARTS.filter((part) => !DATA_EXPORT_FIRST_PARTS.includes(part)),
);

export const DATA_EXPORT_README = "README.md";

/** The line of the README (and of the ⓘ) on the private gallery's images. */
export const DATA_EXPORT_GALLERY_LINE =
  "Les images de la galerie privée restent dans l’espace : elles ne sont pas dans le fichier.";

const list = (value) =>
  Array.isArray(value)
    ? value.filter(
        (entry) => entry && typeof entry === "object" && !Array.isArray(entry),
      )
    : [];

/**
 * The boxes asked for, in the canonical order, each once; `null` when one
 * of them is not a box (the caller answers « invalid request »). A string is
 * read as the query's comma-separated list.
 */
export function dataExportParts(value) {
  const asked =
    typeof value === "string"
      ? value
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean)
      : Array.isArray(value)
        ? value.map((part) => String(part))
        : [];
  if (asked.some((part) => !DATA_EXPORT_PARTS.includes(part))) return null;
  return DATA_EXPORT_PARTS.filter((part) => asked.includes(part));
}

/** `planastro-export-2026-10-05.zip`, or `null` for a date that is not one. */
export function dataExportFilename(date) {
  const text = String(date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== text
  )
    return null;
  return `planastro-export-${text}.zip`;
}

/**
 * Whether a place's own horizon was recorded: a mask that is on and lifts
 * the horizon somewhere (a flat mask hides nothing and was never drawn).
 */
function recordedHorizon(mask) {
  if (!mask || typeof mask !== "object" || mask.enabled !== true) return false;
  return list(mask.points).some(
    (point) => typeof point.altitude === "number" && point.altitude > 0,
  );
}

/**
 * How many horizons of a place were recorded: each of its `horizons` whose
 * mask is recorded; a place written before the field, its one mask.
 */
function recordedHorizonCount(place) {
  if (Array.isArray(place.horizons))
    return list(place.horizons).filter((horizon) =>
      recordedHorizon(horizon.mask),
    ).length;
  return recordedHorizon(place.horizonMask) ? 1 : 0;
}

/**
 * The counts of the seven boxes: « Plans · dont 1 plan multi-nuits · 12 »
 * (the multi-night plans are among the plans), « 4 lieux, 3 horizons
 * relevés », « 5 », « 7 », « 18 nuits », « 6 mesures », « 3 » galleries.
 */
export function dataExportCounts(source = {}) {
  const projects = list(source?.projects).length;
  const places = list(source?.places);
  return {
    plans: {
      count: list(source?.plans).length + projects,
      multiNight: projects,
    },
    places: {
      count: places.length,
      horizons:
        places.reduce(
          (total, place) => total + recordedHorizonCount(place),
          0,
        ) + list(source?.horizonProfiles).length,
    },
    equipment: { count: list(source?.equipment).length },
    framings: { count: list(source?.framings).length },
    journal: { count: list(source?.sessions).length },
    "sky-measurements": {
      count: list(source?.skyMeasurements).reduce(
        (total, place) => total + list(place.measures).length,
        0,
      ),
    },
    galleries: { count: list(source?.galleries).length },
  };
}

function partContent(part, source) {
  switch (part) {
    case "plans":
      return {
        plans: list(source.plans),
        nights: list(source.nights),
        projects: list(source.projects),
      };
    case "places":
      return {
        places: list(source.places),
        horizonProfiles: list(source.horizonProfiles),
      };
    case "equipment":
      return { equipment: list(source.equipment) };
    case "framings":
      return { framings: list(source.framings) };
    case "journal":
      return {
        sessions: list(source.sessions).map((session) => ({
          ...session,
          events: list(session.events),
        })),
        debriefs: list(source.debriefs),
      };
    case "galleries":
      return { galleries: list(source.galleries) };
    default:
      return {
        places: list(source.skyMeasurements).map((place) => ({
          ...place,
          measures: list(place.measures),
        })),
      };
  }
}

/** The instant of the export as the files write it, or `null`. */
function exportInstant(value) {
  const stamp = value instanceof Date ? value : new Date(String(value ?? ""));
  return Number.isNaN(stamp.getTime()) ? null : stamp.toISOString();
}

const README_LINES = {
  plans: [
    "Plans (plans d’une nuit et plans multi-nuits)",
    "Plans (one-night plans and multi-night plans)",
  ],
  places: ["Lieux et horizons relevés", "Places and recorded horizons"],
  equipment: ["Matériel", "Equipment"],
  framings: ["Cadrages", "Framings"],
  journal: [
    "Journal et bilans (sessions exécutées, leurs événements, leurs bilans)",
    "Journal and debriefings (sessions executed, their events, their debriefings)",
  ],
  "sky-measurements": ["Fond de ciel mesuré", "Measured sky background"],
  galleries: [
    "Galeries privées (noms, contenus, accès et captures choisies, sans leur adresse)",
    "Private galleries (names, contents, access and chosen captures, without their address)",
  ],
};

/**
 * The README of the file. Its first lines are read by a machine (the
 * import of a private portal): `formatVersion: 1`, the instant of the export
 * and the boxes present, one `key: value` each, then a blank line; the rest
 * is for the person who opens it. `parts:` names the first boxes only
 * (`DATA_EXPORT_FIRST_PARTS`); a box added later is named on the line
 * `addedParts:`, written only when the file holds one, so that a file of
 * the first boxes is the same as before and a reader of before still reads
 * the rest of a file that holds a later box.
 */
export function dataExportReadme({ parts, exportedAt } = {}) {
  const present = dataExportParts(parts) || [];
  const added = present.filter((part) =>
    DATA_EXPORT_ADDED_PARTS.includes(part),
  );
  const files = present.map(
    (part) => `- ${DATA_EXPORT_FILES[part]} — ${README_LINES[part][0]}`,
  );
  const filesEn = present.map(
    (part) => `- ${DATA_EXPORT_FILES[part]} — ${README_LINES[part][1]}`,
  );
  return [
    `formatVersion: ${DATA_EXPORT_FORMAT_VERSION}`,
    `exportedAt: ${exportInstant(exportedAt) ?? ""}`,
    `parts: ${present.filter((part) => !added.includes(part)).join(", ")}`,
    ...(added.length ? [`addedParts: ${added.join(", ")}`] : []),
    "",
    "# OmnAstro — mes données",
    "",
    "Ce fichier .zip contient un fichier JSON par élément coché, décrit par son schéma (format version 1) :",
    "",
    ...files,
    "",
    DATA_EXPORT_GALLERY_LINE,
    "",
    "Il se charge tel quel dans un portail privé OmnAstro.",
    "",
    "---",
    "",
    "This .zip file holds one JSON file per ticked item, each described by its schema (format version 1):",
    "",
    ...filesEn,
    "",
    "The private gallery’s images stay in the space: they are not in the file.",
    "",
    "It loads as it is into a private OmnAstro portal.",
    "",
  ].join("\n");
}

/**
 * The README's first lines as an object (`export/data-export-readme.schema.json`),
 * or `null` when the text does not start with them. The boxes of `addedParts:`
 * follow those of `parts:`.
 */
export function parseDataExportReadme(text) {
  const lines = String(text ?? "").split("\n");
  const fields = {};
  for (const line of lines) {
    if (!line.trim()) break;
    const match = /^([A-Za-z]+): ?(.*)$/.exec(line);
    if (!match) return null;
    fields[match[1]] = match[2];
  }
  const version = Number(fields.formatVersion);
  if (!Number.isInteger(version) || !fields.exportedAt) return null;
  const names = (value) =>
    String(value ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  return {
    formatVersion: version,
    exportedAt: fields.exportedAt,
    parts: [...names(fields.parts), ...names(fields.addedParts)],
  };
}

/**
 * The files of the export: the README first, then one JSON per ticked box,
 * in the order of the boxes. A box with nothing is still a file (its lists
 * are empty); an unticked box is no file at all.
 */
export function dataExportDocuments({ parts, exportedAt, source } = {}) {
  const present = dataExportParts(parts) || [];
  const instant = exportInstant(exportedAt);
  const data = source && typeof source === "object" ? source : {};
  return {
    files: [
      {
        name: DATA_EXPORT_README,
        text: dataExportReadme({ parts: present, exportedAt: instant }),
      },
      ...present.map((part) => ({
        name: DATA_EXPORT_FILES[part],
        document: {
          formatVersion: DATA_EXPORT_FORMAT_VERSION,
          part,
          exportedAt: instant,
          ...partContent(part, data),
        },
      })),
    ],
  };
}

/** A file's bytes as they are written: JSON with two spaces and a newline. */
export function dataExportFileText(file) {
  return typeof file.text === "string"
    ? file.text
    : `${JSON.stringify(file.document, null, 2)}\n`;
}
