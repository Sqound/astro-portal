/**
 * « Composer une planche »: the settings of a composite of a space's
 * captures and where everything sits on it — one module for the server,
 * which renders the file (`capture-composite.js`), and the browser, which
 * draws the low-resolution preview with the same geometry, so that the
 * preview is the file in small.
 *
 * A composite is a grid of square tiles on black, each tile the shared copy
 * of a capture (`shared.jpg`, never the original) cut to a square, with an
 * optional caption under it, an optional title above the grid and the mark
 * of the product in the bottom right corner, small and grey: always there
 * (an owner who wants it gone retouches the file — it sits alone on black).
 *
 * Nothing here imports a Node module: the browser loads it as it is.
 */

/** Sixteen images at most: the four-by-four grid of the model. */
export const COMPOSITE_MAX_IMAGES = 16;

/** « Automatique », « 2 × 2 », « 3 × 3 », « 4 × 4 »: the columns. */
export const COMPOSITE_GRIDS = Object.freeze(["auto", "2", "3", "4"]);

/** « Nom et désignation », « Nom seul », « Aucune ». */
export const COMPOSITE_CAPTIONS = Object.freeze(["both", "name", "none"]);

/** The width of the composite: « Pour l'écran », « Pour l'impression ». */
export const COMPOSITE_SIZES = Object.freeze({ screen: 4096, print: 8192 });

/** The formats of a download. Never JPEG: a composite is kept lossless. */
export const COMPOSITE_FORMATS = Object.freeze(["png", "tiff"]);

/** The title drawn above the grid, a capture's title at most. */
export const COMPOSITE_TITLE_MAX = 80;

/** The colours of the file: the ground, the texts, the mark. */
export const COMPOSITE_COLOURS = Object.freeze({
  ground: "#000000",
  title: "#f1f1f1",
  name: "#eeeeee",
  designation: "#9a9a9a",
  mark: "#5c5c5c",
});

/** The word of the mark: the product's name, never translated. */
export const COMPOSITE_MARK = "OmnAstro";

export class CompositeError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = "CompositeError";
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

const invalid = (message) =>
  new CompositeError("invalid_request", message, 400);

const KEYS = new Set([
  "captureIds",
  "grid",
  "caption",
  "title",
  "size",
  "format",
  "keep",
]);

/**
 * The body of `POST /v1/manage/captures/composite`, checked strictly:
 * `captureIds` (1 to 16 distinct identifiers, the order of the grid),
 * `grid` (`auto` by default), `caption` (`both`), `title` (80 characters at
 * most, trimmed; empty: none), `size` (`screen`), `format` (`png`) and
 * `keep` (`false`; `true` keeps the PNG as a capture of the space, which
 * only a PNG can be). An unknown property is refused.
 */
export function parseCompositeRequest(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw invalid("The request body must be a JSON object.");
  for (const key of Object.keys(body))
    if (!KEYS.has(key)) throw invalid(`Unexpected property "${key}".`);
  const { captureIds } = body;
  if (!Array.isArray(captureIds) || captureIds.length < 1)
    throw invalid("captureIds is a list of one capture at least.");
  if (captureIds.length > COMPOSITE_MAX_IMAGES)
    throw new CompositeError(
      "composite_too_many_images",
      `A composite holds ${COMPOSITE_MAX_IMAGES} images at most.`,
      400,
      { limit: COMPOSITE_MAX_IMAGES },
    );
  for (const id of captureIds)
    if (typeof id !== "string" || id.length < 1 || id.length > 200)
      throw invalid("captureIds holds identifiers.");
  if (new Set(captureIds).size !== captureIds.length)
    throw invalid("captureIds names each capture once.");
  const pick = (value, allowed, fallback, label) => {
    if (value === undefined || value === null) return fallback;
    const text = String(value);
    if (typeof value === "object" || !allowed.includes(text))
      throw invalid(`${label} is one of ${allowed.join(", ")}.`);
    return text;
  };
  const grid = pick(body.grid, COMPOSITE_GRIDS, "auto", "grid");
  const caption = pick(body.caption, COMPOSITE_CAPTIONS, "both", "caption");
  const size = pick(body.size, Object.keys(COMPOSITE_SIZES), "screen", "size");
  const format = pick(body.format, COMPOSITE_FORMATS, "png", "format");
  let title = "";
  if (body.title !== undefined && body.title !== null) {
    if (typeof body.title !== "string") throw invalid("title is a string.");
    title = body.title.replace(/\s+/g, " ").trim();
    if ([...title].length > COMPOSITE_TITLE_MAX)
      throw invalid(`title holds ${COMPOSITE_TITLE_MAX} characters at most.`);
  }
  if (
    body.keep !== undefined &&
    body.keep !== null &&
    typeof body.keep !== "boolean"
  )
    throw invalid("keep is a boolean.");
  const keep = body.keep === true;
  if (keep && format !== "png")
    throw invalid("Only a PNG is kept as a capture (format png).");
  return {
    captureIds: [...captureIds],
    grid,
    caption,
    title,
    size,
    format,
    keep,
  };
}

