import {
  fieldOfView,
  equipmentProfilesFromInventory,
  planNight,
  planNightSpanSky,
  planningTargets,
  resolveEquipment,
} from "./planner.js";
import { withHorizonMask } from "./recommendations.js";
import { targetTonightScore } from "./target-score.js";
import { targetNightPath } from "./target-path.js";
import { normalizeWindTolerance } from "./wind.js";
import { suggestNight } from "./suggest-night.js";
import { suggestionSeed } from "./suggestion-seed.js";
import { targetPlansTakenOnNight } from "./night-taken-targets.js";
import {
  maskHiddenWindows,
  suggestionPeriodSpansFromNow,
} from "./suggest-filters.js";
import { shortWindowMinutes, suggestionListFromNow } from "./suggest-span.js";
import {
  suggestionNowPage,
  suggestionNowPairStart,
} from "./suggestion-now-order.js";
import { visualInventoryOf } from "./visual-pairs.js";
import { message } from "portal/i18n.js";
import { placeHorizonDefaultName } from "portal/planner/horizon-mask.js";
import {
  combinedHorizonCount,
  onlyVisibleFromHorizons,
} from "./tonight-horizon-posts.js";
import {
  moonUpIntervals,
  tonightCandidateNote,
  tonightTargetNames,
} from "./tonight-overview.js";

/** How often the list of tonight is made again, and the step its « now » is
 * rounded to (NIGHT-PROGRESS-PERF-01, the app's `tonightListRefreshEvery`). */
export const TONIGHT_LIST_STEP_MS = 10 * 60 * 1000;

/** The start of the step [ms] (epoch milliseconds) falls in: 23:31 and 23:39
 * are 23:30, 23:41 is 23:40 — the list of a step is the same for the whole
 * step (the app's `tonightListStepOf`). */
export function tonightListStepOf(ms) {
  return ms - (ms % TONIGHT_LIST_STEP_MS);
}

/**
 * The engine's ten independent placements for the displayed night.
 *
 * CIBLES-PROPOSEES-CODE-01 (P8): once the night has begun, the page is made
 * from the engine's two pages of its pair (1 and 2, 3 and 4…) and ordered by
 * `suggestionsNowOrder` (the targets usable now first, high, by note and
 * height, one per sector of the sky at the head). Before the night begins,
 * twilight included, the list is the engine's own, laid out by start, as
 * before.
 */
export function tonightSuggestions(options) {
  const { place, night, tier = 1, now = null } = options ?? {};
  if (!place || !night) return { items: [], candidates: [] };
  const darkNight = { start: night.darkStart, end: night.darkEnd };
  const startMs = Date.parse(darkNight.start);
  const endMs = Date.parse(darkNight.end);
  const running =
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    Number.isFinite(now) &&
    now > startMs &&
    now < endMs;
  if (!running) return tonightSuggestionsPage(options);
  const first = suggestionNowPairStart(tier);
  const odd = tonightSuggestionsPage({ ...options, tier: first });
  const even = tonightSuggestionsPage({ ...options, tier: first + 1 });
  const own = tier === first ? odd : even;
  const byId = new Map(
    [...odd.candidates, ...even.candidates].map((entry) => [entry.id, entry]),
  );
  const items = suggestionNowPage({
    pages: [odd.items, even.items],
    tier,
    seriesOf: (id) => byId.get(id)?.card?.series ?? [],
    now,
  });
  return {
    ...own,
    items,
    candidates: items.flatMap((item) =>
      byId.has(String(item.target.id))
        ? [byId.get(String(item.target.id))]
        : [],
    ),
  };
}

