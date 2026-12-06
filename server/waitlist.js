/**
 * Product waitlist. One row per product and normalised address, in cms/waitlist.json.
 * A row stores when the visitor agreed and the text they saw. It stores no client address
 * and no user agent. A notified row is kept 30 days; a row never notified is kept 12 months.
 * At most one mail is recorded per address per UTC day (the sender checks canMail).
 */
import express from 'express';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { isPublicProduct } from './catalog.js';
import { looksLikeBot } from './forms.js';
import { newId } from './shop/db.js';
import { productVariants, variantStockQty } from './shop/product.js';
import { storefrontStrings } from './i18n/index.js';
import { esc } from './sanitize.js';
import { clientIp, createRateLimiter } from './shop/storefront.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOTIFIED_KEEP_DAYS = 30;
const OPEN_KEEP_MONTHS = 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUCCESS = Object.freeze({ ok: true });

/** {dataPath}/cms/waitlist.json */
export function waitlistPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'waitlist.json');
}

/** Trimmed lower-case address, or '' when it is not one. */
export function normalizeWaitlistEmail(value) {
    const email = String(value ?? '').trim().toLowerCase();
    return email.length <= 320 && EMAIL_RE.test(email) ? email : '';
}

function agreed(value) {
    return value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

function clean(value, max) {
    return String(value ?? '').trim().slice(0, max);
}

/** UTC calendar months after `ms`, keeping the day of the month when that month has it. */
function addMonths(ms, count) {
    const date = new Date(ms);
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + count);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, last));
    return date.getTime();
}

