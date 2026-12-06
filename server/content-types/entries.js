/**
 * Content entries ({dataPath}/cms/content-entries.json).
 *
 *   { v: 1, entries: { typeKey: [ { id, values, position, createdAt, updatedAt, evidence? } ] } }
 *
 * An absent file is empty and is not written until the first entry. A type holds at most 200
 * entries. Lists are ordered by numeric position, then by createdAt.
 */
import { randomBytes } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { validateFieldValue } from '../field-types.js';
import { sanitizeText } from '../sanitize.js';

export const CONTENT_ENTRIES_VERSION = 1;
const MAX_ENTRIES = 200;

/** {dataPath}/cms/content-entries.json */
export function contentEntriesPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'content-entries.json');
}

function isPlain(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readFile(file) {
    try {
        if (!existsSync(file))
            return null;
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        return isPlain(raw) ? raw : null;
    }
    catch {
        return null;
    }
}

function readState(file) {
    const raw = readFile(file);
    const entries = Object.create(null);
    const source = isPlain(raw?.entries) ? raw.entries : {};
    for (const key of Object.keys(source)) {
        if (!Array.isArray(source[key]))
            continue;
        entries[key] = source[key].filter((row) => isPlain(row) && typeof row.id === 'string');
    }
    return { v: CONTENT_ENTRIES_VERSION, entries };
}

function rowsOf(state, typeKey) {
    const rows = state.entries[typeKey];
    return Array.isArray(rows) ? rows : [];
}

function compareEntries(a, b) {
    const pa = Number.isFinite(a.position) ? a.position : 0;
    const pb = Number.isFinite(b.position) ? b.position : 0;
    if (pa !== pb)
        return pa - pb;
    const ca = String(a.createdAt || '');
    const cb = String(b.createdAt || '');
    if (ca < cb)
        return -1;
    if (ca > cb)
        return 1;
    return String(a.id).localeCompare(String(b.id));
}

function sortRows(rows) {
    return rows.slice().sort(compareEntries);
}

function nextPosition(rows) {
    let max = -1;
    for (const row of rows) {
        if (Number.isFinite(row.position) && row.position > max)
            max = row.position;
    }
    return max + 1;
}

function inputValues(input) {
    if (!isPlain(input))
        return {};
    if (isPlain(input.values))
        return input.values;
    return input;
}

function collectValues(definition, input) {
    const source = inputValues(input);
    const values = {};
    const errors = [];
    for (const def of Array.isArray(definition?.fields) ? definition.fields : []) {
        if (!def || typeof def.key !== 'string' || !def.key)
            continue;
        const raw = Object.prototype.hasOwnProperty.call(source, def.key) ? source[def.key] : undefined;
        const result = validateFieldValue(def, raw);
        if (!result.ok) {
            errors.push({ field: def.key, error: result.error });
            continue;
        }
        let value = result.value;
        if ((def.type === 'longtext' || def.type === 'text') && typeof value === 'string')
            value = sanitizeText(value);
        values[def.key] = value;
    }
    if (errors.length)
        return { ok: false, status: 422, message: 'Some fields are not valid.', errors };
    return { ok: true, values };
}

function storedEvidence(evidence) {
    if (!evidence || evidence.type !== 'review' || typeof evidence.reviewId !== 'string')
        return null;
    const reviewId = evidence.reviewId.trim();
    if (!reviewId)
        return null;
    return { type: 'review', reviewId };
}

/**
 * Entry store for one site. `clock` returns milliseconds and is for tests.
 * @param {{ dataPath?: string, clock?: () => number }} [options]
 */
export function createEntriesStore({ dataPath, clock = () => Date.now() } = {}) {
    const file = contentEntriesPath(dataPath);
    const save = (state) => {
        writeJsonAtomic(file, { v: CONTENT_ENTRIES_VERSION, entries: state.entries });
    };
    return {
        file,
        /** Entries of one type, in position order then created order. */
        list(typeKey) {
            return sortRows(rowsOf(readState(file), typeKey));
        },
        /** One entry, or null. */
        get(typeKey, id) {
            return rowsOf(readState(file), typeKey).find((row) => row.id === id) || null;
        },
        /**
         * Validate `input` against `definition` and append an entry.
         * `evidence` is the stored evidence object, or null when the type has none.
         * @param {string} typeKey
         * @param {object} definition
         * @param {object} input
         * @param {{ type: string, reviewId: string } | null} [evidence]
         */
        create(typeKey, definition, input, evidence = null) {
            const state = readState(file);
            const rows = rowsOf(state, typeKey).slice();
            if (rows.length >= MAX_ENTRIES) {
                return { ok: false, status: 422, message: 'This content type already has 200 entries.', code: 'limit' };
            }
            const checked = collectValues(definition, input);
            if (!checked.ok)
                return checked;
            const at = new Date(clock()).toISOString();
            const entry = {
                id: randomBytes(8).toString('hex'),
                values: checked.values,
                position: nextPosition(rows),
                createdAt: at,
                updatedAt: at,
            };
            const stored = storedEvidence(evidence);
            if (stored)
                entry.evidence = stored;
            rows.push(entry);
            state.entries[typeKey] = rows;
            save(state);
            return { ok: true, entry };
        },
        /**
         * Replace the values of one entry. Missing required fields are rejected and nothing is written.
         * @param {string} typeKey
         * @param {string} id
         * @param {object} definition
         * @param {object} input
         * @param {{ type: string, reviewId: string } | null} [evidence]
         */
        update(typeKey, id, definition, input, evidence = null) {
            const state = readState(file);
            const rows = rowsOf(state, typeKey).slice();
            const index = rows.findIndex((row) => row.id === id);
            if (index === -1)
                return { ok: false, status: 404, message: 'Not found' };
            const checked = collectValues(definition, input);
            if (!checked.ok)
                return checked;
            const next = { ...rows[index], values: checked.values, updatedAt: new Date(clock()).toISOString() };
            const stored = storedEvidence(evidence);
            if (stored)
                next.evidence = stored;
            rows[index] = next;
            state.entries[typeKey] = rows;
            save(state);
            return { ok: true, entry: next };
        },
        /** Remove one entry. */
        remove(typeKey, id) {
            const state = readState(file);
            const rows = rowsOf(state, typeKey);
            const next = rows.filter((row) => row.id !== id);
            if (next.length === rows.length)
                return { ok: false, status: 404, message: 'Not found' };
            state.entries[typeKey] = next;
            save(state);
            return { ok: true };
        },
        /**
         * Put entries in `ids` order. Ids that are not listed keep their relative order after those.
         * @param {string} typeKey
         * @param {string[]} ids
         */
        reorder(typeKey, ids) {
            const state = readState(file);
            const rows = rowsOf(state, typeKey);
            if (!rows.length)
                return { ok: true, entries: [] };
            const order = Array.isArray(ids) ? ids.map((id) => String(id)) : [];
            const rank = new Map();
            for (const id of order) {
                if (!rank.has(id))
                    rank.set(id, rank.size);
            }
            let extra = rank.size;
            for (const row of rows)
                row.position = rank.has(row.id) ? rank.get(row.id) : extra++;
            state.entries[typeKey] = rows;
            save(state);
            return { ok: true, entries: sortRows(rows) };
        },
    };
}
