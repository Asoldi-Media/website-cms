/**
 * Client feature toggles and the resolved feature tree for this site.
 *
 * The owner's own on/off choices live in {dataPath}/cms/features.json:
 *   { rev, enabled: { key: boolean }, updatedAt, by, migratedFrom, migration, history: [...] }
 * Only keys the registry gives the client (scope 'client'), that the plan includes and that Asoldi
 * has not locked can be set (PUT /api/cms/features). Everything else comes from the hub.
 *
 * Resolution (features.js resolveFeatures):
 *  - a hub that sends `featureTree` gives the services, the plan, the entitled keys (with its
 *    registry version), the agency defaults, values and locks;
 *  - an older hub, the local fallback and the dev server give the 7 legacy flags, which map to
 *    services through bundles (treeInputFromLegacy). An agency spec from the site seed's setup
 *    block is merged under them with mergeFeatureSpecs, never in place of them.
 *
 * First run (no features.json): the toggles are written once from the data the site already has,
 * so no owner loses a menu item they used, and a site that existed before keeps new automatic email
 * off (the welcome, win-back and checkout-started keys are written as false). A brand-new site
 * follows the registry defaults. The same function is the 2.3.0 data migration (migrations.js).
 */
import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { isTempName, writeJsonAtomic } from './atomic-write.js';
import { cmsPackageVersion } from './capabilities.js';
import { isSignInFileName } from './secret.js';
import { FEATURE_NODES, mergeFeatureSpecs, normalizeFeatureKey, resolveFeatures, treeInputFromLegacy } from './features.js';
import { NO_EVENTS } from './events.js';

export const FEATURES_FILE = 'features.json';
const HISTORY_MAX = 50;
/**
 * The train that wrote the first-run toggles (the 2.3.0 features migration). The first-run writer asks
 * whether the site existed before this train, however late it runs (a locked or failed boot can delay it).
 */
export const FIRST_RUN_TRAIN = '2.3.0';
/** Keys written off for a site that existed before the feature tree, so no new email starts on its own. */
export const EXISTING_SITE_OFF_KEYS = Object.freeze(['email.automations.welcome', 'email.automations.winback', 'email.notifications.checkoutStarted']);
/** Shop module switches of earlier versions and the feature key that replaces each. */
export const MODULE_KEYS = Object.freeze({
    bookings: 'shop.bookings',
    discounts: 'shop.discounts',
    giftcards: 'shop.giftcards',
    subscriptions: 'shop.subscriptions',
    reviews: 'reviews.onsite',
    abandoned: 'email.automations.abandonedCart',
});
const NODE_BY_KEY = new Map(FEATURE_NODES.map((node) => [node.key, node]));

