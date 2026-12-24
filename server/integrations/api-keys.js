/**
 * API keys for other systems (a cash register, a stock system).
 *
 * A key is `cmsk_<id>_<secret>`. The file stores a sha256 of the secret only. The full key is
 * returned once, from create. List responses and this module's errors never include it.
 * Revoking writes revokedAt; the next request that presents the key is refused.
 *
 * The key file and the access log live in cms/private/secrets (a shop file name cannot contain a
 * slash, so the shop file routes cannot reach them). A copy left in cms/private from an older
 * version is moved on read. When the secrets copy is already there, the old file is renamed
 * to <name>.old. The age is the legacy file's last-modified time, which the rename keeps (it is
 * not the time the file was set aside): a file last changed over 30 days ago is removed on the
 * same pass, and a recently changed one stays until 30 days after its last change.
 *
 * Customers and orders each write one row per call to the access log:
 * { keyId, at, count, ipHash }. ipHash is the site's salted HMAC of the client address
 * (the same hash as the other logs). Rows older than 400 days, and rows past the cap, are
 * removed on the scheduler tick. The personal-data retention job removes the old rows too.
 *
 * A read-modify-write of the key file takes the cross-process lock. lastUsedAt is written
 * only when the stored time is more than 5 minutes old, and only after the per-key limit has
 * allowed the call, so a key over its limit does not write. A call that does not need that
 * write does not take the lock. When it does, the stored time is checked again under the lock.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from '../atomic-write.js';
import { acquireWaiting, createFileLock } from '../file-lock.js';
import { completeLines, createJsonlFile } from '../jsonl-file.js';
import { createPiiHasher } from '../privacy/ip-hash.js';
import { cmsSecretsDir } from '../secret.js';

export const API_SCOPES = Object.freeze(['products:read', 'products:stock', 'orders:read', 'customers:read']);
export const API_RATE_LIMIT = 120;
export const API_RATE_WINDOW_MS = 60_000;
export const API_ACCESS_KEEP_DAYS = 400;
/** The access log keeps at most this many rows (the newest), on top of the 400-day rule. */
export const API_ACCESS_CAP = 50_000;
/** The admin log fetch reads at most this many bytes from the end of the file. */
export const API_ACCESS_TAIL_BYTES = 64 * 1024;
const LAST_USED_MS = 5 * 60 * 1000;
const LOCK_WAIT_MS = 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
const KEYS_FILE = 'api-keys.json';
const ACCESS_FILE = 'api-access-log.jsonl';
const KEY_RE = /^cmsk_([a-z0-9]{8})_([A-Za-z0-9_-]{32,80})$/;
const DUMMY_HASH = createHash('sha256').update('api-key-dummy').digest('hex');

export function apiKeysPath(dataPath) {
    return join(cmsSecretsDir(dataPath), KEYS_FILE);
}

export function apiAccessLogPath(dataPath) {
    return join(cmsSecretsDir(dataPath), ACCESS_FILE);
}

function legacyPrivatePath(dataPath, name) {
    return join(String(dataPath || ''), 'cms', 'private', name);
}

/** Move `source` onto `target` when `target` is absent. Never overwrites `target`. */
function moveOnce(source, target) {
    try {
        linkSync(source, target);
    }
    catch (error) {
        if (error?.code === 'EEXIST' || error?.code === 'ENOENT')
            return false;
        if (existsSync(target))
            return false;
        try {
            renameSync(source, target);
            return true;
        }
        catch {
            return false;
        }
    }
    try {
        unlinkSync(source);
    }
    catch {
        // The copy is in place; a later pass removes the old name.
    }
    return true;
}

/**
 * An older version kept these two files directly in cms/private, which the shop file list can see.
 * Move each one into the secrets folder once. If the secrets copy is already there, keep it and
 * rename the old file to <name>.old. A failed move leaves the old file (the shop routes refuse
 * the name either way). Never throws.
 */
