/**
 * Historic orders import: sales made before the shop was on this site (an old webshop, a spreadsheet),
 * brought in so the owner's customer list and sales history are whole.
 *
 * An imported order is read-only (`source: 'import'`: no shipping, refund, cancel or edit), has its own
 * number series (H-1, H-2, ...), never uses a real order number and is left out of the VAT report. It is
 * saved without telling the automations (no order or customer event), and the customer it belongs to is
 * made or linked without any consent: importing a buyer never makes them a mailing contact.
 *
 * Re-running an import adds nothing twice: each order has an `importKey`, the same for the same order id
 * (or, without an id, the same date, buyer, total and items). Rows come as JSON (`{ orders: [...] }` or a
 * list) or as CSV text with a header row; column names are matched in English and Norwegian.
 */
import { createHash } from 'crypto';
import { parseCsv } from './shop/csv.js';
import { normalizeCurrency, parseMajor, toMinor } from './shop/money.js';

/** Most rows one import takes. */
export const IMPORT_MAX_ROWS = 5000;

const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;

const FIELD_ALIASES = Object.freeze({
    externalId: ['externalid', 'id', 'orderid', 'order', 'ordernumber', 'ordrenummer', 'ordrenr', 'ordre'],
    date: ['date', 'purchasedat', 'createdat', 'orderdate', 'dato', 'bestilt'],
    name: ['name', 'customername', 'customer', 'kunde', 'navn'],
    email: ['email', 'customeremail', 'epost', 'mail'],
    phone: ['phone', 'customerphone', 'telefon', 'tlf', 'mobil'],
    total: ['total', 'totalt', 'amount', 'sum', 'belop', 'beløp'],
    currency: ['currency', 'valuta'],
    items: ['items', 'varer', 'products', 'produkter', 'description', 'beskrivelse'],
    address: ['address', 'adresse'],
    postal: ['postal', 'zip', 'postnummer'],
    city: ['city', 'by', 'sted'],
    country: ['country', 'land'],
    note: ['note', 'merknad', 'notat'],
});

function keyOf(name) {
    return String(name || '').trim().toLowerCase().replace(/[\s_.-]+/g, '');
}

function pick(raw, field) {
    const wanted = FIELD_ALIASES[field].map(keyOf);
    for (const [key, value] of Object.entries(raw)) {
        if (wanted.includes(keyOf(key)) && value != null && String(value).trim() !== '')
            return value;
    }
    return '';
}

function clean(value, max) {
    return String(value ?? '').trim().slice(0, max);
}

/**
 * Rows from the request: a JSON list, `{ orders: [...] }`, `{ csv: '...' }` or CSV text.
 * Returns { rows } or { error }.
 */
export function parseImportInput(body) {
    let rows;
    if (typeof body === 'string') {
        if (!body.trim())
            return { error: 'Ingen rader å importere.' };
        rows = parseCsv(body);
    }
    else if (Array.isArray(body)) {
        rows = body;
    }
    else if (body && typeof body === 'object') {
        if (Array.isArray(body.orders))
            rows = body.orders;
        else if (typeof body.csv === 'string')
            rows = parseCsv(body.csv);
    }
    if (!Array.isArray(rows) || !rows.length)
        return { error: 'Ingen rader å importere.' };
    if (rows.length > IMPORT_MAX_ROWS)
        return { error: `Importer høyst ${IMPORT_MAX_ROWS} ordrer om gangen.` };
    return { rows: rows.map((row) => (row && typeof row === 'object' && !Array.isArray(row) ? row : {})) };
}

/** The same key for the same historic order: its id when it has one, else date, buyer, total and items. */
export function importKeyFor({ externalId, purchasedAt, email, name, totalMinor, items }) {
    const basis = externalId
        ? `id|${externalId.toLowerCase()}`
        : `row|${purchasedAt.slice(0, 19)}|${email.toLowerCase()}|${name.toLowerCase()}|${totalMinor}|${items.toLowerCase()}`;
    return `imp_${createHash('sha256').update(basis).digest('hex').slice(0, 24)}`;
}

