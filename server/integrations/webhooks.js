/**
 * Outbound webhooks. Each enabled webhook subscribed to a bus event gets one delivery.
 * The secret is returned only when it is created or rotated. Deliveries are signed and
 * retried on the scheduler; a second bus delivery of the same event does not send again.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withPathLock, writeJsonAtomic } from '../atomic-write.js';
import { EVENT_TYPE_NAMES, isEventType } from '../event-types.js';
import { onEventBus } from '../events.js';
import { completeLines, createJsonlFile } from '../jsonl-file.js';
import { requireOwner } from '../ranks.js';
import { checkOutboundUrl, guardedRequest } from './net-guard.js';

/** Delays after the first attempt: 1 min, 5 min, 30 min, 2 h, 6 h. */
export const WEBHOOK_RETRY_DELAYS_MS = Object.freeze([60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000]);
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_MS.length + 1;
export const WEBHOOK_LOG_DAYS = 30;
const SNIPPET_MAX = 200;
const URL_MAX = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

const sites = new Map();
const buses = new Map();
const jobs = new Set();
const inflight = new Set();

const URL_ERRORS = {
    https_only: 'The address must use https.',
    blocked_address: 'That address is not allowed.',
    invalid_url: 'The address is not a valid URL.',
    dns: 'The address could not be resolved.',
};

export function webhooksPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'webhooks.json');
}

export function deliveryLogPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'webhook-deliveries.jsonl');
}

function siteOf(dataPath) {
    return sites.get(dataPath) || null;
}

function nowOf(dataPath) {
    const clock = siteOf(dataPath)?.clock;
    try {
        return typeof clock === 'function' ? clock() : Date.now();
    }
    catch {
        return Date.now();
    }
}

function featureOn(dataPath, config) {
    const site = siteOf(dataPath);
    if (!site) return false;
    try {
        return site.featureOn(config) === true;
    }
    catch {
        return false;
    }
}

function readJson(file, fallback) {
    try {
        if (!existsSync(file)) return fallback;
        const value = JSON.parse(readFileSync(file, 'utf8'));
        return value == null ? fallback : value;
    }
    catch {
        return fallback;
    }
}

function readStore(dataPath) {
    const raw = readJson(webhooksPath(dataPath), { webhooks: [] });
    const rows = Array.isArray(raw) ? raw : raw.webhooks;
    return Array.isArray(rows) ? rows.filter((row) => row && typeof row.id === 'string') : [];
}

function writeStore(dataPath, rows) {
    const file = webhooksPath(dataPath);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeJsonAtomic(file, { v: 1, webhooks: rows }, { mode: 0o600 });
}

function logFile(dataPath) {
    return createJsonlFile(deliveryLogPath(dataPath));
}

function readLog(dataPath) {
    const out = [];
    for (const line of logFile(dataPath).read().split('\n')) {
        if (!line.trim()) continue;
        try {
            const row = JSON.parse(line);
            if (row && typeof row.id === 'string') out.push(row);
        }
        catch { /* a torn line is skipped */ }
    }
    return out;
}

function appendLog(dataPath, row) {
    const file = deliveryLogPath(dataPath);
    const fresh = !existsSync(file);
    logFile(dataPath).append(JSON.stringify(row));
    if (fresh) {
        try { chmodSync(file, 0o600); }
        catch { /* the private folder is not served */ }
    }
}

function latestById(rows) {
    const map = new Map();
    for (const row of rows) map.set(row.id, row);
    return [...map.values()];
}

function newId(prefix) {
    return `${prefix}_${randomBytes(8).toString('hex')}`;
}

function publicWebhook(row) {
    return {
        id: row.id,
        url: row.url,
        events: [...row.events],
        enabled: row.enabled === true,
        createdAt: row.createdAt,
    };
}

function publicDelivery(row) {
    return {
        id: row.id,
        webhookId: row.webhookId,
        eventId: row.eventId,
        eventType: row.eventType,
        attempt: Number(row.attempt) || 0,
        status: row.status || '',
        statusCode: Number.isFinite(row.statusCode) ? row.statusCode : null,
        errorCode: row.errorCode || '',
        duration: Number(row.duration) || 0,
        snippet: row.snippet || '',
        at: row.at || '',
        nextAt: row.nextAt || null,
    };
}

