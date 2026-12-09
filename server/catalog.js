/** Product and category fields shared by the store and GET /api/cms/catalog. */
import { esc, htmlToText, safeUrl, sanitizeRich } from './sanitize.js';
import { descriptionText, isDescriptionMarkup } from './description.js';
import { publicValues } from './field-types.js';
import { parseMajor } from './shop/money.js';
import { normalizeCommerceFields, productVariants, publicCommerce, variantPricing } from './shop/product.js';
import { planIncludedItems } from './view-models/plans.js';
export const CATALOG_TYPES = ['menu', 'tiers', 'normal'];
export const DEFAULT_FEATURES = {
    users: true,
    analytics: false,
    ecommerce: false,
    blog: false,
    socialSync: false,
    emailMarketing: false,
    general: false,
};
/** Hub feature flags with missing keys set to false. */
export function normalizeFeatures(features) {
    return {
        users: features?.users !== false,
        analytics: !!features?.analytics,
        ecommerce: !!features?.ecommerce,
        blog: !!features?.blog,
        socialSync: !!features?.socialSync,
        emailMarketing: !!features?.emailMarketing,
        general: !!features?.general,
    };
}
/** menu, tiers, or normal. Anything else becomes normal. */
export function normalizeCatalogType(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'meny')
        return 'menu';
    if (raw === 'menu' || raw === 'tiers' || raw === 'normal')
        return raw;
    return null;
}
/** Catalog type for a new product. Falls back to normal. */
export function resolveCatalogType(value) {
    return normalizeCatalogType(value) || 'normal';
}
/** menu, tiers, or normal, using fallback when the value is empty. */
export function normalizeProductType(value, fallback = 'normal') {
    return normalizeCatalogType(value) || resolveCatalogType(fallback);
}
/** Keep a display string; parse a numeric price when it is a plain number. */
export function normalizePrice(price) {
    if (price == null || price === '')
        return 0;
    if (typeof price === 'number' && Number.isFinite(price))
        return price;
    const asString = String(price).trim();
    if (!asString)
        return 0;
    const normalizedNumeric = asString.replace(',', '.');
    if (/^-?\d+(\.\d+)?$/.test(normalizedNumeric)) {
        const numeric = Number(normalizedNumeric);
        if (Number.isFinite(numeric))
            return numeric;
    }
    return asString;
}
/** Trim a string or string array into a list. */
export function normalizeStringList(value) {
    if (Array.isArray(value)) {
        return value.map((item) => String(item || '').trim()).filter(Boolean);
    }
    if (typeof value === 'string') {
        return value
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean);
    }
    return [];
}
/** Included-line list for tier products. */
export function normalizeBullets(value) {
    return normalizeStringList(value);
}
/** Extra choice rows on a product. Drops empty labels. */
export function normalizeExtraOptions(value) {
    if (!Array.isArray(value))
        return [];
    return value
        .map((item) => {
        if (typeof item === 'string') {
            const name = item.trim();
            return name ? { name, price: '' } : null;
        }
        if (!item || typeof item !== 'object')
            return null;
        const name = String(item.name || '').trim();
        if (!name)
            return null;
        return { name, price: item.price == null || item.price === '' ? '' : String(item.price).trim() };
    })
        .filter(Boolean);
}
/** Non-negative integer stock, or null when unset. */
export function normalizeStockQty(value) {
    if (value == null || value === '')
        return '';
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0)
        return '';
    return numeric;
}

/** Stored product status. Anything else is stored as active. */
export const PRODUCT_STATUSES = Object.freeze(['active', 'draft']);
/** Whether a product can be bought now, preordered, or is not for sale yet. */
export const AVAILABILITY = Object.freeze(['in_stock', 'preorder', 'coming_soon']);
/** Caps applied while a product is normalized. */
export const PRODUCT_LIMITS = Object.freeze({
    handle: 80,
    handleHistory: 10,
    images: 20,
    alt: 300,
    categoryIds: 20,
    collectionIds: 50,
    tags: 30,
    tagLength: 40,
    refs: 20,
    customKeys: 30,
    customKey: 40,
    customString: 2000,
    customList: 50,
    seoTitle: 70,
    seoDescription: 320,
    priceLabel: 200,
    badge: 40,
    featureText: 200,
    features: 30,
    modifierGroups: 20,
    modifierOptions: 50,
    modifierId: 60,
    modifierName: 80,
    modifierBound: 50,
    languages: 10,
    translationText: 200,
});

