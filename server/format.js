/**
 * Money and date text for server-rendered pages.
 *
 * Without `theme.priceFormat` a price is the locale's own currency style (nb-NO/NOK "kr 1 299,00", en-US/USD
 * "$1,299.00"). With a `priceFormat` the digits still come from Intl (so the decimal mark follows the locale) while the
 * symbol position, decimals, ",-" dash and thousands mark follow the template's own style ("1 299 kr", "kr 299,-").
 */

const NBSP = '\u00a0';
const GROUP_MARKS = { space: NBSP, dot: '.', comma: ',', apostrophe: '\u2019', none: '' };

const formatters = new Map();

function numberFormat(locale, options) {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = formatters.get(key);
  if (!format) {
    try {
      format = new Intl.NumberFormat(locale, options);
    } catch {
      format = new Intl.NumberFormat('en', options);
    }
    if (formatters.size > 200) formatters.clear();
    formatters.set(key, format);
  }
  return format;
}

/** A price given as a number or a string such as "1299", "1 299,50" or "kr 99". NaN when it holds no amount. */
export function parseAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  let raw = String(value ?? '').trim();
  raw = raw.replace(/^(?:kr\.?|nok|usd|eur|[$€£])\s*/i, '').replace(/\s*(?:kr\.?|,-|:-|nok|usd|eur|[$€£])$/i, '');
  if (!/^-?\d[\d\s.,']*$/.test(raw)) return NaN;
  const digits = raw.replace(/[^\d.,-]/g, '');
  const lastComma = digits.lastIndexOf(',');
  const lastDot = digits.lastIndexOf('.');
  let normalized = digits;
  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(/,/g, '');
  } else if (lastComma >= 0) {
    normalized = /,\d{1,2}$/.test(digits) ? digits.replace(',', '.') : digits.replace(/,/g, '');
  }
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : NaN;
}

/** The decimal mark of a locale ("," for nb-NO, "." for en-US). */
export function decimalMark(locale) {
  const part = numberFormat(locale, { minimumFractionDigits: 1 }).formatToParts(1.1).find((p) => p.type === 'decimal');
  return part ? part.value : '.';
}

function currencySymbol(locale, currency) {
  if (!currency) return '';
  const part = numberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
    .formatToParts(1)
    .find((p) => p.type === 'currency');
  return part ? part.value : currency;
}

/**
 * Price text. `value` may be a number or a numeric string; text that is not an amount is returned as it is.
 * @param {unknown} value
 * @param {{locale?: string, currency?: string, priceFormat?: {symbol?: string, position?: 'prefix'|'suffix', decimals?: number, dash?: boolean, thousands?: string}|null}} [options]
 */
export function formatMoney(value, { locale = 'nb-NO', currency = 'NOK', priceFormat = null } = {}) {
  const amount = parseAmount(value);
  if (Number.isNaN(amount)) return String(value ?? '').trim();
  const pf = priceFormat && typeof priceFormat === 'object' ? priceFormat : null;
  if (!pf) return currencyStyle(amount, locale, currency || 'NOK');
  const whole = Number.isInteger(amount);
  // A price with øre is never rounded away, so the page shows what is charged.
  const decimals = Number.isInteger(pf.decimals) ? (pf.decimals === 0 && !whole ? 2 : pf.decimals) : whole ? 0 : 2;
  const mark = decimalMark(locale);
  const useDash = pf.dash === true && whole && decimals === 0;
  const base = numberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false });
  const [intPart, fracPart = ''] = base.format(Math.abs(amount)).split(mark);
  const group = pf.thousands && pf.thousands in GROUP_MARKS ? GROUP_MARKS[pf.thousands] : groupMark(locale);
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  let digits = grouped + (decimals > 0 && fracPart ? mark + fracPart : useDash ? `${mark}-` : '');
  if (amount < 0) digits = `-${digits}`;
  const symbol = typeof pf.symbol === 'string' && pf.symbol ? pf.symbol : currencySymbol(locale, currency);
  if (!symbol) return digits;
  return pf.position === 'suffix' ? `${digits}${NBSP}${symbol}` : `${symbol}${NBSP}${digits}`;
}

/** Languages whose price is written with the currency first ("kr 1 299,00"), whatever the Node version's CLDR says. */
const CURRENCY_FIRST = new Set(['nb', 'nn', 'no']);

function currencyStyle(amount, locale, currency) {
  const format = numberFormat(locale, { style: 'currency', currency });
  const language = String(locale).toLowerCase().split('-')[0];
  if (!CURRENCY_FIRST.has(language)) return format.format(amount);
  const parts = format.formatToParts(amount);
  const symbol = parts.find((p) => p.type === 'currency')?.value || currency;
  const number = parts
    .filter((p) => p.type !== 'currency' && p.type !== 'literal')
    .map((p) => p.value)
    .join('');
  return `${symbol}${NBSP}${number}`;
}

function groupMark(locale) {
  const part = numberFormat(locale, { useGrouping: true }).formatToParts(1000000).find((p) => p.type === 'group');
  return part ? part.value : NBSP;
}

/** Date text in the site's locale, or '' for a value that is not a date. */
export function formatDate(value, { locale = 'nb-NO', style = 'medium' } = {}) {
  const time = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''));
  if (!Number.isFinite(time)) return '';
  const options = style === 'short' ? { dateStyle: 'short' } : { dateStyle: 'medium' };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(time));
  } catch {
    return new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(new Date(time));
  }
}

/** The text a test compares: every kind of space as one plain space. */
export function plainSpaces(text) {
  return String(text ?? '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();
}
