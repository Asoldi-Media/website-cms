/**
 * The personal-data registry: the one implementation of a person's data export and erase
 * (docs/personal-data.md).
 *
 * Every store that holds personal data registers
 *   { id, owner, path, fields, retention: { days, action }, export(email), erase(email, ctx),
 *     retentionCandidates?(now), applyRetention?(now) }
 * - exportFor(email) returns one JSON object with a section per registered store.
 * - erase(email, { actor, reason }) calls every store's erase, then appends an audit row to
 *   {dataPath}/cms/private/state/privacy-audit.jsonl holding a SHA-256 tombstone of the address,
 *   never the address itself: where the free-text reason names the address, the row holds
 *   [e-post] instead (reasonWithoutAddress; the routes pass the same text to the sign-in audit).
 * - applyRetention(now) is the daily privacy.retention job. A store's retentionCandidates(now) lists
 *   the rows past their keep time ([{ ref, email }]); its applyRetention(now) removes exactly those.
 *   In `report` mode (the default; server/privacy/settings.js) the job counts the candidates per
 *   store and saves the report (cms/private/state/privacy-retention.json, also in the heartbeat).
 *   A store that deletes while it counts (retention.removesOnCount, the Conversions API pending
 *   file) has those rows reported as removed.
 *   In `delete` mode it first makes one backup set before it removes anything: before the site's first
 *   deletion, and again before the first time a store that asks for it loses rows (the visit day
 *   files), even when the site has already deleted from other stores. Nothing is removed when the
 *   backup fails. It then removes, and writes one audit row per store with the tombstones of the
 *   removed addresses. The set holds the usual CMS JSON plus, under extra/, the e-mail step rows, the
 *   customer access log, the test archives and the visit day files past their keep time.
 * The backups and the event outbox are registered from their own modules' descriptors
 * (BACKUP_PERSONAL_DATA_STORE in server/backup.js, EVENTS_PERSONAL_DATA_STORE in server/events.js):
 * an erasure reaches a backup when the backup expires, and blanks the address in the outbox at once.
 */
import { createHash } from 'crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { createAnalyticsEventStore } from '../analytics-events.js';
import { writeJsonAtomic } from '../atomic-write.js';
import { BACKUP_PERSONAL_DATA_STORE, backupDataDir, pinBackup } from '../backup.js';
import { createJsonlFile } from '../jsonl-file.js';
import { createCustomerAccessLog, customerAccessStore } from './access-log.js';
import { createPiiHasher } from './ip-hash.js';
import { addressMatcher } from './match.js';
import { readPrivacySettings } from './settings.js';
import { changeRequestOutboxStore } from '../change-requests.js';
import { capiPersonalStores } from '../integrations/meta-capi.js';
import { webhookPersonalStores } from '../integrations/webhooks.js';
import { waitlistPersonalStore } from '../waitlist.js';

/** At most this many address tombstones go into one retention audit row. */
export const RETENTION_AUDIT_EMAILS_MAX = 500;
/** Pulled item ids are kept a year, then the retention job drops them. */
export const BLOG_PULL_TOMBSTONE_DAYS = 365;

/**
 * The pulled-post tombstone file. It holds item ids, not addresses. A post the client deleted
 * is acked again from this list and is not created a second time.
 * @param {object} store the CMS store (blogPullTombstones / dropExpiredBlogPullTombstones)
 */
export function registerBlogPullTombstones(registry, store) {
    const day = 24 * 60 * 60 * 1000;
    registry.register({
        id: 'blog-queue-tombstones',
        owner: 'blog',
        path: 'cms/blog-queue-tombstones.json',
        fields: ['queue item id', 'content hash', 'when it was pulled', 'post fingerprint'],
        retention: { days: BLOG_PULL_TOMBSTONE_DAYS, action: 'delete', note: 'a year after the pull, so a deleted post is not created again' },
        export() {
            return [];
        },
        erase() {
            return { action: 'none', changed: 0 };
        },
        retentionCandidates(now) {
            const cutoff = Number(now) - BLOG_PULL_TOMBSTONE_DAYS * day;
            return (store.blogPullTombstones?.() || []).filter((row) => {
                const at = Date.parse(row?.pulledAt);
                return Number.isFinite(at) && at < cutoff;
            }).map((row) => ({ ref: String(row.id || ''), email: '' }));
        },
        applyRetention(now) {
            return store.dropExpiredBlogPullTombstones?.(now) || { action: 'delete', removed: 0 };
        },
    });
}
/**
 * One backup set before a deletion this site has not made before: the usual CMS JSON, plus the
 * e-mail step rows, campaign rows, the customer access log, the test archives and the visit day files past their
 * keep time (the stores the same run removes from), kept under extra/ in the set. The same set is
 * made before the first removal of visit day files even when other stores were deleted earlier.
 * The set is pinned so the backup prune keeps it.
 */