const HANDLE_LETTERS = { æ: 'ae', ø: 'o', å: 'a', ä: 'a', ö: 'o', ü: 'u', ß: 'ss' };
const PLAN_DEFAULTS = { interval: '', highlight: false, badge: '', features: [], ctaMode: 'contact', ctaUrl: '' };
const richCache = new Map();

/**
 * Text from a request value. A string, finite number or boolean is converted. Anything else is empty,
 * so an object (a nested query or a JSON value whose toString was replaced) cannot throw.
 * @param {unknown} value
 */
export function inputText(value) {
    if (typeof value === 'string')
        return value;
    if (typeof value === 'number' && Number.isFinite(value))
        return String(value);
    if (typeof value === 'boolean')
        return String(value);
    return '';
}

/** A query value: a string, or the first string of a repeated parameter. Nested values are absent. */
function queryValue(value) {
    if (typeof value === 'string')
        return value;
    if (Array.isArray(value) && typeof value[0] === 'string')
        return value[0];
    return '';
}

/**
 * A URL-safe handle: lowercase, Scandinavian letters folded, at most 80 characters.
 * @param {unknown} text
 */
export function slugifyHandle(text) {
    let value = inputText(text).toLowerCase().replace(/[æøåäöüß]/g, (ch) => HANDLE_LETTERS[ch]);
    value = value.normalize('NFKD').replace(/\p{M}/gu, '');
    value = value.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (value.length > PRODUCT_LIMITS.handle)
        value = value.slice(0, PRODUCT_LIMITS.handle).replace(/-+$/g, '');
    return value;
}

/**
 * Sanitized product description. Markup goes through the shared rich-text sanitizer; plain text is kept as typed.
 * Results of the sanitizer are memoized (up to 10000 descriptions) because products are normalized on every read.
 * @param {unknown} value
 */
export function sanitizeDescription(value) {
    const text = inputText(value);
    if (!text || !isDescriptionMarkup(text))
        return text;
    return dropLooseImages(memoRich(text));
}

/** Drop description images whose address is not http(s) or a single-slash path. The sanitizer quotes attributes. */
function dropLooseImages(html) {
    return html.replace(/<img\b[^>]*>/gi, (tag) => {
        const src = /\ssrc="([^"]*)"/i.exec(tag);
        if (!src)
            return '';
        const url = src[1].replace(/&amp;/g, '&');
        if (/^https?:\/\//i.test(url))
            return tag;
        if (url.startsWith('/') && !url.startsWith('//'))
            return tag;
        return '';
    });
}

/** sanitizeRich with a bounded cache (cleared when full): the same descriptions are cleaned on every read. */
function memoRich(text) {
    const hit = richCache.get(text);
    if (hit !== undefined)
        return hit;
    if (richCache.size >= 10000)
        richCache.clear();
    const cleaned = sanitizeRich(text);
    richCache.set(text, cleaned);
    return cleaned;
}

/**
 * Description as HTML a page can insert: sanitized markup, or plain text escaped into paragraphs.
 * Plain text is escaped here. The shared rich-text helper would treat `<M>` as a tag and strip it.
 * @param {unknown} value
 */
export function descriptionHtml(value) {
    const text = inputText(value).trim();
    if (!text)
        return '';
    if (isDescriptionMarkup(text))
        return sanitizeDescription(text);
    return text
        .split(/\r?\n\s*\r?\n/)
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => `<p>${esc(part).replace(/\r?\n/g, '<br>')}</p>`)
        .join('');
}

/**
 * The price in display text (a marked amount, otherwise a number that is not a count), and a month or year when the text names one.
 * @param {unknown} text
 * @returns {{price: number|null, interval: ''|'month'|'year'}}
 */
export function parseDisplayPrice(text) {
    const raw = inputText(text).slice(0, PRODUCT_LIMITS.priceLabel);
    const pattern = /(\d{1,3}(?:(?:[ \u00a0\u202f]|\.(?=\d{3}(?!\d))|,(?=\d{3}(?!\d)))\d{3})+|\d+)(?:([.,])(\d{1,2}))?/g;
    const found = [];
    for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
        const digits = match[1].replace(/[ \u00a0\u202f.,]/g, '');
        const price = Number(match[3] ? `${digits}.${match[3]}` : digits);
        if (!Number.isFinite(price))
            continue;
        found.push({ price, before: raw.slice(0, match.index), after: raw.slice(match.index + match[0].length) });
    }
    if (!found.length)
        return { price: null, interval: '' };
    const chosen = found.find((row) => moneyMark(row.before, row.after))
        || found.find((row) => !countAfter(row.after))
        || found[0];
    return { price: chosen.price, interval: displayInterval(raw) };
}

