/**
 * « Composer une planche »: the server's half. Up to sixteen captures of a
 * space, each read from its shared copy (`shared.jpg`, JPEG, 4 096 px at
 * most, without location — written at its first need, never the
 * original), set in a grid on black with their captions, the title and the
 * product's mark (`composite-layout.js` places everything), and written as
 * one PNG or TIFF file in the temporary directory. The route streams it to
 * its owner and deletes it; « Garder comme une capture » sends the PNG
 * through the ordinary upload of the space (`api/upload-resources.js`), so
 * that the quota, the thumbnail and the automatic check are those of any
 * capture.
 *
 * The memory is bounded: one composite at a time in a process (a second
 * one is refused, `429 composite_busy`, never queued behind a request that
 * holds 400 MB), `sharp`'s cache off and one libvips thread while it is
 * made (both given back afterwards: the thumbnails keep theirs), each
 * tile reduced to its cell before the next is read. The whole composite
 * has a time limit (60 s by default): beyond it the work stops and the
 * request is answered `503 composite_timed_out`.
 *
 * The decoding itself (`renderComposite`) holds one place of the process's
 * gate of heavy work (`heavy-work/gate.js`), as every other image work: a
 * gate that is full answers `429 composite_busy` like a second composite.
 * It stays in this process, not on the heavy-work service: its inputs are
 * the owner's captures, read from the capture store through the owner's
 * session, and its output is a file of tens of megabytes.
 *
 * `sharp` is loaded by `await import`, as the derived images do: this
 * module stays out of the static import graph of `server.mjs`.
 */

import { createHash, randomUUID } from "node:crypto";
import { localeTypography } from "../locales.js";
import { createReadStream } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brandMarkSvg } from "../brand-mark.js";
import { isHeavyWorkBusy, runHeavyWork } from "../heavy-work/gate.js";
import { capturesCopyFor } from "../components/manage/captures-copy.js";
import { shortDay } from "../components/manage/captures-format.js";
import { compositeCaption } from "../components/manage/captures-list.js";
import { METADATA_LIMITS } from "./metadata-limits.js";
import { captureStore } from "../uploads/capture-store.js";
import {
  COMPOSITE_COLOURS,
  COMPOSITE_MARK,
  COMPOSITE_SIZES,
  CompositeError,
  compositeLayout,
} from "./composite-layout.js";

export { CompositeError } from "./composite-layout.js";

/** The time a composite may take, by default: a small CPU at 8 192 px. */
export const COMPOSITE_TIME_LIMIT_MS = 60_000;

/** Pixels of one shared copy decoded at most (4 096 × 4 096 and some). */
const MAX_TILE_INPUT_PIXELS = 20_000_000;

/** 300 dots per inch, in pixels per millimetre: what a print shop reads. */
const PRINT_DENSITY = 300 / 25.4;

const CONTENT_TYPES = Object.freeze({ png: "image/png", tiff: "image/tiff" });

// One composite at a time in a process: the slot is kept on `globalThis`
// so that the copy of this module the routes bundle and any other copy
// share it.
const SLOT = Symbol.for("astro-portal.capture-composite");
const slotState = () => (globalThis[SLOT] ??= { busy: false });

/**
 * The process's composite slot: a function that frees it, or `null` when
 * a composite is already being made.
 */
export function acquireCompositeSlot() {
  const state = slotState();
  if (state.busy) return null;
  state.busy = true;
  let freed = false;
  return () => {
    if (freed) return;
    freed = true;
    state.busy = false;
  };
}

async function loadSharp() {
  try {
    return (await import("sharp")).default;
  } catch {
    throw new CompositeError(
      "composite_unavailable",
      "Composites cannot be made on this server (sharp is missing).",
      503,
    );
  }
}

const timedOut = () =>
  new CompositeError(
    "composite_timed_out",
    "The composite took too long: try the screen size or fewer images.",
    503,
  );

/** Pango's markup is XML: the text of a person is escaped. */
const markup = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

/** The registry says which languages are written in CJK characters (spacing "han"). */
const isCjkLocale = (locale) =>
  Boolean(locale) && localeTypography(locale).spacing === "han";

