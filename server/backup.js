/**
 * Expiring backups of a site's CMS JSON data.
 *
 * backupDataDir(dataPath, label) copies {dataPath}/cms/*.json and {dataPath}/cms/shop/*.json to
 * {dataPath}/cms/backups/<ISO>-<label>/ (shop files under shop/). A set is complete only when
 * its manifest.json exists; the manifest is written last. Sets are pruned to at most 10 and
 * to at most 30 days old, so erasure (privacy) reaches a backup when it expires.
 *
 * A set can be pinned (pin.json in the set): pruning skips it while the pin holds. Boot
 * migrations pin the copy taken before their first attempt until they succeed, and then for
 * 30 more days, so repeated failing boots never prune away the only copy of the original data.
 *
 * A restore brings cms/*.json and cms/shop/*.json back to the set's point in time: files in the
 * set are copied back and files the set does not have (created later, for example by a migration)
 * are removed; the pre-restore safety set keeps both. Sign-in, session and audit stores
 * (RESTORE_SKIPPED_BY_DEFAULT) are left as they are unless includeAuth is set, so a data rollback
 * never undoes a password change or brings back a revoked session or a used one-time token.
 *
 * Pruning runs whenever a set is made, at every boot and once a day (migrations.js), so a set
 * never outlives its 30 days by much even on a site where no new backup is taken.
 *
 * Secrets (cms/private/**), uploads and media are not copied. Nothing here is served by URL.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import { writeFileAtomic, writeJsonAtomic } from './atomic-write.js';

export const BACKUP_MAX_SETS = 10;
export const BACKUP_MAX_AGE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MANIFEST = 'manifest.json';
const PIN = 'pin.json';
/** An incomplete set (no manifest) older than this is a crashed backup and is removed. */
const INCOMPLETE_GRACE_MS = 60 * 60 * 1000;

/**
 * The personal-data registry entry for backups (§3.10 data inventory). Backups hold copies of
 * every JSON store, so an erase is not applied inside them: it takes effect when the set
 * expires (at most BACKUP_MAX_AGE_DAYS). privacy/registry.js (customer records) registers this as is.
 */
export const BACKUP_PERSONAL_DATA_STORE = Object.freeze({
    id: 'backups',
    owner: 'platform',
    path: 'cms/backups/*',
    fields: Object.freeze(['copies of all cms JSON stores']),
    /** A set pinned by a failing boot migration is kept until that migration succeeds, then expires after `days`. */
    retention: Object.freeze({ days: BACKUP_MAX_AGE_DAYS, maxSets: BACKUP_MAX_SETS, action: 'expire', pinned: 'kept until the migration that pinned it succeeds, then expires after the same number of days' }),
    /** Backups are copies; an export reads the live stores instead. */
    export: () => null,
    /** Erasure reaches backups when they expire; report when the last copy is gone. */
    erase: () => ({ action: 'expire', withinDays: BACKUP_MAX_AGE_DAYS }),
});

/** {dataPath}/cms/backups */
export function backupsDir(dataPath) {
    return join(String(dataPath || ''), 'cms', 'backups');
}

/** Folder-safe label: lower-case letters, digits, dot, dash and underscore; at most 40 chars. */
export function safeBackupLabel(label) {
    const clean = String(label || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40);
    return clean || 'backup';
}

/** 2026-10-23T10:01:02.123Z -> 2026-10-23T10-01-02-123Z (no colons, valid on Windows). */
export function backupStamp(date) {
    return new Date(date).toISOString().replace(/[:.]/g, '-');
}

function jsonFilesIn(dir) {
    if (!existsSync(dir))
        return [];
    return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
        .map((entry) => entry.name)
        .sort();
}

function readJsonIn(setDir, name) {
    try {
        return JSON.parse(readFileSync(join(setDir, name), 'utf8'));
    }
    catch {
        return null;
    }
}

function readManifest(setDir) {
    return readJsonIn(setDir, MANIFEST);
}

/** { reason, at, until } or null; until null means held until released. */
function readPin(setDir) {
    const pin = readJsonIn(setDir, PIN);
    if (!pin || typeof pin !== 'object')
        return null;
    return { reason: String(pin.reason || ''), at: String(pin.at || ''), until: pin.until == null ? null : String(pin.until) };
}