const COUNT_AFTER = /^\s*(?:måneder|måned|maaned|months|month|mnd|mån|uker|uke|weeks|week|dager|dag|days|day|timer|time|hours|hour|minutter|minutt|minutes|år|aar|years|year|personer|pers|ganger|gang|stk|min|md|t|x)(?![a-zæøåäöü])/i;

function moneyMark(before, after) {
    if (/^(?:,-|\.-|:-)/.test(after))
        return true;
    if (/^\s*(?:kr|nok|€|\$)(?![a-zæøåäöü])/i.test(after))
        return true;
    if (after.startsWith('/'))
        return true;
    return /(?:^|[^a-z0-9æøåäöü])(?:kr|nok|€|\$|fra|from)\.?\s*$/i.test(before);
}

function countAfter(after) {
    return COUNT_AFTER.test(after);
}

function displayInterval(text) {
    const month = /(?:^|[^a-zæøåäöü])(?:månedlig|maanedlig|monthly|måned|maaned|month|mnd|mån|mo|md)(?![a-z])/i;
    const year = /(?:^|[^a-zæøåäöü])(?:årlig|aarlig|yearly|annual|year|år|aar|yr)(?![a-z])/i;
    if (month.test(text))
        return 'month';
    if (year.test(text))
        return 'year';
    return '';
}

/**
 * A tiers product whose price is display text becomes a number, the original label, and a contact plan.
 * Every other product is returned as given.
 * @param {object} product
 */
export function upgradeLegacyProduct(product) {
    if (!product || product.productType !== 'tiers' || typeof product.price !== 'string' || !String(product.price).trim() || product.priceLabel)
        return product;
    const priceLabel = String(product.price).trim();
    const parsed = parseDisplayPrice(priceLabel);
    return {
        ...product,
        priceLabel,
        price: parsed.price == null ? 0 : parsed.price,
        plan: { ...PLAN_DEFAULTS, ...(product.plan || {}), interval: parsed.interval, ctaMode: 'contact' },
    };
}

/**
 * The next handle that is not in `used`. A taken handle gains -2, -3, and so on.
 * @param {unknown} text
 * @param {Set<string>} used
 */
export function nextHandle(text, used) {
    const base = slugifyHandle(text) || 'product';
    if (!used.has(base))
        return base;
    for (let n = 2; ; n += 1) {
        const suffix = `-${n}`;
        const stem = base.slice(0, PRODUCT_LIMITS.handle - suffix.length).replace(/-+$/g, '') || 'p';
        const candidate = `${stem}${suffix}`;
        if (!used.has(candidate))
            return candidate;
    }
}

/**
 * Fills a missing handle from the product name, in list order, without colliding with a handle already in use.
 * @param {object[]} products
 */
export function assignHandles(products) {
    const list = Array.isArray(products) ? products : [];
    const used = new Set();
    for (const product of list) {
        if (product?.handle)
            used.add(product.handle);
        if (product?.id)
            used.add(product.id);
    }
    return list.map((product) => {
        if (!product || product.handle)
            return product;
        const handle = nextHandle(product.name, used);
        used.add(handle);
        return { ...product, handle };
    });
}

/**
 * Drops related, upsell and cross-sell ids that are not products in the list.
 * @param {object[]} products
 */
export function pruneProductRefs(products) {
    const list = Array.isArray(products) ? products : [];
    const ids = new Set(list.map((product) => product?.id).filter(Boolean));
    const keep = (refs, self) => (Array.isArray(refs) ? refs.filter((id) => id !== self && ids.has(id)) : []);
    return list.map((product) => {
        if (!product)
            return product;
        const relatedIds = keep(product.relatedIds, product.id);
        const upsellIds = keep(product.upsellIds, product.id);
        const crossSellIds = keep(product.crossSellIds, product.id);
        if (sameList(relatedIds, product.relatedIds) && sameList(upsellIds, product.upsellIds) && sameList(crossSellIds, product.crossSellIds))
            return product;
        return { ...product, relatedIds, upsellIds, crossSellIds };
    });
}

