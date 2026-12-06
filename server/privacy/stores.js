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
 *   analytics-events visit statistics, one file per day      the address is replaced in the rows that hold it
 *   blog-queue-tombstones pulled item ids (no address)      deleted a year after the pull
 *
 * Retention (the daily job; report or delete per server/privacy/settings.js): each store with a rule
 * has retentionCandidates(now) and an applyRetention(now) that removes exactly those rows.
 *   leads            730 days after the last activity, unless the address is a live subscriber
 *   submissions      730 days after they came in
 *   customers        a sign-up never confirmed: 30 days after its last confirmation mail; a contact
 *                    without orders, consent or an opt-out: 730 days after its last change
 *   checkouts        finished checkouts 90 days after they started
 *   email            step rows and finished campaigns 90 days after they closed; rows without an address 30 days
 *   test-archive     30 days after it was made
 *   analytics-events 26 months after the day of the visit, whole day files
 */
import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import { ANALYTICS_KEEP_MONTHS } from '../analytics-events.js';
import { writeJsonAtomic } from '../atomic-write.js';
import { UNCONFIRMED_KEEP_MS, eligibility } from '../email/email-state.js';
import { EVENTS_PERSONAL_DATA_STORE } from '../events.js';
import { addressMatcher, urlAddressMatcher } from './match.js';
import { registerBlogPullTombstones } from './registry.js';

export const CHECKOUT_KEEP_DAYS = 90;
/** Leads, form answers and contacts without orders are kept this long after their last activity. */
export const RECORD_KEEP_DAYS = 730;
const DAY_MS = 24 * 60 * 60 * 1000;

function latest(...values) {
    let best = NaN;
    for (const value of values) {
        const ms = Date.parse(value || '');
        if (Number.isFinite(ms) && !(ms <= best))
            best = ms;
    }
    return best;
}

/** True when a lead is past its keep time: 730 days after its last activity, unless `live` (a subscriber still eligible). */
export function leadExpired(row, now, { live = false } = {}) {
    if (live)
        return false;
    const last = latest(row?.updatedAt, row?.signupAt, row?.marketingAcceptAt, row?.termsAcceptedAt, row?.createdAt);
    return Number.isFinite(last) && now - last > RECORD_KEEP_DAYS * DAY_MS;
}

/** True when a checkout row is past its keep time: finished (not pending) and started more than 90 days ago. */
export function checkoutExpired(row, now) {
    return row?.status !== 'pending' && now - Date.parse(row?.createdAt || '') > CHECKOUT_KEEP_DAYS * DAY_MS;
}

/** True when a form answer is past its keep time (730 days after it came in). */
export function submissionExpired(row, now) {
    const at = Date.parse(row?.createdAt || '');
    return Number.isFinite(at) && now - at > RECORD_KEEP_DAYS * DAY_MS;
}

/**
 * True when a sign-up never confirmed (no orders kept, no opt-out) and its last confirmation mail
 * is more than 30 days old. The same rule removes the contact and its newsletter lead.
 */
export function unconfirmedExpired(row, now, { orderIds = new Set() } = {}) {
    const state = row?.emailState && typeof row.emailState === 'object' ? row.emailState : {};
    if (state.suppression)
        return false;
    const ids = Array.isArray(row?.orderIds) ? row.orderIds : [];
    if (ids.some((id) => orderIds.has(String(id))))
        return false;
    const doi = state.doubleOptIn && typeof state.doubleOptIn === 'object' ? state.doubleOptIn : null;
    if (ids.length || !doi?.required || doi.confirmedAt || eligibility(row) !== 'pending_doi')
        return false;
    const last = latest(doi.sentAt, row.createdAt);
    return Number.isFinite(last) && now - last > UNCONFIRMED_KEEP_MS;
}

/**
 * True when a customer row is past its keep time: a sign-up that never confirmed (no orders, no
 * opt-out) 30 days after its last confirmation mail, or a contact with no order left, no eligible
 * consent and no opt-out 730 days after its last change. `orderIds` holds the ids of the orders kept.
 */
