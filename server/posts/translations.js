/** Per-language title, excerpt, slug and blocks for one blog post. */
import { isPostPublic, slugify } from '../blog.js';
import { normalizeBlockV2, readingMinutes } from './model.js';
import { buildPath, defaultRoutes, normalizeRouteLanguage } from '../routes-map.js';

/** Language codes a post translation may use. Same five as the route table. */
export const POST_LANGUAGES = Object.freeze(['nb', 'en', 'sv', 'da', 'de']);

/**
 * Slugs a post may not take. `api` and `admin` are reserved roots (routes.js, routes-map.js).
 * The rest are the static segments of the blog routes in those files.
 */
export const RESERVED_POST_SLUGS = Object.freeze([
    'api',
    'admin',
    'approve',
    'auto',
    'blog',
    'blogg',
    'posts',
    'preview-link',
    'reject',
    'restore',
    'revisions',
    'submit',
    'taxonomy',
]);

const TITLE_MAX = 200;
const EXCERPT_MAX = 300;
const SLUG_MAX = 120;
const BLOCK_MAX = 200;
const ENTRY_MAX = 5;

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** slugify turns text with no word characters into one fallback word. An explicit "post" is kept. */
function collapsedFallback(source, slug) {
    return slug === slugify('') && !/\w/.test(source);
}

function entrySlug(rawSlug, title) {
    const provided = String(rawSlug ?? '').trim();
    if (provided) {
        const slug = slugify(provided).slice(0, SLUG_MAX);
        return collapsedFallback(provided, slug) ? '' : slug;
    }
    if (!title)
        return '';
    const slug = slugify(title).slice(0, SLUG_MAX);
    return collapsedFallback(title, slug) ? '' : slug;
}

function normalizeEntry(raw, sanitizer) {
    if (!isPlainObject(raw))
        return null;
    const title = String(raw.title ?? '').trim().slice(0, TITLE_MAX);
    const excerpt = String(raw.excerpt ?? '').trim().slice(0, EXCERPT_MAX);
    const slug = entrySlug(raw.slug, title);
    const blocks = [];
    const list = Array.isArray(raw.blocks) ? raw.blocks : [];
    const limit = Math.min(list.length, BLOCK_MAX);
    for (let index = 0; index < limit; index += 1) {
        const block = normalizeBlockV2(list[index], index, sanitizer);
        if (block)
            blocks.push(block);
    }
    if (!title && blocks.length === 0)
        return null;
    return { title, excerpt, slug, blocks };
}

/**
 * Known language entries only. Unknown keys, prototype names and empty entries are dropped.
 * Anything that is not a plain object becomes `{}`. The site's own language is dropped when it is known.
 * @param {unknown} raw
 * @param {{sanitizer?: (html: string) => string, defaultLocale?: unknown}} [options]
 * @returns {Record<string, {title: string, excerpt: string, slug: string, blocks: object[]}>}
 */
export function normalizeTranslations(raw, { sanitizer, defaultLocale } = {}) {
    if (!isPlainObject(raw))
        return {};
    const own = normalizeRouteLanguage(defaultLocale);
    const out = {};
    let count = 0;
    for (const code of POST_LANGUAGES) {
        if (count >= ENTRY_MAX)
            break;
        if (own && code === own)
            continue;
        if (!Object.hasOwn(raw, code))
            continue;
        const entry = normalizeEntry(raw[code], sanitizer);
        if (!entry)
            continue;
        out[code] = entry;
        count += 1;
    }
    return out;
}

function usable(entry) {
    if (!isPlainObject(entry))
        return false;
    if (!String(entry.title ?? '').trim())
        return false;
    if (!Array.isArray(entry.blocks))
        return false;
    return entry.blocks.some((block) => block && typeof block === 'object');
}

/**
 * The translation for `locale`, when it is a known language and has a title and a block.
 * `en-GB` is `en` and `no` is `nb`. The site's own language returns null: the post's text wins.
 * Missing maps return null.
 * @param {object|null|undefined} post
 * @param {unknown} locale
 * @param {unknown} [defaultLocale]
 * @returns {object|null}
 */
export function pickTranslation(post, locale, defaultLocale) {
    const code = normalizeRouteLanguage(locale);
    if (!code || !post || typeof post !== 'object')
        return null;
    if (code === normalizeRouteLanguage(defaultLocale))
        return null;
    const map = post.translations;
    if (!isPlainObject(map) || !Object.hasOwn(map, code))
        return null;
    const entry = map[code];
    if (!usable(entry))
        return null;
    return entry;
}

