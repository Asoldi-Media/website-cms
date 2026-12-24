/**
 * `cms.site.json` from Website Creator Step 3, read-only at runtime.
 * Lists are seeded once; forms carry destination and field map; pages carry kind and slot map.
 * Field keys match website-creator `lib/cms-hookup/field-schema.js`.
 */
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { CONTENT_SEED_CONTRACT } from './cms-slot-contract.js';
import { FORM_PURPOSES, FUNNEL_MODES, PAGE_KINDS, ROUTE_KEYS, SCHEMA_KEYS, SEED_DESTINATION_TYPES, pageKindsForSeedVersion, } from './capabilities.js';
import { emptySlotMap, normalizeSlotMap } from './slot-map.js';
import { normalizeCatalogType, resolveCatalogType } from './catalog.js';
export { FORM_PURPOSES, PAGE_KINDS, SCHEMA_KEYS };
export const DESTINATION_TYPES = SEED_DESTINATION_TYPES;
function text(value = '') {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}
/** One cms.site.json list, or null without a name. */
export function normalizeSeedList(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const name = text(raw.name);
    if (!name)
        return null;
    return {
        id: text(raw.id),
        name,
        slug: text(raw.slug) || name.toLowerCase().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
        description: text(raw.description),
    };
}
const CONSENT_EVIDENCE_KEYS = ['label', 'termsLabel', 'formHeading', 'buttonText', 'route', 'source'];
const CONSENT_EVIDENCE_MAX = 1000;
/**
 * `consentEvidence` from Website Creator (2.3.0): what the visitor saw when submitting a bound form —
 * the consent box text, the terms box text, the form heading and the button text. Text only; absent on older seeds.
 */
