// SEARCH-CRITERIA-CODE-01: the three criteria every list of targets shares
// (constellation, magnitude, apparent size), as the planner reads them. The
// rules live in `astro-core` so the portal's catalogue and the planner judge
// a target with the same code; the fixtures (`target-value-*`) pin this
// module against the application's.
export * from "astro-core/target-value-filters.js";
