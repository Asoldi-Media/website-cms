/**
 * Admin texts in Norwegian (nb, the default) and English (en).
 *  - t('nav.orders'), t('home.greeting', { name }) with {var} interpolation;
 *  - plurals: an entry { "one": "{count} ordre", "other": "{count} ordrer" } is picked by vars.count;
 *  - a missing English text falls back to Norwegian, a missing key shows the key;
 *  - the language is the user's saved choice (GET /api/cms/admin/me lang), else the browser's
 *    localStorage cms.lang, else nb. setLang() updates <html lang>, localStorage and every useT().
 * Dictionaries are flat JSON files: the shell's (nb.json, en.json, part of the first load) and one
 * pair per panel area (client/panels/<area>/nb.json and en.json), which the area's texts.js adds
 * with addTexts() when its chunk loads. scripts/i18n-check.mjs keeps them in step.
 */
import { useSyncExternalStore } from 'react';
import nb from './nb.json';
import en from './en.json';
import { fmtFor, localeFor, number } from './fmt.js';

export const LANGS = Object.freeze(['nb', 'en']);
export const DEFAULT_LANG = 'nb';
export const LANG_STORAGE_KEY = 'cms.lang';
const DICTIONARIES = Object.freeze({ nb: { ...nb }, en: { ...en } });

/** 'nb', 'en' or '' for anything else ('no', 'nb-NO' and 'nn' count as nb; 'en-GB' as en). */
export function normalizeLang(value) {
  const v = String(value || '').trim().toLowerCase();
  if (/^(nb|no|nn)(-|$)/.test(v)) return 'nb';
  if (/^en(-|$)/.test(v)) return 'en';
  return '';
}

function defaultStore() {
  try {
    return globalThis.localStorage || null;
  }
  catch {
    return null;
  }
}

/** The language saved in this browser (localStorage cms.lang), or ''. Never throws. */
export function readStoredLang(store = defaultStore()) {
  try {
    return normalizeLang(store?.getItem(LANG_STORAGE_KEY));
  }
  catch {
    return '';
  }
}

function writeStoredLang(lang, store = defaultStore()) {
  try {
    store?.setItem(LANG_STORAGE_KEY, lang);
  }
  catch {
    /* private mode or blocked storage: the choice lasts for this page only */
  }
}

/** Language to start with: the user's saved choice, else this browser's, else nb. */
export function initialLang({ userLang, store = defaultStore() } = {}) {
  return normalizeLang(userLang) || readStoredLang(store) || DEFAULT_LANG;
}

const pluralRules = new Map();
function pluralCategory(lang, count) {
  if (!pluralRules.has(lang)) pluralRules.set(lang, new Intl.PluralRules(localeFor(lang)));
  return pluralRules.get(lang).select(count);
}

function entryFor(lang, key) {
  const dict = DICTIONARIES[lang];
  if (dict && Object.prototype.hasOwnProperty.call(dict, key)) return { entry: dict[key], lang };
  if (lang !== DEFAULT_LANG) return entryFor(DEFAULT_LANG, key);
  return null;
}

/** The text for key in lang, with {var} values filled in (numbers formatted for the language). */
export function translate(key, vars = {}, lang = DEFAULT_LANG) {
  const found = entryFor(lang, key);
  if (!found) return String(key);
  let text = found.entry;
  if (text && typeof text === 'object') {
    const count = Number(vars?.count);
    const category = !Number.isFinite(count) ? 'other' : count === 0 && text.zero !== undefined ? 'zero' : pluralCategory(found.lang, count);
    text = text[category] ?? text.other ?? '';
  }
  return String(text).replace(/\{(\w+)\}/g, (match, name) => {
    const value = vars?.[name];
    if (value === undefined || value === null) return match;
    return typeof value === 'number' ? number(value, {}, found.lang) : String(value);
  });
}

let current = initialLang();
const listeners = new Set();

function bind(lang) {
  return Object.freeze({ lang, t: (key, vars) => translate(key, vars, lang), fmt: fmtFor(lang), setLang });
}
let bound = bind(current);

/** The current admin language. */
export function getLang() {
  return current;
}

/** Translate with the current language (outside React; components use useT()). */
export function t(key, vars) {
  return translate(key, vars, current);
}

/**
 * Switch the language. Updates <html lang>, saves the choice in this browser (unless remember is
 * false) and re-renders every useT() user. Returns the language that applies.
 */
export function setLang(next, { remember = true } = {}) {
  const lang = normalizeLang(next) || DEFAULT_LANG;
  if (remember) writeStoredLang(lang);
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = lang;
  if (lang !== current) {
    current = lang;
    bound = bind(lang);
    for (const fn of [...listeners]) fn();
  }
  return lang;
}

/** Call fn whenever the language changes. Returns the unsubscribe function. */
export function subscribeLang(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** React hook: { t, lang, fmt, setLang } for the current language. */
export function useT() {
  return useSyncExternalStore(subscribeLang, () => bound, () => bound);
}

/**
 * Add a panel area's texts, { nb: { key: text }, en: { key: text } }. Each area's texts.js calls it
 * when the area's chunk loads, before any of its panels renders, so the first load carries only the
 * shell's texts. Area keys never repeat another dictionary's key (scripts/i18n-check.mjs).
 */
export function addTexts(texts) {
  for (const lang of LANGS) Object.assign(DICTIONARIES[lang], texts?.[lang]);
}

/** The flat dictionary for a language (read-only; for tests and tools). */
export function dictionary(lang) {
  return DICTIONARIES[lang] || null;
}