function sameList(next, prev) {
    const left = Array.isArray(prev) ? prev : [];
    return next.length === left.length && next.every((id, index) => id === left[index]);
}

/**
 * Why a raw admin body cannot be saved, or null when the limits and enums hold.
 * @param {object} body
 * @returns {{message: string, field: string}|null}
 */
export function validateProductInput(body) {
    if (!body || typeof body !== 'object')
        return null;
    if (Array.isArray(body.images) && body.images.length > PRODUCT_LIMITS.images)
        return { message: `At most ${PRODUCT_LIMITS.images} images`, field: 'images' };
    const tags = Array.isArray(body.tags) ? body.tags : (typeof body.tags === 'string' ? body.tags.split(',') : null);
    if (tags && tags.filter((tag) => inputText(tag).trim()).length > PRODUCT_LIMITS.tags)
        return { message: `At most ${PRODUCT_LIMITS.tags} tags`, field: 'tags' };
    if (body.seo && typeof body.seo === 'object' && !Array.isArray(body.seo)) {
        if (inputText(body.seo.title).length > PRODUCT_LIMITS.seoTitle)
            return { message: `SEO title is at most ${PRODUCT_LIMITS.seoTitle} characters`, field: 'seo.title' };
        if (inputText(body.seo.description).length > PRODUCT_LIMITS.seoDescription)
            return { message: `SEO description is at most ${PRODUCT_LIMITS.seoDescription} characters`, field: 'seo.description' };
    }
    if (body.status !== undefined && !PRODUCT_STATUSES.includes(body.status))
        return { message: 'Invalid status', field: 'status' };
    if (body.availability !== undefined && !AVAILABILITY.includes(body.availability))
        return { message: 'Invalid availability', field: 'availability' };
    return null;
}

/** True when the storefront may show the product. */
export function isPublicProduct(product) {
    return product?.status === 'active';
}

/**
 * An active product by handle, then by id, then by an old handle. First in list order.
 * @param {object[]} products
 * @param {unknown} handleOrId
 */
export function findPublicProduct(products, handleOrId) {
    const value = String(handleOrId ?? '');
    const active = (Array.isArray(products) ? products : []).filter(isPublicProduct);
    return active.find((product) => product.handle === value)
        || active.find((product) => product.id === value)
        || active.find((product) => Array.isArray(product.handleHistory) && product.handleHistory.includes(value))
        || null;
}

/**
 * Filter, sort and page an already-active product list. Facet counts ignore their own filter.
 * @param {object[]} products
 * @param {object[]} categories
 * @param {object} [query]
 */
