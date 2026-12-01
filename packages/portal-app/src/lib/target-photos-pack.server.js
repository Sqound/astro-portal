import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";

import {
  bundledSkyCultureImagesDir,
  bundledTargetLibraryImagesDir,
  portalConfig,
  runtimeDir,
  targetLibraryCuratedPhotoImagesDir,
  targetLibraryImagesDir,
  targetLibraryVisualPreviewImagesDir,
} from "./config.server.js";
import { yieldToEventLoop } from "./cooperative.server.js";
import {
  catalogueFingerprint,
  targetIndexDocument,
  targetIndexMaximumPageSize,
} from "./target-library.server.js";
import {
  targetPhotosPackComponent,
  targetPhotosPartPattern,
  targetPhotosParts,
} from "portal/offline-pack/target-photos.js";
import { reducedSelectedPhotoFile } from "./selected-photo-copies.server.js";
import { ustarEndMarker, writeUstarEntry } from "portal/sky-tiles/tar.js";

/*
 * The offline pack's optional « Photos des cibles » component as this
 * instance serves it (`portal/offline-pack/target-photos.js` for its shape):
 * the catalogue's pictures in `.tar` archives, built once from the very files
 * the image routes answer, kept under the runtime folder and served like
 * every pack file (`Range`, `ETag` = the archive's SHA-256).
 *
 * **Built in the background, never in a request.** The manifest's probe asks
 * [installedTargetPhotos], which answers at once with what is built (read
 * from `state.json`) and, when the catalogue moved since, starts one build —
 * one at a time per process, in slices (`yieldToEventLoop` between two
 * files). An archive whose files did not change keeps its name (its key is a
 * digest of their names, sizes and modification times) and is not rebuilt.
 * A level is announced only when every archive it needs is built; with none
 * built, there is no component.
 *
 * **Several processes.** A route's bundle does not share this module's state
 * with the manifest's, so the archive route never builds: it reads
 * `state.json` (written atomically, last), and answers what it lists. Two
 * processes building the same archive write the same bytes (the archive is a
 * pure function of its files) to their own temporary names, then rename.
 *
 * The selected photographs travel as the reduced copies the online route
 * serves (2 000 px, sRGB, JPEG quality 82), made once and kept.
 *
 * Set `ASTRO_PORTAL_OFFLINE_TARGET_PHOTOS=off` to offer no component (and
 * build nothing); `ASTRO_PORTAL_TARGET_PHOTOS_PACK_DIR` moves the archives.
 */

const stateVersion = 1;
const recheckAfterMilliseconds = 30_000;

/** Where the archives and their `state.json` live. */
export function targetPhotosPackDirectory(env = process.env) {
  const configured = String(
    env.ASTRO_PORTAL_TARGET_PHOTOS_PACK_DIR ?? "",
  ).trim();
  return configured || join(runtimeDir, "offline-pack", "target-photos");
}

/** Whether this instance offers the component at all. */
export function targetPhotosPackEnabled(env = process.env) {
  return !/^(0|off|false|no)$/iu.test(
    String(env.ASTRO_PORTAL_OFFLINE_TARGET_PHOTOS ?? "").trim(),
  );
}

/** The folders a packed family is read from, in the order its route reads them. */
function sourceDirectories(folder) {
  if (folder === "images")
    return [
      targetLibraryImagesDir,
      bundledTargetLibraryImagesDir,
      bundledSkyCultureImagesDir,
    ];
  if (folder === "curated") return [targetLibraryCuratedPhotoImagesDir];
  if (folder === "visual-preview") return [targetLibraryVisualPreviewImagesDir];
  return [];
}

/** The file the route would answer for [entry], `{ path, size, mtimeMs }`
 * or `null` (the route would answer 404: the picture is left out). */
async function sourceOf(entry) {
  for (const directory of sourceDirectories(entry.folder)) {
    try {
      const path = join(directory, entry.file);
      const info = await stat(path);
      if (info.isFile() && info.size > 0)
        return { path, size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
    } catch {}
  }
  return null;
}

// ── The selected photographs ──────────────────────────────────────────────
//
// A selected photograph (`curated/`) enters the archives as the very file
// its online route serves: its reduced copy (`selected-photo-copies.server.js`),
// made once and kept. The archive is keyed on the copy's name, which names
// the original's identity and the recipe.

async function reducedSourceOf(source) {
  const copy = await reducedSelectedPhotoFile(source.path, {
    original: source,
  });
  return { path: copy.path, size: copy.size, mtimeMs: copy.key };
}

/** Runs [work] over [items], [width] at a time, in order of results. */
async function inParallel(items, width, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const at = next;
        next += 1;
        results[at] = await work(items[at]);
      }
    }),
  );
  return results;
}

