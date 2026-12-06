/**
 * Variant combinations for the product editor.
 * comboKey matches the server: sorted name=value pairs joined by |.
 * An option with no values is left out of the product (a row the seller just added).
 */

const CAP = 100;

/** Stable combination id. Same text as the server's variant key. */
export function comboKey(optionValues) {
  const values = optionValues && typeof optionValues === 'object' && !Array.isArray(optionValues) ? optionValues : {};
  return Object.keys(values).sort().map((key) => `${key}=${values[key]}`).join('|');
}

function readName(option) {
  return option?.name == null ? '' : String(option.name);
}

/** Options that actually contribute values. Empty rows are not part of the product yet. */
function activeOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => Array.isArray(option?.values) && option.values.length > 0)
    .map((option) => ({ name: readName(option), values: option.values }));
}

/**
 * Every combination, and whether the full product is above the cap.
 * @param {object[]} options
 * @returns {{ combos: object[], capped: boolean }}
 */
export function combinationInfo(options) {
  const active = activeOptions(options);
  if (!active.length) return { combos: [], capped: false };
  let count = 1;
  let capped = false;
  for (const option of active) {
    const n = option.values.length;
    if (count > CAP || n > Math.floor(CAP / count)) {
      capped = true;
      break;
    }
    count *= n;
  }
  if (count > CAP) capped = true;
  const combos = [];
  const current = [];
  const walk = (depth) => {
    if (combos.length >= CAP) return;
    if (depth === active.length) {
      const optionValues = {};
      for (let i = 0; i < active.length; i += 1) optionValues[active[i].name] = current[i];
      combos.push(optionValues);
      return;
    }
    for (const value of active[depth].values) {
      current[depth] = value;
      walk(depth + 1);
      if (combos.length >= CAP) return;
    }
  };
  walk(0);
  return { combos, capped };
}

/** Every combination of the option values (empty when no option has values). At most 100. */
export function combinations(options) {
  return combinationInfo(options).combos;
}

function maxIdNumber(variants) {
  let max = 0;
  for (const variant of variants || []) {
    const parts = String(variant?.id ?? '').match(/\d+/g);
    if (!parts) continue;
    for (const part of parts) {
      const n = Number(part);
      if (n > max) max = n;
    }
  }
  return max;
}

function blankVariant(id, optionValues) {
  return {
    id,
    optionValues: { ...optionValues },
    sku: '',
    barcode: '',
    price: '',
    salePrice: '',
    stockQty: '',
    weightGrams: '',
    imageUrl: '',
    enabled: true,
  };
}

/**
 * Variant rows for these options. A still-valid existing row is returned as the same object.
 * New rows get a fresh id (v plus a number). Rows whose combination disappeared are dropped.
 * @param {object[]} options
 * @param {object[]} existing
 */
export function syncVariants(options, existing) {
  const source = Array.isArray(existing) ? existing : [];
  const byKey = new Map();
  for (const variant of source) {
    if (!variant || typeof variant !== 'object') continue;
    const key = comboKey(variant.optionValues);
    if (!byKey.has(key)) byKey.set(key, variant);
  }
  let n = maxIdNumber(source);
  const used = new Set();
  return combinationInfo(options).combos.map((optionValues) => {
    const key = comboKey(optionValues);
    if (!used.has(key)) {
      used.add(key);
      const found = byKey.get(key);
      if (found) return found;
    }
    n += 1;
    return blankVariant(`v${n}`, optionValues);
  });
}

/**
 * Rename one value of one option. Matching rows keep every field, including stock.
 * @returns {{ options: object[], variants: object[] }}
 */
export function renameValue(options, variants, optionName, from, to) {
  const nextOptions = (Array.isArray(options) ? options : []).map((option) => {
    if (readName(option) !== optionName || !Array.isArray(option.values) || !option.values.includes(from)) return option;
    return { ...option, values: option.values.map((value) => (value === from ? to : value)) };
  });
  const nextVariants = (Array.isArray(variants) ? variants : []).map((variant) => {
    if (variant?.optionValues?.[optionName] !== from) return variant;
    return { ...variant, optionValues: { ...variant.optionValues, [optionName]: to } };
  });
  return { options: nextOptions, variants: nextVariants };
}

