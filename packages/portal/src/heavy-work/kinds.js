/**
 * The one list of the modules that give the service of heavy work
 * (`./worker-server.js`, started by `worker.mjs`) its kinds and its
 * background duties.
 *
 * An entry is a module path relative to this file (the compiled `dist` keeps
 * the layout of `src`), or `{ module, register, registerWith, start, gated }`:
 * - `register`: the name of the function the module exports that registers
 *   its kinds; it is called with `registerHeavyWorkKind`, or with
 *   `{ register: registerHeavyWorkKind }` when `registerWith` is
 *   `"options"`. Without it, the module registers its kinds when it is
 *   imported, if it has any;
 * - `gated`: `false` when the module's handlers hold a place of the gate
 *   only for their decoding (the services that call `runHeavyWork`
 *   themselves, as in the API's process), `true` (the default) to run each
 *   whole handler in a place;
 * - `start`: the name of the function of the module's background duties (a
 *   line of work kept in the database), called with `{ log }` once every
 *   module is loaded; it may return a function, awaited when the service
 *   stops. A module's `start` export is taken without it.
 *
 * A module that does not exist is skipped with a line in the log (a build
 * that does not carry it); a module that fails to load, or lacks the
 * function its entry names, stops the service. One entry per family.
 */
export const heavyWorkKindModules = [
  // The sky cutouts and the eyepiece view's field images: their services
  // gate their own decoding.
  {
    module: "./kinds-images.js",
    register: "registerImageHeavyWorkKinds",
    gated: false,
  },
  // The captures' processing, from the line kept in the database, is not an
  // entry: it needs the composition's capture store, its team and the
  // application's log, so the service's command starts it once these are
  // loaded (`startCaptureWorkerHere` of `portal-app`'s
  // `lib/capture-processing.server.js`, role `worker` and a PostgreSQL
  // database only).
  // The turned pictures, the shared copies and the selected photographs'
  // reduced copies: each whole handler in a place.
  {
    module: "./kinds-media.js",
    register: "registerMediaHeavyWorkKinds",
    registerWith: "options",
  },
];