/** {dataPath}/cms/features.json */
export function featuresPath(dataPath) {
    return join(String(dataPath || ''), 'cms', FEATURES_FILE);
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

function count(value) {
    return Array.isArray(value) ? value.length : 0;
}

/** The stored toggles, normalized. */
export function readFeatureState(dataPath) {
    const raw = readJson(featuresPath(dataPath), null);
    const enabled = {};
    for (const [key, value] of Object.entries(isPlainObject(raw?.enabled) ? raw.enabled : {})) {
        const real = normalizeFeatureKey(key);
        if (NODE_BY_KEY.has(real) && typeof value === 'boolean')
            enabled[real] = value;
    }
    return {
        exists: Boolean(raw),
        rev: Number.isInteger(raw?.rev) && raw.rev >= 0 ? raw.rev : 0,
        enabled,
        updatedAt: raw?.updatedAt || null,
        by: raw?.by || '',
        migratedFrom: raw?.migratedFrom || null,
        migration: isPlainObject(raw?.migration) ? raw.migration : null,
        history: Array.isArray(raw?.history) ? raw.history.slice(-HISTORY_MAX) : [],
    };
}

/**
 * JSON files in cms/ that are not the owner's data: the toggles themselves, the local stand-in for
 * the hub (written before a local preview starts) and the settings spec's store (written by the
 * spec, not by the owner).
 */
export const NOT_SITE_DATA_FILES = Object.freeze([FEATURES_FILE, 'dev-hub-config.json', 'site-settings.json']);

/**
 * Files directly in cms/private that are not the owner's data: the daily visitor salt (a key that
 * is replaced every day). Sign-in files, temp files and dot files are skipped by their names, and the
 * folders in cms/private (secrets/ and state/) are skipped because they are CMS bookkeeping that a
 * brand-new site also has after its first start.
 */
const PRIVATE_BOOKKEEPING_FILES = Object.freeze(['analytics-day-salt.json']);

/** True when `folder` holds a file that passes `keep(name)`. A missing or unreadable folder holds none. */
function folderHasFile(folder, keep) {
    try {
        return readdirSync(folder, { withFileTypes: true }).some((entry) => entry.isFile() && keep(entry.name));
    }
    catch {
        return false;
    }
}

/**
 * The migration ledger file (cms/private/state/migrations.json, see migrationsLedgerPath in
 * migrations.js; read here without importing it because migrations.js imports this file).
 */
function readLedgerFile(dataPath) {
    return readJson(join(String(dataPath || ''), 'cms', 'private', 'state', 'migrations.json'), null);
}

/** -1, 0 or 1 for x.y.z versions a and b (pre-release tags ignored), or null when either is not a version. */
function compareVersions(a, b) {
    const left = versionParts(a);
    const right = versionParts(b);
    if (!left || !right)
        return null;
    for (let i = 0; i < 3; i += 1) {
        if (left[i] !== right[i])
            return left[i] < right[i] ? -1 : 1;
    }
    return 0;
}

/**
 * True when the ledger says the site was new at its first boot and that boot ran `version` or a
 * later one: firstBoot { version, hadData: false } (written by runMigrations when it creates the
 * ledger, before any migration runs and before the site serves). What the site writes after that
 * first boot (the admin file, the email stores, visits) then does not make it an existing site for a
 * retry after a failed boot or for a restore.
 */
function ledgerSaysNew(raw, version) {
    const first = raw?.firstBoot;
    if (!isPlainObject(first) || first.hadData !== false)
        return false;
    const order = compareVersions(first.version, version);
    return order !== null && order >= 0;
}

/**
 * True when the ledger has a run by a package version earlier than `version` that did not fail. A
 * run is appended only when a boot finishes its migrations, so the boot that is still running is not
 * in the ledger yet: a new site's first boot (also when it runs the older-train migrations first) and
 * its later boots on the same version find no earlier run. A restore entry has no version and does
 * not count, and a run with `failed` set left no data behind, so it does not count either. The
 * ledger keeps its last 20 runs only; an earlier run can drop out of it, but the other rules then
 * still hold for a site in use.
 */
function ledgerHasEarlierRun(raw, version) {
    const runs = Array.isArray(raw?.runs) ? raw.runs : [];
    return runs.some((run) => !run?.failed && compareVersions(run?.version, version) === -1);
}

function versionParts(value) {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(value || ''));
    return m ? m.slice(1, 4).map(Number) : null;
}

