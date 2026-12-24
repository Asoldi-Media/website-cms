/**
 * The CMS scheduler: the one place that runs timed work.
 *
 *   register({ id, everyMs }, run, { atBoot })                       every `everyMs`
 *   register({ id, at: 'HH:MM', tz: 'Europe/Oslo' }, run, { catchUp, catchUpWindowHours })   once a day
 *
 * - One unref'd timer ticks every minute. A tick runs every job that is due, one after the other.
 * - `lastRunAt` per job lives in {dataPath}/cms/private/state/scheduler-state.json and is written before
 *   the job starts, so a job runs at most once per interval even across restarts.
 * - A lock file ({dataPath}/cms/private/state/scheduler.lock, pid + time, stale after 2 minutes) keeps two
 *   processes that serve the same site from running jobs at the same time; the state is read
 *   under the lock, so the second process sees what the first one ran.
 * - Catch-up: at boot and on the first request after an idle gap (`poke()`), every overdue job runs
 *   once. A daily job missed while the app was down runs on the next wake inside its catch-up
 *   window (default 24 hours) and not again that day. Jobs should process everything overdue,
 *   never only the last minute.
 * - `atBoot` jobs (the heartbeat) also run once when this process starts.
 * - `clock` is injectable; tests move time with it (and over HTTP with the test tick route).
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { createFileLock } from './file-lock.js';

export const SCHEDULER_TICK_MS = 60_000;
const STATE_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** {dataPath}/cms/private/state/scheduler-state.json */
export function schedulerStatePath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'scheduler-state.json');
}

/** {dataPath}/cms/private/state/scheduler.lock */
export function schedulerLockPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'scheduler.lock');
}

const partsFormatters = new Map();
function zonedParts(ms, tz) {
    let format = partsFormatters.get(tz);
    if (!format) {
        format = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
        partsFormatters.set(tz, format);
    }
    const parts = Object.fromEntries(format.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), hh: Number(parts.hour), mm: Number(parts.minute), ss: Number(parts.second) };
}

function offsetMs(ms, tz) {
    const p = zonedParts(ms, tz);
    return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(ms / 1000) * 1000;
}

/** The UTC time of a wall-clock time in a time zone. */
export function zonedTimeToUtc({ y, m, d, hh = 0, mm = 0 }, tz = 'Europe/Oslo') {
    const guess = Date.UTC(y, m - 1, d, hh, mm);
    const first = offsetMs(guess, tz);
    const utc = guess - first;
    const second = offsetMs(utc, tz);
    return second === first ? utc : guess - second;
}