export function queryCatalog(products, categories, query = {}) {
    const list = Array.isArray(products) ? products : [];
    const cats = Array.isArray(categories) ? categories : [];
    const sortValue = queryValue(query.sort);
    const sort = ['manual', 'price-asc', 'price-desc', 'newest', 'best'].includes(sortValue) ? sortValue : 'manual';
    const pageNumber = Math.floor(Number(queryValue(query.page)));
    const page = Number.isFinite(pageNumber) && pageNumber >= 1 ? Math.min(pageNumber, 1e6) : 1;
    let limit = Math.floor(Number(queryValue(query.limit)));
    if (!limit || limit < 1)
        limit = 24;
    if (limit > 100)
        limit = 100;
    const tokens = fold(queryValue(query.q)).split(/\s+/).filter(Boolean);
    const category = queryValue(query.category);
    const collection = queryValue(query.collection);
    const tag = queryValue(query.tag).trim().toLowerCase();
    const names = new Map(cats.map((row) => [String(row.id), row.name]));
    const hay = (product) => fold([
        product.name, product.subtitle, product.sku, product.brand, product.handle,
        ...(product.tags || []),
        ...(product.categoryIds || []).map((id) => names.get(String(id)) || ''),
        descriptionText(product.description),
    ].join(' '));
    const hit = (product, skip) => {
        if (skip !== 'category' && category && product.categoryId !== category && !(product.categoryIds || []).includes(category))
            return false;
        if (skip !== 'collection' && collection && !(product.collectionIds || []).includes(collection))
            return false;
        if (skip !== 'tag' && tag && !(product.tags || []).includes(tag))
            return false;
        if (skip !== 'q' && tokens.length) {
            const text = hay(product);
            if (!tokens.every((token) => text.includes(token)))
                return false;
        }
        return true;
    };
    const matched = list.filter((product) => hit(product));
    const items = sortProducts(matched, sort).slice((page - 1) * limit, page * limit);
    const categoryCounts = new Map();
    for (const product of list.filter((product) => hit(product, 'category'))) {
        for (const id of product.categoryIds?.length ? product.categoryIds : (product.categoryId ? [product.categoryId] : []))
            categoryCounts.set(id, (categoryCounts.get(id) || 0) + 1);
    }
    const tagCounts = new Map();
    for (const product of list.filter((product) => hit(product, 'tag'))) {
        for (const value of product.tags || [])
            tagCounts.set(value, (tagCounts.get(value) || 0) + 1);
    }
    return {
        page,
        limit,
        total: matched.length,
        pages: matched.length ? Math.ceil(matched.length / limit) : 0,
        items,
        facets: {
            categories: cats.filter((row) => categoryCounts.get(row.id) > 0).map((row) => ({ id: row.id, name: row.name, count: categoryCounts.get(row.id) })),
            tags: [...tagCounts.entries()].map(([value, count]) => ({ tag: value, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
        },
    };
}

function sortProducts(products, sort) {
    const manual = (a, b) => (a.sortOrder - b.sortOrder) || String(a.name).localeCompare(String(b.name));
    const list = products.slice().sort(manual);
    if (sort === 'manual' || sort === 'best')
        return list;
    if (sort === 'newest')
        return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || manual(a, b));
    const priceOf = (product) => {
        if (product.contactInsteadOfPrice)
            return null;
        const pricing = variantPricing(product, productVariants(product)[0]);
        return typeof pricing.price === 'number' && pricing.price > 0 ? pricing.price : null;
    };
    return list.sort((a, b) => {
        const left = priceOf(a);
        const right = priceOf(b);
        if (left == null && right == null)
            return manual(a, b);
        if (left == null)
            return 1;
        if (right == null)
            return -1;
        if (left !== right)
            return sort === 'price-asc' ? left - right : right - left;
        return manual(a, b);
    });
}

/** Fold case and accents so a search token matches ae, o and a for the Scandinavian letters. */
export function fold(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/æ/g, 'ae')
        .replace(/ø/g, 'o')
        .replace(/å/g, 'a')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '');
}

function positiveInt(value) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : 0;
}

function dedupeIds(value, max, selfId = '') {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(value) ? value : []) {
        const id = inputText(item).trim();
        if (!id || id === selfId || seen.has(id))
            continue;
        seen.add(id);
        out.push(id);
        if (out.length >= max)
            break;
    }
    return out;
}

function normalizeTags(value) {
    const items = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
    const out = [];
    const seen = new Set();
    for (const item of items) {
        const tag = inputText(item).trim().toLowerCase().slice(0, PRODUCT_LIMITS.tagLength);
        if (!tag || seen.has(tag))
            continue;
        seen.add(tag);
        out.push(tag);
        if (out.length >= PRODUCT_LIMITS.tags)
            break;
    }
    return out;
}

function normalizeImages(raw) {
    const legacy = inputText(raw.imageUrl || raw.image || '');
    const images = [];
    if (Array.isArray(raw.images)) {
        for (const item of raw.images) {
            if (images.length >= PRODUCT_LIMITS.images)
                break;
            const url = safeUrl(inputText(item && typeof item === 'object' ? item.url : item), { schemes: ['http', 'https'] });
            if (!url)
                continue;
            const image = { url, alt: htmlToText(inputText(item?.alt)).slice(0, PRODUCT_LIMITS.alt) };
            const width = positiveInt(item?.width);
            const height = positiveInt(item?.height);
            if (width)
                image.width = width;
            if (height)
                image.height = height;
            images.push(image);
        }
    }
    if (images.length)
        return { imageUrl: images[0].url, images };
    const safe = safeUrl(legacy, { schemes: ['http', 'https'] });
    return { imageUrl: legacy, images: safe ? [{ url: legacy.trim() ? safe : legacy, alt: '' }] : [] };
}

