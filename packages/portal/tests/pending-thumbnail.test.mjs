// The owner's thumbnail of an image the processing has not reached yet: a
// grey frame « Vignette en préparation » in place of a broken image, asked
// again after 15 s, three times at most, then a silent frame.
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const {
  PendingThumbnail,
  THUMBNAIL_RETRY,
  ThumbnailPendingFrame,
  nextThumbnailTry,
} = await import("portal/components/manage/PendingThumbnail.js");
const { capturesCopy, capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");

const src = "/api/v1/manage/captures/c1/media?variant=thumbnail&imageId=i2";

test("the image is asked for first, as any thumbnail", () => {
  const markup = renderToStaticMarkup(
    createElement(PendingThumbnail, {
      src,
      text: capturesCopyFor("fr").thumbnailPending,
      alt: "",
      loading: "lazy",
    }),
  );
  assert.match(markup, /^<img /);
  assert.ok(markup.includes(`src="${src.replace(/&/g, "&amp;")}"`), markup);
  assert.ok(markup.includes('loading="lazy"'), markup);
});

test("a failure: the frame « Vignette en préparation », a new try after 15 s, three at most", () => {
  assert.deepEqual(THUMBNAIL_RETRY, { delayMs: 15_000, attempts: 3 });
  const tries = [];
  for (let attempt = 0; ;) {
    const next = nextThumbnailTry(src, attempt);
    if (!next) break;
    tries.push(next);
    attempt = next.attempt;
  }
  assert.deepEqual(
    tries.map((entry) => [entry.attempt, entry.delayMs, entry.src]),
    [1, 2, 3].map((attempt) => [attempt, 15_000, `${src}&retry=${attempt}`]),
  );
  assert.equal(nextThumbnailTry("/media", 0).src, "/media?retry=1");
  const waiting = renderToStaticMarkup(
    createElement(ThumbnailPendingFrame, {
      text: capturesCopyFor("fr").thumbnailPending,
    }),
  );
  assert.ok(waiting.includes('class="thumbnail-pending"'), waiting);
  assert.ok(waiting.includes(">Vignette en préparation<"), waiting);
  assert.ok(!waiting.includes("<img"), waiting);
  // The tries spent: a silent frame, never the broken image.
  const spent = renderToStaticMarkup(
    createElement(ThumbnailPendingFrame, {
      text: capturesCopyFor("fr").thumbnailPending,
      waiting: false,
    }),
  );
  assert.ok(spent.includes('aria-hidden="true"'), spent);
  assert.ok(!spent.includes("Vignette"), spent);
});

test("the frame speaks the ten languages", () => {
  const locales = Object.keys(capturesCopy);
  assert.equal(locales.length, 10);
  const seen = new Set();
  for (const locale of locales) {
    const text = capturesCopyFor(locale).thumbnailPending;
    assert.equal(typeof text, "string", locale);
    seen.add(text);
  }
  assert.equal(seen.size, 10);
});
