/** Localized route table: language columns, resolution, matching, aliases and the sitemap list. */
import { ROUTE_KEYS } from './capabilities.js';
import { isPostPublic } from './blog.js';
import { siteSeedVersion } from './site-seed.js';

/** Languages that have a column in the route table. */
export const ROUTE_LANGUAGES = Object.freeze(['nb', 'en', 'sv', 'da', 'de']);
/** Columns used until a storefront string table exists for the others. */
export const ACTIVE_ROUTE_LANGUAGES = Object.freeze(['nb', 'en']);

const PATH_KEYS = Object.freeze([
    'productIndex',
    'product',
    'productCategory',
    'blogIndex',
    'blogPost',
    'cart',
    'checkout',
    'orderConfirmation',
    'account',
    'booking',
    'legalTerms',
    'legalPrivacy',
    'legalCookies',
    'partners',
    'blogCategory',
]);

const TABLE = Object.freeze({
    productIndex: Object.freeze({ nb: '/produkter', en: '/products', sv: '/produkter', da: '/produkter', de: '/produkte' }),
    product: Object.freeze({ nb: '/produkter/:slug', en: '/products/:slug', sv: '/produkter/:slug', da: '/produkter/:slug', de: '/produkte/:slug' }),
    productCategory: Object.freeze({ nb: '/produkter/kategori/:slug', en: '/products/category/:slug', sv: '/produkter/kategori/:slug', da: '/produkter/kategori/:slug', de: '/produkte/kategorie/:slug' }),
    blogIndex: Object.freeze({ nb: '/blogg', en: '/blog', sv: '/blogg', da: '/blog', de: '/blog' }),
    blogPost: Object.freeze({ nb: '/blogg/:slug', en: '/blog/:slug', sv: '/blogg/:slug', da: '/blog/:slug', de: '/blog/:slug' }),
    cart: Object.freeze({ nb: '/handlekurv', en: '/cart', sv: '/varukorg', da: '/kurv', de: '/warenkorb' }),
    checkout: Object.freeze({ nb: '/kasse', en: '/checkout', sv: '/kassa', da: '/kasse', de: '/kasse' }),
    orderConfirmation: Object.freeze({ nb: '/kasse/bekreftelse', en: '/checkout/confirmation', sv: '/kassa/bekraftelse', da: '/kasse/bekraeftelse', de: '/kasse/bestaetigung' }),
    account: Object.freeze({ nb: '/min-side', en: '/account', sv: '/mina-sidor', da: '/min-konto', de: '/konto' }),
    booking: Object.freeze({ nb: '/bestill-time', en: '/book', sv: '/boka', da: '/book-tid', de: '/termin' }),
    legalTerms: Object.freeze({ nb: '/salgsbetingelser', en: '/terms', sv: '/kopvillkor', da: '/handelsbetingelser', de: '/agb' }),
    legalPrivacy: Object.freeze({ nb: '/personvern', en: '/privacy', sv: '/integritetspolicy', da: '/privatlivspolitik', de: '/datenschutz' }),
    legalCookies: Object.freeze({ nb: '/informasjonskapsler', en: '/cookies', sv: '/cookies', da: '/cookies', de: '/cookies' }),
    partners: Object.freeze({ nb: '/partnere', en: '/partners', sv: '/partner', da: '/partnere', de: '/partner' }),
    blogCategory: Object.freeze({ nb: '/blogg/kategori/:slug', en: '/blog/category/:slug', sv: '/blogg/kategori/:slug', da: '/blog/kategori/:slug', de: '/blog/kategorie/:slug' }),
});

function column(language) {
    const out = {};
    for (const key of PATH_KEYS)
        out[key] = TABLE[key][language];
    return Object.freeze(out);
}

/** Default path for each route key. `notFound` has no default path. */
export const DEFAULT_ROUTES = Object.freeze({
    nb: column('nb'),
    en: column('en'),
    sv: column('sv'),
    da: column('da'),
    de: column('de'),
});