/** Kana, CJK punctuation, ideographs, full-width forms. */
const CJK_TEXT =
  /[\u3000-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/**
 * The face a line of text is drawn with: Noto Sans (the regular or bold
 * file `fonts` names) for the Latin, Greek and Cyrillic scripts; for a line
 * of a Japanese or Chinese page, or a line that holds CJK characters
 * whatever the page (an owner's title), the CJK face of `fonts.cjk` — the
 * one of the page's language when there is one, else the Japanese one, a
 * single weight (the name stays apart by its size and colour). Without the
 * file (a developer's computer), the system's fonts answer, as they do for
 * any glyph the file lacks.
 */
export function compositeFace({ text, locale, bold, fonts = {} }) {
  const cjk = fonts.cjk;
  if (cjk && (isCjkLocale(locale) || CJK_TEXT.test(String(text)))) {
    const face = cjk[locale] ?? cjk.ja;
    if (face?.file) return { font: face.family, file: face.file };
  }
  return {
    font: bold ? "Noto Sans Bold" : "Noto Sans",
    file: bold ? fonts.bold : fonts.regular,
  };
}

/**
 * One line of text as an image (`sharp`'s text input): the text at the
 * height of its box, shrunk to `width` when it is longer, in the face
 * `compositeFace` picks (the server's image has no fonts of its own).
 */
async function textImage(
  sharp,
  { text, colour, height, width, bold, fonts, locale },
) {
  const { font, file } = compositeFace({ text, locale, bold, fonts });
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${colour}">${markup(text)}</span>`,
      font,
      ...(file ? { fontfile: file } : {}),
      width: Math.max(1, Math.floor(width)),
      height: Math.max(1, Math.floor(height)),
      align: "centre",
      rgba: true,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { input: data, width: info.width, height: info.height };
}

/**
 * Renders a composite to `output`. `tiles` are `{ read(use), name,
 * designation }` in the order of the grid, `read` giving `use` the path of
 * the tile's shared copy on this machine; `deadline` is a time
 * (`Date.now()`) the work must end by. Answers `{ width, height }`.
 */
export async function renderComposite({
  tiles,
  layout,
  title = "",
  format = "png",
  output,
  deadline = Date.now() + COMPOSITE_TIME_LIMIT_MS,
  fonts = {},
  // The language of the captions: it picks their face (`compositeFace`).
  locale = "en",
}) {
  const sharp = await loadSharp();
  const cache = sharp.cache();
  const threads = sharp.concurrency();
  sharp.cache(false);
  sharp.concurrency(1);
  const check = () => {
    if (Date.now() > deadline) throw timedOut();
  };
  try {
    const layers = [];
    const { cell } = layout;
    if (layout.title && title) {
      const line = await textImage(sharp, {
        text: title,
        colour: COMPOSITE_COLOURS.title,
        height: layout.title.height,
        width: layout.width - 2 * layout.margin,
        bold: true,
        fonts,
        locale,
      });
      layers.push({
        input: line.input,
        left: Math.round((layout.width - line.width) / 2),
        top:
          layout.title.top +
          Math.round((layout.title.height - line.height) / 2),
      });
    }
    for (let index = 0; index < tiles.length; index += 1) {
      check();
      const tile = tiles[index];
      const { left, top } = layout.cells[index];
      // Each tile is reduced to its cell before the next one is read: the
      // memory holds sixteen cells, never sixteen shared copies.
      const { data, info } = await tile.read((path) =>
        sharp(path, {
          failOn: "error",
          limitInputPixels: MAX_TILE_INPUT_PIXELS,
        })
          .rotate()
          .resize(cell, cell, { fit: "cover", position: "centre" })
          .flatten({ background: COMPOSITE_COLOURS.ground })
          .toColourspace("srgb")
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true }),
      );
      layers.push({
        input: data,
        raw: {
          width: info.width,
          height: info.height,
          channels: info.channels,
        },
        left,
        top,
      });
      if (layout.caption) {
        const lines = [
          [tile.name, layout.caption.name, COMPOSITE_COLOURS.name, true],
          [
            tile.designation,
            layout.caption.designation,
            COMPOSITE_COLOURS.designation,
            false,
          ],
        ];
        for (const [text, box, colour, bold] of lines) {
          if (!text || !box) continue;
          const line = await textImage(sharp, {
            text,
            colour,
            height: box.height,
            width: cell * 0.96,
            bold,
            fonts,
            locale,
          });
          layers.push({
            input: line.input,
            left: left + Math.round((cell - line.width) / 2),
            top:
              top + cell + box.top + Math.round((box.height - line.height) / 2),
          });
        }
      }
    }
    check();
    // The mark: the figure of the brand, then its name, grey on black in
    // the bottom right corner. The same in every language.
    const { mark } = layout;
    const word = await textImage(sharp, {
      text: COMPOSITE_MARK,
      colour: COMPOSITE_COLOURS.mark,
      height: mark.height,
      width: mark.height * 8,
      bold: false,
      fonts,
    });
    const figure = await sharp(
      Buffer.from(
        brandMarkSvg({
          id: "composite",
          color: COMPOSITE_COLOURS.mark,
        }).replace(
          "<svg ",
          `<svg width="${mark.height}" height="${mark.height}" `,
        ),
      ),
    )
      .png()
      .toBuffer();
    const wordLeft = mark.right - word.width;
    layers.push(
      {
        input: word.input,
        left: wordLeft,
        top: mark.top + Math.round((mark.height - word.height) / 2),
      },
      {
        input: figure,
        left: wordLeft - Math.round(mark.height * 1.25),
        top: mark.top,
      },
    );
    const seconds = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
    let pipeline = sharp({
      create: {
        width: layout.width,
        height: layout.height,
        channels: 3,
        background: COMPOSITE_COLOURS.ground,
      },
    })
      .composite(layers)
      // The ground has no alpha; the layers bring one, the file drops it.
      .removeAlpha()
      .timeout({ seconds });
    pipeline =
      format === "tiff"
        ? pipeline.tiff({
            compression: "deflate",
            predictor: "horizontal",
            xres: PRINT_DENSITY,
            yres: PRINT_DENSITY,
            resolutionUnit: "inch",
          })
        : pipeline.png({ compressionLevel: 6 });
    try {
      await pipeline.toFile(output);
    } catch (error) {
      if (/timeout/i.test(String(error?.message))) throw timedOut();
      throw error;
    }
    return { width: layout.width, height: layout.height };
  } finally {
    sharp.cache({
      memory: cache.memory.max,
      files: cache.files.max,
      items: cache.items.max,
    });
    sharp.concurrency(threads);
  }
}

