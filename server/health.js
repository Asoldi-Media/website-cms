/**
 * GET /api/cms/health: what a deploy check needs to know about this site, public and never cached.
 * The body is built from an explicit key list. It holds no secret, no personal data and no hub data: the site key
 * appears only as a 12-character fingerprint and the hub only as where its address came from.
 */
import { createHash } from 'crypto';
import { accessSync, constants, existsSync, statSync } from 'fs';
import { join, resolve, sep } from 'path';
import { CONTRACT_VERSION, SEED_VERSION, SHOP_MODES } from './capabilities.js';

/** The only top-level keys the health body may carry. */
export const HEALTH_KEYS = Object.freeze([
    'ok',
    'packageVersion',
    'packageBuild',
    'contractVersion',
    'seedVersion',
    'siteKeyFingerprint',
    'seed',
    'shell',
    'routes',
    'hub',
    'shop',
    'ssr',
    'data',
    'uptimeSec',
]);
/** Where the hub address came from; the address itself is never shown. */
export const HUB_SOURCES = Object.freeze(['env', 'file', 'default', 'unknown']);
const HUB_CHECK_MS = 5 * 60 * 1000;
const HUB_TIMEOUT_MS = 5000;
/** How long the very first request waits for the first hub check before it answers without it. */
export const FIRST_HUB_WAIT_MS = 800;
const DAY_MS = 24 * 60 * 60 * 1000;
/** First 12 hex characters of sha256(site key), or '' without a key. */
export function siteKeyFingerprint(siteKey) {
    const key = String(siteKey ?? '').trim();
    return key ? createHash('sha256').update(key).digest('hex').slice(0, 12) : '';
}
const ssrErrorTimes = [];
/** Count one server-side render error (the health body reports the last 24 hours). */
export function noteSsrError(at = Date.now()) {
    ssrErrorTimes.push(at);
    if (ssrErrorTimes.length > 1000)
        ssrErrorTimes.splice(0, ssrErrorTimes.length - 1000);
}
/** Server-side render errors in the last 24 hours and the time of the last one. */
export function ssrHealth(now = Date.now()) {
    while (ssrErrorTimes.length && ssrErrorTimes[0] < now - DAY_MS)
        ssrErrorTimes.shift();
    const last = ssrErrorTimes[ssrErrorTimes.length - 1];
    return { errors24h: ssrErrorTimes.length, lastErrorAt: last ? new Date(last).toISOString() : null };
}
function pick(body) {
    const out = {};
    for (const key of HEALTH_KEYS) {
        if (Object.prototype.hasOwnProperty.call(body, key))
            out[key] = body[key];
    }
    return out;
}
/** The mode a seed's `setup.sections['shop.mode']` names ('sell', { mode: 'sell' }), or '' when it names none. */
function seedShopMode(seed) {
    const raw = seed?.setup?.sections?.['shop.mode'];
    const mode = String((raw && typeof raw === 'object' ? raw.mode : raw) || '').trim();
    return SHOP_MODES.includes(mode) ? mode : '';
}
/**
 * The shop mode health reports, from what this CMS knows: the seed's `shop.mode` section, else the hub config the CMS
 * last read (`features.ecommerce` on: 'sell', off: 'none'), else '' (not known yet). Never a fixed default.
 */
export function healthShopMode({ seed = null, hubConfig = null } = {}) {
    const fromSeed = seedShopMode(seed);
    if (fromSeed)
        return fromSeed;
    if (hubConfig && typeof hubConfig === 'object' && hubConfig.features && typeof hubConfig.features === 'object')
        return hubConfig.features.ecommerce ? 'sell' : 'none';
    return '';
}
/**
 * `promise`, or `fallback` when it has not settled within `ms`. A background cap (`keepAlive` false) never keeps
 * the process alive; a wait a request is answered after does, so the answer always comes.
 */
function within(promise, ms, fallback, { keepAlive = false } = {}) {
    let timer = null;
    const late = new Promise((resolveLate) => {
        timer = setTimeout(() => resolveLate(fallback), ms);
        if (!keepAlive)
            timer.unref?.();
    });
    return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
}
function shellInfo(seed, publicPath) {
    const file = String(seed?.shell?.file || '');
    if (!file || !publicPath)
        return { present: false, hash: '' };
    const root = resolve(publicPath);
    const full = resolve(root, file);
    const inside = full === root || full.startsWith(root + sep);
    return { present: inside && existsSync(full), hash: String(seed.shell.hash || '') };
}
function routesInfo(seed) {
    const out = {};
    for (const [key, value] of Object.entries(seed?.routes || {})) {
        if (key !== 'aliases' && typeof value === 'string')
            out[key] = value;
    }
    return out;
}
function writable(dataPath) {
    if (!dataPath)
        return false;
    try {
        accessSync(dataPath, constants.W_OK);
        return true;
    }
    catch {
        return false;
    }
}
/**
 * Health for one CMS router. `seed` returns the normalized seed the CMS serves and `seedHash` is the seedFileHash of
 * the bytes that seed was loaded from ('' for a seed passed as an object), so the hash and the other seed fields
 * always describe the same snapshot. `shopMode` returns the shop mode ('' when not known; see healthShopMode).
 * `shop` is the shop module (test mode, test orders, ready payment providers). The hub check is GET <hub>/api/health
 * without the site key, at most once per 5 minutes and one at a time; ready providers and the test order count are
 * read in the same check, each capped at the hub timeout. A request never waits for a refresh: it gets the last
 * result while the next check runs in the background. Only the very first request waits, at most `firstWaitMs`, and
 * otherwise reports the hub as not checked yet (checkedAt null).
 */
