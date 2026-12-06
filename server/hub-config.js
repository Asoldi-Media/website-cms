/**
 * Hub config cache for one site: the answer of the hub's GET /api/hub/site-config, kept in memory
 * and on disk.
 *
 *  - In memory for `ttlMs` (60 s). After that the cached answer is still served while one fetch
 *    runs in the background (stale-while-revalidate); concurrent callers share that one fetch.
 *  - Cold start: when a last good answer is on disk, the first call serves it at once (stale) and
 *    starts one fetch in the background, so a slow hub never holds up the first requests after a
 *    restart. Only a site with nothing saved waits for its first answer (as before the cache).
 *  - Last known good: every valid answer (status 200, a JSON object) is written atomically to
 *    {dataPath}/cms/private/state/hub-config.json, without the one-shot fields (pendingAdmin,
 *    pendingSettings, clientAdmin). When the hub fails, the last good answer is served and marked
 *    stale, also after a restart. `fallback()` is used only when there is no last good answer.
 *  - The saved answer carries a tag of the hub origin and site key (a hash, not the key); a file
 *    written for another site or hub is ignored, so a reused data folder never serves it.
 *  - A reachable hub that answers 404 (the site is no longer on the hub) keeps the saved answer
 *    in use for `notFoundDropMs` (7 days) from the first 404; the first 404 answer after that drops
 *    the saved answer and the fallback is served. A good answer ends the 404 period. Its start is
 *    kept in the saved file, so a restart does not reset it. Only an actual 404 answer drops the
 *    saved answer, never the clock alone or another failure: a restart during a long outage still
 *    serves it.
 *  - A failed fetch is retried at most once per `ttlMs`, so a hub that is down is not asked on
 *    every request.
 *  - Local source: {dataPath}/cms/dev-hub-config.json stands in for the hub only when there is no
 *    hub address and the CMS runs in local mode (CMS_LOCAL_OPEN=1 or the dev server). On any other
 *    start the file is ignored with a warning, so a stray file on a server cannot grant features.
 *  - onChange(fn): fn({ config, raw, previous, changed, source }) runs after every good answer
 *    is stored (peek() already returns it) and before refresh() resolves. `raw` still has the
 *    one-shot fields; `changed` says whether the answer differs from the last one. A failing
 *    listener is logged and never stops the answer.
 */
import { existsSync, readFileSync, rmSync, statSync } from 'fs';
import { createHash } from 'crypto';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';

export const HUB_CONFIG_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 10_000;
/** How long a reachable hub may answer 404 before the saved answer is dropped. */
export const HUB_NOT_FOUND_DROP_MS = 7 * 24 * 60 * 60 * 1000;
const LKG_VERSION = 1;
/** Fields of a hub answer that are acted on once and never written to disk. */
export const ONE_SHOT_FIELDS = Object.freeze(['pendingAdmin', 'pendingSettings', 'clientAdmin']);

/** {dataPath}/cms/private/state/hub-config.json: the last good hub answer. */
export function hubConfigPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'hub-config.json');
}

/** The tag of a hub origin and site key kept with the saved answer (a hash; the key itself is never written). */
export function hubConfigSiteTag(hubUrl, siteKey) {
    let origin = String(hubUrl || '').replace(/\/$/, '');
    try {
        origin = new URL(origin).origin;
    }
    catch { /* not a URL: the text as it is */ }
    return createHash('sha256').update(`${origin}\n${String(siteKey || '')}`).digest('hex').slice(0, 24);
}

/** {dataPath}/cms/dev-hub-config.json: the local stand-in for the hub (local mode only). */
export function devHubConfigPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'dev-hub-config.json');
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The answer without the one-shot fields. */
export function withoutOneShotFields(raw) {
    const out = { ...raw };
    for (const field of ONE_SHOT_FIELDS)
        delete out[field];
    return out;
}

function stableKey(value) {
    const seen = (v) => {
        if (Array.isArray(v))
            return v.map(seen);
        if (isPlainObject(v))
            return Object.fromEntries(Object.keys(v).sort().map((k) => [k, seen(v[k])]));
        return v;
    };
    return JSON.stringify(seen(value));
}

/**
 * Hub config cache. `prepare(raw)` turns a hub answer into the config the routes use;
 * `fallback()` gives the config without any hub answer. `clock`, `fetchImpl`, `timeoutMs` and
 * `notFoundDropMs` are for tests. Returns { get, peek, refresh, answered, onChange, status, current, linked }.
 */