function adoptLegacyFile(dataPath, name) {
    const from = legacyPrivatePath(dataPath, name);
    const to = join(cmsSecretsDir(dataPath), name);
    try {
        if (!existsSync(from))
            return;
        mkdirSync(cmsSecretsDir(dataPath), { recursive: true, mode: 0o700 });
        if (!existsSync(to))
            moveOnce(from, to);
        if (!existsSync(to))
            return;
        try {
            chmodSync(to, 0o600);
        }
        catch {
            // The file is in the secrets folder; the mode is best-effort.
        }
        if (existsSync(from)) {
            try {
                renameSync(from, `${from}.old`);
            }
            catch {
                // Still in the shop folder; the shop routes refuse this name.
            }
        }
    }
    catch {
        // Leave whatever is on disk. The next read tries again.
    }
}

/**
 * A `<name>.old` in the legacy folder is removed once its modified time is older than 30 days.
 * That time is the legacy file's last change: the rename in adoptLegacyFile keeps it. So an old
 * file can go on the same pass that sets it aside, and a recently changed one stays until 30 days
 * after its last change.
 */
function dropExpiredAside(dataPath, name) {
    const aside = `${legacyPrivatePath(dataPath, name)}.old`;
    try {
        if (Date.now() - statSync(aside).mtimeMs > 30 * DAY_MS)
            unlinkSync(aside);
    }
    catch {
        // Missing, or the remove failed. The next read tries again.
    }
}

