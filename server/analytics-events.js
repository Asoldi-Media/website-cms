/** Append-only first-party analytics events stored next to the other CMS JSON. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'fs';
import { createHmac, randomBytes } from 'crypto';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { zonedDate } from './scheduler.js';
function dayKey(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}
const DEVICE_CLASSES = ['desktop', 'mobile', 'tablet'];
/** desktop, mobile or tablet from a user agent. The user agent itself is never stored. */
export function deviceClassOf(ua = '') {
    const text = String(ua || '').toLowerCase();
    if (/ipad|tablet/.test(text))
        return 'tablet';
    if (/mobi|iphone|android/.test(text))
        return 'mobile';
    return 'desktop';
}
/** A coarse browser family. It only goes into a daily hash, so two browsers behind one address stay apart. */
export function uaFamilyOf(ua = '') {
    const text = String(ua || '').toLowerCase();
    const browser = /edg\//.test(text) ? 'edge' : /opr\/|opera/.test(text) ? 'opera' : /firefox|fxios/.test(text) ? 'firefox' : /chrome|crios/.test(text) ? 'chrome' : /safari/.test(text) ? 'safari' : 'other';
    const os = /windows/.test(text) ? 'win' : /iphone|ipad|ios/.test(text) ? 'ios' : /android/.test(text) ? 'android' : /mac os/.test(text) ? 'mac' : /linux/.test(text) ? 'linux' : 'other';
    return `${browser}-${os}-${deviceClassOf(ua)}`;
}
export const SESSION_GAP_MS = 30 * 60 * 1000;
const MAX_TRACKED_VISITORS = 20000;
/**
 * Visitor and session keys made on the server, so the browser stores nothing.
 *
 * visitor = HMAC(daySalt, ipHash + uaFamily + siteKey). The salt is new each Oslo day and the file that
 * holds it is overwritten when the day changes, so yesterday's keys cannot be linked to today's. A session
 * is the visitor's key plus a counter that moves on after 30 minutes without an event (the counters live
 * in memory: a restart can merge two visits of one visitor on the same day).
 */
export function createVisitorKeys({ dataPath, siteKey = '', ipHash = (ip) => String(ip || ''), now = () => Date.now() } = {}) {
    const dir = join(dataPath, 'cms', 'private');
    const file = join(dir, 'analytics-day-salt.json');
    let salt = { day: '', value: '' };
    const sessions = new Map();
    /** Delete a stored salt that belongs to an earlier day, so it is not kept past the day it served. */
    function purgeStale(at = now()) {
        try {
            const stored = JSON.parse(readFileSync(file, 'utf8'));
            if (!stored || stored.day !== zonedDate(at))
                rmSync(file, { force: true });
        }
        catch { /* no file, or unreadable: nothing to keep */ }
    }
    purgeStale();
    const timer = setInterval(() => purgeStale(), 30 * 60 * 1000);
    timer.unref?.();
    function currentSalt(at) {
        const day = zonedDate(at);
        if (salt.day === day)
            return salt.value;
        let stored = null;
        try {
            stored = JSON.parse(readFileSync(file, 'utf8'));
        }
        catch { /* first use of the day */ }
        if (stored && stored.day === day && typeof stored.value === 'string' && stored.value.length >= 32) {
            salt = { day, value: stored.value };
        }
        else {
            salt = { day, value: randomBytes(32).toString('hex') };
            try {
                mkdirSync(dir, { recursive: true });
                writeJsonAtomic(file, salt);
            }
            catch { /* keep it in memory only */ }
        }
        sessions.clear();
        return salt.value;
    }
    /** { visitorId, sessionId, device, at } for one request. */
    function keysFor({ ip = '', ua = '' } = {}) {
        const at = now();
        const value = currentSalt(at);
        const base = createHmac('sha256', value).update(`${ipHash(ip)}|${uaFamilyOf(ua)}|${siteKey}`).digest('hex');
        const visitorId = base.slice(0, 32);
        let state = sessions.get(visitorId);
        if (!state) {
            if (sessions.size >= MAX_TRACKED_VISITORS) {
                for (const [key, row] of sessions)
                    if (at - row.last > SESSION_GAP_MS)
                        sessions.delete(key);
                if (sessions.size >= MAX_TRACKED_VISITORS)
                    sessions.clear();
            }
            state = { n: 0, last: at };
            sessions.set(visitorId, state);
        }
        else if (at - state.last > SESSION_GAP_MS) {
            state.n += 1;
        }
        state.last = at;
        const sessionId = createHmac('sha256', value).update(`${base}|${state.n}`).digest('hex').slice(0, 32);
        return { visitorId, sessionId, device: deviceClassOf(ua), at };
    }
    return { keysFor, purgeStale };
}
/** Read and append first-party analytics events for one site. */
export function createAnalyticsEventStore(dataPath) {
    const dir = join(dataPath, 'cms', 'analytics-events');
    function ensure() {
        if (!existsSync(dir))
            mkdirSync(dir, { recursive: true });
    }
    function fileFor(day) {
        ensure();
        return join(dir, `${day}.jsonl`);
    }
    function append(events = []) {
        const rows = Array.isArray(events) ? events : [events];
        const groups = new Map();
        for (const event of rows) {
            if (!event || typeof event !== 'object')
                continue;
            const at = Date.parse(event.at || event.timestamp || '') || Date.now();
            const day = dayKey(at);
            if (!groups.has(day))
                groups.set(day, []);
            groups.get(day).push({
                type: String(event.type || 'pageview'),
                visitorId: String(event.visitorId || '').slice(0, 80),
                sessionId: String(event.sessionId || '').slice(0, 80),
                device: DEVICE_CLASSES.includes(event.device) ? event.device : event.ua ? deviceClassOf(event.ua) : '',
                path: String(event.path || '/').slice(0, 300),
                href: String(event.href || '').slice(0, 300),
                referrer: String(event.referrer || '').slice(0, 500),
                host: String(event.host || '').slice(0, 200),
                ms: Number(event.ms) || 0,
                at: new Date(at).toISOString(),
            });
        }
        let accepted = 0;
        for (const [day, list] of groups) {
            appendFileSync(fileFor(day), `${list.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
            accepted += list.length;
        }
        return accepted;
    }
    function read(fromMs, toMs) {
        ensure();
        const fromDay = dayKey(fromMs);
        const toDay = dayKey(toMs);
        const files = readdirSync(dir).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort();
        const out = [];
        for (const name of files) {
            const day = name.slice(0, 10);
            if (day < fromDay || day > toDay)
                continue;
            const text = readFileSync(join(dir, name), 'utf8');
            for (const line of text.split('\n')) {
                if (!line.trim())
                    continue;
                try {
                    const row = JSON.parse(line);
                    const at = Date.parse(row.at || '');
                    if (!Number.isFinite(at) || at < fromMs || at > toMs)
                        continue;
                    out.push(row);
                }
                catch {
                    // skip
                }
            }
        }
        return out;
    }
    return { append, read };
}
