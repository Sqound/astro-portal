import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

import { openPlaceNames } from "portal/places/place-names.js";
import {
  placeNamesFileName,
  placeNamesPackComponent,
} from "portal/offline-pack/place-names.js";
import { placeNamesPath } from "portal/planner/geocoder-offline.js";

/*
 * The place names of the offline pack (`place-names`): one SQLite file,
 * installed next to the other static data as
 * `<static data>/place-names/place-names.sqlite`
 * (`scripts/build-place-names.mjs`, from the GeoNames dumps, CC BY 4.0), or
 * where `ASTRO_PORTAL_PLACE_NAMES_DB` says. The address search reads the very
 * same file as its last stage. A portal without the file lists no such
 * component.
 */

export const placeNamesUrl = `/v1/offline-pack/place-names/${placeNamesFileName}`;

let kept = null;

function sha256Of(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * What the installed file is: `{ path, size, checksum, component }`, kept
 * while its size and modification time do not move (the digest of a large
 * file is computed once); `null` when the portal has none or the file is not
 * a place-names file.
 */
export async function installedPlaceNames() {
  const path = placeNamesPath();
  let info;
  try {
    info = await stat(path);
  } catch {
    kept = null;
    return null;
  }
  if (!info.isFile() || info.size === 0) return null;
  if (
    kept &&
    kept.path === path &&
    kept.size === info.size &&
    kept.mtimeMs === info.mtimeMs
  )
    return kept;
  let metadata;
  try {
    const handle = openPlaceNames(path);
    metadata = handle.metadata;
    handle.close();
  } catch {
    return null;
  }
  let checksum;
  try {
    checksum = await sha256Of(path);
  } catch {
    return null;
  }
  kept = {
    path,
    size: info.size,
    mtimeMs: info.mtimeMs,
    checksum,
    component: placeNamesPackComponent({
      size: info.size,
      sha256: checksum,
      metadata,
      fileUrl: placeNamesUrl,
    }),
  };
  return kept;
}