/**
 * A copy of `post` with the translation laid over title, excerpt, blocks and slug.
 * Excerpt falls back to the post excerpt. Reading time is recomputed from the translation blocks.
 * The same object is returned when nothing usable exists, including the site's own language.
 * @param {object|null|undefined} post
 * @param {unknown} locale
 * @param {unknown} [defaultLocale]
 * @returns {object|null|undefined}
 */
export function localizedPost(post, locale, defaultLocale) {
    if (!post || typeof post !== 'object')
        return post;
    const entry = pickTranslation(post, locale, defaultLocale);
    if (!entry)
        return post;
    const excerpt = String(entry.excerpt ?? '').trim() ? entry.excerpt : post.excerpt;
    const slug = String(entry.slug ?? '').trim() || post.slug;
    return {
        ...post,
        title: entry.title,
        excerpt,
        blocks: entry.blocks.slice(),
        slug,
        language: normalizeRouteLanguage(locale),
        readingMinutes: readingMinutes(entry.blocks),
    };
}

function ownSlug(post) {
    return String(post?.slug ?? '').trim().toLowerCase();
}

function translationSlug(post, code) {
    const map = post?.translations;
    if (!isPlainObject(map) || !Object.hasOwn(map, code))
        return '';
    const entry = map[code];
    if (!entry || typeof entry !== 'object')
        return '';
    return String(entry.slug ?? '').trim().toLowerCase();
}

/** Blog-post path for a language. Read through the same route table the link builder uses, so the two cannot drift apart. */
function blogPostPattern(language) {
    const code = normalizeRouteLanguage(language);
    const pattern = code ? defaultRoutes(code).blogPost : '';
    return typeof pattern === 'string' ? pattern : '';
}

function blogPostPatterns() {
    const patterns = [];
    for (const code of POST_LANGUAGES) {
        const pattern = blogPostPattern(code);
        if (pattern && !patterns.includes(pattern))
            patterns.push(pattern);
    }
    return patterns;
}

/**
 * slug -> post id, per blog-post path (`/blogg/:slug` belongs to nb, `/blog/:slug` is shared by every other language, as in the link builder).
 * The default language owns the post's own slug. Without a default language the own slug is claimed on every
 * path, so a collision is not missed. The first post to claim a slug keeps it. Lookup tables have no prototype.
 * @param {unknown} posts
 * @param {{defaultLocale?: unknown}} [options]
 * @returns {Record<string, Record<string, string>>}
 */
export function localeSlugOwners(posts, { defaultLocale } = {}) {
    const owners = Object.create(null);
    for (const pattern of blogPostPatterns())
        owners[pattern] = Object.create(null);
    const locale = normalizeRouteLanguage(defaultLocale);
    const list = Array.isArray(posts) ? posts : [];
    for (const post of list) {
        if (!post || typeof post !== 'object')
            continue;
        const id = String(post.id ?? '');
        const own = ownSlug(post);
        if (own) {
            const patterns = locale ? [blogPostPattern(locale)] : blogPostPatterns();
            for (const pattern of patterns) {
                if (!pattern || !owners[pattern] || Object.hasOwn(owners[pattern], own))
                    continue;
                owners[pattern][own] = id;
            }
        }
        for (const code of POST_LANGUAGES) {
            if (code === locale)
                continue;
            const slug = translationSlug(post, code);
            const pattern = blogPostPattern(code);
            if (!slug || !pattern || !owners[pattern] || Object.hasOwn(owners[pattern], slug))
                continue;
            owners[pattern][slug] = id;
        }
    }
    return owners;
}

function claimsFor(post, defaultLocale) {
    const claims = [];
    if (!post || typeof post !== 'object')
        return claims;
    const locale = normalizeRouteLanguage(defaultLocale);
    const slug = ownSlug(post);
    if (slug) {
        if (!locale)
            claims.push({ language: '', slug, pattern: '', unplaced: true });
        else
            claims.push({ language: locale, slug, pattern: blogPostPattern(locale) });
    }
    for (const code of POST_LANGUAGES) {
        if (code === locale)
            continue;
        const translated = translationSlug(post, code);
        if (translated)
            claims.push({ language: code, slug: translated, pattern: blogPostPattern(code) });
    }
    return claims;
}

