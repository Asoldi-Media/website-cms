# Rolling back a CMS release

Use this when a canary stage fails, a migration fails, or a released version misbehaves on a site. Nothing here changes a Hostinger environment variable.

## 1. Put the previous code back

1. In the hub's superadmin, set the site's `desiredCmsVersion` to the previous version (for a fleet-wide problem, on every affected site).
2. The fleet (Maker `POST /api/cms-fleet`, or fleet v2) pushes that version to the site's repository; Hostinger deploys it.
3. Check the next heartbeat: `packageVersion` is the previous version.

Every data change in a train is additive (new fields, new files), and older versions ignore fields they do not know, so the previous code runs on the migrated data. Versions before 2.3.0 ignore the migration ledger.

## 2. Restore the data, only if it is needed

Restore only when a migration damaged data or the previous version cannot use it.

1. Find the backup made before the migrations: the heartbeat's `migrations.lastRun.backup` (kept on the hub's site record), or `node scripts/cms-backup.mjs list --data <dataPath>` where the data folder is reachable.
2. Ask the site to restore it at its next start. Where the data folder is reachable as files:

   ```sh
   node scripts/cms-backup.mjs request-restore --data <dataPath> --id <backup id> --by <name> --reason "<why>"
   ```

   On a Hostinger site a developer writes the same file through the file manager: `{dataPath}/cms/private/state/restore-request.json` with `{ "backupId": "<id>", "requestedBy": "<name>", "reason": "<why>" }`.
3. Restart the site (a deploy restarts it). At start the CMS first backs up the current data as `pre-restore`, then copies the set back, deletes the request and records the restore in the migration ledger (`runs`), which the heartbeat reports.
4. For a local copy with the site stopped: `node scripts/cms-backup.mjs restore --data <dataPath> --id <backup id>`.

## 3. Fix forward

- A failed migration is retried at every start. Fix it in a patch release of the same train; migrations that already finished are not run again.
- After the fix, clear the version pin (`desiredCmsVersion`) and repeat the canary stage that failed.

## Backups

- `cms/backups/<time>-<label>/` holds copies of `cms/*.json` and `cms/shop/*.json`, with a `manifest.json` written last. Secrets, uploads and media are not copied.
- At most 10 sets are kept and none older than 30 days; an erasure request reaches the copies when they expire. A restore keeps the replaced data as a `pre-restore` set.