/** Every row of the catalogue index with its picture addresses, and the
 * attributions the index carries. */
async function catalogueRows() {
  const { defaultLocale } = await portalConfig();
  const rows = [];
  let attribution = null;
  for (let offset = 0, total = Infinity; offset < total;) {
    const page = JSON.parse(
      (
        await targetIndexDocument({
          locale: defaultLocale,
          limit: targetIndexMaximumPageSize,
          offset,
        })
      ).json,
    );
    total = page.total;
    const at = (name) => page.fields.indexOf(name);
    const [id, best, extended, photo, preview] = [
      "id",
      "best",
      "extended",
      "photoUrl",
      "visualPreviewUrl",
    ].map(at);
    for (const row of page.rows)
      rows.push({
        id: row[id],
        best: Boolean(row[best]),
        extended: Boolean(row[extended]),
        urls: [row[photo], row[preview]].filter(Boolean),
      });
    attribution ??= attributionOf(page);
    if (!page.rows.length) break;
    offset += page.rows.length;
    await yieldToEventLoop();
  }
  return { rows, attribution };
}

const shortAttribution = (value) =>
  value && typeof value === "object"
    ? Object.fromEntries(
        ["source", "license", "licenseUrl", "acknowledgement"]
          .filter((key) => typeof value[key] === "string")
          .map((key) => [key, value[key]]),
      )
    : null;

/** The sources and licences of the packed families, as the index says them. */
function attributionOf(page) {
  const listed = {
    photos: shortAttribution(page.imageAttribution),
    selectedPhotos: shortAttribution(page.curatedPhotoImageAttribution),
    visualPreviews: shortAttribution(page.visualPreviewImageAttribution),
  };
  const kept = Object.entries(listed).filter(
    ([, value]) => value && Object.keys(value).length,
  );
  return kept.length ? Object.fromEntries(kept) : null;
}

// ── state.json ─────────────────────────────────────────────────────────────

