/**
 * The site's emailKey: the credential of every CMS → hub email call (x-email-key) and the key the
 * hub signs its calls to this CMS with. The site key never takes its place: it is public.
 *
 * Provisioning is a pull (the hub's docs/email-credential.md):
 *  1. POST <hub>/api/hub/email/provision-request with x-site-key; the site credential goes along
 *     (server/hub-credential.js hubFetch). Without a valid credential the hub answers { ok: true }
 *     and nothing else, so no key is ever issued to a caller that only knows the site key. With
 *     one, the hub hands out its pending key, or issues one (the first key, or a new key for a site
 *     that has one: a rotation), within its limit of 3 counted requests per site and Oslo day.
 *  2. A key in the answer is stored as pending.
 *  3. POST <hub>/api/hub/email/provision/confirm with x-email-key = the pending key. On 200 the key
 *     is committed (the earlier key stays valid for hub signatures for 10 minutes, the hub's grace
 *     time); on 401 the pending key is dropped and the committed one stays as it was.
 * The committed key is only ever replaced by a newly confirmed one: a hub that refuses it (401)
 * makes the engine ask for a new key, and "Koble til e-post på nytt" (reconnect) asks for one too,
 * but the old key stays in use, and keeps verifying hub calls, until the new one is confirmed.
 *
 * Requests are rationed so the hub's daily allowance is never used up by retries: an automatic
 * request (no key yet, a 401, the hub's block says not provisioned) goes out at most once per
 * PROVISION_GAP_MS and at most AUTO_REQUESTS_PER_DAY times per Oslo day; a key-rotation hint may add
 * one more (at most once a minute, at most 3 a day in all); the owner's button always asks. A
 * request the hub never answered (unreachable) keeps the gap but is not counted.
 *
 * {dataPath}/cms/private/secrets/email-key.json (mode 0600):
 *   { version, hubOrigin, committed: { keyId, key, committedAt } | null,
 *     previous: { keyId, key, until } | null, pending: { keyId, key, receivedAt } | null,
 *     lastRequestAt, requests: { day, auto, total } }
 * A key made for another hub address is never sent to this one. No key is logged or returned by a
 * route.
 *
 * One provisioning run at a time across every process that serves the site: a run (request,
 * answer, confirm) holds {dataPath}/cms/private/state/email-key.lock from its first read to its last
 * write, and every change of the record is made under it on a record read inside it. A tick, the
 * owner's button and a hub hint in different processes therefore never overwrite each other's key,
 * pending key or request count, and never confirm keys out of order. An automatic run does not wait
 * for the lock (another process is provisioning; the next tick looks again); a hint or the owner
 * waits up to RUN_LOCK_WAIT_MS. A run that does not get the lock changes nothing and answers 'busy'.
 * The lock is stale after KEY_LOCK_STALE_MS of wall-clock time or at once when its process is gone.
 *
 * verify() checks x-asoldi-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(key, t + "." + METHOD +
 * " " + path with query + "\n" + body)> against the committed key, the previous one inside its
 * grace time, and a stored pending key, within ±300 s. The pending key counts because the hub may
 * have committed it while its answer to the confirm was lost: the hub then signs with it until this
 * CMS confirms it again (the engine does that on its next tick, without a new request). The method
 * and path are signed, so a signature seen on one call does not open another path or query. A
 * signature made with anything else, the site key included, is refused.
 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { acquireWaiting, createFileLock } from '../file-lock.js';
import { hubTarget } from '../hub-credential.js';
import { zonedDate } from '../scheduler.js';
import { cmsSecretsDir } from '../secret.js';

export const EMAIL_KEY_FILE = 'email-key.json';
export const EMAIL_KEY_HEADER = 'x-email-key';
export const EMAIL_SIGNATURE_HEADER = 'x-asoldi-signature';
export const SIGNATURE_TOLERANCE_SEC = 300;
export const PREVIOUS_KEY_GRACE_MS = 10 * 60_000;
/** An automatic provision request goes out at most this often. */
export const PROVISION_GAP_MS = 10 * 60_000;
/** Automatic provision requests per Oslo day (the hub counts 3; one is kept for a hint or the owner). */
export const AUTO_REQUESTS_PER_DAY = 2;
/** The hub's count of provision requests per site and Oslo day. */
export const HUB_REQUESTS_PER_DAY = 3;
/** A key-rotation hint asks at most this often. */
export const HINT_GAP_MS = 60_000;
/** How long a change of the key record outside a run waits for the key lock. */
export const KEY_LOCK_WAIT_MS = 5_000;
/** How long a hint's or the owner's run waits for another process's run (two hub calls of 10 s at most). */
export const RUN_LOCK_WAIT_MS = 25_000;
/** A key lock older than this (wall clock) is taken over. */
export const KEY_LOCK_STALE_MS = 2 * 60_000;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_ID_RE = /^ek_\d{1,9}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCES = new Set(['auto', 'hint', 'owner']);

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