/**
 * Rename an option. Rows that used the old name keep every field, including stock.
 * @returns {{ options: object[], variants: object[] }}
 */
export function renameOption(options, variants, from, to) {
  const nextOptions = (Array.isArray(options) ? options : []).map((option) => (
    readName(option) === from ? { ...option, name: to } : option
  ));
  const nextVariants = (Array.isArray(variants) ? variants : []).map((variant) => {
    const current = variant?.optionValues;
    if (!current || !Object.prototype.hasOwnProperty.call(current, from)) return variant;
    const optionValues = {};
    for (const key of Object.keys(current)) optionValues[key === from ? to : key] = current[key];
    return { ...variant, optionValues };
  });
  return { options: nextOptions, variants: nextVariants };
}

/** Copy of the list where only the row with this id is a new object. */
export function updateVariant(variants, id, patch) {
  return (Array.isArray(variants) ? variants : []).map((variant) => (
    variant?.id === id ? { ...variant, ...patch } : variant
  ));
}

function norm(value) {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * Option problems. Codes: dup-option, dup-value, empty-name, empty-value, too-many-options.
 * Duplicate values compare trimmed, case-insensitive ("Red" and " red ").
 * @returns {{ code: string, optionIndex: number, valueIndex?: number }[]}
 */
export function validateOptions(options) {
  const list = Array.isArray(options) ? options : [];
  const issues = [];
  if (list.length > 3) issues.push({ code: 'too-many-options', optionIndex: 3 });
  const seenNames = new Set();
  list.forEach((option, optionIndex) => {
    const name = readName(option);
    if (!name.trim()) issues.push({ code: 'empty-name', optionIndex });
    else {
      const key = norm(name);
      if (seenNames.has(key)) issues.push({ code: 'dup-option', optionIndex });
      else seenNames.add(key);
    }
    const values = Array.isArray(option?.values) ? option.values : [];
    const seenValues = new Set();
    values.forEach((value, valueIndex) => {
      const text = value == null ? '' : String(value);
      if (!text.trim()) {
        issues.push({ code: 'empty-value', optionIndex, valueIndex });
        return;
      }
      const key = norm(text);
      if (seenValues.has(key)) issues.push({ code: 'dup-value', optionIndex, valueIndex });
      else seenValues.add(key);
    });
  });
  return issues;
}

function firstDuplicateKey(items, keyOf) {
  const seen = new Set();
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return '';
}

/** First repeated combination key in the rows, else in the generated product, else ''. */
export function findDuplicate(options, variants) {
  const fromRows = firstDuplicateKey(Array.isArray(variants) ? variants : [], (variant) => comboKey(variant?.optionValues));
  if (fromRows) return fromRows;
  return firstDuplicateKey(combinationInfo(options).combos, (optionValues) => comboKey(optionValues));
}

/** `{ [id]: stockQty }` for before/after comparisons. */
export function stockSnapshot(variants) {
  const out = {};
  for (const variant of Array.isArray(variants) ? variants : []) out[variant.id] = variant.stockQty;
  return out;
}

/** Sum of enabled numeric stock, or null when no row has a number. */
export function totalStock(variants) {
  let sum = 0;
  let any = false;
  for (const variant of Array.isArray(variants) ? variants : []) {
    if (variant?.enabled === false) continue;
    if (typeof variant?.stockQty === 'number' && Number.isFinite(variant.stockQty)) {
      sum += variant.stockQty;
      any = true;
    }
  }
  return any ? sum : null;
}

/** Set one field on the listed ids. Every other row is the same object. */
export function bulkSet(variants, ids, field, value) {
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  return (Array.isArray(variants) ? variants : []).map((variant) => (
    wanted.has(variant?.id) ? { ...variant, [field]: value } : variant
  ));
}
