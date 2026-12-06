/**
 * Product collections. A manual collection lists product ids. A smart collection keeps products
 * that match its rules. Membership of a manual collection is also every product whose collectionIds
 * contain that id. Products that are not active are ignored.
 */
import { isPublicProduct, nextHandle, slugifyHandle } from './catalog.js';

/** Rule fields and the operators each one allows. */
export const COLLECTION_FIELDS = Object.freeze({
    price: Object.freeze(['eq', 'neq', 'lt', 'lte', 'gt', 'gte']),
    stock: Object.freeze(['eq', 'neq', 'lt', 'lte', 'gt', 'gte']),
    title: Object.freeze(['eq', 'neq', 'contains']),
    tag: Object.freeze(['eq', 'neq', 'contains', 'in']),
    categoryId: Object.freeze(['eq', 'neq', 'in']),
    availability: Object.freeze(['eq', 'neq', 'in']),
    kind: Object.freeze(['eq', 'neq', 'in']),
});

const NUMBER_FIELDS = new Set(['price', 'stock']);
const LIST_FIELDS = new Set(['tag', 'categoryId']);

function idList(value) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(value) ? value : []) {
        const id = String(item ?? '').trim();
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        out.push(id);
        if (out.length >= 5000)
            break;
    }
    return out;
}

/**
 * Stored rules, with unknown conditions dropped. Saving goes through validateCollectionRules,
 * which rejects those instead of dropping them.
 * @param {unknown} raw
 */
export function normalizeRules(raw) {
    const match = raw && raw.match === 'any' ? 'any' : 'all';
    const conditions = [];
    for (const row of Array.isArray(raw?.conditions) ? raw.conditions : []) {
        const ops = COLLECTION_FIELDS[row?.field];
        if (!ops || !ops.includes(row?.op))
            continue;
        conditions.push({ field: row.field, op: row.op, value: row.value });
    }
    return { match, conditions };
}

function ruleValueOk(field, op, value) {
    if (op === 'in')
        return Array.isArray(value) && value.every((item) => item == null || ['string', 'number', 'boolean'].includes(typeof item));
    if (NUMBER_FIELDS.has(field)) {
        if (typeof value === 'number')
            return Number.isFinite(value);
        if (typeof value !== 'string' || value.trim() === '')
            return false;
        return Number.isFinite(Number(value.trim()));
    }
    return ['string', 'number', 'boolean'].includes(typeof value);
}

/**
 * Rules a collection may store. An empty condition list is valid and matches no products.
 * A field or operator outside the fixed lists is invalid_rule.
 * @param {unknown} raw
 * @returns {{ ok: true, rules: { match: 'all'|'any', conditions: object[] } } | { ok: false, status: number, code: string, error: string }}
 */
export function validateCollectionRules(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return { ok: false, status: 422, code: 'invalid_rule', error: 'Unknown field or operator' };
    if (raw.match !== 'all' && raw.match !== 'any')
        return { ok: false, status: 422, code: 'invalid_rule', error: 'Unknown field or operator' };
    if (!Array.isArray(raw.conditions))
        return { ok: false, status: 422, code: 'invalid_rule', error: 'Unknown field or operator' };
    if (raw.conditions.length > 40)
        return { ok: false, status: 422, code: 'invalid_rule', error: 'Unknown field or operator' };
    const conditions = [];
    for (const row of raw.conditions) {
        if (!row || typeof row !== 'object' || Array.isArray(row))
            return { ok: false, status: 422, code: 'invalid_rule', error: 'Unknown field or operator' };
        const ops = Object.hasOwn(COLLECTION_FIELDS, row.field) ? COLLECTION_FIELDS[row.field] : null;
        if (!ops || !ops.includes(row.op) || !ruleValueOk(row.field, row.op, row.value))
            return { ok: false, status: 422, code: 'invalid_rule', error: 'Unknown field or operator' };
        conditions.push({ field: row.field, op: row.op, value: row.value });
    }
    return { ok: true, rules: { match: raw.match, conditions } };
}

/**
 * One stored collection, or null when the row has no id.
 * @param {unknown} raw
 */
export function normalizeCollection(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const id = String(raw.id || '').trim();
    if (!id)
        return null;
    const createdAt = raw.createdAt || new Date().toISOString();
    const title = String(raw.title || '').trim();
    const kind = raw.kind === 'smart' ? 'smart' : 'manual';
    const handle = slugifyHandle(raw.handle) || slugifyHandle(title) || slugifyHandle(id) || 'collection';
    return {
        id,
        handle,
        title,
        kind,
        productIds: idList(raw.productIds),
        rules: normalizeRules(raw.rules),
        sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : 0,
        createdAt,
        updatedAt: raw.updatedAt || createdAt,
    };
}