function digest(value) {
    return createHash('sha256').update(String(value)).digest();
}

function sameText(a, b) {
    if (!a || !b)
        return false;
    return timingSafeEqual(digest(a), digest(b));
}

/** {dataPath}/cms/private/secrets/email-key.json */
export function emailKeyPath(dataPath) {
    return join(cmsSecretsDir(dataPath), EMAIL_KEY_FILE);
}

/** {dataPath}/cms/private/state/email-key.lock: held while a process changes the key record. */
export function emailKeyLockPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'email-key.lock');
}

function hmacHex(key, text) {
    return createHmac('sha256', String(key)).update(text).digest('hex');
}

/**
 * The text a hub → CMS signature covers: t + "." + METHOD + " " + path (with its query) + "\n" +
 * body. GET calls sign an empty body.
 */
export function signedText(t, { method = 'POST', path = '', body = '' } = {}) {
    return `${t}.${String(method || 'POST').toUpperCase()} ${String(path ?? '')}\n${String(body ?? '')}`;
}

/** The x-asoldi-signature value for a call (what the hub sends; tests and local tools use it). */
export function signEmailCall(key, { method = 'POST', path = '', body = '' } = {}, { now = Date.now() } = {}) {
    const t = Math.floor(now / 1000);
    return `t=${t},v1=${hmacHex(key, signedText(t, { method, path, body }))}`;
}

function parseSignature(header) {
    const out = { t: NaN, v1: [] };
    for (const part of clean(header, 1000).split(',')) {
        const [name, ...rest] = part.split('=');
        const value = rest.join('=').trim();
        if (name.trim() === 't' && /^\d{1,12}$/.test(value))
            out.t = Number(value);
        if (name.trim() === 'v1' && /^[a-f0-9]{64}$/.test(value))
            out.v1.push(value);
    }
    return out;
}

/**
 * True when `header` signs exactly this method, path and body with `key` and its time is within
 * ±toleranceSec of now.
 */
export function verifySignature({ header, method = 'POST', path = '', body = '', key, now = Date.now(), toleranceSec = SIGNATURE_TOLERANCE_SEC }) {
    if (!key)
        return false;
    const parsed = parseSignature(header);
    if (!Number.isFinite(parsed.t) || !parsed.v1.length)
        return false;
    if (Math.abs(Math.floor(now / 1000) - parsed.t) > toleranceSec)
        return false;
    const expected = Buffer.from(hmacHex(key, signedText(parsed.t, { method, path, body })), 'utf8');
    return parsed.v1.some((candidate) => {
        const given = Buffer.from(candidate, 'utf8');
        return given.length === expected.length && timingSafeEqual(given, expected);
    });
}

/**
 * The emailKey of one site. Options: dataPath, hubUrl, siteKey, hubFetch (the credential-carrying
 * fetch), clock, log, provisionGapMs, timeoutMs, lockWaitMs, runWaitMs, lock (file-lock options for
 * the key lock: pid, alive; tests simulate processes with them).
 */
