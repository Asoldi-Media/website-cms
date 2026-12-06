/**
 * Product list query: hash state, the GET /admin/products string, facet chips and the legacy switch.
 * Pure aside from the legacy flag, which reads localStorage inside try/catch.
 */

const SORTS = new Set(['name', 'price', 'stock', 'updated', 'created']);
const STATUSES = new Set(['active', 'draft']);
const AVAILABILITY = new Set(['in_stock', 'preorder', 'coming_soon']);
const STOCKS = new Set(['in', 'low', 'out', 'untracked']);
const LEGACY_KEY = 'cms.products.legacy';

function text(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function pageOf(value) {
  const number = Math.floor(Number(text(value)));
  if (!Number.isFinite(number) || number < 1) return 1;
  return Math.min(number, 1e6);
}

function limitOf(value) {
  if (value === undefined || value === null || value === '') return 25;
  const number = Math.floor(Number(text(value)));
  if (!Number.isFinite(number) || number < 1) return 25;
  return Math.min(number, 100);
}

/**
 * Hash query (plain strings) -> list state. Defaults: page 1, limit 25, sort name. Garbage is dropped.
 * A sort of `-price` means price descending.
 * @param {object} [query]
 */
export function stateFromQuery(query = {}) {
  const src = query && typeof query === 'object' ? query : {};
  let sort = text(src.sort);
  let dir = src.dir === 'desc' ? 'desc' : 'asc';
  if (sort.startsWith('-')) {
    dir = 'desc';
    sort = sort.slice(1);
  }
  if (!sort) sort = 'name';
  else if (!SORTS.has(sort)) {
    sort = 'name';
    dir = 'asc';
  }
  return {
    q: text(src.q),
    status: STATUSES.has(src.status) ? src.status : '',
    availability: AVAILABILITY.has(src.availability) ? src.availability : '',
    stock: STOCKS.has(src.stock) ? src.stock : '',
    category: text(src.category),
    collection: text(src.collection),
    sort,
    dir,
    page: pageOf(src.page),
    limit: limitOf(src.limit),
  };
}

/**
 * List state -> hash query. Only values that differ from the defaults, so a clean list stays a clean URL.
 * @param {object} [state]
 */
export function queryFromState(state = {}) {
  const next = stateFromQuery(state);
  const out = {};
  if (next.q) out.q = next.q;
  if (next.status) out.status = next.status;
  if (next.availability) out.availability = next.availability;
  if (next.stock) out.stock = next.stock;
  if (next.category) out.category = next.category;
  if (next.collection) out.collection = next.collection;
  if (next.sort !== 'name') out.sort = next.sort;
  if (next.dir === 'desc') out.dir = 'desc';
  if (next.page !== 1) out.page = String(next.page);
  if (next.limit !== 25) out.limit = String(next.limit);
  return out;
}

/**
 * List state -> query string for GET /admin/products. Empty values are left out.
 * Descending sort is `-name` (a leading minus on the field).
 * @param {object} [state]
 */
export function listQuery(state = {}) {
  const next = stateFromQuery(state);
  const params = new URLSearchParams();
  if (next.q) params.set('q', next.q);
  if (next.status) params.set('status', next.status);
  if (next.availability) params.set('availability', next.availability);
  if (next.stock) params.set('stock', next.stock);
  if (next.category) params.set('category', next.category);
  if (next.collection) params.set('collection', next.collection);
  params.set('sort', next.dir === 'desc' ? `-${next.sort}` : next.sort);
  params.set('page', String(next.page));
  params.set('limit', String(next.limit));
  return params.toString();
}

function counted(counts, names) {
  if (!names || typeof names !== 'object') return [];
  const bag = counts && typeof counts === 'object' ? counts : {};
  return Object.keys(names).map((id) => ({
    id,
    label: names[id],
    count: Number.isFinite(Number(bag[id])) ? Number(bag[id]) : 0,
  }));
}

/**
 * API facets -> FilterChips chips `{id, label, count}` for status, availability, stock and categories.
 * @param {object} [facets]
 * @param {{status?: object, availability?: object, stock?: object}} [labels] id -> label for the enum groups
 */
export function chipsFromFacets(facets = {}, labels = {}) {
  const src = facets && typeof facets === 'object' ? facets : {};
  const categories = Array.isArray(src.categories) ? src.categories : [];
  return {
    status: counted(src.status, labels.status),
    availability: counted(src.availability, labels.availability),
    stock: counted(src.stock, labels.stock),
    categories: categories.filter((cat) => cat && cat.id != null && String(cat.id) !== '').map((cat) => ({
      id: String(cat.id),
      label: cat.name == null || cat.name === '' ? String(cat.id) : String(cat.name),
      count: Number.isFinite(Number(cat.count)) ? Number(cat.count) : 0,
    })),
  };
}

/**
 * 'legacy' when the operator forced the previous form, or the new page failed; otherwise 'v2'.
 * @param {{forced?: boolean, failed?: boolean}} [choice]
 */
export function viewChoice({ forced = false, failed = false } = {}) {
  return forced || failed ? 'legacy' : 'v2';
}

/** True when the hash says legacy=1 or this browser stored cms.products.legacy = 1. Never throws. */
export function legacyForced(query) {
  if (query && String(query.legacy) === '1') return true;
  try {
    return globalThis.localStorage?.getItem(LEGACY_KEY) === '1';
  }
  catch {
    return false;
  }
}
