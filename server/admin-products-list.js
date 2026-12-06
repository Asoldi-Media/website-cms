/**
 * Paged admin product list. One pass builds slim rows and facet counts.
 * Facet counts ignore their own filter. A garbage query value is ignored.
 */
import { fold } from './catalog.js';

const SORTS = new Set(['name', 'price', 'stock', 'updated', 'created']);
const STATUSES = new Set(['active', 'draft']);
const KINDS_IGNORED = new Set(['']);
const AVAILABILITY = new Set(['in_stock', 'preorder', 'coming_soon']);
const STOCKS = new Set(['in', 'low', 'out', 'untracked']);
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const DEFAULT_LOW = 3;

/** A query value: a string or finite number, or the first of those when Express repeats the parameter. */
function first(value) {
    if (typeof value === 'string')
        return value;
    if (typeof value === 'number' && Number.isFinite(value))
        return String(value);
    if (Array.isArray(value))
        return first(value[0]);
    return '';
}

function positivePage(value) {
    const number = Math.floor(Number(first(value)));
    if (!Number.isFinite(number) || number < 1)
        return 1;
    return Math.min(number, 1e6);
}

function pageLimit(value) {
    const number = Math.floor(Number(first(value)));
    if (!Number.isFinite(number) || number < 1)
        return DEFAULT_LIMIT;
    return Math.min(number, MAX_LIMIT);
}

function parseSort(value) {
    const text = first(value).trim();
    const desc = text.startsWith('-');
    const key = desc ? text.slice(1) : text;
    if (!SORTS.has(key))
        return { key: 'name', desc: false };
    return { key, desc };
}

function thresholdOf(product, fallback) {
    if (typeof product.lowStockAt === 'number' && Number.isFinite(product.lowStockAt))
        return product.lowStockAt;
    if (typeof fallback === 'number' && Number.isFinite(fallback))
        return fallback;
    return DEFAULT_LOW;
}

/** Enabled variants only. A product with none uses its own stockQty. Untracked when no quantity is numeric. */
function stockTotalOf(product) {
    const variants = Array.isArray(product.variants) ? product.variants.filter((variant) => variant && variant.enabled !== false) : [];
    if (!variants.length)
        return typeof product.stockQty === 'number' && Number.isFinite(product.stockQty) ? product.stockQty : null;
    let sum = 0;
    let any = false;
    for (const variant of variants) {
        if (typeof variant.stockQty === 'number' && Number.isFinite(variant.stockQty)) {
            sum += variant.stockQty;
            any = true;
        }
    }
    return any ? sum : null;
}

/**
 * `in` is tracked stock above the threshold, or untracked stock.
 * `out` is tracked stock of 0, or sold out. `low` is tracked stock from 1 through the threshold.
 * @param {number|null} total
 * @param {boolean} soldOut
 * @param {number} threshold
 */
function stockFlags(total, soldOut, threshold) {
    const tracked = typeof total === 'number';
    if (soldOut || (tracked && total <= 0))
        return { in: false, low: false, out: true, untracked: false, lowStock: false };
    if (!tracked)
        return { in: true, low: false, out: false, untracked: true, lowStock: false };
    if (total <= threshold)
        return { in: false, low: true, out: false, untracked: false, lowStock: true };
    return { in: true, low: false, out: false, untracked: false, lowStock: false };
}

function priceOf(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
        return Number(value);
    return null;
}

function cmpNull(left, right) {
    if (left == null && right == null)
        return 0;
    if (left == null)
        return 1;
    if (right == null)
        return -1;
    if (left < right)
        return -1;
    if (left > right)
        return 1;
    return 0;
}

function categoryIdsOf(product) {
    if (Array.isArray(product.categoryIds) && product.categoryIds.length)
        return product.categoryIds;
    return product.categoryId ? [product.categoryId] : [];
}

function prepare(product, lowStockAt, tokens) {
    const stockTotal = stockTotalOf(product);
    const flags = stockFlags(stockTotal, Boolean(product.soldOut), thresholdOf(product, lowStockAt));
    const categoryIds = categoryIdsOf(product);
    const enabled = Array.isArray(product.variants) ? product.variants.filter((variant) => variant && variant.enabled !== false) : [];
    let hay = '';
    if (tokens.length) {
        const skus = Array.isArray(product.variants) ? product.variants.map((variant) => variant?.sku || '') : [];
        hay = fold([
            product.name, product.subtitle, product.sku, product.brand, product.handle,
            ...(product.tags || []),
            ...skus,
        ].join(' '));
    }
    return {
        product,
        stockTotal,
        flags,
        categoryIds,
        variantCount: enabled.length,
        hay,
        price: priceOf(product.price),
    };
}