/**
 * True when the site existed before this version. Any one of these says so:
 *  - a JSON store in cms/ or cms/shop/ other than NOT_SITE_DATA_FILES (an unknown store counts as
 *    data, so an existing site is never taken for a new one);
 *  - a file in cms/analytics-events/ (visit statistics: a brochure site with no orders or saved
 *    content still has them);
 *  - a JSON store in cms/email/ (settings, intents, campaigns) or a file in cms/uploads/ (the media
 *    index and the owner's uploads): a 2.2.x site that goes straight to a later version has them
 *    and no ledger. A new site has neither after its first start;
 *  - a file directly in cms/private/ (what the site made while it was used: change requests,
 *    uploaded download files, archived test orders, ad-conversion queues). The folders secrets/ and
 *    state/ do not count, they exist on a new site after its first start, and neither does
 *    backups (cms/backups is a sibling folder that this check never reads);
 *  - the migration ledger shows a run, that did not fail, by an earlier package version than
 *    `version`. A migration passes its own train, so it asks "did the site exist before my
 *    train?"; a boot that failed and a later fix release then do not make a new site existing.
 *    The default is the version in package.json.
 * One thing overrides all of these: when the ledger's firstBoot says the site had no data at the
 * ledger's creation and that boot ran `version` or later, the site is new, whatever it has written
 * since (the server writes its admin file and email stores a moment after any boot, so a retry after
 * a failed first boot would otherwise see them). Ledgers made before 2.4.1 have no firstBoot and
 * use the rules above.
 * Form submissions and inbox rows are JSON stores in cms/, so the first rule already covers them.
 */
export function siteHadData(dataPath, { version = cmsPackageVersion() } = {}) {
    const ledger = readLedgerFile(dataPath);
    if (ledgerSaysNew(ledger, version))
        return false;
    const dir = join(String(dataPath || ''), 'cms');
    return folderHasFile(dir, (name) => name.endsWith('.json') && !NOT_SITE_DATA_FILES.includes(name))
        || folderHasFile(join(dir, 'shop'), (name) => name.endsWith('.json') && !NOT_SITE_DATA_FILES.includes(name))
        || folderHasFile(join(dir, 'analytics-events'), (name) => !name.startsWith('.') && !isTempName(name))
        || folderHasFile(join(dir, 'email'), (name) => name.endsWith('.json') && !isTempName(name))
        || folderHasFile(join(dir, 'uploads'), (name) => !name.startsWith('.') && !isTempName(name))
        || folderHasFile(join(dir, 'private'), (name) => !name.startsWith('.') && !isTempName(name) && !isSignInFileName(name) && !PRIVATE_BOOKKEEPING_FILES.includes(name))
        || ledgerHasEarlierRun(ledger, version);
}

/**
 * The first-run toggles for a site, from its data. Returns { enabled, reasons, existingSite }.
 * A module switch counts only when the owner set it: true turns the key on, false keeps it off
 * unless the site has data for it (data always wins, so nothing in use disappears).
 */
export function firstRunToggles(dataPath, { version = FIRST_RUN_TRAIN } = {}) {
    const cms = join(String(dataPath || ''), 'cms');
    const shop = join(cms, 'shop');
    const existingSite = siteHadData(dataPath, { version });
    const settings = readJson(join(shop, 'settings.json'), {});
    const modules = isPlainObject(settings?.modules) ? settings.modules : {};
    const products = readJson(join(cms, 'products.json'), []);
    const checkouts = readJson(join(cms, 'checkouts.json'), []);
    const hasData = {
        'shop.discounts': count(readJson(join(shop, 'discounts.json'), [])) > 0,
        'shop.giftcards': count(readJson(join(shop, 'giftcards.json'), [])) > 0,
        'shop.subscriptions': count(readJson(join(shop, 'subscriptions.json'), [])) > 0,
        'shop.bookings': count(readJson(join(shop, 'bookings.json'), [])) > 0 || (Array.isArray(products) && products.some((p) => p?.kind === 'booking')),
        'reviews.onsite': count(readJson(join(shop, 'reviews.json'), [])) > 0,
        'email.automations.abandonedCart': Array.isArray(checkouts) && checkouts.some((row) => row?.consent === true),
    };
    const enabled = {};
    const reasons = {};
    for (const [module, key] of Object.entries(MODULE_KEYS)) {
        const set = modules[module];
        if (hasData[key]) {
            enabled[key] = true;
            reasons[key] = 'data';
        }
        else if (set === true || set === 1) {
            enabled[key] = true;
            reasons[key] = 'module';
        }
        else if (set === false || set === 0) {
            enabled[key] = false;
            reasons[key] = 'module-off';
        }
    }
    if (existingSite) {
        for (const key of EXISTING_SITE_OFF_KEYS) {
            enabled[key] = false;
            reasons[key] = 'existing-site';
        }
    }
    return { enabled, reasons, existingSite, migratedFrom: Object.keys(modules).length ? 'shop.modules' : 'none' };
}

