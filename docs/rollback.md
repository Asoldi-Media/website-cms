# Rolling back a CMS release

Use this when a canary stage fails, a migration fails, or a released version misbehaves on a site. Nothing here changes a Hostinger environment variable.

Order matters: CMS versions before 2.3.0 ignore `restore-request.json` and the migration ledger. So when data has to go back too, restore it **while the release being rolled back (2.3.0 or later) still runs**, check the restore, and only then put the old version back.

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

If the site already runs a version before 2.3.0, a restore request waits unread until a 2.3.0+ version starts. To restore at once, copy the set's files from `cms/backups/<id>/` (and `shop/`) over `cms/` with the file manager, leaving the sign-in and session files above alone, and delete the data files in `cms/` and `cms/shop/` that the set's `manifest.json` does not list (copy them aside first). Then delete `cms/private/state/migrations.json`, so the next 2.3.0+ start runs every migration again (migrations are idempotent). The ledger holds the record of whether the site was new at its first start, so deleting it makes the next start record that again from the restored data: a restored site that has data is recorded as having data.

## 2. Put the previous code back

1. In the site's repository, revert the commit that updated the CMS (`git revert <commit>`) and push it. The previous vendored copy is then in the repository and the host redeploys it. The target is the version the site ran before (2.3.0 for sites built by the website maker). There is no pinned downgrade: nothing reads a `desiredCmsVersion`, and the Maker fleet only pushes its own vendored version and refuses to go back to an older one.
2. Check the next heartbeat: `packageVersion` is the previous version.

Most data changes in a train are additive (new fields, new files), and older versions ignore fields and files they do not know, so the previous code runs on migrated data too; step 1 is needed only for damaged data. The one exception is the posts migration of 2.4.0 (see below).

## 3. Fix forward

- A failed migration is retried at every start. Fix it in a patch release of the same train; migrations that already finished are not run again.
- A new version releases the hold: the patch release runs the reverted migrations again on the restored data. Re-releasing the very same version keeps them held; release the hold with `node scripts/cms-backup.mjs release-hold --data <dataPath>` or by deleting `migrations-hold.json`.
- After the fix, push the fixed version to the site again and repeat the canary stage that failed.

## Backups

- `cms/backups/<time>-<label>/` holds copies of `cms/*.json` and `cms/shop/*.json`, with a `manifest.json` written last. Secrets, uploads and media are not copied.
- At most 10 sets are kept and none older than 30 days; an erasure request reaches the copies when they expire. Pruning runs whenever a set is made, at every start and once a day, so this holds on a site that takes no new backup for months.
- A set pinned by boot migrations (`pin.json` in the set) is kept outside those limits until the migrations succeed, and for 30 days after that. It is the `firstBackup` of the heartbeat.
- A restore keeps the replaced data, including the files it removed, as a `pre-restore` set. A set whose manifest has no file list is refused.

## 2.4.0

Roll back by reverting the CMS-update commit in the site's repository (step 2). The dark-defaults migration only writes explicit false values for the keys it pins (`changeRequests`, `site.legalPages`, `site.consent`, `email.automations.backInStock`, `seo.productFeed`). They do not have to be removed before the older code runs: 2.3.1 ignores a stored value for an agency key and reads a stored false on a client key as off (see below). `2.4.0-categories-v2` adds a parent and a handle on each category. `2.4.0-posts-v2` adds categories, tags and a reading time, and leaves the original posts file as `posts.v1-copy.json`. After a rollback to 2.3.1, that version applies a stored false only to client-scope keys: the features API and the heartbeat list `site.legalPages` and `email.automations.backInStock` as off, while `changeRequests`, `site.consent` and `seo.productFeed` read as they did on 2.3.1 before the upgrade. `clientRev` is bumped (the heartbeat reports that same revision as `clientFeaturesRev`). Public pages are the same as before the upgrade.

The 2.4.0 migrations add fields and files, but the posts migration rewrites `posts.json`: it normalises every post, sanitises rich text, drops blocks of an unknown type and image blocks without an http(s) or relative address, and drops a post without an id. Before it changes anything it copies the original file once, byte for byte, to `cms/posts.v1-copy.json`. To get the exact original bytes back after a rollback, copy `cms/posts.v1-copy.json` over `cms/posts.json` (the migration's `reverse` does the same). Older code reads the normalised posts, so this is needed only when something that was dropped has to come back. The copy holds the posts as they were at the upgrade, so copying it back also removes every post created or edited after the upgrade; save those first (`GET /api/cms/admin/export/data` lists them) and add them again afterwards.

A data directory the migrations have changed still serves the same product list, categories, posts, config and admin order list on 2.3.1 and 2.2.2, apart from the `expected` lines described below. Check that with:

```sh
node scripts/migration-downgrade.mjs --ref v2.3.1 --ref v2.2.2
```

The script builds an invented shop, runs every `server/migrations/2.4.0-*.js` migration on a copy, and starts each older server twice (the data from before those migrations, then the migrated copy). Each ref prints `endpoints compared N, differences D`. A difference of 0 means those payloads match. A line that starts with `expected` is one of the pinned keys above reading as off, or `clientRev` moving from 1 to 2. Any other difference, or a ref that compared no endpoints, makes the command fail. `--keep` leaves the temporary copies on disk.

## 2.4.3

Roll back by reverting the CMS-update commit in the site's repository (step 2). This release has no data migration, so the earlier version runs on the data as it is. One thing the code does not undo: the sweep that removes campaign discount codes 30 days after they end deletes those rows from the shop's discounts. Rolling the code back does not bring a removed row back; a backup set made before the sweep does (step 1), and a campaign that is sent again makes new codes in any case.
