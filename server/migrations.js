/**
 * Boot-time data migrations, one ledger per site.
 *
 * Each migration is { id, train, description, run(ctx) } and must be idempotent: running it on
 * already-migrated data changes nothing. At boot, every migration whose train is at or below the
 * running package version and that has not finished ('ok') runs in registry order, after one
 * backup of the site's JSON (backup.js). A failure stops the run (later migrations may depend on
 * it), is recorded, and is retried at the next boot. The ledger lives in
 * {dataPath}/cms/private/state/migrations.json (a subfolder, so shop file routes never list or
 * serve it) and a summary goes into the heartbeat, where the hub raises an alert on a failure.
 *
 * The backup is taken once per pending set, before the first attempt, and pinned (backup.js):
 * retries reuse it, pruning keeps it until the migrations succeed (plus 30 days), and the
 * heartbeat names it as migrations.firstBackup. A partly applied failing migration therefore
 * never pushes the original data out of the backups.
 *
 * Two processes never migrate at once: a lock file holds the process id and host. A lock whose
 * process is gone (same host), that holds our own id, or that is older than 10 minutes is taken
 * over. While a live process holds it, boot waits briefly and then retries from a timer; the
 * heartbeat reports status 'locked' and the pending ids meanwhile.
 *
 * A pending rollback restore ({dataPath}/cms/private/state/restore-request.json, placed by a
 * developer, see docs/rollback.md) is applied under the same lock, before migrations. Migrations
 * that finished after the restored set was made are marked 'reverted' (they run again), and are
 * held while the version that applied the restore runs (migrations-hold.json; another version, or
 * deleting the file, releases the hold). A restore also removes data files made after the set
 * (backup.js), so a migration that created a damaged file runs again on a clean folder.
 *
 * Expired backup sets are pruned at every boot that gets the lock (whatever the outcome) and once
 * a day (the scheduler's backups.prune job, under the same lock; startDailyBackupPrune is the older
 * timer), so copies of personal data expire within 30 days even when no new backup is taken.
 */
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'fs';
import { randomBytes } from 'crypto';
import { hostname } from 'os';
import { join } from 'path';
import { removeStaleTemps, writeJsonAtomic } from './atomic-write.js';
import { BACKUP_MAX_SETS, backupDataDir, listBackups, pinBackup, pruneBackups, releaseBackupPin, restoreBackup } from './backup.js';
import { migrateFeatureToggles, siteHadData } from './feature-store.js';
import { migration as productsV2 } from './migrations/2.3.0-products.js';
import { migration as categoriesV2 } from './migrations/2.4.0-categories.js';
import { migration as postsV2 } from './migrations/2.4.0-posts.js';
import { migration as darkDefaults } from './migrations/2.4.0-dark-defaults.js';
import { stampOwnerShopEdits } from './settings-spec.js';
import { numberManualOrders } from './migrations/2.3.0-orders-manual-numbers.js';

const LEDGER_VERSION = 1;
const LOCK_STALE_MS = 10 * 60 * 1000;
/** An empty or unreadable lock older than this is a process that died while creating it. */
const LOCK_UNREADABLE_GRACE_MS = 5000;
const LOCK_POLL_MS = 200;
const LOCK_TAKEOVERS = 3;
/** How long boot waits for another process's migration lock before it starts serving. */
export const BOOT_LOCK_WAIT_MS = 10 * 1000;
/** After a locked boot, retry this often (from a timer) until the lock is gone or stale. */
export const BOOT_RETRY_MS = 30 * 1000;
const BOOT_RETRIES = 25;
const MAX_RUNS = 20;

/** {dataPath}/cms/private/state: CMS state files that are never shop files. */
export function cmsStateDir(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state');
}

/** {dataPath}/cms/private/state/migrations.json */
export function migrationsLedgerPath(dataPath) {
    return join(cmsStateDir(dataPath), 'migrations.json');
}

/** {dataPath}/cms/private/state/restore-request.json: a developer's request to restore a backup at the next start. */
export function restoreRequestPath(dataPath) {
    return join(cmsStateDir(dataPath), 'restore-request.json');
}

