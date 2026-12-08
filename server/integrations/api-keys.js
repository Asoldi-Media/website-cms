/**
 * API keys for other systems (a cash register, a stock system).
 *
 * A key is `cmsk_<id>_<secret>`. The file stores a sha256 of the secret only. The full key is
 * returned once, from create. List responses and this module's errors never include it.
 * Revoking writes revokedAt; the next request that presents the key is refused.
 *
 * The customers route writes one row per call to cms/private/api-access-log.jsonl:
 * { keyId, at, count, ipHash }. ipHash is sha256 of the client address plus this site's salt.
 * Rows older than 400 days are removed on the scheduler tick and by the personal-data retention job.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withPathLock, writeJsonAtomic } from '../atomic-write.js';
import { completeLines, createJsonlFile } from '../jsonl-file.js';
import { readOrCreatePiiSalt } from '../privacy/ip-hash.js';

export const API_SCOPES = Object.freeze(['products:read', 'products:stock', 'orders:read', 'customers:read']);
export const API_RATE_LIMIT = 120;
export const API_RATE_WINDOW_MS = 60_000;
export const API_ACCESS_KEEP_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;
const KEY_RE = /^cmsk_([a-z0-9]{8})_([A-Za-z0-9_-]{32,80})$/;
const DUMMY_HASH = createHash('sha256').update('api-key-dummy').digest('hex');

export function apiKeysPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'api-keys.json');
}

export function apiAccessLogPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'api-access-log.jsonl');
}

function sha256(text) {
    return createHash('sha256').update(String(text)).digest('hex');
}

/** Equal-length digests only. A different length is a mismatch and does not throw. */
function digestEqual(hexA, hexB) {
    const left = Buffer.from(String(hexA || ''), 'hex');
    const right = Buffer.from(String(hexB || ''), 'hex');
    if (left.length !== 32 || right.length !== 32)
        return false;
    return timingSafeEqual(left, right);
}

function cleanLabel(value) {
    const text = String(value ?? '').replace(/[\r\n]/g, ' ').trim();
    return text.length >= 1 && text.length <= 80 ? text : '';
}

function cleanScopes(value) {
    if (!Array.isArray(value) || !value.length)
        return null;
    const scopes = [];
    for (const item of value) {
        const scope = String(item || '');
        if (!API_SCOPES.includes(scope) || scopes.includes(scope))
            return null;
        scopes.push(scope);
    }
    return scopes;
}

/** Split `cmsk_<id>_<secret>`, or null when the text is not a key of that shape. */
export function parseApiKey(value) {
    const match = KEY_RE.exec(String(value || '').trim());
    return match ? { id: match[1], secret: match[2] } : null;
}

function publicRow(row) {
    return {
        id: row.id,
        label: String(row.label || ''),
        scopes: Array.isArray(row.scopes) ? row.scopes.filter((scope) => API_SCOPES.includes(scope)) : [],
        createdAt: String(row.createdAt || ''),
        lastUsedAt: row.lastUsedAt || null,
        revokedAt: row.revokedAt || null,
    };
}

/**
 * Keys and the customers access log for one site.
 * `clock` is injectable (the rate limit and the log times use it).
 */
