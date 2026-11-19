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
 * Sections that nothing in this version reads are kept, not lost: a section without a handler
 * ('no-store') and a section whose handler only stores it in site-settings.json (`storeOnly`,
 * reported as `stored`, not `applied`) are recorded in `deferred` with their value and revision.
 * When a version registers a real handler for one, applyDeferred() (at boot, after the handlers
 * are registered) applies it then, with the same edit-map rules. A newer revision that names the
 * section replaces or clears its row.
 *
 * State: {dataPath}/cms/private/state/settings-spec.json
 *   { appliedRev, appliedSource, appliedAt, editedAt: { section: iso }, conflicts: [], rejected: [],
 *     deferred: { section: { rev, source, at, force, stored, value } }, history: [<=20],
 *     sections: { section: { appliedRev, appliedHash?, at } } }
 *
 * A section also counts as edited when its value no longer hashes to the appliedHash a spec left there: an older CMS
 * (after a rollback) saved it without knowing the edit map. applyUnheld() applies the sections of a spec (the seed's) that
 * no earlier spec decided, without moving the applied revision. A spec's `promotion` rides in the handler context.
 * The heartbeat reports appliedRev, the conflicts and the deferred sections; the hub stops sending
 * pendingSettings once the applied revision has caught up.
 *
 * A site that existed before this version gets an edit time for each shop settings section the
 * owner had changed from the defaults (stampOwnerShopEdits, a 2.3.0 migration), so the first
 * spec reports a conflict there instead of overwriting the owner's values.
 *
 * Processes that serve the same site share a lock file (settings-spec.lock next to the state):
 * applySpec, stampEdited and locked(fn) (an admin save together with its stamp) run one at a
 * time, so a spec never writes a section between an owner's save and its stamp, and no write
 * drops another process's stamp. When the lock stays busy for a few seconds the work goes on
 * without it, and the edit map is merged with the file just before each write.
 */
import { createHash } from 'crypto';
import { existsSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { acquireWaiting, createFileLock } from './file-lock.js';
import { isSectionName, validateSection } from './cms-spec-schema.js';
import { NO_EVENTS } from './events.js';
import { normalizeShopSettings } from './shop/settings.js';

const HISTORY_MAX = 20;
/**
 * Sections whose value is not hashed for drift: the email section guards its own parts (`email.<part>` edit keys) and
 * its value reads through the edit map, so a hash of it would change with every stamp.
 */
const UNHASHED_SECTIONS = new Set(['email']);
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

function canonical(value) {
    if (Array.isArray(value))
        return value.map(canonical);
    if (isPlainObject(value))
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
    return value;
}

/** sha256 of a section's value with sorted keys, so key order never counts as a change. */
export function sectionHash(value) {
    return `sha256:${createHash('sha256').update(JSON.stringify(canonical(value) ?? null)).digest('hex')}`;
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

/** True while nothing reads the content types store: the section is reported as stored, not applied. */
export const CONTENT_TYPES_STORE_ONLY = true;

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
            deferred: isPlainObject(raw.deferred) ? raw.deferred : {},
            history: Array.isArray(raw.history) ? raw.history.slice(-HISTORY_MAX) : [],
            // Per section: { appliedRev, appliedHash?, at } of the last value a spec wrote there.
            sections: isPlainObject(raw.sections) ? raw.sections : {},
        };
    }

    /**
     * True when a section's current value is not the one a spec last wrote: the owner changed it in this version
     * (the edit map says so) or in an older CMS that knows nothing of the map (the value's hash differs from
     * appliedHash). A section nothing was written to, or whose handler cannot read its value, never drifts.
     */
    function drifted(state, name) {
        const handler = handlers.get(name);
        const recorded = state.sections[name]?.appliedHash;
        if (!recorded || typeof handler?.read !== 'function' || UNHASHED_SECTIONS.has(name))
            return false;
        try {
            const current = handler.read();
            return current !== undefined && sectionHash(current) !== recorded;
        }
        catch {
            return false;
        }
    }

    /** Remember the value a section has now, as the one the spec at `rev` wrote. */
    function recordApplied(state, name, rev, at) {
        const handler = handlers.get(name);
        let hash;
        try {
            const current = typeof handler?.read === 'function' && !UNHASHED_SECTIONS.has(name) ? handler.read() : undefined;
            if (current !== undefined)
                hash = sectionHash(current);
        }
        catch { /* a section whose value cannot be read is tracked by the edit map only */ }
        state.sections[name] = { appliedRev: rev, ...(hash ? { appliedHash: hash } : {}), at };
    }

    /** Sections some spec already decided here: written, kept for later, in conflict, forced, rejected or removed. */
    function heldSections(state) {
        const held = new Set([...Object.keys(state.sections), ...Object.keys(state.deferred)]);
        for (const row of state.history) {
            for (const key of ['applied', 'stored', 'conflicts', 'forced', 'rejected', 'skipped', 'deferred']) {
                for (const name of Array.isArray(row?.[key]) ? row[key] : [])
                    held.add(typeof name === 'string' ? name : String(name?.name || ''));
            }
        }
        return held;
    }

    function writeState(state) {
        writeJsonAtomic(file, { ...state, history: state.history.slice(-HISTORY_MAX) });
    }

    /**
     * Add the handler of a section: { apply(value, ctx) -> { conflicts?, cleared? } | void, read?(), storeOnly? }.
     * `storeOnly: true` means the handler only keeps the value for a later version (nothing reads it yet).
     */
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

    function emptyOutcome() {
        return { applied: [], stored: [], conflicts: [], forced: [], rejected: [], skipped: [], deferred: [] };
    }

    /**
     * Write one valid section through its handler (or keep it in `deferred`), with the edit-map rules.
     * Adds the section to the outcome lists and updates `state` (edit map and deferred rows).
     */
    function applySection(state, out, name, value, { isForced, source, rev, at, context = {} }) {
        const handler = handlers.get(name);
        if (!handler) {
            out.skipped.push({ name, reason: 'no-store' });
            out.deferred.push(name);
            state.deferred[name] = { rev, source, at, force: isForced, stored: false, value };
            return;
        }
        // Edited: stamped by the admin of this version, or changed since the last write (an older CMS saved it).
        const edited = Boolean(state.editedAt[name]) || drifted(state, name);
        if (edited && !isForced) {
            out.conflicts.push(name);
            delete state.deferred[name];
            return;
        }
        try {
            const result = handler.apply(value, { force: isForced, editedAt: { ...state.editedAt }, source, rev, ...context }) || {};
            if (handler.storeOnly === true) {
                out.stored.push(name);
                out.deferred.push(name);
                // The handler has written the value, so the kept row never re-forces it: a later replay (once the flag is off)
                // must not overwrite what the owner changed since. The force already cleared the edit stamp below.
                state.deferred[name] = { rev, source, at, force: false, stored: true, value };
            }
            else {
                out.applied.push(name);
                delete state.deferred[name];
            }
            if (isForced && edited) {
                out.forced.push(name);
                delete state.editedAt[name];
            }
            recordApplied(state, name, rev, at);
            for (const part of Array.isArray(result.conflicts) ? result.conflicts : [])
                out.conflicts.push(part);
            for (const part of Array.isArray(result.cleared) ? result.cleared : []) {
                if (state.editedAt[part]) {
                    out.forced.push(part);
                    delete state.editedAt[part];
                }
            }
        }
        catch (error) {
            out.rejected.push({ name, errors: [{ path: `sections.${name}`, message: String(error?.message || error).slice(0, 200) }] });
        }
    }

    function applyUnderLock(spec, rev, { source = 'hub', context = {} } = {}) {
        const state = readState();
        if (rev <= state.appliedRev)
            return { status: 'noop', rev, appliedRev: state.appliedRev, source };
        const sections = isPlainObject(spec.sections) ? spec.sections : {};
        const force = new Set(Array.isArray(spec.force) ? spec.force.map(String) : []);
        const at = new Date(clock()).toISOString();
        const out = emptyOutcome();
        // A promotion { at, by, archive } rides on the spec; a handler reads it from its context (shop.orders archives test data).
        const sectionContext = isPlainObject(spec.promotion) ? { ...context, promotion: spec.promotion } : context;
        for (const [name, value] of Object.entries(sections)) {
            // A newer revision that names a section decides it; an older deferred value no longer counts.
            delete state.deferred[name];
            if (value === null) {
                out.skipped.push({ name, reason: 'removed' });
                continue;
            }
            const errors = validateSection(name, value, { registry });
            if (errors.length) {
                out.rejected.push({ name, errors: errors.slice(0, 5) });
                continue;
            }
            applySection(state, out, name, value, { isForced: force.has(name), source, rev, at, context: sectionContext });
        }
        const { applied, stored, conflicts, forced, rejected, skipped, deferred } = out;
        mergeEdited(state, new Set(forced));
        state.appliedRev = rev;
        state.appliedSource = source;
        state.appliedAt = at;
        state.conflicts = conflicts;
        state.rejected = rejected.map((row) => row.name);
        state.history = [...state.history, { rev, source, at, applied, stored, conflicts, forced, rejected: state.rejected, skipped: skipped.map((row) => row.name), deferred }];
        writeState(state);
        if (rejected.length)
            log.warn?.(`[cms] Settings rev ${rev} (${source}): sections left out because they are invalid: ${state.rejected.join(', ')}.`);
        events.emit('settings.applied', { rev, source, applied, stored, conflicts, forced, rejected: state.rejected, deferred });
        return { status: 'applied', rev, source, applied, stored, conflicts, forced, rejected, skipped, deferred };
    }

    /**
     * Apply the deferred sections that now have a handler that is not store-only (call it once the
     * handlers are registered). The edit-map rules hold: an owner edit since then is a conflict,
     * unless the revision forced the section. Returns { applied, conflicts, rejected, waiting }.
     */
    function applyDeferred({ context = {} } = {}) {
        const readyIn = (state) => Object.entries(state.deferred).filter(([name, row]) => isPlainObject(row) && handlers.has(name) && handlers.get(name).storeOnly !== true);
        const first = readState();
        if (!readyIn(first).length)
            return { applied: [], conflicts: [], rejected: [], waiting: Object.keys(first.deferred).sort() };
        return locked(() => {
            const state = readState();
            const ready = readyIn(state);
            if (!ready.length)
                return { applied: [], conflicts: [], rejected: [], waiting: Object.keys(state.deferred).sort() };
            const at = new Date(clock()).toISOString();
            const out = emptyOutcome();
            for (const [name, row] of ready) {
                delete state.deferred[name];
                const errors = validateSection(name, row.value, { registry });
                if (errors.length) {
                    out.rejected.push({ name, errors: errors.slice(0, 5) });
                    continue;
                }
                applySection(state, out, name, row.value, { isForced: row.force === true, source: 'deferred', rev: Number(row.rev) || state.appliedRev, at, context });
            }
            mergeEdited(state, new Set(out.forced));
            const rejected = out.rejected.map((r) => r.name);
            // Conflicts of a deferred section are added to the current list (the hub sees them in the next beat).
            state.conflicts = [...new Set([...state.conflicts, ...out.conflicts])];
            state.history = [...state.history, { rev: state.appliedRev, source: 'deferred', at, applied: out.applied, stored: out.stored, conflicts: out.conflicts, forced: out.forced, rejected, skipped: [], deferred: out.deferred }];
            writeState(state);
            if (out.applied.length || out.conflicts.length)
                events.emit('settings.applied', { rev: state.appliedRev, source: 'deferred', applied: out.applied, stored: out.stored, conflicts: out.conflicts, forced: out.forced, rejected, deferred: out.deferred });
            return { applied: out.applied, conflicts: out.conflicts, rejected, waiting: Object.keys(state.deferred).sort() };
        });
    }

    /**
     * Apply the sections of `spec` that no spec decided here yet (not written, kept, in conflict, forced, rejected or
     * removed by an earlier revision), without moving the applied revision. The seed uses it for the sections the hub's
     * spec does not hold (first boot, a hub that is down, the local sidecar). The edit-map rules hold: a section the
     * owner changed is a conflict unless the spec forces it. Returns { status: 'noop'|'applied', applied, conflicts, rejected }.
     */
    function applyUnheld(spec, { source = 'seed', context = {} } = {}) {
        const sections = isPlainObject(spec?.sections) ? spec.sections : {};
        const pending = (state) => Object.keys(sections).filter((name) => sections[name] !== null && !heldSections(state).has(name));
        if (!pending(readState()).length)
            return { status: 'noop', applied: [], conflicts: [], rejected: [] };
        return locked(() => {
            const state = readState();
            const names = pending(state);
            if (!names.length)
                return { status: 'noop', applied: [], conflicts: [], rejected: [] };
            const force = new Set(Array.isArray(spec.force) ? spec.force.map(String) : []);
            const rev = Number.isInteger(Number(spec.rev)) && Number(spec.rev) > 0 ? Number(spec.rev) : state.appliedRev;
            const at = new Date(clock()).toISOString();
            const out = emptyOutcome();
            for (const name of names) {
                const errors = validateSection(name, sections[name], { registry });
                if (errors.length) {
                    out.rejected.push({ name, errors: errors.slice(0, 5) });
                    continue;
                }
                applySection(state, out, name, sections[name], { isForced: force.has(name), source, rev, at, context });
            }
            mergeEdited(state, new Set(out.forced));
            const rejected = out.rejected.map((row) => row.name);
            state.conflicts = [...new Set([...state.conflicts, ...out.conflicts])];
            state.rejected = [...new Set([...state.rejected, ...rejected])];
            state.history = [...state.history, { rev: state.appliedRev, source, at, applied: out.applied, stored: out.stored, conflicts: out.conflicts, forced: out.forced, rejected, skipped: out.skipped.map((row) => row.name), deferred: out.deferred }];
            writeState(state);
            if (rejected.length)
                log.warn?.(`[cms] Settings (${source}): sections left out because they are invalid: ${rejected.join(', ')}.`);
            if (out.applied.length || out.conflicts.length)
                events.emit('settings.applied', { rev: state.appliedRev, source, applied: out.applied, stored: out.stored, conflicts: out.conflicts, forced: out.forced, rejected, deferred: out.deferred });
            return { status: 'applied', applied: out.applied, conflicts: out.conflicts, rejected };
        });
    }

    /** Heartbeat fields. */
    function report() {
        const state = readState();
        return { settingsRevApplied: state.appliedRev, settingsConflicts: [...state.conflicts], settingsDeferred: Object.keys(state.deferred).sort() };
    }

    return { registerSection, stampEdited, applySpec, applyUnheld, applyDeferred, locked, readState, report, sections: () => [...handlers.keys()] };
}