function adoptLegacy(dataPath) {
    adoptLegacyFile(dataPath, KEYS_FILE);
    adoptLegacyFile(dataPath, ACCESS_FILE);
    dropExpiredAside(dataPath, KEYS_FILE);
    dropExpiredAside(dataPath, ACCESS_FILE);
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

function corrupt(error) {
    return Object.assign(new Error('The key file cannot be read.'), { code: 'corrupt', cause: error });
}

/**
 * Keys and the access log for one site.
 * `clock` is injectable (the rate limit and the log times use it).
 * `lockFactory` builds the cross-process lock. The default is createFileLock.
 */
export function createApiKeys({ dataPath, clock = () => Date.now(), lockFactory = createFileLock } = {}) {
    adoptLegacy(dataPath);
    const file = apiKeysPath(dataPath);
    const accessFile = createJsonlFile(apiAccessLogPath(dataPath));
    const lock = lockFactory(join(cmsSecretsDir(dataPath), 'api-keys.lock'), { staleMs: 30_000, clock: () => Date.now() });
    const hits = new Map();
    const hasher = createPiiHasher({ dataPath });

    /**
     * The stored keys, or a throw with code `corrupt` when the file is not usable.
     * A missing file is an empty list. A damaged file is never treated as empty: callers
     * refuse every key and do not write. A key row without an id is kept, so the next
     * write does not drop it.
     */
    function read() {
        adoptLegacy(dataPath);
        if (!existsSync(file))
            return { v: 1, keys: [] };
        let text;
        try {
            text = readFileSync(file, 'utf8');
        }
        catch (error) {
            if (error?.code === 'ENOENT')
                return { v: 1, keys: [] };
            throw corrupt(error);
        }
        let raw;
        try {
            raw = JSON.parse(text);
        }
        catch (error) {
            throw corrupt(error);
        }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.keys))
            throw corrupt();
        const keys = raw.keys.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        return { v: 1, keys };
    }

    function write(data) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeJsonAtomic(file, { v: 1, keys: data.keys }, { mode: 0o600 });
    }

    function nowIso() {
        return new Date(clock()).toISOString();
    }

    /** Read, change and maybe write the key file. One process at a time. Throws when the lock is busy or the file is damaged. */
    async function change(fn) {
        let held = false;
        try {
            held = acquireWaiting(lock, { waitMs: LOCK_WAIT_MS, stepMs: 5 });
        }
        catch {
            held = false;
        }
        if (!held)
            throw Object.assign(new Error('The key file is busy.'), { code: 'busy' });
        try {
            const data = read();
            const result = fn(data);
            if (result?.write)
                write(data);
            return result?.value;
        }
        finally {
            lock.release();
        }
    }

    function list() {
        return read().keys.map(publicRow);
    }

    /** { ok, key, record } or { ok: false, code, message }. `key` is the full secret, this once. Throws when the file is damaged (nothing is written). */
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

    /** Sets revokedAt. Unknown id returns null. Throws when the file is damaged (nothing is written). */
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
     * The public row when the secret matches a key that is not revoked.
     * `{ limited, retryAfter }` when the key is over its minute limit (nothing is written).
     * null when the key is refused. Throws when the file is damaged (nothing is written).
     * A missing or revoked key still compares equal-length digests, and a bad shape returns null
     * without throwing. The lock is taken only when lastUsedAt is due to be written.
     */
    async function authenticate(token) {
        const parsed = parseApiKey(token);
        if (!parsed)
            return null;
        const hash = sha256(parsed.secret);
        const data = read();
        const row = data.keys.find((item) => item.id === parsed.id);
        const matches = digestEqual(hash, row?.secretHash || DUMMY_HASH);
        if (!row || row.revokedAt || !matches)
            return null;
        const limit = hit(row.id);
        if (limit.limited)
            return { limited: true, retryAfter: limit.retryAfter };
        const seenAt = Date.parse(row.lastUsedAt || '');
        if (Number.isFinite(seenAt) && clock() - seenAt <= LAST_USED_MS)
            return publicRow(row);
        return change((fresh) => {
            const current = fresh.keys.find((item) => item.id === parsed.id);
            const still = digestEqual(hash, current?.secretHash || DUMMY_HASH);
            if (!current || current.revokedAt || !still)
                return { value: null };
            const at = Date.parse(current.lastUsedAt || '');
            if (!Number.isFinite(at) || clock() - at > LAST_USED_MS) {
                current.lastUsedAt = nowIso();
                return { write: true, value: publicRow(current) };
            }
            return { value: publicRow(current) };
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
            return hasher.ipHash(value);
        }
        catch {
            return '';
        }
    }

    /** One customers or orders read. The address is stored only as ipHash. */
    function recordAccess({ keyId, count, ip } = {}) {
        adoptLegacy(dataPath);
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

    /** The tail of the access log, dropping a line the window cut in half. */
    function readTail(maxBytes) {
        const path = accessFile.path;
        let fd = null;
        try {
            if (!existsSync(path))
                return '';
            fd = openSync(path, 'r');
            const size = fstatSync(fd).size;
            const length = Math.min(size, maxBytes);
            const buffer = Buffer.alloc(length);
            readSync(fd, buffer, 0, length, size - length);
            let text = buffer.toString('utf8');
            if (length < size)
                text = text.slice(text.indexOf('\n') + 1);
            return text;
        }
        catch {
            return '';
        }
        finally {
            if (fd !== null)
                closeSync(fd);
        }
    }

    function accessRows() {
        return parseAccess(accessFile.read());
    }

    function readAccess({ limit = 100 } = {}) {
        adoptLegacy(dataPath);
        const size = Math.max(1, Math.min(500, Number(limit) || 100));
        return parseAccess(readTail(API_ACCESS_TAIL_BYTES)).slice(-size).reverse().map((row) => ({
            keyId: String(row.keyId || ''),
            at: String(row.at || ''),
            count: Number(row.count) || 0,
            ipHash: String(row.ipHash || ''),
        }));
    }

    function rowFresh(row, now) {
        const at = Date.parse(row.at || '');
        return !Number.isFinite(at) || now - at <= API_ACCESS_KEEP_DAYS * DAY_MS;
    }

    function expired(now) {
        return accessRows().filter((row) => !rowFresh(row, now));
    }

    /** Drop rows older than 400 days, then keep at most the newest 50,000. Returns how many went. */
    function compactAccess(now = clock()) {
        adoptLegacy(dataPath);
        const seen = accessFile.read();
        const rows = parseAccess(completeLines(seen));
        let kept = rows.filter((row) => rowFresh(row, now));
        if (kept.length > API_ACCESS_CAP)
            kept = kept.slice(kept.length - API_ACCESS_CAP);
        if (kept.length === rows.length)
            return 0;
        const removed = rows.length - kept.length;
        return accessFile.rewrite(seen, kept.map((row) => `${JSON.stringify(row)}\n`).join('')) ? removed : 0;
    }

    function personalStore() {
        return {
            id: 'api-access-log',
            owner: 'integrations',
            path: 'cms/private/secrets/api-access-log.jsonl',
            fields: ['API key id', 'when', 'how many rows were returned', 'a salted hash of the client address'],
            retention: { days: API_ACCESS_KEEP_DAYS, action: 'delete', note: '400 days, and at most 50,000 rows; the row holds no address' },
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
