/**
 * The access log of customer data read through the API ({dataPath}/cms/private/state/customer-access.jsonl).
 *
 * Every read of customer rows through the API (the coming `/api/cms/v1/customers`, with an API key)
 * appends one row: { at, via, actor, keyId, count, customerIds, emailHashes, ipHash }. The addresses
 * are kept only as SHA-256 tombstones (server/privacy/registry.js emailTombstone) and the client
 * address only as a salted hash, so the log holds no address. Rows are kept 400 days (the registry's
 * retention job, store `customer-access`).
 *
 * createCustomersApiReader is the one way the API reads customers: list() and get() return the
 * public customer rows and write exactly one access-log row per call (a miss writes count 0).
 */
import { join } from 'path';
import { eligibility } from '../email/email-state.js';
import { completeLines, createJsonlFile } from '../jsonl-file.js';
import { emailTombstone, normalizePrivacyEmail } from './registry.js';

export const ACCESS_LOG_KEEP_DAYS = 400;
const LIST_MAX = 100;
const DAY_MS = 24 * 60 * 60_000;

function clean(value, max = 200) {
    return String(value ?? '').trim().slice(0, max);
}

/** {dataPath}/cms/private/state/customer-access.jsonl */
export function customerAccessLogPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'customer-access.jsonl');
}

/** True when an access-log row is older than 400 days at `now`. */
export function accessRowExpired(row, now) {
    const at = Date.parse(row?.at || '');
    return Number.isFinite(at) && now - at > ACCESS_LOG_KEEP_DAYS * DAY_MS;
}

/** The access log of one site. deps: dataPath, clock, hasher ({ ipHash }; server/privacy/ip-hash.js). */
export function createCustomerAccessLog({ dataPath, clock = () => Date.now(), hasher = null } = {}) {
    const file = createJsonlFile(customerAccessLogPath(dataPath));

    function parse(text) {
        return String(text || '').split('\n').filter((line) => line.trim()).map((line) => {
            try {
                return JSON.parse(line);
            }
            catch {
                return null;
            }
        }).filter(Boolean);
    }

    /** All rows, oldest first. */
    function all() {
        return parse(file.read());
    }

    /**
     * Append one row for a read: via ('api' | 'admin'), actor, keyId, customers ([{ id, email }]) and
     * the client address (stored as its salted hash). Returns the row.
     */
    function record({ via = 'api', actor = '', keyId = '', customers = [], ip = '' } = {}) {
        const list = Array.isArray(customers) ? customers : [];
        const hashes = [...new Set(list.map((c) => normalizePrivacyEmail(c?.email)).filter(Boolean).map((address) => emailTombstone(address)))];
        const row = {
            at: new Date(clock()).toISOString(),
            via: clean(via, 20) || 'api',
            actor: clean(actor, 120),
            keyId: clean(keyId, 80),
            count: list.length,
            customerIds: list.map((c) => clean(c?.id, 60)).filter(Boolean).slice(0, LIST_MAX),
            emailHashes: hashes.slice(0, LIST_MAX),
            ipHash: ip && hasher ? hasher.ipHash(ip) : '',
        };
        file.append(JSON.stringify(row));
        return row;
    }

    /** The newest rows first (at most `limit`, 1-1000). */
    function rows({ limit = 100 } = {}) {
        return all().reverse().slice(0, Math.max(1, Math.min(1000, Number(limit) || 100)));
    }

    /** Rows that name an address (by its tombstone), for the personal-data export. */
    function rowsFor(email) {
        const address = normalizePrivacyEmail(email);
        if (!address)
            return [];
        const tomb = emailTombstone(address);
        return all().filter((row) => Array.isArray(row.emailHashes) && row.emailHashes.includes(tomb));
    }

    /** Rows past 400 days at `now`. */
    function expired(now) {
        return all().filter((row) => accessRowExpired(row, now));
    }

    /** Remove the rows past 400 days (rows appended meanwhile stay). Returns how many went. */
    function removeExpired(now) {
        const seen = file.read();
        const rowsNow = parse(completeLines(seen));
        const kept = rowsNow.filter((row) => !accessRowExpired(row, now));
        const removed = rowsNow.length - kept.length;
        if (!removed)
            return 0;
        return file.rewrite(seen, kept.map((row) => `${JSON.stringify(row)}\n`).join('')) ? removed : 0;
    }

    return { record, rows, rowsFor, expired, removeExpired, path: customerAccessLogPath(dataPath) };
}

/** The registry entry of the access log (it holds hashes only; an erase keeps them as evidence). */
export function customerAccessStore(accessLog) {
    return {
        id: 'customer-access',
        owner: 'platform',
        path: 'cms/private/state/customer-access.jsonl',
        fields: ['hashed addresses and customer ids read through the API', 'the API key id or actor', 'a salted hash of the client address'],
        retention: { days: ACCESS_LOG_KEEP_DAYS, action: 'delete', note: '400 days; it holds no address, only hashes' },
        export: (address) => accessLog.rowsFor(address),
        erase: () => ({ action: 'keep', note: 'hashes only, kept as the record of who read the data' }),
        retentionCandidates: (now) => accessLog.expired(now).map((row) => ({ ref: clean(row.at, 40), email: '' })),
        applyRetention: (now) => ({ action: 'delete', removed: accessLog.removeExpired(now) }),
    };
}

/** A customer row as the API shows it (no note, no e-mail state details). */
export function publicApiCustomer(row) {
    return {
        id: row.id,
        email: row.email,
        name: row.name,
        phone: row.phone,
        orderCount: row.orderCount,
        totalSpentMinor: row.totalSpentMinor,
        firstOrderAt: row.firstOrderAt,
        lastOrderAt: row.lastOrderAt,
        tags: [...(row.tags || [])],
        consent: { marketing: row.consent?.marketing?.status || '', eligibility: eligibility(row) },
    };
}

/**
 * The API's customer reads (customers: server/shop/customers.js). Every call writes one access-log
 * row: list({ keyId, actor, ip, filter, q, page, pageSize }) -> { items, total, page, pageSize } | null
 * (an unknown filter); get(id, { keyId, actor, ip }) -> the row or null.
 */
export function createCustomersApiReader({ customers, accessLog }) {
    function list({ keyId = '', actor = '', ip = '', filter = 'all', q = '', page = 1, pageSize = 50 } = {}) {
        const result = customers.list({ filter, q, page, pageSize: Math.min(LIST_MAX, Math.max(1, Number(pageSize) || 50)) });
        const items = result ? result.items.map(publicApiCustomer) : [];
        accessLog.record({ via: 'api', actor, keyId, customers: items, ip });
        return result ? { items, total: result.total, page: result.page, pageSize: result.pageSize } : null;
    }

    function get(id, { keyId = '', actor = '', ip = '' } = {}) {
        const row = customers.getById(clean(id, 60));
        const item = row ? publicApiCustomer(row) : null;
        accessLog.record({ via: 'api', actor, keyId, customers: item ? [item] : [], ip });
        return item;
    }

    return { list, get };
}