function normalizeCategoryIds(raw) {
    const legacy = raw.categoryId ? inputText(raw.categoryId) : '';
    if (Array.isArray(raw.categoryIds) && raw.categoryIds.length) {
        const categoryIds = dedupeIds(raw.categoryIds, PRODUCT_LIMITS.categoryIds);
        return { categoryId: categoryIds[0] || '', categoryIds };
    }
    return { categoryId: legacy, categoryIds: legacy ? [legacy] : [] };
}

/** Plain text of a short field: markup is reduced to its text; text without markup is kept as typed (trimmed). */
function plain(value, max) {
    const text = inputText(value);
    // eslint-disable-next-line no-control-regex
    const out = isDescriptionMarkup(text) ? htmlToText(text) : text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
    return out.slice(0, max);
}

function dateOnly(value) {
    const text = inputText(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text))
        return '';
    const [year, month, day] = text.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? text : '';
}

function customScalar(value) {
    if (typeof value === 'string')
        return value.slice(0, PRODUCT_LIMITS.customString);
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'boolean')
        return value;
    return undefined;
}

function customValue(value) {
    const scalar = customScalar(value);
    if (scalar !== undefined)
        return scalar;
    if (Array.isArray(value)) {
        const out = [];
        for (const item of value) {
            if (out.length >= PRODUCT_LIMITS.customList)
                break;
            if (typeof item === 'string')
                out.push(item.slice(0, PRODUCT_LIMITS.customString));
            else if (typeof item === 'number' && Number.isFinite(item))
                out.push(item);
        }
        return out;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return undefined;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        return undefined;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        const next = customScalar(item);
        if (next !== undefined)
            out[key] = next;
    }
    return out;
}

function normalizeCustom(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return {};
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (Object.keys(out).length >= PRODUCT_LIMITS.customKeys)
            break;
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(key))
            continue;
        const next = customValue(item);
        if (next !== undefined)
            out[key] = next;
    }
    return out;
}

function normalizeSeo(value) {
    const seo = value && typeof value === 'object' ? value : {};
    return {
        title: plain(seo.title, PRODUCT_LIMITS.seoTitle),
        description: plain(seo.description, PRODUCT_LIMITS.seoDescription),
        ogImage: safeUrl(inputText(seo.ogImage), { schemes: ['http', 'https'] }) || '',
        noindex: Boolean(seo.noindex),
    };
}

function isPlainRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** Whole days of a free trial. Anything that is not a number in 1..730 is 0. */
function clampTrialDays(value) {
    if (typeof value === 'boolean' || value == null || value === '')
        return 0;
    const number = Math.floor(Number(value));
    if (!Number.isFinite(number) || number <= 0)
        return 0;
    return Math.min(number, 730);
}

function normalizePlan(value) {
    if (!isPlainRecord(value))
        return null;
    const features = [];
    const rows = Object.hasOwn(value, 'features') && Array.isArray(value.features) ? value.features : [];
    for (const row of rows) {
        if (features.length >= PRODUCT_LIMITS.features)
            break;
        if (!isPlainRecord(row) || !Object.hasOwn(row, 'text'))
            continue;
        const text = plain(row.text, PRODUCT_LIMITS.featureText);
        if (!text)
            continue;
        features.push({ text, included: Object.hasOwn(row, 'included') && Boolean(row.included) });
    }
    const intervalValue = Object.hasOwn(value, 'interval') ? value.interval : '';
    const interval = intervalValue === 'month' || intervalValue === 'year' ? intervalValue : '';
    const trialDays = clampTrialDays(Object.hasOwn(value, 'trialDays') ? value.trialDays : 0);
    const ctaText = inputText(Object.hasOwn(value, 'ctaUrl') ? value.ctaUrl : '').trim().slice(0, 300);
    const plan = {
        interval,
        highlight: Object.hasOwn(value, 'highlight') && Boolean(value.highlight),
        badge: plain(Object.hasOwn(value, 'badge') ? value.badge : '', PRODUCT_LIMITS.badge),
        features,
        ctaMode: Object.hasOwn(value, 'ctaMode') && value.ctaMode === 'buy' && interval ? 'buy' : 'contact',
        ctaUrl: safeUrl(ctaText) || '',
    };
    if (trialDays > 0)
        plan.trialDays = trialDays;
    return plan;
}

function boundInt(value) {
    const number = Math.floor(Number(value));
    if (!Number.isFinite(number))
        return 0;
    return Math.min(PRODUCT_LIMITS.modifierBound, Math.max(0, number));
}

