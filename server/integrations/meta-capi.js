/**
 * Meta Conversions API: a durable subscriber on order.paid.
 * The access token lives only in the secrets file. It is sent in the request body, never in the
 * address, and it is never written to a log, a checkout row or an export.
 * Purchases go out only when the feature is on, a pixel id is set, and the visitor granted the
 * banner's marketing category. The e-mail checkbox is a different consent and is never read here.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic, writeJsonAtomic } from '../atomic-write.js';
import { consentVersionMatches, parseCookieHeader, readConsent } from '../consent/cookies.js';
import { EVENT_PARK_AFTER, eventCursorsPath, onEventBus } from '../events.js';
import { clientIp } from '../login-limiter.js';
import { createPiiHasher } from '../privacy/ip-hash.js';
import { readPolicy } from '../regulated.js';
import { cmsSecretsDir } from '../secret.js';
import { siteSettingsPath } from '../settings-spec.js';
import { fromMinor } from '../shop/money.js';

/** Graph API version pinned to the current release (v27.0, 4 November 2026). */
export const META_GRAPH_VERSION = 'v27.0';
export const CAPI_PENDING_DAYS = 7;
export const CAPI_PENDING_MAX = 500;
export const CAPI_LOG_DAYS = 30;
export const CAPI_LOG_MAX = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const PIXEL_RE = /^\d{5,20}$/;
const TEST_CODE_RE = /^[A-Za-z0-9_-]{1,40}$/;
const BROWSER_ID_RE = /^fb\.\d+\.\d+\.[\w.-]{1,180}$/;
const CHECKOUT_SECRET_KEYS = ['ip', 'clientIp', 'rawIp', 'userAgent', 'ua', 'fbp', 'fbc'];

const sites = new Map();
const buses = new Map();

/** Per-site switches. `featureOn` defaults to off. `endpoint` replaces the Graph address (tests). */
export function configureMetaCapi({ dataPath, featureOn = () => false, endpoint = '', clock = () => Date.now() } = {}) {
    if (!dataPath)
        return;
    sites.set(dataPath, { featureOn, endpoint: String(endpoint || ''), clock });
    syncMetaCapi(dataPath);
}

/** Point one site's Purchase calls at a stub. Does nothing until configureMetaCapi has run. */
export function setMetaGraphEndpoint(dataPath, endpoint) {
    const site = sites.get(dataPath);
    if (site)
        site.endpoint = String(endpoint || '');
}

/** Default Graph address, or the injected endpoint when one is set. */
export function metaEventsUrl(pixelId, endpoint = '') {
    const over = String(endpoint || '').trim();
    if (over)
        return over;
    return `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events`;
}

/** SHA-256 hex of the trimmed, lower-case value. Empty in, empty out. */
export function hashIdentifier(value) {
    const text = String(value ?? '').trim().toLowerCase();
    if (!text)
        return '';
    return createHash('sha256').update(text).digest('hex');
}

export function capiPendingPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'capi-pending.json');
}

export function capiLogPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'capi-log.json');
}

function tokenPath(dataPath) {
    return join(cmsSecretsDir(dataPath), 'meta-capi-token');
}

export function readCapiToken(dataPath) {
    try {
        const text = readFileSync(tokenPath(dataPath), 'utf8').trim();
        return tokenAcceptable(text) ? text : '';
    }
    catch {
        return '';
    }
}

