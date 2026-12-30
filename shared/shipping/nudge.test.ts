import {describe, expect, test} from 'vitest';
import type {FreeShippingConfig} from './free-shipping';
import {
  type AddOnCandidate,
  type CheckoutLine,
  type NudgeConfig,
  checkoutFreeShippingStatus,
  freeShippingPromise,
  isGiftLine,
  methodOffered,
  parseNudgeConfig,
  recommendAddOns,
} from './nudge';

const SALE = 'gid://shopify/Product/sale';
const config: FreeShippingConfig = {
  version: 1,
  currencyCode: 'USD',
  amount: 120,
  amounts: {EUR: 110},
  methods: ['Express'],
  excludedProductIds: [SALE],
  label: 'Free Express shipping',
};

/** A checkout line: `total` after discounts, `lineDiscount` listed on the line. */
const line = (product: string, total: number, opts: {lineDiscount?: number; gift?: boolean} = {}): CheckoutLine => ({
  merchandise: {id: `gid://shopify/ProductVariant/${product}`, requiresShipping: true, product: {id: `gid://shopify/Product/${product}`}},
  cost: {totalAmount: {amount: total}},
  discountAllocations: opts.lineDiscount ? [{discountedAmount: {amount: opts.lineDiscount}}] : [],
  attributes: opts.gift ? [{key: '_free_gift', value: 'tier-1'}] : [],
});
const subtotalOf = (lines: CheckoutLine[]) => lines.reduce((sum, l) => sum + l.cost.totalAmount.amount, 0);

const addOn = (product: string, price: number, extra: Partial<AddOnCandidate> = {}): AddOnCandidate => ({
  variantId: `gid://shopify/ProductVariant/${product}`,
  productId: `gid://shopify/Product/${product}`,
  price,
  currencyCode: 'USD',
  availableForSale: true,
  ...extra,
});

const CATALOG = [
  addOn('lip-oil', 19),
  addOn('gel-cleanser', 24),
  addOn('clay-mask', 32),
  addOn('eye-patches', 34),
  addOn('vitamin-c', 48),
  addOn('night-cream', 52),
];
const nudge: NudgeConfig = {version: 1, variantIds: CATALOG.map((c) => c.variantId), maxItems: 3};

function recommend(lines: CheckoutLine[], candidates = CATALOG, cartSubtotal = subtotalOf(lines), currencyCode = 'USD') {
  const status = checkoutFreeShippingStatus(config, cartSubtotal, currencyCode, lines);
  const cart = {currencyCode, lines: lines.map((l) => ({variantId: l.merchandise.id, productId: l.merchandise.product.id}))};
  return {status, picks: recommendAddOns(config, nudge, status, cart, candidates)};
}
const names = (picks: AddOnCandidate[]) => picks.map((p) => p.productId.split('/').pop());

describe('checkoutFreeShippingStatus — counts what the Function counts', () => {
  test('single serum: $72 to go', () => {
    expect(recommend([line('serum', 48)]).status).toMatchObject({qualifying: 48, remaining: 72, unlocked: false});
  });

  test('sale items do not count towards the threshold', () => {
    const {status} = recommend([line('serum', 90), line('sale', 42)]);
    expect(status).toMatchObject({qualifying: 90, remaining: 30, excludedCount: 1, unlocked: false});
  });

  test('a line discount does not lower the count (Function reads amounts before discounts)', () => {
    // $100 cream with $20 off → $80 total; the Function still counts $100 → $20 to go, not $40.
    const {status} = recommend([line('cream', 80, {lineDiscount: 20})]);
    expect(status).toMatchObject({qualifying: 100, remaining: 20});
  });

  test('an order discount does not lower the count either', () => {
    // Two $60 lines, 10% order discount baked into totals ($54 each); cart subtotal is before it.
    const {status} = recommend([line('a', 54), line('b', 54)], CATALOG, 120);
    expect(status).toMatchObject({qualifying: 120, unlocked: true, remaining: 0});
  });

  test('exactly at the threshold is unlocked and recommends nothing', () => {
    const {status, picks} = recommend([line('serum', 48), line('cream', 72)]);
    expect(status).toMatchObject({unlocked: true, remaining: 0, ratio: 1});
    expect(picks).toEqual([]);
  });

  test('one cent short is not unlocked', () => {
    expect(recommend([line('serum', 119.99)]).status).toMatchObject({unlocked: false, remaining: 0.01});
  });

  test('gift lines never count', () => {
    const {status} = recommend([line('serum', 100), line('gift', 0, {gift: true, lineDiscount: 30})]);
    expect(status).toMatchObject({qualifying: 100, remaining: 20});
  });

  test('per-market amount; unknown currency → no threshold, no nudge', () => {
    expect(recommend([line('serum', 50)], CATALOG, 50, 'EUR').status).toMatchObject({threshold: 110, remaining: 60});
    const gbp = recommend([line('serum', 50)], CATALOG, 50, 'GBP');
    expect(gbp.status.threshold).toBeNull();
    expect(gbp.picks).toEqual([]);
  });
});

