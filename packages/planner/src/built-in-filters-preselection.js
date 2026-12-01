// SMART-FILTERS-PRESELECTED-01 (the mobile's `built_in_filters_preselection`,
// 2026-11-29): a smart telescope carries all its built-in filters, so choosing
// one for a plan ticks them all; the target (and its suggestion) then picks
// the one that serves, among the filters carried. Pure, no writes.
import { builtInFiltersOf, telescopeProfiles } from "./planner.js";

// The maker's telescopes whose filters the person fits by hand (a Vespera's
// rings, sold apart): driver `vespera`, as the mobile's `builtIn: false`.
const fittedOwners = new Set(
  telescopeProfiles
    .filter((telescope) => telescope?.driver === "vespera")
    .map((telescope) => telescope.id),
);

// Whether `filter` belongs only to telescopes whose filters are fitted by hand.
const isFittedAccessory = (filter) =>
  Array.isArray(filter?.telescopeIds) &&
  filter.telescopeIds.length > 0 &&
  filter.telescopeIds.every((id) => fittedOwners.has(id));

/**
 * The ids of the built-in filters `telescope` carries (a telescope profile,
 * its own id or the maker's profile it was made from, `profileId`); none for
 * a classic telescope, nor the filters a person fits (a Vespera's).
 */
export function carriedBuiltInFilterIds(telescope) {
  if (!telescope) return [];
  return builtInFiltersOf(telescope)
    .filter((filter) => !isFittedAccessory(filter))
    .map((filter) => `${filter.id}`);
}

// The telescope profile `telescopeId` names among `telescopes`, else the
// maker's profile of that id (`builtInFiltersOf` reads the id alone).
const telescopeOf = (telescopeId, telescopes) => {
  if (!telescopeId) return null;
  const list = Array.isArray(telescopes) ? telescopes : [];
  return (
    list.find((profile) => profile?.id === telescopeId) ?? { id: telescopeId }
  );
};

/**
 * `next`, a plan's `equipment` about to replace `current`, with its
 * `filterIds` following a change of telescope:
 *  - the same telescope, or a patch that sets the filters itself
 *    (`filtersSetByPatch`): `next` as it is, a filter the person unticked
 *    stays unticked;
 *  - a new telescope: the built-in filters of the one left go (they belong
 *    to no other), every built-in filter of the new one is ticked, the
 *    filters the person chose of their own stay. A classic telescope has
 *    none: nothing is ticked for it.
 * `telescopes` are the telescope profiles the plan's ids are read from.
 */
export function equipmentWithBuiltInFilters({
  current,
  next,
  telescopes = [],
  filtersSetByPatch = false,
} = {}) {
  if (filtersSetByPatch || !next) return next;
  const before = `${current?.telescopeId ?? ""}`;
  const after = `${next.telescopeId ?? ""}`;
  if (before === after) return next;
  const left = carriedBuiltInFilterIds(telescopeOf(before, telescopes));
  const brought = carriedBuiltInFilterIds(telescopeOf(after, telescopes));
  if (!left.length && !brought.length) return next;
  const kept = (Array.isArray(next.filterIds) ? next.filterIds : [])
    .map((id) => `${id}`)
    .filter((id) => !left.includes(id) || brought.includes(id));
  return {
    ...next,
    filterIds: [...kept, ...brought.filter((id) => !kept.includes(id))],
  };
}
