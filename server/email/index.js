/**
 * The email engine of one site: its mode, the emailKey, the tick, the opt-out mirror and the
 * local outbox. Created once per site by createCmsRoutes (server/routes.js).
 *
 * Mode (decided only from good hub answers; docs/email.md):
 *  - local:   no hub link, or CMS_LOCAL_OPEN=1. Mail goes to the local outbox.
 *  - engine:  the hub's site-config carries `email` with enabled, not paused, provisioned, and this
 *             CMS holds the confirmed key.
 *  - paused:  `email` says paused (kill switch, or the hub could not read the site's email state),
 *             the key is not confirmed yet (not_provisioned: the CMS pulls it), or no good answer
 *             with `email` came for 24 hours (hub_unavailable). Nothing is sent; nothing closes.
 *  - legacy:  `email.enabled` is false (at once), or two good answers in a row had no `email`
 *             block. The site keeps its old behaviour.
 *  - unknown: no answer with a block yet (behaves like legacy).
 * An error, a timeout or any non-200 answer never changes the mode: the last good block is kept
 * in {dataPath}/cms/email/meta.json with its time (lastGoodEmailConfig) for 24 hours. A site that
 * has never had a block writes nothing (its count of missing blocks stays in memory).
 *
 * State files ({dataPath}/cms/email/): meta.json (mode inputs, lastTickAt, lastWakeRunAt, the
 * opt-out sync point, the last error), suppressions.json (this site's opt-out rows from the hub),
 * intents.json (server/email/jobs.js) and outbox/ (local mode). Writes during a tick carry the
 * lease's fence (server/email/lease.js). Listeners of the tick receive that lease. Other writes
 * take the same short write lock.
 */
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { isLocalCmsOpenEnvOn } from '../local-open.js';
import { createEmailHub, createLocalOutbox, emailDataDir } from './hub.js';
import { createEmailKey } from './key.js';
import { StaleLeaseError, createEmailLease } from './lease.js';
import { EMAIL_DAILY_SLOTS, createStepExecutor, dueSummary, emailIntentsPath, intentRetentionExpired, readIntents, registerEmailJobs } from './jobs.js';
import { createEmailSecrets } from './secrets.js';

export const LAST_GOOD_TTL_MS = 24 * 60 * 60_000;
export const WAKE_MIN_GAP_MS = 60_000;
export const MISSING_BLOCKS_FOR_LEGACY = 2;
/** Closed step rows are kept this many days after they close. */
export const INTENT_KEEP_DAYS = 90;
const NON_MARKETING_KINDS = new Set(['test', 'double-opt-in']);
const SCOPE_RANK = Object.freeze({ none: 0, marketing: 1, all: 2 });
const MIRROR_PAGES_PER_TICK = 10;
const ERASE_LEASE_WAIT_MS = 10_000;
/** An address: an apostrophe may stand in the local part (o'neil@), never in the domain. */
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The trimmed, lower-case address, or '' when it is not one. */
export function normalizeAddress(value) {
    const email = clean(value, 320).toLowerCase();
    return EMAIL_RE.test(email) ? email : '';
}

/** The key an erased address's opt-out row is kept under: sha256:<hex of the address> (as on the hub). */
export function tombstoneKey(email) {
    const address = normalizeAddress(email);
    return address ? `sha256:${createHash('sha256').update(address).digest('hex')}` : '';
}

/** {dataPath}/cms/email/meta.json */
export function emailMetaPath(dataPath) {
    return join(emailDataDir(dataPath), 'meta.json');
}

/** {dataPath}/cms/email/suppressions.json */
export function emailMirrorPath(dataPath) {
    return join(emailDataDir(dataPath), 'suppressions.json');
}

function readJsonFile(file, fallback) {
    try {
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
    }
    catch {
        return fallback;
    }
}

