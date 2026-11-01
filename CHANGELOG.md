# Changelog

## 2.3.0 (unreleased)

- Website forms can bind a terms or privacy checkbox to the new `termsAccept` lead key: the lead records `termsAcceptedAt` and its marketing consent stays unchanged. Each bound form in `cms.site.json` may carry `consentEvidence` (the box, heading and button text the visitor saw). Existing seeds and forms work as before.
- An inbox form whose field map names a consent or terms box keeps the answer as an extra field (`yes` or `no`) on the submission.
- Hub config cache: the hub's site config is kept for 60 seconds and refreshed in the background, and the last good answer is saved, so a hub that is down never switches a site's features off. After a restart the saved answer is served at once while the hub is asked in the background, so a slow hub does not delay the first requests. The saved answer belongs to one site key and hub address; when the hub answers 404 for the site for 7 days, it is dropped and the built-in defaults apply. `dev-hub-config.json` is read only in local mode without a hub. See [docs/platform.md](docs/platform.md).
- Event bus and scheduler: orders, checkouts, customers, forms, leads, reviews, bookings, stock and subscriptions emit events to a durable outbox with retrying subscribers. The outbox keeps 14 days (an e-mail address can be blanked at once for an erasure). One scheduler runs timed work with catch-up after idle periods and a lock shared by all processes of a site; it sends the heartbeat at start and every 15 minutes (each scheduled beat first fetches the site config, so a running site calls the hub about 8 times an hour, and the beat reports only what that answer asked for) and prunes backups daily.
- Features: `GET /api/cms/features`, `GET /api/cms/features/public` and `PUT /api/cms/features` (owner; revision checked, Asoldi-managed keys locked). `GET /api/cms/config` adds the effective `featureTree`. On first start each site's toggles are written from its data; a site that existed before keeps new automatic email (welcome, win-back, checkout started) off.
- Feature enforcement in log mode: every route is mapped to a feature, and requests a feature would block are counted per day for the hub. Responses do not change until the hub turns enforcement on for a site, and requests never wait for the hub to decide. The site's visit tracker is always allowed. The block log keeps about 500 lines a day for 14 days.
- Automatic local posts (`LOCAL_BLOG_ENABLED`) run only while `blog.autoPosts` is effective. Under the current plans that is Tier 2 and Tier 3: a site without a plan, with a custom plan or on Tier 1 stops writing automatic posts after this update, and says so once per start in the log.
- Settings spec: Asoldi's settings reach the CMS through one channel (the hub's `pendingSettings` or the site seed's `setup`), applied once per revision. Sections the owner changed in the admin are kept and reported as conflicts, also when several processes serve the site (a shared lock). On a site from before this version, shop settings sections the owner had changed from the defaults count as edited (migration `2.3.0-settings-owner-edits`). Sections nothing reads yet are kept with their revision and applied when a later version adds their store. Includes the `email` section (sender, reminder steps, notices, email toggles).
- The heartbeat adds `effective`, `effectiveHash`, `featuresRev`, `clientFeaturesRev`, `featureBlocksDaily`, `settingsRevApplied`, `settingsConflicts` and `settingsDeferred`.
- Contract version 2: new page kinds, slots (cart, page title, privacy notice and more), the `data-cms-*` attribute list, commands, route keys, funnel and shop modes and SEO feelers, each recorded with its release and the area that asked for it. Every version 1 name stays. `checkCmsHtmlCompatibility` checks the `data-cms-*` values of published pages, and the seed check also covers `minCms`, route keys, funnel modes and binding slots, and holds a version 1 seed to the version 1 page kinds. See [docs/cms-contract.md](docs/cms-contract.md).
- `cms.site.json` version 2 keeps routes, shell, theme, brand, publish target, setup, funnel, page bindings, the catalog source and the SEO block. Version 1 seeds read exactly as before. `seedFileHash` hashes the seed file as published.
- `startSite()` (`@damianhch/client-cms/site`) runs a whole client site from a three-line `server.js` and answers like the template server, including `CMS_DATA_PATH`. `GET /api/cms/health` reports versions, the seed hash of the bytes the CMS loaded at start, a site key fingerprint, the hub source (also for a `server.js` that mounts the CMS itself) and the shop state, with no secrets and no caching; a slow hub never holds up its answer, and the shop mode is reported only once the CMS knows it.
- New dependency: `htmlparser2` (exact version), used only by the HTML contract check.
- Admin: a new shell with deep links (`#/orders`, `#/settings/payments`, ...), a menu built from the site's features and the user's rank, a top bar and drawer on phones, and panels that load when opened. It opens on `#/home`; Stripe and PayPal onboarding return to `#/settings/payments`. The social sync placeholder is gone. Without `GET /api/cms/features` the menu comes from the hub flags as before. `@damianhch/client-cms/ClientCMS` renders the new shell and brings its own stylesheet (`admin-dist/client-cms.css`), which applies only while the admin is mounted, so a React host needs no Tailwind setup for it; existing panels work as they did. Collection, content and change-request links (`#/collections/:id`, `#/content/:type/:id`, `#/requests/new`) keep their address ahead of their screens. A module switched off in Funksjoner shows "Ikke aktivert" with a link back there. See [docs/admin-shell.md](docs/admin-shell.md).
- Admin in Norwegian (default) or English: each user picks a language in the user menu, saved with `PUT /api/cms/admin/me { lang }` and returned by `GET /api/cms/admin/me` and the user list. Dates and times show in Oslo time on a 24-hour clock.
- The admin's first load drops from about 2 MB of JavaScript (the email template editor was preloaded on every page) to under 300 KB. The email template editor loads only on its own page and no longer reports usage to its maker.
- `dev-server.mjs` can take its site config from a JSON file (`CMS_DEV_HUB_CONFIG`, local development only). New checks: `npm run test:ui-lint` (admin texts) and `npm run test:admin-shell` (the admin in a browser).

