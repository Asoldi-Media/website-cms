/**
 * Existing sites keep the behaviour they had before the keys that default on could do anything.
 * A site with no stored data, no visit files and no migration run by an earlier version (siteHadData)
 * is left alone, so a seed's setup features stay the values a new site gets.
 * A second run finds every pinned key already set and does not write.
 */
import { siteHadData } from '../feature-store.js';

/** The keys that default on and that this release accounts for. */
export const DEFAULT_ON_KEYS = Object.freeze([
    'changeRequests',
    'site.legalPages',
    'site.consent',
    'email.automations.backInStock',
    'seo.productFeed',
    'integrations.scripts',
    'reviews',
    'reviews.onsite',
    'reviews.google',
    'site.media',
    'shop.preorder',
    'site.customFields',
    'content.customTypes',
    'shop.upsell',
    'blog.autoPosts',
]);

/** Written false on an existing site when that site has not set the key. */
export const MIGRATION_OFF_KEYS = Object.freeze([
    'changeRequests',
    'site.legalPages',
    'site.consent',
    'email.automations.backInStock',
    'seo.productFeed',
]);

/** Already default on in 2.3.1. This release does not write them. */
const UNCHANGED_FROM_231 = 'unchanged from 2.3.1 (already default on; this release does not write it)';
const UNCHANGED_KEYS = [
    'users',
    'users.ranks',
    'site',
    'site.editor',
    'forms',
    'forms.lists',
    'content',
    'blog',
    'blog.posts',
    'social',
    'social.profiles',
    'shop.checkout',
    'shop.payments',
    'shop.payments.stripe',
    'shop.payments.paypal',
    'shop.discounts',
    'shop.accounts',
    'shop.shipping',
    'email',
    'email.newsletter',
    'email.doubleOptIn',
    'email.automations',
    'email.automations.welcome',
    'email.automations.abandonedCart',
    'email.automations.reviewRequest',
    'email.notifications',
    'email.notifications.repeatCustomer',
    'analytics',
    'seo',
    'seo.keywords',
    'seo.onPage',
    'seo.contentHead',
    'seo.sitemap',
    'seo.agreedKeywords',
    'seo.reports',
    'seo.reports.basic',
    'seo.reports.advanced',
    'seo.tracking',
    'seo.tracking.organic',
    'seo.tracking.maps',
    'seo.tracking.aiOverview',
    'seo.tracking.aiAssistants',
    'seo.localPack',
    'seo.backlinkTargets',
    'seo.searchConsole',
    'seo.liveAudit',
    'seo.multilingual',
    'integrations',
];

/** One disposition per default-on key, and per new-feature key whose registry default this release settles. */
export const KEY_DISPOSITIONS = Object.freeze({
    changeRequests: 'migration writes false on existing sites',
    'site.legalPages': 'migration writes false on existing sites',
    'site.consent': 'migration writes false on existing sites',
    'email.automations.backInStock': 'migration writes false on existing sites',
    'seo.productFeed': 'migration writes false on existing sites',
    'integrations.scripts': 'inert without per-site data (no scripts configured)',
    reviews: 'inert without review rows and without a review slot in the template',
    'reviews.onsite': 'inert without review rows and without a review slot in the template',
    'reviews.google': 'inert without a place id',
    'site.media': 'inert (fields only on new uploads)',
    'shop.preorder': 'inert without preorder data on a product',
    'site.customFields': 'inert without defined fields',
    'content.customTypes': 'inert without defined types',
    'shop.upsell': 'inert without upsell data',
    'blog.autoPosts': 'unchanged from 2.3.x (it already gates the local posts by plan tier); the new hub pull is inert without hub enrolment. Registry default stays true',
    'email.campaigns': 'stays true: the 2.3.1 client reads it (the marketing email flag and the email screen)',
    'seo.linkNetwork': 'registry default false',
    'integrations.metaCapi': 'stays false',
    ...Object.fromEntries(UNCHANGED_KEYS.map((key) => [key, UNCHANGED_FROM_231])),
});

function plain(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** @type {{id: string, train: string, description: string, run: Function}} */
export const migration = {
    id: '2.4.0-dark-defaults',
    train: '2.4.0',
    description: 'On a site that already has data, pin change requests, legal pages, consent, back-in-stock mail and the product feed off where the site has not set them.',
    /**
     * Pin the keys off where the site has not set them.
     * @param {{dataPath: string, version?: string, now: number, readJson: Function, writeJson: Function}} ctx
     * @returns {{changed: number}}
     */
    run(ctx) {
        if (!siteHadData(ctx.dataPath, { version: ctx.version }))
            return { changed: 0 };
        const raw = ctx.readJson('features.json', null);
        const enabled = plain(raw?.enabled) ? { ...raw.enabled } : {};
        const added = [];
        for (const key of MIGRATION_OFF_KEYS) {
            if (typeof enabled[key] === 'boolean')
                continue;
            enabled[key] = false;
            added.push(key);
        }
        if (!added.length)
            return { changed: 0 };
        const at = new Date(ctx.now).toISOString();
        const rev = Number.isInteger(raw?.rev) && raw.rev >= 0 ? raw.rev + 1 : 1;
        const history = Array.isArray(raw?.history) ? raw.history.slice(-19) : [];
        const set = {};
        for (const key of added)
            set[key] = false;
        history.push({ at, by: 'migration', set });
        const next = {
            ...(plain(raw) ? raw : {}),
            rev,
            enabled,
            updatedAt: at,
            by: 'migration',
            history,
        };
        ctx.writeJson('features.json', next);
        return { changed: added.length };
    },
};