export function createEmailKey({ dataPath, hubUrl, siteKey, hubFetch = (...args) => globalThis.fetch(...args), clock = () => Date.now(), log = console, provisionGapMs = PROVISION_GAP_MS, timeoutMs = 10_000, lockWaitMs = KEY_LOCK_WAIT_MS, runWaitMs = RUN_LOCK_WAIT_MS, lock: lockOptions = {} } = {}) {
    const hub = hubTarget(hubUrl);
    const linked = Boolean(hub && clean(siteKey) && dataPath);
    const file = () => emailKeyPath(dataPath);
    // Staleness on the wall clock, never on a test clock, so processes whose clocks differ still exclude each other.
    const keyLock = dataPath ? createFileLock(emailKeyLockPath(dataPath), { staleMs: KEY_LOCK_STALE_MS, clock: () => Date.now(), ...lockOptions }) : null;
    let inFlight = null;

    function empty() {
        return { version: 1, hubOrigin: hub?.origin || '', committed: null, previous: null, pending: null, lastRequestAt: '', requests: null };
    }

    function validEntry(entry) {
        return entry && KEY_RE.test(clean(entry.key, 100)) && KEY_ID_RE.test(clean(entry.keyId, 40)) ? entry : null;
    }

    function validRequests(value) {
        if (!value || typeof value !== 'object' || !DAY_RE.test(clean(value.day, 20)))
            return null;
        return { day: clean(value.day, 20), auto: Math.max(0, Number(value.auto) || 0), total: Math.max(0, Number(value.total) || 0) };
    }

    /** The stored record; a record made for another hub address reads as empty. */
    function read() {
        if (!dataPath || !existsSync(file()))
            return empty();
        try {
            const raw = JSON.parse(readFileSync(file(), 'utf8'));
            if (!raw || typeof raw !== 'object')
                return empty();
            if (hub && raw.hubOrigin && raw.hubOrigin !== hub.origin)
                return empty();
            return {
                version: 1,
                hubOrigin: hub?.origin || clean(raw.hubOrigin),
                committed: validEntry(raw.committed),
                previous: validEntry(raw.previous),
                pending: validEntry(raw.pending),
                lastRequestAt: clean(raw.lastRequestAt, 40),
                requests: validRequests(raw.requests),
            };
        }
        catch {
            return empty();
        }
    }

    function write(record) {
        mkdirSync(cmsSecretsDir(dataPath), { recursive: true, mode: 0o700 });
        writeJsonAtomic(file(), { ...record, version: 1, hubOrigin: hub?.origin || '' }, { mode: 0o600 });
    }

    /** Run fn under the key lock; throws code 'busy' (and runs nothing) when it stays held. */
    function locked(fn) {
        if (!keyLock || !acquireWaiting(keyLock, { waitMs: lockWaitMs, stepMs: 5 }))
            throw Object.assign(new Error('The email key lock stayed busy.'), { code: 'busy' });
        try {
            return fn();
        }
        finally {
            keyLock.release();
        }
    }

    /** Change the record: mutate(record read inside the lock) returns the new record, or null for no change. */
    function update(mutate) {
        return locked(() => {
            const next = mutate(read());
            if (next)
                write(next);
            return next;
        });
    }

    /** Take the key lock for a whole run, waiting up to waitMs without blocking the process. */
    async function acquireRun(waitMs) {
        const until = Date.now() + Math.max(0, Number(waitMs) || 0);
        for (;;) {
            if (keyLock.tryAcquire())
                return true;
            if (Date.now() >= until)
                return false;
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
    }

    /** { keyId, key } of the committed key, or null. */
    function current() {
        const record = read();
        return record.committed ? { keyId: record.committed.keyId, key: record.committed.key } : null;
    }

    /** Today's request counts ({ day, auto, total }) at `now`. */
    function requestsToday(record, now) {
        const day = zonedDate(now, 'Europe/Oslo');
        return record.requests?.day === day ? record.requests : { day, auto: 0, total: 0 };
    }

    /** Ids and times only, for the admin and the heartbeat. */
    function status() {
        const record = read();
        const today = requestsToday(record, clock());
        return {
            linked,
            provisioned: Boolean(record.committed),
            keyId: record.committed?.keyId || '',
            committedAt: record.committed?.committedAt || '',
            pendingKeyId: record.pending?.keyId || '',
            lastRequestAt: record.lastRequestAt || '',
            requestsToday: today.total,
        };
    }

    /** { 'x-email-key': key } when a key is committed, else {}. */
    function headers() {
        const key = current();
        return key ? { [EMAIL_KEY_HEADER]: key.key } : {};
    }

    /**
     * True when the signature was made for this method, path and body with the committed key, the
     * previous one inside its grace time, or a stored pending key (the hub may have committed it
     * while the answer to the confirm was lost).
     */
    function verify({ header, method = 'POST', path = '', body = '', now = clock() } = {}) {
        const record = read();
        const keys = [record.committed?.key, record.pending?.key];
        const until = Date.parse(record.previous?.until || '');
        if (record.previous?.key && Number.isFinite(until) && until > now)
            keys.push(record.previous.key);
        return keys.filter(Boolean).some((key) => verifySignature({ header, method, path, body, key, now }));
    }

    async function post(path, extraHeaders = {}) {
        return hubFetch(`${hub.base}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-site-key': clean(siteKey), ...extraHeaders },
            body: '{}',
            signal: AbortSignal.timeout(timeoutMs),
        });
    }

    async function confirm(pending) {
        let response;
        try {
            response = await post('/api/hub/email/provision/confirm', { [EMAIL_KEY_HEADER]: pending.key });
        }
        catch {
            return { ok: false, code: 'hub-unreachable' };
        }
        await response.body?.cancel?.().catch?.(() => { });
        if (response.status === 200) {
            const at = new Date(clock()).toISOString();
            update((record) => {
                if (!record.pending || !sameText(record.pending.key, pending.key))
                    return null;
                const previous = record.committed && !sameText(record.committed.key, pending.key)
                    ? { keyId: record.committed.keyId, key: record.committed.key, until: new Date(clock() + PREVIOUS_KEY_GRACE_MS).toISOString() }
                    : record.previous;
                return { ...record, committed: { keyId: pending.keyId, key: pending.key, committedAt: at }, previous, pending: null };
            });
            log.log?.(`[cms] Email key ${pending.keyId} is confirmed with the hub.`);
            return { ok: true, code: 'committed', keyId: pending.keyId };
        }
        if (response.status === 401 || response.status === 403) {
            // The hub never issued this key (or it was replaced): drop it, keep the committed one.
            update((record) => (record.pending && sameText(record.pending.key, pending.key) ? { ...record, pending: null } : null));
            return { ok: false, code: 'refused', status: response.status };
        }
        return { ok: false, code: response.status === 404 ? 'hub-email-off' : 'hub-error', status: response.status };
    }

    /** Whether a request from `source` may go out now: null, or the code that holds it back. */
    function heldBack(record, source, now) {
        if (source === 'owner')
            return null;
        const today = requestsToday(record, now);
        const last = Date.parse(record.lastRequestAt || '');
        const since = Number.isFinite(last) && now >= last ? now - last : Infinity;
        if (source === 'hint') {
            if (today.total >= HUB_REQUESTS_PER_DAY)
                return 'daily-budget';
            return since < HINT_GAP_MS ? 'waiting' : null;
        }
        if (today.auto >= AUTO_REQUESTS_PER_DAY || today.total >= HUB_REQUESTS_PER_DAY)
            return 'daily-budget';
        return since < provisionGapMs ? 'waiting' : null;
    }

    async function runProvision({ source }) {
        if (!linked)
            return { ok: false, code: 'not-linked' };
        // One run at a time across processes: an automatic run does not wait, a hint or the owner does.
        if (!(await acquireRun(source === 'auto' ? 0 : runWaitMs)))
            return { ok: false, code: 'busy' };
        try {
            return await runHeld({ source });
        }
        finally {
            keyLock.release();
        }
    }

    /** A provisioning run; the caller holds the key lock. */
    async function runHeld({ source }) {
        const now = clock();
        // A stored pending key, the gate and the request time in one step. The time goes down first,
        // so the next run waits too; the request counts once the hub answered.
        const gate = locked(() => {
            const record = read();
            if (record.pending)
                return { pending: record.pending };
            const held = heldBack(record, source, now);
            if (held)
                return { held };
            write({ ...record, lastRequestAt: new Date(now).toISOString() });
            return {};
        });
        if (gate.pending)
            return confirm(gate.pending);
        if (gate.held)
            return { ok: false, code: gate.held };
        let response;
        try {
            response = await post('/api/hub/email/provision-request');
        }
        catch {
            return { ok: false, code: 'hub-unreachable' };
        }
        update((r) => {
            const today = requestsToday(r, now);
            return { ...r, requests: { day: today.day, auto: today.auto + (source === 'auto' ? 1 : 0), total: today.total + 1 } };
        });
        let answer;
        try {
            answer = await response.json();
        }
        catch {
            answer = {};
        }
        if (response.status !== 200)
            return { ok: false, code: response.status === 404 ? 'hub-email-off' : 'hub-error', status: response.status };
        const pending = validEntry({ keyId: clean(answer?.keyId, 40), key: clean(answer?.emailKey, 100) });
        if (!pending)
            return { ok: false, code: 'no-key' };
        const record = update((r) => ({ ...r, pending: { ...pending, receivedAt: new Date(clock()).toISOString() } }));
        return confirm(record.pending);
    }

    /**
     * Pull and confirm a key. `source` is 'auto' (default; rationed), 'hint' (a key-rotation hint)
     * or 'owner' (the owner's button; `force: true` means the same). A pending key is confirmed
     * without a new request. One run at a time per process. Resolves { ok, code, keyId? } and never
     * throws.
     */
    function provision({ force = false, source = force ? 'owner' : 'auto' } = {}) {
        const from = SOURCES.has(source) ? source : 'auto';
        if (!inFlight) {
            inFlight = runProvision({ source: from }).catch((error) => {
                log.warn?.(`[cms] Email key provisioning failed (${error?.code || 'error'}).`);
                return { ok: false, code: error?.code === 'busy' ? 'busy' : 'error' };
            }).finally(() => {
                inFlight = null;
            });
        }
        return inFlight;
    }

    /**
     * "Koble til e-post på nytt": ask the hub for a new key and confirm it. The key in use stays
     * until the new one is confirmed, so a refused or empty answer leaves email as it was. A pending
     * key the hub no longer knows (its confirm is refused) is dropped and a new one asked for at once.
     */
    async function reconnect() {
        if (!linked)
            return { ok: false, code: 'not-linked' };
        const first = await provision({ source: 'owner' });
        return first.code === 'refused' ? provision({ source: 'owner' }) : first;
    }

    /** True when a pending key is stored (provision() then only confirms it, with no new request). */
    function hasPending() {
        return Boolean(read().pending);
    }

    return { linked, current, status, headers, verify, provision, reconnect, hasPending, path: file };
}
