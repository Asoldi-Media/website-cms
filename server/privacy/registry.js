/**
 * The personal-data registry: the one implementation of a person's data export and erase
 * (docs/personal-data.md).
 *
 * Every store that holds personal data registers
 *   { id, owner, path, fields, retention: { days, action }, export(email), erase(email, ctx),
 *     applyRetention?(now) }
 * - exportFor(email) returns one JSON object with a section per registered store.
 * - erase(email, { actor, reason }) calls every store's erase, then appends an audit row to
 *   {dataPath}/cms/private/state/privacy-audit.jsonl holding a SHA-256 tombstone of the address,
 *   never the address itself: where the free-text reason names the address, the row holds
 *   [e-post] instead (reasonWithoutAddress; the routes pass the same text to the sign-in audit).
 * - applyRetention(now) runs each store's own retention rule (the daily privacy.retention job).
 * The backups and the event outbox are registered from their own modules' descriptors
 * (BACKUP_PERSONAL_DATA_STORE in server/backup.js, EVENTS_PERSONAL_DATA_STORE in server/events.js):
 * an erasure reaches a backup when the backup expires, and blanks the address in the outbox at once.
 */
import { createHash } from 'crypto';
import { join } from 'path';
import { BACKUP_PERSONAL_DATA_STORE } from '../backup.js';
import { createJsonlFile } from '../jsonl-file.js';
import { addressMatcher } from './match.js';

/** An address: an apostrophe may stand in the local part (o'neil@), never in the domain. */
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;
const RETENTION_ACTIONS = new Set(['delete', 'pseudonymize', 'redact', 'expire', 'keep']);

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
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

/** The backups entry (export reads nothing; erasure waits for the backup to expire). */
export const BACKUPS_STORE = BACKUP_PERSONAL_DATA_STORE;

/** A registry for one site. Options: dataPath, clock, log. */
export function createPrivacyRegistry({ dataPath, clock = () => Date.now(), log = console } = {}) {
    const stores = new Map();
    const audit = createJsonlFile(privacyAuditPath(dataPath));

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

    /** Run each store's retention rule. Resolves { id: result }. */
    async function applyRetention(now = clock()) {
        const out = {};
        for (const store of stores.values()) {
            if (typeof store.applyRetention !== 'function')
                continue;
            try {
                out[store.id] = (await store.applyRetention(now)) ?? null;
            }
            catch (error) {
                out[store.id] = { error: clean(error?.message || error, 120) };
            }
        }
        return out;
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
    return { register, list, exportFor, erase, applyRetention, auditRows, noteExport, has: (id) => stores.has(id) };
}
