/**
 * Durable event bus.
 *
 *   emit(type, data)  appends { id: 'evt_…', type, at, data } as one line to the outbox
 *                     {dataPath}/cms/private/state/events.jsonl, runs the in-process subscribers and wakes
 *                     the dispatcher. It never throws: a request never fails because of an event.
 *   subscribe(name, { types, handle, durable })
 *     - durable: false  runs synchronously inside emit, in try/catch (audit, caches).
 *     - durable: true   gets every event at least once and in order. Its cursor (the last event id
 *                       it finished) lives in events-cursors.json and moves only after the handler
 *                       resolves. A failing event is retried after 1 min, 5 min, 30 min and 2 h and
 *                       parked after 5 failures, so one bad event never blocks the rest. Handlers
 *                       must be idempotent by evt.id (a crash after the handler and before the
 *                       cursor write delivers that event again).
 *   dispatch()        delivers what durable subscribers have not seen yet: after each emit, at
 *                     boot (catch-up from the cursors) and from the scheduler. One process at a
 *                     time dispatches (a lock file next to the outbox).
 *   compact()         daily: keeps 14 days and never drops an event at or after the lowest cursor
 *                     of a subscriber that is registered (or that took an event in the last 14
 *                     days); older rows of subscribers no longer registered are removed from the
 *                     cursor file. Hard cap 50,000 lines.
 *   eraseEmail(email) blanks an e-mail address in every event that carries it (personal data
 *                     erasure); the events stay, so cursors keep their place.
 *
 * Appends and the rewrites of compact() and eraseEmail() share a short lock (jsonl-file.js), so a
 * line another process appends while the outbox is rewritten is never lost.
 */
import { existsSync, readFileSync } from 'fs';
import { randomBytes } from 'crypto';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { createFileLock } from './file-lock.js';
import { completeLines, createJsonlFile } from './jsonl-file.js';
import { isEventType } from './event-types.js';

export const EVENT_RETRY_DELAYS_MS = Object.freeze([60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000]);
export const EVENT_PARK_AFTER = 5;
export const EVENT_KEEP_DAYS = 14;
export const EVENT_MAX_LINES = 50_000;
const PARKED_MAX = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

/** {dataPath}/cms/private/state/events.jsonl */
export function eventsPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'events.jsonl');
}

/** {dataPath}/cms/private/state/events-cursors.json */
export function eventCursorsPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'events-cursors.json');
}

/**
 * The personal-data entry for the outbox. Checkout, customer, lead and review events carry e-mail
 * addresses. They expire with the compaction (14 days; longer only while a registered subscriber
 * has not taken the event yet, at most 50,000 events). An erasure blanks the address at once with
 * eraseEmail(); an export reads the stores the events came from instead.
 */
export const EVENTS_PERSONAL_DATA_STORE = Object.freeze({
    id: 'events',
    path: 'cms/private/state/events.jsonl',
    fields: Object.freeze(['e-mail addresses in checkout, customer, lead and review events']),
    retention: Object.freeze({ days: EVENT_KEEP_DAYS, action: 'expire', longer: 'while a registered subscriber has not taken the event, at most 50,000 events' }),
    /** The events copy what the shop and lead stores hold; an export reads those. */
    export: () => null,
    /** Erasure: bus.eraseEmail(email) blanks the address now; otherwise it expires with the outbox. */
    erase: () => ({ action: 'redact', method: 'eraseEmail', withinDays: EVENT_KEEP_DAYS }),
});

const busPlugins = [];

/** Work that needs each new bus. The module calls this at load; createEventBus runs it. */
export function onEventBus(plugin) {
    if (typeof plugin === 'function')
        busPlugins.push(plugin);
}

let sequence = 0;
function newEventId(now) {
    sequence = (sequence + 1) % 46656;
    return `evt_${Math.max(0, Math.floor(now)).toString(36).padStart(9, '0')}${sequence.toString(36).padStart(3, '0')}${randomBytes(5).toString('hex')}`;
}

/** Parse outbox text into events (bad lines are skipped). */
export function parseEvents(text) {
    const out = [];
    for (const line of String(text || '').split('\n')) {
        if (!line.trim())
            continue;
        try {
            const evt = JSON.parse(line);
            if (evt && typeof evt.id === 'string' && typeof evt.type === 'string')
                out.push(evt);
        }
        catch { /* a torn line from a crash is skipped */ }
    }
    return out;
}