function versionParts(value) {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(value || ''));
    return m ? m.slice(1, 4).map(Number) : null;
}

/** True when train a <= version b (x.y.z, pre-release tags ignored). Invalid versions never run. */
export function trainAtOrBelow(train, version) {
    const a = versionParts(train);
    const b = versionParts(version);
    if (!a || !b)
        return false;
    for (let i = 0; i < 3; i += 1) {
        if (a[i] !== b[i])
            return a[i] < b[i];
    }
    return true;
}

function readJsonFile(path, fallback) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    }
    catch {
        return fallback;
    }
}

function backupRef(value) {
    return value && typeof value === 'object' && typeof value.id === 'string' && value.id ? value : null;
}

/**
 * The ledger: { v, applied: { id: { status, at, durationMs, attempts, train, backup, error? } },
 * runs: [], pendingBackup, lastBackup, firstBoot? }. pendingBackup is the pinned copy taken before the
 * first attempt of migrations that have not all finished; lastBackup is that copy once they did.
 * firstBoot is { version, hadData }, written once when a boot creates the ledger: the running version
 * and whether the site already had data then (siteHadData). A pending restore request is applied first,
 * so hadData describes the restored data. Ledgers made by 2.3.x and 2.4.0 have none. When a site moves
 * to a new host, copy its data folder in before the first start there.
 */
export function readMigrationsLedger(dataPath) {
    const raw = readJsonFile(migrationsLedgerPath(dataPath), null);
    const applied = raw && typeof raw.applied === 'object' && raw.applied ? raw.applied : {};
    return {
        v: LEDGER_VERSION,
        applied,
        runs: Array.isArray(raw?.runs) ? raw.runs : [],
        pendingBackup: backupRef(raw?.pendingBackup),
        lastBackup: backupRef(raw?.lastBackup),
        ...(firstBootRef(raw?.firstBoot) ? { firstBoot: firstBootRef(raw.firstBoot) } : {}),
    };
}

function firstBootRef(value) {
    return value && typeof value === 'object' && typeof value.version === 'string' && typeof value.hadData === 'boolean'
        ? { version: value.version, hadData: value.hadData }
        : null;
}

function validateRegistry(migrations) {
    const ids = new Set();
    for (const m of migrations) {
        if (!m?.id || ids.has(m.id) || typeof m.run !== 'function')
            throw new Error(`Invalid or duplicate migration ${m?.id}`);
        ids.add(m.id);
    }
}

/** Migrations of this version that have not finished, in registry order. */
export function pendingMigrations(ledger, version, migrations = MIGRATIONS) {
    return migrations.filter((m) => trainAtOrBelow(m.train, version) && ledger.applied[m.id]?.status !== 'ok');
}

/**
 * Compact report for the heartbeat: every known migration with status and time, the failures,
 * the pending ids (with version), this process's last attempt (status: ok, failed, locked, held
 * or none, from boot; lockedBy while locked), firstBackup (the pinned copy taken before the first
 * attempt of the current or latest migrations: the set to restore in a rollback), the hold a
 * restore placed, the last migration run and the last restore.
 */
export function migrationsSummary(dataPath, { version = null, migrations = MIGRATIONS, boot = null } = {}) {
    const ledger = readMigrationsLedger(dataPath);
    const items = Object.entries(ledger.applied)
        .map(([id, row]) => ({ id, status: row.status, at: row.at, ...(row.error ? { error: String(row.error).slice(0, 200) } : {}) }))
        .sort((a, b) => String(a.at).localeCompare(String(b.at)))
        .slice(-40);
    const last = ledger.runs.filter((run) => run.action !== 'restore').at(-1) || null;
    const lastRestore = ledger.runs.filter((run) => run.action === 'restore').at(-1) || null;
    const hold = readMigrationsHold(dataPath);
    const pending = version ? pendingMigrations(ledger, version, migrations).map((m) => m.id) : Array.isArray(boot?.pending) ? boot.pending : [];
    return {
        items,
        failed: items.filter((i) => i.status === 'failed').map((i) => i.id),
        pending,
        status: boot?.status || null,
        ...(boot?.status === 'locked' && boot.holder ? { lockedBy: { pid: boot.holder.pid ?? null, host: String(boot.holder.host || ''), at: boot.holder.at || null } } : {}),
        firstBackup: ledger.pendingBackup?.id || ledger.lastBackup?.id || null,
        ...(hold ? { hold: { version: hold.version, at: hold.at || null, backupId: hold.backupId || null } } : {}),
        lastRun: last ? { at: last.at, version: last.version, backup: last.backup || null } : null,
        lastRestore: lastRestore ? { at: lastRestore.at, backupId: lastRestore.backupId, status: lastRestore.status } : null,
    };
}