const ROUTE_KINDS = Object.freeze({
    productIndex: Object.freeze(['product-index', 'menu']),
    product: Object.freeze(['product-page']),
    productCategory: Object.freeze(['product-category']),
    blogIndex: Object.freeze(['blog-index']),
    blogPost: Object.freeze(['blog-post']),
    cart: Object.freeze(['cart']),
    checkout: Object.freeze(['checkout']),
    orderConfirmation: Object.freeze(['order-confirmation']),
    account: Object.freeze(['account']),
    booking: Object.freeze(['booking']),
    // A template page of kind legal may sit on a legal route: the route is no collision for it.
    legalTerms: Object.freeze(['legal']),
    legalPrivacy: Object.freeze(['legal']),
    legalCookies: Object.freeze(['legal']),
    // Rendered by the CMS, not a template kind. A client page on this path is a collision.
    partners: Object.freeze([]),
    blogCategory: Object.freeze(['blog-category']),
});

const FUNNEL_KEYS = Object.freeze(['cart', 'checkout', 'orderConfirmation', 'account', 'booking']);
const DETAIL_KINDS = Object.freeze([
    Object.freeze(['product', 'product-page']),
    Object.freeze(['blogPost', 'blog-post']),
    Object.freeze(['productCategory', 'product-category']),
    Object.freeze(['blogCategory', 'blog-category']),
]);

/**
 * Built-in aliases. `aliasRedirect` reads this list. Page rows are for the page renderer;
 * the three `api` rows are mounted for a version 2 seed that has routes.
 */
export const LEGACY_ALIASES = Object.freeze([
    Object.freeze({ from: '/products', key: 'productIndex', status: 301 }),
    Object.freeze({ from: '/products/:id', key: 'product', status: 301 }),
    Object.freeze({ from: '/blog', key: 'blogIndex', status: 301 }),
    Object.freeze({ from: '/blog/:slug', key: 'blogPost', status: 301 }),
    Object.freeze({ from: '/api/cms/shop/product/:id', key: 'product', status: 301, api: true }),
    Object.freeze({ from: '/api/cms/checkout?product=:id', key: 'product', status: 301, api: true }),
    Object.freeze({ from: '/api/cms/cart', key: 'cart', status: 302, api: true }),
]);

const API_ALIASES = LEGACY_ALIASES.filter((row) => row.api);
const PAGE_ALIASES = LEGACY_ALIASES.filter((row) => !row.api);

/** Table column for a language tag, or null when the tag is not in the table. */
export function normalizeRouteLanguage(language) {
    const primary = String(language ?? '').trim().toLowerCase().replace(/_/g, '-').split('-')[0];
    if (primary === 'no' || primary === 'nb' || primary === 'nn')
        return 'nb';
    if (primary === 'en')
        return 'en';
    if (primary === 'sv' || primary === 'da' || primary === 'de')
        return primary;
    return null;
}

/** Active column for a site. Empty language is nb; inactive and unknown languages are en. */
export function routeLanguage(language, { hasStrings } = {}) {
    if (language == null || String(language).trim() === '')
        return 'nb';
    const col = normalizeRouteLanguage(language);
    const active = typeof hasStrings === 'function' ? hasStrings(col) : ACTIVE_ROUTE_LANGUAGES.includes(col);
    return col && active ? col : 'en';
}

/** A fresh copy of the active default column. */
export function defaultRoutes(language, opts) {
    return { ...DEFAULT_ROUTES[routeLanguage(language, opts)] };
}

/** Alias paths follow the seed reader, which keeps 300 characters. Route keys stay at 200. */
const ALIAS_PATH_MAX = 300;

