/**
 * Re-seed a catalog without wiping client work.
 *
 * The first-boot seed writes products only when the file is empty, then stops.
 * A later re-seed may add rows the client never had and refresh rows the client
 * never changed. It leaves a row the client edited, reordered or sold, and it
 * does not bring back a row the client deleted.
 *
 * normalizeProduct drops unknown fields, so provenance cannot live on the product.
 * The record of what was seeded is cms/catalog-seed.json.
 *
 * No other server module calls this file. A site that never re-seeds is unchanged.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './atomic-write.js';
import { backupDataDir } from './backup.js';
import { assignHandles, normalizeCategory, normalizeProduct, upgradeLegacyProduct } from './catalog.js';

const STATE_NAME = 'catalog-seed.json';
const PRODUCTS_NAME = 'products.json';
const CATEGORIES_NAME = 'categories.json';
/** Fields that are not the row's content: a touch of these is not an edit. */
const HASH_SKIP = new Set(['updatedAt', 'createdAt', 'sortOrder', 'priceLog']);

/**
 * Empty provenance. A missing or unreadable sidecar means the same thing:
 * every product already on disk is treated as the client's.
 * @returns {{version: number, source: string, seededAt: string, confirmedAt: string, rows: object, removed: string[]}}
 */
function emptyState() {
    return { version: 1, source: '', seededAt: '', confirmedAt: '', rows: {}, seeded: [], removed: [] };
}

function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return emptyState();
    const rows = raw.rows && typeof raw.rows === 'object' && !Array.isArray(raw.rows) ? raw.rows : {};
    const removed = [];
    if (Array.isArray(raw.removed)) {
        for (const id of raw.removed) {
            const text = String(id || '').trim();
            if (text)
                removed.push(text);
        }
    }
    const seeded = [];
    if (Array.isArray(raw.seeded)) {
        for (const id of raw.seeded) {
            const text = String(id || '').trim();
            if (text)
                seeded.push(text);
        }
    }
    return {
        version: 1,
        source: typeof raw.source === 'string' ? raw.source : '',
        seededAt: typeof raw.seededAt === 'string' ? raw.seededAt : '',
        confirmedAt: typeof raw.confirmedAt === 'string' ? raw.confirmedAt : '',
        rows,
        seeded,
        removed,
    };
}

function readJson(file, fallback) {
    if (!existsSync(file))
        return fallback;
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    }
    catch {
        return fallback;
    }
}

function cmsFile(dataPath, name) {
    return join(String(dataPath || ''), 'cms', name);
}

function indexById(rows) {
    const map = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
        const id = String(row?.id || '').trim();
        if (!id || map.has(id))
            continue;
        map.set(id, row);
    }
    return map;
}

function sortOrderOf(value) {
    const row = value && typeof value === 'object' ? value : {};
    const number = Number(row.sortOrder);
    return Number.isFinite(number) ? number : 0;
}

function canonicalize(value) {
    if (Array.isArray(value))
        return value.map((item) => canonicalize(item));
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) {
            const next = canonicalize(value[key]);
            if (next !== undefined)
                out[key] = next;
        }
        return out;
    }
    if (typeof value === 'number' && !Number.isFinite(value))
        return null;
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'undefined')
        return undefined;
    return value;
}

function orderedIdsFrom(orders) {
    const ids = new Set();
    for (const order of Array.isArray(orders) ? orders : []) {
        const legacy = String(order?.productId || '').trim();
        if (legacy)
            ids.add(legacy);
        for (const line of Array.isArray(order?.lines) ? order.lines : []) {
            const id = String(line?.productId || '').trim();
            if (id)
                ids.add(id);
        }
    }
    return ids;
}

function asIdSet(value) {
    const ids = new Set();
    const list = value instanceof Set ? value : (Array.isArray(value) ? value : []);
    for (const id of list) {
        const text = String(id || '').trim();
        if (text)
            ids.add(text);
    }
    return ids;
}

function sourceOf(catalog) {
    return typeof catalog?.source === 'string' ? catalog.source : '';
}