async function readState(directory) {
  try {
    const parsed = JSON.parse(
      await readFile(join(directory, "state.json"), "utf8"),
    );
    if (parsed?.v !== stateVersion || typeof parsed.parts !== "object")
      return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeState(directory, state) {
  await mkdir(directory, { recursive: true });
  const temporary = join(
    directory,
    `state.json.tmp-${process.pid}-${Date.now()}`,
  );
  await writeFile(temporary, JSON.stringify(state), "utf8");
  await rename(temporary, join(directory, "state.json"));
}

// ── Building ───────────────────────────────────────────────────────────────

/** A digest of what an archive holds: names, sizes, modification times. */
function partKey(files) {
  const hash = createHash("sha256");
  for (const file of files)
    hash.update(`${file.name}\u0000${file.size}\u0000${file.mtimeMs}\n`);
  return hash.digest("hex").slice(0, 16);
}

/** Writes the archive of [files] to [path]: `{ bytes, sha256 }`. */
async function writeArchive(path, files) {
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  const hash = createHash("sha256");
  let bytes = 0;
  const hashing = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      bytes += chunk.length;
      callback(null, chunk);
    },
  });
  const output = createWriteStream(temporary);
  const finished = new Promise((resolvePromise, reject) => {
    output.once("finish", resolvePromise);
    output.once("error", reject);
    hashing.once("error", reject);
  });
  hashing.pipe(output);
  try {
    for (const file of files) {
      await writeUstarEntry(
        hashing,
        { name: file.name, size: file.size },
        createReadStream(file.path),
      );
      await yieldToEventLoop();
    }
    hashing.end(ustarEndMarker());
    await finished;
    await rename(temporary, path);
    return { bytes, sha256: hash.digest("hex") };
  } catch (error) {
    hashing.destroy();
    output.destroy();
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

const statistics = { builds: 0, archivesWritten: 0 };

/** What this process built (tests). */
export function targetPhotosPackStatistics() {
  return { ...statistics };
}

/**
 * Builds whatever archive the catalogue needs and [directory] lacks, then
 * writes `state.json` and removes the archives it no longer lists.
 */
async function build(directory, stamp) {
  statistics.builds += 1;
  const { rows, attribution } = await catalogueRows();
  const parts = targetPhotosParts(rows);
  const previous = (await readState(directory))?.parts || {};
  await mkdir(directory, { recursive: true });
  const next = {};
  for (const [id, part] of parts) {
    const located = await inParallel(part.entries, 16, async (entry) => {
      const source = await sourceOf(entry);
      if (!source) return null;
      if (entry.folder !== "curated") return { name: entry.name, ...source };
      return { name: entry.name, ...(await reducedSourceOf(source)) };
    });
    const files = located.filter(Boolean);
    if (!files.length) continue;
    const key = partKey(files);
    const file = `${id}-${key}.tar`;
    const kept = previous[id];
    let built = null;
    if (kept?.key === key && kept.file === file) {
      const info = await stat(join(directory, file)).catch(() => null);
      if (info?.isFile() && info.size === kept.bytes) built = kept;
    }
    if (!built) {
      const written = await writeArchive(join(directory, file), files);
      statistics.archivesWritten += 1;
      built = { key, file, ...written };
    }
    next[id] = {
      key,
      file,
      bytes: built.bytes,
      sha256: built.sha256,
      photos: files.length,
      targets: part.targets,
    };
    // Each archive is announced as soon as it is there: the lower levels
    // become available before the whole catalogue is built.
    await writeState(directory, {
      v: stateVersion,
      stamp: null,
      expected: [...parts.keys()],
      attribution,
      parts: { ...previous, ...next },
    });
  }
  await writeState(directory, {
    v: stateVersion,
    stamp,
    expected: Object.keys(next),
    attribution,
    parts: next,
  });
  const listed = new Set(Object.values(next).map((part) => part.file));
  for (const name of await readdir(directory).catch(() => []))
    if (name.endsWith(".tar") && !listed.has(name))
      await rm(join(directory, name), { force: true }).catch(() => {});
}

// ── What is offered ────────────────────────────────────────────────────────

let building = null;
let kept = null;

/** The component and the archive files of a `state.json`. */
function describedState(directory, state) {
  if (!state) return null;
  const parts = Object.entries(state.parts)
    .filter(([id]) => targetPhotosPartPattern.test(id))
    .map(([id, part]) => ({ id, ...part }));
  const component = targetPhotosPackComponent({
    parts,
    expectedParts: Array.isArray(state.expected) ? state.expected : undefined,
    attribution: state.attribution || null,
  });
  if (!component) return null;
  const listed = new Set(component.parts.map((part) => part.id));
  const files = new Map(
    parts
      .filter((part) => listed.has(part.id))
      .map((part) => [
        part.id,
        {
          path: join(directory, part.file),
          bytes: part.bytes,
          sha256: part.sha256,
        },
      ]),
  );
  return { component, files };
}

/**
 * What this instance offers: `{ component, files }` (`files` maps a part id
 * to `{ path, bytes, sha256 }`), or `null`. Never waits for a build: one is
 * started when the catalogue moved since the last (`catalogueFingerprint`,
 * which names the image manifests too).
 */
export async function installedTargetPhotos({
  directory = targetPhotosPackDirectory(),
} = {}) {
  if (!targetPhotosPackEnabled()) return null;
  if (kept && Date.now() - kept.at < recheckAfterMilliseconds)
    return kept.value;
  const [state, fingerprint] = await Promise.all([
    readState(directory),
    catalogueFingerprint(),
  ]);
  const stamp = JSON.stringify(fingerprint);
  if (state?.stamp !== stamp && !building) {
    building = build(directory, stamp)
      .catch((error) => {
        console.warn(
          `The offline pack's target photos could not be built: ${error?.message}`,
        );
      })
      .finally(() => {
        building = null;
        kept = null;
      });
  }
  const value = describedState(directory, state);
  kept = { value, at: Date.now() };
  return value;
}

/** The archive a request names, `{ path, bytes, sha256 }` or `null`: read
 * from `state.json` alone, never built here. */
export async function installedTargetPhotosArchive(
  part,
  { directory = targetPhotosPackDirectory() } = {},
) {
  if (!targetPhotosPackEnabled() || !targetPhotosPartPattern.test(part))
    return null;
  return (
    describedState(directory, await readState(directory))?.files.get(part) ??
    null
  );
}

/** Resolves once a build in flight is over (tests). */
export async function targetPhotosBuildSettled() {
  await building;
}

/** Forgets what was kept (tests). */
export function forgetInstalledTargetPhotos() {
  kept = null;
}
