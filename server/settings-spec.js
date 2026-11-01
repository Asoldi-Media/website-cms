/**
 * The settings spec applier: one channel, one revision, one edit map.
 *
 * Asoldi keeps one settings spec per site ({ rev, sections, force }). It reaches the CMS two ways:
 * the hub's site-config `pendingSettings` (on every good hub answer) and the `setup` block of the
 * site seed (an offline copy written by Website Creator, read at boot and when the seed changes).
 * Both go through applySpec; the higher revision wins and an equal or lower one changes nothing.
 *
 * Each section has a handler (registerSection). A section is written only when the owner has not
 * changed it in the admin (no edit time in the map) or when the spec forces it; otherwise it is
 * left alone and reported as a conflict. Every admin save of a section calls stampEdited(section).
 * A handler may also guard parts of its section (the email section uses `email.<part>` keys).
 *
 * State: {dataPath}/cms/private/state/settings-spec.json
 *   { appliedRev, appliedSource, appliedAt, editedAt: { section: iso }, conflicts: [], rejected: [], history: [<=20] }
 * The heartbeat reports appliedRev and the conflicts; the hub stops sending pendingSettings once
 * the applied revision has caught up.
 *
 * Processes that serve the same site share a lock file (settings-spec.lock next to the state):
 * applySpec, stampEdited and locked(fn) (an admin save together with its stamp) run one at a
 * time, so a spec never writes a section between an owner's save and its stamp, and no write
 * drops another process's stamp. When the lock stays busy for a few seconds the work goes on
 * without it, and the edit map is merged with the file just before each write.
 */
import { existsSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { acquireWaiting, createFileLock } from './file-lock.js';
import { isSectionName, validateSection } from './settings-spec-schema.js';
import { NO_EVENTS } from './events.js';

const HISTORY_MAX = 20;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 3000;

/** {dataPath}/cms/private/state/settings-spec.json */
export function settingsSpecPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'settings-spec.json');
}

/** {dataPath}/cms/private/state/settings-spec.lock */
export function settingsSpecLockPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'settings-spec.lock');
}

/** {dataPath}/cms/site-settings.json: sections that have no store of their own yet. */
export function siteSettingsPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'site-settings.json');
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readJson(path, fallback) {
    try {
        return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
    }
    catch {
        return fallback;
    }
}

/** Shop settings keys (the shop settings PUT body) and their spec section. */
export const SHOP_SETTINGS_SECTIONS = Object.freeze({
    seller: 'shop.seller',
    tax: 'shop.tax',
    shipping: 'shop.shipping',
    checkout: 'shop.checkout',
    orders: 'shop.orders',
    bookings: 'shop.bookings',
});

/** Sections kept in site-settings.json until a store of their own exists. */
export const SITE_SETTINGS_SECTIONS = Object.freeze(['general', 'shop.mode', 'shop.menuOrdering', 'reviews', 'social', 'integrations', 'legal', 'compliance', 'wizards']);

/**
 * The sections of the shop settings that a save changed: for each key of `patch` that maps to a
 * section, whether its stored value differs before and after.
 */
