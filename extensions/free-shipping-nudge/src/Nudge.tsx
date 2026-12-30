import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {parseFreeShippingConfig} from '../../../shared/shipping/free-shipping';
import {
  type AddOnCandidate,
  type NudgeConfig,
  type Recommendation,
  freeShippingPromise,
  parseNudgeConfig,
  recommendAddOns,
} from '../../../shared/shipping/nudge';

export default async () => {
  render(<Nudge />, document.body);
};

const FREE_SHIPPING_KEY = 'free_shipping_config';
const NUDGE_KEY = 'free_shipping_nudge_config';

function shopMetafield(key: string): unknown {
  return shopify.appMetafields.value.find(({target, metafield}) => target.type === 'shop' && metafield.key === key)
    ?.metafield.value;
}

/**
 * "Add $30.00 more for free Express shipping" + 1–3 add-ons that close the gap, one click each.
 * The threshold and the lines that count come from the free-shipping-discount Function's config,
 * counted before discounts like the Function counts them; once reached, a success state.
 */
function Nudge() {
  const t = shopify.i18n.translate;
  const config = parseFreeShippingConfig(shopMetafield(FREE_SHIPPING_KEY));
  const nudge = parseNudgeConfig(shopMetafield(NUDGE_KEY));
  const country = shopify.localization.country.value?.isoCode;
  const addOns = useAddOns(nudge, country);
  const [adding, setAdding] = useState<string | null>(null);
  // Not suggested again; `lastFailed` is the one the message is about.
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [lastFailed, setLastFailed] = useState<string | null>(null);

  if (!config) return null;
  const currencyCode = shopify.cost.subtotalAmount.value.currencyCode;
  const lines = shopify.lines.value;
  const options = shopify.deliveryGroups.value.flatMap((group) => group.deliveryOptions);
  const status = freeShippingPromise(config, {subtotal: shopify.cost.subtotalAmount.value.amount, currencyCode, lines}, options);
  if (!status) return null;

  const format = (amount: number) => shopify.i18n.formatCurrency(amount, {currency: currencyCode});

  if (status.unlocked) {
    return (
      <s-banner tone="success" heading={t('unlocked', {label: config.label})}>
        <s-text>{t('unlockedDetail', {method: config.methods.join(' / ')})}</s-text>
      </s-banner>
    );
  }

  const picks =
    nudge && shopify.instructions.value.lines.canAddCartLine
      ? recommendAddOns(
          config,
          nudge,
          status,
          {currencyCode, lines: lines.map((line) => ({variantId: line.merchandise.id, productId: line.merchandise.product.id}))},
          addOns.filter((addOn) => !failed.has(addOn.variantId)),
        )
      : [];

  // An error doesn't prove the line wasn't added; the cart lines tell the truth.
  const showFailed = lastFailed !== null && !lines.some((line) => line.merchandise.id === lastFailed);

  async function add(pick: Recommendation) {
    setAdding(pick.variantId);
    setLastFailed(null);
    let added = false;
    try {
      const result = await shopify.applyCartLinesChange({type: 'addCartLine', merchandiseId: pick.variantId, quantity: 1});
      added = result.type !== 'error';
    } catch (error) {
      console.error('[free-shipping-nudge] add failed', error);
    } finally {
      setAdding(null);
    }
    if (added) return;
    setFailed((prev) => new Set([...prev, pick.variantId]));
    setLastFailed(pick.variantId);
  }

  return (
    <s-box padding="base" background="subdued" borderRadius="base">
      <s-stack gap="base">
        <s-stack gap="small-200">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-icon type="delivery" />
            <s-text type="strong">
              {t('away', {amount: format(status.remaining), label: config.label.toLowerCase()})}
            </s-text>
          </s-stack>
          <s-progress value={status.ratio} max={1} accessibilityLabel={t('progress')} />
          {status.excludedCount > 0 && (
            <s-text type="small" color="subdued">
              {t('excluded', {count: status.excludedCount})}
            </s-text>
          )}
        </s-stack>
        {showFailed && <s-text color="subdued">{t('addFailed')}</s-text>}
        {picks.length > 0 && (
          <s-stack gap="small-200">
            <s-text color="subdued">{t('suggestions')}</s-text>
            {picks.map((pick) => (
              <AddOnRow
                key={pick.variantId}
                pick={pick}
                product={addOns.find((addOn) => addOn.variantId === pick.variantId)}
                price={format(pick.price)}
                stillToGo={format(pick.remainingAfter)}
                loading={adding === pick.variantId}
                disabled={adding !== null && adding !== pick.variantId}
                onAdd={() => add(pick)}
              />
            ))}
          </s-stack>
        )}
      </s-stack>
    </s-box>
  );
}

