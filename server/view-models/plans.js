/**
 * Price-card view of a tier product. Pure: no I/O.
 * A buy card is a subscription only when both switches are exactly true.
 */
import { esc, safeUrl } from '../sanitize.js';

const MARKER_WORDS = Object.create(null);
MARKER_WORDS.nb = Object.create(null);
MARKER_WORDS.nb.included = 'Inkludert';
MARKER_WORDS.nb['not-included'] = 'Ikke inkludert';
MARKER_WORDS.en = Object.create(null);
MARKER_WORDS.en.included = 'Included';
MARKER_WORDS.en['not-included'] = 'Not included';

function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function own(record, key) {
  return isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;
}

function safeHref(value) {
  return safeUrl(typeof value === 'string' ? value : '') || '';
}

/** Whole days of a free trial. A number or a digit-only string in 1..730 is kept, and one above 730 (including infinity or a digit string too long to be finite) is 730; anything else is 0. */
export function clampTrialDays(value) {
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(Math.floor(number), 730) : 730;
  }
  if (value === Infinity) return 730;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), 730);
}

function trialDaysOf(plan) {
  return clampTrialDays(own(plan, 'trialDays'));
}

/** `{ text, included, marker }` in stored order, or `[]` when the product has no plan. */
export function planIncludedItems(product) {
  const plan = product && product.plan;
  if (!isRecord(plan)) return [];
  const rows = Object.hasOwn(plan, 'features') && Array.isArray(plan.features) ? plan.features : [];
  const items = [];
  for (const row of rows) {
    if (!isRecord(row) || !Object.hasOwn(row, 'text')) continue;
    const text = String(row.text ?? '');
    if (!text) continue;
    const included = Object.hasOwn(row, 'included') ? Boolean(row.included) : false;
    items.push({ text, included, marker: included ? 'included' : 'not-included' });
  }
  return items;
}

/**
 * How a plan card is offered. `null` when the product has no plan.
 * `subscriptions` and `checkout` sell it only when each one is exactly `true`.
 * @param {object} product
 * @param {{ subscriptions?: unknown, checkout?: unknown, contactHref?: string }} [options]
 */
export function planOffer(product, options = {}) {
  const plan = product && product.plan;
  if (!isRecord(plan)) return null;
  const { subscriptions, checkout, contactHref = '' } = options || {};
  const intervalRaw = own(plan, 'interval');
  const interval = intervalRaw === 'month' || intervalRaw === 'year' ? intervalRaw : '';
  const buy = own(plan, 'ctaMode') === 'buy' && interval && subscriptions === true && checkout === true;
  if (buy) {
    return {
      buyable: true,
      kind: 'subscription',
      subscription: { interval, intervalCount: 1, trialDays: trialDaysOf(plan) },
      cta: { mode: 'buy', href: '' },
    };
  }
  const href = safeHref(own(plan, 'ctaUrl')) || safeHref(contactHref);
  return {
    buyable: false,
    kind: product.kind,
    subscription: null,
    cta: { mode: 'contact', href },
  };
}

/** Feature list as HTML, or `''` when the plan has no features. Text is escaped; the state is also a hidden word. */
export function renderPlanIncludedHtml(product, { lang = 'nb' } = {}) {
  const items = planIncludedItems(product);
  if (!items.length) return '';
  const words = MARKER_WORDS[lang === 'en' ? 'en' : 'nb'];
  let html = '<ul class="cms-plan-features">';
  for (const item of items) {
    const word = item.marker === 'included' ? words.included : words['not-included'];
    const flag = item.included ? 'true' : 'false';
    html += '<li data-included="' + flag + '"><span class="cms-visually-hidden">' + esc(word) + '</span> ' + esc(item.text) + '</li>';
  }
  html += '</ul>';
  return html;
}
