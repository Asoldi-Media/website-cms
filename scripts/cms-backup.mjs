#!/usr/bin/env node
/**
 * Backups of one site's CMS data directory (rollback runbook: docs/rollback.md).
 *
 *   node scripts/cms-backup.mjs list --data <dataPath>
 *   node scripts/cms-backup.mjs create --data <dataPath> [--label manual]
 *   node scripts/cms-backup.mjs restore --data <dataPath> --id <set>          (site stopped; local copies)
 *   node scripts/cms-backup.mjs request-restore --data <dataPath> --id <set> --by <name> --reason <text>
 *        (writes cms/private/state/restore-request.json; the site restores the set at its next start)
 *   node scripts/cms-backup.mjs prune --data <dataPath>
 */
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupDataDir, listBackups, pruneBackups, restoreBackup } from '../server/backup.js';
import { writeJsonAtomic } from '../server/atomic-write.js';
import { cmsStateDir, restoreRequestPath } from '../server/migrations.js';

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
    for (const s of sets) log(`${s.id}  ${s.createdAt}  ${s.complete ? `${s.files.length} files` : 'INCOMPLETE'}`);
    return 0;
  }
  if (command === 'create') {
    const set = backupDataDir(data, f.label || 'manual');
    log(`Created ${set.id} (${set.files.length} files).${set.pruned.length ? ` Pruned ${set.pruned.join(', ')}.` : ''}`);
    return 0;
  }
  if (command === 'restore') {
    if (!f.id) {
      log('Pass --id <backup set> (see list).');
      return 2;
    }
    const result = restoreBackup(data, String(f.id));
    log(`Restored ${result.restored.length} files from ${f.id}. The replaced data is in ${result.safety}.`);
    return 0;
  }
  if (command === 'request-restore') {
    if (!f.id || !listBackups(data).some((s) => s.id === f.id && s.complete)) {
      log('Pass --id <complete backup set> (see list).');
      return 2;
    }
    mkdirSync(cmsStateDir(data), { recursive: true });
    writeJsonAtomic(restoreRequestPath(data), { backupId: String(f.id), requestedBy: String(f.by || ''), reason: String(f.reason || ''), at: new Date().toISOString() });
    log(`The site restores ${f.id} at its next start (${restoreRequestPath(data)}).`);
    return 0;
  }
  if (command === 'prune') {
    const removed = pruneBackups(data);
    log(removed.length ? `Removed ${removed.join(', ')}.` : 'Nothing to prune.');
    return 0;
  }
  log('Commands: list, create, restore, request-restore, prune.');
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