/** The parts of a hub `email` block the engine keeps (never more than the hub sent). */
export function sanitizeEmailBlock(block) {
    if (!isPlainObject(block))
        return null;
    return {
        api: Number(block.api) || 1,
        enabled: block.enabled === true,
        provisioned: block.provisioned === true,
        kinds: Array.isArray(block.kinds) ? block.kinds.map((k) => clean(k, 40)).filter(Boolean).slice(0, 20) : [],
        campaigns: { allowed: block.campaigns?.allowed === true, reason: clean(block.campaigns?.reason, 40) },
        sender: { mode: clean(block.sender?.mode, 20), fromName: clean(block.sender?.fromName, 80), fromAddress: clean(block.sender?.fromAddress, 320) },
        suspended: block.suspended === true,
        paused: block.paused === true,
        reason: clean(block.reason, 40),
        // Optional, kept only when the hub sends them: the hub's allowed image hosts and its contact sync switch.
        ...(Array.isArray(block.imageHosts) ? { imageHosts: block.imageHosts.map((h) => clean(h, 120).toLowerCase()).filter(Boolean).slice(0, 50) } : {}),
        ...(typeof block.syncContacts === 'boolean' ? { syncContacts: block.syncContacts } : {}),
    };
}

/**
 * The mode for a meta record: { mode, reason }. Pure; `hasKey` says whether this CMS holds a
 * committed key.
 */
export function decideMode(meta, { linked, localOpen, hasKey, now, missing = 0 }) {
    if (!linked)
        return { mode: 'local', reason: 'not_linked' };
    if (localOpen)
        return { mode: 'local', reason: 'local_open' };
    const good = meta?.lastGoodEmailConfig;
    // Once a block was stored, the shared count decides; before that, this process's own count.
    const misses = good ? Number(meta?.consecutiveMissing) || 0 : Math.max(Number(meta?.consecutiveMissing) || 0, Number(missing) || 0);
    if (!good) {
        return misses >= MISSING_BLOCKS_FOR_LEGACY ? { mode: 'legacy', reason: 'no_email_block' } : { mode: 'unknown', reason: 'waiting_for_hub' };
    }
    if (misses >= MISSING_BLOCKS_FOR_LEGACY)
        return { mode: 'legacy', reason: 'no_email_block' };
    const at = Date.parse(good.at || '');
    if (!Number.isFinite(at) || now - at > LAST_GOOD_TTL_MS)
        return { mode: 'paused', reason: 'hub_unavailable' };
    const block = good.email || {};
    if (block.paused)
        return { mode: 'paused', reason: block.reason === 'unavailable' ? 'hub_unavailable' : 'hub_paused' };
    if (block.enabled !== true)
        return { mode: 'legacy', reason: block.reason || 'disabled' };
    if (!block.provisioned || !hasKey)
        return { mode: 'paused', reason: 'not_provisioned' };
    return { mode: 'engine', reason: '' };
}

/**
 * The engine. deps: dataPath, hubUrl, siteKey, hubFetch (credential-carrying fetch), hubConfig
 * (server/hub-config.js: get, answered, onChange, linked), featureCheck(key) -> { effective },
 * scheduler, clock, env, log, leaseOptions (tests).
 */
