"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The thumbnail of an image of the owner's capture, which may not be written
 * yet: the processing makes the thumbnails one image at a time, and a large
 * TIFF takes minutes on a small server. Meanwhile the owner's media route
 * serves the shared copy when it exists, and answers 404 when neither is
 * written; in that case this draws a grey frame « Vignette en préparation »
 * instead of the browser's broken image, and asks again every
 * `THUMBNAIL_RETRY.delayMs`, `THUMBNAIL_RETRY.attempts` times at most. After
 * the last one the frame stays, silent: the image has no thumbnail to wait
 * for. `text` is the frame's words (`capturesCopy…thumbnailPending`).
 */
export const THUMBNAIL_RETRY = Object.freeze({ delayMs: 15_000, attempts: 3 });

/**
 * The next try after a failure of try `attempt` (0 the first load):
 * `{ attempt, src, delayMs }`, or `null` when the tries are spent. `src`
 * differs at each try (`retry=`), so that the browser asks again.
 */
export function nextThumbnailTry(src, attempt) {
  const next = attempt + 1;
  if (next > THUMBNAIL_RETRY.attempts) return null;
  return {
    attempt: next,
    src: `${src}${src.includes("?") ? "&" : "?"}retry=${next}`,
    delayMs: THUMBNAIL_RETRY.delayMs,
  };
}

/** The grey frame drawn while the thumbnail is missing (`waiting`: a try is coming). */
export function ThumbnailPendingFrame({ text, waiting = true }) {
  return (
    <span
      className="thumbnail-pending"
      role="img"
      aria-label={waiting ? text : ""}
      aria-hidden={waiting ? undefined : "true"}
    >
      {waiting ? text : null}
    </span>
  );
}

export function PendingThumbnail({ src, text, alt = "", ...image }) {
  const [shown, setShown] = useState({ attempt: 0, src, failed: false });
  const element = useRef(null);
  // Another image: start again.
  useEffect(() => {
    setShown({ attempt: 0, src, failed: false });
  }, [src]);
  // A failure before this component hydrated fired no `onError`.
  useEffect(() => {
    const current = element.current;
    if (current?.complete && current.naturalWidth === 0)
      setShown((state) => ({ ...state, failed: true }));
  }, [shown.src]);
  useEffect(() => {
    if (!shown.failed) return undefined;
    const next = nextThumbnailTry(src, shown.attempt);
    if (!next) return undefined;
    const timer = setTimeout(
      () => setShown({ attempt: next.attempt, src: next.src, failed: false }),
      next.delayMs,
    );
    return () => clearTimeout(timer);
  }, [shown, src]);
  if (shown.failed)
    return (
      <ThumbnailPendingFrame
        text={text}
        waiting={nextThumbnailTry(src, shown.attempt) !== null}
      />
    );
  return (
    <img
      ref={element}
      src={shown.src}
      alt={alt}
      onError={() => setShown((state) => ({ ...state, failed: true }))}
      {...image}
    />
  );
}