/**
 * Write features.json from firstRunToggles when it does not exist yet (idempotent: an existing
 * file is never changed). Returns { changed, created, existingSite, enabled }.
 */
export function migrateFeatureToggles(dataPath, { now = Date.now(), version = FIRST_RUN_TRAIN } = {}) {
    if (readFeatureState(dataPath).exists)
        return { changed: 0, created: false };
    const first = firstRunToggles(dataPath, { version });
    const at = new Date(now).toISOString();
    writeJsonAtomic(featuresPath(dataPath), {
        rev: 1,
        enabled: first.enabled,
        updatedAt: at,
        by: 'migration',
        migratedFrom: first.migratedFrom,
        migration: { at, existingSite: first.existingSite, reasons: first.reasons },
        history: [{ at, by: 'migration', set: first.enabled }],
    });
    return { changed: 1, created: true, existingSite: first.existingSite, enabled: first.enabled };
}

/** resolveFeatures input from a hub config (featureTree, or the legacy flags), plus an optional seed spec. */
export function featureInputFromConfig(config, { seedSpec = null } = {}) {
    const tree = config?.featureTree;
    if (isPlainObject(tree) && Array.isArray(tree.entitled)) {
        return {
            source: 'hub',
            services: Array.isArray(tree.services) ? tree.services : [],
            tierId: typeof tree.plan === 'string' ? tree.plan : null,
            spec: {
                defaults: isPlainObject(tree.defaults) ? tree.defaults : {},
                values: isPlainObject(tree.values) ? tree.values : {},
                locks: Array.isArray(tree.locks) ? tree.locks : [],
            },
            hubEntitled: tree.entitled,
            hubRegistryVersion: tree.registryVersion,
            catalogType: config?.ecommerceCatalogType || null,
            hubRev: Number.isInteger(tree.rev) ? tree.rev : 0,
        };
    }
    const legacy = treeInputFromLegacy({ features: config?.features, websitePlan: config?.websitePlan, ecommerceCatalogType: config?.ecommerceCatalogType });
    return {
        source: 'legacy',
        services: legacy.services,
        tierId: legacy.tierId,
        spec: mergeFeatureSpecs(legacy.spec, isPlainObject(seedSpec) ? seedSpec : null) || {},
        catalogType: legacy.catalogType,
        hubRev: Number.isInteger(seedSpec?.rev) ? seedSpec.rev : 0,
    };
}

/** 'on', 'off', 'locked' (Asoldi manages it) or 'notEntitled' (not in the plan). */
export function nodeState(node) {
    if (!node.entitled)
        return 'notEntitled';
    if (node.lock)
        return 'locked';
    return node.effective ? 'on' : 'off';
}

/** sha256 of the comma-joined sorted effective keys, as 'sha256:<hex>'. */
export function effectiveHash(effectiveText) {
    return `sha256:${createHash('sha256').update(String(effectiveText || '')).digest('hex')}`;
}

/**
 * Feature store for one site. `events` gets features.changed; `onClientEdit(section)` is told
 * when the owner changes email keys (the settings spec then keeps its hands off them);
 * `seedSpec()` returns the agency spec of the site seed, if any.
 */