export function changedShopSections(before, after, patch) {
    const out = [];
    for (const [key, section] of Object.entries(SHOP_SETTINGS_SECTIONS)) {
        if (!isPlainObject(patch) || patch[key] === undefined)
            continue;
        if (JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
            out.push(section);
    }
    return out;
}

/**
 * Settings spec state and applier for one site. `registry` validates email feature toggles; `lock`
 * passes file-lock options (tests simulate a second process with them) and `lockWaitMs` how long
 * to wait for a busy lock.
 */
export function createSettingsSpec({ dataPath, clock = () => Date.now(), log = console, events = NO_EVENTS, registry = null, lock: lockOptions = {}, lockWaitMs = LOCK_WAIT_MS } = {}) {
    const file = settingsSpecPath(dataPath);
    const handlers = new Map();
    const lock = createFileLock(settingsSpecLockPath(dataPath), { staleMs: LOCK_STALE_MS, ...lockOptions });
    let warnedBusy = false;

    /** Run fn while this process holds the settings lock (nested calls share the hold). */
    function locked(fn) {
        let held = false;
        try {
            held = acquireWaiting(lock, { waitMs: lockWaitMs });
        }
        catch (error) {
            log.warn?.(`[cms] The settings lock could not be taken (${error?.code || 'error'}).`);
        }
        if (!held && !warnedBusy) {
            warnedBusy = true;
            log.warn?.('[cms] The settings lock stayed busy; going on without it (the edit map is merged before each write).');
        }
        try {
            return fn();
        }
        finally {
            if (held)
                lock.release();
        }
    }

    /** Stamps another process wrote after `state` was read are kept (only keys this write removed stay removed). */
    function mergeEdited(state, removed) {
        const fresh = readState();
        for (const [name, at] of Object.entries(fresh.editedAt)) {
            if (removed.has(name))
                continue;
            if (!state.editedAt[name] || String(at) > String(state.editedAt[name]))
                state.editedAt[name] = at;
        }
        return state;
    }

    function readState() {
        const raw = readJson(file, {}) || {};
        return {
            appliedRev: Number.isInteger(raw.appliedRev) && raw.appliedRev >= 0 ? raw.appliedRev : 0,
            appliedSource: raw.appliedSource || null,
            appliedAt: raw.appliedAt || null,
            editedAt: isPlainObject(raw.editedAt) ? raw.editedAt : {},
            conflicts: Array.isArray(raw.conflicts) ? raw.conflicts : [],
            rejected: Array.isArray(raw.rejected) ? raw.rejected : [],
            history: Array.isArray(raw.history) ? raw.history.slice(-HISTORY_MAX) : [],
        };
    }

    function writeState(state) {
        writeJsonAtomic(file, { ...state, history: state.history.slice(-HISTORY_MAX) });
    }

    /** Add the handler of a section: { apply(value, ctx) -> { conflicts?, cleared? } | void, read?() }. */
    function registerSection(name, handler) {
        if (!isSectionName(name))
            throw new Error(`Unknown settings section ${name}.`);
        if (!handler || typeof handler.apply !== 'function')
            throw new Error(`Section ${name} needs an apply function.`);
        handlers.set(name, handler);
    }

    /** Record that the owner changed a section (or a part such as `email.recovery`) in the admin. */
    function stampEdited(section, { at = clock() } = {}) {
        const names = (Array.isArray(section) ? section : [section]).map((name) => String(name || '').trim()).filter(Boolean);
        if (!names.length)
            return;
        locked(() => {
            const state = readState();
            const iso = new Date(at).toISOString();
            for (const name of names)
                state.editedAt[name] = iso;
            writeState(state);
        });
    }

    /**
     * Apply a spec { rev, sections, force } from `source` ('hub', 'seed' or 'local'). Returns
     * { status: 'applied'|'noop'|'invalid', rev, applied, conflicts, forced, rejected, skipped }.
     * Invalid sections are left out (and reported); the revision still counts as applied, so
     * the rest of it is not sent again.
     */
    function applySpec(spec, options = {}) {
        const rev = Number(spec?.rev);
        if (!Number.isInteger(rev) || rev <= 0)
            return { status: 'invalid', rev: spec?.rev ?? null, errors: [{ path: 'rev', message: 'Must be a whole number above 0' }] };
        return locked(() => applyUnderLock(spec, rev, options));
    }

    function applyUnderLock(spec, rev, { source = 'hub', context = {} } = {}) {
        const state = readState();
        if (rev <= state.appliedRev)
            return { status: 'noop', rev, appliedRev: state.appliedRev, source };
        const sections = isPlainObject(spec.sections) ? spec.sections : {};
        const force = new Set(Array.isArray(spec.force) ? spec.force.map(String) : []);
        const applied = [];
        const conflicts = [];
        const forced = [];
        const rejected = [];
        const skipped = [];
        for (const [name, value] of Object.entries(sections)) {
            if (value === null) {
                skipped.push({ name, reason: 'removed' });
                continue;
            }
            const errors = validateSection(name, value, { registry });
            if (errors.length) {
                rejected.push({ name, errors: errors.slice(0, 5) });
                continue;
            }
            const handler = handlers.get(name);
            if (!handler) {
                skipped.push({ name, reason: 'no-store' });
                continue;
            }
            const isForced = force.has(name);
            if (state.editedAt[name] && !isForced) {
                conflicts.push(name);
                continue;
            }
            try {
                const out = handler.apply(value, { force: isForced, editedAt: { ...state.editedAt }, source, rev, ...context }) || {};
                applied.push(name);
                if (isForced && state.editedAt[name]) {
                    forced.push(name);
                    delete state.editedAt[name];
                }
                for (const part of Array.isArray(out.conflicts) ? out.conflicts : [])
                    conflicts.push(part);
                for (const part of Array.isArray(out.cleared) ? out.cleared : []) {
                    if (state.editedAt[part]) {
                        forced.push(part);
                        delete state.editedAt[part];
                    }
                }
            }
            catch (error) {
                rejected.push({ name, errors: [{ path: `sections.${name}`, message: String(error?.message || error).slice(0, 200) }] });
            }
        }
        const at = new Date(clock()).toISOString();
        mergeEdited(state, new Set(forced));
        state.appliedRev = rev;
        state.appliedSource = source;
        state.appliedAt = at;
        state.conflicts = conflicts;
        state.rejected = rejected.map((row) => row.name);
        state.history = [...state.history, { rev, source, at, applied, conflicts, forced, rejected: state.rejected, skipped: skipped.map((row) => row.name) }];
        writeState(state);
        if (rejected.length)
            log.warn?.(`[cms] Settings rev ${rev} (${source}): sections left out because they are invalid: ${state.rejected.join(', ')}.`);
        events.emit('settings.applied', { rev, source, applied, conflicts, forced, rejected: state.rejected });
        return { status: 'applied', rev, source, applied, conflicts, forced, rejected, skipped };
    }

    /** Heartbeat fields. */
    function report() {
        const state = readState();
        return { settingsRevApplied: state.appliedRev, settingsConflicts: [...state.conflicts] };
    }

    return { registerSection, stampEdited, applySpec, locked, readState, report, sections: () => [...handlers.keys()] };
}

/** Site-settings store for the sections without a store of their own. */
export function createSiteSettings(dataPath) {
    const file = siteSettingsPath(dataPath);
    return {
        read() {
            const raw = readJson(file, {}) || {};
            return isPlainObject(raw.sections) ? raw.sections : {};
        },
        write(name, value, at = new Date().toISOString()) {
            const raw = readJson(file, {}) || {};
            const sections = isPlainObject(raw.sections) ? raw.sections : {};
            writeJsonAtomic(file, { sections: { ...sections, [name]: value }, updatedAt: at });
        },
    };
}

/**
 * The built-in section handlers: the shop sections go to the shop settings (merged per section,
 * as the admin saves them), the others to site-settings.json. Custom fields, content types,
 * content seeds and blog categories wait for their own stores (left out, reported as skipped).
 */
export function registerBuiltInSections(settingsSpec, { shopDb, siteSettings }) {
    for (const [key, section] of Object.entries(SHOP_SETTINGS_SECTIONS)) {
        settingsSpec.registerSection(section, {
            apply: (value) => {
                shopDb.saveSettings({ [key]: value });
            },
            read: () => shopDb.getSettings()[key],
        });
    }
    for (const section of SITE_SETTINGS_SECTIONS) {
        settingsSpec.registerSection(section, {
            apply: (value) => siteSettings.write(section, value),
            read: () => siteSettings.read()[section],
        });
    }
}

/**
 * The `setup` block of the site seed (cms.site.json). Prefers the normalized seed's `setup` when
 * the seed normalizer keeps it; otherwise reads the raw file from the same places the seed loader
 * looks, again when the file changes. read() also says whether the block changed since the last
 * read() (the applier's question); current() only returns it (any number of callers, looked up
 * at most every `recheckMs`).
 */
export function createSeedSetupSource({ siteSeed = null, siteSeedPath = null, normalizedSeed = null, env = process.env, cwd = process.cwd(), recheckMs = 2000 } = {}) {
    let cache = { stamp: null, setup: null, at: 0 };
    let seen = null;
    function fromObject(value) {
        return isPlainObject(value?.setup) ? value.setup : null;
    }
    function load() {
        if (fromObject(normalizedSeed) || isPlainObject(siteSeed)) {
            // A seed passed in (or normalized with its setup) does not change while the process runs.
            return { stamp: 'given', setup: fromObject(normalizedSeed) || fromObject(siteSeed) };
        }
        const candidates = [siteSeedPath, env.CMS_SITE_SEED, join(cwd, 'cms.site.json')].filter(Boolean);
        for (const candidate of candidates) {
            try {
                if (!existsSync(candidate))
                    continue;
                const info = statSync(candidate);
                const stamp = `${candidate}:${info.mtimeMs}:${info.size}`;
                if (cache.stamp === stamp)
                    return cache;
                return { stamp, setup: fromObject(JSON.parse(readFileSync(candidate, 'utf8'))) };
            }
            catch { /* next candidate */ }
        }
        return { stamp: 'none', setup: null };
    }
    function refresh() {
        const next = load();
        cache = { ...next, at: Date.now() };
        return cache;
    }
    /** { setup, changed }: changed when the block differs from the last read(). */
    function read() {
        const { stamp, setup } = refresh();
        const changed = stamp !== seen && setup !== null;
        seen = stamp;
        return { setup, changed };
    }
    function current() {
        if (cache.stamp === null || Date.now() - cache.at >= recheckMs)
            refresh();
        return cache.setup;
    }
    return { read, current };
}
