/**
 * Outbound webhooks. Each enabled webhook subscribed to a bus event gets one delivery.
 * The secret is returned only when it is created or rotated. Deliveries are signed and
 * retried on the scheduler; a second bus delivery of the same event does not send again.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withPathLock, writeFileAtomic, writeJsonAtomic } from '../atomic-write.js';
import { EVENT_TYPE_NAMES, isEventType } from '../event-types.js';
import { eventCursorsPath, onEventBus } from '../events.js';
import { completeLines, createJsonlFile } from '../jsonl-file.js';
import { addressMatcher } from '../privacy/match.js';
import { requireOwner } from '../ranks.js';
import { cmsSecretsDir } from '../secret.js';
import { checkOutboundUrl, guardedRequest } from './net-guard.js';

/** Delays after the first attempt: 1 min, 5 min, 30 min, 2 h, 6 h. */
export const WEBHOOK_RETRY_DELAYS_MS = Object.freeze([60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000]);
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_MS.length + 1;
export const WEBHOOK_LOG_DAYS = 30;
/** Rows kept in the delivery log; older rows of the oldest deliveries are dropped past this. */
export const WEBHOOK_LOG_MAX = 20_000;
/** Delivery attempts one scheduler tick will start. The rest stay due. */
export const WEBHOOK_TICK_LIMIT = 20;
/** Wall time one scheduler tick will spend sending. The rest stay due. */
export const WEBHOOK_TICK_BUDGET_MS = 60_000;
/** A retry still open this long after its last attempt is failed instead of sent. */
export const WEBHOOK_STALE_MS = 24 * 60 * 60 * 1000;
const SNIPPET_MAX = 200;
const URL_MAX = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

const sites = new Map();
const buses = new Map();
const jobs = new Set();
const inflight = new Set();
/** onAt that could not be written, keyed by data path, so a failed turn-on still has an end. */
const pendingOn = new Map();

const URL_ERRORS = {
    https_only: 'The address must use https.',
    blocked_address: 'That address is not allowed.',
    invalid_url: 'The address is not a valid URL.',
    dns: 'The address could not be resolved.',
};

function legacyWebhooksPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'webhooks.json');
}

function legacyLogPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'webhook-deliveries.jsonl');
}

export function webhooksPath(dataPath) {
    return join(cmsSecretsDir(dataPath), 'webhooks.json');
}

export function deliveryLogPath(dataPath) {
    return join(cmsSecretsDir(dataPath), 'webhook-deliveries.jsonl');
}

function duePath(dataPath) {
    return join(cmsSecretsDir(dataPath), 'webhook-due.json');
}

function switchPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'webhook-switch.json');
}

/** Move a file left in cms/private into the secrets folder. Repeating it changes nothing. */
function migrateFile(from, to) {
    if (!existsSync(from)) return;
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    if (!existsSync(to)) {
        try {
            renameSync(from, to);
        }
        catch {
            // A rename across devices fails. A temp file in the destination folder, then a rename, is atomic.
            writeFileAtomic(to, readFileSync(from), { mode: 0o600 });
        }
    }
    // Both copies: the file already at the new path wins. The old one goes only after that file reads back.
    let readable = false;
    try {
        if (existsSync(to) && statSync(to).isFile()) {
            readFileSync(to);
            readable = true;
        }
    }
    catch { /* leave the old file until the new one can be read */ }
    try {
        if (readable) chmodSync(to, 0o600);
    }
    catch { /* the secrets folder is not served */ }
    if (readable && existsSync(from)) rmSync(from, { force: true });
    rmSync(`${from}.append.lock`, { force: true });
}

function migrateStore(dataPath) {
    migrateFile(legacyWebhooksPath(dataPath), webhooksPath(dataPath));
    migrateFile(legacyLogPath(dataPath), deliveryLogPath(dataPath));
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
    migrateStore(dataPath);
    const raw = readJson(webhooksPath(dataPath), { webhooks: [] });
    const rows = Array.isArray(raw) ? raw : raw.webhooks;
    return Array.isArray(rows) ? rows.filter((row) => row && typeof row.id === 'string') : [];
}

