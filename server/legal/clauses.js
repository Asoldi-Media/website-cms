/**
 * The processor clauses of the hub: the part of the privacy page in which the supplier of this website
 * (Asoldi) appears as processor. One source: the hub writes the texts, this CMS reads them when it generates
 * the pages and keeps the last answer.
 *
 *   GET {hub}/api/hub/legal/clauses?language=nb|en&features=<effective feature keys>
 *
 * The call carries the site key and the site credential (`fetchImpl` is the hub fetch that adds it). The hub
 * answers 404 { code: 'disabled' } while its switch for the route is off; that counts as offline, like a
 * network failure, a 401 or any other answer that is not a well-formed 200: the last cached answer for the
 * language stays in use and nothing else changes. With no cache the pages are generated without the section.
 *
 * The cache is {dataPath}/cms/legal-clauses.json, one entry per language. A 200 replaces the entry; nothing
 * else writes it.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from '../atomic-write.js';

export const CLAUSE_TIMEOUT_MS = 5000;
const LANGUAGES = ['nb', 'en'];

export function clauseCachePath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'legal-clauses.json');
}

function readCache(file) {
    try {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        return raw && typeof raw === 'object' && raw.languages && typeof raw.languages === 'object' ? raw : { languages: {} };
    } catch {
        return { languages: {} };
    }
}

/** True for an answer the CMS may print: ok, a mode, a hash and clause rows with text. */
export function wellFormedAnswer(body) {
    if (!body || typeof body !== 'object' || body.ok !== true) return false;
    if (body.mode !== 'shadow' && body.mode !== 'auto') return false;
    if (typeof body.hash !== 'string' || !body.hash) return false;
    if (!Array.isArray(body.clauses) || !Array.isArray(body.subprocessors)) return false;
    return body.clauses.every((row) => row && typeof row.id === 'string' && typeof row.title === 'string' && Array.isArray(row.paragraphs) && row.paragraphs.every((x) => typeof x === 'string'));
}

/**
 * @param {object} options
 * @param {string} options.dataPath
 * @param {string} [options.hubUrl]
 * @param {string} [options.siteKey]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.clock]
 * @param {number} [options.timeoutMs]
 */
export function createClauseSource({ dataPath, hubUrl = '', siteKey = '', fetchImpl = (...args) => globalThis.fetch(...args), clock = () => Date.now(), timeoutMs = CLAUSE_TIMEOUT_MS } = {}) {
    const file = clauseCachePath(dataPath);

    /** The cached answer for a language, or null. Synchronous; the pages are generated from this. */
    function cached(language) {
        const lang = LANGUAGES.includes(language) ? language : 'nb';
        const entry = readCache(file).languages[lang];
        return entry && wellFormedAnswer(entry.answer) ? { ...entry.answer, fetchedAt: entry.fetchedAt } : null;
    }

    /**
     * Ask the hub and, on a well-formed 200, replace the cache entry. Resolves { source, answer } where source
     * is 'hub', 'cache' (the hub could not answer; the last answer stays) or 'none' (neither).
     * `reason` says why the hub's answer was not used.
     */
    async function refresh({ language = 'nb', features = [] } = {}) {
        const lang = LANGUAGES.includes(language) ? language : 'nb';
        const base = String(hubUrl || '').replace(/\/+$/, '');
        const fallback = (reason) => {
            const answer = cached(lang);
            return { source: answer ? 'cache' : 'none', answer, reason };
        };
        if (!base) return fallback('no-hub');
        const keys = [...new Set((Array.isArray(features) ? features : []).map((key) => String(key)))].sort();
        const query = new URLSearchParams({ language: lang, features: keys.join(',') });
        let response;
        try {
            response = await fetchImpl(`${base}/api/hub/legal/clauses?${query.toString()}`, {
                method: 'GET',
                headers: { Accept: 'application/json', 'x-site-key': String(siteKey || '') },
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch {
            return fallback('unreachable');
        }
        if (response.status === 404) return fallback('disabled');
        if (response.status !== 200) return fallback(`status-${response.status}`);
        let body;
        try {
            body = await response.json();
        } catch {
            return fallback('bad-answer');
        }
        if (!wellFormedAnswer(body)) return fallback('bad-answer');
        const current = readCache(file);
        const fetchedAt = new Date(clock()).toISOString();
        mkdirSync(dirname(file), { recursive: true });
        writeJsonAtomic(file, { languages: { ...current.languages, [lang]: { fetchedAt, features: keys, answer: body } } });
        return { source: 'hub', answer: { ...body, fetchedAt }, reason: '' };
    }

    return { cached, refresh, path: file, exists: () => existsSync(file) };
}
