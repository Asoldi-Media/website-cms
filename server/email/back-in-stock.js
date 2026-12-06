/**
 * One mail when a waited-for product can be bought again.
 *
 * A step row in cms/email/intents.json (kind `back-in-stock`) is due at once. The id is fixed per
 * waitlist row, so a second stock event does not add a second row. The renderer checks the row,
 * the opt-out, the stock, the notified stamp and the one-mail-a-day limit again before it sends.
 * Nothing here runs while the engine is off or the feature is not effective.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import express from 'express';
import { isPublicProduct } from '../catalog.js';
import { listContentRoutes } from '../routes-map.js';
import { waitlistEligible } from '../waitlist.js';
import { productVariants, variantStockQty } from '../shop/product.js';
import { writeJsonAtomic } from '../atomic-write.js';
import { NO_EVENTS } from '../events.js';
import { emailIntentsPath, readIntents } from './jobs.js';
import { renderEmail } from './render.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_MS = 60 * DAY_MS;
const FEATURE = 'email.automations.backInStock';

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

function codeError(code, message = code) {
    return Object.assign(new Error(message), { code });
}

function safeEqual(left, right) {
    const a = Buffer.from(String(left));
    const b = Buffer.from(String(right));
    return a.length === b.length && timingSafeEqual(a, b);
}

/** Signed token: base64url JSON `{ id, exp }` plus an HMAC. `exp` is 60 days out. */
function mintToken(secrets, rowId, now) {
    const payload = Buffer.from(JSON.stringify({ id: String(rowId), exp: now + TOKEN_MS })).toString('base64url');
    const mac = createHmac('sha256', secrets.deriveKey('waitlist')).update(payload).digest('base64url');
    return `${payload}.${mac}`;
}

