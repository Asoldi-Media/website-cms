/**
 * 2.3.0 migration: give each manual order (a sale the owner logged by hand) its M-number.
 *
 * A manual order has no lines and no number. The migration numbers them M-1, M-2, ... in the order they were
 * created and moves the `manual` counter in cms/shop/counters.json past the last one, so the next manual order
 * continues the series. It also marks them `source: 'manual'`. Shop orders, imported orders, test orders and
 * orders that already have a number are left alone, and running it again changes nothing: a row that has its
 * number is skipped, and the counter is never moved back.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';

function readJson(path, fallback) {
    try {
        return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
    }
    catch {
        return fallback;
    }
}

function isManualRow(row) {
    return Boolean(row) && typeof row === 'object' && !row.test && !String(row.number || '').trim() && !row.source && !(Array.isArray(row.lines) && row.lines.length);
}

/** Number the manual orders of one site. Returns { changed, first, last }. */
export function numberManualOrders(dataPath) {
    const ordersPath = join(String(dataPath || ''), 'cms', 'orders.json');
    const countersPath = join(String(dataPath || ''), 'cms', 'shop', 'counters.json');
    const rows = readJson(ordersPath, null);
    if (!Array.isArray(rows))
        return { changed: 0, first: null, last: null };
    const counters = readJson(countersPath, {}) || {};
    let last = Math.max(Number(counters.manual) || 0, ...rows.map((row) => Number(/^M-(\d+)$/.exec(String(row?.number || ''))?.[1]) || 0));
    const pending = rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => isManualRow(row))
        .sort((a, b) => String(a.row.createdAt || a.row.purchasedAt || '').localeCompare(String(b.row.createdAt || b.row.purchasedAt || '')) || a.index - b.index);
    let first = null;
    for (const { row } of pending) {
        last += 1;
        first = first ?? last;
        row.number = `M-${last}`;
        row.source = 'manual';
    }
    if (pending.length)
        writeJsonAtomic(ordersPath, rows);
    // The counter follows the orders (also after a run that stopped between the two writes).
    if (pending.length || (Number(counters.manual) || 0) < last)
        writeJsonAtomic(countersPath, { ...counters, manual: last });
    return { changed: pending.length, first, last: pending.length ? last : null };
}
