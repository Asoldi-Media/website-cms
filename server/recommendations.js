/**
 * Related products for one product. When the product has manual picks, only those are shown. With no manual list, products
 * bought in the same paid order rank by how often that happens. Nothing else is added here:
 * the same-category list stays in the page filler, and only when the caller has no orders.
 */
import { isPublicProduct } from './catalog.js';
import { toUnifiedOrder } from './orders.js';

/**
 * An order the order module counts as a real purchase: not a test, not cancelled, not fully
 * refunded, and paid or completed. A manual sale is paid once it is read as a unified order.
 * Abandoned checkouts have no order number and are not counted.
 * @param {object} order
 */
function realPurchase(order) {
    const row = toUnifiedOrder(order);
    if (!row || typeof row !== 'object' || Array.isArray(row))
        return false;
    if (row.test || row.status === 'cancelled' || !row.number)
        return false;
    if (row.paymentStatus === 'refunded')
        return false;
    return row.paymentStatus === 'paid' || row.paymentStatus === 'partially_refunded' || row.status === 'completed';
}

function capOf(limit) {
    const n = Number(limit);
    if (!Number.isFinite(n))
        return 4;
    return Math.max(0, Math.floor(n));
}

function byNameThenId(a, b) {
    const name = String(a.name ?? '');
    const other = String(b.name ?? '');
    if (name < other)
        return -1;
    if (name > other)
        return 1;
    const id = String(a.id ?? '');
    const otherId = String(b.id ?? '');
    if (id < otherId)
        return -1;
    if (id > otherId)
        return 1;
    return 0;
}

/** Other product ids in one order that also contains `self`. Each id is counted once. */
function otherIds(order, self) {
    const ids = new Set();
    let present = false;
    const lines = Array.isArray(order?.lines) ? order.lines : [];
    for (const line of lines) {
        const id = String(line?.productId || '').trim();
        if (!id)
            continue;
        if (id === self)
            present = true;
        else
            ids.add(id);
    }
    return present ? ids : [];
}

/**
 * Related products for `product`.
 * @param {object} product
 * @param {object[]} products
 * @param {object[]} orders
 * @param {{ limit?: number, categories?: object[] }} [options]
 */
export function recommendationsForProduct(product, products, orders, { limit = 4, categories: _categories = null } = {}) {
    const cap = capOf(limit);
    const self = String(product?.id ?? '');
    const live = (Array.isArray(products) ? products : []).filter((row) => row && String(row.id) !== self && isPublicProduct(row));
    const byId = new Map(live.map((row) => [String(row.id), row]));
    const named = Array.isArray(product?.relatedIds) ? product.relatedIds : [];
    if (named.length) {
        const out = [];
        for (const id of named) {
            const row = byId.get(String(id));
            if (!row)
                continue;
            out.push(row);
            if (out.length >= cap)
                break;
        }
        return out;
    }
    const counts = new Map();
    for (const order of Array.isArray(orders) ? orders : []) {
        if (!realPurchase(order))
            continue;
        const row = toUnifiedOrder(order);
        for (const id of otherIds(row, self))
            counts.set(id, (counts.get(id) || 0) + 1);
    }
    return [...counts.entries()]
        .map(([id, count]) => ({ product: byId.get(id), count }))
        .filter((row) => row.product)
        .sort((a, b) => b.count - a.count || byNameThenId(a.product, b.product))
        .slice(0, cap)
        .map((row) => row.product);
}

/** Same function, for the template filler. */
export const forProduct = recommendationsForProduct;
