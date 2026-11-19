/**
 * An append-only JSON-lines file shared by the processes that serve one site (the event outbox and
 * the feature block log).
 *
 *  - append(line) adds one line under a short lock file (`<file>.append.lock`). When the lock stays
 *    busy for `waitMs` (250 ms) the line is appended anyway: a request never waits longer.
 *  - rewrite(seenText, keptText) replaces the file with `keptText` plus every line appended after
 *    `seenText` was read. It reads that tail and swaps the file while it holds the same lock, so a
 *    line another process appends meanwhile is either in the tail or lands after the swap; it is
 *    never lost. The slow part (deciding what to keep) runs before, without the lock, on the
 *    complete lines of a read (completeLines): a line still being written when the file was read
 *    belongs to the tail. A file that shrank since it was read (another rewrite) is left as it is.
 *
 * A reader skips a torn line. An append after a torn last line (a process killed mid-append)
 * starts on a new line, so the torn line never spoils the next one.
 */
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'fs';
import { dirname } from 'path';
import { writeFileAtomic } from './atomic-write.js';
import { acquireWaiting, createFileLock } from './file-lock.js';

const APPEND_WAIT_MS = 250;
const REWRITE_WAIT_MS = 2000;
/** A holder that died mid-append on another host frees the lock after this long. */
const LOCK_STALE_MS = 10_000;

/** The lock file next to a JSON-lines file. */
export function jsonlLockPath(path) {
    return `${path}.append.lock`;
}

/** The text up to and with its last newline: the lines that were complete when it was read. */
export function completeLines(text) {
    const value = String(text || '');
    return value.slice(0, value.lastIndexOf('\n') + 1);
}

/** Whether the file ends without a newline (a torn last line). */
function endsTorn(path) {
    let fd = null;
    try {
        fd = openSync(path, 'r');
        const size = fstatSync(fd).size;
        if (!size)
            return false;
        const last = Buffer.alloc(1);
        readSync(fd, last, 0, 1, size - 1);
        return last[0] !== 0x0a;
    }
    catch {
        return false;
    }
    finally {
        if (fd !== null)
            closeSync(fd);
    }
}

/**
 * JSON-lines file at `path`. Options: waitMs (append), rewriteWaitMs, lock (file-lock options; tests
 * simulate another process with them).
 */
export function createJsonlFile(path, { waitMs = APPEND_WAIT_MS, rewriteWaitMs = REWRITE_WAIT_MS, lock: lockOptions = {} } = {}) {
    const lock = createFileLock(jsonlLockPath(path), { staleMs: LOCK_STALE_MS, ...lockOptions });

    function hold(ms) {
        try {
            return acquireWaiting(lock, { waitMs: ms, stepMs: 5 });
        }
        catch {
            return false;
        }
    }

    /** Append one line (a newline is added when missing). Throws when the file cannot be written. */
    function append(line) {
        const text = String(line).endsWith('\n') ? String(line) : `${line}\n`;
        const held = hold(waitMs);
        try {
            mkdirSync(dirname(path), { recursive: true });
            appendFileSync(path, held && endsTorn(path) ? `\n${text}` : text);
        }
        finally {
            if (held)
                lock.release();
        }
    }

    /** The file's text ('' when missing or unreadable). */
    function read() {
        try {
            return existsSync(path) ? readFileSync(path, 'utf8') : '';
        }
        catch {
            return '';
        }
    }

    /**
     * Replace the file with `keptText` and everything after the complete lines of `seenText` (pass
     * keptText built from those complete lines only). Returns true when written, false when the file
     * shrank meanwhile (left as it is). Throws when it cannot write.
     */
    function rewrite(seenText, keptText) {
        const held = hold(rewriteWaitMs);
        try {
            const before = Buffer.byteLength(completeLines(seenText));
            let current = Buffer.alloc(0);
            try {
                if (existsSync(path))
                    current = readFileSync(path);
            }
            catch { /* unreadable: treated as empty */ }
            if (current.length < before)
                return false;
            const tail = current.subarray(before).toString('utf8');
            writeFileAtomic(path, keptText + tail);
            return true;
        }
        finally {
            if (held)
                lock.release();
        }
    }

    /** Size in bytes (0 when missing). */
    function size() {
        try {
            return statSync(path).size;
        }
        catch {
            return 0;
        }
    }

    return { append, read, rewrite, size, path, lock };
}