function dayKey(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

/** True when no variant can be sold from stock (backorders and untracked stock still count as available). */
function outOfStock(product) {
    if (!product)
        return false;
    if (product.soldOut)
        return true;
    if (product.backorders === 'yes')
        return false;
    return productVariants(product).every((variant) => {
        const qty = variantStockQty(product, variant);
        return typeof qty === 'number' && qty <= 0;
    });
}

/**
 * A public product the notify form is for: preorder, coming soon, or out of stock.
 * @param {object} product
 */
export function waitlistEligible(product) {
    if (!isPublicProduct(product))
        return false;
    const availability = product.availability || 'in_stock';
    if (availability === 'preorder' || availability === 'coming_soon')
        return true;
    return availability === 'in_stock' && outOfStock(product);
}

/**
 * The endpoint is advertised when `featureOn` and the shop is closed, or selling and at least
 * one public product needs the notify form. Display and none do not advertise it.
 * @param {{ mode?: string, featureOn?: boolean, products?: object[] }} input
 */
export function waitlistAdvertised({ mode = '', featureOn = false, products = [] } = {}) {
    if (!featureOn)
        return false;
    if (mode === 'closed')
        return true;
    if (mode !== 'sell')
        return false;
    return products.some((product) => waitlistEligible(product));
}

/** True when `now` is past the row's keep time. Day 29 after a notice keeps it; day 30 does not. Month 11 keeps an open row; month 12 does not. */
export function waitlistExpired(row, now) {
    const notified = Date.parse(row?.notifiedAt || '');
    if (row?.notifiedAt && Number.isFinite(notified))
        return now >= notified + NOTIFIED_KEEP_DAYS * DAY_MS;
    const created = Date.parse(row?.createdAt || '');
    return Number.isFinite(created) && now >= addMonths(created, OPEN_KEEP_MONTHS);
}

function emptyBook() {
    return { entries: [], mailed: {}, unsubscribed: [] };
}

function readBook(file) {
    try {
        if (!existsSync(file))
            return emptyBook();
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        const entries = Array.isArray(raw?.entries) ? raw.entries.filter((row) => row && typeof row === 'object') : [];
        const mailed = {};
        if (raw?.mailed && typeof raw.mailed === 'object' && !Array.isArray(raw.mailed)) {
            for (const [key, value] of Object.entries(raw.mailed)) {
                const email = normalizeWaitlistEmail(key);
                if (email && typeof value === 'string')
                    mailed[email] = value;
            }
        }
        const unsubscribed = Array.isArray(raw?.unsubscribed)
            ? raw.unsubscribed.filter((id) => typeof id === 'string' && id).slice(-200)
            : [];
        return { entries, mailed, unsubscribed };
    }
    catch {
        return emptyBook();
    }
}

/**
 * Waitlist for one site. `clock` is the time when a call omits `now`.
 * @param {{ dataPath: string, clock?: () => number }} options
 */
export function createWaitlistStore({ dataPath, clock = () => Date.now() } = {}) {
    const file = waitlistPath(dataPath);

    function at(now) {
        if (typeof now === 'number' && Number.isFinite(now))
            return now;
        const parsed = typeof now === 'string' ? Date.parse(now) : NaN;
        if (Number.isFinite(parsed))
            return parsed;
        const tick = clock();
        return Number.isFinite(tick) ? tick : Date.now();
    }

    function load() {
        return readBook(file);
    }

    function save(book) {
        const body = { entries: book.entries, mailed: book.mailed };
        if (book.unsubscribed?.length) body.unsubscribed = book.unsubscribed;
        writeJsonAtomic(file, body);
    }

    /** Drop one row. A second call removes nothing. The id is remembered so a later send can tell an unsubscribe from an erase. */
    function remove(id) {
        const key = clean(id, 80);
        if (!key) return null;
        const book = load();
        const row = book.entries.find((item) => item.id === key);
        if (!row) return null;
        book.entries = book.entries.filter((item) => item.id !== key);
        book.unsubscribed = [...(book.unsubscribed || []), key].slice(-200);
        save(book);
        return { ...row, consent: row.consent ? { ...row.consent } : row.consent };
    }

    /** True when this row was removed by `remove` (the unsubscribe link), not by `eraseEmail`. */
    function wasUnsubscribed(id) {
        return (load().unsubscribed || []).includes(String(id || ''));
    }

    /**
     * Sign an address up. A second sign-up for the same product and address returns the
     * existing row and writes nothing.
     * @param {{ productId: string, variantId?: string, email: string, consentText: string, now?: number }} input
     */
    function add({ productId, variantId = '', email, consentText, now } = {}) {
        const id = clean(productId, 80);
        const address = normalizeWaitlistEmail(email);
        const text = clean(consentText, 2000);
        if (!id || !address || !text)
            return { ok: false, error: 'invalid' };
        const book = load();
        const existing = book.entries.find((row) => row.productId === id && row.email === address);
        if (existing)
            return { ok: true, created: false, entry: existing };
        const stamp = new Date(at(now)).toISOString();
        const entry = {
            id: newId('wl_'),
            productId: id,
            email: address,
            createdAt: stamp,
            consent: { at: stamp, text },
        };
        const variant = clean(variantId, 60);
        if (variant)
            entry.variantId = variant;
        book.entries.push(entry);
        save(book);
        return { ok: true, created: true, entry };
    }

    function list() {
        return load().entries.map((row) => ({ ...row, consent: row.consent ? { ...row.consent } : row.consent }));
    }

    /** Stamp `notifiedAt` once. A second call keeps the first time. */
    function markNotified(id, now) {
        const book = load();
        const row = book.entries.find((item) => item.id === id);
        if (!row)
            return null;
        if (!row.notifiedAt) {
            row.notifiedAt = new Date(at(now)).toISOString();
            save(book);
        }
        return { ...row, consent: row.consent ? { ...row.consent } : row.consent };
    }

    /** Delete rows past their keep time. Returns how many went. */
    function purge(now) {
        const book = load();
        const ms = at(now);
        const kept = book.entries.filter((row) => !waitlistExpired(row, ms));
        const removed = book.entries.length - kept.length;
        if (removed) {
            book.entries = kept;
            save(book);
        }
        return removed;
    }

    /** True when this address has not been recorded for a mail on this UTC day. */
    function canMail(email, now) {
        const address = normalizeWaitlistEmail(email);
        if (!address)
            return false;
        return load().mailed[address] !== dayKey(at(now));
    }

    /** Record one mail for this UTC day. A second record the same day returns false and writes nothing. */
    function recordMail(email, now) {
        const address = normalizeWaitlistEmail(email);
        if (!address)
            return false;
        const book = load();
        const day = dayKey(at(now));
        if (book.mailed[address] === day)
            return false;
        book.mailed[address] = day;
        save(book);
        return true;
    }

    /** Drop every row and mail mark for this address. */
    function eraseEmail(email) {
        const address = normalizeWaitlistEmail(email);
        if (!address)
            return { removed: 0 };
        const book = load();
        const entries = book.entries.filter((row) => row.email !== address);
        const removed = book.entries.length - entries.length;
        const hadMail = Object.prototype.hasOwnProperty.call(book.mailed, address);
        if (!removed && !hadMail)
            return { removed: 0 };
        book.entries = entries;
        if (hadMail)
            delete book.mailed[address];
        save(book);
        return { removed };
    }

    return { add, list, markNotified, purge, canMail, recordMail, eraseEmail, remove, wasUnsubscribed, path: file };
}

/**
 * The waitlist file as a personal-data store. Export and erase use the address; the daily
 * job removes rows past the keep time (30 days after a notice, otherwise 12 months).
 * @param {string} dataPath
 */
export function waitlistPersonalStore(dataPath) {
    const store = createWaitlistStore({ dataPath });
    return {
        id: 'waitlist',
        owner: 'shop',
        path: 'cms/waitlist.json',
        fields: ['email', 'consent text', 'product id'],
        retention: { days: NOTIFIED_KEEP_DAYS, action: 'delete', note: '30 days after the visitor was notified; a row never notified is kept 12 months' },
        export(email) {
            const address = normalizeWaitlistEmail(email);
            return store.list().filter((row) => row.email === address);
        },
        erase(email) {
            const result = store.eraseEmail(email);
            return { action: 'delete', removed: result.removed };
        },
        retentionCandidates(now) {
            return store.list().filter((row) => waitlistExpired(row, now)).map((row) => ({ ref: row.id, email: row.email }));
        },
        applyRetention(now) {
            return { action: 'delete', removed: store.purge(now) };
        },
    };
}

/** A browser form (Accept: text/html) gets a redirect or a small page. JSON clients stay on JSON. */
function acceptsHtml(req) {
    const type = String(req.get('content-type') || '');
    if (type.includes('application/json'))
        return false;
    return String(req.get('accept') || '').toLowerCase().includes('text/html');
}

/** Same-host path to send a browser back to, with the thanks flag set. */
function sameHostReturn(req) {
    const raw = String(req.get('referer') || req.get('referrer') || '');
    if (!raw)
        return '';
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        return '';
    }
    const host = String(req.get('host') || '');
    if (!host || url.host !== host)
        return '';
    if (!url.pathname.startsWith('/') || url.pathname.startsWith('//'))
        return '';
    url.searchParams.set('waitlist', 'ok');
    return `${url.pathname}${url.search}`;
}