/**
 * The 2.3.0 migration for a site that existed before: an edit time for each shop settings section
 * (seller, tax, shipping, checkout, orders, bookings) whose stored value differs from the defaults.
 * Before 2.3.0 only the owner wrote cms/shop/settings.json, so such a value is the owner's, and the
 * first settings spec reports a conflict there instead of overwriting it. Nothing is done when the
 * settings spec has already applied a revision here (its own writes cannot be told apart). Existing
 * stamps are kept, so running it again changes nothing (the router also runs it at every start,
 * before any spec, in case another process still holds the migration lock). Returns { changed, sections }.
 */
export function stampOwnerShopEdits(dataPath, { now = Date.now(), lock = {} } = {}) {
    const raw = readJson(join(String(dataPath || ''), 'cms', 'shop', 'settings.json'), null);
    if (!isPlainObject(raw))
        return { changed: 0, sections: [] };
    const stored = normalizeShopSettings(raw);
    const defaults = normalizeShopSettings({});
    const changedSections = Object.entries(SHOP_SETTINGS_SECTIONS)
        .filter(([key]) => JSON.stringify(stored[key]) !== JSON.stringify(defaults[key]))
        .map(([, section]) => section);
    if (!changedSections.length)
        return { changed: 0, sections: [] };
    const spec = createSettingsSpec({ dataPath, clock: () => new Date(now).getTime(), lock });
    const missingIn = (state) => (state.appliedRev > 0 || state.history.length ? null : changedSections.filter((section) => !state.editedAt[section]));
    const first = missingIn(spec.readState());
    if (!first?.length)
        return { changed: 0, sections: [], ...(first ? {} : { skipped: 'spec-applied' }) };
    return spec.locked(() => {
        const missing = missingIn(spec.readState());
        if (!missing)
            return { changed: 0, sections: [], skipped: 'spec-applied' };
        if (missing.length)
            spec.stampEdited(missing, { at: new Date(now).getTime() });
        return { changed: missing.length, sections: missing };
    });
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
 * as the admin saves them), the others to site-settings.json (store-only: reported as stored and
 * kept as deferred). Custom fields, content types, content seeds and blog categories wait for
 * their own stores (skipped and kept as deferred, applied by applyDeferred once a store exists).
 */