/** Emails, bearer tokens and long hex strings (the secret is hex) leave the snippet. */
export function redactSnippet(text, secret) {
    let out = String(text ?? '');
    if (secret) out = out.split(String(secret)).join('[redacted]');
    out = out.replace(new RegExp('[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}', 'g'), '[redacted]');
    out = out.replace(new RegExp('\\bBearer\\s+\\S+', 'gi'), 'Bearer [redacted]');
    out = out.replace(new RegExp('\\b[A-Fa-f0-9]{32,}\\b', 'g'), '[redacted]');
    return out.slice(0, SNIPPET_MAX);
}

function eventBody(evt) {
    return JSON.stringify({ id: evt.id, type: evt.type, at: evt.at, data: evt.data ?? {} });
}

function signatureHeader(secret, seconds, raw) {
    const mac = createHmac('sha256', secret).update(`${seconds}.${raw}`).digest('hex');
    return `t=${seconds},v1=${mac}`;
}

function normalizeEvents(value) {
    if (!Array.isArray(value) || !value.length) return { ok: false };
    const events = [];
    for (const item of value) {
        const type = String(item || '');
        if (!isEventType(type)) return { ok: false, unknown: type };
        if (!events.includes(type)) events.push(type);
    }
    return { ok: true, events };
}

async function vetUrl(dataPath, raw) {
    const text = String(raw || '').trim();
    if (!text || text.length > URL_MAX) return { ok: false, code: 'invalid_url' };
    const site = siteOf(dataPath);
    return checkOutboundUrl(text, {
        resolve: site?.resolve,
        // Create and update never accept http, including in tests.
        allowInsecureForTests: false,
    });
}

function urlError(checked) {
    const code = checked?.code || 'invalid_url';
    return { status: 400, body: { code, message: URL_ERRORS[code] || URL_ERRORS.invalid_url } };
}

export function listWebhooks(dataPath) {
    return readStore(dataPath).map(publicWebhook);
}

export function getWebhook(dataPath, id) {
    const row = readStore(dataPath).find((item) => item.id === id);
    return row ? publicWebhook(row) : null;
}

export async function createWebhook(dataPath, input = {}) {
    const checked = await vetUrl(dataPath, input.url);
    if (!checked.ok) return urlError(checked);
    const events = normalizeEvents(input.events);
    if (!events.ok) return { status: 400, body: { code: 'unknown_event', message: 'Unknown event type.' } };
    const secret = randomBytes(32).toString('hex');
    const row = {
        id: newId('wh'),
        url: checked.url.href,
        events: events.events,
        enabled: input.enabled !== false,
        createdAt: new Date(nowOf(dataPath)).toISOString(),
        secret,
    };
    await withPathLock(webhooksPath(dataPath), () => {
        const rows = readStore(dataPath);
        rows.push(row);
        writeStore(dataPath, rows);
    });
    return { status: 201, body: { webhook: publicWebhook(row), secret } };
}

export async function updateWebhook(dataPath, id, input = {}) {
    const current = readStore(dataPath).find((item) => item.id === id);
    if (!current) return { status: 404, body: { message: 'Not found' } };
    let url = current.url;
    if (input.url !== undefined) {
        const checked = await vetUrl(dataPath, input.url);
        if (!checked.ok) return urlError(checked);
        url = checked.url.href;
    }
    let events = current.events;
    if (input.events !== undefined) {
        const parsed = normalizeEvents(input.events);
        if (!parsed.ok) return { status: 400, body: { code: 'unknown_event', message: 'Unknown event type.' } };
        events = parsed.events;
    }
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean')
        return { status: 400, body: { message: 'enabled must be true or false.' } };
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : current.enabled === true;
    let saved = null;
    await withPathLock(webhooksPath(dataPath), () => {
        const fresh = readStore(dataPath);
        const index = fresh.findIndex((item) => item.id === id);
        if (index === -1) return;
        fresh[index] = { ...fresh[index], url, events, enabled };
        saved = fresh[index];
        writeStore(dataPath, fresh);
    });
    return saved
        ? { status: 200, body: { webhook: publicWebhook(saved) } }
        : { status: 404, body: { message: 'Not found' } };
}

