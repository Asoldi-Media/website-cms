/**
 * Number, money and date formatting for the admin in Norwegian (nb-NO) or English (en-GB). Dates
 * and times are shown in Europe/Oslo with a 24-hour clock, whatever the browser's own settings.
 * Each helper takes the language last ('nb' when left out); useT() binds the current language.
 */

export const TIME_ZONE = 'Europe/Oslo';
const LOCALES = Object.freeze({ nb: 'nb-NO', en: 'en-GB' });

/** BCP 47 locale for an admin language: 'nb' -> 'nb-NO', 'en' -> 'en-GB'. */
export function localeFor(lang = 'nb') {
  return LOCALES[lang] || LOCALES.nb;
}

const cache = new Map();
function formatter(kind, lang, options) {
  const key = `${kind}|${lang}|${JSON.stringify(options)}`;
  if (!cache.has(key)) {
    const locale = localeFor(lang);
    const made = kind === 'number' ? new Intl.NumberFormat(locale, options)
      : kind === 'relative' ? new Intl.RelativeTimeFormat(locale, options)
        : new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, ...options });
    cache.set(key, made);
  }
  return cache.get(key);
}

function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Digits after the decimal point for a currency (NOK 2, JPY 0). */
export function currencyDigits(currency = 'NOK') {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  }
  catch {
    return 2;
  }
}

/** A plain number: number(1234.5) -> '1 234,5' (nb) or '1,234.5' (en). */
export function number(value, options = {}, lang = 'nb') {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return formatter('number', lang, options).format(n);
}

/** Money from minor units (øre): money(12950, 'NOK') -> '129,50 kr' (nb) or 'NOK 129.50' (en); money(1295, 'JPY') -> 'JP¥1,295' (en). A code Intl does not know falls back to the plain amount and the code. */
export function money(minor, currency = 'NOK', lang = 'nb') {
  const n = Number(minor);
  if (!Number.isFinite(n)) return '';
  const code = String(currency || 'NOK').toUpperCase();
  const digits = currencyDigits(code);
  try {
    return formatter('number', lang, { style: 'currency', currency: code }).format(n / 10 ** digits);
  }
  catch {
    return `${number(n / 10 ** digits, { minimumFractionDigits: digits, maximumFractionDigits: digits }, lang)} ${code}`;
  }
}

/** A date: date('2026-11-01T12:00:00Z') -> '1. nov. 2026' (nb) or '1 Nov 2026' (en). '' when invalid. */
export function date(value, lang = 'nb') {
  const d = toDate(value);
  return d ? formatter('date', lang, { dateStyle: 'medium' }).format(d) : '';
}

/** Date and time on a 24-hour clock in Oslo time: '1. nov. 2026, 13:00'. '' when invalid. */
export function dateTime(value, lang = 'nb') {
  const d = toDate(value);
  return d ? formatter('date', lang, { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' }).format(d) : '';
}

const UNITS = [
  ['year', 365 * 86400],
  ['month', 30 * 86400],
  ['week', 7 * 86400],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
];

/** Time from now: relative(Date.now() - 3600e3) -> 'for 1 time siden' (nb) or '1 hour ago' (en). */
export function relative(value, { now = Date.now() } = {}, lang = 'nb') {
  const d = toDate(value);
  if (!d) return '';
  const seconds = Math.round((d.getTime() - Number(now)) / 1000);
  const abs = Math.abs(seconds);
  const [unit, size] = UNITS.find(([, s]) => abs >= s) || UNITS[UNITS.length - 1];
  return formatter('relative', lang, { numeric: 'auto' }).format(Math.round(seconds / size), unit);
}

/** The helpers bound to one language (what useT() returns as fmt). */
export function fmtFor(lang = 'nb') {
  return Object.freeze({
    lang,
    locale: localeFor(lang),
    number: (value, options) => number(value, options, lang),
    money: (minor, currency) => money(minor, currency, lang),
    date: (value) => date(value, lang),
    dateTime: (value) => dateTime(value, lang),
    relative: (value, options) => relative(value, options, lang),
  });
}