/** Write or remove the token. Returns false when there is nowhere to put it. */
export function writeCapiToken(dataPath, token) {
    if (!dataPath)
        return false;
    const file = tokenPath(dataPath);
    if (!token) {
        rmSync(file, { force: true });
        return true;
    }
    mkdirSync(cmsSecretsDir(dataPath), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${token}\n`, { mode: 0o600 });
    return true;
}

export function tokenAcceptable(value) {
    const text = String(value ?? '').trim();
    return text.length >= 8 && text.length <= 512 && !/[\s"'<>]/.test(text) && !/^•+$/.test(text);
}

/**
 * Digits for Meta: symbols removed, a leading 00 dropped, and a national number gets its
 * country's calling code. FR, NL, BE and CH drop one leading 0, and one 0 written directly
 * after the country code, whatever follows it. Empty when no digits remain.
 * shortcut: countries without one national length are not prefixed, add one when a shop sells there.
 */
const NATIONAL_PHONE = {
    NO: ['47', 8],
    DK: ['45', 8],
    IS: ['354', 7],
    US: ['1', 10],
    CA: ['1', 10],
    PL: ['48', 9],
    FR: ['33', 9, true],
    ES: ['34', 9],
    NL: ['31', 9, true],
    BE: ['32', 9, true],
    CH: ['41', 9, true],
    PT: ['351', 9],
};

export function normalizePhone(value, country) {
    const raw = String(value ?? '').trim();
    // Only a number written in international form (+ or 00) can carry "country code, then trunk 0".
    const international = raw.startsWith('+') || raw.startsWith('00');
    let digits = raw.replace(/\D/g, '');
    if (digits.startsWith('00'))
        digits = digits.slice(2);
    if (!digits)
        return '';
    const spec = NATIONAL_PHONE[String(country || '').trim().toUpperCase()];
    if (!spec)
        return digits;
    if (spec[2] && international && digits.startsWith(`${spec[0]}0`))
        return spec[0] + digits.slice(spec[0].length + 1);
    let national = digits;
    if (spec[2] && national.startsWith('0'))
        national = national.slice(1);
    if (national.length === spec[1])
        return spec[0] + national;
    return digits;
}

function readJson(file, fallback) {
    try {
        if (!existsSync(file))
            return fallback;
        const value = JSON.parse(readFileSync(file, 'utf8'));
        return value == null ? fallback : value;
    }
    catch {
        return fallback;
    }
}

function readSettings(dataPath) {
    const raw = readJson(siteSettingsPath(dataPath), {});
    return raw.sections && typeof raw.sections === 'object' ? raw.sections : {};
}

function pixelOf(settings) {
    const pixel = String(settings?.integrations?.metaPixelId || '').trim();
    return PIXEL_RE.test(pixel) ? pixel : '';
}

function privacyOf(settings) {
    const integrations = settings?.integrations && typeof settings.integrations === 'object' ? settings.integrations : {};
    const consent = integrations.consent && typeof integrations.consent === 'object' ? integrations.consent : {};
    const legal = settings?.legal && typeof settings.legal === 'object' ? settings.legal : {};
    const url = String(consent.privacyUrl || legal.privacyUrl || '').trim();
    if (!url || /[\r\n]/.test(url) || url.length > 300)
        return '';
    if (url.startsWith('/') && !url.startsWith('//'))
        return url;
    if (/^https?:\/\//i.test(url))
        return url;
    return '';
}

function testCodeOf(settings) {
    const code = String(settings?.integrations?.metaTestEventCode || '').trim();
    return TEST_CODE_RE.test(code) ? code : '';
}

function featureOn(dataPath, config) {
    const site = sites.get(dataPath);
    if (!site)
        return false;
    try {
        return site.featureOn(config) === true;
    }
    catch {
        return false;
    }
}

function nowOf(dataPath) {
    const clock = sites.get(dataPath)?.clock;
    try {
        return typeof clock === 'function' ? clock() : Date.now();
    }
    catch {
        return Date.now();
    }
}

function browserId(value) {
    const text = String(value || '').trim();
    return BROWSER_ID_RE.test(text) ? text : '';
}

function cleanIp(value) {
    const text = String(value || '').trim().slice(0, 60);
    if (!text || /[\s@]/.test(text))
        return '';
    return text;
}

function cleanUa(value) {
    // eslint-disable-next-line no-control-regex
    return String(value || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 400);
}

function readRows(file) {
    const rows = readJson(file, []);
    return Array.isArray(rows) ? rows : [];
}

function writeRows(file, rows) {
    mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
    writeJsonAtomic(file, rows, { mode: 0o600 });
}

function pendingRows(dataPath) {
    return readRows(capiPendingPath(dataPath));
}

function logRows(dataPath) {
    return readRows(capiLogPath(dataPath));
}

function pendingStale(row, now) {
    const at = Date.parse(row?.at || '');
    if (!Number.isFinite(at))
        return true;
    return now - at > CAPI_PENDING_DAYS * DAY_MS;
}

/** Fresh rows only, newest kept, oldest dropped once the file is past its cap. */
function keepPending(rows, now) {
    const fresh = rows.filter((row) => row && !pendingStale(row, now));
    fresh.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
    return fresh.length > CAPI_PENDING_MAX ? fresh.slice(-CAPI_PENDING_MAX) : fresh;
}

/** Drop rows older than 7 days and any past the cap. Returns the rows that were past 7 days. */
function purgePendingFile(dataPath, now) {
    const rows = pendingRows(dataPath);
    if (!rows.length)
        return [];
    const expired = rows.filter((row) => pendingStale(row, now));
    const kept = keepPending(rows.filter((row) => !pendingStale(row, now)), now);
    if (expired.length || kept.length !== rows.length) {
        try {
            writeRows(capiPendingPath(dataPath), kept);
        }
        catch { /* the next write tries again */ }
    }
    return expired;
}

function removePending(dataPath, ref) {
    if (!ref)
        return;
    const now = nowOf(dataPath);
    const current = pendingRows(dataPath);
    const kept = keepPending(current.filter((row) => row?.ref !== ref), now);
    if (kept.length === current.length && kept.every((row, i) => row === current[i]))
        return;
    try {
        writeRows(capiPendingPath(dataPath), kept);
    }
    catch { /* the next write tries again */ }
}

function dropAllPending(dataPath) {
    const rows = pendingRows(dataPath);
    if (!rows.length)
        return;
    for (const row of rows)
        stripCheckout(dataPath, row?.ref);
    try {
        writeRows(capiPendingPath(dataPath), []);
    }
    catch { /* the daily purge tries again */ }
}

/** Drop a raw client address, browser and Meta ids from a checkout row, when one was stored. */
function stripCheckout(dataPath, ref) {
    if (!ref)
        return;
    const file = join(dataPath, 'cms', 'checkouts.json');
    const rows = readRows(file);
    let changed = false;
    for (const row of rows) {
        if (row?.ref !== ref)
            continue;
        for (const key of CHECKOUT_SECRET_KEYS) {
            if (key in row) {
                delete row[key];
                changed = true;
            }
        }
    }
    if (changed)
        writeJsonAtomic(file, rows);
}

function findOrder(dataPath, orderId) {
    const id = String(orderId || '');
    if (!id)
        return null;
    return readRows(join(dataPath, 'cms', 'orders.json')).find((row) => row && row.id === id) || null;
}

function findCheckout(dataPath, ref) {
    return readRows(join(dataPath, 'cms', 'checkouts.json')).find((row) => row?.ref === ref) || null;
}

function contentIds(lines) {
    const ids = [];
    for (const line of Array.isArray(lines) ? lines : []) {
        const id = String(line?.productId || '').trim().slice(0, 80);
        if (id && !ids.includes(id))
            ids.push(id);
    }
    return ids.slice(0, 50);
}

function categoryNames(dataPath, ids) {
    const products = readRows(join(dataPath, 'cms', 'products.json'));
    const categories = readRows(join(dataPath, 'cms', 'categories.json'));
    const byId = new Map(categories.map((row) => [String(row?.id || ''), String(row?.name || '').trim()]));
    const names = [];
    for (const id of ids) {
        const product = products.find((row) => row && String(row.id) === id);
        const name = byId.get(String(product?.categoryId || '')) || '';
        if (name && !names.includes(name))
            names.push(name);
    }
    return names;
}

function customData(dataPath, order, regulated) {
    const ids = contentIds(order.lines);
    const data = {
        value: fromMinor(order.totalMinor, order.currency),
        currency: /^[A-Za-z]{3}$/.test(String(order.currency || '')) ? String(order.currency).toUpperCase() : 'NOK',
    };
    if (ids.length)
        data.content_ids = ids;
    if (regulated)
        return data;
    const names = (Array.isArray(order.lines) ? order.lines : []).map((line) => String(line?.name || '').trim()).filter(Boolean);
    if (names.length)
        data.content_name = names.slice(0, 20).join(', ').slice(0, 400);
    const categories = categoryNames(dataPath, ids);
    if (categories.length)
        data.content_category = categories.slice(0, 20).join(', ').slice(0, 400);
    return data;
}

function userData(order, pending) {
    const data = {};
    const em = hashIdentifier(order.customerEmail);
    const ph = hashIdentifier(normalizePhone(order.customerPhone, order.country));
    if (em)
        data.em = [em];
    if (ph)
        data.ph = [ph];
    if (pending?.ip)
        data.client_ip_address = pending.ip;
    if (pending?.ua)
        data.client_user_agent = pending.ua;
    if (pending?.fbp)
        data.fbp = pending.fbp;
    if (pending?.fbc)
        data.fbc = pending.fbc;
    return data;
}

function freshPending(dataPath, ref) {
    if (!ref)
        return null;
    return pendingRows(dataPath).find((item) => item?.ref === ref) || null;
}

function alreadySettled(dataPath, eventId) {
    return logRows(dataPath).some((row) => row?.eventId === eventId && (row.ok === true || row.permanent === true));
}

function rememberSend(dataPath, row, now) {
    const cutoff = now - CAPI_LOG_DAYS * DAY_MS;
    const kept = logRows(dataPath).filter((item) => item?.eventId !== row.eventId && Date.parse(item?.at || '') >= cutoff);
    kept.push(row);
    writeRows(capiLogPath(dataPath), kept.slice(-CAPI_LOG_MAX));
}

function sourceUrl(dataPath) {
    const fromEnv = String(process.env.CMS_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    const stored = String(readJson(join(dataPath, 'cms', 'shop', 'meta.json'), {})?.origin || '').replace(/\/$/, '');
    const origin = /^https?:\/\//i.test(fromEnv) ? fromEnv : stored;
    return /^https?:\/\//i.test(origin) ? `${origin}/` : '';
}

function redact(error, token) {
    const message = String(error?.message || error || 'error').slice(0, 300);
    return token ? message.split(token).join('redacted') : message;
}

function eventTime(order, evt, now) {
    const parsed = Date.parse(order?.purchasedAt || evt?.at || '');
    return Math.floor((Number.isFinite(parsed) ? parsed : now) / 1000);
}

/**
 * Checkout-row fields: the banner snapshot and a salted address hash.
 * With marketing consent the raw address, browser and Meta ids are written to the pending file.
 * Returns {} when the feature is off or the site has no pixel id, so the checkout row is unchanged.
 */
export function checkoutCapiFields(req, { dataPath = '', email = '', ref = '' } = {}) {
    if (!featureOn(dataPath) || !pixelOf(readSettings(dataPath)))
        return {};
    const consent = readConsent(req);
    const current = consent.chosen === true && consentVersionMatches(consent.v, readSettings(dataPath)?.integrations?.consent?.version);
    const snapshot = {
        v: consent.chosen ? consent.v : 0,
        analytics: current && consent.analytics === true,
        marketing: current && consent.marketing === true,
    };
    const ip = cleanIp(clientIp(req));
    let ipHash = '';
    try {
        ipHash = createPiiHasher({ dataPath }).ipHash(ip);
    }
    catch {
        /* a missing salt leaves the hash blank */
    }
    if (snapshot.marketing && ref) {
        const cookies = parseCookieHeader(req?.headers?.cookie || req?.get?.('cookie') || '');
        const row = { ref: String(ref).slice(0, 80), at: new Date(nowOf(dataPath)).toISOString(), emailHash: hashIdentifier(email) };
        const ua = cleanUa(req?.headers?.['user-agent'] || req?.get?.('user-agent') || '');
        const fbp = browserId(cookies._fbp);
        const fbc = browserId(cookies._fbc);
        if (ip)
            row.ip = ip;
        if (ua)
            row.ua = ua;
        if (fbp)
            row.fbp = fbp;
        if (fbc)
            row.fbc = fbc;
        const rows = pendingRows(dataPath).filter((item) => item?.ref !== row.ref);
        rows.push(row);
        try {
            writeRows(capiPendingPath(dataPath), keepPending(rows, nowOf(dataPath)));
        }
        catch { /* a full disk or a blocked path must not break checkout */ }
    }
    return { consentSnapshot: snapshot, ipHash };
}

function finishDelivery(dataPath, ref) {
    try {
        removePending(dataPath, ref);
        stripCheckout(dataPath, ref);
    }
    catch { /* the row is still inside the 7-day purge */ }
}

function noteDelivery(dataPath, row, now) {
    try {
        rememberSend(dataPath, row, now);
    }
    catch { /* a full disk must not hide a Graph error */ }
}

/** The body is discarded: a Graph error can echo the access token. */
async function postGraph(dataPath, pixel, token, payload) {
    const response = await fetch(metaEventsUrl(pixel, sites.get(dataPath)?.endpoint || ''), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
    });
    await response.text();
    return response;
}

function attemptWillPark(dataPath, evtId) {
    const row = readJson(eventCursorsPath(dataPath), {})?.subscribers?.['meta-capi'];
    const attempts = row?.failing?.id === evtId ? (Number(row.failing.attempts) || 0) + 1 : 1;
    return attempts >= EVENT_PARK_AFTER;
}

/** Purchase for one paid order. No call unless the banner granted marketing. Never throws the token. */
export async function deliverOrderPaid(evt, { dataPath = '', clock = () => Date.now() } = {}) {
    const now = clock();
    purgePendingFile(dataPath, now);
    const hinted = String(evt?.data?.checkoutRef || '').slice(0, 80);
    if (!featureOn(dataPath)) {
        finishDelivery(dataPath, hinted);
        return;
    }
    if (paidDuringOff(dataPath, evt)) {
        finishDelivery(dataPath, hinted);
        return;
    }
    const settings = readSettings(dataPath);
    const pixel = pixelOf(settings);
    const token = readCapiToken(dataPath);
    if (!pixel || !token || !privacyOf(settings)) {
        finishDelivery(dataPath, hinted);
        return;
    }
    const order = findOrder(dataPath, evt?.data?.orderId);
    const number = String(order?.number || '').trim();
    if (!order || !number) {
        finishDelivery(dataPath, hinted);
        return;
    }
    const ref = String(evt?.data?.checkoutRef || order.checkoutRef || '').slice(0, 80);
    const code = testCodeOf(settings);
    if (order.test === true && !code) {
        finishDelivery(dataPath, ref);
        return;
    }
    const checkout = ref ? findCheckout(dataPath, ref) : null;
    if (checkout?.consentSnapshot?.marketing !== true) {
        finishDelivery(dataPath, ref);
        return;
    }
    const eventId = `order_${number}`;
    if (alreadySettled(dataPath, eventId)) {
        finishDelivery(dataPath, ref);
        return;
    }
    const pending = freshPending(dataPath, ref);
    const source = sourceUrl(dataPath);
    const body = {
        data: [{
            event_name: 'Purchase',
            event_time: eventTime(order, evt, now),
            event_id: eventId,
            action_source: 'website',
            ...(source ? { event_source_url: source } : {}),
            user_data: userData(order, pending),
            custom_data: customData(dataPath, order, readPolicy(settings).active === true),
        }],
        ...(code ? { test_event_code: code } : {}),
        access_token: token,
    };
    let response;
    try {
        response = await postGraph(dataPath, pixel, token, body);
    }
    catch (error) {
        noteDelivery(dataPath, { at: new Date(now).toISOString(), eventId, ref, ok: false, status: 0 }, now);
        if (attemptWillPark(dataPath, evt?.id))
            finishDelivery(dataPath, ref);
        // The caught message can repeat the access token, so the thrown error keeps only the redacted text.
        // eslint-disable-next-line preserve-caught-error
        throw new Error(redact(error, token));
    }
    if (!response.ok) {
        const status = response.status;
        const retry = status === 429 || status >= 500;
        noteDelivery(dataPath, {
            at: new Date(now).toISOString(),
            eventId,
            ref,
            ok: false,
            status,
            ...(retry ? {} : { permanent: true }),
        }, now);
        if (!retry || attemptWillPark(dataPath, evt?.id))
            finishDelivery(dataPath, ref);
        if (retry)
            throw new Error(`Meta answered ${status}`);
        return;
    }
    finishDelivery(dataPath, ref);
    noteDelivery(dataPath, { at: new Date(now).toISOString(), eventId, ref, ok: true, status: response.status }, now);
}

/** The last 20 deliveries: time, event and status. No address, no hash, no access key. */
export function listCapiDeliveries(dataPath) {
    return logRows(dataPath).slice(-20).reverse().map((row) => ({
        at: String(row?.at || ''),
        event: String(row?.eventId || ''),
        status: row?.ok === true ? 'sent' : String(row?.status ?? 'failed'),
    }));
}

/** One Purchase sent with the saved test event code. Refused when that code is not set. */
export async function sendMetaTestEvent(dataPath) {
    if (!featureOn(dataPath))
        return { status: 400, body: { ok: false } };
    const settings = readSettings(dataPath);
    const code = testCodeOf(settings);
    if (!code)
        return { status: 400, body: { errors: { testEventCode: 'testEventCode' } } };
    const pixel = pixelOf(settings);
    const token = readCapiToken(dataPath);
    if (!pixel || !token || !privacyOf(settings))
        return { status: 400, body: { errors: { privacyUrl: 'privacyUrl' } } };
    const now = nowOf(dataPath);
    const eventId = `test_${now}`;
    const payload = {
        data: [{
            event_name: 'Purchase',
            event_time: Math.floor(now / 1000),
            event_id: eventId,
            action_source: 'website',
            user_data: { em: [hashIdentifier('buyer@example.invalid')] },
            custom_data: { currency: 'NOK', value: 1 },
        }],
        test_event_code: code,
        access_token: token,
    };
    const at = new Date(now).toISOString();
    try {
        const response = await postGraph(dataPath, pixel, token, payload);
        noteDelivery(dataPath, { at, eventId, ref: '', ok: response.ok, status: response.status, ...(response.ok ? {} : { permanent: true }) }, now);
        return response.ok ? { status: 200, body: { ok: true } } : { status: 502, body: { ok: false } };
    }
    catch {
        noteDelivery(dataPath, { at, eventId, ref: '', ok: false, status: 0 }, now);
        return { status: 502, body: { ok: false } };
    }
}

function addressOf(value) {
    const email = String(value ?? '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function sameAddress(value, address) {
    return String(value || '').trim().toLowerCase() === address;
}

function refsFor(dataPath, address, hash) {
    const refs = new Set();
    for (const row of readRows(join(dataPath, 'cms', 'checkouts.json'))) {
        if (sameAddress(row?.email, address) && row.ref)
            refs.add(row.ref);
    }
    for (const row of readRows(join(dataPath, 'cms', 'orders.json'))) {
        if (sameAddress(row?.customerEmail, address) && row.checkoutRef)
            refs.add(row.checkoutRef);
    }
    for (const row of [...pendingRows(dataPath), ...logRows(dataPath)]) {
        if (row?.emailHash === hash && row.ref)
            refs.add(row.ref);
    }
    return refs;
}

function matchesPerson(row, hash, refs) {
    return row?.emailHash === hash || refs.has(row?.ref);
}

function expired(row, now, days) {
    const at = Date.parse(row?.at || '');
    return Number.isFinite(at) && now - at > days * DAY_MS;
}

function publicPending(row) {
    return {
        ref: row.ref || '',
        at: row.at || '',
        ...(row.ip ? { ip: row.ip } : {}),
        ...(row.ua ? { ua: row.ua } : {}),
        ...(row.fbp ? { fbp: row.fbp } : {}),
        ...(row.fbc ? { fbc: row.fbc } : {}),
    };
}

/** Pending file (7 days) and send log (30 days) for the personal-data registry. */
export function capiPersonalStores(dataPath) {
    let aged = 0;
    function person(email) {
        const address = addressOf(email);
        if (!address)
            return null;
        const hash = hashIdentifier(address);
        return { address, hash, refs: refsFor(dataPath, address, hash) };
    }
    return [
        {
            id: 'capi-pending',
            owner: 'integrations',
            path: 'cms/private/capi-pending.json',
            fields: ['client address', 'browser', 'Meta browser id', 'Meta click id'],
            retention: { days: CAPI_PENDING_DAYS, action: 'delete', removesOnCount: true },
            export(email) {
                const who = person(email);
                if (!who)
                    return [];
                return pendingRows(dataPath).filter((row) => matchesPerson(row, who.hash, who.refs)).map(publicPending);
            },
            erase(email) {
                const who = person(email);
                if (!who)
                    return { action: 'delete', removed: 0 };
                const rows = pendingRows(dataPath);
                const without = rows.filter((row) => !matchesPerson(row, who.hash, who.refs));
                const kept = keepPending(without, nowOf(dataPath));
                if (kept.length !== rows.length)
                    writeRows(capiPendingPath(dataPath), kept);
                return { action: 'delete', removed: rows.length - without.length };
            },
            retentionCandidates(now) {
                const expired = purgePendingFile(dataPath, now);
                aged = expired.length;
                return expired.map((row) => ({ ref: row.ref || '', email: '' }));
            },
            applyRetention(now) {
                const remembered = aged;
                aged = 0;
                const expired = purgePendingFile(dataPath, now);
                return { action: 'delete', removed: remembered || expired.length };
            },
        },
        {
            id: 'capi-log',
            owner: 'integrations',
            path: 'cms/private/capi-log.json',
            fields: ['event id', 'checkout ref'],
            retention: { days: CAPI_LOG_DAYS, action: 'delete' },
            export(email) {
                const who = person(email);
                if (!who)
                    return [];
                return logRows(dataPath).filter((row) => matchesPerson(row, who.hash, who.refs)).map((row) => ({ at: row.at || '', eventId: row.eventId || '', ref: row.ref || '' }));
            },
            erase(email) {
                const who = person(email);
                if (!who)
                    return { action: 'delete', removed: 0 };
                const file = capiLogPath(dataPath);
                const rows = logRows(dataPath);
                const kept = rows.filter((row) => !matchesPerson(row, who.hash, who.refs));
                if (kept.length !== rows.length)
                    writeRows(file, kept);
                return { action: 'delete', removed: rows.length - kept.length };
            },
            retentionCandidates(now) {
                return logRows(dataPath).filter((row) => expired(row, now, CAPI_LOG_DAYS)).map((row) => ({ ref: row.eventId || '', email: '' }));
            },
            applyRetention(now) {
                const file = capiLogPath(dataPath);
                const rows = logRows(dataPath);
                const kept = rows.filter((row) => !expired(row, now, CAPI_LOG_DAYS));
                if (kept.length !== rows.length)
                    writeRows(file, kept);
                return { action: 'delete', removed: rows.length - kept.length };
            },
        },
    ];
}

function capiSwitchPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'capi-switch.json');
}

function readSwitch(dataPath) {
    const state = readJson(capiSwitchPath(dataPath), {});
    return state && typeof state === 'object' && !Array.isArray(state) ? state : {};
}

/** True while the feature is off: offAt is set and onAt is not a time. Turning off drops onAt, so any recorded onAt means the window is closed. */
function switchOpen(state) {
    const offAt = Date.parse(state?.offAt || '');
    if (!Number.isFinite(offAt))
        return false;
    return !Number.isFinite(Date.parse(state?.onAt || ''));
}

/** True when evt.at falls inside the off window in capi-switch.json, including the turn-on millisecond. */
function paidDuringOff(dataPath, evt) {
    const at = Date.parse(evt?.at || '');
    if (!Number.isFinite(at))
        return false;
    const state = readSwitch(dataPath);
    const offAt = Date.parse(state?.offAt || '');
    if (!Number.isFinite(offAt) || at < offAt)
        return false;
    const onAt = Date.parse(state?.onAt || '');
    if (!Number.isFinite(onAt))
        return true;
    return at <= onAt;
}

/**
 * Remember an off window in capi-switch.json ({offAt, onAt}). The dispatcher owns
 * events-cursors.json and rewrites it when a delivery returns, so the window cannot live there.
 * `off` opens the window. `resume` closes it and moves the cursor to the newest event, so a
 * purchase paid while off is not sent later. No open window: the cursor stays, and a restart
 * still delivers what was paid while the feature was on.
 */
function parkCursor(dataPath, bus, mode) {
    try {
        const file = capiSwitchPath(dataPath);
        const now = new Date(nowOf(dataPath)).toISOString();
        if (mode === 'off') {
            writeJsonAtomic(file, { offAt: now });
            return;
        }
        const state = readSwitch(dataPath);
        if (!switchOpen(state))
            return;
        const cursors = bus.readCursors();
        const row = cursors?.subscribers?.['meta-capi'];
        if (row) {
            const last = bus.readEvents().at(-1);
            if (last)
                row.cursor = last.id;
            row.failing = null;
            delete row.offAt;
            writeJsonAtomic(eventCursorsPath(dataPath), cursors);
        }
        // A stepped-back clock must not record the end before the start.
        const offMs = Date.parse(state.offAt);
        const onAt = offMs > Date.parse(now) ? state.offAt : now;
        writeJsonAtomic(file, { offAt: state.offAt, onAt });
    }
    catch (error) {
        buses.get(dataPath)?.log?.warn?.(`[cms] The Meta purchase window could not be saved (${error?.code || 'error'}).`);
    }
}

/** Subscribe while the feature is on, and drop the raw rows when it is turned off. `config` is the hub answer the listener was given. */
export function syncMetaCapi(dataPath, config) {
    const entry = buses.get(dataPath);
    if (!entry || !sites.has(dataPath))
        return;
    if (featureOn(dataPath, config)) {
        // Before the already-subscribed return: another process may have opened the window.
        parkCursor(dataPath, entry.bus, 'resume');
        if (entry.stop)
            return;
        entry.stop = entry.bus.subscribe('meta-capi', {
            durable: true,
            types: ['order.paid'],
            handle: (evt) => deliverOrderPaid(evt, { dataPath, clock: () => nowOf(dataPath) }),
        });
        return;
    }
    if (!entry.stop)
        return;
    entry.stop();
    entry.stop = null;
    parkCursor(dataPath, entry.bus, 'off');
    dropAllPending(dataPath);
}

onEventBus((bus, ctx) => {
    buses.set(ctx.dataPath, { bus, stop: null, log: ctx.log });
    bus.subscribe('meta-capi-feature', {
        types: ['features.changed'],
        handle: () => syncMetaCapi(ctx.dataPath),
    });
    syncMetaCapi(ctx.dataPath);
});
