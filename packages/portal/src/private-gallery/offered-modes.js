/**
 * The modes of the core the owner's routes and screens offer a gallery, in
 * their order. « Ouverte sur ma page » (`open`) is not among them while the
 * public page that shows such a gallery does not exist: the model, the
 * gate and the service's internal functions keep it (a gallery stored
 * `open` is served as its rule says), only the owner cannot choose it.
 * Offering it again is adding `open` here, and nowhere else: the service's
 * `galleryModes`, the refusal of the routes and the screens all read this
 * list. Never a key of `GET /v1/capabilities`.
 */
export const OFFERED_CORE_MODES = Object.freeze(["none", "link"]);

/** Whether « Ouverte sur ma page » is offered to the owner. */
export const OPEN_MODE_OFFERED = OFFERED_CORE_MODES.includes("open");
