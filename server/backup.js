/**
 * Expiring backups of a site's CMS JSON data.
 *
 * backupDataDir(dataPath, label) copies {dataPath}/cms/*.json and {dataPath}/cms/shop/*.json to
 * {dataPath}/cms/backups/<ISO>-<label>/ (shop files under shop/). A set is complete only when
 * its manifest.json exists; the manifest is written last. Sets are pruned to at most 10 and
 * to at most 30 days old, so erasure (privacy) reaches a backup when it expires.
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
/** An incomplete set (no manifest) older than this is a crashed backup and is removed. */
const INCOMPLETE_GRACE_MS = 60 * 60 * 1000;

/**
 * The personal-data registry entry for backups (§3.10 data inventory). Backups hold copies of
 * every JSON store, so an erase is not applied inside them: it takes effect when the set
 * expires (at most BACKUP_MAX_AGE_DAYS). privacy/registry.js (WS6.35) registers this as is.
 */
export const BACKUP_PERSONAL_DATA_STORE = Object.freeze({
    id: 'backups',
    owner: 'WS6',
    path: 'cms/backups/*',
    fields: Object.freeze(['copies of all cms JSON stores']),
    retention: Object.freeze({ days: BACKUP_MAX_AGE_DAYS, maxSets: BACKUP_MAX_SETS, action: 'expire' }),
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

function readManifest(setDir) {
    try {
        return JSON.parse(readFileSync(join(setDir, MANIFEST), 'utf8'));
    }
    catch {
        return null;
    }
}

/**
 * Every backup set, newest first: { id, dir, label, createdAt, complete, files }.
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
        });
    }
    return sets.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1));
}

/**
 * Remove expired sets: older than maxAgeDays, beyond the newest maxSets complete sets, and
 * incomplete sets (a crash mid-backup) older than one hour. Returns the removed ids.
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
 * Put a complete backup set back into {dataPath}/cms (rollback). The current data is first
 * backed up as `pre-restore`. Files that the set does not contain are left as they are.
 * Returns { restored: [files], safety: <id of the pre-restore set> }.
 */
export function restoreBackup(dataPath, id, { now = new Date() } = {}) {
    const set = listBackups(dataPath).find((entry) => entry.id === id);
    if (!set || !set.complete)
        throw new Error(`No complete backup set ${id}.`);
    // Read the set first: the safety backup below prunes, and may remove an old set.
    const contents = [];
    for (const file of set.files) {
        if (!/^(shop\/)?[^/\\]+\.json$/.test(file))
            continue;
        const from = join(set.dir, ...file.split('/'));
        if (existsSync(from))
            contents.push([file, readFileSync(from)]);
    }
    const safety = backupDataDir(dataPath, 'pre-restore', { now, maxSets: BACKUP_MAX_SETS + 1 });
    const restored = [];
    for (const [file, data] of contents) {
        writeFileAtomic(join(dataPath, 'cms', ...file.split('/')), data);
        restored.push(file);
    }
    return { restored, safety: safety.id };
}