/**
 * A date as milliseconds, or NaN. Day first for 14.03.2025 and 14.3.2025 (an nb-NO spreadsheet), with an optional
 * time; ISO dates and text months go through Date.parse. Other numeric forms (03/04/2025) are refused: they read
 * two ways and a wrong date cannot be corrected afterwards.
 */
export function parseImportDate(text) {
    const value = String(text ?? '').trim();
    const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
    if (dotted) {
        const [day, month, year, hour, minute, second] = dotted.slice(1).map((part) => (part === undefined ? 0 : Number(part)));
        const ms = Date.UTC(year, month - 1, day, hour, minute, second);
        const back = new Date(ms);
        const ok = back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day && hour < 24 && minute < 60 && second < 60;
        return ok ? ms : NaN;
    }
    if (/^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}(?!\d)/.test(value) && !/^\d{4}-\d{2}-\d{2}/.test(value))
        return NaN;
    return Date.parse(value);
}

/** "1.234,50" (dot for thousands, comma for decimals) as "1234.50"; other forms are left to parseMajor. */
function dotThousandsToPlain(value) {
    if (typeof value !== 'string')
        return value;
    const compact = value.replace(/\s/g, '').replace(/^kr\.?/i, '').replace(/kr\.?$/i, '');
    return /^-?\d{1,3}(\.\d{3})+,\d+$/.test(compact) ? compact.replace(/\./g, '').replace(',', '.') : value;
}

/** One input row as the order fields to store, or { error }. `currency` is the shop's default. */
export function importRowToOrder(raw, { currency = 'nok' } = {}) {
    const dateText = clean(pick(raw, 'date'), 40);
    const ms = parseImportDate(dateText);
    if (!dateText || !Number.isFinite(ms))
        return { error: 'Datoen mangler eller kan ikke leses.' };
    if (ms > Date.now() + 86_400_000)
        return { error: 'Datoen ligger frem i tid.' };
    const cur = normalizeCurrency(pick(raw, 'currency'), normalizeCurrency(currency));
    const total = parseMajor(dotThousandsToPlain(pick(raw, 'total')));
    if (total == null || total < 0)
        return { error: 'Beløpet mangler eller er ugyldig.' };
    const totalMinor = toMinor(total, cur);
    const name = clean(pick(raw, 'name'), 120);
    const email = clean(pick(raw, 'email'), 160).toLowerCase();
    if (!name && !email)
        return { error: 'Navn eller e-post mangler.' };
    if (email && !EMAIL_RE.test(email))
        return { error: 'E-postadressen er ugyldig.' };
    const purchasedAt = new Date(ms).toISOString();
    const externalId = clean(pick(raw, 'externalId'), 80);
    const itemLines = Array.isArray(raw.lines)
        ? raw.lines
            .filter((l) => l && typeof l === 'object')
            .slice(0, 50)
            .map((l) => ({ name: clean(l.name, 200), quantity: Math.max(1, Math.floor(Number(l.quantity)) || 1), totalMinor: toMinor(l.total ?? 0, cur) ?? 0 }))
            .filter((l) => l.name)
        : [];
    const items = itemLines.length ? itemLines.map((l) => `${l.quantity}x ${l.name}`).join('; ') : clean(pick(raw, 'items'), 400);
    const lines = (itemLines.length ? itemLines : [{ name: items || 'Historisk bestilling', quantity: 1, totalMinor }]).map((l, i) => ({
        key: `import-${i + 1}`,
        productId: '',
        variantId: 'default',
        name: l.name,
        kind: 'physical',
        quantity: l.quantity,
        unitGrossMinor: Math.round(l.totalMinor / l.quantity),
        lineTotalMinor: l.totalMinor,
        fulfilledQty: l.quantity,
    }));
    const country = clean(pick(raw, 'country'), 2).toUpperCase();
    return {
        order: {
            source: 'import',
            externalId,
            importKey: importKeyFor({ externalId, purchasedAt, email, name, totalMinor, items }),
            purchasedAt,
            customerName: name,
            customerEmail: email,
            customerPhone: clean(pick(raw, 'phone'), 40),
            productName: (items || 'Historisk bestilling').slice(0, 200),
            amount: total,
            currency: cur.toUpperCase(),
            subtotalMinor: totalMinor,
            totalMinor,
            amountPaidMinor: totalMinor,
            lines,
            quantity: lines.reduce((s, l) => s + l.quantity, 0),
            shippingAddress: { line: clean(pick(raw, 'address'), 200), postal: clean(pick(raw, 'postal'), 20), city: clean(pick(raw, 'city'), 80), country },
            country,
            customNote: clean(pick(raw, 'note'), 500),
            status: 'completed',
            paymentStatus: 'paid',
            consent: false,
            test: false,
            fulfillment: { status: 'fulfilled', shipments: [] },
            events: [{ at: new Date().toISOString(), type: 'imported', text: 'Importert fra tidligere salg.' }],
        },
    };
}