function normalizeModifierGroups(value) {
    const groups = [];
    const idOk = (id) => /^[A-Za-z0-9_-]{1,60}$/.test(id);
    for (const group of Array.isArray(value) ? value : []) {
        if (groups.length >= PRODUCT_LIMITS.modifierGroups)
            break;
        const id = inputText(group?.id).trim();
        if (!idOk(id))
            continue;
        const min = boundInt(group?.min);
        let max = boundInt(group?.max);
        if (max < min)
            max = min;
        const options = [];
        for (const option of Array.isArray(group?.options) ? group.options : []) {
            if (options.length >= PRODUCT_LIMITS.modifierOptions)
                break;
            const optionId = inputText(option?.id).trim();
            if (!idOk(optionId))
                continue;
            const price = parseMajor(option?.price);
            options.push({
                id: optionId,
                name: plain(option?.name, PRODUCT_LIMITS.modifierName),
                price: price == null ? 0 : price,
            });
        }
        groups.push({ id, name: plain(group?.name, PRODUCT_LIMITS.modifierName), min, max, options });
    }
    return groups;
}

function normalizeTranslations(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return {};
    const out = {};
    for (const [lang, row] of Object.entries(value)) {
        if (Object.keys(out).length >= PRODUCT_LIMITS.languages)
            break;
        if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(lang) || !row || typeof row !== 'object')
            continue;
        const next = {};
        if (row.name != null)
            next.name = plain(row.name, PRODUCT_LIMITS.translationText);
        if (row.subtitle != null)
            next.subtitle = plain(row.subtitle, PRODUCT_LIMITS.translationText);
        if (row.description != null)
            next.description = sanitizeDescription(row.description);
        if (Object.keys(next).length)
            out[lang] = next;
    }
    return out;
}

function normalizeHandleHistory(value, handle) {
    const slugs = [];
    for (const item of Array.isArray(value) ? value : []) {
        const slug = slugifyHandle(item);
        if (slug && slug !== handle)
            slugs.push(slug);
    }
    const seen = new Set();
    const newestFirst = [];
    for (let i = slugs.length - 1; i >= 0; i -= 1) {
        if (seen.has(slugs[i]))
            continue;
        seen.add(slugs[i]);
        newestFirst.push(slugs[i]);
    }
    return newestFirst.slice(0, PRODUCT_LIMITS.handleHistory).reverse();
}

