/**
 * The customer record: one row per buyer or contact in {dataPath}/cms/shop/customers.json, keyed
 * by the normalized (trimmed, lower-case) e-mail address.
 *
 *   { id, email, name, phone, address, orderIds, orderCount, totalSpentMinor, firstOrderAt,
 *     lastOrderAt, tags, note, sources: ['checkout'|'import'|'admin'|'consent'|'email'],
 *     consent: { marketing: { status: 'granted'|'withdrawn', at, source, text, textHash } | null },
 *     emailState?: { ... }   the email engine's state for the contact (patchEmail)
 *     createdAt, updatedAt }
 *
 * - upsertFromOrder adds an order (made on the first order) and emits customer.created once.
 * - consent.marketing is owned here: setMarketingConsent records a grant or a withdrawal with its
 *   evidence (the exact text and its hash, time, source); the time is always the server's.
 * - patchEmail(email, patch) is the email engine's hook: it merges `patch` into the row's
 *   `emailState` object (and makes the row when `create` is set). `email` stays the address.
 * - list() filters for the admin list: buyers, repeat (2+ orders), lapsed90 (no order in 90 days),
 *   tag:<tag>, spent-gt:<kroner>; q searches e-mail, name and phone.
 * - erase(email) removes the row (personal-data erase, server/privacy/registry.js).
 * Every change runs under a short lock shared by every process of the site
 * (state/customers.lock), so two processes never lose each other's update.
 */
import { createHash } from 'crypto';
import { join } from 'path';
import { acquireWaiting, createFileLock } from '../file-lock.js';
import { NO_EVENTS } from '../events.js';
import { newId } from './db.js';

/** An address: an apostrophe may stand in the local part (o'neil@), never in the domain. */
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;
const SOURCES = new Set(['checkout', 'import', 'admin', 'consent', 'email']);
const DAY_MS = 24 * 60 * 60 * 1000;
export const CUSTOMER_FILTERS = Object.freeze(['all', 'buyers', 'repeat', 'lapsed90']);