/**
 * The columns of `count` images: the grid asked, else (« Automatique ») the
 * smallest square that holds them, four columns at most (6 → 3 × 2).
 */
export function compositeColumns(count, grid = "auto") {
  const n = Math.max(1, Math.min(COMPOSITE_MAX_IMAGES, count));
  if (grid !== "auto") return Math.min(Number(grid), n);
  return Math.min(4, Math.ceil(Math.sqrt(n)));
}

/**
 * Where everything sits on a composite `width` pixels wide (the
 * model's proportions: a margin of 1/50, a gap of 1/70, the caption under
 * a tile 19 % of it with the designation, 11 % with the name alone, the
 * title 1/18, the mark's strip 1/60). An incomplete last row is centred.
 * Answers `{ width, height, columns, rows, cell, cells: [{ left, top }],
 * caption: { height, name, designation } | null, title | null, mark }`,
 * every number a whole pixel; `name` and `designation` are the boxes of
 * the two lines of a caption, relative to the bottom of the tile, and
 * their `font` the size of the text in pixels.
 */
export function compositeLayout({
  count,
  grid = "auto",
  caption = "both",
  title = "",
  width = COMPOSITE_SIZES.screen,
}) {
  const n = Math.max(1, Math.min(COMPOSITE_MAX_IMAGES, count));
  const columns = compositeColumns(n, grid);
  const rows = Math.ceil(n / columns);
  const margin = Math.round(width / 50);
  const gap = Math.round(width / 70);
  const cell = Math.floor((width - 2 * margin - (columns - 1) * gap) / columns);
  const captionHeight =
    caption === "none"
      ? 0
      : Math.round(cell * (caption === "name" ? 0.11 : 0.19));
  const titleHeight = title ? Math.round(width / 18) : 0;
  const markHeight = Math.round(width / 60);
  const height =
    margin * 2 +
    titleHeight +
    rows * (cell + captionHeight) +
    (rows - 1) * gap +
    markHeight;
  const cells = [];
  for (let index = 0; index < n; index += 1) {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const inRow = row === rows - 1 ? n - row * columns : columns;
    const shift = Math.round(((columns - inRow) * (cell + gap)) / 2);
    cells.push({
      left: margin + shift + column * (cell + gap),
      top: margin + titleHeight + row * (cell + captionHeight + gap),
    });
  }
  const nameFont = Math.round(cell * 0.07);
  const designationFont = Math.round(cell * 0.052);
  // The text is fitted to its box by its drawn height (`sharp`'s text):
  // a box a little under the font's size gives that size.
  const box = (font) => Math.round(font * 0.95);
  const lines =
    caption === "none"
      ? null
      : {
          height: captionHeight,
          name: {
            top:
              caption === "name"
                ? Math.round((captionHeight - box(nameFont)) / 2)
                : Math.round(captionHeight * 0.2),
            height: box(nameFont),
            font: nameFont,
          },
          designation:
            caption === "both"
              ? {
                  top: Math.round(captionHeight * 0.2 + nameFont * 1.5),
                  height: box(designationFont),
                  font: designationFont,
                }
              : null,
        };
  const titleFont = Math.round(titleHeight * 0.6);
  return {
    width,
    height,
    columns,
    rows,
    cell,
    margin,
    cells,
    caption: lines,
    title: titleHeight
      ? {
          top: margin + Math.round((titleHeight - box(titleFont)) / 2),
          height: box(titleFont),
          font: titleFont,
        }
      : null,
    // The mark: the figure of the brand then its name, right-aligned on the
    // margin, in the strip under the grid.
    mark: {
      right: width - margin,
      top: height - margin - markHeight + Math.round(markHeight * 0.2),
      height: Math.round(markHeight * 0.6),
    },
  };
}

/**
 * The bytes a composite will weigh, before it is made: its tiles as a
 * photograph compresses losslessly (a PNG ≈ 55 % of its raw pixels, a
 * deflated TIFF ≈ 65 %), the black around them almost nothing. An
 * estimate (« ≈ 38 Mo »), never a promise: a starry field compresses less
 * than a nebula on a dark sky.
 */
export function estimatedCompositeBytes(layout, format = "png") {
  const tiles = layout.cells.length * layout.cell * layout.cell;
  const rest = Math.max(0, layout.width * layout.height - tiles);
  const ratio = format === "tiff" ? 0.65 : 0.55;
  return Math.round(tiles * 3 * ratio + rest * 0.01 + 4096);
}
