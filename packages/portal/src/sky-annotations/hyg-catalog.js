/**
 * The HYG star catalogue the sky annotations name their stars with. The file
 * ships with the service (`examples/star-catalogue/hyg_v41.csv.gz`, next to its
 * credits), so the service never fetches it: a start needs no network for it.
 *
 * HYG v4.1 — David Nash, astronexus.com, https://github.com/astronexus/
 * HYG-Database —, licence CC BY-SA 4.0. The shipped file is the one of the
 * author's repository at the commit below, unchanged.
 */

/** Where the shipped file comes from: the author's repository, one commit. */
export const HYG_CATALOG_SOURCE =
  "https://github.com/astronexus/HYG-Database/blob/e4fd9c95381c6b5f34e465259cb4d2e1a7ff2e09/hyg/CURRENT/hygdata_v41.csv";
/** The SHA-256 of `hygdata_v41.csv` at that commit. */
export const HYG_CATALOG_SHA256 =
  "d9f69fd86bbf90a4e4d52b4c5c53eacfa6dfc0bfdef85bfd94f095e0bebe4ebd";
export const HYG_CATALOG_BYTES = 33_932_548;
export const HYG_CATALOG_LICENCE =
  "HYG Database v4.1, David Nash (astronexus.com), CC BY-SA 4.0";