export async function deleteWebhook(dataPath, id) {
    let found = false;
    await withPathLock(webhooksPath(dataPath), () => {
        const rows = readStore(dataPath);
        const next = rows.filter((item) => item.id !== id);
        found = next.length !== rows.length;
        if (found) writeStore(dataPath, next);
    });
    return found ? { status: 200, body: { ok: true } } : { status: 404, body: { message: 'Not found' } };
}

export async function rotateWebhookSecret(dataPath, id) {
    const secret = randomBytes(32).toString('hex');
    let found = false;
    await withPathLock(webhooksPath(dataPath), () => {
        const rows = readStore(dataPath);
        const row = rows.find((item) => item.id === id);
        if (!row) return;
        row.secret = secret;
        found = true;
        writeStore(dataPath, rows);
    });
    return found ? { status: 200, body: { secret } } : { status: 404, body: { message: 'Not found' } };
}

function snapshotEvent(evt) {
    return { id: evt.id, type: evt.type, at: evt.at, data: evt.data ?? {} };
}

function claimDelivery(dataPath, hook, evt, { force = false } = {}) {
    if (!force && readLog(dataPath).some((row) => row.eventId === evt.id && row.webhookId === hook.id))
        return null;
    const row = {
        id: newId('dlv'),
        webhookId: hook.id,
        eventId: evt.id,
        eventType: evt.type,
        attempt: 0,
        status: 'pending',
        statusCode: null,
        errorCode: '',
        duration: 0,
        snippet: '',
        at: new Date(nowOf(dataPath)).toISOString(),
        nextAt: null,
        event: snapshotEvent(evt),
    };
    appendLog(dataPath, row);
    return row;
}

async function postOnce(dataPath, hook, delivery, evt) {
    const started = nowOf(dataPath);
    const raw = eventBody(evt);
    const seconds = Math.floor(started / 1000);
    const site = siteOf(dataPath);
    try {
        const response = await guardedRequest({
            url: hook.url,
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(raw)),
                'X-Cms-Signature': signatureHeader(hook.secret, seconds, raw),
                'X-Cms-Event': evt.type,
                'X-Cms-Delivery': delivery.id,
            },
            body: raw,
            resolve: site?.resolve,
            request: site?.request,
            allowInsecureForTests: site?.allowInsecureForTests === true,
        });
        const ok = response.status >= 200 && response.status < 300;
        const redirected = response.status >= 300 && response.status < 400;
        return {
            ok,
            status: response.status,
            errorCode: ok ? '' : (redirected ? 'redirect' : ''),
            snippet: redactSnippet(response.body, hook.secret),
            duration: Math.max(0, nowOf(dataPath) - started),
        };
    }
    catch (error) {
        const code = error?.code === 'AbortError' || error?.code === 'TimeoutError' || error?.code === 'ETIMEDOUT' ? 'timeout' : String(error?.code || 'network');
        return {
            ok: false,
            status: 0,
            errorCode: code === 'timeout' ? 'timeout' : code.slice(0, 40),
            snippet: '',
            duration: Math.max(0, nowOf(dataPath) - started),
        };
    }
}

async function sendAttempt(dataPath, hook, delivery, evt, { once = false } = {}) {
    const key = `${dataPath}\n${delivery.id}`;
    if (inflight.has(key)) return null;
    inflight.add(key);
    try {
        const attempt = (Number(delivery.attempt) || 0) + 1;
        const result = await postOnce(dataPath, hook, delivery, evt);
        const now = nowOf(dataPath);
        let status = 'failed';
        let nextAt = null;
        if (result.ok) status = 'succeeded';
        else if (!once && result.errorCode !== 'redirect' && attempt < WEBHOOK_MAX_ATTEMPTS) {
            status = 'retrying';
            nextAt = new Date(now + WEBHOOK_RETRY_DELAYS_MS[attempt - 1]).toISOString();
        }
        const row = {
            id: delivery.id,
            webhookId: hook.id,
            eventId: evt.id,
            eventType: evt.type,
            attempt,
            status,
            statusCode: result.status || null,
            errorCode: result.errorCode,
            duration: result.duration,
            snippet: result.snippet,
            at: new Date(now).toISOString(),
            nextAt,
            event: snapshotEvent(evt),
        };
        appendLog(dataPath, row);
        return row;
    }
    finally {
        inflight.delete(key);
    }
}

