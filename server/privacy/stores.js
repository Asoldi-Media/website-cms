/**
 * The built-in personal-data stores of the registry (server/privacy/registry.js): what each one
 * holds, how an export reads it and what an erase does. docs/personal-data.md has the same table.
 *
 *   leads            list sign-ups                           delete the rows
 *   submissions      form inbox                              delete the rows that mention the address
 *   customers        shop/customers.json                     delete the row
 *   orders           orders.json (bookkeeping)               keep the row, remove the address, mark gdprErasedAt
 *   checkouts        checkouts.json                          delete the rows
 *   shop             bookings, subscriptions, gift cards,    sign-in links, sessions, downloads and holds
 *                    reviews, discounts, the shop audit      are deleted; the other rows keep what
 *                    log, sign-in links, sessions,           bookkeeping needs, without the address,
 *                    downloads, holds                        name or phone (discount use counts move
 *                                                            to a hashed key)
 *   email            the email engine's opt-out mirror,      the opt-out moves to a hashed key (it
 *                    step rows and local outbox, and the     still blocks), rows and outbox files go,
 *                    hub's copy                              and the hub erases its copy
 *   test-archive     what a promotion to production         the rows that mention the address go;
 *                    cleared (cms/private/test-archive-*)   the file goes 30 days after it was made
 *   events           the event outbox                        the address is blanked at once
 *   backups          copies of the stores                    reached when the backup expires (30 days)
 */
import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { EVENTS_PERSONAL_DATA_STORE } from '../events.js';
import { addressMatcher } from './match.js';

export const CHECKOUT_KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const DELETE_COLLECTIONS = Object.freeze(['sessions', 'loginTokens', 'downloads', 'holds']);
const SCRUB_COLLECTIONS = Object.freeze(['bookings', 'subscriptions', 'giftcards', 'reviews', 'discounts', 'audit']);
/** Fields that name a person: blanked on a matched row of a kept store. */
const PERSON_FIELDS = new Set(['name', 'customerName', 'customerPhone', 'phone', 'recipientName', 'buyerName', 'senderName', 'note', 'message']);

function hashKey(address) {
    return `sha256:${createHash('sha256').update(address).digest('hex')}`;
}

let lastMatcher = { address: null, matcher: null };
/** The whole-address matcher of `address` (server/privacy/match.js); the last one is kept. */
function matcherFor(address) {
    if (address && typeof address === 'object' && typeof address.test === 'function')
        return address;
    if (lastMatcher.address !== address)
        lastMatcher = { address, matcher: addressMatcher(address) };
    return lastMatcher.matcher;
}

/**
 * True when any string (or key) inside `value` holds the address as a whole address
 * (case-insensitive). An erase of an@example.no never matches jan@example.no.
 */
export function mentions(value, address) {
    const match = matcherFor(address);
    if (typeof value === 'string')
        return match.test(value);
    if (Array.isArray(value))
        return value.some((item) => mentions(item, match));
    if (value && typeof value === 'object')
        return Object.entries(value).some(([key, item]) => match.test(key) || mentions(item, match));
    return false;
}

/**
 * `value` with the address removed wherever it stands as a whole address: a string equal to it
 * becomes '', a string holding it has it replaced by [slettet], an object key holding it becomes
 * its hash key. Every other address stays exactly as it was. Returns [next, changed].
 */
export function scrub(value, address) {
    const match = matcherFor(address);
    if (typeof value === 'string') {
        if (!match.test(value))
            return [value, false];
        if (match.equals(value))
            return ['', true];
        return [match.replace(value, '[slettet]'), true];
    }
    if (Array.isArray(value)) {
        let changed = false;
        const next = value.map((item) => {
            const [out, hit] = scrub(item, match);
            changed = changed || hit;
            return out;
        });
        return [next, changed];
    }
    if (value && typeof value === 'object') {
        let changed = false;
        const next = {};
        for (const [key, item] of Object.entries(value)) {
            const [out, hit] = scrub(item, match);
            const newKey = match.test(key) ? hashKey(key.toLowerCase().trim()) : key;
            changed = changed || hit || newKey !== key;
            next[newKey] = out;
        }
        return [next, changed];
    }
    return [value, false];
}

/** A matched shop audit row: the address scrubbed and the client address (or its hash) blanked. */
function scrubAuditRow(row, address) {
    const [next] = scrub(row, address);
    for (const field of ['ip', 'ipHash']) {
        if (typeof next[field] === 'string' && next[field])
            next[field] = '';
    }
    return next;
}

/** A matched row of a kept store: the address scrubbed and the person fields blanked. */
function anonymize(row, address, at) {
    const [next] = scrub(row, address);
    for (const field of PERSON_FIELDS) {
        if (typeof next[field] === 'string' && next[field])
            next[field] = '';
    }
    next.gdprErasedAt = at;
    return next;
}