describe('recommendAddOns', () => {
  test('cheapest product that closes the gap comes first', () => {
    // $90 counted → $30 to go: clay mask $32 is the smallest closer, then eye patches, vitamin C.
    const {picks} = recommend([line('ceramide', 38), line('night-cream-x', 52)]);
    expect(names(picks)).toEqual(['clay-mask', 'eye-patches', 'vitamin-c']);
    expect(picks[0]).toMatchObject({closesGap: true, remainingAfter: 0});
  });

  test('a product priced exactly at the gap closes it', () => {
    const {picks} = recommend([line('serum', 86)]); // $34 to go
    expect(picks[0]).toMatchObject({productId: 'gid://shopify/Product/eye-patches', closesGap: true, remainingAfter: 0});
  });

  test('nothing closes the gap → cheapest first, with what is still missing', () => {
    const {picks} = recommend([line('serum', 48)]); // $72 to go, max add-on $52
    expect(names(picks)).toEqual(['lip-oil', 'gel-cleanser', 'clay-mask']);
    expect(picks[0]).toMatchObject({closesGap: false, remainingAfter: 53});
  });

  test('closers first, then the cheapest of the rest fill the slots', () => {
    const {picks} = recommend([line('serum', 70)]); // $50 to go: only night cream closes
    expect(names(picks)).toEqual(['night-cream', 'lip-oil', 'gel-cleanser']);
  });

  test('sale-item add-ons are never recommended — they would not move the count', () => {
    // Even when the merchant lists one: $30 to go, the $31 sale item would be the smallest closer.
    const sale = addOn('sale', 31);
    const status = checkoutFreeShippingStatus(config, 90, 'USD', [line('serum', 90)]);
    const picks = recommendAddOns(config, {...nudge, variantIds: [sale.variantId, ...nudge.variantIds]}, status, {currencyCode: 'USD', lines: []}, [
      sale,
      ...CATALOG,
    ]);
    expect(names(picks)).toEqual(['clay-mask', 'eye-patches', 'vitamin-c']);
  });

  test('the gap ignores a sale line in the cart', () => {
    // $128 in the cart but only $86 counts → $34 to go → eye patches, not "already free".
    const {picks} = recommend([line('vitamin-c-x', 48), line('ceramide', 38), line('sale', 42)]);
    expect(names(picks)[0]).toBe('eye-patches');
  });

  test('skips out-of-stock, items already in the cart and other currencies', () => {
    const candidates = [
      addOn('clay-mask', 32, {availableForSale: false}),
      addOn('eye-patches', 34),
      addOn('vitamin-c', 48, {currencyCode: 'EUR'}),
      addOn('night-cream', 52),
    ];
    const {picks} = recommend([line('serum', 60), line('eye-patches', 30)], candidates);
    expect(names(picks)).toEqual(['night-cream']);
  });

  test('another variant of a product in the cart is skipped; one card per product', () => {
    const big = addOn('night-cream', 80, {variantId: 'gid://shopify/ProductVariant/night-cream-100ml'});
    const withBig: NudgeConfig = {...nudge, variantIds: [big.variantId, ...nudge.variantIds]};
    const pick = (lines: CheckoutLine[]) => {
      const status = checkoutFreeShippingStatus(config, subtotalOf(lines), 'USD', lines);
      const cart = {currencyCode: 'USD', lines: lines.map((l) => ({variantId: l.merchandise.id, productId: l.merchandise.product.id}))};
      return recommendAddOns(config, withBig, status, cart, [big, ...CATALOG]);
    };
    // 50 ml night cream in the cart → the 100 ml size is not suggested.
    expect(names(pick([line('serum', 40), line('night-cream', 52)]))).not.toContain('night-cream');
    // $60 to go: the $80 size is the only closer and sorts first; the $52 size is the same product, dropped.
    const picks = pick([line('serum', 60)]);
    expect(names(picks)).toEqual(['night-cream', 'lip-oil', 'gel-cleanser']);
    expect(picks[0].price).toBe(80);
  });

  test('only configured variants, at most maxItems', () => {
    const {status} = recommend([line('serum', 48)]);
    const cart = {currencyCode: 'USD', lines: []};
    const one = recommendAddOns(config, {...nudge, maxItems: 1}, status, cart, [...CATALOG, addOn('unlisted', 5)]);
    expect(names(one)).toEqual(['lip-oil']);
  });
});