export function createHealth({ packageVersion = '0.0.0', packageBuild = 'dev', siteKey = '', hubUrl = '', hubSource = '', seed = () => null, seedHash = '', publicPath = '', dataPath = '', shop = null, shopMode = () => '', fetchImpl = (...args) => fetch(...args), now = () => Date.now(), firstWaitMs = FIRST_HUB_WAIT_MS, hubTimeoutMs = HUB_TIMEOUT_MS } = {}) {
    const hubBase = String(hubUrl || '').trim().replace(/\/+$/, '');
    const source = HUB_SOURCES.includes(hubSource) ? hubSource : 'unknown';
    const notChecked = Object.freeze({ reachable: false, checkedAt: null, at: 0, providersReady: Object.freeze([]), testOrders: 0 });
    let hubState = notChecked;
    // The test order count follows the orders file (its size and time), not the hub check that runs every 5 minutes:
    // a promotion that clears the test orders shows as 0 at once.
    let testCount = { key: '', value: 0 };
    function liveTestOrders(hub) {
        if (!dataPath || !shop?.store?.getAllOrders)
            return hub.testOrders || 0;
        try {
            const info = statSync(join(dataPath, 'cms', 'orders.json'));
            const key = `${info.mtimeMs}:${info.size}`;
            if (key !== testCount.key)
                testCount = { key, value: countTestOrders() };
            return testCount.value;
        }
        catch {
            return hub.testOrders || 0;
        }
    }
    let inFlight = null;
    const loadedSeedHash = String(seedHash || '');
    function countTestOrders() {
        try {
            return (shop?.store?.getAllOrders?.() || []).filter((order) => order && order.test).length;
        }
        catch {
            return 0;
        }
    }
    async function checkHub() {
        const reachable = await (async () => {
            if (!hubBase)
                return false;
            try {
                const res = await within(fetchImpl(`${hubBase}/api/health`, {
                    headers: { Accept: 'application/json' },
                    redirect: 'manual',
                    signal: AbortSignal.timeout(hubTimeoutMs),
                }), hubTimeoutMs, null);
                return Boolean(res) && res.status >= 200 && res.status < 300;
            }
            catch {
                return false;
            }
        })();
        let providersReady;
        try {
            providersReady = shop?.readyProviders ? await within(shop.readyProviders(), hubTimeoutMs, []) : [];
        }
        catch {
            providersReady = [];
        }
        const at = now();
        hubState = {
            reachable,
            checkedAt: hubBase ? new Date(at).toISOString() : null,
            at,
            providersReady: Array.isArray(providersReady) ? [...providersReady] : [],
            testOrders: countTestOrders(),
        };
        return hubState;
    }
    let inFlightSince = 0;
    function refresh() {
        if (!inFlight) {
            inFlightSince = Date.now();
            inFlight = checkHub().finally(() => { inFlight = null; });
        }
        return inFlight;
    }
    function hubCheck() {
        if (hubState.at && now() - hubState.at < HUB_CHECK_MS)
            return Promise.resolve(hubState);
        const pending = refresh();
        if (hubState.at)
            return Promise.resolve(hubState);
        // No result yet: wait for the first check only until `firstWaitMs` after it started.
        const left = firstWaitMs - (Date.now() - inFlightSince);
        if (left <= 0)
            return Promise.resolve(notChecked);
        return within(pending, left, notChecked, { keepAlive: true }).then((state) => state || hubState);
    }
    function shopInfo(hub) {
        let testMode = false;
        try {
            testMode = Boolean(shop?.db?.getSettings?.().orders?.testMode);
        }
        catch {
            // the shop reports what it can
        }
        let mode = '';
        try {
            mode = String(shopMode() || '');
        }
        catch {
            // an unknown mode is reported as ''
        }
        return { mode: SHOP_MODES.includes(mode) ? mode : '', testMode, testOrders: liveTestOrders(hub), providersReady: [...hub.providersReady] };
    }
    async function body() {
        const current = seed() || {};
        const hub = await hubCheck();
        return pick({
            ok: true,
            packageVersion,
            packageBuild,
            contractVersion: CONTRACT_VERSION,
            seedVersion: SEED_VERSION,
            siteKeyFingerprint: siteKeyFingerprint(siteKey),
            seed: {
                version: Number(current.version) || 1,
                hash: loadedSeedHash,
                generatedAt: String(current.generatedAt || ''),
                publishTarget: String(current.publish?.target || ''),
            },
            shell: shellInfo(current, publicPath),
            routes: routesInfo(current),
            hub: { reachable: hub.reachable, source, checkedAt: hub.checkedAt },
            shop: shopInfo(hub),
            ssr: ssrHealth(now()),
            data: { writable: writable(dataPath) },
            uptimeSec: Math.round(process.uptime()),
        });
    }
    return { body, hubCheck };
}
/** Mount GET /health on the CMS router (served at /api/cms/health). */
export function mountHealth(router, options = {}) {
    const health = createHealth(options);
    router.get('/health', async (_req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            res.json(await health.body());
        }
        catch {
            res.status(500).json({ ok: false });
        }
    });
    return health;
}