/**
 * Register the built-in stores. deps: store (server/store.js), shop (server/shop/index.js), events
 * (the bus), emailEngine (server/email/index.js), clock.
 */
export function registerBuiltInStores(registry, { store, shop, events, emailEngine, clock = () => Date.now() }) {
    const iso = () => new Date(clock()).toISOString();

    registry.register({
        id: 'leads',
        owner: 'forms',
        path: 'cms/leads.json',
        fields: ['email', 'name', 'phone', 'message', 'consent evidence'],
        retention: { days: 730, action: 'delete', note: 'two years after the last activity, by the owner' },
        export: (address) => store.getAllLeads().filter((row) => mentions(row, address)),
        erase(address) {
            let removed = 0;
            for (const row of store.getAllLeads().filter((r) => mentions(r, address))) {
                if (store.deleteLead(row.id).ok)
                    removed += 1;
            }
            return { action: 'delete', removed };
        },
    });

    registry.register({
        id: 'submissions',
        owner: 'forms',
        path: 'cms/submissions.json',
        fields: ['form answers: name, e-mail, phone, message'],
        retention: { days: 730, action: 'delete', note: 'two years after the last activity, by the owner' },
        export: (address) => store.getAllSubmissions().filter((row) => mentions(row, address)),
        erase(address) {
            let removed = 0;
            for (const row of store.getAllSubmissions().filter((r) => mentions(r, address))) {
                if (store.deleteSubmission(row.id).ok)
                    removed += 1;
            }
            return { action: 'delete', removed };
        },
    });

    registry.register({
        id: 'customers',
        owner: 'shop',
        path: 'cms/shop/customers.json',
        fields: ['email', 'name', 'phone', 'address', 'order totals', 'tags', 'note', 'marketing consent'],
        retention: { days: null, action: 'delete', note: 'while the orders are kept' },
        export: (address) => shop.customers.get(address),
        erase: (address) => ({ action: 'delete', removed: shop.customers.erase(address) }),
    });

    registry.register({
        id: 'orders',
        owner: 'shop',
        path: 'cms/orders.json',
        fields: ['buyer name, e-mail, phone, address', 'order lines'],
        retention: { days: null, action: 'pseudonymize', note: 'kept for the bookkeeping period; an erase removes the address and keeps what bookkeeping needs' },
        export: (address) => store.getAllOrders().filter((row) => mentions(row, address)),
        erase(address) {
            let changed = 0;
            const at = iso();
            for (const order of store.getAllOrders().filter((row) => mentions(row, address))) {
                const [next] = scrub(order, address);
                if (store.updateOrder(order.id, { ...next, gdprErasedAt: at }).ok)
                    changed += 1;
            }
            return { action: 'pseudonymize', changed };
        },
    });

    registry.register({
        id: 'checkouts',
        owner: 'shop',
        path: 'cms/checkouts.json',
        fields: ['email', 'name', 'cart', 'reminder consent'],
        retention: { days: CHECKOUT_KEEP_DAYS, action: 'delete', note: 'finished checkouts 90 days after they started' },
        export: (address) => shop.readCheckouts().filter((row) => mentions(row, address)),
        applyRetention(now) {
            const rows = shop.readCheckouts();
            const kept = rows.filter((row) => row.status === 'pending' || !(now - Date.parse(row.createdAt || '') > CHECKOUT_KEEP_DAYS * DAY_MS));
            if (kept.length !== rows.length)
                shop.writeCheckouts(kept);
            return { action: 'delete', removed: rows.length - kept.length };
        },
        erase(address) {
            const rows = shop.readCheckouts();
            const kept = rows.filter((row) => !mentions(row, address));
            if (kept.length !== rows.length)
                shop.writeCheckouts(kept);
            return { action: 'delete', removed: rows.length - kept.length };
        },
    });

    registry.register({
        id: 'shop',
        owner: 'shop',
        path: 'cms/shop/*.json',
        fields: ['bookings, subscriptions, gift cards, reviews, discount use, sign-in links, sessions, downloads, holds, the shop audit log'],
        retention: { days: null, action: 'pseudonymize', note: 'paid items are kept for bookkeeping without the address' },
        export(address) {
            const out = {};
            for (const name of [...SCRUB_COLLECTIONS, ...DELETE_COLLECTIONS]) {
                const rows = shop.db.list(name).filter((row) => mentions(row, address));
                if (rows.length)
                    out[name] = rows;
            }
            return out;
        },
        erase(address) {
            const at = iso();
            const result = {};
            for (const name of DELETE_COLLECTIONS) {
                const rows = shop.db.list(name);
                const kept = rows.filter((row) => !mentions(row, address));
                if (kept.length !== rows.length) {
                    shop.db.save(name, kept);
                    result[name] = { action: 'delete', removed: rows.length - kept.length };
                }
            }
            for (const name of SCRUB_COLLECTIONS) {
                const rows = shop.db.list(name);
                let changed = 0;
                const next = rows.map((row) => {
                    if (!mentions(row, address))
                        return row;
                    changed += 1;
                    if (name === 'audit')
                        return scrubAuditRow(row, address);
                    return name === 'discounts' ? scrub(row, address)[0] : anonymize(row, address, at);
                });
                if (changed) {
                    shop.db.save(name, next);
                    result[name] = { action: 'pseudonymize', changed };
                }
            }
            return result;
        },
    });

    registry.register({
        id: 'email',
        owner: 'email',
        path: 'cms/email/*',
        fields: ['opt-out rows', 'mail steps (cart reminders and the like)', 'local outbox', 'the hub\'s copy (message log, opt-out record, Brevo)'],
        retention: { days: 90, action: 'delete', note: 'step rows 90 days after they close; opt-outs while the site exists (as a hash after an erase)' },
        export: (address) => emailEngine.exportEmail(address),
        applyRetention: (now) => emailEngine.applyRetention(now),
        async erase(address) {
            const result = await emailEngine.eraseEmail(address);
            if (!result.ok)
                throw Object.assign(new Error(result.code || 'email erase failed'), { code: result.code || 'email_erase_failed', partial: result.report });
            // The local copies are gone, but the hub (and Brevo) still hold the address: the erase is
            // not complete until a repeat reaches the hub.
            if (result.hubErased === false)
                throw Object.assign(new Error('the hub did not erase its copy'), { code: `hub_${result.report.hub}`, partial: result.report });
            return result.report;
        },
    });

    // What a promotion to production cleared (shop/index.js archiveTestData): kept 30 days, like a backup.
    const archiveDir = join(shop.db.dir, '..', 'private');
    const ARCHIVE_DAYS = 30;
    const archiveFiles = () => (existsSync(archiveDir) ? readdirSync(archiveDir).filter((name) => /^test-archive-.+.json$/.test(name)) : []);
    const readArchive = (name) => {
        try {
            return JSON.parse(readFileSync(join(archiveDir, name), 'utf8'));
        }
        catch {
            return null;
        }
    };
    registry.register({
        id: 'test-archive',
        owner: 'shop',
        path: 'cms/private/test-archive-*.json',
        fields: ['the test orders, bookings, customers, leads and form submissions a promotion to production cleared'],
        retention: { days: ARCHIVE_DAYS, action: 'delete', note: 'a promotion archive is kept 30 days' },
        export(address) {
            const out = {};
            for (const name of archiveFiles()) {
                const archive = readArchive(name);
                const hits = {};
                for (const [key, value] of Object.entries(archive || {})) {
                    const rows = Array.isArray(value) ? value.filter((row) => mentions(row, address)) : [];
                    if (rows.length)
                        hits[key] = rows;
                }
                if (Object.keys(hits).length)
                    out[name] = hits;
            }
            return out;
        },
        erase(address) {
            let removed = 0;
            for (const name of archiveFiles()) {
                const archive = readArchive(name);
                if (!archive)
                    continue;
                let changed = 0;
                for (const [key, value] of Object.entries(archive)) {
                    if (!Array.isArray(value))
                        continue;
                    const kept = value.filter((row) => !mentions(row, address));
                    changed += value.length - kept.length;
                    archive[key] = kept;
                }
                if (changed) {
                    writeJsonAtomic(join(archiveDir, name), archive, { mode: 0o600 });
                    removed += changed;
                }
            }
            return { action: 'delete', removed };
        },
        applyRetention(now) {
            let removed = 0;
            for (const name of archiveFiles()) {
                const made = Date.parse(readArchive(name)?.archivedAt || '') || statSync(join(archiveDir, name)).mtimeMs;
                if (now - made > ARCHIVE_DAYS * DAY_MS) {
                    rmSync(join(archiveDir, name), { force: true });
                    removed += 1;
                }
            }
            return { action: 'delete', removed };
        },
    });

    registry.register({
        ...EVENTS_PERSONAL_DATA_STORE,
        owner: 'platform',
        async erase(address) {
            const result = await events.eraseEmail(address);
            if (result?.skipped === 'locked')
                throw Object.assign(new Error('the event outbox is busy'), { code: 'events_busy' });
            return { action: 'redact', changed: Number(result?.changed) || 0 };
        },
    });
}
