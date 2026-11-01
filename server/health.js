/**
 * GET /api/cms/health: what a deploy check needs to know about this site, public and never cached.
 * The body is built from an explicit key list. It holds no secret, no personal data and no hub data: the site key
 * appears only as a 12-character fingerprint and the hub only as where its address came from.
 */
import { createHash } from 'crypto';
import { accessSync, constants, existsSync, readFileSync } from 'fs';
import { resolve, sep } from 'path';
import { CONTRACT_VERSION, SEED_VERSION } from './capabilities.js';
import { resolveSiteSeedFile, seedFileHash } from './site-seed.js';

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
function seedFileInfo(siteSeedPath) {
    const file = resolveSiteSeedFile({ siteSeedPath });
    if (!file)
        return '';
    try {
        return seedFileHash(readFileSync(file));
    }
    catch {
        return '';
    }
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
 * Health for one CMS router. `seed` returns the normalized seed; `shop` is the shop module (test mode, test orders,
 * ready payment providers). The hub check is GET <hub>/api/health without the site key, at most once per 5 minutes
 * and one at a time; ready providers are read in the same check.
 */
export function createHealth({ packageVersion = '0.0.0', packageBuild = 'dev', siteKey = '', hubUrl = '', hubSource = '', seed = () => null, siteSeedPath = '', seedFromFile = true, publicPath = '', dataPath = '', shop = null, shopMode = () => 'sell', fetchImpl = (...args) => fetch(...args), now = () => Date.now() } = {}) {
    const hubBase = String(hubUrl || '').trim().replace(/\/+$/, '');
    const source = HUB_SOURCES.includes(hubSource) ? hubSource : 'unknown';
    let hubState = { reachable: false, checkedAt: null, at: 0, providersReady: [] };
    let inFlight = null;
    async function checkHub() {
        const reachable = await (async () => {
            if (!hubBase)
                return false;
            try {
                const res = await fetchImpl(`${hubBase}/api/health`, {
                    headers: { Accept: 'application/json' },
                    redirect: 'manual',
                    signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
                });
                return res.status >= 200 && res.status < 300;
            }
            catch {
                return false;
            }
        })();
        let providersReady;
        try {
            providersReady = shop?.readyProviders ? await shop.readyProviders() : [];
        }
        catch {
            providersReady = [];
        }
        const at = now();
        hubState = { reachable, checkedAt: hubBase ? new Date(at).toISOString() : null, at, providersReady: Array.isArray(providersReady) ? [...providersReady] : [] };
        return hubState;
    }
    function hubCheck() {
        if (hubState.at && now() - hubState.at < HUB_CHECK_MS)
            return Promise.resolve(hubState);
        if (!inFlight)
            inFlight = checkHub().finally(() => { inFlight = null; });
        return inFlight;
    }
    function shopInfo(providersReady) {
        let testMode = false;
        let testOrders = 0;
        try {
            testMode = Boolean(shop?.db?.getSettings?.().orders?.testMode);
            testOrders = (shop?.store?.getAllOrders?.() || []).filter((order) => order && order.test).length;
        }
        catch {
            // the shop reports what it can
        }
        return { mode: String(shopMode() || ''), testMode, testOrders, providersReady };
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
                hash: seedFromFile ? seedFileInfo(siteSeedPath) : '',
                generatedAt: String(current.generatedAt || ''),
                publishTarget: String(current.publish?.target || ''),
            },
            shell: shellInfo(current, publicPath),
            routes: routesInfo(current),
            hub: { reachable: hub.reachable, source, checkedAt: hub.checkedAt },
            shop: shopInfo(hub.providersReady),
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