/** True while a pin keeps its set from pruning: no end yet, an end in the future, or an unreadable end. */
export function pinHolds(pin, now = new Date()) {
    if (!pin)
        return false;
    if (pin.until == null)
        return true;
    const end = Date.parse(pin.until);
    return !Number.isFinite(end) || end > new Date(now).getTime();
}

/**
 * Every backup set, newest first: { id, dir, label, createdAt, complete, files, pin }.
 * `createdAt` comes from the manifest, else the folder time.
 */
export function listBackups(dataPath) {
    const root = backupsDir(dataPath);
    if (!existsSync(root))
        return [];
    const sets = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory())
            continue;
        const dir = join(root, entry.name);
        const manifest = readManifest(dir);
        let createdAt = manifest?.createdAt || '';
        if (!Number.isFinite(Date.parse(createdAt))) {
            try {
                createdAt = statSync(dir).mtime.toISOString();
            }
            catch {
                continue;
            }
        }
        sets.push({
            id: entry.name,
            dir,
            label: manifest?.label || '',
            createdAt,
            complete: Boolean(manifest),
            files: Array.isArray(manifest?.files) ? manifest.files : [],
            pin: readPin(dir),
        });
    }
    return sets.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1));
}

/**
 * Remove expired sets: older than maxAgeDays, beyond the newest maxSets complete sets, and
 * incomplete sets (a crash mid-backup) older than one hour. A complete set whose pin holds is
 * kept and does not count towards maxSets. Returns the removed ids.
 */
export function pruneBackups(dataPath, { now = new Date(), maxSets = BACKUP_MAX_SETS, maxAgeDays = BACKUP_MAX_AGE_DAYS } = {}) {
    const nowMs = new Date(now).getTime();
    const removed = [];
    let kept = 0;
    for (const set of listBackups(dataPath)) {
        const age = nowMs - Date.parse(set.createdAt);
        let drop = false;
        if (!set.complete)
            drop = age > INCOMPLETE_GRACE_MS;
        else if (pinHolds(set.pin, now))
            drop = false;
        else if (age > maxAgeDays * DAY_MS)
            drop = true;
        else if (kept >= maxSets)
            drop = true;
        else
            kept += 1;
        if (drop) {
            rmSync(set.dir, { recursive: true, force: true });
            removed.push(set.id);
        }
    }
    return removed;
}

/**
 * Copy the site's CMS JSON (cms/*.json and cms/shop/*.json) into a new backup set, then prune.
 * Returns { id, dir, files, pruned }. Options: now (Date, for tests), maxSets, maxAgeDays.
 */
export function backupDataDir(dataPath, label, { now = new Date(), maxSets = BACKUP_MAX_SETS, maxAgeDays = BACKUP_MAX_AGE_DAYS } = {}) {
    if (!dataPath)
        throw new Error('backupDataDir needs a dataPath.');
    const cmsDir = join(dataPath, 'cms');
    const shopDir = join(cmsDir, 'shop');
    const root = backupsDir(dataPath);
    const base = `${backupStamp(now)}-${safeBackupLabel(label)}`;
    let id = base;
    for (let n = 2; existsSync(join(root, id)); n += 1)
        id = `${base}-${n}`;
    const dir = join(root, id);
    mkdirSync(join(dir, 'shop'), { recursive: true });
    const files = [];
    for (const name of jsonFilesIn(cmsDir)) {
        copyFileSync(join(cmsDir, name), join(dir, name));
        files.push(name);
    }
    for (const name of jsonFilesIn(shopDir)) {
        copyFileSync(join(shopDir, name), join(dir, 'shop', name));
        files.push(`shop/${name}`);
    }
    writeJsonAtomic(join(dir, MANIFEST), {
        id,
        label: safeBackupLabel(label),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(new Date(now).getTime() + maxAgeDays * DAY_MS).toISOString(),
        files,
    });
    const pruned = pruneBackups(dataPath, { now, maxSets, maxAgeDays });
    return { id, dir, files, pruned };
}

/**
 * Pin a complete set so pruning keeps it: until null holds it until released, a date holds it
 * until then. Returns the pin written.
 */
