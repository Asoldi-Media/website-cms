/**
 * A lock file shared by the processes that serve one site ({pid, host, token, at} as JSON).
 *
 * tryAcquire() never waits: it takes a free or stale lock and returns false while another holder
 * is live. A lock is stale when its `at` is older than `staleMs` on the lock clock, when it cannot
 * be read for a few seconds (a process died while writing it), or when its process is gone on
 * this host. A holder keeps it fresh with refresh() and gives it back with release(); both act
 * only while the file is still this holder's (compared by token), never on a lock another
 * process took over meanwhile.
 *
 * Holds nest: a tryAcquire() by the holder itself (for example a job that runs while a dispatch of
 * the same process holds the lock) counts one more hold, and the file is removed only when the
 * last hold is released, so an inner release never drops the outer hold.
 *
 * acquireWaiting(lock, { waitMs }) tries for up to waitMs, sleeping between tries (synchronous; for
 * short critical sections such as one settings write).
 */
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'fs';
import { randomBytes } from 'crypto';
import { hostname } from 'os';
import { dirname } from 'path';
import { writeFileAtomic } from './atomic-write.js';

const UNREADABLE_GRACE_MS = 5000;

/** true, false, or null when it cannot be told. */
export function processAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return null;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        if (error?.code === 'ESRCH')
            return false;
        if (error?.code === 'EPERM')
            return true;
        return null;
    }
}

function removeIfSame(path, seenText) {
    const grave = `${path}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
        renameSync(path, grave);
    }
    catch {
        return;
    }
    let moved = null;
    try {
        moved = readFileSync(grave, 'utf8');
    }
    catch { /* unreadable */ }
    if (moved !== null && seenText !== null && moved !== seenText) {
        // Another process took the slot between our read and the rename: put its lock back.
        try {
            linkSync(grave, path);
        }
        catch { /* the slot is taken again */ }
    }
    rmSync(grave, { force: true, recursive: true });
}

/**
 * Lock file at `path`. Options: staleMs (default 2 min), clock (lock times), pid and host (the
 * holder's identity; tests simulate two processes with them), alive(pid) (is that process running).
 */
export function createFileLock(path, { staleMs = 2 * 60 * 1000, clock = () => Date.now(), pid = process.pid, host = hostname(), alive = processAlive } = {}) {
    const token = randomBytes(9).toString('hex');
    let held = null;
    let holds = 0;

    function body() {
        return JSON.stringify({ pid, host, token, at: new Date(clock()).toISOString() });
    }

    function isStale(info, path) {
        if (!info || typeof info !== 'object') {
            try {
                return Date.now() - statSync(path).mtimeMs > UNREADABLE_GRACE_MS;
            }
            catch {
                return true;
            }
        }
        const at = Date.parse(info.at);
        if (!Number.isFinite(at) || clock() - at > staleMs)
            return true;
        const sameHost = !info.host || info.host === host;
        return sameHost && info.pid !== pid && alive(info.pid) === false;
    }

    function tryAcquire() {
        mkdirSync(dirname(path), { recursive: true });
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const mine = body();
            try {
                const fd = openSync(path, 'wx');
                try {
                    writeSync(fd, mine);
                }
                finally {
                    closeSync(fd);
                }
                held = mine;
                holds = 1;
                return true;
            }
            catch (error) {
                if (error?.code !== 'EEXIST')
                    throw error;
            }
            let text;
            try {
                text = readFileSync(path, 'utf8');
            }
            catch (error) {
                if (error?.code === 'ENOENT')
                    continue;
                return false;
            }
            let info = null;
            try {
                info = JSON.parse(text);
            }
            catch { /* unreadable */ }
            if (info?.token === token) {
                holds = held ? holds + 1 : 1;
                held = text;
                refresh();
                return true;
            }
            if (!isStale(info, path))
                return false;
            removeIfSame(path, text);
        }
        return false;
    }

    function stillOurs() {
        try {
            return JSON.parse(readFileSync(path, 'utf8'))?.token === token;
        }
        catch {
            return false;
        }
    }

    /** Write a new time into the lock while it is still ours. */
    function refresh() {
        if (!held || !stillOurs())
            return false;
        held = body();
        writeFileAtomic(path, held, { fsync: false });
        return true;
    }

    function release() {
        if (!held)
            return;
        if (holds > 1 && stillOurs()) {
            holds -= 1;
            return;
        }
        holds = 0;
        let text = null;
        try {
            text = readFileSync(path, 'utf8');
        }
        catch { /* gone */ }
        if (text !== null && (() => { try { return JSON.parse(text)?.token === token; } catch { return false; } })())
            removeIfSame(path, text);
        held = null;
    }

    function holder() {
        try {
            return JSON.parse(readFileSync(path, 'utf8'));
        }
        catch {
            return null;
        }
    }

    return { tryAcquire, refresh, release, holder, token, get held() { return Boolean(held); }, get holds() { return held ? holds : 0; } };
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** tryAcquire() until it succeeds or `waitMs` passed, sleeping `stepMs` between tries. Returns true when held. */
export function acquireWaiting(lock, { waitMs = 3000, stepMs = 20 } = {}) {
    const until = Date.now() + Math.max(0, Number(waitMs) || 0);
    for (;;) {
        if (lock.tryAcquire())
            return true;
        if (Date.now() >= until)
            return false;
        Atomics.wait(sleeper, 0, 0, stepMs);
    }
}
