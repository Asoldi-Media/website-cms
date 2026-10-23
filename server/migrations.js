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
 * A pending rollback restore ({dataPath}/cms/private/state/restore-request.json, placed by a
 * developer, see docs/rollback.md) is applied before migrations.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from 'fs';
import { join } from 'path';
import { removeStaleTemps, writeJsonAtomic } from './atomic-write.js';
import { backupDataDir, restoreBackup } from './backup.js';

const LEDGER_VERSION = 1;
const LOCK_STALE_MS = 10 * 60 * 1000;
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

/** The ledger: { v, applied: { id: { status, at, durationMs, attempts, train, error? } }, runs: [] }. */
export function readMigrationsLedger(dataPath) {
    const raw = readJsonFile(migrationsLedgerPath(dataPath), null);
    const applied = raw && typeof raw.applied === 'object' && raw.applied ? raw.applied : {};
    return { v: LEDGER_VERSION, applied, runs: Array.isArray(raw?.runs) ? raw.runs : [] };
}

/** Compact report for the heartbeat: every known migration with status and time, plus the failures. */
export function migrationsSummary(dataPath) {
    const ledger = readMigrationsLedger(dataPath);
    const items = Object.entries(ledger.applied)
        .map(([id, row]) => ({ id, status: row.status, at: row.at, ...(row.error ? { error: String(row.error).slice(0, 200) } : {}) }))
        .sort((a, b) => String(a.at).localeCompare(String(b.at)))
        .slice(-40);
    const last = ledger.runs[ledger.runs.length - 1] || null;
    return { items, failed: items.filter((i) => i.status === 'failed').map((i) => i.id), lastRun: last ? { at: last.at, version: last.version, backup: last.backup || null } : null };
}

function siteHasData(dataPath) {
    const dir = join(dataPath, 'cms');
    if (!existsSync(dir))
        return false;
    return readdirSync(dir).some((name) => name.endsWith('.json')) || (existsSync(join(dir, 'shop')) && readdirSync(join(dir, 'shop')).some((n) => n.endsWith('.json')));
}

function takeLock(dataPath, now) {
    const dir = cmsStateDir(dataPath);
    mkdirSync(dir, { recursive: true });
    const lock = join(dir, 'migrations.lock');
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            const fd = openSync(lock, 'wx');
            writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString() }));
            closeSync(fd);
            return () => rmSync(lock, { force: true });
        }
        catch (error) {
            if (error?.code !== 'EEXIST')
                throw error;
            let age;
            try {
                age = now - statSync(lock).mtimeMs;
            }
            catch {
                continue;
            }
            if (age < LOCK_STALE_MS)
                return null;
            rmSync(lock, { force: true });
        }
    }
    return null;
}

/**
 * Apply a pending restore request (rollback): { backupId, requestedBy, reason }. The set is
 * restored (after its own safety backup), the request is removed, and the result is recorded in
 * the ledger's runs. Returns the result or null when there is no request.
 */
export function applyRestoreRequest(dataPath, { now = Date.now(), log = console } = {}) {
    const file = restoreRequestPath(dataPath);
    if (!existsSync(file))
        return null;
    const request = readJsonFile(file, {});
    const at = new Date(now).toISOString();
    let result;
    try {
        const restored = restoreBackup(dataPath, String(request.backupId || ''), { now: new Date(now) });
        result = { at, action: 'restore', backupId: request.backupId, restored: restored.restored, safety: restored.safety, status: 'ok' };
        log.warn?.(`[cms] Restored backup ${request.backupId} (${restored.restored.length} files). Safety copy: ${restored.safety}.`);
    }
    catch (error) {
        result = { at, action: 'restore', backupId: request.backupId || '', status: 'failed', error: String(error?.message || error) };
        log.error?.(`[cms] Restore of backup ${request.backupId} failed: ${result.error}`);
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
 * @returns {{status: 'ok'|'failed'|'locked'|'none', ran: string[], failed: string|null, backup: string|null}}
 */
export function runMigrations({ dataPath, version, migrations = MIGRATIONS, now = Date.now(), log = console } = {}) {
    if (!dataPath)
        throw new Error('runMigrations needs a dataPath.');
    const ids = new Set();
    for (const m of migrations) {
        if (!m?.id || ids.has(m.id) || typeof m.run !== 'function')
            throw new Error(`Invalid or duplicate migration ${m?.id}`);
        ids.add(m.id);
    }
    const release = takeLock(dataPath, now);
    if (!release)
        return { status: 'locked', ran: [], failed: null, backup: null };
    try {
        const ledger = readMigrationsLedger(dataPath);
        const pending = migrations.filter((m) => trainAtOrBelow(m.train, version) && ledger.applied[m.id]?.status !== 'ok');
        if (!pending.length)
            return { status: 'none', ran: [], failed: null, backup: null };
        let backup = null;
        if (siteHasData(dataPath))
            backup = backupDataDir(dataPath, `pre-${version}-migrations`, { now: new Date(now) }).id;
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
                ledger.applied[m.id] = { status: 'ok', train: m.train, at: new Date(now).toISOString(), durationMs: Date.now() - started, attempts: (prev.attempts || 0) + 1, changed: Number(result.changed) || 0 };
                ran.push(m.id);
            }
            catch (error) {
                failed = m.id;
                ledger.applied[m.id] = { status: 'failed', train: m.train, at: new Date(now).toISOString(), durationMs: Date.now() - started, attempts: (prev.attempts || 0) + 1, error: String(error?.message || error).slice(0, 500) };
                log.error?.(`[cms] Migration ${m.id} failed: ${ledger.applied[m.id].error}. The data was backed up as ${backup || '(no data yet)'}.`);
                break;
            }
        }
        ledger.runs = [...ledger.runs, { at: new Date(now).toISOString(), version, backup, ran, failed }].slice(-MAX_RUNS);
        writeJsonAtomic(migrationsLedgerPath(dataPath), ledger);
        return { status: failed ? 'failed' : 'ok', ran, failed, backup };
    }
    finally {
        release();
    }
}

/**
 * Boot entry used by routes.js: restore request first, then migrations. Never throws (a broken
 * migration must not take the site down); the outcome is in the ledger and the heartbeat.
 */
export function runBootMigrations({ dataPath, version, migrations = MIGRATIONS, now = Date.now(), log = console } = {}) {
    try {
        const restore = applyRestoreRequest(dataPath, { now, log });
        const result = runMigrations({ dataPath, version, migrations, now, log });
        return { ...result, restore };
    }
    catch (error) {
        log.error?.(`[cms] Migrations could not run: ${error?.message || error}`);
        return { status: 'failed', ran: [], failed: 'boot', backup: null, error: String(error?.message || error) };
    }
}

/**
 * The registry. Append only: never reorder, rename or remove a shipped migration. Each task that
 * changes stored data adds its migration here with the train it ships in (see docs/release-trains.md).
 */
export const MIGRATIONS = Object.freeze([
    {
        id: '2.3.0-remove-stale-temp-files',
        train: '2.3.0',
        description: 'Remove temp files that a process killed during a write left next to the JSON stores (atomic writes, WS6.2).',
        run(ctx) {
            const dirs = [ctx.cmsDir, join(ctx.cmsDir, 'shop')];
            let changed = 0;
            for (const dir of dirs)
                changed += removeStaleTemps(dir, { now: ctx.now }).length;
            return { changed };
        },
    },
]);