export function normalizeConsentEvidence(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const out = {};
    for (const key of CONSENT_EVIDENCE_KEYS)
        out[key] = text(raw[key]).slice(0, CONSENT_EVIDENCE_MAX);
    return out;
}
function consentEvidenceEntry(raw) {
    const evidence = normalizeConsentEvidence(raw);
    return evidence ? { consentEvidence: evidence } : {};
}
/** One cms.site.json form binding. Unknown field targets are dropped. */
export function normalizeSeedForm(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const id = text(raw.id);
    if (!id)
        return null;
    const destType = DESTINATION_TYPES.includes(text(raw.destination?.type)) ? text(raw.destination.type) : 'inbox';
    const fieldMap = {};
    for (const [key, value] of Object.entries(raw.fieldMap || {})) {
        const k = text(key);
        const v = text(value);
        if (k && SCHEMA_KEYS.includes(v))
            fieldMap[k] = v;
    }
    return {
        id,
        label: text(raw.label) || id,
        purpose: FORM_PURPOSES.includes(text(raw.purpose)) ? text(raw.purpose) : 'other',
        destination: { type: destType, listId: text(raw.destination?.listId) },
        fieldMap,
        notify: raw.notify === true,
        successMessage: text(raw.successMessage),
        fields: (Array.isArray(raw.fields) ? raw.fields : [])
            .map((f) => ({
            key: text(f?.key),
            name: text(f?.name) || text(f?.key),
            type: text(f?.type),
            label: text(f?.label),
            required: f?.required === true,
        }))
            .filter((f) => f.key),
        pages: [...new Set((Array.isArray(raw.pages) ? raw.pages : []).map(text).filter(Boolean))],
        reviewed: raw.reviewed === true,
        ...consentEvidenceEntry(raw.consentEvidence),
    };
}
/** One cms.site.json page, including its slot map. A version 2 seed (`seedVersion` 2) also keeps its page-system fields. */
export function normalizeSeedPage(raw, { seedVersion = 1 } = {}) {
    if (!raw || typeof raw !== 'object')
        return null;
    const route = text(raw.route);
    if (!route)
        return null;
    const kinds = pageKindsForSeedVersion(seedVersion);
    const kind = kinds.includes(text(raw.kind)) ? text(raw.kind) : 'other';
    const page = {
        route,
        title: text(raw.title),
        navLabel: text(raw.navLabel),
        kind,
        isTemplate: raw.isTemplate === true || kind === 'blog-post' || kind === 'product-page',
        inNav: kind === 'blog-post' || kind === 'product-page' ? raw.inNav === true : raw.inNav !== false,
        slots: normalizeSlotMap(raw.slots || emptySlotMap()),
    };
    if (Number(seedVersion) < 2)
        return page;
    const pageType = token(raw.pageType, 60);
    if (pageType)
        page.pageType = pageType;
    const entity = token(raw.entity, 40);
    if (entity)
        page.entity = entity;
    const kindSource = token(raw.kindSource, 20);
    if (kindSource)
        page.kindSource = kindSource;
    const binding = plainJson(raw.binding, 8 * 1024);
    if (binding && !Array.isArray(binding))
        page.binding = binding;
    return page;
}
const CATALOG_SOURCES = Object.freeze(['live', 'hub', 'bundle', 'html']);
function normalizeSeedCatalog(raw, { seedVersion = 1 } = {}) {
    if (!raw || typeof raw !== 'object')
        return null;
    const products = Array.isArray(raw.products) ? raw.products : [];
    const categories = Array.isArray(raw.categories) ? raw.categories : [];
    const source = Number(seedVersion) >= 2 && CATALOG_SOURCES.includes(text(raw.source)) ? text(raw.source) : '';
    const confirmedAt = Number(seedVersion) >= 2 ? isoTime(raw.confirmedAt) : '';
    if (!products.length && !source && !confirmedAt)
        return null;
    const catalog = {
        catalogType: resolveCatalogType(raw.catalogType),
        categories,
        products,
    };
    if (source)
        catalog.source = source;
    if (confirmedAt)
        catalog.confirmedAt = confirmedAt;
    return catalog;
}
// ---- Seed version 2 fields (each one is dropped, never thrown, when it is not valid) ----------------------------
const SEO_MAX_BYTES = 64 * 1024;
const PUBLISH_TARGETS = Object.freeze(['staging', 'production']);
const PRICE_POSITIONS = Object.freeze(['prefix', 'suffix']);
const PRICE_THOUSANDS = Object.freeze(['space', 'dot', 'comma', 'apostrophe', 'none']);
/** Trimmed text of a string value; anything else is ''. */
function str(value) {
    return typeof value === 'string' ? text(value) : '';
}
function obj(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
/** A short word: letters, digits, dot, dash or underscore. */
function token(value, max) {
    const out = text(value);
    return out && out.length <= max && /^[\w.-]+$/.test(out) ? out : '';
}
function isoTime(value) {
    const out = text(value);
    return out && out.length <= 40 && Number.isFinite(Date.parse(out)) ? out : '';
}
function version(value) {
    const out = text(value);
    return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(out) && out.length <= 40 ? out : '';
}
function sha256Text(value) {
    const out = text(value);
    return /^sha256:[0-9a-f]{64}$/.test(out) ? out : '';
}
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR = /^rgba?\(\s*\d{1,3}%?\s*,?\s*\d{1,3}%?\s*,?\s*\d{1,3}%?\s*(?:[,/]\s*(?:\d{1,3}%|[01]?(?:\.\d+)?))?\s*\)$/i;
/** `#rgb`, `#rrggbb`, `#rrggbbaa` or `rgb()`/`rgba()`; anything else is ''. */
function color(value) {
    const out = text(value);
    return out.length <= 40 && (HEX_COLOR.test(out) || RGB_COLOR.test(out)) ? out : '';
}
/** A CSS value of at most `max` characters that cannot leave its declaration. */
function cssText(value, max = 120) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    const out = str(value);
    if (!out || out.length > max)
        return '';
    if (/[<>{};\\]|url\s*\(|expression\s*\(|@import/i.test(out))
        return '';
    return out;
}
/** A class attribute value of at most 200 characters ('' allowed). */
function classText(value) {
    if (typeof value !== 'string')
        return null;
    const out = text(value);
    return out.length <= 200 && !/["'<>`=]/.test(out) ? out : null;
}
/** A site path such as /produkter/:slug: no /api or /admin, no query, no `..`. */
function routePath(value, max = 200) {
    const out = text(value);
    if (!out || out.length > max || !out.startsWith('/') || out.startsWith('//'))
        return '';
    if (/\s|[?#\\<>"'`]/.test(out) || out.split('/').includes('..'))
        return '';
    if (/^\/(?:api|admin)(?:\/|$)/i.test(out))
        return '';
    return out;
}
/** A file inside the public folder, as a relative path. */
function publicFile(value) {
    const out = text(value);
    if (!out || out.length > 200 || out.startsWith('/') || !/^[\w./-]+$/.test(out) || out.split('/').includes('..'))
        return '';
    return out;
}
/** A site path or an https URL for an image. */
function assetUrl(value) {
    const out = text(value);
    if (!out || out.length > 500 || /[\s"'<>`\\]/.test(out))
        return '';
    if (out.startsWith('/') && !out.startsWith('//'))
        return out;
    return /^https:\/\/[^/]+/i.test(out) ? out : '';
}
/** A JSON copy of a plain object or array of at most `maxBytes`, or null. */
function plainJson(value, maxBytes) {
    if (value === null || typeof value !== 'object')
        return null;
    let json;
    try {
        json = JSON.stringify(value);
    }
    catch {
        return null;
    }
    if (!json || Buffer.byteLength(json, 'utf8') > maxBytes)
        return null;
    return JSON.parse(json);
}
function strings(value, { max = 50, length = 80 } = {}) {
    return (Array.isArray(value) ? value : [])
        .map((row) => token(row, length))
        .filter(Boolean)
        .slice(0, max);
}
function colorMap(value) {
    const out = {};
    for (const [key, raw] of Object.entries(obj(value) || {}).slice(0, 32)) {
        const valid = /^[a-zA-Z][\w-]{0,39}$/.test(key) ? color(raw) : '';
        if (valid)
            out[key] = valid;
    }
    return out;
}
function cssMap(value, keys) {
    const out = {};
    const src = obj(value) || {};
    for (const key of keys) {
        const valid = cssText(src[key]);
        if (valid !== '')
            out[key] = valid;
    }
    return out;
}
function withEntries(value) {
    return value && Object.keys(value).length ? value : null;
}
function normalizeContract(raw) {
    const src = obj(raw) || {};
    const wanted = Number(src.version);
    return {
        version: Number.isInteger(wanted) && wanted >= 2 ? wanted : 2,
        minCms: version(src.minCms),
    };
}
function normalizeSeedSite(raw, { seedVersion }) {
    const src = obj(raw) || {};
    const site = {
        name: text(src.name),
        language: text(src.language),
        domain: text(src.domain),
    };
    if (seedVersion < 2)
        return site;
    const locale = text(src.locale);
    if (/^[a-zA-Z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale) && locale.length <= 35)
        site.locale = locale;
    const currency = text(src.currency).toUpperCase();
    if (/^[A-Z]{3}$/.test(currency))
        site.currency = currency;
    const country = text(src.country).toUpperCase();
    if (/^[A-Z]{2}$/.test(country))
        site.country = country;
    return site;
}
function normalizeBrand(raw) {
    const src = obj(raw);
    if (!src)
        return null;
    const brand = {};
    const name = str(src.name).slice(0, 120);
    if (name)
        brand.name = name;
    const logo = assetUrl(src.logo);
    if (logo)
        brand.logo = logo;
    const logoText = str(src.logoText).slice(0, 60);
    if (logoText)
        brand.logoText = logoText;
    const colors = colorMap(src.colors);
    if (Object.keys(colors).length)
        brand.colors = colors;
    return withEntries(brand);
}
function normalizePublish(raw) {
    const src = obj(raw);
    if (!src)
        return null;
    const publish = {};
    if (PUBLISH_TARGETS.includes(text(src.target)))
        publish.target = text(src.target);
    const at = isoTime(src.at);
    if (at)
        publish.at = at;
    return withEntries(publish);
}
function normalizeRoutes(raw) {
    const src = obj(raw);
    if (!src)
        return null;
    const routes = {};
    for (const key of ROUTE_KEYS) {
        const path = routePath(src[key]);
        if (path)
            routes[key] = path;
    }
    const aliases = {};
    for (const [from, key] of Object.entries(obj(src.aliases) || {}).slice(0, 500)) {
        const path = routePath(from, 300);
        if (path && ROUTE_KEYS.includes(text(key)))
            aliases[path] = text(key);
    }
    routes.aliases = aliases;
    return routes;
}
function normalizeShell(raw) {
    const src = obj(raw);
    const file = publicFile(src?.file);
    if (!file)
        return null;
    const shell = { file };
    const hash = sha256Text(src.hash);
    if (hash)
        shell.hash = hash;
    const source = token(src.source, 40);
    if (source)
        shell.source = source;
    const sourceRoute = routePath(src.sourceRoute);
    if (sourceRoute)
        shell.sourceRoute = sourceRoute;
    if (Array.isArray(src.chromeKeys))
        shell.chromeKeys = strings(src.chromeKeys);
    if (typeof src.allowDerived === 'boolean')
        shell.allowDerived = src.allowDerived;
    const offset = Number(src.headerOffsetPx);
    if (src.headerOffsetPx !== undefined && Number.isFinite(offset) && offset >= 0 && offset <= 2000)
        shell.headerOffsetPx = offset;
    const qa = plainJson(src.qa, 4 * 1024);
    if (qa && !Array.isArray(qa))
        shell.qa = qa;
    return shell;
}
function normalizePriceFormat(raw) {
    const src = obj(raw);
    if (!src)
        return null;
    const out = {};
    const symbol = str(src.symbol);
    if (symbol && symbol.length <= 8 && !/[<>{};\\]/.test(symbol))
        out.symbol = symbol;
    if (PRICE_POSITIONS.includes(text(src.position)))
        out.position = text(src.position);
    const decimals = Number(src.decimals);
    if (src.decimals !== undefined && Number.isInteger(decimals) && decimals >= 0 && decimals <= 4)
        out.decimals = decimals;
    if (typeof src.dash === 'boolean')
        out.dash = src.dash;
    if (PRICE_THOUSANDS.includes(text(src.thousands)))
        out.thousands = text(src.thousands);
    const samples = Number(src.samples);
    if (src.samples !== undefined && Number.isInteger(samples) && samples >= 0)
        out.samples = samples;
    return withEntries(out);
}
function normalizeTheme(raw) {
    const src = obj(raw);
    if (!src)
        return null;
    const theme = {};
    const colors = colorMap(src.colors);
    if (Object.keys(colors).length)
        theme.colors = colors;
    const fonts = cssMap(src.fonts, ['body', 'heading']);
    const weight = Number(src.fonts?.headingWeight);
    if (Number.isInteger(weight) && weight >= 100 && weight <= 1000)
        fonts.headingWeight = weight;
    if (Object.keys(fonts).length)
        theme.fonts = fonts;
    for (const key of ['radius', 'controlHeight', 'containerMax']) {
        const value = cssText(src[key]);
        if (value !== '')
            theme[key] = value;
    }
    const button = cssMap(src.button, ['textTransform', 'letterSpacing', 'fontWeight', 'padding']);
    if (Object.keys(button).length)
        theme.button = button;
    const classes = {};
    for (const [key, value] of Object.entries(obj(src.classes) || {}).slice(0, 20)) {
        const valid = /^[a-zA-Z]\w{0,39}$/.test(key) ? classText(value) : null;
        if (valid !== null)
            classes[key] = valid;
    }
    if (Object.keys(classes).length)
        theme.classes = classes;
    const classesQa = plainJson(src.classesQa, 4 * 1024);
    if (classesQa && !Array.isArray(classesQa))
        theme.classesQa = classesQa;
    const priceFormat = normalizePriceFormat(src.priceFormat);
    if (priceFormat)
        theme.priceFormat = priceFormat;
    return withEntries(theme);
}
function featureMap(raw, { dotted }) {
    const out = {};
    for (const [key, value] of Object.entries(obj(raw) || {}).slice(0, 200)) {
        const okKey = dotted ? /^[a-zA-Z][\w-]*(?:\.[\w-]+)*$/.test(key) && key.length <= 80 : /^[a-zA-Z]\w{0,39}$/.test(key);
        if (!okKey)
            continue;
        if (typeof value === 'boolean')
            out[key] = value;
        else if (dotted && typeof value === 'string' && text(value).length <= 40)
            out[key] = text(value);
    }
    return out;
}
function normalizeSetup(raw) {
    const src = obj(raw);
    if (!src)
        return null;
    const setup = {};
    const rev = Number(src.rev);
    if (src.rev !== undefined && Number.isInteger(rev) && rev >= 0)
        setup.rev = rev;
    const source = token(src.source, 40);
    if (source)
        setup.source = source;
    const specHash = text(src.specHash);
    if (specHash && specHash.length <= 100 && /^[\w:.-]+$/.test(specHash))
        setup.specHash = specHash;
    const tier = token(src.tier, 60);
    if (tier)
        setup.tier = tier;
    const catalogType = normalizeCatalogType(src.catalogType);
    if (catalogType)
        setup.catalogType = catalogType;
    const features = obj(src.features);
    if (features) {
        setup.features = {
            legacy: featureMap(features.legacy, { dotted: false }),
            tree: featureMap(features.tree, { dotted: true }),
        };
    }
    const sections = plainJson(src.sections, 64 * 1024);
    if (sections && !Array.isArray(sections))
        setup.sections = sections;
    // Fields the settings applier and the fallback config read from the seed's copy of the settings spec.
    if (Array.isArray(src.force))
        setup.force = strings(src.force, { max: 50, length: 80 });
    const featureSpec = plainJson(src.featureSpec, 64 * 1024);
    if (featureSpec && !Array.isArray(featureSpec))
        setup.featureSpec = featureSpec;
    if (obj(src.legacyFeatures))
        setup.legacyFeatures = featureMap(src.legacyFeatures, { dotted: false });
    return withEntries(setup);
}
function normalizeFunnel(raw) {
    const src = obj(raw);
    if (!src)
        return null;
    const funnel = {};
    for (const key of ROUTE_KEYS) {
        const row = obj(src[key]);
        const mode = text(row?.mode);
        if (!row || !FUNNEL_MODES.includes(mode))
            continue;
        funnel[key] = { mode };
        const route = routePath(row.route);
        if (route)
            funnel[key].route = route;
    }
    return funnel;
}
function normalizeSeo(raw) {
    const seo = plainJson(raw, SEO_MAX_BYTES);
    return seo && !Array.isArray(seo) ? seo : null;
}
/** Content contract block; the same for every seed version. */
function normalizeSeedContent(raw) {
    return {
        cmsSlotAttr: text(raw?.cmsSlotAttr) || CONTENT_SEED_CONTRACT.cmsSlotAttr,
        injectOrder: Array.isArray(raw?.injectOrder) && raw.injectOrder.length
            ? raw.injectOrder.map(text).filter(Boolean)
            : [...CONTENT_SEED_CONTRACT.injectOrder],
        asoldiHydratorSkipsCmsSlots: raw?.asoldiHydratorSkipsCmsSlots !== false,
    };
}
/** The `version` a seed is read as: 2 or higher only when it says so. */
export function siteSeedVersion(raw) {
    return Number(raw?.version) || 1;
}
/**
 * Full cms.site.json with defaults for anything missing. A version 1 seed (or no version) gives exactly what earlier
 * CMS versions gave. A version 2 seed also keeps `contract`, `brand`, `publish`, `routes`, `shell`, `theme`, `setup`,
 * `funnel`, the page-system fields of each page, the catalog source, `seo` (an object of at most 64 KB, checked by
 * the SEO validator where it is read), `keptFromLive` and `blog` (page size, and category links).
 */
export function normalizeSiteSeed(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const seedVersion = siteSeedVersion(src);
    const pages = (Array.isArray(src.pages) ? src.pages : []).map((page) => normalizeSeedPage(page, { seedVersion })).filter(Boolean);
    if (seedVersion < 2) {
        return {
            version: seedVersion,
            generatedAt: text(src.generatedAt),
            site: normalizeSeedSite(src.site, { seedVersion }),
            sourceStep: text(src.sourceStep),
            lists: (Array.isArray(src.lists) ? src.lists : []).map(normalizeSeedList).filter(Boolean),
            forms: (Array.isArray(src.forms) ? src.forms : []).map(normalizeSeedForm).filter(Boolean),
            pages,
            catalog: normalizeSeedCatalog(src.catalog),
            content: normalizeSeedContent(src.content),
        };
    }
    const seed = {
        version: seedVersion,
        contract: normalizeContract(src.contract),
        generatedAt: text(src.generatedAt),
        site: normalizeSeedSite(src.site, { seedVersion }),
    };
    const brand = normalizeBrand(src.brand);
    if (brand)
        seed.brand = brand;
    const publish = normalizePublish(src.publish);
    if (publish)
        seed.publish = publish;
    seed.sourceStep = text(src.sourceStep);
    const routes = normalizeRoutes(src.routes);
    if (routes)
        seed.routes = routes;
    const shell = normalizeShell(src.shell);
    if (shell)
        seed.shell = shell;
    const theme = normalizeTheme(src.theme);
    if (theme)
        seed.theme = theme;
    const setup = normalizeSetup(src.setup);
    if (setup)
        seed.setup = setup;
    const funnel = normalizeFunnel(src.funnel);
    if (funnel)
        seed.funnel = funnel;
    seed.lists = (Array.isArray(src.lists) ? src.lists : []).map(normalizeSeedList).filter(Boolean);
    seed.forms = (Array.isArray(src.forms) ? src.forms : []).map(normalizeSeedForm).filter(Boolean);
    seed.pages = pages;
    seed.catalog = normalizeSeedCatalog(src.catalog, { seedVersion });
    seed.content = normalizeSeedContent(src.content);
    const seo = normalizeSeo(src.seo);
    if (seo)
        seed.seo = seo;
    // Blog listing options. pageSize stays a whole number from 1 to 100.
    // categoryLinks is a boolean only. A blog object that omits it defaults to true now that
    // category archives exist. An explicit false stays false. A seed with no blog object
    // keeps the field absent, including a version 1 seed and the 1.x migrator.
    const blogSrc = obj(src.blog);
    if (blogSrc) {
        const blog = {};
        const blogPageSize = Math.floor(Number(blogSrc.pageSize));
        if (blogPageSize >= 1 && blogPageSize <= 100)
            blog.pageSize = blogPageSize;
        if (blogSrc.categoryLinks === false)
            blog.categoryLinks = false;
        else if (blogSrc.categoryLinks === true || !Object.prototype.hasOwnProperty.call(blogSrc, 'categoryLinks'))
            blog.categoryLinks = true;
        if (Object.keys(blog).length)
            seed.blog = blog;
    }
    const keptFromLive = strings(src.keptFromLive, { max: 20, length: 40 });
    if (keptFromLive.length)
        seed.keptFromLive = keptFromLive;
    return seed;
}
/** Seed with no lists, forms, or pages. */
export function emptySiteSeed() {
    return normalizeSiteSeed({});
}
/**
 * sha256 of the raw `cms.site.json` bytes with CRLF turned into LF, as `sha256:<hex>`. Never computed from a parsed
 * or normalized seed, so keys a reader drops cannot change it. The creator hashes the bytes it publishes the same way.
 */
export function seedFileHash(buffer) {
    const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer ?? ''), 'utf8');
    const out = Buffer.alloc(bytes.length);
    let length = 0;
    for (let i = 0; i < bytes.length; i += 1) {
        if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a)
            continue;
        out[length] = bytes[i];
        length += 1;
    }
    return `sha256:${createHash('sha256').update(out.subarray(0, length)).digest('hex')}`;
}
/** Where the CMS looks for `cms.site.json`, in order: an explicit path, then CMS_SITE_SEED, then ./cms.site.json. */
export function siteSeedFileCandidates({ siteSeedPath } = {}) {
    return [siteSeedPath, process.env.CMS_SITE_SEED, join(process.cwd(), 'cms.site.json')].filter(Boolean);
}
/**
 * The seed file the CMS loads: the first candidate that exists and reads as a seed, as { file, bytes, seed } with
 * the raw bytes and the normalized seed; null when none does. A candidate that is not valid JSON is skipped, so
 * loadSiteSeed and the health hash always name the same file.
 */
export function readSiteSeedFile({ siteSeedPath } = {}) {
    for (const candidate of siteSeedFileCandidates({ siteSeedPath })) {
        try {
            if (!existsSync(candidate))
                continue;
            const bytes = readFileSync(candidate);
            return { file: candidate, bytes, seed: normalizeSiteSeed(JSON.parse(bytes.toString('utf8'))) };
        }
        catch {
            // try next
        }
    }
    return null;
}
/** The `cms.site.json` file the CMS reads (see readSiteSeedFile); '' when none exists or none reads as a seed. */
export function resolveSiteSeedFile({ siteSeedPath } = {}) {
    return readSiteSeedFile({ siteSeedPath })?.file || '';
}
/** seedFileHash of the bytes each seed loadSiteSeed returned was read from. */
const loadedSeedHashes = new WeakMap();
/**
 * Load the seed from an explicit object, an explicit path, or the conventional
 * `cms.site.json` in the process cwd (where server.js lives on Hostinger).
 */
export function loadSiteSeed({ siteSeed, siteSeedPath } = {}) {
    if (siteSeed && typeof siteSeed === 'object')
        return normalizeSiteSeed(siteSeed);
    const found = readSiteSeedFile({ siteSeedPath });
    if (!found)
        return emptySiteSeed();
    loadedSeedHashes.set(found.seed, seedFileHash(found.bytes));
    return found.seed;
}
/**
 * seedFileHash of the file bytes `seed` was loaded from by loadSiteSeed, read in the same pass as the seed itself, so
 * it always describes the seed the CMS serves even after the file changes on disk. '' for a seed that did not come
 * from a file (an object, or no file).
 */
export function loadedSiteSeedHash(seed) {
    return (seed && typeof seed === 'object' && loadedSeedHashes.get(seed)) || '';
}