/** 'YYYY-MM-DD' of a moment in a time zone. */
export function zonedDate(ms, tz = 'Europe/Oslo') {
    const p = zonedParts(ms, tz);
    return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** The latest moment at or before `nowMs` when the wall clock in `tz` showed `at` (HH:MM). */
export function lastDailySlot(nowMs, at, tz = 'Europe/Oslo') {
    const [hh, mm] = String(at).split(':').map(Number);
    const today = zonedParts(nowMs, tz);
    const slot = zonedTimeToUtc({ ...today, hh, mm }, tz);
    if (slot <= nowMs)
        return slot;
    const midnight = zonedTimeToUtc({ ...today, hh: 0, mm: 0 }, tz);
    const yesterday = zonedParts(midnight - HOUR_MS, tz);
    return zonedTimeToUtc({ ...yesterday, hh, mm }, tz);
}

function readState(dataPath) {
    try {
        if (!existsSync(schedulerStatePath(dataPath)))
            return { v: STATE_VERSION, jobs: {} };
        const raw = JSON.parse(readFileSync(schedulerStatePath(dataPath), 'utf8'));
        return { v: STATE_VERSION, jobs: raw && typeof raw.jobs === 'object' && raw.jobs ? raw.jobs : {} };
    }
    catch {
        return { v: STATE_VERSION, jobs: {} };
    }
}

/**
 * Scheduler for one site. Options: dataPath, clock, log, tickMs, pokeGapMs (an idle gap after
 * which a request triggers a catch-up tick), lockStaleMs and lock (file-lock options: pid, host,
 * alive; tests simulate two processes with them), every/cancel and later/cancelLater (timer
 * functions, for tests).
 */
export function createScheduler({ dataPath, clock = () => Date.now(), log = console, tickMs = SCHEDULER_TICK_MS, pokeGapMs = SCHEDULER_TICK_MS, lockStaleMs = 2 * 60 * 1000, lock: lockOptions = {}, every = setInterval, cancel = clearInterval, later = setTimeout, cancelLater = clearTimeout } = {}) {
    const jobs = new Map();
    const lock = createFileLock(schedulerLockPath(dataPath), { staleMs: lockStaleMs, clock, ...lockOptions });
    let timer = null;
    let bootTimer = null;
    let ticking = null;
    let lastTickAt = null;
    let booted = false;
    const bootRan = new Set();

    /**
     * Add a job. `spec` is { id, everyMs } or { id, at: 'HH:MM', tz }. `when()` (optional) is asked
     * before each run: while it returns false the job is not due and nothing is written for it.
     */
    function register(spec, run, { catchUp = true, catchUpWindowHours = 24, atBoot = false, when = null } = {}) {
        const id = String(spec?.id || '').trim();
        if (!id || typeof run !== 'function')
            throw new Error('A job needs an id and a run function.');
        if (jobs.has(id))
            throw new Error(`Job ${id} is already registered.`);
        const daily = typeof spec.at === 'string';
        if (daily && !/^\d{2}:\d{2}$/.test(spec.at))
            throw new Error(`Job ${id}: at must be HH:MM.`);
        if (!daily && !(Number(spec.everyMs) > 0))
            throw new Error(`Job ${id}: everyMs must be a positive number.`);
        jobs.set(id, {
            id,
            everyMs: daily ? null : Number(spec.everyMs),
            at: daily ? spec.at : null,
            tz: spec.tz || 'Europe/Oslo',
            windowMs: catchUp ? Math.max(1, Number(catchUpWindowHours) || 24) * HOUR_MS : 2 * tickMs,
            atBoot: atBoot === true,
            when: typeof when === 'function' ? when : null,
            run,
        });
    }

    function wanted(job) {
        if (!job.when)
            return true;
        try {
            return job.when() !== false;
        }
        catch (error) {
            log.warn?.(`[cms] Scheduled job ${job.id} could not tell whether it has work: ${error?.message || error}`);
            return false;
        }
    }

    function isDue(job, row, now, boot) {
        if (boot && job.atBoot && !bootRan.has(job.id))
            return true;
        const last = Date.parse(row?.lastRunAt || '');
        if (job.everyMs)
            return !Number.isFinite(last) || now - last >= job.everyMs;
        const slot = lastDailySlot(now, job.at, job.tz);
        const missed = !Number.isFinite(last) || last < slot;
        return missed && now - slot <= Math.min(job.windowMs, DAY_MS);
    }

    /** Run every due job once (under the lock). Returns { ran, failed, skipped }. */
    function tick({ boot = false } = {}) {
        if (ticking)
            return ticking;
        ticking = (async () => {
            const now = clock();
            lastTickAt = now;
            if (!lock.tryAcquire())
                return { ran: [], failed: [], skipped: 'locked' };
            const ran = [];
            const failed = [];
            try {
                for (const job of jobs.values()) {
                    if (!wanted(job))
                        continue;
                    const state = readState(dataPath);
                    const row = state.jobs[job.id] || {};
                    if (!isDue(job, row, clock(), boot))
                        continue;
                    if (boot && job.atBoot)
                        bootRan.add(job.id);
                    const startedAt = clock();
                    state.jobs[job.id] = { ...row, lastRunAt: new Date(startedAt).toISOString(), runs: (Number(row.runs) || 0) + 1 };
                    writeJsonAtomic(schedulerStatePath(dataPath), state);
                    lock.refresh();
                    try {
                        // refresh() keeps this process's lock fresh across a long series of attempts.
                        await job.run({ now: startedAt, lastRunAt: row.lastRunAt || null, boot, refresh: () => lock.refresh() });
                        ran.push(job.id);
                        const after = readState(dataPath);
                        after.jobs[job.id] = { ...(after.jobs[job.id] || state.jobs[job.id]), lastOkAt: new Date(clock()).toISOString(), lastError: null };
                        writeJsonAtomic(schedulerStatePath(dataPath), after);
                    }
                    catch (error) {
                        failed.push(job.id);
                        log.warn?.(`[cms] Scheduled job ${job.id} failed: ${error?.message || error}`);
                        const after = readState(dataPath);
                        after.jobs[job.id] = { ...(after.jobs[job.id] || state.jobs[job.id]), lastError: { at: new Date(clock()).toISOString(), message: String(error?.message || error).slice(0, 300) } };
                        writeJsonAtomic(schedulerStatePath(dataPath), after);
                    }
                }
            }
            finally {
                lock.release();
            }
            return { ran, failed, skipped: null };
        })().finally(() => {
            ticking = null;
        });
        return ticking;
    }

    /** The boot tick waits for a tick that is already running, so the atBoot jobs are never skipped. */
    async function bootTick() {
        while (ticking)
            await ticking.catch(() => { });
        return tick({ boot: true });
    }

    /**
     * Start the minute timer and a boot tick (catch-up plus the atBoot jobs) after `bootDelayMs`.
     * The router waits a few seconds, so the first hub calls go out once the server listens (the
     * hub checks a new site credential by calling the site back). A request before that pokes.
     */
    function start({ bootDelayMs = 0 } = {}) {
        if (timer)
            return;
        timer = every(() => {
            void tick().catch((error) => log.warn?.(`[cms] Scheduler tick failed: ${error?.message || error}`));
        }, tickMs);
        timer?.unref?.();
        if (!booted) {
            booted = true;
            bootTimer = later(() => {
                bootTimer = null;
                void bootTick().catch((error) => log.warn?.(`[cms] Scheduler boot tick failed: ${error?.message || error}`));
            }, Math.max(0, Number(bootDelayMs) || 0));
            bootTimer?.unref?.();
        }
    }

    /** Stop the minute timer and a boot tick that has not run yet (a later start() schedules it again). */
    function stop() {
        if (timer)
            cancel(timer);
        timer = null;
        if (bootTimer) {
            cancelLater(bootTimer);
            bootTimer = null;
            booted = false;
        }
    }

    /**
     * Cheap per-request wake-up: after an idle gap (no tick for `pokeGapMs`, for example while the
     * host slept the app), run a catch-up tick in the background.
     */
    function poke() {
        if (ticking)
            return false;
        const now = clock();
        if (lastTickAt !== null && now - lastTickAt < pokeGapMs)
            return false;
        void tick().catch(() => { });
        return true;
    }

    return {
        register,
        tick,
        start,
        stop,
        poke,
        /** { jobs: { id: { lastRunAt, lastOkAt, lastError, runs } } } from disk. */
        state: () => readState(dataPath),
        jobIds: () => [...jobs.keys()],
        /** Promise of the running tick, or null. */
        running: () => ticking,
    };
}
