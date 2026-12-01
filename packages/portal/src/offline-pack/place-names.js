/**
 * The offline pack's place-names component: towns and villages of the world
 * with their names in the ten languages, a position, a country, a region and
 * a time zone, in one SQLite file (`place-names.sqlite`, format in
 * `../places/place-names.js`). With it a phone can find a place by name, and
 * name a position, with no network.
 *
 * The data is GeoNames (geonames.org), published under CC BY 4.0: the
 * component carries its attribution and licence, as every pack component
 * does. The file is an adaptation of the GeoNames dumps.
 *
 * A `file-set` component, optional (`required: false`): a client that does
 * not know it ignores it, and a portal without the file lists none.
 */
import {
  placeNamesAttribution,
  placeNamesFileName,
  placeNamesLicense,
} from "../places/place-names.js";

export const placeNamesComponentId = "place-names";
export { placeNamesFileName };

/**
 * The manifest entry of the place names, or `null` (component absent)
 * without a file. `revision` and the file's `checksum` are digests of the
 * actual bytes.
 *
 * @param {{
 *   size: number,
 *   sha256: string,
 *   metadata: Record<string, string>,
 *   fileUrl?: string,
 * }} input
 */
export function placeNamesPackComponent({
  size,
  sha256,
  metadata,
  fileUrl = `place-names/${placeNamesFileName}`,
}) {
  if (!size || !sha256) return null;
  const places = Number(metadata?.places);
  return {
    id: placeNamesComponentId,
    kind: "file-set",
    required: false,
    revision: `sha256:${sha256}`,
    estimatedBytes: size,
    ...(Number.isInteger(places) ? { places } : {}),
    locales: String(metadata?.locales ?? "")
      .split(",")
      .filter(Boolean),
    files: [
      {
        name: placeNamesFileName,
        url: fileUrl,
        bytes: size,
        checksum: `sha256:${sha256}`,
      },
    ],
    attribution: placeNamesAttribution,
    license: placeNamesLicense,
    ...(metadata?.sourceDate ? { sourceDate: metadata.sourceDate } : {}),
  };
}
