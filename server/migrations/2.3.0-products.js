/**
 * One boot migration. Products gain a handle and a status, descriptions are stored as safe HTML,
 * and a tier price that was display text becomes a number plus that text as the label.
 * The boot runner takes the backup and records the result; this function only rewrites products.json.
 */
import { assignHandles, normalizeProduct, slugifyHandle, upgradeLegacyProduct } from '../catalog.js';

/** @type {{id: string, train: string, description: string, run: Function}} */
export const migration = {
    id: '2.3.0-products-v2',
    train: '2.3.0',
    description: 'Give each product a handle and a status, store descriptions as safe HTML, and turn tier prices that were display text into a number plus the original label.',
    /**
     * Rewrite products.json when a row still needs a handle, a safe description, or a parsed tier price.
     * A second run finds nothing to change and does not write.
     * @param {{readJson: Function, writeJson: Function}} ctx
     * @returns {{changed: number, products?: number, priceLabels?: number, sanitized?: number, handles?: number}}
     */
    run(ctx) {
        const raw = ctx.readJson('products.json', null);
        if (!Array.isArray(raw))
            return { changed: 0 };
        let priceLabels = 0;
        let sanitized = 0;
        const rows = [];
        for (const row of raw) {
            const normalized = normalizeProduct(row);
            if (!normalized || !normalized.id)
                continue;
            const upgraded = upgradeLegacyProduct(normalized);
            if (upgraded !== normalized)
                priceLabels += 1;
            if (String(row?.description || row?.desc || '') !== upgraded.description)
                sanitized += 1;
            rows.push(upgraded);
        }
        const assigned = assignHandles(rows);
        const byId = new Map(raw.filter((row) => row && row.id).map((row) => [String(row.id), row]));
        const handles = assigned.filter((product) => product.handle && !slugifyHandle(byId.get(product.id)?.handle)).length;
        const same = assigned.length === raw.length && assigned.every((product, index) => JSON.stringify(product) === JSON.stringify(raw[index]));
        if (same)
            return { changed: 0, products: assigned.length, priceLabels: 0, sanitized: 0, handles: 0 };
        ctx.writeJson('products.json', assigned);
        const changed = assigned.length === raw.length
            ? assigned.filter((product, index) => JSON.stringify(product) !== JSON.stringify(raw[index])).length
            : Math.max(assigned.length, raw.length);
        return { changed, products: assigned.length, priceLabels, sanitized, handles };
    },
};
