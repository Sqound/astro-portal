/**
 * Which one-time purchase to sell, for each of the two offers, to a person
 * who already owns some.
 *
 * Owning one of « Planification avancée » and « Pointage avancé », the person
 * is sold the other at « pack − what was paid » through a complement product
 * of its own (`advanced_planning_complement`, `advanced_pointing_complement`):
 * the total stays the pack's, whatever the order of the purchases. The
 * complement grants exactly the rights of the offer it completes; owning
 * both offers, however bought, is owning the pack.
 *
 * One rule, read by every surface that sells, from the same table
 * (`fixtures/offer-to-sell.json`).
 *
 * `owned` lists the SKUs of the one-time purchases the account owns; any
 * other SKU (a subscription, an offer this table does not know) is ignored:
 * a subscription includes « Planification avancée » only while it lasts and
 * is never an owned purchase, so it is sold the full price.
 */

/** The two one-time offers sold on their own. */
export const ONE_TIME_OFFERS = ["planning", "pointing"] as const;
export type OneTimeOffer = (typeof ONE_TIME_OFFERS)[number];

/** The pack: both offers, sold together. */
export const BUNDLE_SKU = "advanced_bundle";

/** The full-price product of each offer. */
export const FULL_SKU_OF: Readonly<Record<OneTimeOffer, string>> = {
  planning: "advanced_planning",
  pointing: "advanced_pointing",
};

/**
 * The complement of each offer: its product, the full product whose rights it
 * grants, and the offer that must already be owned to buy it.
 */
export const COMPLEMENT_OF: Readonly<
  Record<
    OneTimeOffer,
    {
      readonly sku: string;
      readonly full: string;
      readonly requires: OneTimeOffer;
    }
  >
> = {
  planning: {
    sku: "advanced_planning_complement",
    full: "advanced_planning",
    requires: "pointing",
  },
  pointing: {
    sku: "advanced_pointing_complement",
    full: "advanced_pointing",
    requires: "planning",
  },
};

/** The SKUs of the two complements. */
export const COMPLEMENT_SKUS: readonly string[] = ONE_TIME_OFFERS.map(
  (offer) => COMPLEMENT_OF[offer].sku,
);

/**
 * Who is looking, beyond what is owned: the administrator of the hosted
 * service (every offer included, nothing for sale), or a private server that
 * includes an offer through its own profile (nothing to sell for it).
 */
export type OfferSaleContext = {
  administrator?: boolean;
  serverIncludes?: { planning?: boolean; pointing?: boolean };
};

/** The state of the « Les deux » card. */
export type BundleCardState =
  /** Nothing owned: the pack is for sale. */
  | "buy"
  /** One offer owned: the pack is not for sale, the card says the total stays the pack's. */
  | "totalIsPack"
  /** The pack, or both offers, owned (or included): nothing to sell. */
  | "owned";

/** The offer a SKU grants the rights of: a full product or its complement. `null` for the pack or an unknown SKU. */
export function offerOfSku(sku: string): OneTimeOffer | null {
  for (const offer of ONE_TIME_OFFERS)
    if (sku === FULL_SKU_OF[offer] || sku === COMPLEMENT_OF[offer].sku)
      return offer;
  return null;
}

/**
 * The full product whose rights `sku` grants: a complement's full product,
 * any other SKU unchanged.
 */
export function grantingSkuOf(sku: string): string {
  for (const offer of ONE_TIME_OFFERS)
    if (sku === COMPLEMENT_OF[offer].sku) return COMPLEMENT_OF[offer].full;
  return sku;
}

/** Whether `sku` is one of the two complements. */
export function isComplementSku(sku: string): boolean {
  return COMPLEMENT_SKUS.includes(sku);
}

function ownedSet(owned: Iterable<string> | null | undefined): Set<string> {
  const set = new Set<string>();
  if (!owned) return set;
  for (const sku of owned) if (typeof sku === "string") set.add(sku);
  return set;
}

/** Whether the owned purchases give `offer` for good: its full product, its complement, or the pack. */
export function ownsOffer(
  offer: OneTimeOffer,
  owned: Iterable<string> | null | undefined,
): boolean {
  const set = ownedSet(owned);
  return (
    set.has(BUNDLE_SKU) ||
    set.has(FULL_SKU_OF[offer]) ||
    set.has(COMPLEMENT_OF[offer].sku)
  );
}

/** The pack itself, or both offers, are owned. */
export function bundleOwned(
  owned: Iterable<string> | null | undefined,
): boolean {
  const set = ownedSet(owned);
  return ownsOffer("planning", set) && ownsOffer("pointing", set);
}

/**
 * The SKU to sell for `offer`, or `null` when there is nothing to sell: the
 * offer is owned, included by a private server, or the account is the
 * administrator's. The complement when the other offer is owned, else the
 * full product.
 */
export function offerToSell(
  offer: OneTimeOffer,
  owned: Iterable<string> | null | undefined,
  context: OfferSaleContext = {},
): string | null {
  if (!ONE_TIME_OFFERS.includes(offer)) return null;
  if (context.administrator) return null;
  if (context.serverIncludes?.[offer]) return null;
  const set = ownedSet(owned);
  if (ownsOffer(offer, set)) return null;
  // The other offer owned in any way (its full product, its complement, the
  // pack) opens the complement: the table the phone replays is the same. A
  // complement kept after its original purchase was refunded (Q7) is
  // signalled to the administration, never withdrawn.
  return ownsOffer(COMPLEMENT_OF[offer].requires, set)
    ? COMPLEMENT_OF[offer].sku
    : FULL_SKU_OF[offer];
}

/** The state of the « Les deux » card for the same person. */
export function bundleCardState(
  owned: Iterable<string> | null | undefined,
  context: OfferSaleContext = {},
): BundleCardState {
  if (context.administrator) return "owned";
  if (context.serverIncludes?.planning && context.serverIncludes?.pointing)
    return "owned";
  const set = ownedSet(owned);
  if (bundleOwned(set)) return "owned";
  return ownsOffer("planning", set) || ownsOffer("pointing", set)
    ? "totalIsPack"
    : "buy";
}

/**
 * The whole sale for one person: what each offer sells and the pack card's
 * state. The shared fixture (`fixtures/offer-to-sell.json`) records it.
 */
export function offerSaleState(
  owned: Iterable<string> | null | undefined,
  context: OfferSaleContext = {},
): {
  planning: string | null;
  pointing: string | null;
  bundle: BundleCardState;
} {
  return {
    planning: offerToSell("planning", owned, context),
    pointing: offerToSell("pointing", owned, context),
    bundle: bundleCardState(owned, context),
  };
}

/**
 * Whether a checkout of `sku` may be opened for an account owning `owned`: a
 * complement only when the offer it requires is owned and its own offer is
 * not. Any other SKU: `true` (this rule only guards the complements).
 */
export function complementPurchasable(
  sku: string,
  owned: Iterable<string> | null | undefined,
): boolean {
  for (const offer of ONE_TIME_OFFERS)
    if (sku === COMPLEMENT_OF[offer].sku)
      return offerToSell(offer, owned) === sku;
  return true;
}
