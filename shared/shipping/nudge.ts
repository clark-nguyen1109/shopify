/**
 * Free-shipping nudge — "Add $30.00 more for free Express shipping" + add-ons that close the gap.
 *
 * The threshold, the lines that count and the methods all come from the free-shipping config
 * the `free-shipping-discount` Function reads (`free-shipping.ts`), and line amounts are taken
 * before discounts (`cart/subtotal.ts`) because that's what the Function counts. Once checkout has
 * priced the shipping options, their real price decides (`freeShippingPromise`), so from then on
 * the checkout never promises free shipping the buyer doesn't get.
 * Pure, so the shipping-step bar and the nudge block share it and it is unit-tested.
 */
import {amountsBeforeDiscounts, type LineAmounts} from '../cart/subtotal';
import {type FreeShippingConfig, type FreeShippingStatus, freeShippingStatus, matchesMethod} from './free-shipping';

/** Line attribute the free-gift block sets; the Function treats any non-empty value as a gift. */
export const GIFT_ATTRIBUTE_KEY = '_free_gift';

/** A checkout cart line, as much of it as the threshold needs. */
export interface CheckoutLine extends LineAmounts {
  merchandise: {id: string; requiresShipping: boolean; product: {id: string}};
  attributes: ReadonlyArray<{key: string; value: string}>;
}

export function isGiftLine(line: Pick<CheckoutLine, 'attributes'>): boolean {
  return line.attributes.some((attribute) => attribute.key === GIFT_ATTRIBUTE_KEY && attribute.value !== '');
}

/**
 * Free-shipping status from checkout lines, counted like the Function counts them: amounts before
 * any discount, gift lines and excluded products don't help. Checkout has no exchange rate, so a
 * currency without an explicit `amounts` entry gets `threshold: null` (show nothing).
 */
export function checkoutFreeShippingStatus(
  config: FreeShippingConfig,
  cartSubtotal: number,
  currencyCode: string,
  lines: readonly CheckoutLine[],
): FreeShippingStatus {
  const amounts = amountsBeforeDiscounts(cartSubtotal, lines, (line) => !isGiftLine(line));
  return freeShippingStatus(config, {
    currencyCode,
    rate: undefined,
    lines: lines.map((line, i) => ({productId: line.merchandise.product.id, subtotal: amounts[i], isGift: isGiftLine(line)})),
  });
}

/**
 * Only promise a method that is offered. Before an address there are no options yet (empty list),
 * so the promise stands; once options load, a delivery rule may have hidden the free method.
 */
export function methodOffered(config: FreeShippingConfig, optionTitles: ReadonlyArray<string | null | undefined>): boolean {
  return optionTitles.length === 0 || optionTitles.some((title) => matchesMethod(config, title));
}

/** A delivery option, as much of it as the promise needs (in-store pickup has no price). */
export interface OfferedOption {
  title?: string | null;
  costAfterDiscounts?: {amount: number};
}

/**
 * What the checkout may say about free shipping, or null to say nothing.
 * Before the options load, the count of the cart decides. After that the price of the free method
 * decides: $0 means unlocked even when the count comes out low (an order discount that skips sale
 * items is spread over them by the count), and a price above $0 means no "unlocked" even when the
 * count says so (discount paused, or a code that doesn't combine with it).
 */
export function freeShippingPromise(
  config: FreeShippingConfig,
  cart: {subtotal: number; currencyCode: string; lines: readonly CheckoutLine[]},
  options: readonly OfferedOption[],
): FreeShippingStatus | null {
  if (!cart.lines.some((line) => line.merchandise.requiresShipping)) return null;
  if (!methodOffered(config, options.map((option) => option.title))) return null;

  const status = checkoutFreeShippingStatus(config, cart.subtotal, cart.currencyCode, cart.lines);
  // Without a price it is an in-store pickup whose name happens to match.
  const offered = options.filter((option) => option.costAfterDiscounts && matchesMethod(config, option.title));
  if (offered.length > 0 && offered.every((option) => option.costAfterDiscounts?.amount === 0)) {
    return {...status, remaining: 0, ratio: 1, unlocked: true};
  }
  if (status.threshold === null) return null;
  return status.unlocked && offered.length > 0 ? null : status;
}

