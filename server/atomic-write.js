/**
 * Atomic file writes for the CMS JSON stores.
 *
 * Every write goes to a temp file in the same folder (`<file>.tmp-<pid>-<n>`) and is then
 * renamed over the target. A rename inside one folder is atomic, so a reader, a crash or a
 * killed process sees either the old file or the new one, never half a file. Temp names never
 * end in `.json`, so backups and loaders that glob `*.json` skip a temp file left by a crash.
 *
 * Per-path queues:
 *  - synchronous callers: a write that starts while another write to the same path is still
 *    running in this process (re-entry, for example from a toJSON hook) is queued and written
 *    right after it, in call order, so the last call always wins.
 *  - asynchronous callers: `withPathLock(path, fn)` runs read-modify-write sections for one
 *    path one at a time, also across `await`.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 6;
const TEMP_MARK = '.tmp-';
let counter = 0;
const active = new Map(); // path -> queued payloads (sync re-entry)
const locks = new Map(); // path -> tail promise (async callers)

function pauseSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Temp file name next to `path`. Unique per process and call; never ends in `.json`. */
export function tempPathFor(path) {
    counter = (counter + 1) % 1_000_000_000;
    return `${path}${TEMP_MARK}${process.pid}-${counter}`;
}

/**
 * True for a temp name made by tempPathFor, or by the shop store before 2.3.0 (`x.json.<pid>.tmp`).
 * Such a file is left behind only when a process died mid-write.
 */
export function isTempName(name) {
    const text = String(name || '');
    return /\.tmp-\d+-\d+$/.test(text) || /\.json\.\d+\.tmp$/.test(text);
}

function renameWithRetry(from, to) {
    for (let attempt = 1; ; attempt += 1) {
        try {
            renameSync(from, to);
            return;
        }
        catch (error) {
            // Windows: a scanner or another process may hold the target for a moment.
            if (!RETRY_CODES.has(error?.code) || attempt >= RENAME_ATTEMPTS)
                throw error;
            pauseSync(10 * attempt);
        }
    }
}

function writeOnce(path, data, { mode, fsync }) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = tempPathFor(path);
    let fd;
    try {
        fd = openSync(tmp, 'w', mode);
        writeFileSync(fd, data);
        if (fsync)
            fsyncSync(fd);
        closeSync(fd);
        fd = undefined;
        renameWithRetry(tmp, path);
    }
    catch (error) {
        if (fd !== undefined) {
            try {
                closeSync(fd);
            }
            catch { /* already closed */ }
        }
        rmSync(tmp, { force: true });
        throw error;
    }
}

/**
 * Write `data` to `path` atomically. `data` is a string, a Buffer, or a function that returns
 * one (called after the path is marked busy, so a write it triggers is queued behind it).
 * Creates the folder. Options: `mode` and `fsync` (default true: flush before the rename).
 */
export function writeFileAtomic(path, data, { mode, fsync = true } = {}) {
    const queued = active.get(path);
    if (queued) {
        queued.push(data);
        return;
    }
    const queue = [];
    active.set(path, queue);
    try {
        let next = data;
        for (;;) {
            writeOnce(path, typeof next === 'function' ? next() : next, { mode, fsync });
            if (!queue.length)
                break;
            next = queue.shift();
        }
    }
    finally {
        active.delete(path);
    }
}

/** JSON.stringify(value, null, 2) written atomically. */
export function writeJsonAtomic(path, value, options) {
    writeFileAtomic(path, () => JSON.stringify(value, null, 2), options);
}

/**
 * Run `fn` when every earlier `withPathLock` call for the same path has settled. Use it for
 * async read-modify-write on one file. Returns fn's result; a failure does not block the queue.
 */
export function withPathLock(path, fn) {
    const previous = locks.get(path) || Promise.resolve();
    const run = previous.then(() => fn(), () => fn());
    const tail = run.then(() => undefined, () => undefined);
    locks.set(path, tail);
    tail.then(() => {
        if (locks.get(path) === tail)
            locks.delete(path);
    });
    return run;
}

/**
 * Remove temp files left in `dir` by a process that died mid-write. Only names made by
 * tempPathFor and older than `olderThanMs` (default 10 min) are removed. Returns removed names.
 */
export function removeStaleTemps(dir, { olderThanMs = 10 * 60 * 1000, now = Date.now() } = {}) {
    let names;
    try {
        names = readdirSync(dir);
    }
    catch {
        return [];
    }
    const removed = [];
    for (const name of names) {
        if (!isTempName(name))
            continue;
        const full = join(dir, name);
        try {
            if (now - statSync(full).mtimeMs < olderThanMs)
                continue;
            rmSync(full, { force: true });
            removed.push(basename(full));
        }
        catch { /* gone already */ }
    }
    return removed;
}
