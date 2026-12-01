import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import {
  cameraCatalogueFileName,
  cameraCataloguePackComponent,
  cameraCatalogueSourceFileName,
} from "portal/offline-pack/camera-catalogue.js";
import {
  starDesignationsFileName,
  starDesignationsSourceFileName,
} from "portal/offline-pack/camera-designations.js";

import { staticDataDir } from "./config.server.js";

/*
 * The camera star catalogue of the offline pack (`camera-catalogue`, CAM-3;
 * optional, asked for by the person, the source credited): one `PSTZ` file,
 * installed next to the other static data as
 * `<static data>/camera-catalogue/stars.bin` with its provenance
 * `source.json` (`scripts/build-camera-catalogue.mjs`, Tycho-2, CC BY-NC 3.0
 * IGO). A portal without the file lists no such component; the phone then
 * says the camera's stars are missing.
 *
 * IDENTIFY-DESIGNATIONS-02: a second file may sit beside it,
 * `designations.bin` (the HD and SAO numbers of the faint stars,
 * `scripts/build-star-designations.mjs`, with `designations-source.json`);
 * when it is there and valid the component lists it as its second file, and
 * the portal serves it like the stars. Without it the component is what it was.
 */

export const cameraCatalogueUrl = `/v1/offline-pack/camera-catalogue/${cameraCatalogueFileName}`;

export const cameraCatalogueDirectory = () =>
  join(staticDataDir, "camera-catalogue");

export const cameraCataloguePath = () =>
  join(cameraCatalogueDirectory(), cameraCatalogueFileName);

export const starDesignationsUrl = `/v1/offline-pack/camera-catalogue/${starDesignationsFileName}`;

export const starDesignationsPath = () =>
  join(cameraCatalogueDirectory(), starDesignationsFileName);

let kept = null;

async function readSource(name = cameraCatalogueSourceFileName) {
  try {
    const source = JSON.parse(
      await readFile(join(cameraCatalogueDirectory(), name), "utf8"),
    );
    return source && typeof source === "object" ? source : null;
  } catch {
    return null;
  }
}

async function statOrNull(path) {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0 ? info : null;
  } catch {
    return null;
  }
}

/**
 * What the installed files are: `{ path, size, checksum, designations,
 * component }` where `designations` is the second file's `{ path, size,
 * checksum }` or `null`, kept while the sizes and modification times do not
 * move; `null` when the portal has no catalogue, or a file that is not one.
 * Never more than a `stat` per file on a request that finds them unchanged
 * (the stars are 18 MB: read once).
 */
export async function installedCameraCatalogue() {
  const path = cameraCataloguePath();
  const info = await statOrNull(path);
  if (!info) {
    kept = null;
    return null;
  }
  const designationsInfo = await statOrNull(starDesignationsPath());
  if (
    kept &&
    kept.size === info.size &&
    kept.mtimeMs === info.mtimeMs &&
    (kept.designations?.size ?? 0) === (designationsInfo?.size ?? 0) &&
    (kept.designations?.mtimeMs ?? 0) === (designationsInfo?.mtimeMs ?? 0)
  )
    return kept.component ? kept : null;
  let bytes;
  try {
    bytes = await readFile(path);
  } catch {
    return null;
  }
  let designationsBytes = null;
  if (designationsInfo) {
    try {
      designationsBytes = await readFile(starDesignationsPath());
    } catch {
      designationsBytes = null;
    }
  }
  const component = cameraCataloguePackComponent({
    bytes,
    source: await readSource(),
    fileUrl: cameraCatalogueUrl,
    designations: designationsBytes
      ? {
          bytes: designationsBytes,
          source: await readSource(starDesignationsSourceFileName),
          fileUrl: starDesignationsUrl,
        }
      : null,
  });
  const designationsFile = component?.files.find(
    (file) => file.name === starDesignationsFileName,
  );
  kept = {
    path,
    size: info.size,
    mtimeMs: info.mtimeMs,
    checksum: createHash("sha256").update(bytes).digest("hex"),
    designations:
      designationsFile && designationsInfo
        ? {
            path: starDesignationsPath(),
            size: designationsInfo.size,
            mtimeMs: designationsInfo.mtimeMs,
            checksum: designationsFile.checksum.slice("sha256:".length),
          }
        : null,
    component,
  };
  return kept.component ? kept : null;
}