function AddOnRow({
  pick,
  product,
  price,
  stillToGo,
  loading,
  disabled,
  onAdd,
}: {
  pick: Recommendation;
  product?: AddOn;
  price: string;
  stillToGo: string;
  loading: boolean;
  disabled: boolean;
  onAdd: () => void;
}) {
  const t = shopify.i18n.translate;
  const title = product?.title ?? '';

  return (
    <s-grid gridTemplateColumns="auto 1fr auto" gap="base" alignItems="center">
      <s-product-thumbnail src={product?.imageUrl ?? undefined} alt={title} size="small" />
      <s-stack gap="small-300">
        <s-text type="strong">{title}</s-text>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-text>{price}</s-text>
          {pick.closesGap ? (
            <s-text type="small" tone="success">
              {t('closesGap')}
            </s-text>
          ) : (
            <s-text type="small" color="subdued">
              {t('stillToGo', {amount: stillToGo})}
            </s-text>
          )}
        </s-stack>
      </s-stack>
      <s-button variant="secondary" loading={loading} disabled={disabled} onClick={onAdd} accessibilityLabel={`${t('add')} ${title}`}>
        {t('add')}
      </s-button>
    </s-grid>
  );
}

interface AddOn extends AddOnCandidate {
  title: string;
  imageUrl: string | null;
}

// Prices in the buyer's market, so they compare with the cart's amounts.
const ADD_ONS_QUERY = `query NudgeAddOns($ids: [ID!]!, $country: CountryCode) @inContext(country: $country) {
  nodes(ids: $ids) {
    ... on ProductVariant {
      id
      title
      availableForSale
      image { url }
      price { amount currencyCode }
      product { id title featuredImage { url } }
    }
  }
}`;

interface AddOnsData {
  nodes: Array<{
    id?: string;
    title?: string;
    availableForSale?: boolean;
    image?: {url: string} | null;
    price?: {amount: string; currencyCode: string};
    product?: {id: string; title: string; featuredImage: {url: string} | null};
  } | null>;
}

/** Price, stock and image of each configured add-on (Storefront API, once per config + country). */
function useAddOns(nudge: NudgeConfig | null, country: string | undefined): AddOn[] {
  const [addOns, setAddOns] = useState<AddOn[]>([]);
  const ids = nudge?.variantIds ?? [];
  const key = `${country ?? ''}|${ids.join(',')}`;

  useEffect(() => {
    if (ids.length === 0) return;
    shopify
      .query<AddOnsData>(ADD_ONS_QUERY, {variables: {ids, country: country ?? null}})
      .then(({data}) => {
        const next: AddOn[] = [];
        for (const node of data?.nodes ?? []) {
          if (!node?.id || !node.price || !node.product) continue;
          const variantTitle = node.title && node.title !== 'Default Title' ? ` — ${node.title}` : '';
          next.push({
            variantId: node.id,
            productId: node.product.id,
            price: Number(node.price.amount),
            currencyCode: node.price.currencyCode,
            availableForSale: Boolean(node.availableForSale),
            title: node.product.title + variantTitle,
            imageUrl: (node.image ?? node.product.featuredImage)?.url ?? null,
          });
        }
        setAddOns(next);
      })
      .catch((error) => console.error('[free-shipping-nudge] add-on query failed', error));
  }, [key]);

  return addOns;
}
