/**
 * The reduced copy of a selected photograph (`/target-library-curated-images/`,
 * NSF NOIRLab): what the online route serves and what the offline pack's
 * `target-photos` archives hold, the same file. The original stays in
 * storage, untouched and no longer served.
 *
 * A selected photograph is published at full resolution (M31: 5,1 Mo, M57:
 * 2 048 px for 6 Mo), far more than a phone's full screen shows. The copy:
 *
 * - longer side 2 000 px at most, never enlarged (a smaller photograph keeps
 *   its size, and is only compressed again);
 * - oriented as its EXIF says, then converted to sRGB and tagged sRGB: no
 *   drift of hue whatever profile the original carries;
 * - JPEG quality 82, chroma 4:2:0, progressive (M31 goes from 5,1 Mo to
 *   about 0,66 Mo with no visible difference full screen on a phone);
 * - no other metadata (EXIF, XMP, IPTC dropped). The photograph's credit is
 *   the catalogue's (`photoImageCredit`), never the file's.
 *
 * `sharp` is the image library this package already uses (Apache-2.0).
 */

import { runHeavyWork } from "../heavy-work/gate.js";
import {
  SELECTED_PHOTO_COPY_KIND,
  heavyWorkIsRemote,
  patientHeavyWork,
} from "../heavy-work/kinds-media.js";

/** Bumped whenever the copy's recipe changes: every copy is made again. */
export const reducedSelectedPhotoRecipe = "2000px-q82-420-srgb-v1";

/** The revision the catalogue puts in a selected photograph's address
 * (`?v=…`): the address of a copy is never the one an original was cached
 * under, on a phone, in a browser or at the CDN (all keep these images as
 * `immutable`). Changed with the recipe. */
export const reducedSelectedPhotoRevision = "2000q82";

/** The longer side of the copy, at most. */
export const reducedSelectedPhotoMaxSide = 2000;

/** One reduction at a time in the process: a selected photograph decodes to
 * up to a hundred megabytes of pixels, and the hosted service runs in one
 * gigabyte. */
let queue = Promise.resolve();

/** The reduced copy of the photograph at [inputPath], as JPEG bytes (well
 * under a megabyte). One at a time, read sequentially. With the heavy-work
 * service configured the service makes it (`local: true` forces this
 * process to, as the pre-computing script run on the service's own machine
 * does); it is then asked patiently, as a local copy waits for its place. */
export function reducedSelectedPhoto(
  inputPath,
  { local = false, remote = patientHeavyWork } = {},
) {
  // Under the process's gate of heavy work too, never refused: a copy is
  // made once and kept.
  const run = queue.then(() =>
    !local && heavyWorkIsRemote()
      ? remote(SELECTED_PHOTO_COPY_KIND, { path: inputPath }).then((result) =>
          Buffer.from(result.bytes),
        )
      : runHeavyWork("photo-reduction", () => reduce(inputPath), {
          background: true,
        }),
  );
  queue = run.catch(() => {});
  return run;
}

/** The reduction itself, without the process's gate (the service's own gate
 * holds its place). */
export const reduceSelectedPhoto = (inputPath) => reduce(inputPath);

async function reduce(inputPath) {
  const { default: sharp } = await import("sharp");
  return sharp(inputPath, { failOn: "error", sequentialRead: true })
    .rotate()
    .resize({
      width: reducedSelectedPhotoMaxSide,
      height: reducedSelectedPhotoMaxSide,
      fit: "inside",
      withoutEnlargement: true,
    })
    .toColourspace("srgb")
    .withIccProfile("srgb")
    .jpeg({
      quality: 82,
      chromaSubsampling: "4:2:0",
      progressive: true,
      mozjpeg: false,
    })
    .toBuffer();
}