/** An emitter that does nothing (for code paths used without a bus). */
export const NO_EVENTS = Object.freeze({ emit: () => null });

/**
 * Event bus for one site. Options: dataPath, clock, log, retryDelaysMs, parkAfter, keepDays,
 * maxLines, lock (file-lock options), appendLock (options of the outbox's append lock, see
 * jsonl-file.js), autoDispatch (false: only dispatch() delivers; tests use it to stop between the
 * append and the delivery).
 */
export function createEventBus({ dataPath, clock = () => Date.now(), log = console, retryDelaysMs = EVENT_RETRY_DELAYS_MS, parkAfter = EVENT_PARK_AFTER, keepDays = EVENT_KEEP_DAYS, maxLines = EVENT_MAX_LINES, lock: lockOptions = {}, appendLock = {}, autoDispatch = true } = {}) {
    const outbox = createJsonlFile(eventsPath(dataPath), appendLock);
    const cursorsFile = eventCursorsPath(dataPath);
    const subscribers = new Map();
    const lock = createFileLock(join(String(dataPath || ''), 'cms', 'private', 'state', 'events-dispatch.lock'), { clock, ...lockOptions });
    let dispatching = null;
    let again = false;
    let wakeQueued = false;
    let warnedWrite = false;

    function readText() {
        return outbox.read();
    }

    function readEvents() {
        return parseEvents(readText());
    }

    function readCursors() {
        try {
            if (!existsSync(cursorsFile))
                return { v: 1, subscribers: {} };
            const raw = JSON.parse(readFileSync(cursorsFile, 'utf8'));
            return { v: 1, subscribers: raw && typeof raw.subscribers === 'object' && raw.subscribers ? raw.subscribers : {} };
        }
        catch {
            return { v: 1, subscribers: {} };
        }
    }

    function writeCursors(cursors) {
        writeJsonAtomic(cursorsFile, cursors);
    }

    function wake() {
        if (!autoDispatch || wakeQueued || ![...subscribers.values()].some((s) => s.durable))
            return;
        wakeQueued = true;
        setImmediate(() => {
            wakeQueued = false;
            void dispatch().catch((error) => log.warn?.(`[cms] Event dispatch failed: ${error?.message || error}`));
        });
    }

    /** Append an event; returns it, or null when the type is unknown or the outbox cannot be written. */
    function emit(type, data = {}) {
        if (!isEventType(type)) {
            log.warn?.(`[cms] Unknown event type ${String(type).slice(0, 60)} was not emitted.`);
            return null;
        }
        const now = clock();
        const evt = { id: newEventId(now), type, at: new Date(now).toISOString(), data: data ?? {} };
        try {
            outbox.append(JSON.stringify(evt));
        }
        catch (error) {
            if (!warnedWrite) {
                warnedWrite = true;
                log.warn?.(`[cms] Events could not be written (${error?.code || 'error'}); in-process subscribers still run.`);
            }
        }
        for (const sub of subscribers.values()) {
            if (sub.durable || (sub.types && !sub.types.has(type)))
                continue;
            try {
                const result = sub.handle(evt);
                if (result && typeof result.catch === 'function')
                    result.catch((error) => log.warn?.(`[cms] Event subscriber ${sub.name} failed: ${error?.message || error}`));
            }
            catch (error) {
                log.warn?.(`[cms] Event subscriber ${sub.name} failed: ${error?.message || error}`);
            }
        }
        wake();
        return evt;
    }

    /**
     * Add a subscriber. A durable subscriber seen for the first time starts after the newest event
     * in the outbox (or at the start when it is empty); a known one resumes from its cursor.
     */
    function subscribe(name, { types = null, handle, durable = false } = {}) {
        const key = String(name || '').trim();
        if (!key || typeof handle !== 'function')
            throw new Error('A subscriber needs a name and a handle function.');
        if (subscribers.has(key))
            throw new Error(`Subscriber ${key} already exists.`);
        subscribers.set(key, { name: key, types: Array.isArray(types) && types.length ? new Set(types) : null, handle, durable: durable === true });
        if (durable === true) {
            const cursors = readCursors();
            if (!cursors.subscribers[key]) {
                const last = readEvents().at(-1);
                cursors.subscribers[key] = { cursor: last ? last.id : null, failing: null, parked: [], delivered: 0, since: new Date(clock()).toISOString() };
                writeCursors(cursors);
            }
            wake();
        }
        return () => subscribers.delete(key);
    }

    function startIndex(events, cursor) {
        if (!cursor)
            return 0;
        const at = events.findIndex((evt) => evt.id === cursor);
        // A cursor whose event is gone (cap reached) resumes at the oldest event kept.
        return at === -1 ? 0 : at + 1;
    }

    async function deliverTo(sub, events, cursors, stats) {
        const row = cursors.subscribers[sub.name] || { cursor: null, failing: null, parked: [], delivered: 0 };
        cursors.subscribers[sub.name] = row;
        // When this subscriber last ran here; compaction stops keeping events for a row nobody has run for 14 days.
        row.seenAt = new Date(clock()).toISOString();
        for (let i = startIndex(events, row.cursor); i < events.length; i += 1) {
            const evt = events[i];
            if (sub.types && !sub.types.has(evt.type)) {
                row.cursor = evt.id;
                continue;
            }
            if (row.failing?.id === evt.id && clock() < Date.parse(row.failing.nextAt || '')) {
                break;
            }
            try {
                await sub.handle(evt);
                row.cursor = evt.id;
                row.failing = null;
                row.delivered = (Number(row.delivered) || 0) + 1;
                stats.delivered += 1;
                writeCursors(cursors);
            }
            catch (error) {
                const attempts = row.failing?.id === evt.id ? (Number(row.failing.attempts) || 0) + 1 : 1;
                const message = String(error?.message || error).slice(0, 300);
                if (attempts >= parkAfter) {
                    row.parked = [...(Array.isArray(row.parked) ? row.parked : []), { id: evt.id, type: evt.type, at: evt.at, attempts, error: message, parkedAt: new Date(clock()).toISOString() }].slice(-PARKED_MAX);
                    row.cursor = evt.id;
                    row.failing = null;
                    stats.parked += 1;
                    log.warn?.(`[cms] Event ${evt.id} (${evt.type}) was parked for ${sub.name} after ${attempts} failures: ${message}`);
                    writeCursors(cursors);
                    continue;
                }
                const delay = retryDelaysMs[Math.min(attempts - 1, retryDelaysMs.length - 1)];
                row.failing = { id: evt.id, attempts, error: message, nextAt: new Date(clock() + delay).toISOString() };
                stats.failed += 1;
                writeCursors(cursors);
                break;
            }
        }
    }

    /** Deliver to every durable subscriber of this process. Resolves to { delivered, failed, parked, skipped }. */
    function dispatch() {
        if (dispatching) {
            again = true;
            return dispatching;
        }
        dispatching = (async () => {
            const stats = { delivered: 0, failed: 0, parked: 0, skipped: null };
            const durable = [...subscribers.values()].filter((s) => s.durable);
            if (!durable.length)
                return stats;
            if (!lock.tryAcquire())
                return { ...stats, skipped: 'locked' };
            try {
                do {
                    again = false;
                    const events = readEvents();
                    const cursors = readCursors();
                    for (const sub of durable)
                        await deliverTo(sub, events, cursors, stats);
                    lock.refresh();
                } while (again);
            }
            finally {
                lock.release();
            }
            return stats;
        })().finally(() => {
            dispatching = null;
        });
        return dispatching;
    }

    /** Whether a cursor row still holds events back: its subscriber is registered here or ran in the last keepDays. */
    function cursorLive(name, row, cutoff) {
        if (subscribers.get(name)?.durable)
            return true;
        const touched = Math.max(Date.parse(row?.seenAt || '') || 0, Date.parse(row?.since || '') || 0);
        return touched >= cutoff;
    }

    /**
     * Drop old events (see the top of this file). Returns { kept, dropped, cursorsRemoved, skipped }.
     * While this process dispatches it skips ('dispatching'): the dispatch holds the lock and its
     * cursors are not written yet. The daily job waits for a running dispatch first.
     */
    function compact() {
        if (dispatching)
            return { kept: 0, dropped: 0, cursorsRemoved: [], skipped: 'dispatching' };
        if (!lock.tryAcquire())
            return { kept: 0, dropped: 0, cursorsRemoved: [], skipped: 'locked' };
        try {
            // Only the complete lines: a line another process is writing right now belongs to the tail.
            const text = completeLines(readText());
            const events = parseEvents(text);
            const cursors = readCursors();
            const cutoff = clock() - keepDays * DAY_MS;
            const cursorsRemoved = [];
            let lowest = events.length;
            for (const [name, row] of Object.entries(cursors.subscribers)) {
                if (!cursorLive(name, row, cutoff)) {
                    // A subscriber no version here runs any more: its row no longer keeps events.
                    delete cursors.subscribers[name];
                    cursorsRemoved.push(name);
                    continue;
                }
                const index = row?.cursor ? events.findIndex((evt) => evt.id === row.cursor) : 0;
                if (index !== -1)
                    lowest = Math.min(lowest, index);
            }
            if (cursorsRemoved.length)
                writeCursors(cursors);
            let kept = events.filter((evt, i) => i >= lowest || Date.parse(evt.at) >= cutoff);
            if (kept.length > maxLines) {
                log.warn?.(`[cms] The event outbox holds more than ${maxLines} events; the oldest are dropped.`);
                kept = kept.slice(-maxLines);
            }
            const dropped = events.length - kept.length;
            if (!dropped)
                return { kept: kept.length, dropped: 0, cursorsRemoved, skipped: null };
            // Lines another process appends meanwhile are added after the kept ones (jsonl-file.js).
            if (!outbox.rewrite(text, kept.map((evt) => `${JSON.stringify(evt)}\n`).join('')))
                return { kept: events.length, dropped: 0, cursorsRemoved, skipped: 'changed' };
            return { kept: kept.length, dropped, cursorsRemoved, skipped: null };
        }
        finally {
            lock.release();
        }
    }

    /** Every string value in `value` equal to `email` (case-insensitive) blanked; returns [next, changed]. */
    function blank(value, email) {
        if (typeof value === 'string')
            return value.trim().toLowerCase() === email ? ['', true] : [value, false];
        if (Array.isArray(value)) {
            let changed = false;
            const next = value.map((item) => {
                const [out, hit] = blank(item, email);
                changed = changed || hit;
                return out;
            });
            return [next, changed];
        }
        if (value && typeof value === 'object') {
            let changed = false;
            const next = {};
            for (const [key, item] of Object.entries(value)) {
                const [out, hit] = blank(item, email);
                changed = changed || hit;
                next[key] = out;
            }
            return [next, changed];
        }
        return [value, false];
    }

    /**
     * Erasure: blank `email` in the data of every event in the outbox (ids, types and times stay, so
     * cursors keep their place). Runs under the dispatch lock, waiting up to `waitMs` for it. Returns
     * { changed, skipped }.
     */
    async function eraseEmail(email, { waitMs = 10_000 } = {}) {
        const target = String(email || '').trim().toLowerCase();
        if (!target.includes('@'))
            return { changed: 0, skipped: 'invalid' };
        const until = Date.now() + waitMs;
        for (;;) {
            while (dispatching)
                await dispatching.catch(() => { });
            if (lock.tryAcquire())
                break;
            if (Date.now() >= until)
                return { changed: 0, skipped: 'locked' };
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        try {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                const text = completeLines(readText());
                let changed = 0;
                const lines = text.split('\n').filter((line) => line.trim()).map((line) => {
                    let evt;
                    try {
                        evt = JSON.parse(line);
                    }
                    catch {
                        return line;
                    }
                    const [data, hit] = blank(evt?.data, target);
                    if (!hit)
                        return line;
                    changed += 1;
                    return JSON.stringify({ ...evt, data });
                });
                if (!changed)
                    return { changed: 0, skipped: null };
                if (outbox.rewrite(text, lines.map((line) => `${line}\n`).join('')))
                    return { changed, skipped: null };
            }
            return { changed: 0, skipped: 'changed' };
        }
        finally {
            lock.release();
        }
    }

    const api = {
        emit,
        subscribe,
        dispatch,
        compact,
        eraseEmail,
        readEvents,
        readCursors,
        /** Promise of the running dispatch, or null. */
        running: () => dispatching,
        /** Whether a durable subscriber is registered in this process (the dispatch job runs only then). */
        hasDurable: () => [...subscribers.values()].some((s) => s.durable),
        /** Keep the dispatch lock fresh during a long handler. False when this process does not hold it. */
        refreshLock: () => lock.refresh(),
    };
    for (const plugin of busPlugins) {
        try {
            plugin(api, { dataPath, clock, log });
        }
        catch (error) {
            log.warn?.(`[cms] An event subscriber could not be registered: ${error?.message || error}`);
        }
    }
    return api;
}