function htmlPage(res, status, text) {
    res.status(status).type('html').send(`<!doctype html><meta charset="utf-8"><title>${esc(text)}</title><p>${esc(text)}</p>`);
}

function reply(req, res, status, body, { ok = false } = {}) {
    if (!acceptsHtml(req)) {
        if (status === 200)
            res.json(body);
        else
            res.status(status).json(body);
        return;
    }
    const copy = storefrontStrings('nb').product;
    if (ok) {
        const back = sameHostReturn(req);
        if (back) {
            res.redirect(303, back);
            return;
        }
        htmlPage(res, 200, copy.notifyDone);
        return;
    }
    htmlPage(res, status, copy.notifyFailed);
}

/**
 * POST /email/waitlist. JSON or a form. A filled honeypot and a duplicate sign-up
 * answer the same as a new one. Nothing is emitted; mail is not sent here.
 * A browser form that accepts HTML is redirected back, or shown a small page.
 * @param {import('express').Router} router
 * @param {{ dataPath: string, getProducts: () => object[], shopMode: { resolve: () => { mode: string } }, featureOn: () => boolean, clock?: () => number }} deps
 */
export function registerWaitlistRoute(router, { dataPath, getProducts, shopMode, featureOn, clock = () => Date.now() } = {}) {
    const store = createWaitlistStore({ dataPath, clock });
    const form = express.urlencoded({ extended: false, limit: '20kb' });
    const asJson = express.json({ limit: '20kb' });
    const limit = createRateLimiter({ max: 5, windowMs: 60 * 60 * 1000 });

    function parseBody(req, res, next) {
        const type = String(req.get('content-type') || '');
        if (type.includes('application/json'))
            return req._body ? next() : asJson(req, res, next);
        return form(req, res, next);
    }

    router.post('/email/waitlist', parseBody, (req, res) => {
        const products = typeof getProducts === 'function' ? getProducts() : [];
        const mode = shopMode?.resolve?.().mode || 'sell';
        const on = typeof featureOn === 'function' && featureOn() === true;
        if (!waitlistAdvertised({ mode, featureOn: on, products })) {
            reply(req, res, 404, { code: 'not_available' });
            return;
        }
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        if (looksLikeBot(body)) {
            reply(req, res, 200, SUCCESS, { ok: true });
            return;
        }
        if (limit(clientIp(req))) {
            reply(req, res, 429, { code: 'rate_limited' });
            return;
        }
        const email = normalizeWaitlistEmail(body.email);
        const consentText = clean(body.consentText, 2000);
        const productId = clean(body.productId, 80);
        if (!productId || !email || !consentText || !agreed(body.consent)) {
            reply(req, res, 400, { code: 'invalid' });
            return;
        }
        const product = products.find((row) => row && row.id === productId);
        // A closed shop takes a sign-up for any public product. A selling shop only takes one that needs it.
        const eligible = mode === 'closed' ? isPublicProduct(product) : waitlistEligible(product);
        if (!product || !eligible) {
            reply(req, res, 422, { code: 'not_eligible' });
            return;
        }
        store.add({
            productId: product.id,
            variantId: body.variantId,
            email,
            consentText,
            now: clock(),
        });
        reply(req, res, 200, SUCCESS, { ok: true });
    });

    return store;
}
