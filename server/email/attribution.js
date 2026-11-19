/**
 * Click attribution for email: the signed redirect, the asoldi_em cookie, the fields copied
 * onto a checkout and an order, and the recovery report.
 *
 * The click token and the cookie are signed with the email secret (server/email/secrets.js),
 * never the admin secret, so a new admin secret leaves a link in mail already sent working.
 * When the email secret file does not exist the click route answers 404 and creates nothing.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { existsSync } from 'fs';
import { emailSecretPath } from './secrets.js';
import { readIntents } from './jobs.js';
import { RECOVERY_DEFAULTS } from './recovery.js';
import { normalizeCustomerEmail } from '../shop/customers.js';
import { parseCookies, readCart, writeCart } from '../shop/cart.js';
import { isBuyable } from '../shop/product.js';
import { setVisitorCookie } from '../consent/cookies.js';

export const ATTR_COOKIE = 'asoldi_em';
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

function clean(value, max = 80) {
    return String(value ?? '').trim().slice(0, max);
}

/** Two equal-length strings, compared without an early answer. */
function macEqual(a, b) {
    const left = Buffer.from(String(a));
    const right = Buffer.from(String(b));
    return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

/** `<base64url JSON>.<base64url HMAC>` signed with deriveKey(purpose). */
function pack(secrets, purpose, payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const mac = createHmac('sha256', secrets.deriveKey(purpose)).update(body).digest('base64url');
    return `${body}.${mac}`;
}

/** The payload, or null when the mac does not match or the body is not JSON. */
function unpack(secrets, purpose, token) {
    const text = String(token || '');
    const dot = text.indexOf('.');
    if (dot < 1)
        return null;
    const body = text.slice(0, dot);
    const mac = text.slice(dot + 1);
    const expect = createHmac('sha256', secrets.deriveKey(purpose)).update(body).digest('base64url');
    if (!macEqual(mac, expect))
        return null;
    try {
        const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
    }
    catch {
        return null;
    }
}

/**
 * A click token. payload: { src, ref, step, u, add }. `secrets` is the engine's secrets
 * ({ deriveKey }).
 */
export function clickToken(secrets, payload) {
    const body = {};
    if (payload?.src)
        body.src = clean(payload.src, 40);
    if (payload?.ref)
        body.ref = clean(payload.ref, 80);
    if (Number.isInteger(payload?.step))
        body.step = payload.step;
    if (payload?.u)
        body.u = String(payload.u);
    if (payload?.add)
        body.add = clean(payload.add, 80);
    return pack(secrets, 'click', body);
}

/** The click payload, or null when the mac is wrong. */
export function readClickToken(secrets, token) {
    return unpack(secrets, 'click', token);
}

/** Absolute URL of the click redirect for a payload. */
export function clickUrl(origin, secrets, payload) {
    const base = String(origin || '').replace(/\/+$/, '');
    return `${base}/api/cms/email/c/${clickToken(secrets, payload)}`;
}

/** A relative path (`/` but not `//` or `/\\`, no control characters) or an http(s) URL of `origin`. */
export function clickTargetOk(target, origin) {
    // eslint-disable-next-line no-control-regex
    if (typeof target !== 'string' || !target || /[\u0000-\u001f\u007f]/.test(target))
        return false;
    if (target.startsWith('/'))
        return !target.startsWith('//') && !target.startsWith('/\\') && !target.includes('\\');
    let url;
    try {
        url = new URL(target);
    }
    catch {
        return false;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        return false;
    return url.origin === origin;
}

/**
 * Click attribution, the cookie and the report.
 * deps: dataPath, clock, engine, emailState, shop, store, recovery, log, siteOrigin(req).
 */
export function createAttribution({ dataPath, clock = () => Date.now(), engine, emailState, shop, store, siteOrigin = () => '', log = console } = {}) {
    const warn = (error) => log.warn?.(`[cms] Cart recovery: ${error?.message || error}`);

    /**
     * Write asoldi_em through the consent helper (marketing). Nothing is written, and false is
     * returned, unless the visitor granted marketing. data: { src, ref, step, at }.
     */
    function setCookie(res, req, data) {
        const payload = {
            src: clean(data?.src, 40),
            ref: clean(data?.ref, 80),
            step: Number.isInteger(data?.step) ? data.step : null,
            at: clean(data?.at, 40),
        };
        const value = pack(engine.secrets, 'attr', payload);
        return setVisitorCookie(res, req, ATTR_COOKIE, value, { category: 'marketing', maxAgeSec: COOKIE_MAX_AGE });
    }

    /** The cookie payload, or null when the mac is wrong or it is older than 30 days. */
    function readCookie(req, now = clock()) {
        const raw = parseCookies(req?.headers?.cookie)[ATTR_COOKIE];
        if (!raw || !existsSync(emailSecretPath(dataPath)))
            return null;
        const data = unpack(engine.secrets, 'attr', raw);
        if (!data)
            return null;
        const at = Date.parse(data.at || '');
        if (!Number.isFinite(at) || now - at > COOKIE_MAX_AGE * 1000)
            return null;
        return {
            src: clean(data.src, 40),
            ref: clean(data.ref, 80),
            step: Number.isInteger(data.step) ? data.step : null,
            at: new Date(at).toISOString(),
        };
    }

    /**
     * The order's attribution.email, or {}. A cookie wins; otherwise the newest intent of any
     * kind whose step was sent to this address within the attribution window.
     */
    function orderFields(checkout, email) {
        if (!emailState?.active?.())
            return {};
        const cookie = checkout?.attribution?.email;
        if (cookie && typeof cookie === 'object' && !Array.isArray(cookie)) {
            return {
                attribution: {
                    email: {
                        src: clean(cookie.src, 40),
                        ref: clean(cookie.ref, 80),
                        step: Number.isInteger(cookie.step) ? cookie.step : null,
                        method: 'click',
                        at: clean(cookie.at, 40),
                    },
                },
            };
        }
        const match = emailMatch(email, clock());
        return match ? { attribution: { email: match } } : {};
    }

    function emailMatch(email, now) {
        const address = normalizeCustomerEmail(email);
        if (!address)
            return null;
        const windowMs = RECOVERY_DEFAULTS.attributionDays * DAY_MS;
        let best = null;
        for (const row of readIntents(dataPath).items) {
            if (normalizeCustomerEmail(row?.email) !== address)
                continue;
            for (const step of row.steps || []) {
                const sent = Date.parse(step?.sentAt || '');
                if (step?.result !== 'sent' || !Number.isFinite(sent) || now - sent > windowMs)
                    continue;
                if (!best || sent > best.sent)
                    best = { row, step, sent };
            }
        }
        if (!best)
            return null;
        return {
            src: clean(best.row.kind, 40),
            ref: clean(best.row.id, 80),
            step: Number.isInteger(best.step.i) ? best.step.i : null,
            method: 'email-match',
            at: clean(best.step.sentAt, 40),
        };
    }

    /** GET /email/c/:token. 404 when the email secret was never created. */
    function handleClick(req, res) {
        res.set('Cache-Control', 'no-store');
        if (!existsSync(emailSecretPath(dataPath))) {
            res.status(404).json({ code: 'disabled' });
            return;
        }
        const data = readClickToken(engine.secrets, req.params?.token);
        if (!data) {
            res.status(400).json({ code: 'bad_token' });
            return;
        }
        const origin = siteOrigin(req) || '';
        if (!clickTargetOk(data.u, origin)) {
            res.status(400).json({ code: 'bad_target' });
            return;
        }
        if (data.add) {
            try {
                const product = store?.getProductById?.(clean(data.add, 80));
                if (product && isBuyable(product)) {
                    const cart = readCart(req, shop.adminSecret);
                    const present = cart.items.some((item) => item.productId === product.id && (item.variantId || 'default') === 'default');
                    if (!present)
                        cart.items.push({ productId: product.id, variantId: 'default', quantity: 1 });
                    writeCart(res, cart, shop.adminSecret, { secure: origin.startsWith('https:') });
                }
            }
            catch (error) {
                warn(error);
            }
        }
        const at = new Date(clock()).toISOString();
        setCookie(res, req, {
            src: data.src || '',
            ref: data.ref || '',
            step: Number.isInteger(data.step) ? data.step : null,
            at,
        });
        res.redirect(303, data.u);
    }

    /**
     * Recovery figures for intents abandoned in [from, to] (default the last 30 days).
     * Test rows are left out. hub is the hub stats body in engine mode when that call answers 200.
     */
    async function report({ from, to } = {}) {
        const now = clock();
        const toMs = Number.isFinite(Date.parse(to)) ? Date.parse(to) : now;
        const fromMs = Number.isFinite(Date.parse(from)) ? Date.parse(from) : toMs - 30 * DAY_MS;
        const rows = readIntents(dataPath).items.filter((row) => row?.kind === 'cart-recovery' && row.test !== true);
        const inWindow = rows.filter((row) => {
            const at = Date.parse(row.abandonedAt || '');
            return Number.isFinite(at) && at >= fromMs && at <= toMs;
        });
        const orders = new Map((store?.getAllOrders?.() || []).filter((order) => order && order.test !== true).map((order) => [order.id, order]));
        const emailed = (row) => (row.steps || []).some((step) => step?.result === 'sent');
        const emailable = inWindow.filter((row) => !(row.status === 'stopped' && (row.closeReason === 'no_consent' || row.closeReason === 'no_email')));
        const contactedRows = inWindow.filter(emailed);
        const recoveredRows = inWindow.filter((row) => row.status === 'recovered');
        const recoveredOrders = recoveredRows.map((row) => orders.get(row.orderId)).filter(Boolean);
        const indexes = new Set();
        for (const row of inWindow)
            for (const step of row.steps || [])
                if (Number.isInteger(step?.i))
                    indexes.add(step.i);
        const byStep = [...indexes].sort((a, b) => a - b).map((index) => {
            const sentRows = inWindow.filter((row) => (row.steps || []).some((step) => step.i === index && step.result === 'sent'));
            const clicked = inWindow.filter((row) => (row.steps || []).some((step) => step.i === index && step.clickedAt)).length;
            const ofStep = recoveredOrders.filter((order) => order.attribution?.email?.step === index);
            return {
                step: index,
                sent: sentRows.length,
                clicked,
                recovered: ofStep.length,
                revenueMinor: ofStep.reduce((sum, order) => sum + (Number(order.totalMinor) || 0), 0),
            };
        });
        const byMethod = { click: 0, 'email-match': 0 };
        for (const order of recoveredOrders) {
            const method = order.attribution?.email?.method;
            if (method === 'click' || method === 'email-match')
                byMethod[method] += 1;
        }
        const contacted = contactedRows.length;
        const recovered = recoveredRows.length;
        let hub = null;
        if (engine?.mode?.().mode === 'engine') {
            try {
                const answer = await engine.hub.stats({ from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() });
                if (answer?.status === 200)
                    hub = answer.body ?? null;
            }
            catch (error) {
                warn(error);
            }
        }
        return {
            from: new Date(fromMs).toISOString(),
            to: new Date(toMs).toISOString(),
            recovery: {
                abandoned: inWindow.length,
                emailable: emailable.length,
                contacted,
                recovered,
                recoveredRevenueMinor: recoveredOrders.reduce((sum, order) => sum + (Number(order.totalMinor) || 0), 0),
                recoveryRate: contacted ? Math.round((recovered / contacted) * 1000) / 1000 : 0,
                byStep,
                byMethod,
            },
            hub,
        };
    }

    return { setCookie, readCookie, orderFields, handleClick, report, clickToken: (payload) => clickToken(engine.secrets, payload) };
}