export function createApiKeys({ dataPath, clock = () => Date.now() } = {}) {
    const file = apiKeysPath(dataPath);
    const accessFile = createJsonlFile(apiAccessLogPath(dataPath));
    const hits = new Map();

    function read() {
        try {
            if (!existsSync(file))
                return { v: 1, keys: [] };
            const raw = JSON.parse(readFileSync(file, 'utf8'));
            const keys = Array.isArray(raw?.keys) ? raw.keys.filter((row) => row && typeof row.id === 'string') : [];
            return { v: 1, keys };
        }
        catch {
            return { v: 1, keys: [] };
        }
    }

    function write(data) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeJsonAtomic(file, { v: 1, keys: data.keys }, { mode: 0o600 });
    }

    function nowIso() {
        return new Date(clock()).toISOString();
    }

    async function change(fn) {
        return withPathLock(file, async () => {
            const data = read();
            const result = fn(data);
            if (result?.write)
                write(data);
            return result?.value;
        });
    }

    function list() {
        return read().keys.map(publicRow);
    }

    /** { ok, key, record } or { ok: false, code, message }. `key` is the full secret, this once. */
    async function create({ label, scopes } = {}) {
        const name = cleanLabel(label);
        const allowed = cleanScopes(scopes);
        if (!name)
            return { ok: false, code: 'bad_request', message: 'Give the key a name.' };
        if (!allowed)
            return { ok: false, code: 'bad_request', message: 'Choose one or more of the known scopes.' };
        const id = randomBytes(4).toString('hex');
        const secret = randomBytes(24).toString('base64url');
        const record = {
            id,
            label: name,
            scopes: allowed,
            secretHash: sha256(secret),
            createdAt: nowIso(),
            lastUsedAt: null,
            revokedAt: null,
        };
        await change((data) => {
            data.keys.push(record);
            return { write: true, value: null };
        });
        return { ok: true, key: `cmsk_${id}_${secret}`, record: publicRow(record) };
    }

    /** Sets revokedAt. Unknown id returns null. */
    async function revoke(id) {
        const keyId = String(id || '');
        return change((data) => {
            const row = data.keys.find((item) => item.id === keyId);
            if (!row)
                return { value: null };
            if (!row.revokedAt)
                row.revokedAt = nowIso();
            return { write: true, value: publicRow(row) };
        });
    }

    /**
     * The public row when the secret matches a key that is not revoked, otherwise null.
     * A missing or revoked key still compares equal-length digests, and a bad shape returns null
     * without throwing.
     */
    async function authenticate(token) {
        const parsed = parseApiKey(token);
        if (!parsed)
            return null;
        const hash = sha256(parsed.secret);
        return change((data) => {
            const row = data.keys.find((item) => item.id === parsed.id);
            const matches = digestEqual(hash, row?.secretHash || DUMMY_HASH);
            if (!row || row.revokedAt || !matches)
                return { value: null };
            row.lastUsedAt = nowIso();
            return { write: true, value: publicRow(row) };
        });
    }

    /** 120 hits per rolling minute. { limited, retryAfter? }. */
    function hit(id) {
        const now = clock();
        const prev = (hits.get(id) || []).filter((at) => now - at < API_RATE_WINDOW_MS);
        if (prev.length >= API_RATE_LIMIT) {
            const retryAfter = Math.max(1, Math.ceil((prev[0] + API_RATE_WINDOW_MS - now) / 1000));
            hits.set(id, prev);
            return { limited: true, retryAfter };
        }
        prev.push(now);
        hits.set(id, prev);
        return { limited: false };
    }

    function hashIp(ip) {
        const value = String(ip ?? '').trim();
        if (!value)
            return '';
        try {
            return sha256(`${value}${readOrCreatePiiSalt(dataPath)}`);
        }
        catch {
            return '';
        }
    }

    /** One customers-read row. The address is stored only as ipHash. */
    function recordAccess({ keyId, count, ip } = {}) {
        const row = {
            keyId: String(keyId || '').slice(0, 80),
            at: nowIso(),
            count: Math.max(0, Math.floor(Number(count) || 0)),
            ipHash: hashIp(ip),
        };
        accessFile.append(JSON.stringify(row));
        return row;
    }

    function parseAccess(text) {
        return String(text || '').split('\n').filter((line) => line.trim()).map((line) => {
            try {
                const row = JSON.parse(line);
                return row && typeof row === 'object' ? row : null;
            }
            catch {
                return null;
            }
        }).filter(Boolean);
    }

    function accessRows() {
        return parseAccess(accessFile.read());
    }

    function readAccess({ limit = 100 } = {}) {
        const size = Math.max(1, Math.min(500, Number(limit) || 100));
        return accessRows().slice(-size).reverse().map((row) => ({
            keyId: String(row.keyId || ''),
            at: String(row.at || ''),
            count: Number(row.count) || 0,
            ipHash: String(row.ipHash || ''),
        }));
    }

    function expired(now) {
        return accessRows().filter((row) => {
            const at = Date.parse(row.at || '');
            return Number.isFinite(at) && now - at > API_ACCESS_KEEP_DAYS * DAY_MS;
        });
    }

    /** Drop rows older than 400 days. Returns how many went. */
    function compactAccess(now = clock()) {
        const seen = accessFile.read();
        const rows = parseAccess(completeLines(seen));
        const kept = rows.filter((row) => {
            const at = Date.parse(row.at || '');
            return !Number.isFinite(at) || now - at <= API_ACCESS_KEEP_DAYS * DAY_MS;
        });
        const removed = rows.length - kept.length;
        if (!removed)
            return 0;
        return accessFile.rewrite(seen, kept.map((row) => `${JSON.stringify(row)}\n`).join('')) ? removed : 0;
    }

    function personalStore() {
        return {
            id: 'api-access-log',
            owner: 'integrations',
            path: 'cms/private/api-access-log.jsonl',
            fields: ['API key id', 'when', 'how many customer rows were returned', 'a salted hash of the client address'],
            retention: { days: API_ACCESS_KEEP_DAYS, action: 'delete', note: '400 days; the row holds no address' },
            export() {
                return [];
            },
            erase() {
                return { action: 'none', changed: 0 };
            },
            retentionCandidates(now) {
                return expired(now).map((row) => ({ ref: String(row.at || ''), email: '' }));
            },
            applyRetention(now) {
                return { action: 'delete', removed: compactAccess(now) };
            },
        };
    }

    return { list, create, revoke, authenticate, hit, recordAccess, readAccess, compactAccess, personalStore, path: file, accessPath: apiAccessLogPath(dataPath) };
}
