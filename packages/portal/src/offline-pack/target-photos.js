import { createHash } from "node:crypto";

/**
 * The offline pack's optional « Photos des cibles » component
 * (`target-photos`, kind `photo-archives`): the pictures the catalogue shows
 * of each target (its photograph and its visual preview), in a few `.tar`
 * archives instead of thirty thousand single requests, so that a phone
 * without a network still draws the cards, the target sheets, the plans and
 * the session pages with their pictures.
 *
 * **Three levels, the catalogue's own.** The archives are cut along the
 * catalogue's selections: `best` (« Essentielles »), `extended`
 * (« Étendues ») and the rest of the catalogue, in [targetPhotosRestBuckets]
 * archives. A level is the archives it needs, cumulatively: `best` is the
 * archive `best`; `extended` adds the archive `extended`; `all` adds every
 * `all-NN`. Going up a level fetches only the archives the phone lacks; going
 * down removes the ones the lower level does not list.
 *
 * **What goes in.** Only what the service already serves one picture at a
 * time, from the same files: the catalogue photographs
 * (`/target-library-images/`), the selected photographs
 * (`/target-library-curated-images/`) and the generated visual previews
 * (`/target-library-visual-preview-images/`), each under the address the
 * catalogue index gives (`photoUrl`, `visualPreviewUrl`). The third-party
 * visual references (`/target-library-visual-images/`) are never packed:
 * their licence reserves every right, so they stay a picture shown online.
 * The credits travel with the catalogue (the index's attributions and each
 * target's `photoImageCredit`), never with the pixels.
 *
 * **Stable archives.** A target of the rest of the catalogue goes to the
 * archive of a hash of its identifier, never to the one its rank would give:
 * a target added to the catalogue changes one archive, not every archive
 * after it. A picture shown by two targets is packed once, in the lowest
 * level that needs it. An archive's bytes are a pure function of the files it
 * holds (`tar.js`: entries in name order, modification times at zero), so
 * every process that builds it builds the same bytes and the same digest.
 *
 * This module only shapes things: `portal-app/lib/target-photos-pack.server.js`
 * reads the catalogue and the folders, builds the archives and serves them.
 */

/** The component's `id` in the manifest. */
export const targetPhotosComponentId = "target-photos";

/** The component's `kind`: a reader that does not know it ignores it. */
export const targetPhotosComponentKind = "photo-archives";

/** The live route of one archive; `{part}` is a part id. */
export const targetPhotosUrlTemplate =
  "/v1/offline-pack/target-photos/{part}.tar";

/** The levels, in order, named after the catalogue's selections. */
export const targetPhotosLevels = ["best", "extended", "all"];

/** How many archives share the rest of the catalogue (about fifty megabytes
 * each for the hosted catalogue). Changing it renames every rest archive. */
export const targetPhotosRestBuckets = 32;

/**
 * The picture families packed: the folder of the archive, and the route of
 * the service whose files they are (the address the catalogue gives).
 */
export const targetPhotoFamilies = [
  { folder: "images", route: "/target-library-images/" },
  { folder: "curated", route: "/target-library-curated-images/" },
  {
    folder: "visual-preview",
    route: "/target-library-visual-preview-images/",
  },
];

/** A file name the archives may hold: what the image routes answer. */
const fileName = /^[a-z0-9][a-z0-9 ._-]*\.jpg$/iu;

/** A part id: `best`, `extended` or `all-00` … `all-99`. */
export const targetPhotosPartPattern = /^(?:best|extended|all-[0-9]{2})$/u;

/**
 * The archive entry of the picture at [url] (`/target-library-images/x.jpg`),
 * `{ folder, file, name }`, or `null` for an address no packed family serves
 * (a visual reference, a picture of another host, a malformed name).
 */