function clean(value, max = 200) {
    return String(value ?? '').trim().slice(0, max);
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The key of a customer row: the trimmed, lower-case address, or '' when it is not one. */
export function normalizeCustomerEmail(value) {
    const email = clean(value, 320).toLowerCase();
    return EMAIL_RE.test(email) ? email : '';
}

/** A stored row with every field present (older rows lack the newer fields). */
export function normalizeCustomerRow(row) {
    const r = isPlainObject(row) ? row : {};
    const orderIds = Array.isArray(r.orderIds) ? r.orderIds.map(String) : [];
    const marketing = isPlainObject(r.consent?.marketing) ? r.consent.marketing : null;
    return {
        ...r,
        id: clean(r.id, 60),
        email: normalizeCustomerEmail(r.email) || clean(r.email, 320).toLowerCase(),
        name: clean(r.name, 120),
        phone: clean(r.phone, 40),
        address: r.address ?? null,
        orderIds,
        orderCount: orderIds.length,
        totalSpentMinor: Number(r.totalSpentMinor) || 0,
        firstOrderAt: clean(r.firstOrderAt, 40),
        lastOrderAt: clean(r.lastOrderAt, 40),
        tags: Array.isArray(r.tags) ? r.tags.map((t) => clean(t, 40)).filter(Boolean).slice(0, 20) : [],
        note: clean(r.note, 2000),
        sources: Array.isArray(r.sources) && r.sources.length ? [...new Set(r.sources.filter((s) => SOURCES.has(s)))] : orderIds.length ? ['checkout'] : [],
        consent: { marketing },
    };
}

/** sha256 of the exact consent text, as stored with the evidence. */
export function consentTextHash(text) {
    return `sha256:${createHash('sha256').update(String(text ?? '')).digest('hex')}`;
}

/** The parsed filter: { kind, value } for all, buyers, repeat, lapsed90, tag:<t>, spent-gt:<kr>. */
export function parseCustomerFilter(raw) {
    const text = clean(raw, 80);
    if (!text || text === 'all')
        return { kind: 'all' };
    if (CUSTOMER_FILTERS.includes(text))
        return { kind: text };
    if (text.startsWith('tag:'))
        return { kind: 'tag', value: clean(text.slice(4), 40).toLowerCase() };
    if (text.startsWith('spent-gt:')) {
        const kr = Number(text.slice(9).replace(',', '.'));
        return Number.isFinite(kr) && kr >= 0 ? { kind: 'spent-gt', value: Math.round(kr * 100) } : null;
    }
    return null;
}

/** True when a row matches a parsed filter at `now`. */
export function matchesCustomerFilter(row, filter, now = Date.now()) {
    switch (filter?.kind) {
        case 'buyers':
            return row.orderCount > 0;
        case 'repeat':
            return row.orderCount >= 2;
        case 'lapsed90': {
            const last = Date.parse(row.lastOrderAt || '');
            return row.orderCount > 0 && Number.isFinite(last) && now - last >= 90 * DAY_MS;
        }
        case 'tag':
            return row.tags.some((tag) => tag.toLowerCase() === filter.value);
        case 'spent-gt':
            return row.totalSpentMinor > filter.value;
        default:
            return true;
    }
}

/**
 * Customers of one site. deps: db (server/shop/db.js), dataPath, events, clock, lockWaitMs.
 */
export function createCustomers({ db, dataPath, events: bus = NO_EVENTS, clock = () => Date.now(), lockWaitMs = 3000 } = {}) {
    const lock = createFileLock(join(String(dataPath || ''), 'cms', 'private', 'state', 'customers.lock'), { staleMs: 30_000, clock: () => Date.now() });

    /**
     * Run fn(rows) on the stored rows under the lock; fn returns { rows?, result }. When the lock
     * cannot be had within lockWaitMs nothing is read or written and an error with code 'busy' is
     * thrown (callers retry, or answer 503): a write without the lock could undo another process's
     * update.
     */
    function change(fn) {
        let held;
        try {
            held = acquireWaiting(lock, { waitMs: lockWaitMs, stepMs: 5 });
        }
        catch {
            held = false;
        }
        if (!held)
            throw Object.assign(new Error('The customer list is busy; try again.'), { code: 'busy' });
        try {
            const rows = db.list('customers').map(normalizeCustomerRow);
            const out = fn(rows);
            if (out?.rows)
                db.save('customers', out.rows);
            return out?.result;
        }
        finally {
            lock.release();
        }
    }

    function all() {
        return db.list('customers').map(normalizeCustomerRow);
    }

    function get(email) {
        const address = normalizeCustomerEmail(email);
        return address ? all().find((row) => row.email === address) || null : null;
    }

    function getById(id) {
        const key = clean(id, 60);
        return key ? all().find((row) => row.id === key) || null : null;
    }

    function blankRow(address, source, now) {
        const at = new Date(now).toISOString();
        return normalizeCustomerRow({ id: newId('cus_'), email: address, orderIds: [], totalSpentMinor: 0, firstOrderAt: '', lastOrderAt: '', tags: [], note: '', sources: [source], createdAt: at, updatedAt: at });
    }

    /**
     * Add an order to its customer (made on the first order). Returns { row, created }, or null
     * without a usable e-mail. `source` is 'checkout' (default) or 'import'.
     */
    /** Add one order to its customer row inside `rows`. Returns { row, created }, or null without a usable e-mail. */
    function applyOrder(rows, order, { source = 'checkout', orderAt: orderTime = '' } = {}, now = clock()) {
        const address = normalizeCustomerEmail(order?.customerEmail);
        if (!address)
            return null;
        const at = new Date(now).toISOString();
        let row = rows.find((c) => c.email === address);
        const created = !row;
        if (!row) {
            row = blankRow(address, source, now);
            rows.push(row);
        }
        // A historic order never replaces what a newer order or the owner already put on the row.
        const history = source === 'import';
        row.name = (history ? row.name || clean(order.customerName, 120) : clean(order.customerName, 120) || row.name);
        row.phone = (history ? row.phone || clean(order.customerPhone, 40) : clean(order.customerPhone, 40) || row.phone);
        if (order.shippingAddress?.line && !(history && row.address))
            row.address = order.shippingAddress;
        const orderAt = clean(orderTime, 40) || clean(order.createdAt, 40) || at;
        if (!row.orderIds.includes(order.id)) {
            row.orderIds.push(order.id);
            row.totalSpentMinor = (row.totalSpentMinor || 0) + (Number(order.totalMinor) || 0);
            if (!row.firstOrderAt || orderAt < row.firstOrderAt)
                row.firstOrderAt = orderAt;
            if (!row.lastOrderAt || orderAt > row.lastOrderAt)
                row.lastOrderAt = orderAt;
        }
        row.orderCount = row.orderIds.length;
        if (!row.sources.includes(source))
            row.sources.push(source);
        row.updatedAt = at;
        return { row: { ...row }, created };
    }

    function upsertFromOrder(order, options = {}) {
        if (!normalizeCustomerEmail(order?.customerEmail))
            return null;
        const result = change((rows) => ({ rows, result: applyOrder(rows, order, options) }));
        // A silent upsert (the historic orders import) makes the row without telling the automations about a new customer.
        if (result?.created && !options.silent)
            bus.emit('customer.created', { customerId: result.row.id, email: normalizeCustomerEmail(order.customerEmail) });
        return result;
    }

    /**
     * Add many historic orders in one read and one write under one lock (one pass instead of one per order).
     * Always silent. Returns [{ order, row, created }] for the orders with a usable e-mail; `created` is true on
     * the first order that made a new customer row.
     */
    function upsertManyFromOrders(orders, { source = 'import' } = {}) {
        return change((rows) => {
            const out = [];
            const known = new Set(rows.map((r) => r.email));
            for (const order of orders) {
                const address = normalizeCustomerEmail(order?.customerEmail);
                if (!address)
                    continue;
                const had = known.has(address);
                known.add(address);
                const done = applyOrder(rows, order, { source, orderAt: order.purchasedAt });
                out.push({ order, row: done.row, created: !had });
            }
            return { rows, result: out };
        });
    }

    /**
     * Record a marketing consent grant or withdrawal with its evidence. `granted` true/false; the
     * text is the exact visible text; the time is the server's. Makes the row when needed.
     * Returns the row.
     */
    function setMarketingConsent(email, { granted, source = '', text = '', ipHash = '' } = {}) {
        const address = normalizeCustomerEmail(email);
        if (!address)
            throw new Error('setMarketingConsent: a valid e-mail is needed.');
        const now = clock();
        let createdRow = null;
        const row = change((rows) => {
            let r = rows.find((c) => c.email === address);
            if (!r) {
                r = blankRow(address, 'consent', now);
                rows.push(r);
                createdRow = r;
            }
            r.consent = {
                ...r.consent,
                marketing: {
                    status: granted ? 'granted' : 'withdrawn',
                    at: new Date(now).toISOString(),
                    source: clean(source, 60),
                    text: clean(text, 1000),
                    textHash: text ? consentTextHash(text) : '',
                    ...(ipHash ? { ipHash: clean(ipHash, 80) } : {}),
                },
            };
            r.updatedAt = new Date(now).toISOString();
            return { rows, result: { ...r } };
        });
        if (createdRow)
            bus.emit('customer.created', { customerId: createdRow.id, email: address });
        return row;
    }

    /**
     * The email engine's hook: merge `patch` into the row's `emailState` object. Returns the row, or
     * null when there is no row and `create` is not set.
     */
    function patchEmail(email, patch = {}, { create = false } = {}) {
        const address = normalizeCustomerEmail(email);
        if (!address || !isPlainObject(patch))
            return null;
        const now = clock();
        let createdRow = null;
        const row = change((rows) => {
            let r = rows.find((c) => c.email === address);
            if (!r) {
                if (!create)
                    return { result: null };
                r = blankRow(address, 'email', now);
                rows.push(r);
                createdRow = r;
            }
            r.emailState = { ...(isPlainObject(r.emailState) ? r.emailState : {}), ...patch };
            r.updatedAt = new Date(now).toISOString();
            return { rows, result: { ...r } };
        });
        if (createdRow)
            bus.emit('customer.created', { customerId: createdRow.id, email: address });
        return row;
    }

    /**
     * Admin list: { items, total, page, pageSize }. A page holds at most 500 rows; `all: true`
     * returns every matching row in one page (the unpaged admin list and the owner's CSV export).
     */
    function list({ filter = 'all', q = '', page = 1, pageSize = 50, all: everyRow = false, now = clock() } = {}) {
        const parsed = parseCustomerFilter(filter);
        if (!parsed)
            return null;
        const needle = clean(q, 80).toLowerCase();
        const rows = all()
            .filter((row) => matchesCustomerFilter(row, parsed, now))
            .filter((row) => !needle || `${row.email} ${row.name} ${row.phone}`.toLowerCase().includes(needle))
            .sort((a, b) => String(b.lastOrderAt || b.updatedAt || '').localeCompare(String(a.lastOrderAt || a.updatedAt || '')));
        if (everyRow)
            return { items: rows, total: rows.length, page: 1, pageSize: rows.length };
        const size = Math.max(1, Math.min(500, Number(pageSize) || 50));
        const p = Math.max(1, Number(page) || 1);
        return { items: rows.slice((p - 1) * size, p * size), total: rows.length, page: p, pageSize: size };
    }

    /** Change the admin fields (tags, note). Returns the row or null. */
    function update(id, { tags, note } = {}) {
        return change((rows) => {
            const r = rows.find((c) => c.id === clean(id, 60));
            if (!r)
                return { result: null };
            if (note !== undefined)
                r.note = clean(note, 2000);
            if (Array.isArray(tags))
                r.tags = tags.map((t) => clean(t, 40)).filter(Boolean).slice(0, 20);
            r.updatedAt = new Date(clock()).toISOString();
            return { rows, result: { ...r } };
        });
    }

    /** Remove the row of an address. Returns 1 or 0. */
    function erase(email) {
        const address = normalizeCustomerEmail(email);
        if (!address)
            return 0;
        return change((rows) => {
            const kept = rows.filter((c) => c.email !== address);
            return kept.length === rows.length ? { result: 0 } : { rows: kept, result: rows.length - kept.length };
        });
    }

    return { all, get, getById, upsertFromOrder, upsertManyFromOrders, setMarketingConsent, patchEmail, list, update, erase };
}
