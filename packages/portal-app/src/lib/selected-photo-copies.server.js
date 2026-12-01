import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { runtimeDir } from "./config.server.js";
import {
  reducedSelectedPhoto,
  reducedSelectedPhotoRecipe,
} from "portal/offline-pack/target-photo-reduction.js";

/*
 * The reduced copies of the selected photographs (NSF NOIRLab,
 * `/target-library-curated-images/`): what the online route serves and what
 * the offline pack's archives hold, the same file byte for byte, so a phone
 * never keeps two versions of one photograph. The originals stay in their
 * folder, untouched and no longer served: they are what a copy is made from
 * again, with another recipe.
 *
 * A copy is made once, on first need (a request or an archive build), and
 * kept under `<runtime>/target-library-reduced/`
 * (`ASTRO_PORTAL_SELECTED_PHOTO_COPIES_DIR`), named after the original, its
 * size, its modification time and the recipe: a new original or a new recipe
 * makes another, and the previous copies of that photograph go. Several
 * processes making the same copy write the same bytes to their own temporary
 * names, then rename.
 */

/** Where the copies are kept. `scripts/precompute-selected-photos.mjs` makes
 * all of them in advance, in this same folder. */
export function selectedPhotoCopiesDirectory(env = process.env) {
  const configured = String(
    env.ASTRO_PORTAL_SELECTED_PHOTO_COPIES_DIR ?? "",
  ).trim();
  return configured || join(runtimeDir, "target-library-reduced");
}

const statistics = { copiesMade: 0 };

/** What this process made (tests). */
export function selectedPhotoCopiesStatistics() {
  return { ...statistics };
}

const inFlight = new Map();

function selectedPhotoCopyIdentity(originalPath, info) {
  const key = createHash("sha256")
    .update(
      `${reducedSelectedPhotoRecipe}\u0000${info.size}\u0000${Math.trunc(info.mtimeMs)}`,
    )
    .digest("hex")
    .slice(0, 16);
  const base = basename(originalPath).replace(/\.jpg$/iu, "");
  return { key, base, name: `${base}-${key}.jpg` };
}

/** The file name of the copy of the original at [originalPath] (`{ size,
 * mtimeMs }` of the original): what the pre-computing script looks for. */
export function selectedPhotoCopyName(originalPath, info) {
  return selectedPhotoCopyIdentity(originalPath, info).name;
}

/**
 * The copy of the original at [originalPath] (`{ size, mtimeMs }` of the
 * original may be given when already known): `{ path, size, key, name }`,
 * made when it is not there yet. Throws when the original is not an image.
 */
export async function reducedSelectedPhotoFile(
  originalPath,
  {
    directory = selectedPhotoCopiesDirectory(),
    original = null,
    local = false,
    reduce = reducedSelectedPhoto,
  } = {},
) {
  const info = original || (await stat(originalPath));
  const { key, base, name } = selectedPhotoCopyIdentity(originalPath, info);
  const path = join(directory, name);
  const existing = await stat(path).catch(() => null);
  if (existing?.isFile() && existing.size > 0)
    return { path, size: existing.size, key, name };
  if (!inFlight.has(path))
    inFlight.set(
      path,
      (async () => {
        const bytes = await reduce(originalPath, { local });
        await mkdir(directory, { recursive: true });
        const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
        await writeFile(temporary, bytes);
        await rename(temporary, path);
        statistics.copiesMade += 1;
        // The previous copies of this photograph (another original, another
        // recipe) go; the original never does.
        for (const other of await readdir(directory).catch(() => []))
          if (
            other !== name &&
            other.startsWith(`${base}-`) &&
            /^[0-9a-f]{16}\.jpg$/u.test(other.slice(base.length + 1))
          )
            await rm(join(directory, other), { force: true }).catch(() => {});
      })().finally(() => inFlight.delete(path)),
    );
  await inFlight.get(path);
  const made = await stat(path);
  return { path, size: made.size, key, name };
}
