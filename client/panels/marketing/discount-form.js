/** Discount form shape, the save body and the public link for a code. */

/** A new discount, the same fields the previous form started with. */
export function emptyDiscount() {
  return {
    method: 'code',
    code: '',
    title: '',
    active: true,
    type: 'percent',
    value: 10,
    appliesTo: { productIds: [], categoryIds: [], excludeProductIds: [], excludeSale: false },
    minSubtotal: 0,
    tiers: [{ minQty: 2, percent: 10 }],
    bxgy: { buyQty: 2, buyProductIds: [], buyCategoryIds: [], getQty: 1, getProductIds: [], getCategoryIds: [], getPercent: 100, maxUses: 0 },
    startsAt: '',
    endsAt: '',
    usageLimit: 0,
    usageLimitPerEmail: 0,
    combinesWith: { product: false, order: false, shipping: true },
  };
}

function copyList(value, fallback) {
  return Array.isArray(value) ? value.map((item) => ({ ...item })) : fallback.map((item) => ({ ...item }));
}

/**
 * The editor form for a stored discount. Dates are the first 16 characters, as the previous form showed them.
 * @param {object} [row]
 */
export function discountForm(row) {
  const base = emptyDiscount();
  if (!row || typeof row !== 'object') return base;
  return {
    ...base,
    ...row,
    appliesTo: { ...base.appliesTo, ...(row.appliesTo || {}) },
    bxgy: { ...base.bxgy, ...(row.bxgy || {}) },
    combinesWith: { ...base.combinesWith, ...(row.combinesWith || {}) },
    tiers: copyList(row.tiers, base.tiers),
    startsAt: row.startsAt ? String(row.startsAt).slice(0, 16) : '',
    endsAt: row.endsAt ? String(row.endsAt).slice(0, 16) : '',
  };
}

function isoOrEmpty(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('bad date');
  return date.toISOString();
}

/**
 * The body for POST /shop/admin/discounts and PUT /shop/admin/discounts/:id.
 * Dates become ISO strings, the same conversion the previous form used.
 * @param {object} form
 */
export function discountPayload(form) {
  return {
    ...form,
    startsAt: isoOrEmpty(form?.startsAt),
    endsAt: isoOrEmpty(form?.endsAt),
  };
}

/**
 * The storefront link that puts this code on the cart.
 * It is the discount route mounted in front of the shop (GET /api/cms/discount/:code).
 * @param {string} code
 * @param {string} [origin]
 */
export function discountShareLink(code, origin = '') {
  const root = String(origin || '').replace(/\/$/, '');
  return `${root}/api/cms/discount/${encodeURIComponent(String(code || '').trim())}`;
}

/** True when this discount has a code a visitor can open. */
export function discountHasLink(row) {
  return Boolean(row && row.method !== 'automatic' && String(row.code || '').trim());
}
