/**
 * Category tree and the additive category migration.
 * A category may name a parent. The chain stops at 3 (the category, its parent, its grandparent).
 * Handles are unique slugs, filled with the same helper products use.
 */
import { nextHandle, slugifyHandle } from './catalog.js';

/** Longest parent chain, counting the category itself. */
export const MAX_CATEGORY_DEPTH = 3;

/**
 * Why these categories cannot be stored, or null when the tree is valid.
 * A parent must exist, a category cannot sit above itself, and the chain stops at 3.
 * @param {object[]} categories
 * @returns {string|null}
 */
export function categoryTreeError(categories) {
    const byId = new Map();
    for (const row of Array.isArray(categories) ? categories : []) {
        if (!row?.id)
            continue;
        byId.set(String(row.id), row);
    }
    for (const row of byId.values()) {
        if (!row.parentId)
            continue;
        if (!byId.has(String(row.parentId)))
            return 'Parent category does not exist';
        const seen = new Set();
        let current = String(row.id);
        let depth = 0;
        while (current) {
            if (seen.has(current))
                return 'A category cannot be its own ancestor';
            seen.add(current);
            depth += 1;
            if (depth > MAX_CATEGORY_DEPTH)
                return 'A category can be at most 3 levels deep';
            const parent = byId.get(current)?.parentId;
            current = parent ? String(parent) : '';
        }
    }
    return null;
}

/**
 * Slugs already used by other categories (handles, and ids so a handle cannot shadow another id).
 * @param {object[]} categories
 * @param {string} [exceptId]
 */
export function takenCategorySlugs(categories, exceptId = '') {
    const used = new Set();
    for (const row of Array.isArray(categories) ? categories : []) {
        if (!row || String(row.id || '') === String(exceptId || ''))
            continue;
        const handle = slugifyHandle(row.handle);
        if (handle)
            used.add(handle);
        if (row.id)
            used.add(String(row.id));
    }
    return used;
}

/**
 * The next category handle. A taken slug gains -2, -3, and so on.
 * @param {unknown} text
 * @param {Set<string>} used
 */
export function categoryHandle(text, used) {
    return nextHandle(text, used);
}

function hasHandle(row) {
    return typeof row.handle === 'string' && row.handle.trim() !== '';
}

/**
 * Add parentId and handle to category rows that lack them. Rows that already have both are returned
 * as the same object. Nothing is renamed or removed, and products are not read.
 * @param {unknown} raw
 * @returns {{ changed: number, rows: unknown }}
 */
export function withCategoryFields(raw) {
    if (!Array.isArray(raw))
        return { changed: 0, rows: raw };
    const used = new Set();
    for (const row of raw) {
        if (!row || typeof row !== 'object' || Array.isArray(row))
            continue;
        if (hasHandle(row)) {
            used.add(row.handle.trim());
            const slug = slugifyHandle(row.handle);
            if (slug)
                used.add(slug);
        }
        if (row.id)
            used.add(String(row.id));
    }
    let changed = 0;
    const rows = raw.map((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row))
            return row;
        const parent = Object.prototype.hasOwnProperty.call(row, 'parentId');
        const handle = hasHandle(row);
        if (parent && handle)
            return row;
        const next = { ...row };
        if (!parent)
            next.parentId = null;
        if (!handle) {
            const reserved = new Set(used);
            if (row.id)
                reserved.delete(String(row.id));
            const slug = categoryHandle(row.name || row.id || 'category', reserved);
            next.handle = slug;
            used.add(slug);
        }
        changed += 1;
        return next;
    });
    return { changed, rows };
}