function retentionBackup(dataPath, now) {
    const set = backupDataDir(dataPath, RETENTION_BACKUP_LABEL, { now: new Date(now) });
    const privateDir = join(dataPath, 'cms', 'private');
    const extras = [join('cms', 'email', 'intents.json'), join('cms', 'email', 'campaigns.json'), join('cms', 'private', 'state', 'customer-access.jsonl')];
    if (existsSync(privateDir))
        for (const name of readdirSync(privateDir))
            if (/^test-archive-.+.json$/.test(name))
                extras.push(join('cms', 'private', name));
    for (const day of createAnalyticsEventStore(dataPath).expiredDays(now))
        extras.push(join('cms', 'analytics-events', `${day}.jsonl`));
    for (const rel of extras) {
        const from = join(dataPath, rel);
        if (!existsSync(from))
            continue;
        const to = join(set.dir, 'extra', rel);
        mkdirSync(join(to, '..'), { recursive: true });
        copyFileSync(from, to);
    }
    pinBackup(dataPath, set.id, { reason: 'before the first retention deletion' });
    return set;
}

/** The label of the backup set made before a site's first retention deletion. */
export const RETENTION_BACKUP_LABEL = 'before-retention';

/** An address: an apostrophe may stand in the local part (o'neil@), never in the domain. */
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;
const RETENTION_ACTIONS = new Set(['delete', 'pseudonymize', 'redact', 'expire', 'keep']);

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

/** A plain object from a saved report, or {}. Anything else (a list, a string) counts as {}. */
function carriedObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return {};
    return { ...value };
}

/** The trimmed, lower-case address, or '' when it is not one. */
export function normalizePrivacyEmail(value) {
    const email = clean(value, 320).toLowerCase();
    return EMAIL_RE.test(email) ? email : '';
}

/** The tombstone of an address in audit rows: sha256:<hex>. */
export function emailTombstone(email) {
    return `sha256:${createHash('sha256').update(normalizePrivacyEmail(email)).digest('hex')}`;
}

/** What stands in an audit reason where it named the address. */
export const REASON_ADDRESS_MARK = '[e-post]';

/**
 * The reason of an export or erase as it may be stored: trimmed to `max` characters, with every
 * whole-address mention of `email` replaced by [e-post], so no audit log keeps the address.
 */
export function reasonWithoutAddress(email, reason, max = 500) {
    const address = normalizePrivacyEmail(email);
    const text = String(reason ?? '').trim();
    return clean(address ? addressMatcher(address).replace(text, REASON_ADDRESS_MARK) : text, max);
}

/** {dataPath}/cms/private/state/privacy-audit.jsonl */
export function privacyAuditPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'privacy-audit.jsonl');
}

/** {dataPath}/cms/private/state/privacy-retention.json: the last retention report. */
export function privacyRetentionPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'privacy-retention.json');
}

/** The backups entry (export reads nothing; erasure waits for the backup to expire). */
export const BACKUPS_STORE = BACKUP_PERSONAL_DATA_STORE;

/**
 * A registry for one site. Options: dataPath, clock, log, retentionMode() (default: the site's
 * privacy settings) and backup(now) (default: a backup set labelled before-retention).
 */
