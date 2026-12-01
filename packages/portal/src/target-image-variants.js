import { legacySkyCutoutAddress } from "./sky-cutout/address.js";
import { skyPictureUrl } from "./sky-pictures.js";

/**
 * Resolves the presentation image for a planner target without making the
 * visual-observing variant mandatory. An authorised visual reference always
 * wins in visual mode, followed by the locally generated muted preview; the
 * photographic image remains the last fallback.
 */
export function targetImageVariant(
  target,
  { visualMode = false, fallback, reducedNote = null } = {},
) {
  const knowledge = target?.knowledge || target || {};
  // A framing saved before carries a hips2fits address of the CDS: the
  // portal's own cutout of the same field stands for it.
  const photoUrl =
    legacySkyCutoutAddress(target?.featured?.imageUrl) ||
    knowledge.photoThumbnailUrl ||
    knowledge.thumbnailUrl ||
    // A bright star or a constellation always has its sky picture, even in a
    // plan saved before the catalogue gave its address.
    skyPictureUrl(target) ||
    fallback ||
    null;
  const visualReferenceUrl = knowledge.visualThumbnailUrl || null;
  const visualPreviewUrl = knowledge.visualPreviewThumbnailUrl || null;
  const visualUrl = visualReferenceUrl || visualPreviewUrl;
  const visualCredit = visualReferenceUrl
    ? knowledge.visualImageCredit || null
    : knowledge.visualPreviewImageCredit || null;
  const usesVisual = Boolean(visualMode && visualUrl);

  const photoCredit = knowledge.photoImageCredit || null;
  return {
    url: usesVisual ? visualUrl : photoUrl,
    credit: usesVisual
      ? visualCredit
      : withReducedNote(photoCredit, photoUrl, reducedNote),
    source: usesVisual ? "visual" : "photo",
  };
}

/** The route of the selected photographs, served as reduced copies. */
const reducedPhotoRoute = "/target-library-curated-images/";

/**
 * [credit] followed by [note] (« (image réduite) ») when [url] is a selected
 * photograph: the service serves it reduced, and its licence (CC BY 4.0) asks
 * that a change be told. Unchanged otherwise, or without a note.
 */
export function withReducedNote(credit, url, note) {
  if (!credit || !note || typeof url !== "string") return credit || null;
  return url.includes(reducedPhotoRoute) ? `${credit} ${note}` : credit;
}