export function registerBuiltInSections(settingsSpec, { shopDb, siteSettings, contentTypes = null, shopMode = null, promotion = null }) {
    for (const [key, section] of Object.entries(SHOP_SETTINGS_SECTIONS)) {
        if (key === 'orders' && promotion) {
            settingsSpec.registerSection(section, {
                apply: (value, ctx = {}) => {
                    // A promotion (a spec that carries { at, by, archive: true }) that turns test mode off archives the test data first.
                    // When the archive cannot be written this throws before anything is saved or cleared.
                    const turnsOff = shopDb.getSettings().orders.testMode && value?.testMode === false;
                    const archived = turnsOff && ctx.promotion?.archive === true ? promotion.archive(ctx.promotion) : null;
                    shopDb.saveSettings({ [key]: value });
                    if (archived) {
                        try {
                            promotion.clear(archived, ctx.promotion);
                        }
                        catch (error) {
                            shopDb.audit({ action: 'test-data-promotion-failed', error: String(error?.message || error).slice(0, 200) });
                        }
                    }
                },
                read: () => shopDb.getSettings()[key],
            });
            continue;
        }
        settingsSpec.registerSection(section, {
            apply: (value) => {
                shopDb.saveSettings({ [key]: value });
            },
            read: () => shopDb.getSettings()[key],
        });
    }
    if (contentTypes) {
        // The store keeps the definitions and the enabled flags; nothing renders custom types yet, so the
        // section is still reported as stored and kept as deferred (drop storeOnly when a renderer reads the store).
        settingsSpec.registerSection('contentTypes', {
            storeOnly: CONTENT_TYPES_STORE_ONLY,
            apply: (value, ctx = {}) => {
                contentTypes.applySpec(value, { force: ctx.force === true });
                return { cleared: ctx.force ? ['contentTypes'] : [] };
            },
            read: () => Object.values(contentTypes.types()),
        });
    }
    if (shopMode)
        settingsSpec.registerSection('shop.mode', shopMode.section);
    for (const section of SITE_SETTINGS_SECTIONS) {
        if (section === 'shop.mode' && shopMode)
            continue;
        // Nothing reads these yet: they are kept (reported as stored and deferred) for the version that adds their store.
        settingsSpec.registerSection(section, {
            storeOnly: true,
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