function writeStore(dataPath, rows) {
    migrateStore(dataPath);
    const file = webhooksPath(dataPath);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeJsonAtomic(file, { v: 1, webhooks: rows }, { mode: 0o600 });
}

function logFile(dataPath) {
    return createJsonlFile(deliveryLogPath(dataPath));
}

function readLog(dataPath) {
    migrateStore(dataPath);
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
    migrateStore(dataPath);
    const file = deliveryLogPath(dataPath);
    const fresh = !existsSync(file);
    logFile(dataPath).append(JSON.stringify(row));
    if (fresh) {
        try { chmodSync(file, 0o600); }
        catch { /* the secrets folder is not served */ }
    }
    noteAppend(dataPath, row);
}

const memory = new Map();

function blankState() {
    return { built: false, claims: new Set(), events: new Map(), open: new Map(), chainAt: new Map(), oldestAt: null, count: 0 };
}

function stateOf(dataPath) {
    let state = memory.get(dataPath);
    if (!state) {
        state = blankState();
        memory.set(dataPath, state);
    }
    return state;
}

function recomputeOldest(state) {
    let oldest = null;
    for (const at of state.chainAt.values()) {
        if (oldest == null || at < oldest) oldest = at;
    }
    state.oldestAt = oldest;
}

function applyRow(state, row) {
    state.count += 1;
    const at = Date.parse(row?.at || '');
    if (row?.id && Number.isFinite(at)) {
        const prev = state.chainAt.get(row.id) || 0;
        if (at > prev) state.chainAt.set(row.id, at);
    }
    if (row?.eventId && row?.webhookId) state.claims.add(`${row.eventId}:${row.webhookId}`);
    if (row?.event && row.id) state.events.set(row.id, row.event);
    if (row?.id && (row.status === 'pending' || row.status === 'retrying')) {
        const event = row.event || state.events.get(row.id);
        state.open.set(row.id, event && !row.event ? { ...row, event } : row);
    }
    else if (row?.id) state.open.delete(row.id);
}

function writeDue(dataPath, state) {
    const open = [];
    for (const row of state.open.values()) {
        open.push({
            id: row.id,
            webhookId: row.webhookId,
            status: row.status,
            nextAt: row.nextAt || null,
            at: row.at || '',
            hasEvent: Boolean(row.event || state.events.has(row.id)),
        });
    }
    const file = duePath(dataPath);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeJsonAtomic(file, { v: 1, oldestAt: state.oldestAt, count: state.count, open }, { mode: 0o600 });
}

function rebuildMemory(dataPath) {
    const state = stateOf(dataPath);
    state.claims = new Set();
    state.events = new Map();
    state.open = new Map();
    state.chainAt = new Map();
    state.oldestAt = null;
    state.count = 0;
    state.built = true;
    for (const row of readLog(dataPath)) applyRow(state, row);
    recomputeOldest(state);
    writeDue(dataPath, state);
    return state;
}

// shortcut: the claim index is this process's memory, rebuilt from the log at first use; a second process can claim the same event until it restarts.
function ensureMemory(dataPath) {
    const state = stateOf(dataPath);
    if (!state.built) return rebuildMemory(dataPath);
    return state;
}

function noteAppend(dataPath, row) {
    const state = stateOf(dataPath);
    if (!state.built) {
        rebuildMemory(dataPath);
        return;
    }
    applyRow(state, row);
    recomputeOldest(state);
    writeDue(dataPath, state);
}

/** A due file that is missing, or older than the log, missed an append and is rebuilt from the log. */
function dueIsStale(dataPath) {
    const due = duePath(dataPath);
    const log = deliveryLogPath(dataPath);
    if (!existsSync(due)) return true;
    if (!existsSync(log)) return false;
    try {
        return statSync(due).mtimeMs < statSync(log).mtimeMs;
    }
    catch {
        return true;
    }
}

