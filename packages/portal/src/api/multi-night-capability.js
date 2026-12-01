/**
 * The rights of a multi-night plan, in a module that imports nothing: the
 * upload service reads them, and server.mjs loads the upload service at
 * startup, outside the Next.js build (its packages must be ones the image
 * ships, tests/dockerfile-image-content.test.mjs).
 */

/**
 * The right of what Astro Sync sends to a multi-night plan (its integrations
 * and its final image, every night combined): « Planification avancée »,
 * the plan's own right, which every subscription holds. Only the
 * intermediate images (the progression, what each night adds) stay under
 * `analysis.progression`, and they leave as captures of their own.
 */
export const MULTI_NIGHT_CAPABILITY = "planner.mosaic";

/**
 * The capability of the gestures on the plan itself: attaching, detaching
 * and creating a multi-night plan with nights are part of « Planification
 * avancée » (`planner.mosaic`), the same right as `MULTI_NIGHT_CAPABILITY`.
 */
export const MULTI_NIGHT_ATTACH_CAPABILITY = "planner.mosaic";
