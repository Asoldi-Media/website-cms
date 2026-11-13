# Release trains

The CMS ships in three trains. Each train is released, canaried and rolled out as one version; work inside a train lands on branches and is not pushed to client sites on its own.

| Version | Name | Contents (CMS plan tasks) | Gate |
|---|---|---|---|
| 2.3.0 | Platform | Hub-config cache, atomic writes and backups, event bus and scheduler, feature registry and enforcement (log mode), cms-spec apply, design system, admin shell, i18n, settings, dashboard, admin test harness, consent baseline | Local golden runs, then the canary site (with a visual check of the consent baseline) |
| 2.4.0 | Commerce and content | Product v2, collections, custom fields, menu ordering, tiers, availability, orders, blog v2, reviews, customer record and privacy registry, content types, media metadata, legal pages, the remaining admin panels | Local golden runs, the canary site, then 3 low-traffic live clients for 72 hours |
| 2.5.0 | Integrations and growth | Webhooks, API keys, scripts and consent banner, Meta, Vipps, Bring, change requests, split tests, wizard, social profiles, site editor, multilingual | Local golden runs, the canary site, 3 clients, then the rest of the fleet in stages |

`scripts/release-train.mjs` holds the same table (`TRAINS`).

## 2.4.0 is open

The 2.4 train is being built. Nothing in it reaches a client site before the 2.4.0 release, and its migrations are
named `2.4.0-...`. These feature keys get their code in this train. Each is in the registry since 2.3.0, so the
train adds no key for them and needs no hub registry sync on their account:

| Feature key | What the train builds behind it |
|---|---|
| `forms.wizard` | The service-picker wizard on website forms |
| `changeRequests` | Change requests from the admin to Asoldi |
| `reviews`, `reviews.onsite`, `reviews.google` | Reviews: moderation, on-site display and Google reviews |
| `site.media` | Media details (alt text, captions, usage) |
| `site.consent`, `integrations.scripts` | The consent banner and the scripts it controls |
| `site.legalPages` | Legal pages (terms, privacy, cookies) |

`TRAINS['2.4.0'].featureKeys` holds the same list. `node scripts/release-train.mjs check 2.4.0 --from v2.3.0` prints
it and fails when a key is missing from the registry. Until the release, its `package.json is 2.4.0` line is a
to-do: the version is set by `node scripts/release.mjs 2.4.0` at step 3 of the checklist. A feature key the train
turns out to need is added to `server/feature-tree.json` by the integrator, never inside a work branch, and then the
hub registry sync ships first (step 2).

## Checklist for one train

Nothing here changes a Hostinger environment variable. Pushes are done by a developer, never by an automated agent.

1. **All tasks of the train are merged**, and these pass in `website-cms`: `npm test`, `npm run lint`, `npm run build:admin`, `npm run test:ui-gallery`, `npm run test:ui-lint` (admin texts), `npm run test:admin-shell` (admin shell in a browser, see [admin-shell.md](admin-shell.md)), and, once it exists, `scripts/jargon-check.mjs`.
2. **Train check:** `node scripts/release-train.mjs check <version> --from v<previous> --hub ../asoldi-website`. It checks:
   - the feature registry is append-only (no key removed, renamed or retyped, no enum value lost; `test/fixtures/feature-keys.v1.json` is frozen);
   - **hub registry sync first:** when the train adds feature keys, bundles or spec sections, the hub's synced copy (`data/cms-feature-tree.json`, written by the hub's sync script) must already match. Push the hub first, then show it with `--hub <hub repo>` or with a saved `GET /api/hub/site-config` response (`--site-config <file>`, read-only) whose `featureTree.registryVersion` is at least the CMS's;
   - the migrations that ship in the train, the data rules the train requires (`requiredMigrations`), the changelog section and the version in `package.json`.
