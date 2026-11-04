/**
 * The site's emailKey: the credential of every CMS → hub email call (x-email-key) and the key the
 * hub signs its calls to this CMS with. The site key never takes its place: it is public.
 *
 * Provisioning is a pull (the hub's docs/email-credential.md):
 *  1. POST <hub>/api/hub/email/provision-request with x-site-key; the site credential goes along
 *     (server/hub-credential.js hubFetch). Without a valid credential the hub answers { ok: true }
 *     and nothing else, so no key is ever issued to a caller that only knows the site key.
 *  2. A key in the answer is stored as pending.
 *  3. POST <hub>/api/hub/email/provision/confirm with x-email-key = the pending key. On 200 the key
 *     is committed (the earlier key stays valid for hub signatures for 10 minutes, the hub's grace
 *     time); on 401 the pending key is dropped and the committed one stays as it was.
 *
 * {dataPath}/cms/private/secrets/email-key.json (mode 0600):
 *   { version, hubOrigin, committed: { keyId, key, committedAt } | null,
 *     previous: { keyId, key, until } | null, pending: { keyId, key, receivedAt } | null,
 *     lastRequestAt }
 * A key made for another hub address is never sent to this one. reconnect() ("Koble til e-post på
 * nytt") deletes the local key and asks for a new one. No key is logged or returned by a route.
 *
 * verify() checks x-asoldi-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(key, t + "." + body)>
 * against the committed key (and the previous one inside its grace time), within ±300 s. A
 * signature made with anything else, the site key included, is refused.
 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { hubTarget } from '../hub-credential.js';
import { cmsSecretsDir } from '../secret.js';

export const EMAIL_KEY_FILE = 'email-key.json';
export const EMAIL_KEY_HEADER = 'x-email-key';
export const EMAIL_SIGNATURE_HEADER = 'x-asoldi-signature';
export const SIGNATURE_TOLERANCE_SEC = 300;
export const PREVIOUS_KEY_GRACE_MS = 10 * 60_000;
/** A provision request goes out at most this often unless forced (the hub counts 3 a day). */
export const PROVISION_GAP_MS = 10 * 60_000;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_ID_RE = /^ek_\d{1,9}$/;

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

function hmacHex(key, text) {
    return createHmac('sha256', String(key)).update(text).digest('hex');
}

/** The x-asoldi-signature value for a body (what the hub sends; tests and local tools use it). */
export function signEmailBody(key, body = '', { now = Date.now() } = {}) {
    const t = Math.floor(now / 1000);
    return `t=${t},v1=${hmacHex(key, `${t}.${String(body ?? '')}`)}`;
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

/** True when `header` signs exactly `body` with `key` and its time is within ±toleranceSec of now. */
export function verifySignature({ header, body = '', key, now = Date.now(), toleranceSec = SIGNATURE_TOLERANCE_SEC }) {
    if (!key)
        return false;
    const parsed = parseSignature(header);
    if (!Number.isFinite(parsed.t) || !parsed.v1.length)
        return false;
    if (Math.abs(Math.floor(now / 1000) - parsed.t) > toleranceSec)
        return false;
    const expected = Buffer.from(hmacHex(key, `${parsed.t}.${String(body ?? '')}`), 'utf8');
    return parsed.v1.some((candidate) => {
        const given = Buffer.from(candidate, 'utf8');
        return given.length === expected.length && timingSafeEqual(given, expected);
    });
}

/**
 * The emailKey of one site. Options: dataPath, hubUrl, siteKey, hubFetch (the credential-carrying
 * fetch), clock, log, provisionGapMs, timeoutMs.
 */
export function createEmailKey({ dataPath, hubUrl, siteKey, hubFetch = (...args) => globalThis.fetch(...args), clock = () => Date.now(), log = console, provisionGapMs = PROVISION_GAP_MS, timeoutMs = 10_000 } = {}) {
    const hub = hubTarget(hubUrl);
    const linked = Boolean(hub && clean(siteKey) && dataPath);
    const file = () => emailKeyPath(dataPath);
    let inFlight = null;

    function empty() {
        return { version: 1, hubOrigin: hub?.origin || '', committed: null, previous: null, pending: null, lastRequestAt: '' };
    }

    function validEntry(entry) {
        return entry && KEY_RE.test(clean(entry.key, 100)) && KEY_ID_RE.test(clean(entry.keyId, 40)) ? entry : null;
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

    function update(mutate) {
        const next = mutate(read());
        if (next)
            write(next);
        return next;
    }

    /** { keyId, key } of the committed key, or null. */
    function current() {
        const record = read();
        return record.committed ? { keyId: record.committed.keyId, key: record.committed.key } : null;
    }

    /** Ids and times only, for the admin and the heartbeat. */
    function status() {
        const record = read();
        return {
            linked,
            provisioned: Boolean(record.committed),
            keyId: record.committed?.keyId || '',
            committedAt: record.committed?.committedAt || '',
            pendingKeyId: record.pending?.keyId || '',
            lastRequestAt: record.lastRequestAt || '',
        };
    }

    /** { 'x-email-key': key } when a key is committed, else {}. */
    function headers() {
        const key = current();
        return key ? { [EMAIL_KEY_HEADER]: key.key } : {};
    }

    /** True when the signature was made with the committed key, or the previous one inside its grace time. */
    function verify({ header, body = '', now = clock() } = {}) {
        const record = read();
        const keys = [record.committed?.key];
        const until = Date.parse(record.previous?.until || '');
        if (record.previous?.key && Number.isFinite(until) && until > now)
            keys.push(record.previous.key);
        return keys.filter(Boolean).some((key) => verifySignature({ header, body, key, now }));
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

    async function runProvision({ force }) {
        if (!linked)
            return { ok: false, code: 'not-linked' };
        let record = read();
        if (record.pending)
            return confirm(record.pending);
        const last = Date.parse(record.lastRequestAt || '');
        if (!force && Number.isFinite(last) && clock() - last < provisionGapMs)
            return { ok: false, code: 'waiting' };
        update((r) => ({ ...r, lastRequestAt: new Date(clock()).toISOString() }));
        let response;
        try {
            response = await post('/api/hub/email/provision-request');
        }
        catch {
            return { ok: false, code: 'hub-unreachable' };
        }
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
        record = update((r) => ({ ...r, pending: { ...pending, receivedAt: new Date(clock()).toISOString() } }));
        return confirm(record.pending);
    }

    /**
     * Pull and confirm a key (at most once per provisionGapMs unless `force`). One run at a time
     * per process. Resolves { ok, code, keyId? } and never throws.
     */
    function provision({ force = false } = {}) {
        if (!inFlight) {
            inFlight = runProvision({ force }).catch((error) => {
                log.warn?.(`[cms] Email key provisioning failed (${error?.code || 'error'}).`);
                return { ok: false, code: 'error' };
            }).finally(() => {
                inFlight = null;
            });
        }
        return inFlight;
    }

    /** "Koble til e-post på nytt": delete the local key, then ask the hub for a new one. */
    async function reconnect() {
        if (!linked)
            return { ok: false, code: 'not-linked' };
        write({ ...empty() });
        return provision({ force: true });
    }

    return { linked, current, status, headers, verify, provision, reconnect, path: file };
}