function tonightSuggestionsPage({
  candidates = [],
  plans = [],
  place,
  date,
  night,
  tier = 1,
  // The periods of the night ticked and the moment the list is made at
  // (epoch ms): once the night runs, the list is made from `now`, never from
  // its dusk (TONIGHT-FROM-NOW-01).
  periods = [],
  now = null,
  ...inputs
}) {
  if (!place || !night) return { items: [], candidates: [] };
  const darkNight = { start: night.darkStart, end: night.darkEnd };
  const spans = suggestionPeriodSpansFromNow(darkNight, periods, now);
  const takenByPlan = targetPlansTakenOnNight(plans, {
    date,
    visual: inputs.mode === "visual",
  });
  const request = {
    ...inputs,
    ...(spans ? { spans } : {}),
    candidates,
    date,
    night: darkNight,
    moonSeries: night.moonSeries,
    // What the other plans of the night hold, of the nature of the rig the
    // list is made for (photo with photo, visual with visual): left out, or
    // — setting `otherPlans: "show"` — shown with the plan that holds them.
    excluded: inputs.otherPlans === "show" ? [] : Object.keys(takenByPlan),
    takenByPlan,
    seed: suggestionSeed({
      date,
      latitude: place.latitude,
      longitude: place.longitude,
      tier,
    }),
    tier,
    count: 10,
    layout: "list",
  };
  const fromNow = suggestNight(request);
  if (!fromNow) return { items: [], candidates: [] };
  // A target the engine left out for the little of its window that remains
  // is still said, at the end of the list, with the time it has left. The
  // same request over the whole night finds them; only asked when the page
  // has room.
  const running =
    Array.isArray(spans) &&
    Number.isFinite(Date.parse(darkNight.start)) &&
    now > Date.parse(darkNight.start) &&
    now < Date.parse(darkNight.end);
  const wholeNight =
    running && fromNow.items.length < 10
      ? suggestNight({
          ...request,
          spans:
            suggestionPeriodSpansFromNow(darkNight, periods, null) ?? undefined,
        })
      : null;
  const proposal = {
    ...fromNow,
    items: suggestionListFromNow({
      nowItems: fromNow.items,
      nightItems: wholeNight?.items ?? [],
      night: darkNight,
      now,
      shortMinutes: shortWindowMinutes(inputs.mode === "visual"),
    }),
  };
  const intervals = moonUpIntervals(night.moonSeries);
  return {
    ...proposal,
    candidates: proposal.items.flatMap((item) => {
      const source = candidates.find(
        ({ card }) => card.target.id === item.target.id,
      );
      if (!source) return [];
      const target = source.card.target;
      const window = item.bestWindow;
      return [
        {
          id: item.target.id,
          ...tonightTargetNames(target),
          windowStart: window?.start ?? null,
          windowEnd: window?.end ?? null,
          maxAltitude: item.maxAltitude ?? null,
          // Its rank in the proposal (« 12ᵉ »): the list is laid out by start.
          rank: item.rank ?? null,
          // Made from now: its window begins at this moment (« dès
          // maintenant »); the minutes it has left when too few for the
          // list to count on it (« se couche dans 20 min »), else `null`.
          fromNow: item.fromNow === true,
          endsInMinutes: item.endsInMinutes ?? null,
          note: tonightCandidateNote(
            source.card,
            window
              ? { start: Date.parse(window.start), end: Date.parse(window.end) }
              : null,
            intervals,
          ),
          card: source.card,
          // SUGGEST-FILTERS-01: over the periods ticked, the note is the
          // engine's (recomputed on them), the criteria the night's.
          score:
            proposal.spans && item.score && source.score
              ? { ...source.score, total: item.score.total }
              : source.score,
          // VISUAL-SUGGEST-VERDICT-01: the visual malus the line's note
          // takes off (`visualShownScore`), 0 without one; `score` stays the
          // night's, the one « Pourquoi cette cible ce soir » details.
          visualMalus: item.visualMalus ?? 0,
          visualDifficult: item.visualDifficult === true,
          // The mask ignored: the stretch of its window behind it.
          maskHidden: item.maskHidden ?? null,
          // the posts of the place it is
          // seen from, when some of them only see it; `null` otherwise.
          visibleFrom: onlyVisibleFromHorizons(
            place,
            source.card.series,
            window,
          ),
        },
      ];
    }),
  };
}

/** In-memory only: navigation keeps the tier, a new place/date resets it. */
let position = { key: null, tier: 1, exhausted: false };
export function tonightSuggestionPosition(key, update) {
  if (position.key !== key) position = { key, tier: 1, exhausted: false };
  if (update) position = { ...position, ...update };
  return { ...position };
}

