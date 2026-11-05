# Platform: hub config, events, scheduler, features and the settings spec

What 2.3.0 adds under every client site. Each part is one module in `server/`, created once per
site in `createCmsRoutes` (`server/routes.js`). Nothing here reads a new environment variable on
a client host.

State files live in `{dataPath}/cms/private/state/`: the private folder's state subfolder, which
the shop file routes (`/shop/admin/files`) never list, serve or delete, and which backups skip.

## Hub config cache (`server/hub-config.js`)

- The hub's `GET /api/hub/site-config` answer is kept in memory for 60 seconds. After that the
  cached answer is still served while one fetch runs in the background; concurrent callers share
  one fetch. `GET /api/cms/config` (the admin's first call) always waits for a fresh answer.
- **Cold start:** after a restart the first call serves the last good answer at once (marked
  stale) and fetches in the background, so a slow hub never holds up the first requests. Only a
  site with no saved answer waits for its first one (up to the 10 s timeout), as before the cache.
- **Last known good:** every valid answer (status 200, a JSON object) is written atomically to
  `state/hub-config.json`, without the one-shot fields `pendingAdmin`, `pendingSettings` and
  `clientAdmin`. When the hub fails or times out (10 s), the last good answer is served and marked
  stale, also after a restart. A failed hub is asked again at most once a minute.
- The built-in fallback (the legacy flags, or the site seed's `setup.legacyFeatures`) is used
  only when no good answer was ever saved.
- The saved file carries a tag of the hub origin and site key (a hash; the key is never written).
  A file written for another site key or hub address is ignored with a warning, so a reused or
  copied data folder never serves another site's features.
- **A site the hub no longer knows:** a reachable hub that answers 404 for the site keeps the
  saved answer in use for 7 days from the first 404 (the start is kept in the saved file, so a
  restart does not reset it). The first 404 after those 7 days deletes the saved answer and the
  built-in fallback applies, as it did on any failed answer before the cache. A good answer ends
  the 404 period. Only an actual 404 answer drops the saved answer, never the clock: after one
  404, eight days of 503 and a restart the saved answer still serves. Timeouts, 5xx answers and
  an unreachable hub never drop it. A site the hub still
  serves (for example during a notice period) keeps getting 200 answers and is not affected.
- **Local source:** `{dataPath}/cms/dev-hub-config.json` stands in for the hub only when there is
  no hub address and the CMS runs in local mode (`CMS_LOCAL_OPEN=1` or `dev-server.mjs`). On any
  other start the file is ignored and a warning names it, so a stray file on a server grants nothing.
- Each good answer runs the change hooks before it is served: the client admin password
  (`pendingAdmin`) and the settings spec (`pendingSettings`).
- `answered(config)` is true only for the answer of the last fetch when that fetch succeeded less
  than 60 seconds ago. The heartbeat's `adminApplied` uses it (see Heartbeat).

## Event bus (`server/events.js`, catalogue `server/event-types.js`)

- `emit(type, data)` appends `{ id, type, at, data }` to the outbox `state/events.jsonl`, runs the
  in-process subscribers and wakes the dispatcher. It never throws into a request.
- Durable subscribers (`subscribe(name, { durable: true, types, handle })`) get every event at
  least once and in order. Their cursors are in `state/events-cursors.json` and move only after
  the handler resolves. A failing event is retried after 1, 5 and 30 minutes and 2 hours, then
  parked (kept in the cursor file with its error) so the rest flows. Handlers must be idempotent
  by `evt.id`. One process dispatches at a time (`state/events-dispatch.lock`); the lock counts
  nested holds, so an inner release never frees it for another process.
- The daily compaction keeps 14 days, never drops an event at or after the lowest cursor, and
  caps the outbox at 50,000 lines. It waits for a running dispatch of its process (and skips
  while one runs). Only the cursors of subscribers registered in this version, or that ran in the
  last 14 days, hold events back; an older row of a subscriber no longer registered is removed
  from the cursor file, so it cannot keep the outbox at its cap.
- Appends and the rewrites (compaction, erasure) share a short lock, `state/events.jsonl.append.lock`
  (an append waits at most 250 ms for it, then appends anyway). A rewrite decides what to keep
  without the lock, then takes it to add the lines appended meanwhile and swap the file, so no
  line another process appends is lost. An append after a torn last line (a process killed while
  appending) starts on a new line. The feature block log works the same way.
- The catalogue is append-only: 27 types, 20 emitted in 2.3.0 (orders, checkouts, customers,
  forms and leads, reviews, bookings, stock, subscriptions, `features.changed`,
  `settings.applied`); the rest are reserved for later work and marked `since: null`.
- The outbox holds e-mail addresses (checkouts, including addresses typed into the cart without
  reminder consent, customers, leads and reviews). It stays in the private state folder, outside
  the backups, and expires with the compaction (14 days; longer only while a registered
  subscriber has not taken an event). `eraseEmail(email)` blanks an address in every event at
  once (ids and order stay, so cursors keep their place). `EVENTS_PERSONAL_DATA_STORE` in
  `server/events.js` describes the store for the personal-data register, next to the backups entry.

## Scheduler (`server/scheduler.js`)

- The one place for timed work. Jobs are `{ id, everyMs }` or a daily `{ id, at: 'HH:MM', tz }`.
- One unref'd timer ticks every minute; `lastRunAt` per job is written to
  `state/scheduler-state.json` before the job starts.
- `state/scheduler.lock` (pid, host and time; stale after 2 minutes) keeps two processes that
  serve the same site from running jobs at once, and the state is read under the lock, so a job
  runs at most once per interval.
- Catch-up: at boot and on the first request after an idle gap (`poke()`), every overdue job
  runs once. A daily job missed while the app slept runs on the next wake inside its window
  (24 hours by default) and not again that day.
- The boot run waits 10 seconds after start (a request before that runs the catch-up at once),
  so the first hub calls go out once the server listens: the hub checks a new site credential by
  calling the site back.
- A job may pass `when()`: while it returns false the job is not due and nothing is written.
- `stop()` clears the minute timer and a boot run that has not started yet.
- Jobs in 2.3.0: `heartbeat` (every 15 minutes and at boot), `backups.prune` (daily),
  `events.dispatch` (every minute, only while a durable subscriber exists), `events.compact`
  (03:30 Oslo), `features.blocks.prune` (03:40 Oslo), `settings.seed` (the seed's setup block,
  every 5 minutes), `blog.autoPosts` (every 6 hours, only with `LOCAL_BLOG_ENABLED` and only
  while `blog.autoPosts` is effective; otherwise one log line per start names the key),
  `email.tick` (every 5 minutes, only while the email engine has work; [email.md](email.md)),
  `email.daily.0800` and `email.daily.1000` (Oslo time, only once a module adds a handler) and
  `privacy.retention` (04:10 Oslo; [personal-data.md](personal-data.md)).
- Tests move the clock with `POST /api/cms/_test/tick { now }`. The route exists only when
  `NODE_ENV=test` and answers only a direct loopback connection (the socket address, no
  `X-Forwarded-For`) with a local Host.

## Features (`server/feature-store.js`)

- The owner's own toggles are in `{dataPath}/cms/features.json` (`{ rev, enabled, updatedAt, by,
  history }`). The resolution rules are in [feature-entitlements.md](feature-entitlements.md).
- **First run** (no `features.json`; also the 2.3.0 migration `2.3.0-features-client-toggles`,
  which `provides` `features.existing-site-email-defaults`):
  - a feature with data stays on: discounts, gift cards, subscriptions, bookings (or a booking
    product), reviews, and cart reminders when a checkout carries reminder consent;
  - a shop module switch the owner set (`shop.modules`) carries over: on stays on, off stays off
    unless the site has data for it. The shop settings save no longer writes `modules`: a sent
    `modules` block is ignored, and a block an earlier version stored stays as it is, because this
    migration reads it. The switches are the feature keys now;
  - a site that existed before gets `email.automations.welcome`, `email.automations.winback` and
    `email.notifications.checkoutStarted` written off, so no new email starts on a live site. Any
    JSON store in `cms/` or `cms/shop/` counts as data, except `features.json`,
    `dev-hub-config.json` (the local stand-in for the hub) and `site-settings.json` (written by
    the settings spec);
  - a brand-new site writes nothing and follows the registry defaults.
- `GET /api/cms/features` (any signed-in rank):
  `{ rev, clientRev, featuresRev, plan, services, enforcement, effective: { key: true }, effectiveList,
  values, nodes: [{ key, parent, type, labelNb, labelEn, hintNb, hintEn, scope, entitled, enabled,
  effective, lock, lockText, canToggle, requires, includedFrom, state }] }`. `state` is `on`, `off`,
  `locked` (Asoldi manages the key) or `notEntitled` (not in the plan).
- `GET /api/cms/features/public`: `{ effective: [keys], values }`, `Cache-Control: public, max-age=60`.
- `PUT /api/cms/features` (owner: the admin rank, a local admin or an Asoldi support session)
  takes `{ rev, set: { key: boolean } }`. A stale `rev` gets 409 `stale_rev`; an agency, locked or
  not-entitled key gets 403 `{ code: 'feature_locked', key, lock }`; all or nothing. A change by
  an Asoldi support session is written to the sign-in audit log. Each change emits
  `features.changed`.

## Enforcement (`server/feature-routes.js`)

- `ROUTE_FEATURES` names, for every route, the feature key it needs or a class that is always
  allowed: `core` (configuration, features, sign-in, users, legal forms, runtimes that serve
  what exists) and `retained` (payment returns and notices, refunds, order reads, documents,
  reports, downloads and personal-data reads and deletes). `test/feature-route-coverage.test.js`
  fails on a route without a row. The first-party visit tracker (`GET /analytics/collect.js`,
  `POST /analytics/collect`) is `core`: it runs on every site and its visits go to Asoldi
  whatever the plan; the owner's analytics pages and settings need `analytics`.
- The mode comes from the hub's `featureEnforcement`: `off`, `log` (the default) or `on`.
  - `log`: the request is served exactly as before and the would-block is counted in
    `state/feature-blocks.jsonl` and per day (Oslo date) for the heartbeat's
    `featureBlocksDaily`. The line file takes about 500 lines a day: the count is read from the
    file once a day per process and again every 50 own lines, so it holds across restarts and
    processes. The daily `features.blocks.prune` job keeps the last 14 days.
  - `on`: admin calls get 403 `{ code: 'feature_off', key }`, browser pages and form posts 404
    "Ikke tilgjengelig", other public calls 404 `{ code: 'feature_off' }`.
- Requests never wait for the hub: they are decided on the config at hand (memory, else the
  saved answer). With none yet (a first start before any hub answer) the default mode applies:
  the request is served and checked in the background once the config arrives.
- `requireFeature(key)` is the same check as route middleware; jobs use `check(key)`, which may
  wait for the config.

## Settings spec (`server/settings-spec.js`, schema `server/cms-spec-schema.js`)

- One channel for settings from Asoldi: `{ rev, sections, force }` from the hub's `pendingSettings`
  (on every good hub answer) and from the site seed's `setup` block (at boot and when the seed
  file changes). The higher revision wins; an equal or lower one is a no-op.
- A section is written only when the owner has not changed it in the admin, or when `force`
  names it; otherwise it is left alone and reported as a conflict. Saving shop settings in the
  admin stamps the sections that changed. One edit map in `state/settings-spec.json`
  (`{ appliedRev, appliedSource, editedAt, conflicts, rejected, deferred, history, sections }`).
- **The ledger also remembers what a spec wrote.** `sections` holds, per section, `{ appliedRev,
  appliedHash, at }`: the hash is of the section's value (sorted keys) right after the write. A section
  counts as edited when it has an edit time, **or** when its value no longer hashes to `appliedHash`.
  That catches a save made by an older CMS after a rollback (it knows no edit map), so rev 2 after
  a 2.3, 2.2, 2.3 round trip reports a conflict instead of overwriting the owner's value. A forced
  section is written and its hash replaced. The `email` section is not hashed (its parts have their
  own edit keys).
- **The seed fills what the hub did not decide.** `applyUnheld(spec)` applies the sections of the
  seed's `setup` (`specFromSeed` in `server/setup-source.js`) that no earlier spec decided here, without
  moving the applied revision. It runs after the seed is read and after each hub spec. Sections that
  were written, kept, in conflict, forced, rejected or removed are never taken from the seed again.
- **Promotion.** A spec may carry `promotion: { at, by, archive }`. When it turns `shop.orders.testMode`
  from true to false and `archive` is true, the CMS first writes the test data to
  `cms/private/test-archive-<time>.json` (test orders with the bookings, gift cards, subscriptions,
  downloads, checkouts and customers they made, and the leads and form answers received before `at`),
  reads the file back, and only then saves the setting and clears that data (the shop's
  `archiveAndClearTestData()`). If the archive cannot be written nothing is saved or cleared and the
  section is reported as rejected. The archive is a registered personal-data store: kept 30 days,
  an erase removes the rows that name the address. The section is still guarded by the edit map: a
  spec that must promote a site whose owner changed the orders settings has to force `shop.orders`.
- **Sites from before 2.3.0:** the migration `2.3.0-settings-owner-edits` (also run at every
  start before any spec, which changes nothing once done) stamps each shop settings section whose
  stored value differs from the defaults, since before 2.3.0 only the owner wrote the shop
  settings. The first spec then reports those sections as conflicts instead of overwriting them.
  It does nothing once a spec has applied a revision on the site, and keeps existing stamps.
- Processes that serve the same site share `state/settings-spec.lock`: applying a spec, a stamp,
  and the shop settings save together with its stamp run one at a time, so a spec never lands
  between an owner's save and its stamp. When the lock stays busy for 3 seconds the work goes on
  without it and the edit map is merged with the file just before each write.
- Sections: `shop.seller`, `shop.tax`, `shop.shipping`, `shop.checkout`, `shop.orders` and
  `shop.bookings` go to the shop settings; `shop.mode` to `cms/shop-mode.json` (see
  [orders.md](orders.md)); `general`, `shop.menuOrdering`, `reviews`, `social`, `integrations`,
  `legal`, `compliance` and `wizards` to `cms/site-settings.json` until they get stores of their own
  (reported as `stored`, not `applied`); `email` to the email settings and `contentTypes` to the
  content type store (`server/content-types-store.js`), both also reported as `stored` while nothing
  sends from or renders them (`EMAIL_SECTION_STORE_ONLY`, `CONTENT_TYPES_STORE_ONLY`: the track that
  reads the store sets its flag to false and the kept value is applied at the next start).
  `customFields`, `content.seed` and `blog` have no store yet (reported as skipped), and so has
  `privacy` (`privacy.retention.mode`: `report` by default, `delete`; the retention job registers its
  handler). An invalid section is left out with its error
  paths; the rest of the revision applies.
- **Deferred sections:** a stored or skipped section is also kept in `deferred` with its value,
  revision and force flag, because the applied revision moves on and the hub does not send it
  again. At start, after the handlers are registered, `applyDeferred()` applies each kept section
  that now has a real store, with the same edit-map rules (an owner edit is a conflict unless the
  revision forced the section). A newer revision that names a section replaces or clears its row.
- The `email` section (`server/email/settings.js`) is merged part by part into
  `cms/email/settings.json`. A part the owner edited (`email.<part>` in the edit map) is skipped
  unless the spec forces `email`; the section's `features` set the owner's email toggles unless
  the owner changed an email toggle (`email.features`).
- **Content types** (`{dataPath}/cms/content-types.json`): the definitions the `contentTypes` section
  sends and an `enabled` flag for every type, built-in or custom. The owner's flag wins over the
  spec's until a forced spec clears it; a type with no flag is on; a type the spec stops listing stays.
- `server/cms-spec-schema.js` is the source of the validator. The hub keeps a byte copy
  (`lib/cms-spec-schema.js`, made by the registry sync); `server/settings-spec-schema.js` re-exports it
  under the old name. Section owners are area words (`cms`, `email`). `test/settings-spec-parity.test.js`
  runs `test/fixtures/settings-spec-cases.json` through the CMS file and a hub copy when
  `CMS_HUB_SOURCE_DIR` points at a hub checkout (also byte equality with `CMS_HUB_SOURCE_SYNCED=1`).

## Heartbeat

Sent at boot, every 15 minutes and on config loads (an identical one within 5 minutes is skipped).
A scheduled beat first fetches the site config (the 60 second cache has expired by then anyway):
about 8 hub calls an hour per running site.
`adminApplied` is true only when the config the beat reports is the answer of a fetch that just
succeeded and carried the client admin password the CMS applied (a beat handed an older answer that
claims it fetches a new one first). A cached answer, or the saved
one after a failed fetch, never claims it, so a password the superadmin sets within the cache
time stays pending on the hub until the CMS has fetched and applied it.
Besides the version, admin and migration fields it carries `effective` (comma-joined sorted keys),
`effectiveHash` (`sha256:` of that text), `featuresRev`, `clientFeaturesRev`, `featureBlocksDaily`
(`[{ date, count, top: [{ key, route, count }] }]`, at most 14 days), `settingsRevApplied`,
`settingsConflicts` and `settingsDeferred` (the sections kept for a later version). Once the hub has
sent an email block it also carries `email` (the engine's mode, key id, last tick and due steps;
never an address or a key) and the `x-email-key` header ([email.md](email.md)).

## Running the tests

`npm test` runs every test file in parallel. On a busy machine (CI, an integration run next to
other suites) use `node --test --test-concurrency=3 test/*.test.js`: the multi-process and boot
tests give up after 20 seconds, and fewer parallel files keep them well inside that. Set
`CMS_HUB_SOURCE_DIR` to a hub checkout to run the settings schema parity test.
