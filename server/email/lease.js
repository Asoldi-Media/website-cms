/**
 * The email lease: one holder at a time across every process that serves the site, with a fencing
 * token.
 *
 * - acquire() takes {dataPath}/cms/private/state/email-lease.lock (pid, host and time; stale after
 *   2 minutes of wall-clock time, or at once when its process is gone) and raises the fence number
 *   in state/email-fence.json. The lease carries that number.
 * - fenced(lease, fn) runs fn under the short write lock (state/email-write.lock) only while the
 *   lease's number is still the newest; otherwise it throws StaleLeaseError and writes nothing. A
 *   process that stalled past its lease and wakes up late therefore cannot overwrite what the next
 *   holder wrote. Every write of the engine's state files goes through it.
 * - unfenced(fn) runs fn under the same write lock without a lease (a mode change after a hub
 *   answer, an owner's settings save), so read-modify-write never loses another process's update.
 * Staleness is judged on the wall clock, never on a test clock, so two processes whose test clocks
 * differ still exclude each other.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { acquireWaiting, createFileLock } from '../file-lock.js';

export const EMAIL_LEASE_STALE_MS = 2 * 60_000;
const WRITE_LOCK_STALE_MS = 30_000;
const WRITE_WAIT_MS = 5_000;

export class StaleLeaseError extends Error {
    constructor(fence, current) {
        super(`The email lease ${fence} is no longer current (now ${current}).`);
        this.name = 'StaleLeaseError';
        this.code = 'stale_lease';
        this.fence = fence;
        this.current = current;
    }
}

function stateDir(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state');
}

/** {dataPath}/cms/private/state/email-fence.json */
export function emailFencePath(dataPath) {
    return join(stateDir(dataPath), 'email-fence.json');
}

/**
 * Lease for one site. Options: dataPath, staleMs, lock (file-lock options for the lease lock:
 * pid, host, alive; tests simulate processes with them), writeWaitMs.
 */
export function createEmailLease({ dataPath, staleMs = EMAIL_LEASE_STALE_MS, lock: lockOptions = {}, writeWaitMs = WRITE_WAIT_MS } = {}) {
    const wallClock = () => Date.now();
    const leaseLock = createFileLock(join(stateDir(dataPath), 'email-lease.lock'), { staleMs, clock: wallClock, ...lockOptions });
    const writeLock = createFileLock(join(stateDir(dataPath), 'email-write.lock'), { staleMs: WRITE_LOCK_STALE_MS, clock: wallClock });
    const fenceFile = emailFencePath(dataPath);

    function readFence() {
        try {
            if (!existsSync(fenceFile))
                return 0;
            const n = Number(JSON.parse(readFileSync(fenceFile, 'utf8'))?.fence);
            return Number.isInteger(n) && n >= 0 ? n : 0;
        }
        catch {
            return 0;
        }
    }

    function underWriteLock(fn) {
        if (!acquireWaiting(writeLock, { waitMs: writeWaitMs, stepMs: 5 })) {
            const error = new Error('The email write lock stayed busy.');
            error.code = 'write_busy';
            throw error;
        }
        try {
            return fn();
        }
        finally {
            writeLock.release();
        }
    }

    /** The lease ({ fence, refresh(), release() }), or null while another holder has it. */
    function acquire() {
        // The file lock lets its holder nest; a lease is exclusive within this process too.
        if (leaseLock.held || !leaseLock.tryAcquire())
            return null;
        let fence;
        try {
            fence = underWriteLock(() => {
                const next = readFence() + 1;
                writeJsonAtomic(fenceFile, { fence: next, at: new Date().toISOString(), pid: process.pid });
                return next;
            });
        }
        catch (error) {
            leaseLock.release();
            throw error;
        }
        let released = false;
        return {
            fence,
            /** Keep the lease fresh during long work. */
            refresh: () => leaseLock.refresh(),
            release() {
                if (released)
                    return;
                released = true;
                leaseLock.release();
            },
        };
    }

    /** Run fn under the write lock while `lease` is still the newest; else throw StaleLeaseError. */
    function fenced(lease, fn) {
        return underWriteLock(() => {
            const current = readFence();
            if (!lease || lease.fence !== current)
                throw new StaleLeaseError(lease?.fence ?? null, current);
            return fn();
        });
    }

    /** Run fn under the write lock without a lease. */
    function unfenced(fn) {
        return underWriteLock(fn);
    }

    return {
        acquire,
        fenced,
        unfenced,
        currentFence: readFence,
        /** { pid, host, at } of the lease holder, or null. */
        holder: () => (leaseLock.holder() || null),
    };
}