async function deliverBusEvent(dataPath, evt) {
    if (!featureOn(dataPath) || !evt?.id) return;
    const hooks = readStore(dataPath).filter((hook) => hook.enabled === true && Array.isArray(hook.events) && hook.events.includes(evt.type));
    for (const hook of hooks) {
        const claimed = claimDelivery(dataPath, hook, evt);
        if (!claimed) continue;
        await sendAttempt(dataPath, hook, claimed, evt);
    }
}

export function listDeliveries(dataPath, webhookId = '') {
    const want = String(webhookId || '');
    return latestById(readLog(dataPath))
        .filter((row) => !want || row.webhookId === want)
        .map(publicDelivery)
        .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
}

function findDelivery(dataPath, id) {
    return [...readLog(dataPath)].reverse().find((row) => row.id === id && row.event) || null;
}

export async function redeliverWebhook(dataPath, deliveryId) {
    const prior = findDelivery(dataPath, deliveryId);
    if (!prior) return { status: 404, body: { message: 'Not found' } };
    const hook = readStore(dataPath).find((item) => item.id === prior.webhookId);
    if (!hook) return { status: 404, body: { message: 'Not found' } };
    const claimed = claimDelivery(dataPath, hook, prior.event, { force: true });
    const row = await sendAttempt(dataPath, hook, claimed, prior.event);
    return { status: 200, body: { delivery: publicDelivery(row) } };
}

export async function sendWebhookTest(dataPath, id) {
    const hook = readStore(dataPath).find((item) => item.id === id);
    if (!hook) return { status: 404, body: { message: 'Not found' } };
    const now = nowOf(dataPath);
    const evt = { id: `evt_test_${randomBytes(8).toString('hex')}`, type: 'webhook.test', at: new Date(now).toISOString(), data: {} };
    const claimed = claimDelivery(dataPath, hook, evt, { force: true });
    const row = await sendAttempt(dataPath, hook, claimed, evt, { once: true });
    return {
        status: row.status === 'succeeded' ? 200 : 502,
        body: { ok: row.status === 'succeeded', status: row.statusCode, deliveryId: row.id },
    };
}

function openDelivery(row, now) {
    if (!row) return false;
    if (row.status === 'pending') return true;
    if (row.status !== 'retrying') return false;
    return Date.parse(row.nextAt || '') <= now;
}

/** A due row whose webhook is still on, or a due row whose webhook was removed (closed once). */
function actionable(dataPath, row, now) {
    if (!openDelivery(row, now)) return false;
    const hook = readStore(dataPath).find((item) => item.id === row.webhookId);
    if (!hook) return true;
    return hook.enabled === true && Boolean(row.event);
}

function staleLine(row, now) {
    const at = Date.parse(row?.at || '');
    return Number.isFinite(at) && now - at > WEBHOOK_LOG_DAYS * DAY_MS;
}

export function webhookMaintenanceDue(dataPath) {
    const rows = readLog(dataPath);
    if (!rows.length) return false;
    const now = nowOf(dataPath);
    if (rows.some((row) => staleLine(row, now))) return true;
    if (!featureOn(dataPath)) return false;
    return latestById(rows).some((row) => actionable(dataPath, row, now));
}

function compactLog(dataPath, now) {
    const file = logFile(dataPath);
    const seen = file.read();
    const text = completeLines(seen);
    if (!text) return;
    const kept = [];
    let dropped = 0;
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let row;
        try { row = JSON.parse(line); }
        catch { continue; }
        if (staleLine(row, now)) {
            dropped += 1;
            continue;
        }
        kept.push(line);
    }
    if (!dropped) return;
    try {
        file.rewrite(text, kept.length ? `${kept.join('\n')}\n` : '');
    }
    catch { /* the next tick tries again */ }
}

/** Retry due deliveries and drop log lines older than 30 days. The scheduler calls this. */
export async function runWebhookMaintenance(dataPath) {
    const now = nowOf(dataPath);
    compactLog(dataPath, now);
    if (!featureOn(dataPath)) return;
    const due = latestById(readLog(dataPath)).filter((row) => actionable(dataPath, row, now));
    for (const row of due) {
        const hook = readStore(dataPath).find((item) => item.id === row.webhookId);
        if (!hook) {
            appendLog(dataPath, { ...row, status: 'failed', errorCode: 'gone', nextAt: null, at: new Date(now).toISOString() });
            continue;
        }
        if (hook.enabled !== true || !row.event) continue;
        await sendAttempt(dataPath, hook, row, row.event);
    }
}

