# Release trains

The CMS ships in three trains. Each train is released, canaried and rolled out as one version; work inside a train lands on branches and is not pushed to client sites on its own.

| Version | Name | Contents (CMS plan tasks) | Gate |
|---|---|---|---|
| 2.3.0 | Platform | Hub-config cache, atomic writes and backups, event bus and scheduler, feature registry and enforcement (log mode), cms-spec apply, design system, admin shell, i18n, settings, dashboard, admin test harness, consent baseline | Local golden runs, then the canary site (with a visual check of the consent baseline) |
| 2.4.0 | Commerce and content | Product v2, collections, custom fields, menu ordering, tiers, availability, orders, blog v2, reviews, customer record and privacy registry, content types, media metadata, legal pages, the remaining admin panels | Local golden runs, the canary site, then 3 low-traffic live clients for 72 hours |
| 2.5.0 | Integrations and growth | Webhooks, API keys, scripts and consent banner, Meta, Vipps, Bring, change requests, split tests, wizard, social profiles, site editor, multilingual | Local golden runs, the canary site, 3 clients, then the rest of the fleet in stages |

`scripts/release-train.mjs` holds the same table (`TRAINS`).

## Checklist for one train

Nothing here changes a Hostinger environment variable. Pushes are done by a developer, never by an automated agent.

1. **All tasks of the train are merged**, and these pass in `website-cms`: `npm test`, `npm run lint`, `npm run build:admin`, `npm run test:ui-gallery`, and, once they exist, `npm run test:admin`, `scripts/i18n-check.mjs` and `scripts/jargon-check.mjs`.
2. **Train check:** `node scripts/release-train.mjs check <version> --from v<previous> --hub ../asoldi-website`. It checks:
   - the feature registry is append-only (no key removed, renamed or retyped, no enum value lost; `test/fixtures/feature-keys.v1.json` is frozen);
   - **hub registry sync first:** when the train adds feature keys, bundles or spec sections, the hub's synced copy (`data/cms-feature-tree.json`, written by the hub's sync script) must already match. Push the hub first, then show it with `--hub <hub repo>` or with a saved `GET /api/hub/site-config` response (`--site-config <file>`, read-only) whose `featureTree.registryVersion` is at least the CMS's;
   - the migrations that ship in the train, the changelog section and the version in `package.json`.
3. **Cut the release:** `node scripts/release.mjs <version>` (bumps the version files, checks the changelog, runs test, lint and `build:admin`), commit the release files and the rebuilt `admin-dist/`, then `node scripts/release.mjs <version> --tag`.
4. **Ship the code:** push `website-cms` and the tag. In the Maker run `node scripts/sync-client-cms.mjs` (the drift guard must show no difference) and the Maker's `npm test` (vendored CMS tests and `cms-capabilities`).
5. **Local golden runs:** the preset and run table in the CMS plan (test plan, local). Record the run ids and results.
6. **Canary site:** push the version to the canary site only (the first live client site chosen for canaries, named in the private delivery plan) through the Maker fleet (`POST /api/cms-fleet` with that one repo) or the fleet v2 canary command. Then:
   - wait for a heartbeat with the new version (every 15 minutes once the scheduler of 2.3.0 is live; before that, opening the admin sends one);
   - save the hub's site record or the heartbeat body read-only, and run `node scripts/release-train.mjs canary --version <version> <snapshot.json>`. It fails on a wrong version, a missing or stale heartbeat (over 24 hours), or a failed migration, and warns on settings conflicts and would-block feature hits;
   - 2.3.0 only: screenshots of the consent baseline at 1440 and 390 px before any fleet push.
7. **Wider rollout:** 2.4.0 adds 3 low-traffic clients for 72 hours; 2.5.0 then the rest of the fleet in stages (fleet v2). Every stage repeats the canary evaluation for its sites.
8. **Release note:** `node scripts/release-train.mjs notes <version> --from v<previous> --canary <snapshots...>` lists the migrations, the feature keys added, the defaults changed and the canary evidence. Keep it with the release.

If any stage fails, stop and follow [rollback.md](rollback.md).

## Data migrations

- Registry: `MIGRATIONS` in [`server/migrations.js`](../server/migrations.js). Append only; never reorder, rename or remove a shipped migration.
- Each migration is `{ id: '<train>-<name>', train, description, run(ctx) }`. `run` is synchronous and idempotent: on already-migrated data it changes nothing. `ctx` gives `dataPath`, `cmsDir`, `now`, `log`, `readJson(rel)` and `writeJson(rel, value)` (atomic).
- At boot, before the first request, every migration whose train is at or below the running version and that has not finished runs in registry order, after **one backup** of the site's JSON (`cms/backups/<time>-pre-<version>-migrations/`).
- The ledger is `{dataPath}/cms/private/state/migrations.json` (a subfolder of the private folder, so shop file routes never list or serve it). A failure stops the run, is recorded with its error and the backup id, and is retried at the next start.
- Every heartbeat carries `migrations: { items: [{ id, status, at }], failed: [ids], lastRun: { at, version, backup } }`. The hub keeps it on the site record; a non-empty `failed` raises the fleet alert.
- Two processes never migrate at once (a lock file in the same folder; a lock older than 10 minutes is taken over).

## Feature defaults and keys

- New keys are appended to `server/feature-tree.json`; the hub copy is synced and pushed first (step 2).
- A changed default affects every site that has not set the key. List it in the release note, and when an existing site should keep its old behaviour, ship a migration that writes the old value as the site's own setting.