/** One stored product. Flat v1 rows gain the typed fields in place. */
export function normalizeProduct(raw, { defaultProductType = null } = {}) {
    if (!raw || typeof raw !== 'object')
        return null;
    const createdAt = raw.createdAt || new Date().toISOString();
    const included = normalizeStringList(raw.included?.length ? raw.included : raw.bullets);
    const soldOut = Boolean(raw.soldOut);
    const stockQty = soldOut ? 0 : normalizeStockQty(raw.stockQty);
    const productType = normalizeCatalogType(raw.productType || raw.layout) || (defaultProductType ? resolveCatalogType(defaultProductType) : '');
    const id = inputText(raw.id);
    const handle = slugifyHandle(raw.handle);
    const pictures = normalizeImages(raw);
    const categories = normalizeCategoryIds(raw);
    const status = raw.status === 'draft' ? 'draft' : 'active';
    const availability = AVAILABILITY.includes(raw.availability) ? raw.availability : 'in_stock';
    return {
        ...normalizeCommerceFields(raw, productType),
        id,
        status,
        handle,
        handleHistory: normalizeHandleHistory(raw.handleHistory, handle),
        name: inputText(raw.name || raw.title || ''),
        price: normalizePrice(raw.price),
        comparePrice: String(raw.comparePrice || raw.comparisonPrice || '').trim(),
        contactInsteadOfPrice: Boolean(raw.contactInsteadOfPrice),
        priceLabel: plain(raw.priceLabel, PRODUCT_LIMITS.priceLabel),
        description: sanitizeDescription(raw.description || raw.desc || ''),
        imageUrl: pictures.imageUrl,
        images: pictures.images,
        categoryId: categories.categoryId,
        categoryIds: categories.categoryIds,
        collectionIds: dedupeIds(raw.collectionIds, PRODUCT_LIMITS.collectionIds),
        tags: normalizeTags(raw.tags),
        relatedIds: dedupeIds(raw.relatedIds, PRODUCT_LIMITS.refs, id),
        upsellIds: dedupeIds(raw.upsellIds, PRODUCT_LIMITS.refs, id),
        crossSellIds: dedupeIds(raw.crossSellIds, PRODUCT_LIMITS.refs, id),
        custom: normalizeCustom(raw.custom),
        availability,
        availableFrom: dateOnly(raw.availableFrom),
        seo: normalizeSeo(raw.seo),
        plan: normalizePlan(raw.plan),
        modifierGroups: normalizeModifierGroups(raw.modifierGroups),
        translations: normalizeTranslations(raw.translations),
        allergens: String(raw.allergens || ''),
        subtitle: String(raw.subtitle || ''),
        included,
        bullets: included,
        extraTexts: normalizeStringList(raw.extraTexts),
        extraOptions: normalizeExtraOptions(raw.extraOptions),
        cta: String(raw.cta || ''),
        productType,
        stockQty,
        soldOut,
        sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : 0,
        createdAt,
        updatedAt: raw.updatedAt || createdAt,
    };
}
/** One category. A row without a parent or a handle gets parentId null and a handle from its name. */
export function normalizeCategory(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const createdAt = raw.createdAt || new Date().toISOString();
    const name = String(raw.name || '');
    const id = String(raw.id || '');
    const stored = typeof raw.handle === 'string' ? raw.handle.trim() : '';
    return {
        id,
        name,
        parentId: raw.parentId ? String(raw.parentId) : null,
        handle: stored || slugifyHandle(name) || slugifyHandle(id) || 'category',
        sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : 0,
        createdAt,
        updatedAt: raw.updatedAt || createdAt,
    };
}
/**
 * Product fields the storefront catalog endpoint returns. `publicIds` hides related products that are not active.
 * `fields` is the custom-field schema. With no schema the payload has no `custom` key.
 */
export function publicProduct(product, { publicIds, fields } = {}) {
    if (!product)
        return null;
    const visible = (ids) => (publicIds ? (ids || []).filter((id) => publicIds.has(id)) : (ids || []));
    const out = {
        ...publicCommerce(product),
        id: product.id,
        status: product.status || 'active',
        handle: product.handle || '',
        name: product.name,
        price: product.price,
        comparePrice: product.comparePrice,
        contactInsteadOfPrice: product.contactInsteadOfPrice,
        priceLabel: product.priceLabel || '',
        description: sanitizeDescription(product.description),
        descriptionHtml: descriptionHtml(product.description),
        imageUrl: product.imageUrl,
        images: product.images || [],
        categoryId: product.categoryId,
        categoryIds: product.categoryIds || (product.categoryId ? [product.categoryId] : []),
        collectionIds: product.collectionIds || [],
        tags: product.tags || [],
        relatedIds: visible(product.relatedIds),
        upsellIds: visible(product.upsellIds),
        crossSellIds: visible(product.crossSellIds),
        availability: product.availability || 'in_stock',
        availableFrom: product.availableFrom || '',
        seo: product.seo || { title: '', description: '', ogImage: '', noindex: false },
        plan: product.plan || null,
        modifierGroups: product.modifierGroups || [],
        translations: product.translations || {},
        allergens: product.allergens,
        subtitle: product.subtitle,
        included: product.included,
        bullets: product.bullets,
        extraTexts: product.extraTexts,
        extraOptions: product.extraOptions,
        cta: product.cta,
        productType: product.productType,
        stockQty: product.stockQty,
        soldOut: product.soldOut,
        sortOrder: product.sortOrder,
    };
    if (product.plan)
        out.includedItems = planIncludedItems(product);
    if (Array.isArray(fields))
        out.custom = publicValues(fields, product.custom);
    return out;
}
/** Category fields the storefront catalog endpoint returns. parentId and handle are added only when the row has them. */
export function publicCategory(category) {
    if (!category)
        return null;
    const out = {
        id: category.id,
        name: category.name,
        sortOrder: category.sortOrder,
    };
    if (Object.prototype.hasOwnProperty.call(category, 'parentId'))
        out.parentId = category.parentId == null || category.parentId === '' ? null : category.parentId;
    if (Object.prototype.hasOwnProperty.call(category, 'handle') && category.handle)
        out.handle = category.handle;
    return out;
}