3. **Cut the release:** `node scripts/release.mjs <version>` (bumps the version files, checks the changelog, runs test, lint and `build:admin`), commit the release files and the rebuilt `admin-dist/`, then `node scripts/release.mjs <version> --tag`.
4. **Ship the code:** push `website-cms` and the tag. In the Maker run `node scripts/sync-client-cms.mjs` (the drift guard must show no difference) and the Maker's `npm test` (vendored CMS tests and `cms-capabilities`).
5. **Local golden runs:** the preset and run table in the CMS plan (test plan, local). Record the run ids and results.
6. **Canary site:** push the version to the canary site only (the first live client site chosen for canaries, named in the private delivery plan) through the Maker fleet (`POST /api/cms-fleet` with that one repo) or the fleet v2 canary command. Then:
   - wait for a heartbeat with the new version (every 15 minutes once the scheduler of 2.3.0 is live; before that, opening the admin sends one);
   - save the hub's site record or the heartbeat body read-only, and run `node scripts/release-train.mjs canary --version <version> <snapshot.json>`. It fails on a wrong version, a missing or stale heartbeat (over 24 hours), a failed migration or one not applied yet (`pending`, for example while locked or held), and warns on settings conflicts and would-block feature hits;
   - 2.3.0 only: screenshots of the consent baseline at 1440 and 390 px before any fleet push.
7. **Wider rollout:** 2.4.0 adds 3 low-traffic clients for 72 hours; 2.5.0 then the rest of the fleet in stages (fleet v2). Every stage repeats the canary evaluation for its sites.
8. **Release note:** `node scripts/release-train.mjs notes <version> --from v<previous> --canary <snapshots...>` lists the migrations, the feature keys added, the defaults changed and the canary evidence. Keep it with the release.

If any stage fails, stop and follow [rollback.md](rollback.md).

## Data migrations

- Registry: `MIGRATIONS` in [`server/migrations.js`](../server/migrations.js). Append only; never reorder, rename or remove a shipped migration.
- Each migration is `{ id: '<train>-<name>', train, description, run(ctx) }`. `run` is synchronous and idempotent: on already-migrated data it changes nothing. `ctx` gives `dataPath`, `cmsDir`, `now`, `log`, `readJson(rel)` and `writeJson(rel, value)` (atomic).
- At boot, before the first request, every migration whose train is at or below the running version and that has not finished runs in registry order, after **one backup** of the site's JSON (`cms/backups/<time>-pre-<version>-migrations/`).
- That backup is taken once per pending set, before the first attempt, and pinned: retries after a failure reuse it, and pruning keeps it until the migrations succeed and for 30 days after. A migration that half-applied its changes therefore never pushes the original data out of the 10 kept sets.
- The ledger is `{dataPath}/cms/private/state/migrations.json` (a subfolder of the private folder, so shop file routes never list or serve it). A failure stops the run, is recorded with its error and the backup id, and is retried at the next start.
- A data rule that a train must ship (for 2.3.0: existing sites keep new automatic email off) is listed in `TRAINS[v].requiredMigrations`. The migration that carries it declares `provides: ['<tag>']`, and `release-train.mjs check` fails until it is there.
- Every heartbeat carries `migrations: { items: [{ id, status, at }], failed: [ids], pending: [ids], status, firstBackup, hold?, lockedBy?, lastRun: { at, version, backup }, lastRestore }`. `status` is this process's last attempt (`ok`, `failed`, `locked`, `held` or `none`), and `firstBackup` is the pinned set to restore in a rollback. The hub keeps it on the site record. A non-empty `failed` raises the fleet alert, and a non-empty `pending` means the site serves on data that is not migrated yet. The canary check fails on either.
- Two processes never migrate at once. The lock file in the same folder holds the process id and host. A lock whose process is gone (same host), that holds the starting process's own id (containers reuse ids), or that is older than 10 minutes is taken over at once. A lock that cannot be read (permissions, a virus scanner) is waited on like a live one and taken over when it is old; a process removes the lock only while it is still its own. While a live process holds it, boot waits up to 10 seconds, then serves and retries every 30 seconds from a timer; meanwhile the heartbeat shows `status: 'locked'` and the pending ids.
- A restore ([rollback.md](rollback.md)) puts the folder back to the set's point in time (files the set does not have are removed, so a file a migration created goes too), marks the migrations it undid as `reverted` and holds migrations while the same version runs; another version releases the hold.
- Expired backups are pruned at every start (whatever the migrations did) and once a day, so copies of personal data are gone within 30 days even on a site that takes no new backup.
- From 2.3.0 the canary check also fails a snapshot that has no migrations report at all: a heartbeat or hub record without it is no evidence.

## Feature defaults and keys

- New keys are appended to `server/feature-tree.json`; the hub copy is synced and pushed first (step 2).
- A changed default affects every site that has not set the key. List it in the release note, and when an existing site should keep its old behaviour, ship a migration that writes the old value as the site's own setting.
