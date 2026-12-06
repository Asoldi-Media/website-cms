/**
 * What the legal pages are filled from, and the hash that says when they must change.
 *
 * collectLegalInputs() turns the site's state (seller, shipping, payment providers, effective features, the
 * consent and personal-data registries, the hub's processor clauses, the owner's own text) into one plain
 * object. The templates read only that object. legalInputsHash(kind, inputs) hashes the part of it that page
 * uses plus the template version for that language, so a change that matters to one page bumps only that
 * page's version, and an English wording change does not bump a Norwegian page.
 *
 * The retention registry is read from the running CMS (registry.list()). The visit-statistics sentence in the
 * privacy page needs the registry entry `analytics-events` with the action `delete` and a period; the period
 * printed is that entry's, never a number written in a template. With no such entry the page prints nothing
 * about the deletion of visit statistics.
 */
import { createHash } from 'node:crypto';
import { cookieRowsFor } from './cookie-registry.js';

/** Template wording version per language. Bump the language whose text changed.
 * English is 2 because of the governing line. Norwegian stays 1, so those pages keep their version. */
export const TEMPLATE_VERSION = Object.freeze({ nb: 1, en: 2 });
export const LEGAL_KINDS = Object.freeze(['terms', 'privacy', 'cookies']);
/** The route key of each page kind (server/routes-map.js). */
export const KIND_ROUTE_KEYS = Object.freeze({ terms: 'legalTerms', privacy: 'legalPrivacy', cookies: 'legalCookies' });
export const VISIT_STATISTICS_STORE = 'analytics-events';

/** Processors the CMS itself names. Asoldi and its sub-processors come from the hub (clauses). */
export const PROCESSOR_TABLE = Object.freeze({
    hostinger: Object.freeze({
        name: 'Hostinger', entity: 'Hostinger International Ltd.',
        region: { nb: 'Litauen (EØS)', en: 'Lithuania (EEA)' },
        role: { nb: 'drifter nettsiden og lagrer dataene', en: 'hosts the website and stores the data' },
    }),
    stripe: Object.freeze({
        name: 'Stripe', entity: 'Stripe Payments Europe, Ltd.',
        region: { nb: 'Irland (EØS) og USA', en: 'Ireland (EEA) and USA' },
        role: { nb: 'behandler kortbetalinger', en: 'processes card payments' },
    }),
    paypal: Object.freeze({
        name: 'PayPal', entity: 'PayPal (Europe) S.à r.l. et Cie, S.C.A.',
        region: { nb: 'Luxembourg (EØS) og USA', en: 'Luxembourg (EEA) and USA' },
        role: { nb: 'behandler PayPal-betalinger', en: 'processes PayPal payments' },
    }),
    vipps: Object.freeze({
        name: 'Vipps MobilePay', entity: 'Vipps MobilePay AS',
        region: { nb: 'Norge (EØS)', en: 'Norway (EEA)' },
        role: { nb: 'behandler Vipps-betalinger', en: 'processes Vipps payments' },
    }),
    brevo: Object.freeze({
        name: 'Brevo', entity: 'Sendinblue SAS',
        region: { nb: 'Frankrike (EØS)', en: 'France (EEA)' },
        role: { nb: 'sender nyhetsbrev og automatiske e-poster', en: 'sends newsletters and automatic e-mails' },
    }),
    resend: Object.freeze({
        name: 'Resend', entity: 'Resend, Inc.',
        region: { nb: 'USA', en: 'USA' },
        role: { nb: 'sender kvitteringer og varsler om bestillinger', en: 'sends receipts and order notifications' },
    }),
    google: Object.freeze({
        name: 'Google', entity: 'Google Ireland Limited og Google LLC',
        region: { nb: 'Irland (EØS) og USA', en: 'Ireland (EEA) and USA' },
        role: { nb: 'måler bruken av nettstedet (Google Analytics) og viser omtaler fra Google', en: 'measures use of the website (Google Analytics) and shows reviews from Google' },
    }),
    meta: Object.freeze({
        name: 'Meta', entity: 'Meta Platforms Ireland Limited',
        region: { nb: 'Irland (EØS) og USA', en: 'Ireland (EEA) and USA' },
        role: { nb: 'måler annonser (Meta-piksel og konverteringer)', en: 'measures ads (Meta pixel and conversions)' },
    }),
});

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