export function customerExpired(row, now, { orderIds = new Set() } = {}) {
    if (unconfirmedExpired(row, now, { orderIds }))
        return true;
    const state = row?.emailState && typeof row.emailState === 'object' ? row.emailState : {};
    if (state.suppression)
        return false;
    const ids = Array.isArray(row?.orderIds) ? row.orderIds : [];
    if (ids.some((id) => orderIds.has(String(id))))
        return false;
    if (eligibility(row) === 'eligible')
        return false;
    const last = latest(row?.updatedAt, row?.createdAt, row?.lastOrderAt);
    return Number.isFinite(last) && now - last > RECORD_KEEP_DAYS * DAY_MS;
}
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
 * (the bus), emailEngine (server/email/index.js), analyticsEvents (server/analytics-events.js), clock.
 */
export function registerBuiltInStores(registry, { store, shop, events, emailEngine, analyticsEvents, clock = () => Date.now() }) {
    const iso = () => new Date(clock()).toISOString();
    const lower = (value) => String(value ?? '').trim().toLowerCase();

    /** Addresses that are live subscribers now (an eligible contact): their list rows are kept. */
    function liveSubscribers() {
        return new Set(shop.customers.all().filter((row) => eligibility(row) === 'eligible').map((row) => row.email));
    }
    const expiredLeads = (now) => {
        const live = liveSubscribers();
        const orderIds = new Set(store.getAllOrders().map((order) => String(order.id)));
        const unconfirmed = new Set(shop.customers.all().filter((row) => unconfirmedExpired(row, now, { orderIds })).map((row) => lower(row.email)));
        return store.getAllLeads().filter((row) => unconfirmed.has(lower(row.email)) || leadExpired(row, now, { live: live.has(lower(row.email)) }));
    };
    const expiredSubmissions = (now) => store.getAllSubmissions().filter((row) => submissionExpired(row, now));
    const expiredCustomers = (now) => {
        const orderIds = new Set(store.getAllOrders().map((order) => String(order.id)));
        return shop.customers.all().filter((row) => customerExpired(row, now, { orderIds }));
    };
    const submissionEmail = (row) => lower(row?.email);

    registry.register({
        id: 'leads',
        owner: 'forms',
        path: 'cms/leads.json',
        fields: ['email', 'name', 'phone', 'message', 'consent evidence'],
        retention: { days: RECORD_KEEP_DAYS, action: 'delete', note: 'two years after the last activity; a live subscriber is kept' },
        export: (address) => store.getAllLeads().filter((row) => mentions(row, address)),
        retentionCandidates: (now) => expiredLeads(now).map((row) => ({ ref: String(row.id), email: lower(row.email) })),
        applyRetention(now) {
            let removed = 0;
            for (const row of expiredLeads(now)) {
                if (store.deleteLead(row.id).ok)
                    removed += 1;
            }
            return { action: 'delete', removed };
        },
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
        retention: { days: RECORD_KEEP_DAYS, action: 'delete', note: 'two years after they came in' },
        export: (address) => store.getAllSubmissions().filter((row) => mentions(row, address)),
        retentionCandidates: (now) => expiredSubmissions(now).map((row) => ({ ref: String(row.id), email: submissionEmail(row) })),
        applyRetention(now) {
            let removed = 0;
            for (const row of expiredSubmissions(now)) {
                if (store.deleteSubmission(row.id).ok)
                    removed += 1;
            }
            return { action: 'delete', removed };
        },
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
        retention: { days: RECORD_KEEP_DAYS, action: 'delete', note: 'while the orders are kept; a sign-up never confirmed 30 days after the last confirmation mail; a contact without orders, consent or opt-out two years after its last change' },
        export: (address) => shop.customers.get(address),
        erase: (address) => ({ action: 'delete', removed: shop.customers.erase(address) }),
        retentionCandidates: (now) => expiredCustomers(now).map((row) => ({ ref: String(row.id), email: lower(row.email) })),
        applyRetention(now) {
            let removed = 0;
            for (const row of expiredCustomers(now))
                removed += Number(shop.customers.erase(row.email)) || 0;
            return { action: 'delete', removed };
        },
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
        retentionCandidates: (now) => shop.readCheckouts().filter((row) => checkoutExpired(row, now)).map((row) => ({ ref: String(row.ref || ''), email: lower(row.email) })),
        applyRetention(now) {
            const rows = shop.readCheckouts();
            const kept = rows.filter((row) => !checkoutExpired(row, now));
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
        fields: ['opt-out rows', 'mail steps (cart reminders and the like)', 'campaign rows', 'local outbox', 'the hub\'s copy (message log, opt-out record, Brevo)'],
        retention: { days: 90, action: 'delete', note: 'step rows and finished campaigns 90 days after they close, rows without an address 30 days; opt-outs while the site exists (as a hash after an erase)' },
        export: (address) => emailEngine.exportEmail(address),
        retentionCandidates: (now) => emailEngine.retentionCandidates(now),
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
    const expiredArchives = (now) => archiveFiles().filter((name) => {
        const made = Date.parse(readArchive(name)?.archivedAt || '') || statSync(join(archiveDir, name)).mtimeMs;
        return now - made > ARCHIVE_DAYS * DAY_MS;
    });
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
        retentionCandidates: (now) => expiredArchives(now).map((name) => ({ ref: name, email: '' })),
        applyRetention(now) {
            let removed = 0;
            for (const name of expiredArchives(now)) {
                rmSync(join(archiveDir, name), { force: true });
                removed += 1;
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

    // Visit statistics, one file per UTC day. A page address can hold what a visitor typed, as
    // written (an@example.no) or percent-encoded (an%40example.no, also encoded twice). It counts
    // only as a whole address after the neighbours are decoded. The store asks for a copy of the
    // expired day files before the first time they are removed, even when the site has already
    // deleted other stores.
    if (analyticsEvents) {
        registry.register({
            id: 'analytics-events',
            owner: 'analytics',
            path: 'cms/analytics-events/*.jsonl',
            fields: ['daily visitor and session keys (made on the server, new every day)', 'device class', 'page path with its query string', 'link target', 'referrer', 'host'],
            retention: { days: null, months: ANALYTICS_KEEP_MONTHS, action: 'delete', note: '26 months after the day of the visit; whole day files' },
            backupBeforeFirstDeletion: true,
            retentionCandidates: (now) => analyticsEvents.expiredDays(now).map((day) => ({ ref: day, email: '' })),
            applyRetention(now) {
                return { action: 'delete', removed: analyticsEvents.removeDays(analyticsEvents.expiredDays(now)) };
            },
            export(address) {
                const match = urlAddressMatcher(address);
                const out = [];
                for (const day of analyticsEvents.days()) {
                    const text = analyticsEvents.dayText(day);
                    if (!match.loose(text))
                        continue;
                    for (const line of text.split('\n')) {
                        if (!line.trim() || !match.loose(line))
                            continue;
                        let row;
                        try {
                            row = JSON.parse(line);
                        }
                        catch {
                            continue;
                        }
                        if (mentions(row, match))
                            out.push(row);
                    }
                }
                return out;
            },
            erase(address) {
                let changed = 0;
                const match = urlAddressMatcher(address);
                for (const day of analyticsEvents.days()) {
                    const text = analyticsEvents.dayText(day);
                    if (!match.loose(text))
                        continue;
                    let fileChanged = 0;
                    const next = text.split('\n').map((line) => {
                        if (!line || !match.loose(line))
                            return line;
                        let row;
                        try {
                            row = JSON.parse(line);
                        }
                        catch {
                            return line;
                        }
                        const [out, hit] = scrub(row, match);
                        if (!hit)
                            return line;
                        fileChanged += 1;
                        return JSON.stringify(out);
                    });
                    if (!fileChanged)
                        continue;
                    analyticsEvents.writeDayText(day, next.join('\n'));
                    changed += fileChanged;
                }
                return { action: 'redact', changed };
            },
        });
    }
    registerBlogPullTombstones(registry, store);
}
