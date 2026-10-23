#!/usr/bin/env node
/**
 * Backups of one site's CMS data directory (rollback runbook: docs/rollback.md).
 *
 *   node scripts/cms-backup.mjs list --data <dataPath>
 *   node scripts/cms-backup.mjs create --data <dataPath> [--label manual]
 *   node scripts/cms-backup.mjs restore --data <dataPath> --id <set> [--include-auth]   (site stopped; local copies)
 *   node scripts/cms-backup.mjs request-restore --data <dataPath> --id <set> --by <name> --reason <text> [--include-auth] [--no-hold]
 *        (writes cms/private/state/restore-request.json; a 2.3.0+ site restores the set at its next start)
 *   node scripts/cms-backup.mjs release-hold --data <dataPath>
 *   node scripts/cms-backup.mjs prune --data <dataPath>
 *
 * A restore copies the set back and removes data files the set does not have (made after it);
 * the replaced data is kept as a pre-restore set. Restores leave admin and user credentials, sessions, one-time tokens, SSO nonces and audit logs
 * as they are unless --include-auth is given (RESTORE_SKIPPED_BY_DEFAULT in server/backup.js).
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupDataDir, listBackups, pruneBackups, restoreBackup } from '../server/backup.js';
import { writeJsonAtomic } from '../server/atomic-write.js';
import { cmsStateDir, migrationsHoldPath, readMigrationsHold, restoreRequestPath, revertMigrationsSince } from '../server/migrations.js';

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[(i += 1)] : true;
  }
  return out;
}

/** Run one command; returns the process exit code. */
export function run(argv, log = console.log) {
  const [command] = argv;
  const f = flags(argv.slice(1));
  const data = f.data ? path.resolve(String(f.data)) : '';
  if (!data || !existsSync(path.join(data, 'cms'))) {
    log('Pass --data <site data directory> (the folder that holds cms/).');
    return 2;
  }
  if (command === 'list') {
    const sets = listBackups(data);
    if (!sets.length) log('No backups.');
    for (const s of sets) log(`${s.id}  ${s.createdAt}  ${s.complete ? `${s.files.length} files` : 'INCOMPLETE'}${s.pin ? `  pinned${s.pin.until ? ` until ${s.pin.until}` : ''}` : ''}`);
    return 0;
  }
  if (command === 'create') {
    const set = backupDataDir(data, f.label || 'manual');
    log(`Created ${set.id} (${set.files.length} files).${set.pruned.length ? ` Pruned ${set.pruned.join(', ')}.` : ''}`);
    return 0;
  }
  if (command === 'restore') {
    const set = f.id ? listBackups(data).find((s) => s.id === f.id && s.complete) : null;
    if (!set) {
      log('Pass --id <complete backup set> (see list).');
      return 2;
    }
    const result = restoreBackup(data, set.id, { includeAuth: f['include-auth'] === true });
    const reverted = revertMigrationsSince(data, set.createdAt, { backupId: set.id });
    log(`Restored ${result.restored.length} files from ${set.id}. The replaced data is in ${result.safety}.`);
    if (result.removed.length) log(`Removed files made after the set: ${result.removed.join(', ')} (kept in ${result.safety}).`);
    if (result.skipped.length) log(`Left as they are (sign-in, sessions, audit): ${result.skipped.join(', ')}. Pass --include-auth to restore them too.`);
    if (reverted.length) log(`Migrations that will run again at the next start of a version that has them: ${reverted.join(', ')}.`);
    return 0;
  }
  if (command === 'request-restore') {
    if (!f.id || !listBackups(data).some((s) => s.id === f.id && s.complete)) {
      log('Pass --id <complete backup set> (see list).');
      return 2;
    }
    mkdirSync(cmsStateDir(data), { recursive: true });
    writeJsonAtomic(restoreRequestPath(data), {
      backupId: String(f.id),
      requestedBy: String(f.by || ''),
      reason: String(f.reason || ''),
      includeAuth: f['include-auth'] === true,
      holdMigrations: f['no-hold'] !== true,
      at: new Date().toISOString(),
    });
    log(`The site restores ${f.id} at its next start (${restoreRequestPath(data)}). Only CMS 2.3.0 and later read this file.`);
    return 0;
  }
  if (command === 'release-hold') {
    const hold = readMigrationsHold(data);
    if (!hold) {
      log('No migration hold.');
      return 0;
    }
    rmSync(migrationsHoldPath(data), { force: true });
    log(`Released the hold of ${hold.version}; pending migrations run at the next start.`);
    return 0;
  }
  if (command === 'prune') {
    const removed = pruneBackups(data);
    log(removed.length ? `Removed ${removed.join(', ')}.` : 'Nothing to prune.');
    return 0;
  }
  log('Commands: list, create, restore, request-restore, release-hold, prune.');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(run(process.argv.slice(2)));
  }
  catch (error) {
    console.error(error?.message || error);
    process.exit(1);
  }
}
