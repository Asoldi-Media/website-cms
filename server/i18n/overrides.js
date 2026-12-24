/**
 * Per-language replacements for storefront sentences.
 *
 * {dataPath}/cms/storefront-strings.json
 *   { nb: { 'cart.title': '...' }, en: { ... } }
 *
 * Keys are dotted paths into the frozen tables from storefrontStrings. Those tables are only read.
 * mergeStrings returns a new copy with the replacements applied.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../atomic-write.js';
import { acquireWaiting, createFileLock } from '../file-lock.js';
import { STOREFRONT_LANGUAGES, storefrontStrings } from './index.js';

const TEXT_MAX = 300;
const LOCK_STALE_MS = 30000;
const LOCK_WAIT_MS = 3000;
// Quotes, backslash, backtick, `>` and control characters can break out of an inline handler. `<` stays `markup`.
const UNSAFE_TEXT = /['"\\`>\p{Cc}]/u;

/** Freeze an object tree so a caller cannot change a merged copy. */
function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function flatStrings(table, prefix = '', out = new Map()) {
  if (!table || typeof table !== 'object') return out;
  for (const [key, child] of Object.entries(table)) {
    const path = prefix ? `${prefix}.${key}` : key;
    // locale.* feeds <html lang>, Intl and the payment provider. It is not wording.
    if (path === 'locale' || path.startsWith('locale.')) continue;
    if (typeof child === 'string') out.set(path, child);
    else if (child && typeof child === 'object') flatStrings(child, path, out);
  }
  return out;
}

function placeholderSet(text) {
  return new Set(Array.from(String(text).matchAll(/\{(\w+)\}/g), (hit) => hit[1]));
}

function samePlaceholders(left, right) {
  if (left.size !== right.size) return false;
  for (const name of left) {
    if (!right.has(name)) return false;
  }
  return true;
}

/** A storefront table has nested objects. A map of those tables, keyed by language, does too. */
function isTable(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).some((child) => child && typeof child === 'object' && !Array.isArray(child));
}

function tableFor(lang, baseTables) {
  if (!isTable(baseTables)) return storefrontStrings(lang);
  // A string table has a locale block. A map of tables is keyed by language and has none.
  if (baseTables.locale && typeof baseTables.locale === 'object') return baseTables;
  if (isTable(baseTables[lang])) return baseTables[lang];
  return baseTables;
}

function refused(lang) {
  return { ok: false, errors: [{ key: String(lang ?? ''), reason: 'language' }], clean: {} };
}

/**
 * Accept a patch of dotted keys for one storefront language.
 * A value must be a non-blank string of at most 300 characters, with no `<` (reason `markup`), no quote,
 * backslash, backtick, `>` or control character (reason `chars`), and the same `{placeholder}` names as the base sentence.
 * Keys under `locale` are not wording and are unknown.
 * @param {string} lang
 * @param {Record<string, unknown>} patch
 * @param {object} [baseTables] One language's table, or a map of language to table. Omitted, the frozen storefrontStrings table is read.
 * @returns {{ ok: boolean, errors: { key: string, reason: string }[], clean: Record<string, string> }}
 */
export function validateOverrides(lang, patch, baseTables) {
  if (!STOREFRONT_LANGUAGES.includes(lang)) return refused(lang);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: [{ key: '', reason: 'type' }], clean: {} };
  }
  const known = flatStrings(tableFor(lang, baseTables));
  const errors = [];
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!known.has(key)) {
      errors.push({ key, reason: 'unknown' });
      continue;
    }
    if (typeof value !== 'string') {
      errors.push({ key, reason: 'type' });
      continue;
    }
    if (value.includes('<')) {
      errors.push({ key, reason: 'markup' });
      continue;
    }
    if (UNSAFE_TEXT.test(value)) {
      errors.push({ key, reason: 'chars' });
      continue;
    }
    if (value.length > TEXT_MAX) {
      errors.push({ key, reason: 'too-long' });
      continue;
    }
    if (value.trim().length < 1) {
      errors.push({ key, reason: 'empty' });
      continue;
    }
    if (!samePlaceholders(placeholderSet(value), placeholderSet(known.get(key)))) {
      errors.push({ key, reason: 'placeholders' });
      continue;
    }
    clean[key] = value;
  }
  return { ok: errors.length === 0, errors, clean };
}