/** `{ id, exp }` or null when the token is damaged or past `now`. */
function readToken(secrets, token, now) {
    const text = String(token || '');
    const dot = text.lastIndexOf('.');
    if (dot <= 0) return null;
    const payload = text.slice(0, dot);
    const mac = text.slice(dot + 1);
    let expect;
    try {
        expect = createHmac('sha256', secrets.deriveKey('waitlist')).update(payload).digest('base64url');
    } catch {
        return null;
    }
    if (!safeEqual(mac, expect)) return null;
    let data;
    try {
        data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    const exp = Number(data?.exp);
    if (!data?.id || !Number.isFinite(exp) || exp < now) return null;
    return { id: String(data.id), exp };
}

function productUrl(product, origin, seed) {
    const base = clean(origin, 300).replace(/\/$/, '');
    let path;
    try {
        const store = { getAllProducts: () => [product], getAllCategories: () => [], getAllPosts: () => [] };
        const row = listContentRoutes(seed || { version: 1 }, store).find((item) => item.key === 'product');
        path = row?.path || '';
    } catch {
        path = '';
    }
    if (!path) path = `/products/${encodeURIComponent(product.id)}`;
    return `${base}${path}`;
}

function stockRose(data) {
    const prev = data?.prevQty;
    const unknown = prev === undefined || prev === null || prev === '';
    const qty = Number(data?.qty);
    return (unknown || Number(prev) <= 0) && Number.isFinite(qty) && qty > 0;
}

function availabilityRose(data) {
    const from = String(data?.from || '');
    const to = String(data?.to || '');
    return to === 'in_stock' && (from === 'preorder' || from === 'coming_soon' || from === 'out_of_stock' || from === 'out of stock');
}

function variantSellable(product, variantId) {
    const variant = productVariants(product).find((item) => item.id === variantId);
    if (!variant) return false;
    if (product.backorders === 'yes') return true;
    const qty = variantStockQty(product, variant);
    return typeof qty !== 'number' || qty > 0;
}

function nextUtcDay(now) {
    const date = new Date(now);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

const ASK_PAGE = '<!doctype html><meta charset="utf-8"><title>Unsubscribe</title><p>Stop messages about this item?</p><form method="post" action="__ACTION__"><button type="submit">Unsubscribe</button></form>';
const DONE_PAGE = '<!doctype html><meta charset="utf-8"><title>Unsubscribe</title><p>You will not get more messages about this item.</p>';
const BAD_PAGE = '<!doctype html><meta charset="utf-8"><title>Unsubscribe</title><p>This link is not valid.</p>';

/**
 * Back-in-stock mail for one site. `waitlist` is the site's waitlist store (cms/waitlist.json).
 * Pass `router` to mount GET and POST `/email/waitlist/unsubscribe`.
 */
export function createBackInStock({ dataPath, clock = () => Date.now(), engine, emailState, store, shop = null, events = NO_EVENTS, waitlist, featureCheck = async () => ({ effective: false }), fallbackOrigin = () => '', getSeed = () => null, router = null } = {}) {
    const file = emailIntentsPath(dataPath);

    function idFor(rowId) {
        return `bis_${createHmac('sha256', engine.secrets.deriveKey('automation')).update(String(rowId)).digest('hex').slice(0, 24)}`;
    }

    function origin() {
        let value;
        try {
            value = shop?.origin?.() || '';
        } catch {
            value = '';
        }
        if (!value) {
            try {
                value = fallbackOrigin() || '';
            } catch {
                value = '';
            }
        }
        return clean(value, 300).replace(/\/$/, '');
    }

    function addRows(rows) {
        if (!rows.length) return 0;
        const write = () => {
            const data = readIntents(dataPath);
            const ids = new Set(data.items.map((row) => row?.id));
            const added = rows.filter((row) => row && !ids.has(row.id));
            if (added.length) writeJsonAtomic(file, { ...data, items: [...data.items, ...added] });
            return added.length;
        };
        return engine.lease?.unfenced ? engine.lease.unfenced(write) : write();
    }

    async function featureOn() {
        try {
            return (await featureCheck(FEATURE))?.effective === true;
        } catch {
            return false;
        }
    }

    function cameBack(product, event) {
        if (!product || !isPublicProduct(product) || waitlistEligible(product)) return false;
        if (event.type === 'stock.changed') return stockRose(event.data);
        if (event.type === 'product.availability_changed') return availabilityRose(event.data);
        return false;
    }

    function newRow(entry, now) {
        const at = new Date(now).toISOString();
        return {
            id: idFor(entry.id),
            kind: 'back-in-stock',
            email: entry.email,
            status: 'open',
            pausedReason: '',
            createdAt: at,
            updatedAt: at,
            closedAt: '',
            closeReason: '',
            waitlistId: entry.id,
            productId: entry.productId,
            variantId: entry.variantId || '',
            steps: [{ i: 0, dueAt: at, result: 'pending', attempts: 0, retryAt: '', sentAt: '', messageId: '', lastError: '' }],
        };
    }

    async function onEvent(event) {
        if (!emailState.active()) return 0;
        const data = event?.data || {};
        const productId = clean(data.productId, 80);
        if (!productId || !waitlist) return 0;
        const waiting = waitlist.list().filter((row) => row.productId === productId && !row.notifiedAt);
        if (!waiting.length) return 0;
        if (!(await featureOn())) return 0;
        const product = store?.getProductById?.(productId);
        if (!cameBack(product, event)) return 0;
        const variantId = clean(data.variantId, 60);
        const now = clock();
        const rows = waiting.filter((row) => {
            if (variantId && row.variantId && row.variantId !== variantId) return false;
            if (row.variantId && !variantSellable(product, row.variantId)) return false;
            return true;
        }).map((row) => newRow(row, now));
        return addRows(rows);
    }

    const renderer = {
        feature: FEATURE,
        async render(intent, _step, ctx = {}) {
            const now = Number(ctx.now) || clock();
            const row = waitlist.list().find((item) => item.id === intent.waitlistId);
            if (!row) return { stop: waitlist.wasUnsubscribed?.(intent.waitlistId) ? 'unsubscribed' : 'erased' };
            const address = clean(intent.email || row.email, 320).toLowerCase();
            const customer = shop?.customers?.get?.(address);
            if (customer?.emailState?.suppression || engine.isSuppressed?.(address, 'back-in-stock')) return { stop: 'unsubscribed' };
            const product = store?.getProductById?.(intent.productId || row.productId);
            const variantId = intent.variantId || row.variantId || '';
            const sellable = product && isPublicProduct(product) && !waitlistEligible(product) && (!variantId || variantSellable(product, variantId));
            if (!sellable) return { stop: 'not_in_stock' };
            if (row.notifiedAt) return { stop: 'already_sent' };
            if (!waitlist.canMail(address, now)) {
                const retryAt = new Date(nextUtcDay(now)).toISOString();
                ctx.update?.((fresh) => {
                    const step = (fresh.steps || []).find((item) => item?.result === 'pending');
                    if (step) step.retryAt = retryAt;
                });
                return { pause: 'daily_limit' };
            }
            const base = origin();
            if (!/^https:\/\//i.test(base)) throw codeError('no_origin', 'the site has no address yet');
            const view = await emailState.renderContext();
            const template = await emailState.templateFor('back-in-stock', view);
            const token = mintToken(engine.secrets, row.id, now);
            const unsubscribeUrl = `${base}/api/cms/email/waitlist/unsubscribe?t=${encodeURIComponent(token)}`;
            const html = String(template.html || '').replace(/(<a\b[^>]*href=")\{\{\s*unsubscribeUrl\s*\}\}"/i, '$1{{waitlistUnsubscribeUrl}}"');
            const name = clean(product.name, 200);
            const values = {
                productName: name,
                productUrl: productUrl(product, base, getSeed()),
                shopName: view.name || '',
                shopUrl: base,
                waitlistUnsubscribeUrl: unsubscribeUrl,
                email: address,
            };
            const hubFooter = (ctx.mode ?? engine.mode().mode) === 'engine';
            const mail = renderEmail({ ...template, html }, {
                kind: 'back-in-stock',
                identity: view.identity,
                design: view.design,
                now,
                imageHosts: engine.status?.().emailConfig?.imageHosts || null,
                hubFooter,
                values,
            });
            if (!mail.check.ok) throw codeError('quality', `the mail does not pass the quality check (${mail.check.errors.map((error) => error.code || error).join(', ')})`);
            return {
                payload: {
                    to: { email: address },
                    subject: mail.subject,
                    html: mail.html,
                    text: mail.text,
                    consent: { basis: 'requested', grade: 'waitlist', at: row.consent?.at || '', textHash: '' },
                    sender: view.identity,
                    headers: {
                        'List-Unsubscribe': `<${unsubscribeUrl}>`,
                        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                    },
                },
            };
        },
        sent(intent, _step, info) {
            const at = Date.parse(info?.at || '') || clock();
            waitlist.markNotified(intent.waitlistId, at);
            waitlist.recordMail(intent.email, at);
        },
    };

    engine.registerRenderer('back-in-stock', renderer);

    events.subscribe?.('email-back-in-stock', {
        types: ['stock.changed', 'product.availability_changed'],
        handle: (event) => {
            if (!emailState.active()) return undefined;
            const job = Promise.resolve().then(() => onEvent(event));
            emailState.track?.(job);
            return job;
        },
    });

    function tokenOf(req) {
        const query = req.query?.t;
        const body = req.body && typeof req.body === 'object' ? req.body.t : '';
        return clean(query || body, 800);
    }

    function show(req, res) {
        const now = clock();
        const data = readToken(engine.secrets, tokenOf(req), now);
        if (!data) {
            res.status(400).type('html').send(BAD_PAGE);
            return;
        }
        const action = String(req.originalUrl || req.url || '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
        res.status(200).type('html').send(ASK_PAGE.replace('__ACTION__', action));
    }

    function confirm(req, res) {
        const now = clock();
        const data = readToken(engine.secrets, tokenOf(req), now);
        if (!data) {
            res.status(400).type('html').send(BAD_PAGE);
            return;
        }
        waitlist.remove?.(data.id);
        res.status(200).type('html').send(DONE_PAGE);
    }

    /** GET shows a confirm form. POST removes that waitlist row. A bad token is 400. A second POST removes nothing. */
    function mount(target) {
        const form = express.urlencoded({ extended: false, limit: '8kb' });
        target.get('/email/waitlist/unsubscribe', show);
        target.post('/email/waitlist/unsubscribe', form, confirm);
    }

    if (router) mount(router);

    return { mount, onEvent, renderer, mintToken: (rowId, now = clock()) => mintToken(engine.secrets, rowId, now) };
}