function text(value, max = 4000) {
    return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

/** A stable JSON text: object keys sorted, arrays in order. */
export function stableJson(value) {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

/**
 * The visit-statistics block. `on` is whether the site has its own visit statistics. `months` is the
 * period the registry entry for the visit statistics deletes after, and only when that entry exists with
 * the action `delete` and a period; otherwise null, and the page says nothing about deletion.
 * @param {Array<{id: string, retention?: {days?: number|null, months?: number|null, action?: string}}>} registry
 */
export function visitStatisticsFrom(registry, on) {
    const entry = (Array.isArray(registry) ? registry : []).find((row) => row?.id === VISIT_STATISTICS_STORE);
    const retention = entry?.retention;
    let months = null;
    if (retention && retention.action === 'delete') {
        const m = Number(retention.months);
        const d = Number(retention.days);
        if (Number.isFinite(m) && m > 0) months = m;
        else if (Number.isFinite(d) && d > 0 && d % 30 === 0) months = d / 30;
    }
    return { on: Boolean(on), months: on ? months : null };
}

function retentionRows(registry) {
    return (Array.isArray(registry) ? registry : [])
        .filter((row) => row && typeof row.id === 'string' && row.retention)
        .map((row) => ({
            id: row.id,
            days: Number.isFinite(Number(row.retention.days)) ? Number(row.retention.days) : null,
            months: Number.isFinite(Number(row.retention.months)) ? Number(row.retention.months) : null,
            action: clean(row.retention.action, 20),
        }));
}

function zonesFrom(settings) {
    const zones = Array.isArray(settings?.shipping?.zones) ? settings.shipping.zones : [];
    return zones.slice(0, 30).map((zone) => ({
        name: clean(zone?.name, 80),
        countries: (Array.isArray(zone?.countries) ? zone.countries : []).map((c) => clean(c, 4)).filter(Boolean),
        methods: (Array.isArray(zone?.methods) ? zone.methods : []).slice(0, 20).map((method) => ({
            type: clean(method?.type, 20),
            name: clean(method?.name, 80),
            estimateMinDays: Number(method?.estimateMinDays) || 0,
            estimateMaxDays: Number(method?.estimateMaxDays) || 0,
        })),
    }));
}

const PAYMENT_NAMES = { stripe: 'Stripe', paypal: 'PayPal', vipps: 'Vipps MobilePay' };

/**
 * Collect the inputs of the three pages.
 *
 * @param {object} src
 * @param {'nb'|'en'} src.language
 * @param {string} [src.siteName]
 * @param {object|null} src.shopSettings normalized shop settings
 * @param {string} [src.shopMode] 'sell' | 'display' | 'closed' | 'none'
 * @param {{ has(key: string): boolean }} src.effective effective feature keys
 * @param {string[]} [src.providers] ready payment providers ('stripe', 'paypal')
 * @param {object} [src.sections] site settings sections ({ legal, integrations, reviews })
 * @param {Array} [src.retention] registry.list()
 * @param {boolean} [src.visitStatistics] the site has its own visit statistics on
 * @param {boolean} [src.emailActive]
 * @param {{ newsletter?: boolean, cartReminders?: boolean, reviewRequests?: boolean }} [src.emailParts]
 * @param {{ terms?: string, privacy?: string, cookies?: string }} [src.extra] the owner's own text
 * @param {object|null} [src.clauses] the hub's processor clauses ({ mode, hash, version, clauses, subprocessors })
 * @param {{ terms: string, privacy: string, cookies: string }} src.links
 * @param {boolean} [src.embeds] the site has third-party embeds
 */
export function collectLegalInputs(src = {}) {
    const language = src.language === 'en' ? 'en' : 'nb';
    const settings = src.shopSettings || null;
    const has = (key) => Boolean(src.effective?.has?.(key));
    const sections = src.sections || {};
    const legal = sections.legal && typeof sections.legal === 'object' ? sections.legal : {};
    const integrations = sections.integrations && typeof sections.integrations === 'object' ? sections.integrations : {};
    const s = settings?.seller || {};
    const sells = (src.shopMode || 'none') === 'sell';
    const seller = {
        name: clean(s.legalName, 120) || clean(src.siteName, 120),
        orgNumber: clean(s.orgNumber, 30),
        vatRegistered: s.vatRegistered !== false,
        foretaksregisteret: Boolean(s.foretaksregisteret),
        addressLine: [clean(s.address, 200), [clean(s.postal, 20), clean(s.city, 80)].filter(Boolean).join(' ')].filter(Boolean).join(', '),
        email: clean(s.email, 160),
        phone: clean(s.phone, 40),
    };
    const ga4 = /^G-[A-Z0-9]{4,20}$/.test(String(integrations.ga4MeasurementId || ''));
    const meta = /^\d{5,20}$/.test(String(integrations.metaPixelId || '')) || has('integrations.metaCapi');
    const scripts = (Array.isArray(integrations.scripts) ? integrations.scripts : []).some((row) => row && row.active !== false && String(row.code || '').trim());
    const visitStatistics = visitStatisticsFrom(src.retention, src.visitStatistics);
    const accounts = sells && has('shop.accounts');
    const email = {
        active: Boolean(src.emailActive),
        newsletter: Boolean(src.emailParts?.newsletter),
        cartReminders: Boolean(src.emailParts?.cartReminders),
        reviewRequests: Boolean(src.emailParts?.reviewRequests),
    };
    const reviews = has('reviews.onsite');
    const reviewsGoogle = has('reviews.google');
    const providers = (Array.isArray(src.providers) ? src.providers : []).filter((id) => PAYMENT_NAMES[id]);
    if (sells && has('shop.payments.vipps') && !providers.includes('vipps')) providers.push('vipps');
    const payments = providers.map((id) => ({ id, name: PAYMENT_NAMES[id] }));

    // Processors in use. Hostinger always hosts. A payment provider counts only when it is ready.
    const used = ['hostinger'];
    for (const row of payments) if (sells) used.push(row.id);
    if (email.active) {
        used.push('brevo');
        if (sells) used.push('resend');
    }
    if (ga4 || reviewsGoogle) used.push('google');
    if (meta) used.push('meta');
    const processors = [...new Set(used)].map((id) => ({ id, ...PROCESSOR_TABLE[id] }));

    const tools = { ga4, meta, scripts };
    const cookies = cookieRowsFor({ sells, accounts, analytics: visitStatistics.on || ga4, email: email.active, ga4, meta, scripts });
    const clauses = src.clauses && Array.isArray(src.clauses.clauses)
        ? {
            show: src.clauses.mode === 'auto',
            mode: src.clauses.mode === 'auto' ? 'auto' : 'shadow',
            hash: clean(src.clauses.hash, 80),
            version: Number(src.clauses.version) || 0,
            clauses: src.clauses.clauses.map((row) => ({ id: clean(row.id, 80), version: Number(row.version) || 0, title: clean(row.title, 200), paragraphs: (Array.isArray(row.paragraphs) ? row.paragraphs : []).map((x) => clean(x, 2000)) })),
            subprocessors: (Array.isArray(src.clauses.subprocessors) ? src.clauses.subprocessors : []).map((row) => ({ id: clean(row.id, 40), name: clean(row.name, 80), entity: clean(row.entity, 120), region: clean(row.region, 80), transfer: clean(row.transfer, 120), role: clean(row.role, 300) })),
        }
        : null;
    const returnsDays = Number.isFinite(Number(legal.returnsDays)) ? Math.max(0, Math.min(365, Math.floor(Number(legal.returnsDays)))) : 14;
    return {
        language,
        siteName: clean(src.siteName, 120),
        seller,
        shop: {
            sells,
            mode: clean(src.shopMode || 'none', 20),
            currency: clean(settings?.currency, 8),
            country: clean(settings?.country, 4),
            pricesIncludeTax: settings?.tax?.pricesIncludeTax !== false,
            buttonText: clean(settings?.checkout?.buttonText, 60),
            withdrawalText: clean(settings?.checkout?.withdrawalText, 4000),
            ships: sells && has('shop.shipping') && zonesFrom(settings).some((zone) => zone.methods.some((method) => method.type !== 'pickup')),
            digital: sells && has('shop.digital'),
            preorder: sells && has('shop.preorder'),
            giftcards: sells && has('shop.giftcards'),
            giftcardMonths: Number(settings?.giftcards?.validityMonths) || 36,
            subscriptions: sells && has('shop.subscriptions'),
            bookings: sells && has('shop.bookings'),
            cancelHours: Number(settings?.bookings?.cancelHours) || 0,
        },
        shipping: { zones: zonesFrom(settings) },
        returnsDays,
        complaintsEmail: clean(legal.complaintsEmail, 160),
        payments,
        features: {
            forms: has('forms'),
            accounts,
            bookings: sells && has('shop.bookings'),
            giftcards: sells && has('shop.giftcards'),
            subscriptions: sells && has('shop.subscriptions'),
            reviews,
            reviewsGoogle,
        },
        email,
        tools,
        processors,
        retention: retentionRows(src.retention),
        visitStatistics,
        cookies: [...cookies.firstParty, ...cookies.thirdParty],
        embeds: Boolean(src.embeds),
        clauses,
        links: { terms: clean(src.links?.terms, 200), privacy: clean(src.links?.privacy, 200), cookies: clean(src.links?.cookies, 200) },
        extra: { terms: text(src.extra?.terms), privacy: text(src.extra?.privacy), cookies: text(src.extra?.cookies) },
    };
}

/** The part of the inputs each page reads (what its hash covers). */
export function inputsFor(kind, inputs) {
    const common = { language: inputs.language, links: inputs.links };
    if (kind === 'terms') {
        return { ...common, siteName: inputs.siteName, seller: inputs.seller, shop: inputs.shop, shipping: inputs.shipping, returnsDays: inputs.returnsDays, complaintsEmail: inputs.complaintsEmail, payments: inputs.payments, extra: inputs.extra.terms };
    }
    if (kind === 'privacy') {
        return {
            ...common,
            siteName: inputs.siteName,
            seller: inputs.seller,
            sells: inputs.shop.sells,
            features: inputs.features,
            email: inputs.email,
            tools: inputs.tools,
            processors: inputs.processors.map((row) => row.id),
            retention: inputs.retention,
            visitStatistics: inputs.visitStatistics,
            clauses: inputs.clauses ? { show: inputs.clauses.show, hash: inputs.clauses.hash } : null,
            extra: inputs.extra.privacy,
        };
    }
    if (kind === 'cookies') {
        return { ...common, cookies: inputs.cookies.map((row) => ({ name: row.name, category: row.category, party: row.party, maxAgeSec: row.maxAgeSec })), tools: inputs.tools, embeds: inputs.embeds, extra: inputs.extra.cookies };
    }
    throw new TypeError(`unknown legal page kind: ${kind}`);
}

/** The hash of what one page is filled from. A new hash means a new version of that page. */
export function legalInputsHash(kind, inputs) {
    const language = inputs?.language === 'en' ? 'en' : 'nb';
    const templateVersion = TEMPLATE_VERSION[language];
    return `sha256:${createHash('sha256').update(stableJson({ kind, templateVersion, inputs: inputsFor(kind, inputs) })).digest('hex')}`;
}