export function targetPhotoEntryOf(url) {
  if (typeof url !== "string") return null;
  for (const family of targetPhotoFamilies) {
    if (!url.startsWith(family.route)) continue;
    // The query (a selected photograph's `?v=` revision) is not the file's.
    const file = decodeURIComponent(
      url.slice(family.route.length).split(/[?#]/u)[0],
    );
    if (!fileName.test(file) || file.includes("/")) return null;
    return { folder: family.folder, file, name: `${family.folder}/${file}` };
  }
  return null;
}

/** FNV-1a, 32 bits: the rest archive of a target, the same everywhere. */
function stableHash(text) {
  let hash = 0x811c9dc5;
  for (const character of String(text)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The part of a target: its selection's, else its rest archive's. */
export function targetPhotoPartOf(
  { id, best, extended },
  buckets = targetPhotosRestBuckets,
) {
  if (best) return "best";
  if (extended) return "extended";
  return `all-${String(stableHash(id) % buckets).padStart(2, "0")}`;
}

/** The parts a level needs, among [partIds]. */
export function targetPhotosLevelParts(level, partIds) {
  if (level === "best") return partIds.filter((id) => id === "best");
  if (level === "extended")
    return partIds.filter((id) => id === "best" || id === "extended");
  return [...partIds];
}

const partOrder = (left, right) => {
  const rank = (id) => (id === "best" ? 0 : id === "extended" ? 1 : 2);
  return rank(left) - rank(right) || (left < right ? -1 : left > right ? 1 : 0);
};

/**
 * The parts of the catalogue: `Map<partId, { targets, entries }>`, each
 * entry `{ folder, file, name }` once, in name order. [rows] are
 * `{ id, best, extended, urls: [photoUrl, visualPreviewUrl, …] }`; a picture
 * shown by two targets belongs to the lowest part that needs it.
 */
export function targetPhotosParts(rows, buckets = targetPhotosRestBuckets) {
  const ordered = [...rows].sort((left, right) =>
    partOrder(
      targetPhotoPartOf(left, buckets),
      targetPhotoPartOf(right, buckets),
    ),
  );
  const seen = new Set();
  const parts = new Map();
  for (const row of ordered) {
    const part = targetPhotoPartOf(row, buckets);
    const entries = [];
    let pictured = false;
    for (const url of row.urls || []) {
      const entry = targetPhotoEntryOf(url);
      if (!entry) continue;
      pictured = true;
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      entries.push(entry);
    }
    // A target counts in the part of its level when it has a picture to
    // show, even one packed lower down; one without any counts nowhere.
    if (!pictured) continue;
    const slot = parts.get(part) || { targets: 0, entries: [] };
    slot.targets += 1;
    slot.entries.push(...entries);
    parts.set(part, slot);
  }
  for (const slot of parts.values())
    slot.entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
  return new Map(
    [...parts.entries()]
      .filter(([, slot]) => slot.entries.length > 0)
      .sort(([left], [right]) => partOrder(left, right)),
  );
}

/** The component's `revision`: a digest of its parts' digests. */
export function targetPhotosRevision(parts) {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(`${part.id}:${part.sha256}\n`);
  return hash.digest("hex").slice(0, 16);
}

/**
 * The component, from the parts that are built: `[{ id, bytes, sha256,
 * photos, targets }]`. A level is listed only when every part it needs is
 * built; with not even `best` built, there is no component (`null`), the rule
 * of every optional component. `targets` of a level counts the targets of its
 * parts (a target without any picture counts in no part).
 */
export function targetPhotosPackComponent({
  parts,
  expectedParts,
  urlTemplate = targetPhotosUrlTemplate,
  attribution = null,
}) {
  const built = new Map(parts.map((part) => [part.id, part]));
  const all = [...(expectedParts || built.keys())].sort(partOrder);
  const levels = [];
  for (const level of targetPhotosLevels) {
    const needed = targetPhotosLevelParts(level, all);
    if (!needed.length || !needed.every((id) => built.has(id))) break;
    const listed = needed.map((id) => built.get(id));
    levels.push({
      id: level,
      parts: needed,
      targets: listed.reduce((sum, part) => sum + part.targets, 0),
      photos: listed.reduce((sum, part) => sum + part.photos, 0),
      bytes: listed.reduce((sum, part) => sum + part.bytes, 0),
    });
  }
  if (!levels.length) return null;
  const listedParts = levels.at(-1).parts.map((id) => {
    const part = built.get(id);
    return {
      id,
      url: urlTemplate.replace("{part}", id),
      bytes: part.bytes,
      sha256: part.sha256,
      photos: part.photos,
      targets: part.targets,
    };
  });
  return {
    id: targetPhotosComponentId,
    kind: targetPhotosComponentKind,
    required: false,
    revision: targetPhotosRevision(listedParts),
    estimatedBytes: levels.at(-1).bytes,
    families: targetPhotoFamilies.map(({ folder, route }) => ({
      folder,
      route,
    })),
    ...(attribution ? { attribution } : {}),
    parts: listedParts,
    levels,
  };
}