export function createHubConfig({ hubUrl, siteKey, dataPath, ttlMs = HUB_CONFIG_TTL_MS, localMode = false, fetchImpl = fetch, fallback = () => ({}), prepare = (raw) => raw, clock = () => Date.now(), log = console, timeoutMs = FETCH_TIMEOUT_MS, notFoundDropMs = HUB_NOT_FOUND_DROP_MS } = {}) {
    const linked = Boolean(hubUrl && siteKey);
    const base = String(hubUrl || '').replace(/\/$/, '');
    const lkgFile = hubConfigPath(dataPath);
    const siteTag = hubConfigSiteTag(base, siteKey);
    const devFile = devHubConfigPath(dataPath);
    const listeners = [];
    /** { config, at, source: 'hub'|'lkg'|'local', stale, key, savedAt } */
    let current = null;
    let inFlight = null;
    let attempted = false;
    let nextAttemptAt = 0;
    let lastError = null;
    let warnedDevFile = false;
    let warnedOtherSite = false;
    let local = null; // { mtimeMs, config }
    /** When a reachable hub first answered 404 since the last good answer (ms), or null. */
    let notFoundSince = null;

    async function notify(event) {
        for (const fn of listeners) {
            try {
                await fn(event);
            }
            catch (error) {
                log.warn?.(`[cms] A hub config listener failed: ${error?.message || error}`);
            }
        }
    }

    /** The saved file when it is this site's (throws when it cannot be read). */
    function readSaved() {
        if (!existsSync(lkgFile))
            return null;
        const saved = JSON.parse(readFileSync(lkgFile, 'utf8'));
        if (!isPlainObject(saved?.config))
            return null;
        if (saved.site !== siteTag) {
            if (!warnedOtherSite) {
                warnedOtherSite = true;
                log.warn?.('[cms] The saved hub config was written for another site or hub address; it is not used.');
            }
            return null;
        }
        return saved;
    }

    function readLkg() {
        try {
            const saved = readSaved();
            if (!saved)
                return null;
            const since = Date.parse(saved.notFoundSince || '');
            if (Number.isFinite(since)) {
                notFoundSince = notFoundSince === null ? since : Math.min(notFoundSince, since);
                // Remembered so the next actual 404 counts from the first one; the clock alone never drops the answer.
            }
            return { config: prepare(saved.config), at: clock(), source: 'lkg', stale: true, key: stableKey(saved.config), savedAt: saved.savedAt || null };
        }
        catch (error) {
            log.warn?.(`[cms] The saved hub config could not be read (${error?.code || error?.message || 'error'}).`);
            return null;
        }
    }

    function writeLkg(kept, { savedAt = new Date(clock()).toISOString(), notFound = null } = {}) {
        try {
            writeJsonAtomic(lkgFile, { v: LKG_VERSION, site: siteTag, savedAt, config: kept, ...(notFound !== null ? { notFoundSince: new Date(notFound).toISOString() } : {}) });
            return savedAt;
        }
        catch (error) {
            log.warn?.(`[cms] The hub config could not be saved (${error?.code || 'error'}).`);
            return null;
        }
    }

    async function fetchAnswer() {
        const url = `${base}/api/hub/site-config?site_key=${encodeURIComponent(siteKey)}`;
        // x-site-key is the preferred channel; ?site_key= stays for hubs that only read the query.
        const response = await fetchImpl(url, {
            headers: { Accept: 'application/json', 'x-site-key': siteKey },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status !== 200) {
            await response.body?.cancel?.().catch?.(() => { });
            throw Object.assign(new Error(`hub answered ${response.status}`), { status: response.status });
        }
        let raw;
        try {
            raw = await response.json();
        }
        catch {
            throw Object.assign(new Error('hub answer is not JSON'), { status: 200 });
        }
        if (!isPlainObject(raw))
            throw Object.assign(new Error('hub answer is not an object'), { status: 200 });
        return raw;
    }

    function serve() {
        if (current)
            return current.config;
        const lkg = readLkg();
        if (lkg) {
            current = lkg;
            return current.config;
        }
        return fallback();
    }

    /** One fetch at a time; resolves to the config to serve (never rejects). */
    function refresh() {
        if (!linked)
            return Promise.resolve(localConfig());
        if (inFlight)
            return inFlight;
        attempted = true;
        inFlight = (async () => {
            try {
                const raw = await fetchAnswer();
                const kept = withoutOneShotFields(raw);
                const key = stableKey(kept);
                const config = prepare(raw);
                const previous = current?.config || null;
                const changed = !current || current.source !== 'hub' || current.key !== key;
                const savedAt = changed || notFoundSince !== null || !existsSync(lkgFile) ? writeLkg(kept) : current.savedAt;
                // Stored before listeners so peek() during onChange is this answer. A listener that
                // only called peek() used to act on the previous one (the Conversions API switch).
                current = { config, at: clock(), source: 'hub', stale: false, key, savedAt };
                notFoundSince = null;
                lastError = null;
                nextAttemptAt = 0;
                await notify({ config, raw, previous, changed, source: 'hub' });
                return config;
            }
            catch (error) {
                lastError = { at: new Date(clock()).toISOString(), status: error?.status ?? null, message: String(error?.message || error).slice(0, 200) };
                nextAttemptAt = clock() + ttlMs;
                if (current)
                    current = { ...current, stale: true };
                if (error?.status === 404)
                    notFoundFor();
                return serve();
            }
            finally {
                inFlight = null;
            }
        })();
        return inFlight;
    }

    /**
     * The hub answered 404: note when that started (in the saved file too, so a restart keeps it)
     * and drop the saved answer once it has lasted `notFoundDropMs`.
     */
    function notFoundFor() {
        const now = clock();
        let saved = null;
        try {
            saved = readSaved();
        }
        catch { /* unreadable: nothing to keep */ }
        const fileSince = Date.parse(saved?.notFoundSince || '');
        if (notFoundSince === null)
            notFoundSince = Number.isFinite(fileSince) ? fileSince : now;
        else if (Number.isFinite(fileSince))
            notFoundSince = Math.min(notFoundSince, fileSince);
        if (now - notFoundSince >= notFoundDropMs) {
            if (current || saved)
                log.warn?.(`[cms] The hub has answered 404 for this site since ${new Date(notFoundSince).toISOString()}; the saved hub config is dropped and the built-in defaults apply.`);
            current = null;
            try {
                rmSync(lkgFile, { force: true });
            }
            catch { /* the next 404 tries again */ }
            return;
        }
        if (saved && !Number.isFinite(fileSince))
            writeLkg(saved.config, { savedAt: saved.savedAt || new Date(now).toISOString(), notFound: notFoundSince });
    }

    async function localConfig() {
        if (!existsSync(devFile))
            return fallback();
        if (hubUrl || !localMode) {
            if (!warnedDevFile) {
                warnedDevFile = true;
                log.warn?.(`[cms] Ignoring ${devFile}: it is used only in local mode without a hub address.`);
            }
            return fallback();
        }
        let mtimeMs;
        try {
            mtimeMs = statSync(devFile).mtimeMs;
        }
        catch {
            return fallback();
        }
        if (local && local.mtimeMs === mtimeMs)
            return local.config;
        try {
            const raw = JSON.parse(readFileSync(devFile, 'utf8'));
            if (!isPlainObject(raw))
                throw new Error('not an object');
            const config = prepare(raw);
            const previous = local?.config || null;
            local = { mtimeMs, config };
            await notify({ config, raw, previous, changed: true, source: 'local' });
            return config;
        }
        catch (error) {
            log.warn?.(`[cms] ${devFile} could not be read (${error?.message || 'error'}); using the built-in defaults.`);
            local = null;
            return fallback();
        }
    }

    /**
     * The config to use now. Fresh enough: from memory. Older: from memory while one fetch runs in
     * the background. The first call serves the saved answer at once when there is one (and fetches
     * in the background); without one it waits for the hub, and so does every call that comes while
     * that first fetch runs. `fresh: true` waits for a new answer (one fetch shared by concurrent
     * callers), and still gets the last good one when the hub fails.
     */
    async function get({ fresh = false } = {}) {
        if (!linked)
            return localConfig();
        if (fresh)
            return refresh();
        if (!attempted) {
            if (!current)
                current = readLkg();
            if (!current)
                return refresh();
            void refresh();
            return current.config;
        }
        if (!current && inFlight)
            return inFlight;
        const now = clock();
        if (current && !current.stale && now - current.at < ttlMs)
            return current.config;
        if (now >= nextAttemptAt && (!current || now - current.at >= ttlMs || current.stale))
            void refresh();
        return serve();
    }

    /**
     * The config without waiting: from memory, else the saved answer (loaded, marked stale), else
     * null for a linked site that has never had an answer. An unlinked site gets its local config
     * when it has been read, else the fallback (null while a local file waits to be read).
     */
    function peek() {
        if (linked) {
            if (!current)
                current = readLkg();
            return current?.config || null;
        }
        if (local)
            return local.config;
        return existsSync(devFile) && !hubUrl && localMode ? null : fallback();
    }

    /**
     * True when `config` is the answer of the last hub fetch, that fetch succeeded and it is less
     * than `ttlMs` old: what a heartbeat may report as applied (never a cached or saved answer
     * after a failed fetch).
     */
    function answered(config) {
        return linked && Boolean(config) && current?.config === config && current.source === 'hub' && !current.stale && clock() - current.at < ttlMs;
    }

    return {
        linked,
        get,
        peek,
        refresh,
        answered,
        /** The cached config without asking the hub (null before the first answer). */
        current: () => (linked ? current?.config || null : local?.config || null),
        onChange(fn) {
            if (typeof fn === 'function')
                listeners.push(fn);
        },
        /** { source, stale, at, savedAt, lastError } for diagnostics and tests. */
        status() {
            return {
                linked,
                source: linked ? current?.source || (attempted ? 'fallback' : null) : local ? 'local' : 'fallback',
                stale: linked ? Boolean(current?.stale) || (attempted && !current) : false,
                at: current ? new Date(current.at).toISOString() : null,
                savedAt: current?.savedAt || null,
                notFoundSince: notFoundSince === null ? null : new Date(notFoundSince).toISOString(),
                lastError,
            };
        },
        get lastError() {
            return lastError;
        },
    };
}