function confirmedAtOf(catalog) {
    return typeof catalog?.confirmedAt === 'string' ? catalog.confirmedAt : '';
}

/**
 * html rows are usable only after a person has confirmed them: a confirmedAt and the signed
 * record's catalogHash (written by the Maker, which also checks that the hash still matches the
 * content before it hands the catalog over; the CMS has no copy of that hash function).
 */
function htmlIsConfirmed(catalog) {
    const confirmedAt = confirmedAtOf(catalog);
    const hash = catalog?.confirmation && typeof catalog.confirmation === 'object' ? catalog.confirmation.catalogHash : '';
    return confirmedAt.trim() !== '' && typeof hash === 'string' && hash.trim() !== '';
}

function categoriesToAdd(current, seedCategories) {
    const have = new Set();
    for (const row of current) {
        const id = String(row?.id || '').trim();
        if (id)
            have.add(id);
    }
    const added = [];
    for (const row of seedCategories) {
        const id = String(row?.id || '').trim();
        if (!id || have.has(id))
            continue;
        have.add(id);
        added.push(row);
    }
    return added;
}

/**
 * The real file operations, in the order a re-seed must use them.
 * A test can replace any of them and record the calls.
 * @returns {{backup: Function, writeProducts: Function, writeCategories: Function, writeState: Function}}
 */
function realIo() {
    return {
        backup({ dataPath, now }) {
            return backupDataDir(dataPath, 'catalog-reseed', { now });
        },
        writeProducts({ dataPath, products }) {
            writeJsonAtomic(cmsFile(dataPath, PRODUCTS_NAME), products);
        },
        writeCategories({ dataPath, categories }) {
            writeJsonAtomic(cmsFile(dataPath, CATEGORIES_NAME), categories);
        },
        writeState({ dataPath, state }) {
            writeJsonAtomic(cmsFile(dataPath, STATE_NAME), state);
        },
    };
}

/**
 * Flatten a seed catalog the same way the first-boot seed does.
 * Missing ids become seed-1, seed-2, ... in that same walk: categories
 * (and their products or items), then top-level products, then catalogs[].categories.
 * upgradeLegacyProduct is exported, so tier prices take that path too.
 * The store writes the rows through normalizeProduct once more; this does the same,
 * so a hash lines up with the file the first boot left behind.
 * @param {object} catalog
 * @returns {{products: object[], categories: object[]}}
 */
export function seedRowsOf(catalog) {
    const source = catalog && typeof catalog === 'object' ? catalog : {};
    const products = Array.isArray(source.products) ? source.products : [];
    const categories = Array.isArray(source.categories) ? source.categories : [];
    const catalogs = Array.isArray(source.catalogs) ? source.catalogs : [];
    let seedN = 0;
    const rowId = (row) => {
        const id = String(row?.id || '').trim();
        if (id)
            return id;
        seedN += 1;
        return `seed-${seedN}`;
    };
    const catRows = [];
    const prodRows = [];
    const addCategory = (row, layout) => {
        if (!row || typeof row !== 'object')
            return;
        const id = rowId(row);
        const nested = Array.isArray(row.products) ? row.products : (Array.isArray(row.items) ? row.items : null);
        catRows.push(normalizeCategory({ ...row, id, name: row.name || row.categoryName }));
        for (const item of nested || []) {
            if (!item || typeof item !== 'object')
                continue;
            prodRows.push({
                ...item,
                id: rowId(item),
                categoryId: item.categoryId || id,
                productType: item.productType || item.layout || layout || '',
            });
        }
    };
    for (const row of categories)
        addCategory(row);
    for (const row of products) {
        if (row && typeof row === 'object')
            prodRows.push({ ...row, id: rowId(row) });
    }
    for (const group of catalogs) {
        for (const row of Array.isArray(group?.categories) ? group.categories : [])
            addCategory(row, group?.layout || '');
    }
    const prepared = assignHandles(prodRows
        .map((row) => upgradeLegacyProduct(normalizeProduct(row)))
        .filter((row) => row && row.id && String(row.name || '').trim()));
    return {
        products: prepared.map((row) => normalizeProduct(row)).filter(Boolean),
        categories: catRows
            .filter((row) => row && row.id)
            .map((row) => normalizeCategory(row))
            .filter((row) => row && row.id),
    };
}