## 2.2.2 (2026-10-23)

- Hub calls carry a site credential next to the site key: 32 random bytes made once in `cms/private/secrets`, sent only to the configured hub. The site enrolls it on its own (the hub checks it by asking the site's domain for `/api/cms/hub-enroll-proof`), and makes a new one after the hub revokes it. Payments, the client admin password from the hub and heartbeat details need an Asoldi hub that accepts the credential. See [docs/security.md](docs/security.md#hub-calls).
- Shop calls to the hub, the hub analytics calls and the Asoldi sign-in check send the credential too.

## 2.2.1 (2026-10-23)

- Asoldi sign-in links are checked with Asoldi before use (needs an Asoldi hub that offers the check). See [docs/security.md](docs/security.md).
- Sites upgraded from 1.7.x keep their admin sessions; the secret and first admin login move into `cms/private/secrets`.
- New admin and staff passwords need at least 8 characters and may not be a common default.
- Sign-in limits keep their counts for real usernames when the table is full, and the shop's own limits use the same client address as sign-ins.
- An Asoldi sign-in completes even when its audit entry cannot be written, and the heartbeat reports an https admin address for public hosts.

## 2.2.0 (2026-10-23)

- Admin: new look, a Pages panel, and a shop menu with Features (Timer, Rabatter, Gavekort, Abonnement, Omtaler, Forlatte kasser). A module a site never set stays on; switching it off in Settings → Features hides it.
- Content: CMS fallback pages for `/blog` and `/products`, post excerpt and featured image, `GET /api/cms/content-pages`, `GET /api/cms/capabilities` and `DELETE /api/cms/leads/:id`.
- Admin access: sessions expire, sign-in attempts are rate limited, and each site keeps its own secrets in its private data folder. See [docs/security.md](docs/security.md).
- Hub: calls send `x-site-key`; the heartbeat reports the package build and how sign-ins reach the site (no addresses).
- `dev-server.mjs` works with Windows paths and opens the admin without a password on 127.0.0.1.

Earlier versions: see the git log.