export function createPrivacyRegistry({ dataPath, clock = () => Date.now(), log = console, retentionMode = () => readPrivacySettings(dataPath).retention.mode, backup = (now) => retentionBackup(dataPath, now) } = {}) {
    const stores = new Map();
    const audit = createJsonlFile(privacyAuditPath(dataPath));
    /** The API's customer-read log. Registered below; the same object is what the routes record on. */
    const accessLog = createCustomerAccessLog({ dataPath, clock, hasher: createPiiHasher({ dataPath }) });

    /** Add a store. An id can be registered once. */
    function register(store) {
        const id = clean(store?.id, 60);
        if (!id)
            throw new Error('A personal-data store needs an id.');
        if (stores.has(id))
            throw new Error(`The personal-data store ${id} is already registered.`);
        if (typeof store.export !== 'function' || typeof store.erase !== 'function')
            throw new Error(`The personal-data store ${id} needs export and erase functions.`);
        const action = clean(store.retention?.action, 20);
        if (store.retention && !RETENTION_ACTIONS.has(action))
            throw new Error(`The personal-data store ${id} has an unknown retention action ${action}.`);
        stores.set(id, { ...store, id });
    }

    /** Every registered store, without its functions. */
    function list() {
        return [...stores.values()].map((s) => ({ id: s.id, owner: s.owner || '', path: s.path || '', fields: [...(s.fields || [])], retention: s.retention || null }));
    }

    /** One JSON object with a section per store: { email, exportedAt, stores: { id: data } }. */
    async function exportFor(email) {
        const address = normalizePrivacyEmail(email);
        if (!address)
            throw Object.assign(new Error('A valid e-mail is needed.'), { code: 'bad_email' });
        const out = { email: address, exportedAt: new Date(clock()).toISOString(), stores: {} };
        for (const store of stores.values()) {
            try {
                out.stores[store.id] = (await store.export(address)) ?? null;
            }
            catch (error) {
                log.warn?.(`[cms] Personal-data export from ${store.id} failed: ${error?.message || error}`);
                out.stores[store.id] = { error: 'unavailable' };
            }
        }
        return out;
    }

    /**
     * Erase an address from every store. Resolves { email tombstone, results: { id: result }, failed }.
     * One failing store does not stop the others; the audit row lists what each did.
     */
    async function erase(email, { actor = '', reason = '' } = {}) {
        const address = normalizePrivacyEmail(email);
        if (!address)
            throw Object.assign(new Error('A valid e-mail is needed.'), { code: 'bad_email' });
        const results = {};
        const failed = [];
        for (const store of stores.values()) {
            try {
                results[store.id] = (await store.erase(address, { actor, reason })) ?? null;
            }
            catch (error) {
                failed.push(store.id);
                // What the store did before it failed (error.partial) stays in the result and the audit row.
                const partial = error?.partial && typeof error.partial === 'object' && !Array.isArray(error.partial) ? error.partial : {};
                results[store.id] = { ...partial, error: clean(error?.code || error?.message || 'error', 120) };
                log.warn?.(`[cms] Personal-data erase in ${store.id} failed: ${error?.message || error}`);
            }
        }
        const row = { at: new Date(clock()).toISOString(), action: 'erase', email: emailTombstone(address), actor: clean(actor, 120), reason: reasonWithoutAddress(address, reason), results, failed };
        try {
            audit.append(JSON.stringify(row));
        }
        catch (error) {
            log.warn?.(`[cms] The personal-data audit row could not be written (${error?.code || 'error'}).`);
        }
        return { email: row.email, results, failed };
    }

    /** The last saved retention report, or null before the first run. */
    function retentionReport() {
        try {
            const file = privacyRetentionPath(dataPath);
            const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
            return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
        }
        catch {
            return null;
        }
    }

    function currentMode() {
        try {
            return retentionMode() === 'delete' ? 'delete' : 'report';
        }
        catch {
            return 'report';
        }
    }

    /** The unique tombstones of the candidates' addresses (at most RETENTION_AUDIT_EMAILS_MAX). */
    function tombstones(list) {
        const out = new Set();
        for (const row of list || []) {
            const address = normalizePrivacyEmail(row?.email);
            if (address)
                out.add(emailTombstone(address));
            if (out.size >= RETENTION_AUDIT_EMAILS_MAX)
                break;
        }
        return [...out];
    }

    /**
     * The daily retention job. `mode` defaults to the site's setting: `report` counts each store's
     * candidates and removes nothing; `delete` makes one backup before the site's first deletion,
     * and before the first deletion from a store that asks for its own copy (the visit day files),
     * even when the site has deleted from other stores before, then removes the candidates. One
     * audit row per store. Saves and resolves the report: { version, mode, at, stores: { id:
     * { action, candidates, removed } }, totals: { candidates, removed }, firstDeletion,
     * storeFirstDeletion, error? }.
     */
    async function applyRetention(now = clock(), { mode: wanted = '' } = {}) {
        const mode = wanted === 'delete' || wanted === 'report' ? wanted : currentMode();
        const at = new Date(now).toISOString();
        const previous = retentionReport();
        const report = { version: 1, mode, at, stores: {}, totals: { candidates: 0, removed: 0 }, firstDeletion: previous?.firstDeletion || null, storeFirstDeletion: carriedObject(previous?.storeFirstDeletion) };
        const found = new Map();
        for (const store of stores.values()) {
            const action = clean(store.retention?.action, 20) || 'delete';
            if (typeof store.retentionCandidates === 'function') {
                try {
                    const list = await store.retentionCandidates(now);
                    const rows = Array.isArray(list) ? list : [];
                    // Deleted while counting, so report mode would otherwise say nothing was removed.
                    const removedNow = mode !== 'delete' && store.retention?.removesOnCount === true ? rows.length : 0;
                    found.set(store.id, rows);
                    report.stores[store.id] = { action, candidates: rows.length, removed: removedNow };
                    report.totals.candidates += rows.length;
                    report.totals.removed += removedNow;
                }
                catch (error) {
                    report.stores[store.id] = { action, candidates: null, removed: 0, error: clean(error?.message || error, 120) };
                }
            }
            else if (typeof store.applyRetention === 'function') {
                report.stores[store.id] = { action, candidates: null, removed: 0 };
            }
        }
        if (mode === 'delete') {
            const unknown = [...stores.values()].some((store) => typeof store.applyRetention === 'function' && !found.has(store.id));
            // A store that asks for its own copy and has rows to lose (or could not list them) for the first time.
            const firstForStore = [...stores.values()].filter((store) => store.backupBeforeFirstDeletion && typeof store.applyRetention === 'function' && !report.storeFirstDeletion[store.id] && (!found.has(store.id) || found.get(store.id).length > 0));
            if ((!report.firstDeletion && (report.totals.candidates > 0 || unknown)) || firstForStore.length) {
                try {
                    const set = await backup(now);
                    const backupId = clean(set?.id, 200);
                    if (!report.firstDeletion)
                        report.firstDeletion = { backupId, at };
                    for (const store of firstForStore)
                        report.storeFirstDeletion[store.id] = { backupId, at };
                }
                catch (error) {
                    log.warn?.(`[cms] The backup before the first retention deletion failed (${error?.code || error?.message || 'error'}); nothing was removed.`);
                    report.error = 'backup_failed';
                }
            }
            for (const store of report.error ? [] : stores.values()) {
                if (typeof store.applyRetention !== 'function')
                    continue;
                const list = found.get(store.id);
                // A store that listed nothing has nothing to remove (and is not touched).
                if (list && !list.length)
                    continue;
                try {
                    const result = (await store.applyRetention(now)) ?? null;
                    const removed = Number(result?.removed ?? result?.changed) || 0;
                    report.stores[store.id] = { ...report.stores[store.id], removed, ...(result?.skipped ? { skipped: clean(result.skipped, 40) } : {}) };
                    report.totals.removed += removed;
                    if (removed) {
                        try {
                            audit.append(JSON.stringify({ at, action: 'retention', store: store.id, removed, emails: tombstones(list), backupId: report.storeFirstDeletion[store.id]?.backupId || report.firstDeletion?.backupId || '' }));
                        }
                        catch (error) {
                            log.warn?.(`[cms] The retention audit row could not be written (${error?.code || 'error'}).`);
                        }
                    }
                }
                catch (error) {
                    report.stores[store.id] = { ...report.stores[store.id], error: clean(error?.message || error, 120) };
                }
            }
        }
        try {
            writeJsonAtomic(privacyRetentionPath(dataPath), report);
        }
        catch (error) {
            log.warn?.(`[cms] The retention report could not be saved (${error?.code || 'error'}).`);
        }
        return report;
    }

    /** The heartbeat's retention block (counts per store, no address), or null before the first run. */
    function retentionHeartbeat() {
        const report = retentionReport();
        if (!report)
            return null;
        const candidates = {};
        const removed = {};
        for (const [id, row] of Object.entries(report.stores || {})) {
            candidates[id] = row?.candidates ?? null;
            removed[id] = Number(row?.removed) || 0;
        }
        return { mode: report.mode === 'delete' ? 'delete' : 'report', at: clean(report.at, 40), candidates, removed, firstDeletion: report.firstDeletion || null, ...(report.error ? { error: clean(report.error, 40) } : {}) };
    }

    /** Audit rows of exports and erasures, newest first (tombstones only). */
    function auditRows(limit = 100) {
        return audit.read().split('\n').filter((line) => line.trim()).map((line) => {
            try {
                return JSON.parse(line);
            }
            catch {
                return null;
            }
        }).filter(Boolean).reverse().slice(0, Math.max(1, Math.min(1000, limit)));
    }

    /** Record an export in the audit log (tombstone only; the reason without the address). */
    function noteExport(email, { actor = '', reason = '' } = {}) {
        try {
            audit.append(JSON.stringify({ at: new Date(clock()).toISOString(), action: 'export', email: emailTombstone(email), actor: clean(actor, 120), reason: reasonWithoutAddress(email, reason) }));
        }
        catch { /* the export itself still goes out */ }
    }

    register({ ...BACKUPS_STORE, owner: 'platform' });
    register(customerAccessStore(accessLog));
    register(changeRequestOutboxStore(dataPath));
    register(waitlistPersonalStore(dataPath));
    for (const store of capiPersonalStores(dataPath))
        register(store);
    for (const store of webhookPersonalStores(dataPath))
        register(store);
    return { register, list, exportFor, erase, applyRetention, retentionReport, retentionHeartbeat, retentionMode: currentMode, auditRows, noteExport, accessLog, has: (id) => stores.has(id) };
}