/**
 * Import historic orders. `shop` is the shop service (server/shop/index.js). With `dryRun` nothing is written.
 * Returns { dryRun, imported, duplicates, invalid: [{ row, message }], totalMinor, customersCreated, customersLinked }.
 */
export function importOrders(shop, rows, { dryRun = false } = {}) {
    const { store } = shop;
    const currency = shop.db.getSettings().currency;
    const known = new Set(store.getAllOrders().map((o) => o.importKey).filter(Boolean));
    const invalid = [];
    const fresh = [];
    let duplicates = 0;
    rows.forEach((raw, index) => {
        const parsed = importRowToOrder(raw, { currency });
        if (parsed.error) {
            invalid.push({ row: index + 1, message: parsed.error });
            return;
        }
        if (known.has(parsed.order.importKey)) {
            duplicates += 1;
            return;
        }
        known.add(parsed.order.importKey);
        fresh.push({ input: parsed.order, row: index + 1 });
    });
    const result = {
        dryRun: Boolean(dryRun),
        imported: fresh.length,
        duplicates,
        invalid,
        totalMinor: fresh.reduce((sum, f) => sum + f.input.totalMinor, 0),
        customersCreated: 0,
        customersLinked: 0,
    };
    if (dryRun) {
        const buyers = new Set(fresh.map((f) => f.input.customerEmail).filter(Boolean));
        for (const email of buyers) {
            if (shop.customers.get(email))
                result.customersLinked += 1;
            else
                result.customersCreated += 1;
        }
        return result;
    }
    if (!fresh.length)
        return result;
    // One counters write for the whole block (a refused row, which the checks above make rare, only skips a number).
    let nextNumber = shop.db.reserveNumbers('import', fresh.length, 1);
    const made = store.createOrders(fresh.map((f) => f.input), { assignNumber: () => `H-${nextNumber++}` });
    for (const rejected of made.rejected)
        invalid.push({ row: fresh[rejected.index].row, message: rejected.error });
    result.imported = made.orders.length;
    result.totalMinor = made.orders.reduce((sum, o) => sum + o.totalMinor, 0);
    // Customers are counted once each: made by this import, or already there and now linked to more orders.
    // One read and one write of the customer list for the whole import, retried when the list is busy.
    const madeNow = new Set();
    const linked = new Set();
    let done = null;
    for (let attempt = 0; attempt < 3 && !done; attempt += 1) {
        try {
            done = shop.customers.upsertManyFromOrders(made.orders, { source: 'import' });
        }
        catch (error) {
            if (error?.code !== 'busy')
                throw error;
        }
    }
    if (!done)
        result.customersBusy = true;
    for (const customer of done || []) {
        if (customer.created)
            madeNow.add(customer.row.id);
        else if (!madeNow.has(customer.row.id))
            linked.add(customer.row.id);
    }
    result.customersCreated = madeNow.size;
    result.customersLinked = linked.size;
    return result;
}
