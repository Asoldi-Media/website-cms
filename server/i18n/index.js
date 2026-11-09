/**
 * Storefront copy for the shop pages. Norwegian is the table the version 1 pages were written with.
 * English is the same keys for a Norwegian seller's English site. Anything else falls back to Norwegian.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeLanguage } from '../routes-map.js';
import { siteSeedVersion } from '../site-seed.js';
import { formatMoney, fromMinor, minorFactor, normalizeCurrency } from '../shop/money.js';

const dir = dirname(fileURLToPath(import.meta.url));

/** Freeze an object tree so a caller cannot change the shared tables. */
function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function load(name) {
  return deepFreeze(JSON.parse(readFileSync(join(dir, name), 'utf8')));
}

const TABLES = Object.freeze({
  nb: load('storefront.nb.json'),
  en: load('storefront.en.json'),
});

/** Languages that have a storefront string file. */
export const STOREFRONT_LANGUAGES = Object.freeze(['nb', 'en']);

/** True when `lang` has a storefront string file. */
export function hasStorefrontStrings(lang) {
  return STOREFRONT_LANGUAGES.includes(lang);
}

/**
 * The frozen string table for `nb` or `en`. Any other language gets the Norwegian table.
 * @param {string} lang
 */
export function storefrontStrings(lang) {
  return TABLES[lang] || TABLES.nb;
}

/**
 * Language of the storefront pages. A version 1 seed is always Norwegian (that is what those pages
 * render today). A version 2 seed uses the route column that has strings.
 * @param {object} seed
 * @returns {'nb'|'en'}
 */
export function storefrontLanguage(seed) {
  if (siteSeedVersion(seed) < 2) return 'nb';
  return routeLanguage(seed?.site?.language, { hasStrings: hasStorefrontStrings });
}

/**
 * Replace `{key}` in `template` with `vars[key]`. Missing keys become an empty string.
 * This does not escape: the caller escapes exactly where the page used to escape.
 * @param {string} template
 * @param {Record<string, unknown>} [vars]
 */
export function fmt(template, vars = {}) {
  return String(template ?? '').replace(/\{(\w+)\}/g, (_m, key) => String(vars?.[key] ?? ''));
}

/**
 * The owner's checkout text. For Norwegian the value is returned unchanged. For another language,
 * a value equal to the Norwegian default is replaced by that language's default, so an English
 * site shows the English terms until the owner writes their own. `key` is a `legal` key
 * (`terms`, `withdrawal`, `buttonText`, `reminderText`) or a `shipping` key (`defaultMethod`).
 * @param {unknown} value
 * @param {string} key
 * @param {object} strings
 */
export function localizeSetting(value, key, strings) {
  if (!strings || strings.locale?.html === 'nb') return value;
  const nb = storefrontStrings('nb');
  const nbDefault = nb.legal?.[key] ?? nb.shipping?.[key];
  if (nbDefault === undefined || value !== nbDefault) return value;
  const translated = strings.legal?.[key] ?? strings.shipping?.[key];
  return translated === undefined ? value : translated;
}

/** Flat list of `[key path, text]` for every string under an object. */
function leaves(value, prefix = '') {
  const out = [];
  if (!value || typeof value !== 'object') return out;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === 'object') out.push(...leaves(child, path));
    else if (typeof child === 'string') out.push([path, child]);
  }
  return out;
}

const NB_MESSAGES = leaves(TABLES.nb.messages);
const MESSAGE_PATTERNS = NB_MESSAGES.filter(([, text]) => text.includes('{')).sort((a, b) => b[1].length - a[1].length);

/** Capture groups for a `{placeholder}` pattern, or null when `text` does not match. */
function matchPattern(pattern, text) {
  const names = [];
  const body = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{(\w+)\\\}/g, (_m, name) => {
    names.push(name);
    return '([\\s\\S]+?)';
  });
  const found = new RegExp(`^${body}$`).exec(text);
  if (!found) return null;
  const vars = {};
  names.forEach((name, i) => { vars[name] = found[i + 1]; });
  return vars;
}

/**
 * A message the shop engine built in Norwegian. Norwegian pages keep it. An English page gets the
 * English text when the message is a fixed string or a `{placeholder}` pattern in `messages`,
 * and the original text otherwise.
 * @param {unknown} text
 * @param {object} strings
 */
export function localizeMessage(text, strings) {
  const raw = String(text ?? '');
  if (!strings || strings.locale?.html === 'nb') return raw;
  const enByKey = new Map(leaves(strings.messages));
  for (const [key, value] of NB_MESSAGES) {
    if (!value.includes('{') && value === raw) return enByKey.get(key) ?? raw;
  }
  for (const [key, pattern] of MESSAGE_PATTERNS) {
    const vars = matchPattern(pattern, raw);
    if (vars) return fmt(enByKey.get(key) ?? pattern, vars);
  }
  return raw;
}

/**
 * Minor units as a currency string. Norwegian is exactly `formatMoney` (so version 1 pages stay
 * the same). English uses `en-GB` currency format with the same digit rule: no decimals for a
 * whole amount or a zero-decimal currency, otherwise two.
 * @param {number} minor
 * @param {string} currency
 * @param {object} strings
 */
export function formatMinor(minor, currency, strings) {
  if (!strings || strings.locale?.html === 'nb') return formatMoney(minor, currency);
  const cur = normalizeCurrency(currency);
  const major = fromMinor(minor, cur);
  const digits = minorFactor(cur) === 1 || Number.isInteger(major) ? 0 : 2;
  return new Intl.NumberFormat(strings.locale?.intl || 'en-GB', {
    style: 'currency',
    currency: cur.toUpperCase(),
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(major);
}