/**
 * Stable sha256 hex of a product's content. Key order does not matter.
 * updatedAt, createdAt, sortOrder and priceLog are left out, so a reorder
 * or a fresh timestamp is not an edit.
 * @param {object} product
 * @returns {string}
 */
export function rowHash(product) {
    const source = product && typeof product === 'object' ? product : {};
    const content = {};
    for (const key of Object.keys(source).sort()) {
        if (HASH_SKIP.has(key))
            continue;
        const next = canonicalize(source[key]);
        if (next !== undefined)
            content[key] = next;
    }
    return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/**
 * Decide what a re-seed may change. Pure: it does not read or write files.
 * Never returns a delete. Rows that are not in the seed are left out of the plan.
 * @param {{current?: object[], seed?: object[]|{products?: object[]}, state?: object, orderedProductIds?: Iterable<string>}} input
 * @returns {{add: object[], update: object[], keep: {id: string, reason: string}[]}}
 */
export function planReseed({ current, seed, state, orderedProductIds } = {}) {
    const seedRows = Array.isArray(seed) ? seed : (Array.isArray(seed?.products) ? seed.products : []);
    const currentById = indexById(current);
    const known = normalizeState(state);
    // A row the seed once wrote (recorded in rows or seeded) that is gone from the file was deleted by the client.
    const removed = new Set([...known.removed, ...known.seeded, ...Object.keys(known.rows)]);
    const ordered = asIdSet(orderedProductIds);
    const add = [];
    const update = [];
    const keep = [];
    const seen = new Set();
    for (const seedRow of seedRows) {
        const id = String(seedRow?.id || '').trim();
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        const row = currentById.get(id);
        if (!row) {
            if (removed.has(id))
                keep.push({ id, reason: 'client-deleted' });
            else
                add.push({ ...seedRow, id });
            continue;
        }
        if (ordered.has(id)) {
            keep.push({ id, reason: 'order-reference' });
            continue;
        }
        const entry = known.rows[id];
        const entryOk = entry && typeof entry === 'object' && !Array.isArray(entry);
        if (!entryOk || entry.hash !== rowHash(row)) {
            keep.push({ id, reason: 'client-edited' });
            continue;
        }
        if (sortOrderOf(row) !== sortOrderOf(entry)) {
            keep.push({ id, reason: 'reordered' });
            continue;
        }
        if (rowHash(seedRow) !== rowHash(row)) {
            update.push({
                ...seedRow,
                id,
                sortOrder: row.sortOrder,
                createdAt: row.createdAt,
            });
        }
    }
    return { add, update, keep };
}

/**
 * Apply a re-seed. Backup first, then products, then new categories only, then provenance.
 * An empty plan writes nothing: no backup and no file is touched.
 * `io` defaults to the real backup and atomic writes. Pass replacements to record call order.
 * @param {{dataPath: string, store: {getAllOrders: Function}, catalog: object, now?: Date|string|number, io?: object}} input
 * @returns {{reseeded: boolean, reason?: string, added?: number, updated?: number, kept?: {id: string, reason: string}[], backupId?: string}}
 */
export function reseedCatalog({ dataPath, store, catalog, now = new Date(), io } = {}) {
    if (!catalog || typeof catalog !== 'object')
        return { reseeded: false, reason: 'no-seed' };
    const flat = seedRowsOf(catalog);
    if (!flat.products.length)
        return { reseeded: false, reason: 'no-seed' };
    if (catalog.source === 'html' && !htmlIsConfirmed(catalog))
        return { reseeded: false, reason: 'unconfirmed' };
    const at = now instanceof Date ? now : new Date(now);
    const productsFile = cmsFile(dataPath, PRODUCTS_NAME);
    const currentProducts = readJson(productsFile, []);
    const current = Array.isArray(currentProducts) ? currentProducts : [];
    const saved = normalizeState(readJson(cmsFile(dataPath, STATE_NAME), null));
    const orders = store.getAllOrders();
    const plan = planReseed({
        current,
        seed: flat.products,
        state: saved,
        orderedProductIds: orderedIdsFrom(orders),
    });
    if (!plan.add.length && !plan.update.length)
        return { reseeded: false, reason: 'nothing-to-do', kept: plan.keep };
    const ops = realIo();
    const backup = io?.backup || ops.backup;
    const writeProducts = io?.writeProducts || ops.writeProducts;
    const writeCategories = io?.writeCategories || ops.writeCategories;
    const writeState = io?.writeState || ops.writeState;
    const made = backup({ dataPath, now: at });
    const updates = new Map(plan.update.map((row) => [String(row.id), row]));
    const nextProducts = current.map((row) => {
        const id = String(row?.id || '').trim();
        return updates.has(id) ? updates.get(id) : row;
    });
    for (const row of plan.add)
        nextProducts.push(row);
    writeProducts({ dataPath, products: nextProducts });
    const currentCategories = readJson(cmsFile(dataPath, CATEGORIES_NAME), []);
    const categoryRows = Array.isArray(currentCategories) ? currentCategories : [];
    const freshCategories = categoriesToAdd(categoryRows, flat.categories);
    if (freshCategories.length)
        writeCategories({ dataPath, categories: categoryRows.concat(freshCategories) });
    const rows = { ...saved.rows };
    for (const row of [...plan.add, ...plan.update]) {
        rows[row.id] = { hash: rowHash(row), sortOrder: sortOrderOf(row) };
    }
    const nextState = {
        version: 1,
        source: sourceOf(catalog),
        seededAt: at.toISOString(),
        confirmedAt: confirmedAtOf(catalog),
        rows,
        seeded: [...new Set([...saved.seeded, ...plan.add.map((row) => row.id)])],
        removed: [...new Set([...saved.removed, ...plan.keep.filter((item) => item.reason === 'client-deleted').map((item) => item.id)])],
    };
    writeState({ dataPath, state: nextState });
    return {
        reseeded: true,
        added: plan.add.length,
        updated: plan.update.length,
        kept: plan.keep,
        backupId: made && typeof made === 'object' ? String(made.id || '') : '',
    };
}

/**
 * Write provenance for a first boot, so a later re-seed can refresh rows the client
 * has not touched. Only a product whose content hash equals its seed row is recorded.
 * The caller (not this module's other functions, and not the store) decides when to run it.
 * @param {{dataPath: string, catalog: object, now?: Date|string|number}} input
 * @returns {{version: number, source: string, seededAt: string, confirmedAt: string, rows: object, removed: string[]}}
 */
export function recordFirstSeed({ dataPath, catalog, now = new Date() } = {}) {
    const at = now instanceof Date ? now : new Date(now);
    const current = readJson(cmsFile(dataPath, PRODUCTS_NAME), []);
    const products = Array.isArray(current) ? current : [];
    const flat = seedRowsOf(catalog);
    const seedById = indexById(flat.products);
    const previous = normalizeState(readJson(cmsFile(dataPath, STATE_NAME), null));
    const rows = {};
    for (const product of products) {
        const id = String(product?.id || '').trim();
        if (!id)
            continue;
        const seedRow = seedById.get(id);
        if (!seedRow)
            continue;
        const hash = rowHash(product);
        if (hash !== rowHash(seedRow))
            continue;
        rows[id] = { hash, sortOrder: sortOrderOf(product) };
    }
    const state = {
        version: 1,
        source: sourceOf(catalog),
        seededAt: at.toISOString(),
        confirmedAt: confirmedAtOf(catalog),
        rows,
        seeded: products.map((product) => String(product?.id || '').trim()).filter((id) => id && seedById.has(id)),
        removed: previous.removed.slice(),
    };
    writeJsonAtomic(cmsFile(dataPath, STATE_NAME), state);
    return state;
}