function siteHasData(dataPath) {
    const dir = join(dataPath, 'cms');
    if (!existsSync(dir))
        return false;
    return readdirSync(dir).some((name) => name.endsWith('.json')) || (existsSync(join(dir, 'shop')) && readdirSync(join(dir, 'shop')).some((n) => n.endsWith('.json')));
}

/** {dataPath}/cms/private/state/migrations.lock */
export function migrationsLockPath(dataPath) {
    return join(cmsStateDir(dataPath), 'migrations.lock');
}

/** true, false, or null when it cannot be told (no pid, or the check is not allowed here). */
function processAlive(pid) {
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

/**
 * Why an existing lock may be taken over, or null while it is held. `info` is the parsed lock
 * ({ pid, host, at }) or null when unreadable; `ageMs` is the time since the file was written.
 * A process on another host is only judged by age.
 */
export function staleLockReason(info, ageMs, { host = hostname(), pid = process.pid, alive = processAlive } = {}) {
    if (ageMs > LOCK_STALE_MS)
        return 'old';
    if (!info || typeof info !== 'object')
        return ageMs > LOCK_UNREADABLE_GRACE_MS ? 'unreadable' : null;
    const sameHost = !info.host || info.host === host;
    if (!sameHost)
        return null;
    // Calls in this process are synchronous and release in `finally`, so our own id means a
    // previous process that had the same id (containers often reuse it) died holding the lock.
    if (info.pid === pid)
        return 'own-pid';
    if (alive(info.pid) === false)
        return 'dead-pid';
    return null;
}

function lockWrittenRecently(text) {
    try {
        const at = Date.parse(JSON.parse(text)?.at);
        return Number.isFinite(at) && Math.abs(Date.now() - at) < LOCK_UNREADABLE_GRACE_MS;
    }
    catch {
        return false;
    }
}

function sleepSync(ms) {
    if (ms > 0)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Remove the lock only when it still holds `seenText`, never a fresh one that another process
 * wrote in between: the file is renamed away first, and put back (only if the slot is still free)
 * when it is not the one expected. Used for stale locks and for releasing our own.
 */
function removeLockIfSame(lock, seenText) {
    const grave = `${lock}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
        renameSync(lock, grave);
    }
    catch {
        return;
    }
    let moved = null;
    try {
        moved = readFileSync(grave, 'utf8');
    }
    catch { /* gone, or still unreadable */ }
    // seenText null: the lock could not be read when it was judged stale. Keep what was moved only
    // when it turns out to be a lock written moments ago (another process took the slot meanwhile).
    const keep = moved !== null && (seenText === null ? lockWrittenRecently(moved) : moved !== seenText);
    if (keep) {
        try {
            linkSync(grave, lock);
        }
        catch { /* someone holds the slot again */ }
    }
    // recursive: a lock path that turned into a folder is removed too (it is our renamed copy).
    rmSync(grave, { force: true, recursive: true });
}

/**
 * Take the migration lock, waiting up to waitMs for a live holder. Returns { release } when
 * taken, or { release: null, holder } when another live process still holds it.
 */
function takeLock(dataPath, { now, waitMs = 0, log = console }) {
    mkdirSync(cmsStateDir(dataPath), { recursive: true });
    const lock = migrationsLockPath(dataPath);
    const startedReal = Date.now();
    const clock = () => now + (Date.now() - startedReal);
    let takeovers = 0;
    let quickRetries = 0;
    let unreadableSince = null;
    for (;;) {
        try {
            const fd = openSync(lock, 'wx');
            const mine = JSON.stringify({ pid: process.pid, host: hostname(), at: new Date(clock()).toISOString() });
            try {
                writeSync(fd, mine);
            }
            finally {
                closeSync(fd);
            }
            // Released only while it is still ours: after a takeover (10 minutes) the lock belongs to another process.
            return { release: () => removeLockIfSame(lock, mine), holder: null };
        }
        catch (error) {
            if (error?.code !== 'EEXIST')
                throw error;
        }
        let text = null;
        let ageMs = null;
        let gone = false;
        let failure = null;
        try {
            text = readFileSync(lock, 'utf8');
            ageMs = clock() - statSync(lock).mtimeMs;
        }
        catch (error) {
            if (error?.code === 'ENOENT')
                gone = true;
            else
                failure = error;
        }
        // Released meanwhile: try again at once, but never spin (a file being deleted on Windows).
        if (gone && quickRetries < 50) {
            quickRetries += 1;
            continue;
        }
        let info = null;
        if (failure) {
            // A lock that cannot be read or checked (permissions, a scanner holding it): judge it
            // by its age when stat works, else by how long it has been unreadable to us.
            unreadableSince ??= Date.now();
            try {
                ageMs = clock() - statSync(lock).mtimeMs;
            }
            catch {
                ageMs = Date.now() - unreadableSince;
            }
        }
        else if (text !== null) {
            try {
                info = JSON.parse(text);
            }
            catch { /* unreadable */ }
        }
        const reason = ageMs == null ? null : staleLockReason(info, ageMs);
        if (reason && takeovers < LOCK_TAKEOVERS) {
            takeovers += 1;
            log.warn?.(`[cms] Taking over a stale migration lock (${reason}${info?.pid ? `, pid ${info.pid}` : ''}${failure ? `, ${failure.code || failure.message}` : ''}).`);
            removeLockIfSame(lock, text);
            continue;
        }
        const holder = info || { pid: null, ...(failure ? { error: String(failure.code || failure.message) } : {}) };
        const left = waitMs - (Date.now() - startedReal);
        if (left <= 0)
            return { release: null, holder };
        sleepSync(Math.min(LOCK_POLL_MS, left));
    }
}

/** {dataPath}/cms/private/state/migrations-hold.json: { version, at, backupId, reason }. Delete it to release the hold. */
export function migrationsHoldPath(dataPath) {
    return join(cmsStateDir(dataPath), 'migrations-hold.json');
}

/** The hold written by a restore, or null. */
export function readMigrationsHold(dataPath) {
    const hold = readJsonFile(migrationsHoldPath(dataPath), null);
    return hold && typeof hold === 'object' && typeof hold.version === 'string' ? hold : null;
}

/**
 * After data was restored from a set made at `createdAt`, every migration that finished at or
 * after that time no longer applies to the data: mark it 'reverted' so the next version that has
 * it runs it again. Returns the reverted ids.
 */
export function revertMigrationsSince(dataPath, createdAt, { now = Date.now(), backupId = '' } = {}) {
    const since = Date.parse(createdAt);
    const ledger = readMigrationsLedger(dataPath);
    const reverted = [];
    for (const [id, row] of Object.entries(ledger.applied)) {
        if (row.status !== 'ok')
            continue;
        if (Number.isFinite(since) && !(Date.parse(row.at) >= since) && row.backup !== backupId)
            continue;
        ledger.applied[id] = { ...row, status: 'reverted', revertedAt: new Date(now).toISOString(), revertedBy: backupId };
        reverted.push(id);
    }
    if (reverted.length)
        writeJsonAtomic(migrationsLedgerPath(dataPath), ledger);
    return reverted;
}

/**
 * Apply a pending restore request (rollback): { backupId, requestedBy, reason, includeAuth?,
 * holdMigrations? }. The set is restored (after its own safety backup; sign-in, session and
 * audit stores only with includeAuth), migrations finished after the set was made are marked
 * 'reverted', and unless holdMigrations is false they are held for the running version (so the
 * release being rolled back does not migrate the restored data again; a different version
 * releases the hold). The request is removed and the result recorded in the ledger's runs.
 * Returns the result or null when there is no request.
 */
export function applyRestoreRequest(dataPath, { now = Date.now(), log = console, version = null } = {}) {
    const file = restoreRequestPath(dataPath);
    if (!existsSync(file))
        return null;
    const request = readJsonFile(file, {});
    const at = new Date(now).toISOString();
    const backupId = String(request.backupId || '');
    let result;
    try {
        const set = listBackups(dataPath).find((entry) => entry.id === backupId);
        const restored = restoreBackup(dataPath, backupId, { now: new Date(now), includeAuth: request.includeAuth === true });
        const reverted = revertMigrationsSince(dataPath, set?.createdAt, { now, backupId });
        let held = null;
        if (version && request.holdMigrations !== false) {
            held = { version: String(version), at, backupId, reason: 'restore' };
            mkdirSync(cmsStateDir(dataPath), { recursive: true });
            writeJsonAtomic(migrationsHoldPath(dataPath), held);
        }
        result = { at, action: 'restore', backupId, restored: restored.restored, removed: restored.removed, skipped: restored.skipped, safety: restored.safety, reverted, held: held ? held.version : null, status: 'ok' };
        log.warn?.(`[cms] Restored backup ${backupId} (${restored.restored.length} files${restored.removed.length ? `, removed ${restored.removed.length} made after it` : ''}). Safety copy: ${restored.safety}.${reverted.length ? ` Migrations to run again: ${reverted.join(', ')}${held ? ` (held while ${held.version} runs)` : ''}.` : ''}`);
    }
    catch (error) {
        result = { at, action: 'restore', backupId, status: 'failed', error: String(error?.message || error) };
        log.error?.(`[cms] Restore of backup ${backupId} failed: ${result.error}`);
    }
    rmSync(file, { force: true });
    const ledger = readMigrationsLedger(dataPath);
    ledger.runs = [...ledger.runs, { ...result, requestedBy: String(request.requestedBy || '').slice(0, 80), reason: String(request.reason || '').slice(0, 200) }].slice(-MAX_RUNS);
    writeJsonAtomic(migrationsLedgerPath(dataPath), ledger);
    return result;
}

/**
 * Run pending migrations for this site. Synchronous, so data is migrated before the first request.
 * @param {object} options
 * @param {string} options.dataPath site data directory
 * @param {string} options.version running package version
 * @param {{id: string, train: string, description?: string, run: Function}[]} [options.migrations] default MIGRATIONS
 * @param {number} [options.now] clock for tests
 * @param {object} [options.log] console-like logger
 * @param {number} [options.lockWaitMs] how long to wait for another process's lock (default 0)
 * @param {Function} [options.beforeRun] called once the lock is held, before the ledger is read (boot applies a restore request here); a truthy return means data was restored
 * @returns {{status: 'ok'|'failed'|'locked'|'held'|'none', ran: string[], failed: string|null, backup: string|null, pending: string[], reusedBackup?: boolean, holder?: object, hold?: object, pruned?: string[]}}
 *
 * Expired backup sets are pruned on every run that gets the lock, whatever its outcome (after a
 * restore request, which may need an old set), so they expire on time even when no new backup is
 * taken; `pruned` lists them when there were any.
 */
export function runMigrations({ dataPath, version, migrations = MIGRATIONS, now = Date.now(), log = console, lockWaitMs = 0, beforeRun = null } = {}) {
    if (!dataPath)
        throw new Error('runMigrations needs a dataPath.');
    validateRegistry(migrations);
    const lock = takeLock(dataPath, { now, waitMs: lockWaitMs, log });
    if (!lock.release) {
        // Another live process migrates; report what is still pending (it may have finished meanwhile).
        const pending = pendingMigrations(readMigrationsLedger(dataPath), version, migrations).map((m) => m.id);
        const waiting = pending.length > 0 || (beforeRun && existsSync(restoreRequestPath(dataPath)));
        return { status: waiting ? 'locked' : 'none', ran: [], failed: null, backup: null, pending, holder: lock.holder };
    }
    try {
        // No ledger file yet: this boot creates it and records whether the site already has data, before any
        // migration runs and before the site serves (see siteHadData in feature-store.js).
        const firstLedger = !existsSync(migrationsLedgerPath(dataPath));
        const restoredNow = beforeRun?.();
        // A restore keeps one set more (its safety copy), as restoreBackup does.
        const pruned = pruneQuietly(dataPath, { now, log, maxSets: restoredNow ? BACKUP_MAX_SETS + 1 : BACKUP_MAX_SETS });
        const done = (result) => (pruned.length ? { ...result, pruned } : result);
        const ledger = readMigrationsLedger(dataPath);
        if (firstLedger && !ledger.firstBoot) {
            ledger.firstBoot = { version: String(version), hadData: siteHadData(dataPath, { version }) };
            writeJsonAtomic(migrationsLedgerPath(dataPath), ledger);
        }
        const pending = pendingMigrations(ledger, version, migrations);
        const hold = readMigrationsHold(dataPath);
        if (hold && hold.version !== String(version)) {
            rmSync(migrationsHoldPath(dataPath), { force: true });
            log.warn?.(`[cms] Released the migration hold of ${hold.version} (now running ${version}).`);
        }
        else if (hold && pending.length) {
            log.warn?.(`[cms] Migrations are held for ${hold.version} after a restore (${migrationsHoldPath(dataPath)}); pending: ${pending.map((m) => m.id).join(', ')}.`);
            return done({ status: 'held', ran: [], failed: null, backup: null, pending: pending.map((m) => m.id), hold });
        }
        if (!pending.length)
            return done({ status: 'none', ran: [], failed: null, backup: null, pending: [] });
        const iso = new Date(now).toISOString();
        // One backup per pending set, before its first attempt; retries reuse it (pinned, see backup.js).
        let backup = null;
        let reusedBackup = false;
        const kept = ledger.pendingBackup && listBackups(dataPath).find((set) => set.id === ledger.pendingBackup.id && set.complete);
        if (kept) {
            backup = kept.id;
            reusedBackup = true;
            if (!kept.pin || kept.pin.until != null)
                pinBackup(dataPath, backup, { reason: kept.pin?.reason || 'before migrations', now: new Date(now) });
        }
        else if (siteHasData(dataPath)) {
            if (ledger.pendingBackup)
                log.warn?.(`[cms] The backup taken before the first migration attempt (${ledger.pendingBackup.id}) is gone; taking a new one.`);
            backup = backupDataDir(dataPath, `pre-${version}-migrations`, { now: new Date(now) }).id;
            pinBackup(dataPath, backup, { reason: `before migrations ${pending.map((m) => m.id).join(', ')}`, now: new Date(now) });
            ledger.pendingBackup = { id: backup, at: iso, version, migrations: pending.map((m) => m.id) };
            // Recorded before running, so a process killed mid-migration reuses this copy.
            writeJsonAtomic(migrationsLedgerPath(dataPath), ledger);
        }
        const ran = [];
        let failed = null;
        const ctx = {
            dataPath,
            cmsDir: join(dataPath, 'cms'),
            now,
            log,
            readJson: (rel, fallback) => readJsonFile(join(dataPath, 'cms', rel), fallback),
            writeJson: (rel, value) => writeJsonAtomic(join(dataPath, 'cms', rel), value),
        };
        for (const m of pending) {
            const started = Date.now();
            const prev = ledger.applied[m.id] || {};
            try {
                const result = m.run(ctx) || {};
                if (result && typeof result.then === 'function')
                    throw new Error('Migrations must be synchronous.');
                ledger.applied[m.id] = { status: 'ok', train: m.train, at: iso, durationMs: Date.now() - started, attempts: (prev.attempts || 0) + 1, changed: Number(result.changed) || 0, backup };
                ran.push(m.id);
            }
            catch (error) {
                failed = m.id;
                ledger.applied[m.id] = { status: 'failed', train: m.train, at: iso, durationMs: Date.now() - started, attempts: (prev.attempts || 0) + 1, backup, error: String(error?.message || error).slice(0, 500) };
                log.error?.(`[cms] Migration ${m.id} failed: ${ledger.applied[m.id].error}. The data from before the first attempt is backup ${backup || '(no data yet)'}.`);
                break;
            }
        }
        if (!failed && ledger.pendingBackup) {
            // Done: the pinned copy now expires like any other set, 30 days from now.
            releaseBackupPin(dataPath, ledger.pendingBackup.id, { now: new Date(now) });
            ledger.lastBackup = { ...ledger.pendingBackup, completedAt: iso };
            ledger.pendingBackup = null;
        }
        ledger.runs = [...ledger.runs, { at: iso, version, backup, reusedBackup, ran, failed }].slice(-MAX_RUNS);
        writeJsonAtomic(migrationsLedgerPath(dataPath), ledger);
        return done({ status: failed ? 'failed' : 'ok', ran, failed, backup, reusedBackup, pending: failed ? pendingMigrations(ledger, version, migrations).map((m) => m.id) : [] });
    }
    finally {
        lock.release();
    }
}

/** pruneBackups that logs instead of throwing (a set that cannot be removed now is tried again later). */
function pruneQuietly(dataPath, { now = Date.now(), log = console, maxSets = BACKUP_MAX_SETS } = {}) {
    try {
        const removed = pruneBackups(dataPath, { now: new Date(now), maxSets });
        if (removed.length)
            log.log?.(`[cms] Removed expired backups: ${removed.join(', ')}.`);
        return removed;
    }
    catch (error) {
        log.warn?.(`[cms] Could not prune backups: ${error?.message || error}`);
        return [];
    }
}

/**
 * Prune expired backup sets under the migration lock, so a prune never removes a set that a
 * restore in another process is reading. Returns { status: 'ok'|'locked', removed }.
 */
export function pruneBackupsUnderLock(dataPath, { now = Date.now(), log = console } = {}) {
    // The lock is judged by the real clock; `now` only decides which sets have expired.
    const lock = takeLock(dataPath, { now: Date.now(), waitMs: 0, log });
    if (!lock.release)
        return { status: 'locked', removed: [] };
    try {
        return { status: 'ok', removed: pruneQuietly(dataPath, { now, log }) };
    }
    finally {
        lock.release();
    }
}

export const BACKUP_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Prune expired backups once a day from an unref'd timer (a long-running site may take no new
 * backup for months). A day whose prune finds the lock held simply waits for the next one.
 * Returns { tick, stop }; `clock` and `every` are for tests.
 */
export function startDailyBackupPrune({ dataPath, log = console, intervalMs = BACKUP_PRUNE_INTERVAL_MS, clock = () => Date.now(), every = setInterval, cancel = clearInterval } = {}) {
    const tick = () => {
        try {
            return pruneBackupsUnderLock(dataPath, { now: clock(), log });
        }
        catch (error) {
            log.warn?.(`[cms] Daily backup prune failed: ${error?.message || error}`);
            return { status: 'failed', removed: [] };
        }
    };
    const timer = every(tick, intervalMs);
    timer?.unref?.();
    return { tick, stop: () => cancel(timer) };
}

function defaultSchedule(fn, ms) {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return timer;
}

/**
 * Boot entry used by routes.js: restore request first, then migrations. Never throws (a broken
 * migration must not take the site down); the outcome is in the ledger and the heartbeat.
 *
 * When another live process holds the lock past lockWaitMs, the site starts serving and the run
 * is retried every retryMs from a timer until it is no longer locked (a lock left by a dead
 * process is taken over at once, an old one after 10 minutes). onUpdate(result) receives every
 * retry's result, so the heartbeat reports the current state.
 */
export function runBootMigrations({ dataPath, version, migrations = MIGRATIONS, now = Date.now(), log = console, lockWaitMs = BOOT_LOCK_WAIT_MS, retryMs = BOOT_RETRY_MS, retries = BOOT_RETRIES, schedule = defaultSchedule, onUpdate = () => { } } = {}) {
    let restore = null;
    // The restore runs under the migration lock, so it never overlaps another process's migration.
    const beforeRun = () => {
        if (restore)
            return false;
        restore = applyRestoreRequest(dataPath, { now, log, version });
        return restore?.status === 'ok';
    };
    try {
        const first = runMigrations({ dataPath, version, migrations, now, log, lockWaitMs, beforeRun });
        const result = { ...first, restore };
        if (result.status === 'locked') {
            log.warn?.(`[cms] Another process holds the migration lock; serving now and retrying every ${Math.round(retryMs / 1000)} s. Pending: ${result.pending.join(', ')}.`);
            let left = retries;
            const retry = () => {
                left -= 1;
                let next;
                try {
                    next = runMigrations({ dataPath, version, migrations, log, beforeRun });
                }
                catch (error) {
                    next = { status: 'failed', ran: [], failed: 'boot', backup: null, pending: [], error: String(error?.message || error) };
                }
                onUpdate({ ...next, restore, retried: retries - left });
                if (next.status === 'locked' && left > 0)
                    schedule(retry, retryMs);
            };
            if (retries > 0)
                schedule(retry, retryMs);
        }
        return result;
    }
    catch (error) {
        log.error?.(`[cms] Migrations could not run: ${error?.message || error}`);
        // Expired backups still go, so a broken registry does not keep personal data past its 30 days.
        try {
            pruneBackupsUnderLock(dataPath, { now, log });
        }
        catch { /* logged by the next prune */ }
        return { status: 'failed', ran: [], failed: 'boot', backup: null, pending: [], restore, error: String(error?.message || error) };
    }
}

/**
 * The registry. Append only: never reorder, rename or remove a shipped migration. Each task that
 * changes stored data adds its migration here with the train it ships in (see docs/release-trains.md).
 * A migration that carries a data rule a train requires declares it in `provides` (for example
 * the features.json migration: provides ['features.existing-site-email-defaults']); the
 * release-train check fails until every rule of the train is provided.
 */
export const MIGRATIONS = Object.freeze([
    {
        id: '2.3.0-remove-stale-temp-files',
        train: '2.3.0',
        description: 'Remove temp files that a process killed during a write left next to the JSON stores (atomic writes).',
        run(ctx) {
            const dirs = [ctx.cmsDir, join(ctx.cmsDir, 'shop')];
            let changed = 0;
            for (const dir of dirs)
                changed += removeStaleTemps(dir, { now: ctx.now }).length;
            return { changed };
        },
    },
    {
        id: '2.3.0-features-client-toggles',
        train: '2.3.0',
        description: 'Write cms/features.json once: the owner keeps every feature that has data or that the shop module switches turned on, and a site that existed before keeps new automatic email (welcome, win-back, checkout started) off.',
        provides: ['features.existing-site-email-defaults'],
        run(ctx) {
            return { changed: migrateFeatureToggles(ctx.dataPath, { now: ctx.now }).changed };
        },
    },
    {
        id: '2.3.0-settings-owner-edits',
        train: '2.3.0',
        description: 'Mark each shop settings section the owner had changed from the defaults as edited, so a settings spec from Asoldi reports a conflict there instead of overwriting the owner\'s values.',
        run(ctx) {
            return { changed: stampOwnerShopEdits(ctx.dataPath, { now: ctx.now }).changed };
        },
    },
    {
        id: '2.3.0-orders-manual-numbers',
        train: '2.3.0',
        description: 'Give each manual order (a sale the owner logged by hand) its M-number in the order it was created, mark it as a manual order and move the manual counter past the last number.',
        run(ctx) {
            return { changed: numberManualOrders(ctx.dataPath).changed };
        },
    },
    productsV2,
    categoriesV2,
    postsV2,
    darkDefaults,
]);