export function createFeatureStore({ dataPath, clock = () => Date.now(), events = NO_EVENTS, onClientEdit = () => { }, seedSpec = () => null } = {}) {
    let memo = { key: null, resolved: null };
    let cached = { stamp: null, state: null };

    /** The stored toggles, read again only when the file changed (the guard asks on every request). */
    function state() {
        let stamp = 'missing';
        try {
            const info = statSync(featuresPath(dataPath));
            stamp = `${info.mtimeMs}:${info.size}`;
        }
        catch { /* no file yet */ }
        if (cached.stamp !== stamp || !cached.state)
            cached = { stamp, state: readFeatureState(dataPath) };
        return cached.state;
    }

    /** Resolved tree for a hub config: { resolved, input, state }. Cached until either changes. */
    function resolve(config) {
        const input = featureInputFromConfig(config, { seedSpec: seedSpec() });
        const current = state();
        const key = JSON.stringify([input, current.rev, current.enabled]);
        if (memo.key !== key) {
            const resolved = resolveFeatures({
                services: input.services,
                tierId: input.tierId,
                spec: input.spec,
                client: { enabled: current.enabled },
                catalogType: input.catalogType,
                ...(input.hubEntitled ? { hubEntitled: input.hubEntitled, hubRegistryVersion: input.hubRegistryVersion } : {}),
            });
            memo = { key, resolved, input };
        }
        return { resolved: memo.resolved, input: memo.input, state: current };
    }

    function isEffective(config, key) {
        return resolve(config).resolved.effective.has(normalizeFeatureKey(key));
    }

    /** GET /api/cms/features. */
    function adminPayload(config, { enforcement = 'log' } = {}) {
        const { resolved, input, state: current } = resolve(config);
        const effectiveList = [...resolved.effective].sort();
        return {
            v: resolved.v,
            registryVersion: resolved.registryVersion,
            rev: current.rev,
            clientRev: current.rev,
            featuresRev: input.hubRev,
            source: input.source,
            plan: resolved.tierId || 'custom',
            tier: resolved.tier ?? null,
            services: [...resolved.services],
            enforcement,
            effective: Object.fromEntries(effectiveList.map((key) => [key, true])),
            effectiveList,
            values: { ...resolved.values },
            nodes: resolved.nodes.map((node) => {
                const reg = NODE_BY_KEY.get(node.key);
                return {
                    key: node.key,
                    parent: node.parent,
                    type: node.type,
                    ...(node.values ? { values: node.values } : {}),
                    ...(node.value !== undefined ? { value: node.value } : {}),
                    labelNb: reg?.label?.nb || node.label,
                    labelEn: reg?.label?.en || node.label,
                    hintNb: reg?.hint?.nb || '',
                    hintEn: reg?.hint?.en || '',
                    scope: node.scope,
                    since: node.since,
                    entitled: node.entitled,
                    enabled: node.enabled,
                    effective: node.effective,
                    lock: node.lock,
                    lockText: node.lockText,
                    canToggle: node.canToggle,
                    requires: node.requires,
                    includedFrom: node.includedFrom,
                    state: nodeState(node),
                };
            }),
        };
    }

    /** GET /api/cms/features/public: effective keys and values, no plan data. */
    function publicPayload(config) {
        const { resolved } = resolve(config);
        return { effective: [...resolved.effective].sort(), values: { ...resolved.values } };
    }

    /** The featureTree that GET /config shows: no plan, services or locks. */
    function configTree(config) {
        const { resolved, input, state: current } = resolve(config);
        return { v: resolved.v, registryVersion: resolved.registryVersion, rev: input.hubRev, clientRev: current.rev, effective: [...resolved.effective].sort(), values: { ...resolved.values } };
    }

    /** Heartbeat fields. */
    function report(config) {
        const { resolved, input, state: current } = resolve(config);
        const effective = [...resolved.effective].sort().join(',');
        return { effective, effectiveHash: effectiveHash(effective), featuresRev: input.hubRev, clientFeaturesRev: current.rev };
    }

    /**
     * PUT /api/cms/features body { rev, set: { key: boolean } }. Returns { status, body }:
     * 409 stale_rev, 400 bad_request / unknown_key / bad_value, 403 feature_locked { key, lock }.
     * All or nothing.
     */
    function put(body, { config, actor = {}, enforcement = 'log' } = {}) {
        const current = state();
        if (!isPlainObject(body) || !isPlainObject(body.set) || !Object.keys(body.set).length)
            return { status: 400, body: { code: 'bad_request', message: 'Send { rev, set: { key: true|false } }.' } };
        if (body.rev !== current.rev)
            return { status: 409, body: { code: 'stale_rev', message: 'The features changed meanwhile. Reload and try again.', rev: current.rev } };
        const { resolved } = resolve(config);
        const byKey = new Map(resolved.nodes.map((node) => [node.key, node]));
        const set = {};
        for (const [rawKey, value] of Object.entries(body.set)) {
            const key = normalizeFeatureKey(rawKey);
            const node = byKey.get(key);
            if (!node)
                return { status: 400, body: { code: 'unknown_key', key: rawKey, message: `Unknown feature ${rawKey}.` } };
            if (node.type !== 'bool' || typeof value !== 'boolean')
                return { status: 400, body: { code: 'bad_value', key, message: `${key} takes true or false.` } };
            if (!node.entitled)
                return { status: 403, body: { code: 'feature_locked', key, lock: 'plan', message: node.lockText } };
            if (node.lock || node.scope !== 'client')
                return { status: 403, body: { code: 'feature_locked', key, lock: node.lock || 'agency', message: node.lockText || 'Managed by Asoldi' } };
            set[key] = value;
        }
        const at = new Date(clock()).toISOString();
        const by = String(actor.username || actor.name || 'admin').slice(0, 80);
        const raw = readJson(featuresPath(dataPath), {}) || {};
        const next = {
            ...raw,
            rev: current.rev + 1,
            enabled: { ...current.enabled, ...set },
            updatedAt: at,
            by,
            history: [...current.history, { at, by, sso: actor.sso === true, set }].slice(-HISTORY_MAX),
        };
        writeJsonAtomic(featuresPath(dataPath), next);
        cached = { stamp: null, state: null };
        if (Object.keys(set).some((key) => key.startsWith('email.')))
            onClientEdit('email.features');
        events.emit('features.changed', { rev: next.rev, set, by, sso: actor.sso === true });
        return { status: 200, body: adminPayload(config, { enforcement }) };
    }

    /**
     * Toggles from Asoldi's settings spec (the email section's `features`): written as the site's
     * toggles for client keys the plan includes and Asoldi has not locked. Returns the keys set.
     */
    function applySpecToggles(map, { config, by = 'settings-spec' } = {}) {
        if (!isPlainObject(map))
            return [];
        const { resolved } = resolve(config);
        const byKey = new Map(resolved.nodes.map((node) => [node.key, node]));
        const set = {};
        for (const [rawKey, value] of Object.entries(map)) {
            const key = normalizeFeatureKey(rawKey);
            const node = byKey.get(key);
            if (node && node.type === 'bool' && node.scope === 'client' && node.entitled && typeof value === 'boolean')
                set[key] = value;
        }
        if (!Object.keys(set).length)
            return [];
        const current = state();
        const at = new Date(clock()).toISOString();
        const raw = readJson(featuresPath(dataPath), {}) || {};
        writeJsonAtomic(featuresPath(dataPath), {
            ...raw,
            rev: current.rev + 1,
            enabled: { ...current.enabled, ...set },
            updatedAt: at,
            by,
            history: [...current.history, { at, by, set }].slice(-HISTORY_MAX),
        });
        cached = { stamp: null, state: null };
        events.emit('features.changed', { rev: current.rev + 1, set, by });
        return Object.keys(set);
    }

    return { state, resolve, isEffective, adminPayload, publicPayload, configTree, report, put, applySpecToggles, migrate: () => migrateFeatureToggles(dataPath, { now: clock() }) };
}