/**
 * Handles and ids already used by other collections.
 * @param {object[]} collections
 * @param {string} [exceptId]
 */
export function takenCollectionSlugs(collections, exceptId = '') {
    const used = new Set();
    for (const row of Array.isArray(collections) ? collections : []) {
        if (!row || String(row.id || '') === String(exceptId || ''))
            continue;
        if (row.handle)
            used.add(String(row.handle));
        if (row.id)
            used.add(String(row.id));
    }
    return used;
}

/**
 * A collection handle. A taken slug gains -2, -3, and so on.
 * @param {unknown} text
 * @param {Set<string>} used
 */
export function collectionHandle(text, used) {
    return nextHandle(text, used);
}

/**
 * The collection with this id or handle, or null.
 * @param {object[]} collections
 * @param {unknown} idOrHandle
 */
export function findCollection(collections, idOrHandle) {
    const value = String(idOrHandle ?? '');
    if (!value)
        return null;
    const list = Array.isArray(collections) ? collections : [];
    return list.find((row) => row.id === value) || list.find((row) => row.handle === value) || null;
}

function asNumber(value) {
    if (typeof value === 'number')
        return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || value.trim() === '')
        return null;
    const number = Number(value.trim());
    return Number.isFinite(number) ? number : null;
}

function text(value) {
    return String(value ?? '').trim().toLowerCase();
}

function compareNumber(left, op, right) {
    if (left == null || right == null)
        return false;
    if (op === 'eq')
        return left === right;
    if (op === 'neq')
        return left !== right;
    if (op === 'lt')
        return left < right;
    if (op === 'lte')
        return left <= right;
    if (op === 'gt')
        return left > right;
    if (op === 'gte')
        return left >= right;
    return false;
}

function compareText(left, op, value) {
    const hay = text(left);
    if (op === 'eq')
        return hay === text(value);
    if (op === 'neq')
        return hay !== text(value);
    if (op === 'contains')
        return text(value) !== '' && hay.includes(text(value));
    if (op === 'in')
        return Array.isArray(value) && value.some((item) => text(item) === hay);
    return false;
}

function compareList(list, op, value) {
    const items = (Array.isArray(list) ? list : []).map((item) => text(item));
    if (op === 'eq')
        return items.includes(text(value));
    if (op === 'neq')
        return !items.includes(text(value));
    if (op === 'contains') {
        const needle = text(value);
        return needle !== '' && items.some((item) => item.includes(needle));
    }
    if (op === 'in') {
        if (!Array.isArray(value))
            return false;
        const wanted = new Set(value.map((item) => text(item)));
        return items.some((item) => wanted.has(item));
    }
    return false;
}

function productField(product, field) {
    if (field === 'price')
        return product.price;
    if (field === 'stock')
        return product.stockQty;
    if (field === 'title')
        return product.name;
    if (field === 'tag')
        return product.tags || [];
    if (field === 'categoryId')
        return product.categoryIds?.length ? product.categoryIds : (product.categoryId ? [product.categoryId] : []);
    if (field === 'availability')
        return product.availability || 'in_stock';
    if (field === 'kind')
        return product.kind || '';
    return undefined;
}

function matchesCondition(product, condition) {
    const value = productField(product, condition.field);
    if (NUMBER_FIELDS.has(condition.field))
        return compareNumber(asNumber(value), condition.op, asNumber(condition.value));
    if (LIST_FIELDS.has(condition.field))
        return compareList(value, condition.op, condition.value);
    return compareText(value, condition.op, condition.value);
}

/**
 * Active products that belong to the collection. An empty rule list matches none.
 * A manual collection keeps products named in productIds and products whose collectionIds
 * contain the collection id. Smart membership is computed and ignores collectionIds.
 * @param {object|null} collection
 * @param {object[]} products
 */
export function evaluateCollection(collection, products) {
    const active = (Array.isArray(products) ? products : []).filter((product) => isPublicProduct(product));
    if (!collection)
        return [];
    if (collection.kind !== 'smart') {
        const ids = new Set(collection.productIds || []);
        return active.filter((product) => ids.has(product.id) || (product.collectionIds || []).includes(collection.id));
    }
    const conditions = Array.isArray(collection.rules?.conditions) ? collection.rules.conditions : [];
    if (!conditions.length)
        return [];
    const match = collection.rules.match === 'any'
        ? (product) => conditions.some((condition) => matchesCondition(product, condition))
        : (product) => conditions.every((condition) => matchesCondition(product, condition));
    return active.filter(match);
}

/** Fields the public collection list returns. */
export function publicCollection(collection) {
    if (!collection)
        return null;
    return {
        id: collection.id,
        handle: collection.handle,
        title: collection.title,
        kind: collection.kind,
        sortOrder: collection.sortOrder,
    };
}