function loadDue(dataPath) {
    migrateStore(dataPath);
    if (dueIsStale(dataPath)) rebuildMemory(dataPath);
    const raw = readJson(duePath(dataPath), null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { count: 0, oldestAt: null, open: [] };
    return raw;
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
    const state = ensureMemory(dataPath);
    if (!force && state.claims.has(`${evt.id}:${hook.id}`)) return null;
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
            bodyHash: createHash('sha256').update(eventBody(evt)).digest('hex'),
        };
        appendLog(dataPath, row);
        return row;
    }
    finally {
        inflight.delete(key);
    }
}

async function deliverBusEvent(dataPath, evt) {
    if (!featureOn(dataPath) || !evt?.id || eventDuringOff(dataPath, evt)) return;
    const hooks = readStore(dataPath).filter((hook) => hook.enabled === true && Array.isArray(hook.events) && hook.events.includes(evt.type));
    const refresh = buses.get(dataPath)?.bus?.refreshLock;
    for (const hook of hooks) {
        // The dispatch lock goes stale after two minutes. Refresh it before each delivery.
        if (typeof refresh === 'function') refresh();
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

function hydrate(rows) {
    const events = new Map();
    for (const row of rows) if (row?.event && row.id) events.set(row.id, row.event);
    if (!events.size) return rows;
    return rows.map((row) => (row.event || !events.has(row.id) ? row : { ...row, event: events.get(row.id) }));
}

function findDelivery(dataPath, id) {
    return hydrate(readLog(dataPath)).reverse().find((row) => row.id === id && row.event) || null;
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
function actionableCached(byId, row, now) {
    if (!openDelivery(row, now)) return false;
    const hook = byId.get(row.webhookId);
    if (!hook) return true;
    const hasEvent = Boolean(row.event) || row.hasEvent === true;
    return hook.enabled === true && hasEvent;
}

function followUp(row, extra) {
    return {
        id: row.id,
        webhookId: row.webhookId,
        eventId: row.eventId,
        eventType: row.eventType,
        attempt: Number(row.attempt) || 0,
        status: extra.status,
        statusCode: row.statusCode ?? null,
        errorCode: extra.errorCode || '',
        duration: Number(row.duration) || 0,
        snippet: row.snippet || '',
        at: extra.at,
        nextAt: null,
        ...(row.bodyHash ? { bodyHash: row.bodyHash } : {}),
    };
}

function chainNewest(rows) {
    const newest = new Map();
    const order = [];
    for (const row of rows) {
        if (!newest.has(row.id)) order.push(row.id);
        const at = Date.parse(row.at || '');
        const prev = newest.get(row.id);
        if (!Number.isFinite(prev) || (Number.isFinite(at) && at > prev)) newest.set(row.id, Number.isFinite(at) ? at : prev);
    }
    return { newest, order };
}

export function webhookMaintenanceDue(dataPath) {
    const due = loadDue(dataPath);
    const now = nowOf(dataPath);
    if ((Number(due.count) || 0) > WEBHOOK_LOG_MAX) return true;
    if (Number.isFinite(due.oldestAt) && now - due.oldestAt > WEBHOOK_LOG_DAYS * DAY_MS) return true;
    const open = Array.isArray(due.open) ? due.open : [];
    // Nothing open: answer without asking the feature check. On a site with no hub link that check
    // reads the fallback config, which also resets the public analytics switch, on every tick.
    if (!open.length) return false;
    if (!featureOn(dataPath)) return false;
    const byId = new Map(readStore(dataPath).map((hook) => [hook.id, hook]));
    return open.some((row) => actionableCached(byId, row, now));
}

function compactLog(dataPath, now) {
    const file = logFile(dataPath);
    const seen = file.read();
    const text = completeLines(seen);
    if (!text) return;
    const parsed = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
            const row = JSON.parse(line);
            if (row && typeof row.id === 'string') parsed.push({ line, row });
        }
        catch { /* a torn line is skipped */ }
    }
    if (!parsed.length) return;
    const { newest, order } = chainNewest(parsed.map((item) => item.row));
    const aged = new Set();
    for (const [id, at] of newest) {
        if (Number.isFinite(at) && now - at > WEBHOOK_LOG_DAYS * DAY_MS) aged.add(id);
    }
    let kept = parsed.filter((item) => !aged.has(item.row.id));
    if (kept.length > WEBHOOK_LOG_MAX) {
        const groups = new Map();
        for (const item of kept) {
            if (!groups.has(item.row.id)) groups.set(item.row.id, []);
            groups.get(item.row.id).push(item);
        }
        let count = kept.length;
        const drop = new Set();
        for (const id of order) {
            if (count <= WEBHOOK_LOG_MAX) break;
            const group = groups.get(id);
            if (!group) continue;
            drop.add(id);
            count -= group.length;
        }
        kept = kept.filter((item) => !drop.has(item.row.id));
    }
    if (kept.length === parsed.length) return;
    try {
        file.rewrite(text, kept.length ? `${kept.map((item) => item.line).join('\n')}\n` : '');
        rebuildMemory(dataPath);
    }
    catch { /* the next tick tries again */ }
}

/** Retry due deliveries and drop old log rows. One tick sends at most 20 or works for 60 seconds. */
export async function runWebhookMaintenance(dataPath, ctx = {}) {
    const started = nowOf(dataPath);
    compactLog(dataPath, started);
    if (!featureOn(dataPath)) return;
    const hooks = readStore(dataPath);
    const byId = new Map(hooks.map((hook) => [hook.id, hook]));
    const due = latestById(hydrate(readLog(dataPath))).filter((row) => actionableCached(byId, row, started));
    let handled = 0;
    for (const row of due) {
        if (handled >= WEBHOOK_TICK_LIMIT || nowOf(dataPath) - started >= WEBHOOK_TICK_BUDGET_MS) break;
        if (typeof ctx.refresh === 'function' && ctx.refresh() === false) break;
        const hook = byId.get(row.webhookId);
        const at = new Date(nowOf(dataPath)).toISOString();
        if (!hook) {
            appendLog(dataPath, followUp(row, { status: 'failed', errorCode: 'gone', at }));
            handled += 1;
            continue;
        }
        if (hook.enabled !== true || !row.event) continue;
        const rowAt = Date.parse(row.at || '');
        if (Number.isFinite(rowAt) && nowOf(dataPath) - rowAt > WEBHOOK_STALE_MS) {
            appendLog(dataPath, followUp(row, { status: 'failed', errorCode: 'stale', at }));
            handled += 1;
            continue;
        }
        await sendAttempt(dataPath, hook, row, row.event);
        handled += 1;
    }
}

export function configureWebhooks({ dataPath, featureOn: featureOnOption = () => false, clock = () => Date.now(), scheduler = null, resolve = null, request = null, allowInsecureForTests = false } = {}) {
    if (!dataPath) return;
    migrateStore(dataPath);
    const previous = sites.get(dataPath) || {};
    sites.set(dataPath, {
        featureOn: featureOnOption,
        clock,
        resolve: resolve || previous.resolve || undefined,
        request: request || previous.request || undefined,
        allowInsecureForTests: allowInsecureForTests === true,
    });
    // Once per configure: a crash between the log append and the due file, or another process
    // rewriting the due file, leaves an open retry out of it. The log is the source of truth.
    rebuildMemory(dataPath);
    syncWebhooks(dataPath);
    if (scheduler && !jobs.has(dataPath)) {
        jobs.add(dataPath);
        scheduler.register({ id: 'webhooks.retry', everyMs: 60_000 }, (ctx) => runWebhookMaintenance(dataPath, ctx), {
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

function readSwitch(dataPath) {
    const state = readJson(switchPath(dataPath), {});
    return state && typeof state === 'object' && !Array.isArray(state) ? state : {};
}

function switchOpen(state) {
    const offAt = Date.parse(state?.offAt || '');
    if (!Number.isFinite(offAt)) return false;
    return !Number.isFinite(Date.parse(state?.onAt || ''));
}

/** The off window in milliseconds: offAt (NaN when there is none) and onAt (NaN while the window is still open). */
function readWindow(dataPath) {
    const state = readSwitch(dataPath);
    const offAt = Date.parse(state?.offAt || '');
    let onAt = Date.parse(state?.onAt || '');
    if (!Number.isFinite(onAt)) onAt = Date.parse(pendingOn.get(dataPath) || '');
    return { offAt, onAt };
}

/**
 * True when the event falls in the off window, including the millisecond the feature is turned on.
 * A window already read by readWindow can be passed in; without one, the window is read here.
 */
function eventDuringOff(dataPath, evt, win) {
    const at = Date.parse(evt?.at || '');
    if (!Number.isFinite(at)) return false;
    const { offAt, onAt } = win || readWindow(dataPath);
    if (!Number.isFinite(offAt) || at < offAt) return false;
    if (!Number.isFinite(onAt)) return true;
    return at <= onAt;
}

/**
 * Remember an off window in webhook-switch.json. The dispatcher owns the cursor file, so the
 * window lives beside it. Turning the feature back on writes the end of the window first.
 * The cursor then moves only across events inside that window, and stops at the first event
 * outside it. If the write fails, the cursor stays and the next sync tries the same end again,
 * so events after the turn-on are still sent.
 */
function parkCursor(dataPath, bus, mode) {
    const file = switchPath(dataPath);
    const now = new Date(nowOf(dataPath)).toISOString();
    try {
        if (mode === 'off') {
            writeJsonAtomic(file, { offAt: now });
            pendingOn.delete(dataPath);
            return;
        }
        const state = readSwitch(dataPath);
        if (!switchOpen(state)) return;
        const offMs = Date.parse(state.offAt);
        const fresh = offMs > Date.parse(now) ? state.offAt : now;
        const onAt = pendingOn.get(dataPath) || fresh;
        writeJsonAtomic(file, { offAt: state.offAt, onAt });
        const retried = pendingOn.has(dataPath);
        pendingOn.delete(dataPath);
        if (retried) return;
        const cursors = bus.readCursors();
        const row = cursors?.subscribers?.webhooks;
        if (!row) return;
        const events = bus.readEvents();
        const found = row.cursor ? events.findIndex((evt) => evt.id === row.cursor) : -1;
        // The window cannot change during the walk, so it is read once here rather than once per event.
        const win = readWindow(dataPath);
        for (let i = found === -1 ? 0 : found + 1; i < events.length; i += 1) {
            if (!eventDuringOff(dataPath, events[i], win)) break;
            row.cursor = events[i].id;
        }
        row.failing = null;
        writeJsonAtomic(eventCursorsPath(dataPath), cursors);
    }
    catch (error) {
        if (mode === 'resume' && switchOpen(readSwitch(dataPath)) && !pendingOn.has(dataPath)) {
            const state = readSwitch(dataPath);
            const offMs = Date.parse(state.offAt);
            pendingOn.set(dataPath, offMs > Date.parse(now) ? state.offAt : now);
        }
        buses.get(dataPath)?.log?.warn?.(`[cms] The webhook window could not be saved (${error?.code || 'error'}).`);
    }
}

/** Subscribe while the feature is on. Turning it back on skips the events from while it was off. */
export function syncWebhooks(dataPath, config) {
    const entry = buses.get(dataPath);
    if (!entry || !sites.has(dataPath)) return;
    if (featureOn(dataPath, config)) {
        parkCursor(dataPath, entry.bus, 'resume');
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
    if (entry.stop) {
        entry.stop();
        entry.stop = null;
        parkCursor(dataPath, entry.bus, 'off');
        return;
    }
    // Already off at boot. A cursor from an earlier run means events can arrive while off;
    // record the window so the next turn-on skips them. An open window is left as it is.
    if (switchOpen(readSwitch(dataPath))) return;
    const row = entry.bus.readCursors()?.subscribers?.webhooks;
    if (row) parkCursor(dataPath, entry.bus, 'off');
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

function emailMatch(email) {
    return typeof email?.test === 'function' ? email : addressMatcher(email);
}

function containsEmail(value, email) {
    const match = emailMatch(email);
    if (typeof value === 'string') return match.test(value);
    if (Array.isArray(value)) return value.some((item) => containsEmail(item, match));
    if (value && typeof value === 'object') return Object.values(value).some((item) => containsEmail(item, match));
    return false;
}

function blankEmail(value, email) {
    const match = emailMatch(email);
    if (typeof value === 'string') {
        if (!match.test(value)) return [value, false];
        return [match.equals(value) ? '' : match.replace(value, ''), true];
    }
    if (Array.isArray(value)) {
        let changed = false;
        const next = value.map((item) => {
            const [out, hit] = blankEmail(item, match);
            changed = changed || hit;
            return out;
        });
        return [next, changed];
    }
    if (value && typeof value === 'object') {
        let changed = false;
        const next = {};
        for (const [key, item] of Object.entries(value)) {
            const [out, hit] = blankEmail(item, match);
            changed = changed || hit;
            next[key] = out;
        }
        return [next, changed];
    }
    return [value, false];
}

/** Delivery snapshots for the personal-data registry. Later attempt rows hold a hash, not the event. */
export function webhookPersonalStores(dataPath) {
    return [{
        id: 'webhook-deliveries',
        owner: 'integrations',
        path: 'cms/private/secrets/webhook-deliveries.jsonl',
        fields: ['e-mail addresses in the first snapshot of a delivery'],
        retention: { days: WEBHOOK_LOG_DAYS, action: 'delete', max: WEBHOOK_LOG_MAX },
        export(email) {
            const target = String(email || '').trim().toLowerCase();
            if (!target.includes('@')) return [];
            const out = [];
            for (const row of readLog(dataPath)) {
                if (!row.event || !containsEmail(row.event, target)) continue;
                out.push({ id: row.id, at: row.at || '', type: row.eventType || row.event.type || '', event: row.event });
            }
            return out;
        },
        erase(email) {
            const target = String(email || '').trim().toLowerCase();
            if (!target.includes('@')) return { action: 'redact', changed: 0 };
            const file = logFile(dataPath);
            const seen = file.read();
            const text = completeLines(seen);
            if (!text) return { action: 'redact', changed: 0 };
            let changed = 0;
            const kept = [];
            for (const line of text.split('\n')) {
                if (!line.trim()) continue;
                let row;
                try { row = JSON.parse(line); }
                catch { kept.push(line); continue; }
                if (!row?.event) { kept.push(line); continue; }
                const [event, hit] = blankEmail(row.event, target);
                if (!hit) { kept.push(line); continue; }
                changed += 1;
                kept.push(JSON.stringify({ ...row, event }));
            }
            if (changed) {
                file.rewrite(text, kept.length ? `${kept.join('\n')}\n` : '');
                rebuildMemory(dataPath);
            }
            return { action: 'redact', changed };
        },
        retentionCandidates(now) {
            const at = Number(now) || Date.now();
            const rows = readLog(dataPath);
            const { newest } = chainNewest(rows);
            return rows.filter((row) => {
                const last = newest.get(row.id);
                return Number.isFinite(last) && at - last > WEBHOOK_LOG_DAYS * DAY_MS;
            }).map((row) => ({ ref: row.id || '', email: '' }));
        },
        applyRetention(now) {
            const at = Number(now) || Date.now();
            const before = readLog(dataPath).length;
            compactLog(dataPath, at);
            return { action: 'delete', removed: Math.max(0, before - readLog(dataPath).length) };
        },
    }];
}