function rowOf(entry) {
    const product = entry.product;
    return {
        id: product.id,
        handle: product.handle,
        name: product.name,
        sku: product.sku,
        status: product.status,
        productType: product.productType,
        availability: product.availability,
        imageUrl: product.imageUrl,
        price: product.price,
        comparePrice: product.comparePrice,
        contactInsteadOfPrice: Boolean(product.contactInsteadOfPrice),
        categoryIds: entry.categoryIds,
        stockTotal: entry.stockTotal,
        lowStock: entry.flags.lowStock,
        variantCount: entry.variantCount,
        updatedAt: product.updatedAt,
    };
}

/**
 * Filter, sort and page the admin product list.
 * @param {object[]} products normalized products
 * @param {object[]} categories
 * @param {object} [query]
 * @param {{lowStockAt?: number}} [options]
 */
export function listAdminProducts(products, categories, query = {}, { lowStockAt } = {}) {
    const list = Array.isArray(products) ? products.filter((product) => product && typeof product === 'object') : [];
    const cats = Array.isArray(categories) ? categories : [];
    const tokens = fold(first(query.q)).split(/\s+/).filter(Boolean);
    const status = STATUSES.has(first(query.status)) ? first(query.status) : '';
    const kind = first(query.kind);
    const kindOn = !KINDS_IGNORED.has(kind);
    const category = first(query.category);
    const collection = first(query.collection);
    const availability = AVAILABILITY.has(first(query.availability)) ? first(query.availability) : '';
    const stock = STOCKS.has(first(query.stock)) ? first(query.stock) : '';
    const sort = parseSort(query.sort);
    const page = positivePage(query.page);
    const limit = pageLimit(query.limit);
    const rows = list.map((product) => prepare(product, lowStockAt, tokens));
    const statusCounts = { active: 0, draft: 0 };
    const availabilityCounts = { in_stock: 0, preorder: 0, coming_soon: 0 };
    const stockCounts = { in: 0, low: 0, out: 0, untracked: 0 };
    const categoryCounts = new Map();
    const matched = [];
    for (const row of rows) {
        const product = row.product;
        const okQ = !tokens.length || tokens.every((token) => row.hay.includes(token));
        const okStatus = !status || product.status === status;
        const okKind = !kindOn || product.productType === kind;
        const okCategory = !category || row.categoryIds.includes(category) || product.categoryId === category;
        const okCollection = !collection || (product.collectionIds || []).includes(collection);
        const okAvailability = !availability || product.availability === availability;
        const okStock = !stock || row.flags[stock];
        if (okQ && okKind && okCategory && okCollection && okAvailability && okStock) {
            if (product.status === 'active' || product.status === 'draft')
                statusCounts[product.status] += 1;
        }
        if (okQ && okStatus && okKind && okCategory && okCollection && okStock) {
            if (AVAILABILITY.has(product.availability))
                availabilityCounts[product.availability] += 1;
        }
        if (okQ && okStatus && okKind && okCategory && okCollection && okAvailability) {
            if (row.flags.in)
                stockCounts.in += 1;
            if (row.flags.low)
                stockCounts.low += 1;
            if (row.flags.out)
                stockCounts.out += 1;
            if (row.flags.untracked)
                stockCounts.untracked += 1;
        }
        if (okQ && okStatus && okKind && okCollection && okAvailability && okStock) {
            for (const id of row.categoryIds)
                categoryCounts.set(id, (categoryCounts.get(id) || 0) + 1);
        }
        if (okQ && okStatus && okKind && okCategory && okCollection && okAvailability && okStock)
            matched.push(row);
    }
    matched.sort((a, b) => {
        let diff;
        if (sort.key === 'name')
            diff = String(a.product.name).localeCompare(String(b.product.name));
        else if (sort.key === 'price')
            diff = cmpNull(a.price, b.price);
        else if (sort.key === 'stock')
            diff = cmpNull(a.stockTotal, b.stockTotal);
        else if (sort.key === 'updated')
            diff = String(a.product.updatedAt || '').localeCompare(String(b.product.updatedAt || ''));
        else
            diff = String(a.product.createdAt || '').localeCompare(String(b.product.createdAt || ''));
        if (sort.desc && diff)
            diff = -diff;
        if (diff)
            return diff;
        return String(a.product.id).localeCompare(String(b.product.id));
    });
    const start = (page - 1) * limit;
    return {
        page,
        limit,
        total: matched.length,
        pages: matched.length ? Math.ceil(matched.length / limit) : 0,
        items: matched.slice(start, start + limit).map(rowOf),
        facets: {
            status: statusCounts,
            availability: availabilityCounts,
            stock: stockCounts,
            categories: cats.filter((cat) => categoryCounts.get(cat.id) > 0).map((cat) => ({ id: cat.id, name: cat.name, count: categoryCounts.get(cat.id) })),
        },
    };
}
