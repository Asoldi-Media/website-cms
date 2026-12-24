/**
 * Closed feeler list Website Creator Step 3 binds to: contract v2.
 * Append-only: a name is never renamed or removed, and new names go to the end of their list.
 * Every name added after contract v1 has a row in test/fixtures/contract-v2-requests.json and is listed in
 * CONTRACT_HISTORY (docs/cms-contract.md explains how to append).
 * Slot names stay in lockstep with website-creator `lib/cms-content/slot-contract.js`.
 */
import { readFileSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { CMS_SLOT_ATTR, CMS_WHEN_ATTR, PUBLIC_SCRIPT_INJECT_ORDER, CONTENT_SEED_CONTRACT } from './cms-slot-contract.js';
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
/** The contract number changes only when the seed or HTML format changes meaning; appends ride minor releases. */
export const CONTRACT_VERSION = 2;
/** Highest `cms.site.json` version this CMS reads. */
export const SEED_VERSION = 2;
/** Version from this package's package.json, or 0.0.0. */
export function cmsPackageVersion() {
    try {
        const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
        return String(pkg.version || '').trim() || '0.0.0';
    }
    catch {
        return '0.0.0';
    }
}
const freezeAll = (rows) => Object.freeze(rows.map((row) => Object.freeze(row)));
export const FORM_PURPOSES = Object.freeze([
    'newsletter',
    'contact',
    'booking',
    'order',
    'search',
    'login',
    'other',
]);
/** Destinations Maker may assign, including ignore (not stored in cms.site.json). */
export const DESTINATION_TYPES = Object.freeze(['list', 'inbox', 'ignore']);
/** Destinations that may appear on a live seed form. */
export const SEED_DESTINATION_TYPES = Object.freeze(['list', 'inbox']);
const PAGE_KINDS_V1 = Object.freeze([
    'home',
    'about',
    'services',
    'menu',
    'pricing',
    'gallery',
    'faq',
    'contact',
    'blog-index',
    'blog-post',
    'product-index',
    'product-page',
    'cta',
    'legal',
    'other',
]);
/** 2.3.0: page kinds the site classifier can tell apart and the CMS acts on. */
const PAGE_KINDS_2_3 = Object.freeze([
    'product-category',
    'service-detail',
    'portfolio',
    'project',
    'team',
    'team-member',
    'cart',
    'checkout',
    'order-confirmation',
    'account',
    'booking',
    'quote',
    'search',
    'thank-you',
    '404',
    'utility',
    'landing',
    'blog-category',
    'blog-tag',
]);
export const PAGE_KINDS = Object.freeze([...PAGE_KINDS_V1, ...PAGE_KINDS_2_3]);
/** Page kinds a seed of this version may carry; a version 1 seed keeps the version 1 list. */
export function pageKindsForSeedVersion(version) {
    return Number(version) >= 2 ? PAGE_KINDS : PAGE_KINDS_V1;
}
export const LEAD_SCHEMA = Object.freeze([
    { key: 'email', label: 'E-mail', required: true },
    { key: 'name', label: 'Full name' },
    { key: 'firstName', label: 'First name' },
    { key: 'lastName', label: 'Last name' },
    { key: 'sms', label: 'Phone / SMS' },
    { key: 'whatsapp', label: 'WhatsApp' },
    { key: 'language', label: 'Language' },
    { key: 'marketingAccept', label: 'Marketing consent' },
    { key: 'message', label: 'Message' },
    { key: 'subject', label: 'Subject' },
    { key: 'company', label: 'Company' },
    { key: 'extra', label: 'Keep as extra field' },
    { key: 'skip', label: 'Do not store' },
    /** 2.3.0: a terms or privacy checkbox. Stored on the lead as `termsAcceptedAt`; never marketing consent. */
    { key: 'termsAccept', label: 'Terms/privacy accepted' },
]);
export const INBOX_SCHEMA = Object.freeze([
    { key: 'email', label: 'E-mail (reply-to)' },
    { key: 'name', label: 'Name' },
    { key: 'sms', label: 'Phone' },
    { key: 'subject', label: 'Subject' },
    { key: 'message', label: 'Message' },
    { key: 'company', label: 'Company' },
    { key: 'extra', label: 'Keep as extra field' },
    { key: 'skip', label: 'Do not store' },
]);
export const SCHEMA_KEYS = Object.freeze([
    ...new Set([...LEAD_SCHEMA, ...INBOX_SCHEMA].map((row) => row.key)),
]);
const PRODUCT_SLOTS_V1 = Object.freeze([
    'product.name',
    'product.subtitle',
    'product.image',
    'product.price',
    'product.comparePrice',
    'product.contactInsteadOfPrice',
    'product.description',
    'product.included',
    'product.allergens',
    'product.extraTexts',
    'product.extraOptions',
    'product.cta',
    'product.stockQty',
    'product.soldOut',
    'product.category',
    'product.href',
]);
const POST_SLOTS_V1 = Object.freeze([
    'post.title',
    'post.slug',
    'post.authorName',
    'post.publishedAt',
    'post.body',
    'post.href',
]);
const LISTING_SLOTS_V1 = Object.freeze([
    'listing.item',
    'listing.empty',
    'listing.item.name',
    'listing.item.image',
    'listing.item.price',
    'listing.item.href',
    'listing.item.excerpt',
    'listing.item.date',
    'listing.item.author',
]);
const PRODUCT_SLOTS_2_3 = Object.freeze(['product.buy', 'product.related']);
const POST_SLOTS_2_3 = Object.freeze(['post.excerpt', 'post.featuredImage']);
const LISTING_SLOTS_2_3 = Object.freeze([
    'listing.item.cta',
    'listing.item.category',
    'listing.item.comparePrice',
    'listing.item.soldOut',
    'listing.group',
    'listing.group.name',
    'listing.filter',
]);
export const PRODUCT_SLOTS = Object.freeze([...PRODUCT_SLOTS_V1, ...PRODUCT_SLOTS_2_3]);
export const POST_SLOTS = Object.freeze([...POST_SLOTS_V1, ...POST_SLOTS_2_3]);
export const LISTING_SLOTS = Object.freeze([...LISTING_SLOTS_V1, ...LISTING_SLOTS_2_3]);
/** 2.3.0: header cart badge and link, cart total and the cart's cross-sell list. */
export const CART_SLOTS = Object.freeze(['cart.count', 'cart.link', 'cart.total', 'cart.crossSell']);
/** 2.3.0: the page title banner of a page the CMS renders inside the site's own chrome. */
export const PAGE_SLOTS = Object.freeze(['page.title']);
/** 2.3.0: where a template places the short privacy notice itself (else the forms runtime adds it under the form). */
export const LEGAL_SLOTS = Object.freeze(['legal.privacyNotice']);
/** Every slot. Version 1 slots keep their order; later slots are appended. */
export const ALL_CMS_SLOTS = Object.freeze([
    ...PRODUCT_SLOTS_V1,
    ...POST_SLOTS_V1,
    ...LISTING_SLOTS_V1,
    ...PRODUCT_SLOTS_2_3,
    ...POST_SLOTS_2_3,
    ...LISTING_SLOTS_2_3,
    ...CART_SLOTS,
    ...PAGE_SLOTS,
    ...LEGAL_SLOTS,
]);
/** Values of `data-cms-command`: a click on the element runs the command (the CMS sets a working href too). */
export const CMS_COMMANDS = Object.freeze(['cart.add', 'cart.open', 'checkout.start', 'account.open', 'booking.open']);
/** Values of `data-cms-region`: the element whose content a CMS page replaces at render time. */
export const CMS_REGIONS = Object.freeze(['main']);
/** Values of `data-cms-when`, separated by `|`: the catalog type or shop state an element is shown for. */
export const CMS_WHEN_VALUES = Object.freeze(['normal', 'tiers', 'menu', 'all', 'sell', 'display', 'closed', 'accounts', 'bookings']);
/**
 * Every `data-cms-*` attribute the CMS runtimes read or write, or the creator writes. `values` is a list or the name
 * of the export that holds the list; `pattern` is a regular expression the value must match; `separator` splits a value
 * into several.
 */
export const CMS_ATTRIBUTES = Object.freeze({
    'data-cms-slot': Object.freeze({ values: 'ALL_CMS_SLOTS', note: 'content slot the CMS fills' }),
    'data-cms-when': Object.freeze({ values: CMS_WHEN_VALUES, separator: '|', note: 'shown only for these catalog types or shop states' }),
    'data-cms-form': Object.freeze({ note: 'id of a form bound in cms.site.json' }),
    'data-cms-destination': Object.freeze({ note: 'destination type of a bound form' }),
    'data-cms-success': Object.freeze({ note: 'success message of a bound form' }),
    'data-cms-synthetic': Object.freeze({ note: 'a form the CMS builds from a block that is not a form element' }),
    'data-cms-action': Object.freeze({ note: 'submit URL of a synthetic form; never used for commands' }),
    'data-cms-state': Object.freeze({ values: Object.freeze(['idle', 'sending', 'done']), note: 'set by the forms runtime' }),
    'data-cms-region': Object.freeze({ values: CMS_REGIONS, note: 'content a CMS page replaces at render time' }),
    'data-cms-command': Object.freeze({ values: CMS_COMMANDS, note: 'storefront command run on click' }),
    'data-cms-product': Object.freeze({ note: 'product id a command acts on' }),
    'data-cms-variant': Object.freeze({ note: 'variant id a command acts on' }),
    'data-cms-qty': Object.freeze({ note: 'quantity a command adds' }),
    'data-cms-then': Object.freeze({ values: Object.freeze(['stay', 'cart', 'checkout']), note: 'where the visitor goes after cart.add' }),
    'data-cms-item': Object.freeze({ pattern: '^product:[\\w-]+$', note: 'pins a block to one catalog item' }),
    'data-cms-listing': Object.freeze({ note: 'listing query: source=catalog|posts&category=&ids=&limit=&group=category' }),
    'data-cms-listing-extra': Object.freeze({ note: 'static sibling cards removed when the listing has items' }),
    'data-cms-missing': Object.freeze({ values: Object.freeze(['hide', 'keep']), note: 'what happens to a slot with no data' }),
    'data-cms-page-kind': Object.freeze({ values: 'PAGE_KINDS', note: 'older name of data-asoldi-page-kind' }),
    'data-cms-shell-route': Object.freeze({ note: 'set on the shell body: the route whose site edits apply to the chrome' }),
    'data-cms-ssr': Object.freeze({ note: 'set by the server on <html> when it filled the page' }),
    'data-cms-product-id': Object.freeze({ note: 'product id on a product block, read by the visual editor' }),
    'data-cms-injected': Object.freeze({ note: 'wrapper the creator adds around content it inserted; the runtime ignores it' }),
    'data-cms-privacy-line': Object.freeze({ note: 'privacy line the forms runtime adds to a bound newsletter form, or a slot that holds it' }),
});
/** Keys of `cms.site.json` `routes` (and of `funnel`). A key is added only together with its renderer. */
export const ROUTE_KEYS_2_3 = Object.freeze([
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
    'notFound',
]);
/** Route keys appended for 2.4.0: the generated legal pages, then the partner page. */
export const ROUTE_KEYS_2_4 = Object.freeze(['legalTerms', 'legalPrivacy', 'legalCookies', 'partners']);
/** Route keys appended after 2.4.0, each one together with the page that renders it. */
export const ROUTE_KEYS_LATER = Object.freeze(['blogCategory']);
/** Every route key, in order: the 2.3 keys, then the keys appended since. */
export const ROUTE_KEYS = Object.freeze([...ROUTE_KEYS_2_3, ...ROUTE_KEYS_2_4, ...ROUTE_KEYS_LATER]);
/** `funnel.<step>.mode`: bind the template's own page, synthesize one in the shell, or keep the page as it is. */
export const FUNNEL_MODES = Object.freeze(['bind', 'synthesize', 'keep']);
/** Shop modes: sell, show without selling, closed, or no shop. */
export const SHOP_MODES = Object.freeze(['sell', 'display', 'closed', 'none']);
/** SEO behaviour a seed can rely on. */
export const SEO_FEELERS = Object.freeze(['seo.contentHead', 'seo.sitemap', 'seo.robots', 'seo.hostGuard', 'seo.redirects']);
/** `seo` block version this CMS reads. */
export const SEO_SEED_VERSION = 1;
/**
 * Feeler names of the `seo` block. No `seo.` prefix, so they are not feature-tree keys.
 * Append-only: a name is never renamed or removed, and new names go at the end.
 */
export const SEO_SEED_FEELERS = Object.freeze(['contentHead', 'sitemap', 'robots', 'hostGuard', 'redirects']);
const ADMIN_CONTENT_ENDPOINTS_V1 = [
    { id: 'posts.admin.list', method: 'GET', path: '/api/cms/admin/posts' },
    { id: 'posts.admin.create', method: 'POST', path: '/api/cms/admin/posts' },
    { id: 'posts.admin.update', method: 'PUT', path: '/api/cms/admin/posts/:id' },
    { id: 'posts.admin.delete', method: 'DELETE', path: '/api/cms/admin/posts/:id' },
    { id: 'pages.list', method: 'GET', path: '/api/cms/pages' },
    { id: 'content.pages', method: 'GET', path: '/api/cms/content-pages' },
    { id: 'site.edits', method: 'GET', path: '/api/cms/site-edits' },
    { id: 'site.edits.draft', method: 'PUT', path: '/api/cms/site-edits/draft' },
    { id: 'site.edits.publish', method: 'POST', path: '/api/cms/site-edits/publish' },
    { id: 'analytics.overview', method: 'GET', path: '/api/cms/analytics/overview' },
];
const since23 = (rows) => rows.map((row) => ({ ...row, since: '2.3.0' }));
const ADMIN_CONTENT_ENDPOINTS_2_3 = since23([
    { id: 'features', method: 'GET', path: '/api/cms/features' },
    { id: 'features.update', method: 'PUT', path: '/api/cms/features' },
]);
export const ADMIN_CONTENT_ENDPOINTS = freezeAll([...ADMIN_CONTENT_ENDPOINTS_V1, ...ADMIN_CONTENT_ENDPOINTS_2_3]);
const PUBLIC_SITE_ENDPOINTS_V1 = [
    { id: 'forms.submit', method: 'POST', path: '/api/cms/forms/:id/submit' },
    { id: 'forms.runtime', method: 'GET', path: '/api/cms/forms-runtime.js' },
    { id: 'catalog.public', method: 'GET', path: '/api/cms/catalog' },
    { id: 'posts.list', method: 'GET', path: '/api/cms/posts' },
    { id: 'posts.one', method: 'GET', path: '/api/cms/posts/:slug' },
    { id: 'content.runtime', method: 'GET', path: '/api/cms/content-runtime.js' },
    { id: 'site.hydrator', method: 'GET', path: '/api/cms/site-hydrator.js' },
    { id: 'site.edits.public', method: 'GET', path: '/api/cms/site-edits/public' },
    { id: 'checkout.page', method: 'GET', path: '/api/cms/checkout?product=:id' },
    { id: 'checkout.start', method: 'POST', path: '/api/cms/checkout' },
];
const STOREFRONT_ENDPOINTS_2_3 = since23([
    { id: 'shop.product', method: 'GET', path: '/api/cms/shop/product/:id' },
    { id: 'shop.slots', method: 'GET', path: '/api/cms/shop/slots' },
    { id: 'cart.add', method: 'POST', path: '/api/cms/cart/add' },
    { id: 'cart.update', method: 'POST', path: '/api/cms/cart/update' },
    { id: 'cart.remove', method: 'POST', path: '/api/cms/cart/remove' },
    { id: 'cart.code', method: 'POST', path: '/api/cms/cart/code' },
    { id: 'cart.code.remove', method: 'POST', path: '/api/cms/cart/code/remove' },
    { id: 'cart.giftcard', method: 'POST', path: '/api/cms/cart/giftcard' },
    { id: 'cart.giftcard.remove', method: 'POST', path: '/api/cms/cart/giftcard/remove' },
    { id: 'cart.options', method: 'POST', path: '/api/cms/cart/options' },
    { id: 'cart.page', method: 'GET', path: '/api/cms/cart' },
    { id: 'cart.json', method: 'GET', path: '/api/cms/cart.json' },
    { id: 'checkout.return', method: 'GET', path: '/api/cms/checkout/return' },
    { id: 'checkout.cancel', method: 'GET', path: '/api/cms/checkout/cancel' },
    { id: 'checkout.notify', method: 'POST', path: '/api/cms/checkout/notify' },
    { id: 'account.page', method: 'GET', path: '/api/cms/account' },
    { id: 'account.login', method: 'POST', path: '/api/cms/account/login' },
    { id: 'account.verify', method: 'GET', path: '/api/cms/account/verify' },
    { id: 'account.verify.submit', method: 'POST', path: '/api/cms/account/verify' },
    { id: 'account.logout', method: 'POST', path: '/api/cms/account/logout' },
    { id: 'account.order', method: 'GET', path: '/api/cms/account/orders/:number' },
    { id: 'account.booking.calendar', method: 'GET', path: '/api/cms/account/bookings/:id.ics' },
    { id: 'account.booking.cancel', method: 'POST', path: '/api/cms/account/bookings/:id/cancel' },
    { id: 'account.subscription.cancel', method: 'POST', path: '/api/cms/account/subscriptions/:id/cancel' },
    { id: 'downloads', method: 'GET', path: '/api/cms/downloads/:token' },
    { id: 'angreskjema', method: 'GET', path: '/api/cms/angreskjema' },
    { id: 'angreskjema.submit', method: 'POST', path: '/api/cms/angreskjema' },
    { id: 'reviews.submit', method: 'POST', path: '/api/cms/reviews' },
    { id: 'health', method: 'GET', path: '/api/cms/health' },
    { id: 'commerce.runtime', method: 'GET', path: '/api/cms/commerce-runtime.js' },
]);
const PLATFORM_ENDPOINTS_2_3 = since23([
    { id: 'features.public', method: 'GET', path: '/api/cms/features/public' },
]);
const EMAIL_ENDPOINTS_2_3 = since23([
    { id: 'cart.recover', method: 'GET', path: '/api/cms/cart/recover' },
    { id: 'email.click', method: 'GET', path: '/api/cms/email/c/:token' },
    { id: 'email.confirm', method: 'GET', path: '/api/cms/email/confirm' },
    { id: 'email.confirm.submit', method: 'POST', path: '/api/cms/email/confirm' },
    { id: 'email.tick', method: 'POST', path: '/api/cms/email/tick' },
    { id: 'email.hubEvent', method: 'POST', path: '/api/cms/email/hub-event' },
]);
const SEO_ENDPOINTS_2_3 = since23([
    { id: 'seo.sitemap', method: 'GET', path: '/sitemap.xml' },
    { id: 'seo.robots', method: 'GET', path: '/robots.txt' },
]);
const PUBLIC_SITE_ENDPOINTS_2_3 = [...STOREFRONT_ENDPOINTS_2_3, ...PLATFORM_ENDPOINTS_2_3, ...EMAIL_ENDPOINTS_2_3, ...SEO_ENDPOINTS_2_3];
const PUBLIC_SITE_ENDPOINTS_LATER = [
    { id: 'email.waitlist', method: 'POST', path: '/api/cms/email/waitlist', since: '2.4.0' },
    { id: 'collections.list', method: 'GET', path: '/api/cms/collections', since: '2.4.0' },
    { id: 'collections.one', method: 'GET', path: '/api/cms/collections/:handle', since: '2.4.0' },
    { id: 'discount.redirect', method: 'GET', path: '/api/cms/discount/:code', since: '2.4.0' },
    { id: 'seo.productFeed', method: 'GET', path: '/api/cms/feeds/google-products.xml', since: '2.4.0' },
];
export const PUBLIC_SITE_ENDPOINTS = freezeAll([...PUBLIC_SITE_ENDPOINTS_V1, ...PUBLIC_SITE_ENDPOINTS_2_3, ...PUBLIC_SITE_ENDPOINTS_LATER]);
const ids = (rows) => Object.freeze(rows.map((row) => row.id));
const ATTRIBUTES_2_3 = Object.freeze(Object.keys(CMS_ATTRIBUTES).filter((name) => name !== CMS_SLOT_ATTR && name !== CMS_WHEN_ATTR));
/**
 * One entry per contract version: the CMS release that first shipped it and, from version 2 on, the names it added
 * (by vocabulary) and the area that asked for each one. The request rows are in test/fixtures/contract-v2-requests.json.
 */
export const CONTRACT_HISTORY = Object.freeze([
    Object.freeze({ version: 1, cms: '1.8.0' }),
    Object.freeze({
        version: 2,
        cms: '2.3.0',
        added: Object.freeze({
            pageKinds: PAGE_KINDS_2_3,
            slots: Object.freeze([...PRODUCT_SLOTS_2_3, ...POST_SLOTS_2_3, ...LISTING_SLOTS_2_3, ...CART_SLOTS, ...PAGE_SLOTS, ...LEGAL_SLOTS]),
            schemaKeys: Object.freeze(['termsAccept']),
            attributes: ATTRIBUTES_2_3,
            commands: CMS_COMMANDS,
            regions: CMS_REGIONS,
            whenValues: CMS_WHEN_VALUES,
            routeKeys: ROUTE_KEYS_2_3,
            funnelModes: FUNNEL_MODES,
            shopModes: SHOP_MODES,
            seoFeelers: SEO_FEELERS,
            publicEndpoints: ids(PUBLIC_SITE_ENDPOINTS_2_3),
            adminEndpoints: ids(ADMIN_CONTENT_ENDPOINTS_2_3),
        }),
        requesters: Object.freeze({
            'site-intelligence': Object.freeze({ pageKinds: PAGE_KINDS_2_3 }),
            binding: Object.freeze({
                slots: Object.freeze([
                    ...PRODUCT_SLOTS_2_3,
                    ...LISTING_SLOTS_2_3.filter((slot) => slot !== 'listing.item.category'),
                    ...CART_SLOTS,
                    ...PAGE_SLOTS,
                ]),
                attributes: ATTRIBUTES_2_3.filter((name) => name !== 'data-cms-privacy-line'),
                commands: CMS_COMMANDS,
                regions: CMS_REGIONS,
                whenValues: CMS_WHEN_VALUES,
                routeKeys: ROUTE_KEYS_2_3,
                funnelModes: FUNNEL_MODES,
                shopModes: SHOP_MODES,
            }),
            content: Object.freeze({ slots: POST_SLOTS_2_3 }),
            commerce: Object.freeze({ slots: Object.freeze(['listing.item.category']) }),
            storefront: Object.freeze({ publicEndpoints: ids(STOREFRONT_ENDPOINTS_2_3) }),
            platform: Object.freeze({ publicEndpoints: ids(PLATFORM_ENDPOINTS_2_3), adminEndpoints: ids(ADMIN_CONTENT_ENDPOINTS_2_3) }),
            email: Object.freeze({ schemaKeys: Object.freeze(['termsAccept']), slots: LEGAL_SLOTS, attributes: Object.freeze(['data-cms-privacy-line']), publicEndpoints: ids(EMAIL_ENDPOINTS_2_3) }),
            seo: Object.freeze({ seoFeelers: SEO_FEELERS, publicEndpoints: ids(SEO_ENDPOINTS_2_3) }),
        }),
    }),
]);
/** Lead schema for list forms, inbox schema otherwise. */
export function schemaForDestination(destinationType) {
    return String(destinationType || '') === 'inbox' ? INBOX_SCHEMA : LEAD_SCHEMA;
}
/** Schema key names for a destination type. */
export function schemaKeys(destinationType) {
    return schemaForDestination(destinationType).map((entry) => entry.key);
}
function attributesView() {
    const out = {};
    for (const [name, spec] of Object.entries(CMS_ATTRIBUTES)) {
        const row = { ...spec };
        if (Array.isArray(spec.values))
            row.values = [...spec.values];
        out[name] = row;
    }
    return out;
}
/** The feeler catalog Maker Step 3 is allowed to bind to. */
export function cmsCapabilities() {
    return {
        contractVersion: CONTRACT_VERSION,
        packageVersion: cmsPackageVersion(),
        formPurposes: [...FORM_PURPOSES],
        destinationTypes: [...DESTINATION_TYPES],
        seedDestinationTypes: [...SEED_DESTINATION_TYPES],
        pageKinds: [...PAGE_KINDS],
        leadSchema: LEAD_SCHEMA.map((row) => ({ ...row })),
        inboxSchema: INBOX_SCHEMA.map((row) => ({ ...row })),
        schemaKeys: [...SCHEMA_KEYS],
        slots: [...ALL_CMS_SLOTS],
        slotAttr: CMS_SLOT_ATTR,
        whenAttr: CMS_WHEN_ATTR,
        injectOrder: [...PUBLIC_SCRIPT_INJECT_ORDER],
        content: { ...CONTENT_SEED_CONTRACT },
        publicEndpoints: PUBLIC_SITE_ENDPOINTS.map((row) => ({ ...row })),
        adminEndpoints: ADMIN_CONTENT_ENDPOINTS.map((row) => ({ ...row })),
        seedVersion: SEED_VERSION,
        attributes: attributesView(),
        commands: [...CMS_COMMANDS],
        regions: [...CMS_REGIONS],
        whenValues: [...CMS_WHEN_VALUES],
        routeKeys: [...ROUTE_KEYS],
        funnelModes: [...FUNNEL_MODES],
        shopModes: [...SHOP_MODES],
        seoFeelers: [...SEO_FEELERS],
        seo: { seedVersion: SEO_SEED_VERSION, feelers: [...SEO_SEED_FEELERS] },
    };
}
/** `product.{name,price}; listing.item.{name}; page.title` for a slot list (grouped by everything before the last dot). */
function groupedSlots(slots) {
    const groups = new Map();
    for (const slot of slots) {
        const dot = slot.lastIndexOf('.');
        const head = slot.slice(0, dot);
        if (!groups.has(head))
            groups.set(head, []);
        groups.get(head).push(slot.slice(dot + 1));
    }
    return [...groups].map(([head, rest]) => (rest.length === 1 ? `${head}.${rest[0]}` : `${head}.{${rest.join(',')}}`)).join(';');
}
/** Closed-vocabulary block for the Step 3 binding model, one line per vocabulary and at most 1,400 characters. */
export function cmsCapabilitiesPromptBlock() {
    const caps = cmsCapabilities();
    const submit = caps.publicEndpoints.find((row) => row.id === 'forms.submit');
    return [
        `CMS contract v${caps.contractVersion} (${caps.packageVersion}). Do not invent HTTP endpoints or any name not listed here.`,
        `Forms: ${submit.method} ${submit.path}; purposes ${caps.formPurposes.join('/')}; destinations list, inbox, ignore.`,
        `List keys: ${caps.leadSchema.map((row) => row.key).join(',')}. Inbox keys: ${caps.inboxSchema.map((row) => row.key).join(',')}.`,
        `Page kinds: ${caps.pageKinds.join(',')}.`,
        `Slots: ${groupedSlots(caps.slots)}.`,
        `Commands: ${caps.commands.join(',')}. When (a|b): ${caps.whenValues.join(',')}. Region: ${caps.regions.join(',')}.`,
    ].join('\n');
}
function text(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}
function versionParts(value) {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(text(value));
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}
/**
 * Compare two CMS versions by major, minor and patch: -1, 0 or 1, or null when either is not a version. A release
 * candidate counts as its release, so 2.3.0-rc.1 accepts a seed that needs 2.3.0.
 */
export function compareCmsVersions(a, b) {
    const left = versionParts(a);
    const right = versionParts(b);
    if (!left || !right)
        return null;
    for (let i = 0; i < 3; i += 1) {
        if (left[i] !== right[i])
            return left[i] < right[i] ? -1 : 1;
    }
    return 0;
}
function namedList(values, capabilities) {
    if (Array.isArray(values))
        return values;
    if (values === 'ALL_CMS_SLOTS')
        return capabilities.slots || ALL_CMS_SLOTS;
    if (values === 'PAGE_KINDS')
        return capabilities.pageKinds || PAGE_KINDS;
    return null;
}
const REDIRECT_PATH_MAX = 300;

function isRedirectHttp(value) {
    if (typeof value !== 'string' || !value)
        return false;
    try {
        const url = new URL(value);
        return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
    }
    catch {
        return false;
    }
}

/** A site path a redirect may use: `/` start, no `//`, query, hash or `..`, at most 300 characters, not under `api` or `admin`. */
function isRedirectPath(value) {
    if (typeof value !== 'string')
        return false;
    if (!value || value.length > REDIRECT_PATH_MAX || !value.startsWith('/') || value.startsWith('//'))
        return false;
    if (/\s|[?#\\<>"'`]/.test(value) || value.split('/').includes('..'))
        return false;
    if (/^\/(?:api|admin)(?:\/|$)/i.test(value))
        return false;
    return true;
}

/** A redirect target: a site path, optionally with a query string, or an absolute http(s) URL checked separately. */
function isRedirectTarget(value) {
    if (typeof value !== 'string')
        return false;
    const query = value.indexOf('?');
    const path = query === -1 ? value : value.slice(0, query);
    if (!isRedirectPath(path))
        return false;
    if (query === -1)
        return true;
    const search = value.slice(query + 1);
    return search.length > 0 && !/[\s#\\<>"'`]/.test(search);
}

function redirectParamNames(value) {
    let path = String(value || '');
    if (/^https?:\/\//i.test(path)) {
        try {
            path = new URL(path).pathname;
        }
        catch {
            return [];
        }
    }
    else
        path = path.split('?')[0];
    const names = [];
    for (const segment of path.split('/')) {
        if (segment.startsWith(':') && segment.length > 1)
            names.push(segment.slice(1));
    }
    return names;
}

/**
 * Problems in a `seo.redirects` list. Not an array is one error. Each other error names the entry index.
 * A path, an absolute http(s) URL, status 301 or 302, and `:name` segments that the source path also has, are accepted.
 * @param {unknown} redirects
 * @returns {string[]}
 */
export function seoRedirectErrors(redirects) {
    if (!Array.isArray(redirects))
        return ['seo.redirects is not an array'];
    const errors = [];
    const seen = new Set();
    redirects.forEach((entry, index) => {
        const at = `seo.redirects[${index}]`;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            errors.push(`${at} is not an object`);
            return;
        }
        if (!isRedirectPath(entry.from))
            errors.push(`${at} from is not a site path`);
        const toIsPath = isRedirectTarget(entry.to);
        if (!toIsPath && !isRedirectHttp(entry.to))
            errors.push(`${at} to is not a site path or http(s) URL`);
        if (toIsPath || isRedirectHttp(entry.to)) {
            const fromNames = new Set(isRedirectPath(entry.from) ? redirectParamNames(entry.from) : []);
            for (const name of redirectParamNames(entry.to)) {
                if (!fromNames.has(name))
                    errors.push(`${at} to uses :${name} which is not in from`);
            }
        }
        if (Object.prototype.hasOwnProperty.call(entry, 'status') && entry.status !== 301 && entry.status !== 302)
            errors.push(`${at} status ${entry.status} is not 301 or 302`);
        if (typeof entry.from === 'string' && entry.from === entry.to)
            errors.push(`${at} from and to are the same`);
        if (typeof entry.from === 'string' && typeof entry.to === 'string') {
            const isBack = (other) => other && other.from === entry.to && other.to === entry.from;
            if (redirects.some(isBack) && index < redirects.findIndex(isBack))
                errors.push(`${at} and another redirect send each other round in a loop`);
        }
        if (typeof entry.from === 'string') {
            if (seen.has(entry.from))
                errors.push(`${at} from is repeated`);
            else
                seen.add(entry.from);
        }
    });
    return errors;
}

/** True when a live seed only uses feelers this version still implements. No seed is compatible. */
export function checkCmsSeedCompatibility(seed, capabilities = cmsCapabilities()) {
    if (!seed || typeof seed !== 'object') {
        return { ok: true, errors: [], skipped: 'no-seed' };
    }
    const destOk = new Set(capabilities.seedDestinationTypes || SEED_DESTINATION_TYPES);
    const keyOk = new Set(capabilities.schemaKeys || SCHEMA_KEYS);
    // The normalizer reads a version 1 seed with the version 1 kinds only (a later kind becomes 'other'), so the
    // check holds a version 1 seed to the same list. A version 2 seed may use every kind the capabilities list.
    const seedKindVersion = Number(seed.version) || 1;
    const capabilityKinds = capabilities.pageKinds || PAGE_KINDS;
    const versionOneKinds = new Set(pageKindsForSeedVersion(1));
    const kindOk = new Set(seedKindVersion < 2 ? capabilityKinds.filter((kind) => versionOneKinds.has(kind)) : capabilityKinds);
    const kindNeedsV2 = new Set(seedKindVersion < 2 ? capabilityKinds.filter((kind) => !versionOneKinds.has(kind)) : []);
    const slotOk = new Set(capabilities.slots || ALL_CMS_SLOTS);
    const routeKeyOk = new Set(capabilities.routeKeys || ROUTE_KEYS);
    const funnelOk = new Set(capabilities.funnelModes || FUNNEL_MODES);
    const shopModeOk = new Set(capabilities.shopModes || SHOP_MODES);
    const errors = [];
    for (const form of Array.isArray(seed.forms) ? seed.forms : []) {
        const dest = text(form?.destination?.type);
        if (dest && !destOk.has(dest)) {
            errors.push(`form ${text(form.id) || '?'} destination "${dest}" is not in this CMS`);
        }
        for (const value of Object.values(form?.fieldMap || {})) {
            const key = text(value);
            if (key && !keyOk.has(key)) {
                errors.push(`form ${text(form.id) || '?'} fieldMap key "${key}" is not in this CMS`);
            }
        }
    }
    for (const page of Array.isArray(seed.pages) ? seed.pages : []) {
        const kind = text(page?.kind);
        if (kind && kindNeedsV2.has(kind)) {
            errors.push(`page ${text(page.route) || '?'} kind "${kind}" needs seed version 2; a version 1 seed reads it as "other"`);
        }
        else if (kind && !kindOk.has(kind)) {
            errors.push(`page ${text(page.route) || '?'} kind "${kind}" is not in this CMS`);
        }
        const slots = Array.isArray(page?.slots?.cmsSlots) ? page.slots.cmsSlots : [];
        for (const row of slots) {
            const slot = text(row?.slot || row);
            if (slot && !slotOk.has(slot)) {
                errors.push(`page ${text(page.route) || '?'} slot "${slot}" is not in this CMS`);
            }
        }
        const binding = page?.binding && typeof page.binding === 'object' ? page.binding : {};
        for (const list of ['slots', 'stamped', 'injected']) {
            for (const row of Array.isArray(binding[list]) ? binding[list] : []) {
                const slot = text(row?.slot || row);
                if (slot && !slotOk.has(slot)) {
                    errors.push(`page ${text(page.route) || '?'} binding slot "${slot}" is not in this CMS`);
                }
            }
        }
    }
    const readable = capabilities.seedVersion || SEED_VERSION;
    const seedVersion = Number(seed.version);
    if (Number.isFinite(seedVersion) && seedVersion > readable) {
        errors.push(`seed version ${seedVersion} is newer than this CMS reads (${readable})`);
    }
    const contract = seed.contract && typeof seed.contract === 'object' ? seed.contract : null;
    if (contract) {
        const implemented = capabilities.contractVersion || CONTRACT_VERSION;
        const wanted = Number(contract.version);
        if (contract.version !== undefined && !(wanted >= 1 && wanted <= implemented)) {
            errors.push(`seed contract version "${text(contract.version)}" is not one this CMS implements (${implemented})`);
        }
        const minCms = text(contract.minCms);
        if (minCms) {
            const have = capabilities.packageVersion || cmsPackageVersion();
            const order = compareCmsVersions(minCms, have);
            if (order === null)
                errors.push(`seed contract.minCms "${minCms}" is not a version`);
            else if (order > 0)
                errors.push(`seed needs CMS ${minCms} or later; this CMS is ${have}`);
        }
    }
    const routes = seed.routes && typeof seed.routes === 'object' ? seed.routes : null;
    if (routes) {
        for (const key of Object.keys(routes)) {
            if (key !== 'aliases' && !routeKeyOk.has(key))
                errors.push(`route key "${key}" is not in this CMS`);
        }
        const aliases = routes.aliases && typeof routes.aliases === 'object' ? routes.aliases : {};
        for (const [from, key] of Object.entries(aliases)) {
            if (!routeKeyOk.has(text(key)))
                errors.push(`route alias ${from} points to "${text(key)}", which is not a route key in this CMS`);
        }
    }
    const funnel = seed.funnel && typeof seed.funnel === 'object' ? seed.funnel : null;
    if (funnel) {
        for (const [step, row] of Object.entries(funnel)) {
            if (!routeKeyOk.has(step))
                errors.push(`funnel step "${step}" is not a route key in this CMS`);
            const mode = text(row?.mode);
            if (mode && !funnelOk.has(mode))
                errors.push(`funnel ${step} mode "${mode}" is not in this CMS`);
        }
    }
    const shopMode = seed.setup?.sections?.['shop.mode'];
    if (shopMode !== undefined && shopMode !== null) {
        const mode = text(typeof shopMode === 'object' ? shopMode.mode : shopMode);
        if (mode && !shopModeOk.has(mode))
            errors.push(`shop mode "${mode}" is not in this CMS`);
    }
    const seo = seed.seo;
    // Only a seed with an active seo block (seo.version) is held to the redirect rules; a seed without one keeps
    // whatever redirect list it carries, as before this release.
    if (seo && typeof seo === 'object' && !Array.isArray(seo) && seo.version != null && Object.prototype.hasOwnProperty.call(seo, 'redirects'))
        errors.push(...seoRedirectErrors(seo.redirects));
    return { ok: errors.length === 0, errors };
}
let htmlparser = null;
/** htmlparser2, loaded on first use so the rest of the CMS starts without it. */
function loadHtmlParser() {
    if (!htmlparser)
        htmlparser = require('htmlparser2');
    return htmlparser;
}
function htmlEntries(htmlByPath) {
    if (!htmlByPath)
        return [];
    if (htmlByPath instanceof Map)
        return [...htmlByPath.entries()];
    if (Array.isArray(htmlByPath))
        return htmlByPath.map((row) => (Array.isArray(row) ? row : [row?.path ?? row?.file, row?.html]));
    if (typeof htmlByPath === 'object')
        return Object.entries(htmlByPath);
    return [];
}
/**
 * Unknown `data-cms-*` values per HTML file. Every attribute with a value list or pattern in CMS_ATTRIBUTES is
 * checked: data-cms-slot, data-cms-command, data-cms-region, data-cms-item, each `|` part of data-cms-when, and the
 * others that have a list. An attribute name this CMS does not know is a warning, not an error. `htmlByPath` is an
 * object, a Map or a list of [path, html].
 */
export function checkCmsHtmlCompatibility(htmlByPath, capabilities = cmsCapabilities()) {
    const { Parser } = loadHtmlParser();
    const specs = capabilities.attributes || CMS_ATTRIBUTES;
    const errors = [];
    const warnings = [];
    const files = {};
    for (const [rawPath, rawHtml] of htmlEntries(htmlByPath)) {
        const file = text(rawPath) || '?';
        const unknown = [];
        const unknownNames = new Set();
        const parser = new Parser({
            onopentag(_name, attribs) {
                for (const [name, rawValue] of Object.entries(attribs)) {
                    if (!name.startsWith('data-cms-'))
                        continue;
                    const spec = specs[name];
                    if (!spec) {
                        unknownNames.add(name);
                        continue;
                    }
                    const value = String(rawValue ?? '').trim();
                    const list = namedList(spec.values, capabilities);
                    if (list) {
                        if (!spec.separator && !value) {
                            unknown.push({ attribute: name, value });
                            continue;
                        }
                        const allowed = new Set(list);
                        const parts = spec.separator ? value.split(spec.separator).map((part) => part.trim()).filter(Boolean) : [value];
                        for (const part of parts) {
                            if (!allowed.has(part))
                                unknown.push({ attribute: name, value: part });
                        }
                    }
                    else if (spec.pattern && !new RegExp(spec.pattern).test(value)) {
                        unknown.push({ attribute: name, value });
                    }
                }
            },
        }, { decodeEntities: true, lowerCaseAttributeNames: true });
        parser.write(String(rawHtml ?? ''));
        parser.end();
        if (unknown.length) {
            files[file] = unknown;
            for (const row of unknown)
                errors.push(`${file}: ${row.attribute}="${row.value}" is not in this CMS`);
        }
        for (const name of unknownNames)
            warnings.push(`${file}: attribute ${name} is not one this CMS reads`);
    }
    return { ok: errors.length === 0, errors, warnings, files };
}
