# Rolling back a CMS release

Use this when a canary stage fails, a migration fails, or a released version misbehaves on a site. Nothing here changes a Hostinger environment variable.

Order matters: CMS versions before 2.3.0 ignore `restore-request.json` and the migration ledger. So when data has to go back too, restore it **while the release being rolled back (2.3.0 or later) still runs**, check the restore, and only then pin the old version.

## 1. Restore the data, only if it is needed

Restore only when a migration damaged data or the previous version cannot use it. Otherwise go to step 2.

1. Find the backup made before the migrations' first attempt: the heartbeat's `migrations.firstBackup` (kept on the hub's site record), or `node scripts/cms-backup.mjs list --data <dataPath>` where the data folder is reachable (that set is shown as `pinned`). A failing migration retries at every start but always reuses this one pinned set, so it still holds the data from before the release.
2. Ask the site to restore it at its next start. Where the data folder is reachable as files:

   ```sh
   node scripts/cms-backup.mjs request-restore --data <dataPath> --id <backup id> --by <name> --reason "<why>"
   ```

   On a Hostinger site a developer writes the same file through the file manager: `{dataPath}/cms/private/state/restore-request.json` with `{ "backupId": "<id>", "requestedBy": "<name>", "reason": "<why>" }`.
   - Sign-in and session stores stay as they are: `admin.json`, `users.json`, `sso-nonces.json`, `audit.json`, `shop/sessions.json`, `shop/loginTokens.json` and `shop/audit.json`. A rollback therefore never undoes a password change or admin rotation, never brings back a revoked session or a used one-time token, and never drops audit rows. Add `--include-auth` (`"includeAuth": true`) only when those files themselves were damaged.
3. Restart the site (a deploy restarts it). At start, under the migration lock, the CMS:
   - backs up the current data as `pre-restore`, then copies the set back and removes the data files (`cms/*.json`, `cms/shop/*.json`) that the set does not have, such as a file a bad migration created. The `pre-restore` set keeps them, and the ledger row lists them as `removed`;
   - marks every migration that finished after the set was made as `reverted`, so it runs again later;
   - holds migrations while the same version runs (`cms/private/state/migrations-hold.json`), so the release being rolled back does not migrate the restored data again. Pass `--no-hold` (`"holdMigrations": false`) to let them run again at once;
   - deletes the request and records the restore in the ledger (`runs`).
4. Check the next heartbeat: `migrations.lastRestore` names the set with status `ok`, `migrations.status` is `held` and `migrations.pending` lists the reverted migrations. Because files made after the set were removed, a fixed migration that creates a file (for example `features.json`) writes it again instead of finding the damaged one.
5. For a local copy with the site stopped: `node scripts/cms-backup.mjs restore --data <dataPath> --id <backup id> [--include-auth]`. It also marks the undone migrations `reverted`.

If the site already runs a version before 2.3.0, a restore request waits unread until a 2.3.0+ version starts. To restore at once, copy the set's files from `cms/backups/<id>/` (and `shop/`) over `cms/` with the file manager, leaving the sign-in and session files above alone, and delete the data files in `cms/` and `cms/shop/` that the set's `manifest.json` does not list (copy them aside first). Then delete `cms/private/state/migrations.json`, so the next 2.3.0+ start runs every migration again (migrations are idempotent).

## 2. Put the previous code back

1. In the hub's superadmin, set the site's `desiredCmsVersion` to the previous version (for a fleet-wide problem, on every affected site).
2. The fleet (Maker `POST /api/cms-fleet`, or fleet v2) pushes that version to the site's repository; Hostinger deploys it.
3. Check the next heartbeat: `packageVersion` is the previous version.

Every data change in a train is additive (new fields, new files), and older versions ignore fields and files they do not know, so the previous code runs on migrated data too; step 1 is needed only for damaged data.

## 3. Fix forward

- A failed migration is retried at every start. Fix it in a patch release of the same train; migrations that already finished are not run again.
- A new version releases the hold: the patch release runs the reverted migrations again on the restored data. Re-releasing the very same version keeps them held; release the hold with `node scripts/cms-backup.mjs release-hold --data <dataPath>` or by deleting `migrations-hold.json`.
- After the fix, clear the version pin (`desiredCmsVersion`) and repeat the canary stage that failed.

## Backups

- `cms/backups/<time>-<label>/` holds copies of `cms/*.json` and `cms/shop/*.json`, with a `manifest.json` written last. Secrets, uploads and media are not copied.
- At most 10 sets are kept and none older than 30 days; an erasure request reaches the copies when they expire. Pruning runs whenever a set is made, at every start and once a day, so this holds on a site that takes no new backup for months.
- A set pinned by boot migrations (`pin.json` in the set) is kept outside those limits until the migrations succeed, and for 30 days after that. It is the `firstBackup` of the heartbeat.
- A restore keeps the replaced data, including the files it removed, as a `pre-restore` set. A set whose manifest has no file list is refused.