export function pinBackup(dataPath, id, { reason = '', until = null, now = new Date() } = {}) {
    const set = listBackups(dataPath).find((entry) => entry.id === id);
    if (!set || !set.complete)
        throw new Error(`No complete backup set ${id}.`);
    const pin = { reason: String(reason).slice(0, 200), at: new Date(now).toISOString(), until: until == null ? null : new Date(until).toISOString() };
    writeJsonAtomic(join(set.dir, PIN), pin);
    return pin;
}

/** End a pin keepDays from now; after that the set's normal age and count rules apply. Null when the set has no pin. */
export function releaseBackupPin(dataPath, id, { now = new Date(), keepDays = BACKUP_MAX_AGE_DAYS } = {}) {
    const set = listBackups(dataPath).find((entry) => entry.id === id);
    if (!set || !set.complete || !set.pin)
        return null;
    return pinBackup(dataPath, id, { reason: set.pin.reason, until: new Date(new Date(now).getTime() + keepDays * DAY_MS), now });
}

/**
 * Stores that a restore leaves alone unless includeAuth is set: admin and user credentials,
 * shop sessions and one-time login tokens, burned SSO nonces and the audit logs. Rolling them
 * back would undo password changes, revive revoked sessions or used tokens, and drop audit rows.
 */
export const RESTORE_SKIPPED_BY_DEFAULT = Object.freeze(['admin.json', 'users.json', 'sso-nonces.json', 'audit.json', 'shop/sessions.json', 'shop/loginTokens.json', 'shop/audit.json']);

/** The data files a set or the live folder holds: cms/*.json as 'x.json', cms/shop/*.json as 'shop/x.json'. */
function liveDataFiles(dataPath) {
    const cmsDir = join(dataPath, 'cms');
    return [...jsonFilesIn(cmsDir), ...jsonFilesIn(join(cmsDir, 'shop')).map((name) => `shop/${name}`)];
}

/**
 * Put a complete backup set back into {dataPath}/cms (rollback), so cms/*.json and
 * cms/shop/*.json are as they were when the set was made. The current data is first backed up
 * as `pre-restore`. Then the set's files are copied back, and data files the set does not
 * contain (made after it, for example by a migration) are removed; the safety set holds them.
 * RESTORE_SKIPPED_BY_DEFAULT are neither copied back nor removed unless includeAuth is true.
 * Returns { restored: [files], removed: [files], skipped: [files], safety: <id of the pre-restore set> }.
 */
export function restoreBackup(dataPath, id, { now = new Date(), includeAuth = false } = {}) {
    const set = listBackups(dataPath).find((entry) => entry.id === id);
    if (!set || !set.complete)
        throw new Error(`No complete backup set ${id}.`);
    // Without a file list the set cannot say which files to remove; refuse rather than guess.
    if (!Array.isArray(readManifest(set.dir)?.files))
        throw new Error(`Backup set ${id} has no file list in its manifest.`);
    const isAuth = (file) => !includeAuth && RESTORE_SKIPPED_BY_DEFAULT.includes(file);
    // Read the set first: the safety backup below prunes, and may remove an old set.
    const contents = [];
    const skipped = [];
    for (const file of set.files) {
        if (!/^(shop\/)?[^/\\]+\.json$/.test(file))
            continue;
        if (isAuth(file)) {
            skipped.push(file);
            continue;
        }
        const from = join(set.dir, ...file.split('/'));
        if (!existsSync(from))
            throw new Error(`Backup set ${id} is missing ${file}.`);
        contents.push([file, readFileSync(from)]);
    }
    const safety = backupDataDir(dataPath, 'pre-restore', { now, maxSets: BACKUP_MAX_SETS + 1 });
    const inSet = new Set(set.files);
    const restored = [];
    for (const [file, data] of contents) {
        writeFileAtomic(join(dataPath, 'cms', ...file.split('/')), data);
        restored.push(file);
    }
    const removed = [];
    for (const file of liveDataFiles(dataPath)) {
        if (inSet.has(file))
            continue;
        if (isAuth(file)) {
            if (!skipped.includes(file))
                skipped.push(file);
            continue;
        }
        rmSync(join(dataPath, 'cms', ...file.split('/')), { force: true });
        removed.push(file);
    }
    return { restored, removed, skipped, safety: safety.id };
}