export function createEmailEngine({ dataPath, hubUrl, siteKey, hubFetch, hubConfig, featureCheck = async () => ({ effective: true }), scheduler = null, clock = () => Date.now(), env = process.env, log = console, leaseOptions = {}, keyOptions = {} } = {}) {
    const lease = createEmailLease({ dataPath, ...leaseOptions });
    const key = createEmailKey({ dataPath, hubUrl, siteKey, hubFetch, clock, log, ...keyOptions });
    const linked = key.linked;
    const localOpen = () => isLocalCmsOpenEnvOn(env);
    let unauthorizedSince = 0;
    const hub = createEmailHub({ hubUrl, siteKey, hubFetch, key, onUnauthorized: () => { unauthorizedSince = clock(); } });
    const outbox = createLocalOutbox({ dataPath, clock });
    const secrets = createEmailSecrets({ dataPath });
    const renderers = new Map();
    /** Listeners of the opt-out mirror (rows pulled from the hub or learned from a refusal) and of the tick's start. */
    const suppressionListeners = [];
    const tickListeners = [];
    const retentionListeners = [];
    /** Campaign rows (server/email/campaigns.js): erase, export and the rows past their keep time. */
    const eraseListeners = [];
    const exportListeners = [];
    const retentionCandidateListeners = [];
    function notify(listeners, ...args) {
        for (const fn of listeners) {
            try {
                const result = fn(...args);
                if (result && typeof result.catch === 'function')
                    result.catch((error) => log.warn?.(`[cms] An email listener failed: ${error?.message || error}`));
            }
            catch (error) {
                log.warn?.(`[cms] An email listener failed: ${error?.message || error}`);
            }
        }
    }
    /** Daily handlers per slot ('08:00', '10:00'; server/email/jobs.js). */
    const dailyHandlers = new Map();
    const metaFile = emailMetaPath(dataPath);
    const mirrorFile = emailMirrorPath(dataPath);
    // A site that never had an email block keeps its count of missing blocks here, not on disk.
    let missingInMemory = 0;

    function readMeta() {
        const raw = readJsonFile(metaFile, {});
        return isPlainObject(raw) ? raw : {};
    }

    function readMirror() {
        const raw = readJsonFile(mirrorFile, {});
        return { version: 1, since: clean(raw?.since, 40), syncedAt: clean(raw?.syncedAt, 40), rows: isPlainObject(raw?.rows) ? raw.rows : {} };
    }

    function mode(now = clock()) {
        return decideMode(readMeta(), { linked, localOpen: localOpen(), hasKey: Boolean(key.current()), now, missing: missingInMemory });
    }

    /** A good hub answer: keep its email block (or count a missing one). Runs from hubConfig.onChange. */
    function noteAnswer(raw, now = clock()) {
        const block = sanitizeEmailBlock(raw?.email);
        const meta = readMeta();
        if (!block) {
            missingInMemory += 1;
            // Nothing stored: nothing to write (a site whose email was never on writes no file).
            if (!meta.lastGoodEmailConfig && !existsSync(metaFile))
                return;
            lease.unfenced(() => {
                const m = readMeta();
                const count = Math.min(MISSING_BLOCKS_FOR_LEGACY, (Number(m.consecutiveMissing) || 0) + 1);
                if (count === m.consecutiveMissing && !m.lastGoodEmailConfig)
                    return;
                const next = { ...m, version: 1, consecutiveMissing: count, lastAnswerAt: new Date(now).toISOString() };
                if (count >= MISSING_BLOCKS_FOR_LEGACY)
                    next.lastGoodEmailConfig = null;
                writeJsonAtomic(metaFile, next);
            });
            return;
        }
        missingInMemory = 0;
        lease.unfenced(() => {
            const m = readMeta();
            writeJsonAtomic(metaFile, { ...m, version: 1, consecutiveMissing: 0, lastAnswerAt: new Date(now).toISOString(), lastGoodEmailConfig: { at: new Date(now).toISOString(), email: block } });
        });
        // A stored pending key is confirmed (no new request): the hub may have committed it while
        // the answer to the confirm was lost.
        if (block.enabled && (key.hasPending() || (!block.paused && (!block.provisioned || !key.current()))))
            void key.provision();
    }

    if (hubConfig?.onChange) {
        hubConfig.onChange(({ raw, source }) => {
            if (source !== 'hub')
                return;
            try {
                noteAnswer(raw);
            }
            catch (error) {
                log.warn?.(`[cms] The email state could not be updated from the hub answer (${error?.code || error?.message || 'error'}).`);
            }
        });
    }

    /* ------------------------------------------------------------------ opt-out mirror */

    function strongerRow(previous, incoming) {
        if (!previous)
            return incoming;
        const a = SCOPE_RANK[previous.scope] ?? 1;
        const b = SCOPE_RANK[incoming.scope] ?? 1;
        if (b > a)
            return { ...previous, ...incoming };
        if (b === a && clean(incoming.updatedAt, 40) > clean(previous.updatedAt, 40))
            return { ...previous, updatedAt: incoming.updatedAt };
        return previous;
    }

    function mergeRows(rows, items) {
        let changed = 0;
        for (const item of Array.isArray(items) ? items : []) {
            const raw = clean(item?.email, 320).toLowerCase();
            const address = /^sha256:[a-f0-9]{64}$/.test(raw) ? raw : normalizeAddress(raw);
            if (!address)
                continue;
            const tomb = address.startsWith('sha256:') ? address : tombstoneKey(address);
            const keyName = rows[address] ? address : rows[tomb] ? tomb : address;
            const incoming = { scope: ['none', 'marketing', 'all'].includes(item.scope) ? item.scope : 'marketing', source: clean(item.source, 40), at: clean(item.at, 40), updatedAt: clean(item.updatedAt || item.at, 40) };
            const next = strongerRow(rows[keyName], incoming);
            if (next !== rows[keyName]) {
                rows[keyName] = next;
                changed += 1;
            }
        }
        return changed;
    }

    /** True when this site's mirror blocks a send of `kind` to `email`. */
    function isSuppressed(email, kind) {
        const address = normalizeAddress(email);
        if (!address)
            return false;
        const rows = readMirror().rows;
        const row = rows[address] || rows[tombstoneKey(address)];
        if (!row)
            return false;
        if (row.scope === 'all')
            return true;
        return row.scope === 'marketing' && !NON_MARKETING_KINDS.has(String(kind || ''));
    }

    function writeMirror(held, mutate) {
        const apply = () => {
            const mirror = readMirror();
            const result = mutate(mirror);
            writeJsonAtomic(mirrorFile, mirror);
            return result;
        };
        return held ? lease.fenced(held, apply) : lease.unfenced(apply);
    }

    /** Pull the hub's opt-out rows for this site since the last sync point (under the lease). */
    async function pullSuppressions(held, now) {
        let since = readMirror().since;
        let pulled = 0;
        for (let page = 0; page < MIRROR_PAGES_PER_TICK; page += 1) {
            const answer = await hub.suppressions(since);
            if (answer.status !== 200)
                return { ok: false, code: clean(answer.body?.code, 60) || `hub_${answer.status}`, pulled };
            const items = Array.isArray(answer.body?.items) ? answer.body.items : [];
            const next = clean(answer.body?.next, 40);
            const newest = items.reduce((max, item) => (clean(item?.updatedAt || item?.at, 40) > max ? clean(item.updatedAt || item.at, 40) : max), since);
            writeMirror(held, (mirror) => {
                mergeRows(mirror.rows, items);
                mirror.since = next || newest || mirror.since;
                mirror.syncedAt = new Date(now).toISOString();
            });
            notify(suppressionListeners, items);
            pulled += items.length;
            since = next || newest || since;
            if (!next)
                break;
        }
        return { ok: true, pulled };
    }

    /** The mirror as the hub's rebuild reads it: { items, next } after `since`, oldest first. */
    function mirrorRows({ since = '', limit = 1000 } = {}) {
        const after = clean(since, 40);
        const items = Object.entries(readMirror().rows)
            .map(([email, row]) => ({ email, scope: row.scope, source: row.source || '', at: row.at || '', updatedAt: row.updatedAt || row.at || '' }))
            .filter((row) => !after || row.updatedAt > after)
            .sort((a, b) => (a.updatedAt === b.updatedAt ? a.email.localeCompare(b.email) : a.updatedAt < b.updatedAt ? -1 : 1));
        const max = Math.max(1, Math.min(5000, Number(limit) || 1000));
        let end = Math.min(items.length, max);
        while (end < items.length && items[end].updatedAt === items[end - 1].updatedAt)
            end += 1;
        const page = items.slice(0, end);
        return { items: page, next: end < items.length ? page[page.length - 1].updatedAt : null };
    }

    /* ------------------------------------------------------------------ sending */

    /** Send through the hub (engine) or into the local outbox (local). { status, body }. */
    async function send(payload, currentMode = mode().mode) {
        if (currentMode === 'local')
            return outbox.write(payload);
        if (currentMode !== 'engine')
            return { status: 0, body: { ok: false, code: currentMode === 'legacy' ? 'legacy' : 'paused' } };
        const answer = await hub.send(payload);
        if (answer.status === 429) {
            try {
                lease.unfenced(() => writeJsonAtomic(metaFile, { ...readMeta(), last429At: new Date(clock()).toISOString() }));
            }
            catch { /* only a note */ }
        }
        return answer;
    }

    /** "Send test": kind test, subject marked [TEST]. The hub only delivers to confirmed owners and listed test addresses. */
    async function sendTest({ to, subject = '', html = '', text = '' } = {}) {
        const address = normalizeAddress(to);
        if (!address)
            return { status: 400, body: { ok: false, code: 'bad_recipient' } };
        const current = mode();
        if (!['engine', 'local'].includes(current.mode))
            return { status: 409, body: { ok: false, code: current.mode === 'legacy' ? 'legacy' : 'paused', reason: current.reason } };
        const title = clean(subject, 180) || 'Test fra nettsiden';
        const body = clean(text, 5000) || 'Dette er en test av e-post fra nettsiden.';
        return send({
            kind: 'test',
            to: { email: address },
            subject: title.startsWith('[TEST]') ? title : `[TEST] ${title}`,
            html: html || `<!doctype html><html><body><p>${body.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</p><p><a href="{{unsubscribeUrl}}">Meld deg av</a></p></body></html>`,
            text: `${body}\n\nMeld deg av: {{unsubscribeUrl}}`,
        }, current.mode);
    }

    /** A rendered template as a test mail: through the hub (engine), into the local outbox (local, legacy), refused while paused. */
    async function sendRendered({ to, subject = '', html = '', text = '' } = {}) {
        const address = normalizeAddress(to);
        if (!address)
            return { status: 400, body: { ok: false, code: 'bad_recipient' } };
        const current = mode();
        if (current.mode === 'paused')
            return { status: 409, body: { ok: false, code: 'paused', reason: current.reason } };
        const title = clean(subject, 180) || 'Test fra nettsiden';
        const payload = { kind: 'test', to: { email: address }, subject: title.startsWith('[TEST]') ? title : `[TEST] ${title}`, html, text };
        // Legacy and unknown sites have no engine to send through: a test lands in the local outbox, never at the hub.
        return send(payload, current.mode === 'engine' ? 'engine' : 'local');
    }

    function noteSuppressed(email) {
        const address = normalizeAddress(email);
        if (!address)
            return;
        try {
            const row = { email: address, scope: 'marketing', source: 'hub-refusal', at: new Date(clock()).toISOString() };
            writeMirror(null, (mirror) => mergeRows(mirror.rows, [row]));
            notify(suppressionListeners, [row]);
        }
        catch { /* the next pull brings the hub's row */ }
    }

    const executor = createStepExecutor({ dataPath, lease, renderers, featureCheck, send, isSuppressed, noteSuppressed, log });

    /* ------------------------------------------------------------------ tick and wake */

    function fencedMeta(held, patch) {
        return lease.fenced(held, () => {
            const next = { ...readMeta(), version: 1, ...patch(readMeta()) };
            writeJsonAtomic(metaFile, next);
            return next;
        });
    }

    /** True while the tick has work: an active mode, or a mode waiting for its key. */
    function wantsTick() {
        const current = mode();
        return current.mode === 'engine' || current.mode === 'local' || current.mode === 'paused';
    }

    /**
     * One tick under the lease: refresh the hub config (a failed fetch changes nothing), confirm a
     * stored pending key (no new request; the hub may have committed it while the answer to the
     * confirm was lost), pull the key when it is missing, pull the opt-out rows, send due steps.
     * Resolves { ran, mode, dueSteps, sent?, reason? } and never throws.
     */
    async function tick({ now = clock(), source = 'scheduler' } = {}) {
        let held;
        try {
            held = lease.acquire();
        }
        catch (error) {
            return { ran: false, reason: error?.code || 'lease_error', ...dueSummary(dataPath, now) };
        }
        if (!held)
            return { ran: false, reason: 'busy', ...dueSummary(dataPath, now) };
        try {
            const at = new Date(now).toISOString();
            if (source === 'wake')
                fencedMeta(held, () => ({ lastWakeRunAt: at }));
            notify(tickListeners, { now, source, held });
            if (linked && !localOpen() && hubConfig?.get) {
                let config = null;
                try {
                    config = await hubConfig.get({ fresh: true });
                }
                catch {
                    config = null;
                }
                if (!config || (typeof hubConfig.answered === 'function' && !hubConfig.answered(config))) {
                    fencedMeta(held, () => ({ lastError: { at, code: 'hub_unavailable' } }));
                    return { ran: false, reason: 'hub_unavailable', ...dueSummary(dataPath, now) };
                }
                // The answer that just came in counts at the tick's time, so a tick on the test clock days ahead of the
                // wall clock is not paused as if the hub had been silent since.
                const good = readMeta().lastGoodEmailConfig;
                if (good && Date.parse(good.at || '') < now)
                    fencedMeta(held, (m) => (m.lastGoodEmailConfig ? { lastGoodEmailConfig: { ...m.lastGoodEmailConfig, at } } : {}));
            }
            if (linked && !localOpen() && key.hasPending())
                await key.provision();
            let current = mode(now);
            if (current.mode === 'paused' && current.reason === 'not_provisioned') {
                await key.provision();
                current = mode(now);
            }
            if (current.mode === 'engine' && unauthorizedSince) {
                unauthorizedSince = 0;
                await key.provision();
            }
            let pulled = null;
            if (current.mode === 'engine')
                pulled = await pullSuppressions(held, now);
            let result = { sent: 0 };
            if (current.mode === 'engine' || current.mode === 'local')
                result = await executor.run(held, { now, mode: current.mode });
            const error = pulled && !pulled.ok ? { at, code: pulled.code } : null;
            fencedMeta(held, (m) => ({ lastTickAt: at, ticks: (Number(m.ticks) || 0) + 1, mode: current.mode, modeReason: current.reason, lastError: error }));
            return { ran: true, mode: current.mode, sent: result.sent, ...dueSummary(dataPath, now) };
        }
        catch (error) {
            if (error instanceof StaleLeaseError)
                return { ran: false, reason: 'stale_lease', ...dueSummary(dataPath, now) };
            log.warn?.(`[cms] The email tick failed: ${error?.message || error}`);
            return { ran: false, reason: error?.code || 'error', ...dueSummary(dataPath, now) };
        }
        finally {
            held.release();
        }
    }

    /**
     * One daily slot's handlers, one after the other under the lease (waiting up to 10 s for it).
     * Each handler gets { now, held, engine } and writes only through the lease's fence.
     */
    async function runDaily(slot, { now = clock() } = {}) {
        const handlers = dailyHandlers.get(String(slot)) || [];
        if (!handlers.length)
            return { ran: false, reason: 'no_handlers' };
        const held = await waitForLease(ERASE_LEASE_WAIT_MS);
        if (!held)
            throw Object.assign(new Error(`the email lease is busy (daily ${slot})`), { code: 'busy' });
        try {
            for (const handler of handlers)
                await handler({ now, held, engine });
            return { ran: true, handlers: handlers.length };
        }
        finally {
            held.release();
        }
    }

    /** The hub's wake: the tick, at most once per minute whoever wakes. */
    async function wake({ now = clock() } = {}) {
        const last = Date.parse(readMeta().lastWakeRunAt || '');
        if (Number.isFinite(last) && now - last < WAKE_MIN_GAP_MS && now >= last)
            return { ran: false, reason: 'recent', ...dueSummary(dataPath, now) };
        return tick({ now, source: 'wake' });
    }

    /* ------------------------------------------------------------------ hub events */

    /** A verified hub-event: 'suppression' pulls the opt-out rows, 'key-rotation' pulls the new key. */
    async function handleHubEvent(event = {}, { now = clock() } = {}) {
        const type = clean(event.type, 40);
        if (type === 'key-rotation') {
            const result = await key.provision({ source: 'hint' });
            return { ok: true, type, provisioned: result.ok === true, code: result.code };
        }
        if (type === 'suppression') {
            const held = lease.acquire();
            if (!held)
                return { ok: true, type, queued: true };
            try {
                const result = await pullSuppressions(held, now);
                return { ok: true, type, pulled: result.pulled || 0 };
            }
            catch (error) {
                return { ok: true, type, queued: true, code: error?.code || 'error' };
            }
            finally {
                held.release();
            }
        }
        return { ok: false, type, code: 'unknown_type' };
    }

    /* ------------------------------------------------------------------ erasure */

    async function waitForLease(ms) {
        const until = Date.now() + ms;
        for (;;) {
            const held = lease.acquire();
            if (held || Date.now() >= until)
                return held;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }

    /** True once this site has had anything to do with the hub's email: a stored block or a key. */
    function hubMayHoldData() {
        const keyStatus = key.status();
        return existsSync(metaFile) || keyStatus.provisioned || Boolean(keyStatus.pendingKeyId);
    }

    /**
     * Erase an address from the engine's stores: its opt-out row moves to its tombstone key (it
     * still blocks), its rows in intents.json and its local outbox files go, and with a hub link
     * and a key the hub erases it too (DELETE /api/hub/email/contacts). A site without email files
     * gets none (and no lease file). Resolves { ok, report, hubErased }: hubErased is false when the
     * hub may hold the address (the site is linked and has had an email block or a key) but did not
     * confirm the erase (unreachable, an error answer, 401, or no committed key here); null when the
     * hub was not needed. Repeating the erase is safe and reaches the hub again.
     */
    async function eraseEmail(email) {
        const address = normalizeAddress(email);
        if (!address)
            return { ok: false, code: 'bad_email' };
        const report = { mirror: false, intents: 0, campaigns: 0, outbox: 0, hub: 'skipped' };
        if (existsSync(emailDataDir(dataPath))) {
            const held = await waitForLease(ERASE_LEASE_WAIT_MS);
            if (!held)
                return { ok: false, code: 'busy', report };
            try {
                if (readMirror().rows[address]) {
                    report.mirror = writeMirror(held, (mirror) => {
                        if (!mirror.rows[address])
                            return false;
                        const tomb = tombstoneKey(address);
                        mirror.rows[tomb] = strongerRow(mirror.rows[tomb], mirror.rows[address]);
                        delete mirror.rows[address];
                        return true;
                    });
                }
                report.intents = executor.eraseEmail(held, address);
                // A listener that fails leaves the address in place, so the erase fails and is tried again.
                for (const fn of eraseListeners)
                    report.campaigns += Number(fn(address, held)) || 0;
            }
            finally {
                held.release();
            }
            report.outbox = outbox.erase(address);
        }
        const hubNeeded = hub.linked && hubMayHoldData();
        if (hub.linked && key.current()) {
            const answer = await hub.eraseContact(address);
            report.hub = answer.status === 200 ? 'erased' : clean(answer.body?.code, 60) || `status_${answer.status}`;
        }
        else if (hubNeeded) {
            report.hub = 'not_provisioned';
        }
        return { ok: true, report, hubErased: hubNeeded ? report.hub === 'erased' : null };
    }

    /**
     * Step rows past their keep time: [{ ref, email }] (email '' when the row holds only a hash).
     * A site without the file gets [] and no lease file.
     */
    function retentionCandidates(now = clock()) {
        const rows = existsSync(emailIntentsPath(dataPath))
            ? readIntents(dataPath).items.filter((row) => intentRetentionExpired(row, now)).map((row) => ({
                ref: clean(row?.id, 80),
                email: clean(row?.email, 320).toLowerCase(),
            }))
            : [];
        for (const fn of retentionCandidateListeners) {
            try {
                const extra = fn(now);
                if (Array.isArray(extra))
                    for (const row of extra)
                        if (row && typeof row === 'object')
                            rows.push(row);
            }
            catch (error) {
                log.warn?.(`[cms] An email retention listener failed: ${error?.message || error}`);
            }
        }
        return rows;
    }

    /** Retention: those rows go (under the lease; skipped while it is busy). A missing file takes no lease. */
    function applyIntentRetention(now) {
        // A site without step rows has nothing to keep or remove (and gets no lease files).
        if (!existsSync(emailIntentsPath(dataPath)))
            return { action: 'delete', removed: 0 };
        const held = lease.acquire();
        if (!held)
            return { action: 'delete', removed: 0, skipped: 'busy' };
        try {
            const removed = executor.removeExpired(held, now);
            return { action: 'delete', removed };
        }
        finally {
            held.release();
        }
    }

    /** Retention: the step rows above, plus what listeners remove (contacts that never confirmed, server/email/email-state.js). */
    function applyRetention(now = clock()) {
        const result = applyIntentRetention(now);
        for (const fn of retentionListeners) {
            try {
                result.removed += Number(fn(now)) || 0;
            }
            catch (error) {
                log.warn?.(`[cms] An email retention listener failed: ${error?.message || error}`);
            }
        }
        return result;
    }

    /** What the engine holds about an address (personal-data export): its opt-out row, step rows and outbox mail. */
    function exportEmail(email) {
        const address = normalizeAddress(email);
        if (!address)
            return null;
        const rows = readMirror().rows;
        const campaigns = [];
        for (const fn of exportListeners) {
            const part = fn(address);
            if (Array.isArray(part))
                campaigns.push(...part);
        }
        return {
            optOut: rows[address] || rows[tombstoneKey(address)] || null,
            steps: readIntents(dataPath).items.filter((row) => clean(row?.email, 320).toLowerCase() === address),
            outbox: outbox.list(200).filter((row) => row.to === address),
            campaigns,
        };
    }

    /* ------------------------------------------------------------------ status */

    function status(now = clock()) {
        const meta = readMeta();
        const current = mode(now);
        return {
            mode: current.mode,
            reason: current.reason,
            linked,
            key: key.status(),
            lastTickAt: clean(meta.lastTickAt, 40),
            lastAnswerAt: clean(meta.lastAnswerAt, 40),
            lastError: meta.lastError || null,
            last429At: clean(meta.last429At, 40),
            emailConfig: meta.lastGoodEmailConfig?.email || null,
            ...dueSummary(dataPath, now),
        };
    }

    /** The heartbeat's email block (no address, no key). Null while the hub has never sent an email block. */
    function healthBlock(now = clock()) {
        const s = status(now);
        if (s.mode === 'unknown' || (s.mode === 'legacy' && s.reason === 'no_email_block'))
            return null;
        const holder = lease.holder();
        return {
            mode: s.mode,
            reason: s.reason,
            provisioned: s.key.provisioned,
            keyId: s.key.keyId,
            lastTickAt: s.lastTickAt,
            dueSteps: s.dueSteps,
            oldestDueAt: s.oldestDueAt,
            lastError: s.lastError?.code || '',
            last429At: s.last429At,
            leaseHolderPid: Number(holder?.pid) || null,
        };
    }

    const engine = {
        linked,
        key,
        hub,
        outbox,
        lease,
        secrets,
        mode,
        status,
        healthBlock,
        noteAnswer,
        send,
        sendTest,
        sendRendered,
        tick,
        wake,
        wantsTick,
        handleHubEvent,
        mirrorRows,
        isSuppressed,
        eraseEmail,
        exportEmail,
        retentionCandidates,
        applyRetention,
        verifySignature: (args) => key.verify(args),
        /** Register the renderer of a step kind ({ feature, render }). */
        /** Call fn(rows) after opt-out rows reach the mirror, and fn({ now, source, held }) at the start of a tick. */
        onSuppression: (fn) => { if (typeof fn === 'function') suppressionListeners.push(fn); },
        onTick: (fn) => { if (typeof fn === 'function') tickListeners.push(fn); },
        /** Call fn(now) in the daily retention job; it returns how many rows it removed. */
        onRetention: (fn) => { if (typeof fn === 'function') retentionListeners.push(fn); },
        /** Call fn(now) from retentionCandidates. Campaign rows past their keep time register here. */
        onRetentionCandidates: (fn) => { if (typeof fn === 'function') retentionCandidateListeners.push(fn); },
        /** Call fn(address, held) while an address is erased. It returns how many rows it removed. */
        onErase: (fn) => { if (typeof fn === 'function') eraseListeners.push(fn); },
        /** Call fn(address) from a personal-data export. It returns the rows that name the address. */
        onExport: (fn) => { if (typeof fn === 'function') exportListeners.push(fn); },
        registerRenderer(kind, renderer) {
            if (!kind || typeof renderer?.render !== 'function')
                throw new Error('A renderer needs a kind and a render function.');
            renderers.set(String(kind), renderer);
        },
        reconnect: () => key.reconnect(),
        /** Add a handler to a daily slot ('08:00' or '10:00', Oslo time). */
        registerDaily(slot, handler) {
            if (!EMAIL_DAILY_SLOTS.includes(String(slot)) || typeof handler !== 'function')
                throw new Error(`A daily email job needs a slot (${EMAIL_DAILY_SLOTS.join(', ')}) and a function.`);
            dailyHandlers.set(String(slot), [...(dailyHandlers.get(String(slot)) || []), handler]);
        },
        hasDaily: (slot) => (dailyHandlers.get(String(slot)) || []).length > 0,
        runDaily,
    };
    if (scheduler)
        registerEmailJobs(scheduler, engine);
    return engine;
}