function writePath(root, dotted, value) {
  const parts = dotted.split('.');
  let node = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const next = node?.[parts[i]];
    if (!next || typeof next !== 'object') return;
    node = next;
  }
  const leaf = parts[parts.length - 1];
  if (node && typeof node[leaf] === 'string') node[leaf] = value;
}

/**
 * A new frozen copy of the storefront table for `lang`, with a dotted override map applied.
 * The shared table is not changed. A language without a table comes back as its fallback copy and the overrides are ignored.
 * @param {string} lang
 * @param {Record<string, unknown>} [overrides] Dotted key to text, as returned by get(lang).
 */
export function mergeStrings(lang, overrides) {
  const base = storefrontStrings(lang);
  const copy = structuredClone(base);
  if (STOREFRONT_LANGUAGES.includes(lang) && overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    const checked = validateOverrides(lang, overrides);
    for (const [key, value] of Object.entries(checked.clean)) writePath(copy, key, value);
  }
  return deepFreeze(copy);
}

function storeFile(dataPath) {
  return join(String(dataPath || ''), 'cms', 'storefront-strings.json');
}

/** A missing or unreadable file, and any entry the checker would refuse, counts as no override. */
function readStore(file) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const lang of STOREFRONT_LANGUAGES) {
    const block = raw[lang];
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    // Null prototype so a stored `__proto__` key is an own property, not a prototype assignment.
    const strings = Object.create(null);
    for (const [key, value] of Object.entries(block)) {
      if (typeof value === 'string') strings[key] = value;
    }
    const checked = validateOverrides(lang, strings);
    if (Object.keys(checked.clean).length) out[lang] = checked.clean;
  }
  return out;
}

/**
 * The overrides file for one site. set and reset return a promise; get returns the dotted map for that language.
 * Read-modify-write holds `<file>.lock` so two processes cannot drop each other's keys.
 * `beforeWrite`, when set, runs after the read and before the write, while that lock is held.
 * @param {{ dataPath?: string, lock?: object, lockWaitMs?: number, beforeWrite?: (() => void) | null }} [options]
 */
export function createOverridesStore({ dataPath, lock: lockOptions = {}, lockWaitMs = LOCK_WAIT_MS, beforeWrite = null } = {}) {
  const file = storeFile(dataPath);
  const lock = createFileLock(`${file}.lock`, { staleMs: LOCK_STALE_MS, ...lockOptions });

  function change(mutate) {
    let held;
    try {
      held = acquireWaiting(lock, { waitMs: lockWaitMs, stepMs: 5 });
    } catch {
      held = false;
    }
    if (!held) return { ok: false, errors: [{ key: '', reason: 'busy' }], clean: {} };
    try {
      const all = readStore(file);
      const result = mutate(all);
      if (typeof beforeWrite === 'function') beforeWrite();
      writeJsonAtomic(file, all);
      return result;
    } finally {
      lock.release();
    }
  }

  return {
    file,
    /** Saved replacements for `lang`, or an empty object. Never throws. */
    get(lang) {
      if (!STOREFRONT_LANGUAGES.includes(lang)) return {};
      return readStore(file)[lang] || {};
    },
    /** Merge a valid patch into the saved replacements. A patch with any error is not written. */
    async set(lang, patch) {
      const checked = validateOverrides(lang, patch);
      if (!checked.ok || Object.keys(checked.clean).length === 0) return checked;
      return change((all) => {
        all[lang] = { ...all[lang], ...checked.clean };
        return checked;
      });
    },
    /** Remove saved replacements so those sentences fall back to the base table. */
    async reset(lang, keys) {
      if (!STOREFRONT_LANGUAGES.includes(lang)) return refused(lang);
      if (!Array.isArray(keys)) return { ok: false, errors: [{ key: '', reason: 'type' }], clean: {} };
      return change((all) => {
        const current = { ...all[lang] };
        for (const key of keys) {
          if (typeof key !== 'string' || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          delete current[key];
        }
        if (Object.keys(current).length) all[lang] = current;
        else delete all[lang];
        return { ok: true, errors: [], clean: current };
      });
    },
  };
}