export interface NudgeConfig {
  version: 1;
  /** Add-on variants to recommend, in the merchant's order of preference. */
  variantIds: string[];
  /** How many to show at once, 1–3. */
  maxItems: number;
}

export function parseNudgeConfig(raw: unknown): NudgeConfig | null {
  const data = typeof raw === 'string' ? safeJson(raw) : raw;
  if (typeof data !== 'object' || data === null) return null;
  const c = data as Record<string, unknown>;
  if (c.version !== 1) return null;
  if (!Array.isArray(c.variantIds) || !c.variantIds.every((id) => typeof id === 'string' && id.length > 0)) return null;
  const max = typeof c.maxItems === 'number' && Number.isFinite(c.maxItems) ? Math.floor(c.maxItems) : 3;
  return {version: 1, variantIds: [...new Set(c.variantIds as string[])], maxItems: Math.min(3, Math.max(1, max))};
}

/** An add-on as the Storefront API returns it, in the buyer's market. */
export interface AddOnCandidate {
  variantId: string;
  productId: string;
  /** Unit price before discounts — what the Function will count once it's in the cart. */
  price: number;
  currencyCode: string;
  availableForSale: boolean;
}

export interface Recommendation extends AddOnCandidate {
  /** Adding one unit reaches the threshold. */
  closesGap: boolean;
  /** Still missing after adding one unit (0 when it closes the gap). */
  remainingAfter: number;
}

export interface NudgeCart {
  currencyCode: string;
  lines: ReadonlyArray<{variantId: string; productId: string}>;
}

/**
 * Up to `maxItems` add-ons, best first: the cheapest one that closes the gap on its own, then the
 * next cheapest closers, then the cheapest of the rest. Skipped: out of stock, already in the cart
 * (same product), priced in another currency, and products excluded from the threshold — adding a
 * sale item would not move the Function's count, so recommending it would be a false promise.
 */
export function recommendAddOns(
  config: FreeShippingConfig,
  nudge: NudgeConfig,
  status: FreeShippingStatus,
  cart: NudgeCart,
  candidates: readonly AddOnCandidate[],
): Recommendation[] {
  if (status.threshold === null || status.unlocked || status.remaining <= 0) return [];

  const excluded = new Set(config.excludedProductIds);
  const inCart = new Set(cart.lines.flatMap((line) => [line.variantId, line.productId]));
  const order = new Map(nudge.variantIds.map((id, i) => [id, i]));
  const seenProducts = new Set<string>();

  const eligible = candidates
    .filter((candidate) => order.has(candidate.variantId))
    .filter(
      (candidate) =>
        candidate.availableForSale &&
        candidate.price > 0 &&
        candidate.currencyCode === cart.currencyCode &&
        !excluded.has(candidate.productId) &&
        !inCart.has(candidate.variantId) &&
        !inCart.has(candidate.productId),
    )
    .map((candidate): Recommendation => {
      const remainingAfter = round2(Math.max(0, status.remaining - candidate.price));
      return {...candidate, closesGap: candidate.price >= status.remaining, remainingAfter};
    })
    .sort(
      (a, b) =>
        Number(b.closesGap) - Number(a.closesGap) ||
        a.price - b.price ||
        (order.get(a.variantId) ?? 0) - (order.get(b.variantId) ?? 0),
    );

  // One card per product (two sizes of the same serum would just repeat each other).
  return eligible
    .filter((candidate) => {
      if (seenProducts.has(candidate.productId)) return false;
      seenProducts.add(candidate.productId);
      return true;
    })
    .slice(0, nudge.maxItems);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