/**
 * The automatic check a kept composite inherits from the captures it is
 * made of — the one place of the rule. Each tile is the shared copy of a
 * capture whose own image was checked; a composite of captures that are all
 * `sky` is the sky, whatever its captions and black bands make the pixel
 * rule say (a 3 × 3 of nebulae read `undetermined`, `not_a_landscape`):
 * `{ result: "sky", reason: "composite_of_sky" }`. One source that is not
 * `sky` — or not checked yet — and the composite inherits nothing: `null`,
 * the ordinary check of the processing reads it.
 */
export function inheritedCompositeVerdict(sourceChecks) {
  return sourceChecks.length > 0 &&
    sourceChecks.every((result) => result === "sky")
    ? { result: "sky", reason: "composite_of_sky" }
    : null;
}

/** A file name without a path, a control character or a reserved sign. */
const fileStem = (text) =>
  String(text)
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

/** The SHA-256 of a file, read as a stream. */
async function digestOf(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * The upload's two parts, as a browser would send them: the metadata, then
 * the file, read from the disk as it goes.
 */
async function* multipartBody(boundary, metadata, path, fileName) {
  yield Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName.replace(/["\r\n]/g, "_")}"\r\nContent-Type: image/png\r\n\r\n`,
  );
  for await (const chunk of createReadStream(path)) yield chunk;
  yield Buffer.from(`\r\n--${boundary}--\r\n`);
}

/**
 * The service of the composites of a space. `owner` is the owner's
 * captures (`owner-captures.js`: `get`, `media`, `updateMetadata`),
 * `uploads` the upload service (`api/upload-resources.js`:
 * `receiveUpload`), needed only to keep a composite.
 */
export function createCaptureCompositeService({
  owner,
  uploads = null,
  files = () => captureStore(),
  temporaryDirectory = () => tmpdir(),
  timeLimitMs = COMPOSITE_TIME_LIMIT_MS,
  fonts = {},
  now = () => new Date(),
  // Writes a capture's automatic check (`capture-repository.js`'s
  // `recordAutomaticCheck`): the verdict a kept composite inherits.
  recordAutomaticCheck = null,
  // The process's gate of heavy work (`heavy-work/gate.js`).
  heavyWork = runHeavyWork,
}) {
  /** The tiles of the captures asked for, in their order, or a refusal. */
  async function tilesOf({ tenantId, captureIds, locale }) {
    const copy = capturesCopyFor(locale);
    const tiles = [];
    for (const captureId of captureIds) {
      let capture;
      try {
        capture = await owner.get({ tenantId, captureId, locale });
      } catch (error) {
        if (error?.code === "capture_not_found")
          throw new CompositeError(
            "capture_not_found",
            "A capture of the composite was not found in this space.",
            404,
            { captureId },
          );
        throw error;
      }
      // The shared copy of the capture's main image, written now if it was
      // never needed; `null` for a capture without an image or a file a
      // gallery cannot show (a FITS, a camera's raw file).
      const shared = await owner.media({
        tenantId,
        captureId,
        variant: "preview",
      });
      if (!shared)
        throw new CompositeError(
          "capture_not_composable",
          "A capture of the composite has no image that can be shown.",
          409,
          { captureId },
        );
      const reference = {
        tenantId: shared.tenantId,
        sha256: shared.sha256,
        file: "shared",
      };
      tiles.push({
        check: capture.checks?.automatic ?? null,
        ...compositeCaption(capture, copy),
        read: (use) => files().withLocalFile(reference, use),
      });
    }
    return { tiles, copy };
  }

  /**
   * Makes the file: `{ path, byteSize, width, height, contentType,
   * fileName, title, description }`. The caller deletes `path`.
   */
  async function render({ tenantId, locale = "en", request }) {
    const free = acquireCompositeSlot();
    if (!free)
      throw new CompositeError(
        "composite_busy",
        "Another composite is being made on this server: try again in a moment.",
        429,
      );
    const deadline = Date.now() + timeLimitMs;
    const output = join(
      temporaryDirectory(),
      `astro-composite-${randomUUID()}.${request.format === "tiff" ? "tif" : "png"}`,
    );
    try {
      const { tiles, copy } = await tilesOf({
        tenantId,
        captureIds: request.captureIds,
        locale,
      });
      if (Date.now() > deadline) throw timedOut();
      const layout = compositeLayout({
        count: tiles.length,
        grid: request.grid,
        caption: request.caption,
        title: request.title,
        width: COMPOSITE_SIZES[request.size],
      });
      // The time limit counts from the place of the gate: the wait for it
      // is the gate's own (`heavy_work_busy` past it).
      try {
        await heavyWork("capture-composite", () =>
          renderComposite({
            tiles,
            layout,
            title: request.title,
            format: request.format,
            output,
            deadline: Date.now() + timeLimitMs,
            fonts,
            locale,
          }),
        );
      } catch (error) {
        if (!isHeavyWorkBusy(error)) throw error;
        throw new CompositeError(
          "composite_busy",
          "Another composite is being made on this server: try again in a moment.",
          429,
        );
      }
      const { size } = await stat(output);
      const day = now().toISOString().slice(0, 10);
      const extension = request.format === "tiff" ? "tif" : "png";
      return {
        path: output,
        byteSize: size,
        width: layout.width,
        height: layout.height,
        contentType: CONTENT_TYPES[request.format],
        fileName: `${fileStem(request.title) || fileStem(copy.compositeFileStem)}-${day}.${extension}`,
        // What a kept composite is called and says: its title, else
        // « Planche du 7 nov. 2026 », and the captures it gathers.
        title:
          request.title ||
          copy.compositeDefaultTitle(
            shortDay(now(), locale, { timeZone: "UTC" }),
          ),
        verdict: inheritedCompositeVerdict(tiles.map((tile) => tile.check)),
        description: tiles
          .map(({ name, designation }) =>
            designation ? `${name} · ${designation}` : name,
          )
          .join("\n")
          .slice(0, METADATA_LIMITS.description),
      };
    } catch (error) {
      await rm(output, { force: true });
      throw error;
    } finally {
      free();
    }
  }

  return {
    render,

    /**
     * « Garder comme une capture »: the composite, as a PNG, sent through
     * the space's ordinary upload as the web sends a file (source `web`,
     * private, no target), then named by its owner's words — its title and
     * the list of what it gathers. The quota is the upload's: a space
     * without room for it refuses it as any file (`409
     * storage_quota_reached`). The same bytes already in the space are that
     * capture (`deduplicated`), left as they are. Answers `{ status,
     * capture, storage, deduplicated }`.
     */
    async keep({ tenantId, userId, locale = "en", request, caller }) {
      if (!uploads)
        throw new CompositeError(
          "capture_storage_unavailable",
          "Capture storage is unavailable.",
          503,
        );
      const made = await render({
        tenantId,
        locale,
        request: { ...request, format: "png" },
      });
      try {
        const boundary = `astro-composite-${randomUUID()}`;
        const metadata = {
          originalName: made.fileName,
          sha256: await digestOf(made.path),
          byteSize: made.byteSize,
        };
        const sent = await uploads.receiveUpload({
          tenantId,
          userId,
          contentType: `multipart/form-data; boundary=${boundary}`,
          bodyChunks: multipartBody(
            boundary,
            metadata,
            made.path,
            made.fileName,
          ),
          ...(caller ? { caller } : {}),
        });
        let capture = sent.body.capture;
        // The inherited verdict is written at once, over anything (the
        // processing, which re-reads the check before running it, then
        // leaves the pixels unread; a check it finished first is replaced:
        // the rule is the composite's).
        if (sent.status === 201 && made.verdict && recordAutomaticCheck)
          await recordAutomaticCheck(tenantId, capture.id, {
            ...made.verdict,
            at: now().toISOString(),
          });
        if (sent.status === 201)
          for (const [field, value] of [
            ["title", made.title],
            ["description", made.description],
          ])
            capture = await owner.updateMetadata({
              tenantId,
              userId,
              captureId: capture.id,
              metadata: { [field]: value },
              locale,
            });
        return {
          status: sent.status,
          capture,
          storage: sent.body.storage ?? null,
          deduplicated: sent.body.deduplicated === true,
        };
      } finally {
        await rm(made.path, { force: true });
      }
    },
  };
}