describe('methodOffered', () => {
  test('no options yet → promise stands; options without Express → hide', () => {
    expect(methodOffered(config, [])).toBe(true);
    expect(methodOffered(config, ['Standard', 'Express — UPS 2nd Day Air'])).toBe(true);
    expect(methodOffered(config, ['Standard'])).toBe(false);
  });
});

describe('freeShippingPromise — the real price wins once options load', () => {
  const promise = (lines: CheckoutLine[], options: Parameters<typeof freeShippingPromise>[2], currencyCode = 'USD', subtotal = subtotalOf(lines)) =>
    freeShippingPromise(config, {subtotal, currencyCode, lines}, options);
  const express = (amount: number) => ({title: 'Express', costAfterDiscounts: {amount}});
  const standard = {title: 'Standard', costAfterDiscounts: {amount: 0}};

  test('no options yet: the count decides', () => {
    expect(promise([line('serum', 48)], [])).toMatchObject({unlocked: false, remaining: 72});
    expect(promise([line('serum', 120)], [])).toMatchObject({unlocked: true});
  });

  test('Express already $0 → unlocked, although a tier discount that skips the sale item makes the count low', () => {
    // Import charge included: 52.80 + 41.80 + 26.40 = 121 counts; 5% off those lines only, sale line 46.20 at full price.
    const lines = [line('serum', 50.16), line('cream', 39.71), line('cleanser', 25.08), line('sale', 46.2)];
    expect(promise(lines, [], 'USD', 167.2)?.unlocked).toBe(false);
    expect(promise(lines, [standard, express(0)], 'USD', 167.2)).toMatchObject({unlocked: true, remaining: 0, ratio: 1});
  });

  test('count reached but Express still costs money → no promise', () => {
    expect(promise([line('serum', 150)], [standard, express(15)])).toBeNull();
  });

  test('below the threshold with a paid Express → the gap; a free Standard changes nothing', () => {
    expect(promise([line('serum', 48)], [standard, express(15)])).toMatchObject({unlocked: false, remaining: 72});
  });

  test('several shipments: every Express must be free', () => {
    expect(promise([line('serum', 150)], [express(0), express(15)])).toBeNull();
  });

  test('a pickup location named like the method is not the method', () => {
    expect(promise([line('serum', 150)], [express(0), {title: 'Express Lane Store'}])).toMatchObject({unlocked: true});
  });

  test('method hidden, or nothing to ship → nothing', () => {
    expect(promise([line('serum', 150)], [standard])).toBeNull();
    const card = line('gift-card', 150);
    card.merchandise.requiresShipping = false;
    expect(promise([card], [])).toBeNull();
    expect(promise([card, line('serum', 20)], [])).not.toBeNull();
  });

  test('unknown currency: silent, unless checkout already made Express free', () => {
    expect(promise([line('serum', 150)], [], 'GBP')).toBeNull();
    expect(promise([line('serum', 150)], [express(0)], 'GBP')).toMatchObject({unlocked: true});
  });
});

describe('isGiftLine', () => {
  test('matches the Function: any non-empty _free_gift value', () => {
    expect(isGiftLine({attributes: [{key: '_free_gift', value: 'x'}]})).toBe(true);
    expect(isGiftLine({attributes: [{key: '_free_gift', value: ''}]})).toBe(false);
    expect(isGiftLine({attributes: [{key: 'note', value: 'x'}]})).toBe(false);
  });
});

describe('parseNudgeConfig', () => {
  test('parses JSON, de-duplicates and clamps maxItems to 1–3', () => {
    expect(parseNudgeConfig('{"version":1,"variantIds":["a","a","b"],"maxItems":9}')).toEqual({
      version: 1,
      variantIds: ['a', 'b'],
      maxItems: 3,
    });
    expect(parseNudgeConfig({version: 1, variantIds: ['a'], maxItems: 0})?.maxItems).toBe(1);
    expect(parseNudgeConfig({version: 1, variantIds: ['a']})?.maxItems).toBe(3);
  });

  test('rejects bad input', () => {
    expect(parseNudgeConfig('nope')).toBeNull();
    expect(parseNudgeConfig({version: 2, variantIds: []})).toBeNull();
    expect(parseNudgeConfig({version: 1, variantIds: [1]})).toBeNull();
  });
});