export function configureWebhooks({ dataPath, featureOn: featureOnOption = () => false, clock = () => Date.now(), scheduler = null, resolve = null, request = null, allowInsecureForTests = false } = {}) {
    if (!dataPath) return;
    const previous = sites.get(dataPath) || {};
    sites.set(dataPath, {
        featureOn: featureOnOption,
        clock,
        resolve: resolve || previous.resolve || undefined,
        request: request || previous.request || undefined,
        allowInsecureForTests: allowInsecureForTests === true,
    });
    syncWebhooks(dataPath);
    if (scheduler && !jobs.has(dataPath)) {
        jobs.add(dataPath);
        scheduler.register({ id: 'webhooks.retry', everyMs: 60_000 }, () => runWebhookMaintenance(dataPath), {
            when: () => webhookMaintenanceDue(dataPath),
        });
    }
}

/** Replace the resolver or transport for one site (tests). */
export function setWebhookTransport(dataPath, { resolve, request, allowInsecureForTests } = {}) {
    const site = sites.get(dataPath);
    if (!site) return;
    if (resolve) site.resolve = resolve;
    if (request) site.request = request;
    if (allowInsecureForTests != null) site.allowInsecureForTests = allowInsecureForTests === true;
}

/** Subscribe while the feature is on. A new subscriber starts after the events already stored. */
export function syncWebhooks(dataPath, config) {
    const entry = buses.get(dataPath);
    if (!entry || !sites.has(dataPath)) return;
    if (featureOn(dataPath, config)) {
        if (entry.stop) return;
        entry.stop = entry.bus.subscribe('webhooks', {
            durable: true,
            types: [...EVENT_TYPE_NAMES],
            handle: async (evt) => {
                try {
                    await deliverBusEvent(dataPath, evt);
                }
                catch (error) {
                    entry.log?.warn?.(`[cms] Webhook delivery failed (${error?.code || 'error'}).`);
                    throw error;
                }
            },
        });
        return;
    }
    if (!entry.stop) return;
    entry.stop();
    entry.stop = null;
}

onEventBus((bus, ctx) => {
    buses.set(ctx.dataPath, { bus, stop: null, log: ctx.log });
    bus.subscribe('webhooks-feature', {
        types: ['features.changed'],
        handle: () => syncWebhooks(ctx.dataPath),
    });
    syncWebhooks(ctx.dataPath);
});

/** Owner routes. The feature guard refuses them when integrations.webhooks is off and enforcement is on. */
export function mountWebhookAdmin(router, { allow, dataPath }) {
    const owner = (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return false;
        }
        return true;
    };
    const send = (res, result) => res.status(result.status).json(result.body);

    router.get('/admin/webhooks', allow(), (req, res) => {
        if (!owner(req, res)) return;
        res.json({ webhooks: listWebhooks(dataPath), eventTypes: [...EVENT_TYPE_NAMES] });
    });
    router.post('/admin/webhooks', allow(), async (req, res) => {
        if (!owner(req, res)) return;
        send(res, await createWebhook(dataPath, req.body || {}));
    });
    router.get('/admin/webhooks/deliveries', allow(), (req, res) => {
        if (!owner(req, res)) return;
        res.json({ deliveries: listDeliveries(dataPath, req.query?.webhookId) });
    });
    router.post('/admin/webhooks/deliveries/:id/redeliver', allow(), async (req, res) => {
        if (!owner(req, res)) return;
        send(res, await redeliverWebhook(dataPath, req.params.id));
    });
    router.patch('/admin/webhooks/:id', allow(), async (req, res) => {
        if (!owner(req, res)) return;
        send(res, await updateWebhook(dataPath, req.params.id, req.body || {}));
    });
    router.delete('/admin/webhooks/:id', allow(), async (req, res) => {
        if (!owner(req, res)) return;
        send(res, await deleteWebhook(dataPath, req.params.id));
    });
    router.post('/admin/webhooks/:id/rotate-secret', allow(), async (req, res) => {
        if (!owner(req, res)) return;
        send(res, await rotateWebhookSecret(dataPath, req.params.id));
    });
    router.post('/admin/webhooks/:id/test', allow(), async (req, res) => {
        if (!owner(req, res)) return;
        send(res, await sendWebhookTest(dataPath, req.params.id));
    });
}