/** Re-score a destination's own night, constraints, horizon and equipment. */
export function tonightPlacementInputs({
  plan,
  targets,
  locale,
  hourly = [],
  skyQuality = null,
  // The sky the visual limit reads (`visualSuitability`): the place's
  // measured or typed value when the caller has one, else the model's.
  visualSkyQuality = skyQuality,
  skyDirection = null,
  ownedFilters = [],
  inventory = [],
}) {
  const place = plan.location;
  const sky = planNightSpanSky(
    { date: plan.date, darkness: plan.darkness },
    place,
  );
  const owned = equipmentProfilesFromInventory(inventory);
  const profile = resolveEquipment(plan.equipment || {}, owned);
  const minAltitude = plan.minAltitude ?? 30;
  const moonSeparationMinimum = plan.moonSeparationMinimum ?? 25;
  const mask = place.horizonMask;
  const mountSafety = plan.mountSafety;
  const night = planNight({
    date: plan.date,
    location: place,
    targets: planningTargets(
      [],
      locale,
      {},
      { catalogueTargets: targets },
    ).slice(0, 48),
    profile,
    locale,
    minAltitude,
    moonSeparationMinimum,
    planetReferences: { planets: [] },
    darkness: plan.darkness,
    skyQuality: visualSkyQuality,
    visualInventory: visualInventoryOf(owned),
  });
  const cards = withHorizonMask(
    night?.cards || [],
    mask,
    minAltitude,
    moonSeparationMinimum,
    mountSafety,
  );
  const window = {
    start: sky.start,
    end: sky.end,
    darkStart: sky.darkStart,
    darkEnd: sky.darkEnd,
    moonIllumination: null,
  };
  const equipment = {
    field: fieldOfView(profile),
    mode: profile.mode,
    filters: profile.filters,
  };
  return {
    night: { start: sky.darkStart, end: sky.darkEnd },
    moonSeries: sky.moonSeries,
    hourly,
    ownedFilters,
    mode: profile.mode,
    equipmentName: profile.name,
    candidates: cards.map((card) => ({
      card,
      score: targetTonightScore({
        card,
        window,
        hourly,
        moonSeries: sky.moonSeries,
        skyQuality,
        skyDirection,
        maskPath: targetNightPath({
          series: card.series || [],
          mask,
          minAltitude,
          moonSeparationMinimum: card.constraints?.moonSeparationMinimum ?? 0,
          mountSafety,
        }),
        equipment,
        ownedFilters,
        windTolerance: normalizeWindTolerance(plan.equipment?.windTolerance),
        minAltitude,
      }),
    })),
  };
}

export function tonightVisibleSuggestions(proposal, hasPlan, expanded = false) {
  return proposal.candidates.slice(0, expanded ? 10 : hasPlan ? 3 : 4);
}

/**
 * SUGGEST-FILTERS-01: `cards` made without the mask get, each, the stretches
 * they spend behind `mask` (`maskHidden`), from the same night's `planned`
 * cards made with it.
 */
export function withMaskHidden(
  cards,
  planned,
  mask,
  { minAltitude, moonSeparationMinimum, mountSafety },
) {
  const behind = new Map(
    withHorizonMask(
      planned,
      mask,
      minAltitude,
      moonSeparationMinimum,
      mountSafety,
    ).map((card) => [card.target.id, card.visibilityWindows]),
  );
  for (const card of cards)
    card.maskHidden = maskHiddenWindows(
      card.visibilityWindows,
      behind.get(card.target.id) || [],
    );
  return cards;
}

/**
 * « Visible depuis Jardin seulement »
 * for the posts `horizons` (`visibleFrom` of a suggestion), each named as
 * stored — the neutral « Horizon » translated — joined as the language lists
 * them; `null` without posts to name. The phone writes the same line
 * (`tonightVisibleOnlyFromLine`, the phone's view).
 */
export function tonightVisibleOnlyFromLine(locale, horizons) {
  if (!Array.isArray(horizons) || horizons.length === 0) return null;
  const cjk = /^(ja|zh)/.test(String(locale));
  return message(locale, "tonightVisibleOnlyFrom").replace(
    "{posts}",
    horizons
      .map(({ name }) =>
        name === placeHorizonDefaultName
          ? message(locale, "tonightHorizonDefaultName")
          : name,
      )
      .join(cjk ? "、" : ", "),
  );
}

/**
 * the line under « À voir ce soir »
 * at a place of several horizons — the suggestions read their combined mask
 * (« Maison · 2 horizons · combinés »); `null` for one horizon, a plan's
 * copy or a place without a name.
 */
export function tonightCombinedHorizonsLine(locale, place) {
  const count = combinedHorizonCount(place);
  if (!count || !place?.name) return null;
  const category = new Intl.PluralRules(locale).select(count);
  return message(
    locale,
    category === "few"
      ? "tonightCombinedHorizonsFew"
      : category === "many"
        ? "tonightCombinedHorizonsMany"
        : "tonightCombinedHorizonsOther",
  )
    .replace("{place}", place.name)
    .replace("{count}", String(count));
}