/**
 * Whether `post` can keep its slugs beside `others`. Reports the first reserved word
 * or the first other post that already owns that slug on the same blog-post path. Writes nothing.
 * An own slug with no default language is a conflict: the path it would take is not known.
 * @param {object|null|undefined} post
 * @param {unknown} others
 * @param {{defaultLocale?: unknown}} [options]
 * @returns {{ok: true}|{ok: false, language: string, slug: string, conflictId: string|null}}
 */
export function checkLocaleSlugs(post, others, { defaultLocale } = {}) {
    const claims = claimsFor(post, defaultLocale);
    for (const claim of claims) {
        if (RESERVED_POST_SLUGS.includes(claim.slug))
            return { ok: false, language: claim.language, slug: claim.slug, conflictId: null };
    }
    const unplaced = claims.find((claim) => claim.unplaced);
    if (unplaced)
        return { ok: false, language: unplaced.language, slug: unplaced.slug, conflictId: null };
    const owners = localeSlugOwners(others, { defaultLocale });
    const self = String(post?.id ?? '');
    for (const claim of claims) {
        const table = owners[claim.pattern];
        if (!table || !Object.hasOwn(table, claim.slug))
            continue;
        const conflictId = table[claim.slug];
        if (conflictId && conflictId !== self)
            return { ok: false, language: claim.language, slug: claim.slug, conflictId };
    }
    return { ok: true };
}

function defaultPathFor(language, slug) {
    return buildPath('blogPost', { slug }, defaultRoutes(language));
}

function httpOrigin(value) {
    let text = String(value ?? '').trim();
    if (text.endsWith('/'))
        text = text.slice(0, -1);
    if (!text || /[\s\\]/.test(text))
        return '';
    let url;
    try {
        url = new URL(text);
    }
    catch {
        return '';
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        return '';
    if (url.username || url.password)
        return '';
    if (url.pathname !== '/' || url.search || url.hash)
        return '';
    if (text.toLowerCase() !== url.origin)
        return '';
    return url.origin;
}

function languageAllow(languages) {
    if (languages == null)
        return null;
    const allow = new Set();
    const list = Array.isArray(languages) ? languages : [];
    for (const item of list) {
        const code = normalizeRouteLanguage(item);
        if (code)
            allow.add(code);
    }
    return allow;
}

function absolute(origin, path) {
    if (typeof path !== 'string' || path === '')
        return '';
    return `${origin}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * hreflang rows for a public post: the post's own language, each usable translation, then x-default.
 * An origin that is not an http(s) origin with no credentials and no path yields `[]`.
 * @param {object|null|undefined} post
 * @param {{origin?: unknown, defaultLocale?: unknown, languages?: unknown, pathFor?: (language: string, slug: string) => string|null}} [options]
 * @returns {{hreflang: string, href: string}[]}
 */
export function postAlternates(post, options = {}) {
    if (!isPostPublic(post))
        return [];
    const opts = options && typeof options === 'object' ? options : {};
    const origin = httpOrigin(opts.origin);
    const locale = normalizeRouteLanguage(opts.defaultLocale);
    if (!origin || !locale)
        return [];
    const pathFor = typeof opts.pathFor === 'function' ? opts.pathFor : defaultPathFor;
    const allowed = languageAllow(opts.languages);
    const codes = [locale, ...POST_LANGUAGES.filter((code) => code !== locale)];
    const rows = [];
    let defaultHref = '';
    for (const code of codes) {
        let slug;
        if (code === locale)
            slug = String(post.slug ?? '').trim();
        else {
            const entry = pickTranslation(post, code, locale);
            if (!entry)
                continue;
            slug = String(entry.slug ?? '').trim() || String(post.slug ?? '').trim();
        }
        const href = absolute(origin, pathFor(code, slug));
        if (!href)
            continue;
        if (code === locale)
            defaultHref = href;
        if (allowed && !allowed.has(code))
            continue;
        rows.push({ hreflang: code, href });
    }
    if (defaultHref)
        rows.push({ hreflang: 'x-default', href: defaultHref });
    return rows;
}

/**
 * Alternate links for each public post, for a later sitemap to turn into xhtml:link rows.
 * @param {unknown} posts
 * @param {{origin?: unknown, defaultLocale?: unknown, languages?: unknown, pathFor?: (language: string, slug: string) => string|null}} [options]
 * @returns {{id: string, alternates: {hreflang: string, href: string}[]}[]}
 */
export function sitemapAlternates(posts, options = {}) {
    const out = [];
    const list = Array.isArray(posts) ? posts : [];
    for (const post of list) {
        if (!isPostPublic(post))
            continue;
        out.push({ id: post.id, alternates: postAlternates(post, options) });
    }
    return out;
}
