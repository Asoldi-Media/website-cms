/**
 * Content types of this site ({dataPath}/cms/content-types.json): the definitions the settings spec's
 * `contentTypes` section sends, and an `enabled` flag for every type, built-in or custom.
 *
 *   { v: 1, rev, types: { key: { key, label, fields, route, public, enabled } },
 *     ownerEnabled: { key: boolean }, updatedAt }
 *
 * `enabled` on a type is what the spec said (true when it said nothing). `ownerEnabled` is what the owner
 * switched in the admin; it wins over the spec until a forced spec clears it. A type is on when
 * `isEnabled(key)` says so: owner flag, else the type's own flag, else on (a key this store has never
 * seen is on, so built-in types keep working with no file).
 *
 * The spec only adds and updates types. A type the spec no longer lists stays, because entries may exist for
 * it; a key is not reused for another meaning by this store. Nothing in this version renders custom
 * types yet, so the settings section is registered store-only (settings-spec.js).
 */
import { join } from 'path';
import { existsSync, readFileSync } from 'fs';
import { writeJsonAtomic } from './atomic-write.js';

export const CONTENT_TYPES_VERSION = 1;
/** The built-in types, always known to the store. */
export const BUILT_IN_CONTENT_TYPES = Object.freeze(['projects', 'team', 'testimonials', 'services', 'faq', 'partners']);

/** {dataPath}/cms/content-types.json */
export function contentTypesPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'content-types.json');
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readFile(file) {
    try {
        if (!existsSync(file))
            return null;
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        return isPlainObject(raw) ? raw : null;
    }
    catch {
        return null;
    }
}

function normalizeState(raw) {
    const types = {};
    for (const [key, value] of Object.entries(isPlainObject(raw?.types) ? raw.types : {})) {
        if (isPlainObject(value))
            types[key] = { ...value, key, enabled: value.enabled !== false };
    }
    const ownerEnabled = {};
    for (const [key, value] of Object.entries(isPlainObject(raw?.ownerEnabled) ? raw.ownerEnabled : {})) {
        if (typeof value === 'boolean')
            ownerEnabled[key] = value;
    }
    return { v: CONTENT_TYPES_VERSION, rev: Number.isInteger(raw?.rev) ? raw.rev : 0, types, ownerEnabled, updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null };
}

/**
 * Content type store. `onClientEdit(section)` is called after the owner changes a flag (the settings
 * spec stamps the `contentTypes` section as edited then). `clock` is for tests.
 */
export function createContentTypesStore({ dataPath, onClientEdit = null, clock = () => Date.now() } = {}) {
    const file = contentTypesPath(dataPath);
    const read = () => normalizeState(readFile(file));
    function save(state) {
        const next = { ...state, rev: state.rev + 1, updatedAt: new Date(clock()).toISOString() };
        writeJsonAtomic(file, next);
        return next;
    }
    return {
        file,
        /** Every stored type (definitions with their `enabled`), by key. */
        types: () => read().types,
        /** The owner's flags, by key. */
        ownerFlags: () => read().ownerEnabled,
        rev: () => read().rev,
        /** Whether a type is on: the owner's flag, else the spec's, else on. */
        isEnabled(key) {
            const state = read();
            if (typeof state.ownerEnabled[key] === 'boolean')
                return state.ownerEnabled[key];
            return state.types[key] ? state.types[key].enabled !== false : true;
        },
        /** The keys that are off. */
        disabled() {
            const state = read();
            const keys = new Set([...Object.keys(state.types), ...Object.keys(state.ownerEnabled), ...BUILT_IN_CONTENT_TYPES]);
            return [...keys].filter((key) => !(typeof state.ownerEnabled[key] === 'boolean' ? state.ownerEnabled[key] : state.types[key]?.enabled !== false)).sort();
        },
        /** The owner switches a type on or off in the admin. Returns the new state of the flag. */
        setEnabled(key, enabled) {
            const name = String(key || '').trim();
            if (!name || typeof enabled !== 'boolean')
                throw new Error('A content type key and a true/false flag are needed.');
            const state = read();
            state.ownerEnabled[name] = enabled;
            save(state);
            onClientEdit?.('contentTypes');
            return enabled;
        },
        /**
         * The settings spec's `contentTypes` list: add or update each type (a type that is not in the list
         * stays). With `force` the owner's flags for the listed types are cleared, so the spec's flag counts.
         */
        applySpec(list, { force = false } = {}) {
            const state = read();
            for (const entry of Array.isArray(list) ? list : []) {
                if (!isPlainObject(entry) || !entry.key)
                    continue;
                const key = String(entry.key);
                state.types[key] = { ...entry, key, enabled: entry.enabled !== false };
                if (force)
                    delete state.ownerEnabled[key];
            }
            save(state);
            return { types: Object.keys(state.types).sort() };
        },
    };
}