/** True when `value` is a site path the route table may store. Same rule as the seed reader. */
export function isRoutePath(value, max = 200) {
    if (typeof value !== 'string')
        return false;
    if (!value || value.length > max || !value.startsWith('/') || value.startsWith('//'))
        return false;
    if (/\s|[?#\\<>"'`]/.test(value) || value.split('/').includes('..'))
        return false;
    if (/^\/(?:api|admin)(?:\/|$)/i.test(value))
        return false;
    return true;
}

function plainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** True when the seed itself names a booking path or a booking funnel step. */
export function bookingWired(seed) {
    if (isRoutePath(seed?.routes?.booking))
        return true;
    return plainObject(seed?.funnel?.booking);
}

/** Seed routes over the language defaults, or null when the seed has no route table. */
export function resolveRoutes(seed, opts) {
    if (siteSeedVersion(seed) < 2 || !plainObject(seed.routes))
        return null;
    const defaults = defaultRoutes(seed.site?.language, opts);
    const routes = { ...defaults };
    for (const key of ROUTE_KEYS) {
        if (isRoutePath(seed.routes[key]))
            routes[key] = seed.routes[key];
    }
    const aliases = {};
    const raw = seed.routes.aliases;
    if (plainObject(raw)) {
        for (const [from, key] of Object.entries(raw)) {
            if (isRoutePath(from, ALIAS_PATH_MAX) && ROUTE_KEYS.includes(key))
                aliases[from] = key;
        }
    }
    const pages = Array.isArray(seed.pages) ? seed.pages : [];
    settleCollisions(routes, aliases, pages, defaults);
    routes.aliases = aliases;
    return routes;
}

/** A stored route may hold percent-encoded literals; requests are compared decoded. */
function literalOf(part) {
    try {
        return decodeURIComponent(part);
    }
    catch {
        return part;
    }
}

function segmentsOf(pathname) {
    const cut = pathname.split(/[?#]/, 1)[0];
    return cut.split('/').filter(Boolean).map((segment) => decodeURIComponent(segment));
}

/** `{ key, params }` for the best-matching route, or null. Aliases are not matched. */
export function matchRoute(pathname, routes) {
    if (typeof pathname !== 'string' || !pathname.startsWith('/'))
        return null;
    if (!plainObject(routes))
        return null;
    let segments;
    try {
        segments = segmentsOf(pathname);
    }
    catch {
        return null;
    }
    if (segments.length > 0 && (segments[0].toLowerCase() === 'api' || segments[0].toLowerCase() === 'admin'))
        return null;
    let best = null;
    let bestLiterals = -1;
    for (const key of ROUTE_KEYS) {
        const pattern = routes[key];
        if (typeof pattern !== 'string' || !pattern.startsWith('/'))
            continue;
        const parts = pattern.split('/').filter(Boolean);
        if (parts.length !== segments.length)
            continue;
        const params = {};
        let literals = 0;
        let ok = true;
        for (let i = 0; i < parts.length; i += 1) {
            const part = parts[i];
            if (part.startsWith(':'))
                params[part.slice(1)] = segments[i];
            else if (literalOf(part) === segments[i])
                literals += 1;
            else {
                ok = false;
                break;
            }
        }
        if (!ok)
            continue;
        if (literals > bestLiterals) {
            best = { key, params };
            bestLiterals = literals;
        }
    }
    return best;
}

/** Path for a key, or null when a parameter is missing or the key has no path. */
export function buildPath(key, params = {}, routes = DEFAULT_ROUTES.nb) {
    const pattern = plainObject(routes) ? routes[key] : undefined;
    if (typeof pattern !== 'string' || !pattern.startsWith('/'))
        return null;
    const values = plainObject(params) ? params : {};
    const out = [];
    for (const part of pattern.split('/')) {
        if (!part.startsWith(':')) {
            out.push(part);
            continue;
        }
        const value = values[part.slice(1)];
        if (value == null || String(value) === '')
            return null;
        out.push(encodeURIComponent(String(value)));
    }
    return out.join('/');
}

function appendSearch(path, search, drop) {
    const raw = String(search || '');
    const body = raw.startsWith('?') ? raw.slice(1) : raw;
    if (!body)
        return path;
    const params = new URLSearchParams(body);
    for (const name of drop)
        params.delete(name);
    const next = params.toString();
    return next ? `${path}?${next}` : path;
}

function pack(status, built, path, search, drop) {
    if (!built)
        return null;
    const location = appendSearch(built, search, drop);
    if (location.split(/[?#]/, 1)[0] === path)
        return null;
    return { status, location };
}

function queryName(from) {
    const query = from.split('?')[1] || '';
    return query.includes('=:') ? query.split('=')[0] : '';
}

function queryValue(search, name) {
    const raw = String(search || '');
    const body = raw.startsWith('?') ? raw.slice(1) : raw;
    if (!body || !name)
        return '';
    return (new URLSearchParams(body).get(name) || '').trim();
}

function matchPattern(path, pattern) {
    const wanted = pattern.split('/').filter(Boolean);
    const got = path.split('/').filter(Boolean);
    if (wanted.length !== got.length)
        return null;
    const params = {};
    for (let i = 0; i < wanted.length; i += 1) {
        const part = wanted[i];
        if (part.startsWith(':')) {
            try {
                params[part.slice(1)] = decodeURIComponent(got[i]);
            }
            catch {
                return null;
            }
        }
        else if (part !== got[i]) {
            return null;
        }
    }
    return params;
}

function paramsFor(key, params) {
    if (key === 'product' && params.id != null && params.slug == null)
        return { slug: params.id };
    return params;
}

function fromRows(path, search, routes, rows) {
    for (const row of rows) {
        const params = matchPattern(path, row.from.split('?')[0]);
        if (!params)
            continue;
        const name = queryName(row.from);
        const drop = [];
        if (name) {
            const value = queryValue(search, name);
            if (!value)
                return { matched: true, redirect: null };
            params.id = value;
            drop.push(name);
        }
        return { matched: true, redirect: pack(row.status, buildPath(row.key, paramsFor(row.key, params), routes), path, search, drop) };
    }
    return { matched: false, redirect: null };
}

function reservedRoot(path) {
    const first = (path.split('/').filter(Boolean)[0] || '').toLowerCase();
    return first === 'api' || first === 'admin';
}

/** Redirect for a legacy or API path, or null when the request should render. */
export function aliasRedirect(request, routes, { handleHistory } = {}) {
    if (routes == null)
        return null;
    const pathname = request && typeof request.pathname === 'string' ? request.pathname : '';
    if (!pathname.startsWith('/'))
        return null;
    let path = pathname;
    if (path.length > 1 && path.endsWith('/'))
        path = path.slice(0, -1);
    const search = request.search || '';
    const history = handleHistory || (() => '');
    const api = fromRows(path, search, routes, API_ALIASES);
    if (api.matched)
        return api.redirect;
    if (reservedRoot(path))
        return null;
    if (plainObject(routes.aliases) && Object.prototype.hasOwnProperty.call(routes.aliases, path)) {
        const key = routes.aliases[path];
        if (typeof key === 'string' && ROUTE_KEYS.includes(key))
            return pack(301, buildPath(key, {}, routes), path, search, []);
    }
    // A legacy page path that already is the localized path (an English site) goes on to the handle hook.
    const page = fromRows(path, search, routes, PAGE_ALIASES);
    if (page.redirect)
        return page.redirect;
    const hit = matchRoute(path, routes);
    if (hit && hit.key === 'product') {
        const slug = hit.params.slug || '';
        const next = String(history(slug) || '');
        if (next && next !== slug)
            return pack(301, buildPath('product', { slug: next }, routes), path, search, []);
    }
    return null;
}

function firstKind(pages, kind) {
    for (const page of pages) {
        if (page && page.kind === kind)
            return page;
    }
    return null;
}

function take(routes, collisions, key, path) {
    if (typeof path !== 'string' || path === '')
        return;
    if (!isRoutePath(path)) {
        collisions.push({ key, path, reason: 'reserved' });
        return;
    }
    routes[key] = path;
}

/**
 * Route table a site creator would write: language defaults, then page kinds and funnel modes.
 * Collisions are reported. Pages are left as they were. `notFound` is never set.
 */
export function computeSiteRoutes({ language, pages = [], funnel = {}, hasStrings } = {}) {
    const list = Array.isArray(pages) ? pages : [];
    const steps = plainObject(funnel) ? funnel : {};
    const routes = defaultRoutes(language, { hasStrings });
    const defaults = { ...routes };
    const aliases = {};
    const collisions = [];
    const indexPage = firstKind(list, 'product-index') || firstKind(list, 'menu');
    if (indexPage)
        take(routes, collisions, 'productIndex', indexPage.route);
    const blogPage = firstKind(list, 'blog-index');
    if (blogPage)
        take(routes, collisions, 'blogIndex', blogPage.route);
    for (const [key, kind] of DETAIL_KINDS) {
        const page = firstKind(list, kind);
        if (!page || typeof page.route !== 'string' || page.route === '')
            continue;
        const parts = page.route.split('/').filter(Boolean);
        if (parts.length < 2) {
            collisions.push({ key, path: page.route, reason: 'root-detail' });
            continue;
        }
        parts[parts.length - 1] = ':slug';
        take(routes, collisions, key, `/${parts.join('/')}`);
    }
    for (const key of FUNNEL_KEYS) {
        const row = plainObject(steps[key]) ? steps[key] : null;
        const mode = row ? row.mode : '';
        const page = firstKind(list, ROUTE_KINDS[key][0]);
        if (mode === 'bind') {
            if (row.route)
                take(routes, collisions, key, row.route);
            else if (page)
                take(routes, collisions, key, page.route);
        }
        else if (mode === 'synthesize' && page && typeof page.route === 'string' && page.route !== routes[key]) {
            if (isRoutePath(page.route, ALIAS_PATH_MAX))
                aliases[page.route] = key;
            else
                collisions.push({ key, path: page.route, reason: 'reserved' });
        }
    }
    collisions.push(...settleCollisions(routes, aliases, list, defaults));
    return { routes: { ...routes, aliases }, collisions };
}

/** One trailing slash off a path. `/` stays `/`. */
function withoutOneSlash(path) {
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

/** Pages of another kind whose route the pattern matches. */
function pagesClaimed(key, pattern, pages) {
    const kinds = ROUTE_KINDS[key];
    const found = [];
    for (const page of pages) {
        if (!page || typeof page.route !== 'string' || kinds.includes(page.kind))
            continue;
        const hit = matchRoute(page.route, { [key]: pattern });
        if (hit && hit.key === key)
            found.push(page);
    }
    return found;
}

/**
 * Drop a route that would render a page of another kind.
 * A different language default is kept when that default is free.
 * Aliases compare with one trailing slash removed.
 */
function settleCollisions(routes, aliases, pages, defaults) {
    const collisions = [];
    for (const key of PATH_KEYS) {
        const pattern = routes[key];
        const claimed = pagesClaimed(key, pattern, pages);
        if (!claimed.length)
            continue;
        for (const page of claimed)
            collisions.push({ key, path: pattern, page: page.route, kind: page.kind, reason: 'page' });
        const fallback = defaults[key];
        const fallbackClaimed = pagesClaimed(key, fallback, pages);
        if (fallback !== pattern && fallbackClaimed.length === 0)
            routes[key] = fallback;
        else {
            delete routes[key];
            if (fallback !== pattern) {
                for (const page of fallbackClaimed)
                    collisions.push({ key, path: fallback, page: page.route, kind: page.kind, reason: 'page' });
            }
        }
    }
    for (const from of Object.keys(aliases)) {
        const kinds = ROUTE_KINDS[aliases[from]] || [];
        let drop = false;
        for (const page of pages) {
            if (!page || typeof page.route !== 'string' || withoutOneSlash(page.route) !== withoutOneSlash(from))
                continue;
            if (kinds.includes(page.kind))
                continue;
            collisions.push({ key: aliases[from], path: from, page: page.route, kind: page.kind, reason: 'page' });
            drop = true;
        }
        if (drop)
            delete aliases[from];
    }
    return collisions;
}

const LEGACY_CONTENT = Object.freeze({
    productIndex: '/products',
    product: '/products/:slug',
    blogIndex: '/blog',
    blogPost: '/blog/:slug',
});

function listOf(store, method) {
    if (!store || typeof store[method] !== 'function')
        return [];
    const rows = store[method]();
    return Array.isArray(rows) ? rows : [];
}

function pushBuilt(rows, key, params, routes, id, updatedAt, extra) {
    const path = buildPath(key, params, routes);
    if (!path)
        return;
    const row = { key, path, id, updatedAt: updatedAt || '' };
    if (extra)
        Object.assign(row, extra);
    rows.push(row);
}

/** Product, category and post paths for a sitemap. Version 1 seeds keep `/products` and `/blog`. */
export function listContentRoutes(seed, store) {
    const resolved = resolveRoutes(seed);
    const routes = resolved || LEGACY_CONTENT;
    const products = listOf(store, 'getAllProducts').filter((row) => row && typeof row === 'object');
    const categories = listOf(store, 'getAllCategories').filter((row) => row && typeof row === 'object');
    const posts = listOf(store, 'getAllPosts').filter((row) => row && typeof row === 'object');
    const rows = [];
    if (products.length)
        pushBuilt(rows, 'productIndex', {}, routes, '', '');
    for (const product of products)
        pushBuilt(rows, 'product', { slug: product.id }, routes, product.id || '', product.updatedAt);
    if (resolved) {
        for (const category of categories) {
            const id = category.id ? String(category.id) : '';
            if (!id || !products.some((product) => String(product.categoryId || '') === id))
                continue;
            pushBuilt(rows, 'productCategory', { slug: id }, routes, id, category.updatedAt);
        }
    }
    const publicPosts = posts.filter((post) => isPostPublic(post));
    if (publicPosts.length)
        pushBuilt(rows, 'blogIndex', {}, routes, '', '');
    for (const post of publicPosts)
        pushBuilt(rows, 'blogPost', { slug: post.slug }, routes, post.id || '', post.updatedAt);
    if (resolved) {
        for (const row of blogCategoryRows(publicPosts))
            pushBuilt(rows, 'blogCategory', { slug: row.slug }, routes, row.slug, row.updatedAt, { count: row.count });
    }
    return rows;
}

/** One row per category slug on a public post, in first-seen order. `count` is how many public posts name it. */
function blogCategoryRows(posts) {
    const order = [];
    const groups = new Map();
    for (const post of posts) {
        if (!Array.isArray(post?.categories))
            continue;
        for (const slug of post.categories) {
            const id = String(slug || '');
            if (!id)
                continue;
            let group = groups.get(id);
            if (!group) {
                group = [];
                groups.set(id, group);
                order.push(id);
            }
            if (!group.includes(post))
                group.push(post);
        }
    }
    return order.map((id) => {
        const group = groups.get(id);
        return { slug: id, count: group.length, updatedAt: newestStamp(group.map(postStamp)) };
    });
}

/** The date a post is known by: publishedAt, or updatedAt when that is missing. */
function postStamp(post) {
    if (Number.isFinite(Date.parse(post?.publishedAt)))
        return post.publishedAt;
    return Number.isFinite(Date.parse(post?.updatedAt)) ? post.updatedAt : '';
}

function newestStamp(values) {
    let best = '';
    let bestTime = -Infinity;
    for (const value of values) {
        const time = Date.parse(value);
        if (Number.isFinite(time) && time > bestTime) {
            bestTime = time;
            best = value;
        }
    }
    return best;
}

// Page renderers for these keys are added by later releases.
export const ROUTE_KEY_HANDLERS = Object.freeze(Object.fromEntries(ROUTE_KEYS.map((key) => [key, (params, routes) => buildPath(key, params, routes)])));
