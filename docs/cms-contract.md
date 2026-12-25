# CMS contract

The site creator binds a client website to this CMS through one closed list of names, the **contract**, in
`server/capabilities.js`. A page may only use slots, attributes, commands and endpoints that are in it, and
`cms.site.json` may only use the page kinds, schema keys, route keys and modes that are in it. The same CMS code serves
every client; what differs per site lives in `public/`, `cms.site.json`, the hub's data and the site's data folder.

## Version 2

`CONTRACT_VERSION` is 2 from release 2.3.0. The number only changes when the meaning of the seed or of the HTML
attributes changes. New names inside version 2 ride ordinary minor releases, so no request forces a version 3.

| Vocabulary | Export | `cmsCapabilities()` key |
|---|---|---|
| Page kinds | `PAGE_KINDS` | `pageKinds` |
| Slots (`data-cms-slot`) | `PRODUCT_SLOTS`, `POST_SLOTS`, `LISTING_SLOTS`, `CART_SLOTS`, `PAGE_SLOTS`, `LEGAL_SLOTS`, all in `ALL_CMS_SLOTS` | `slots` |
| Attributes (`data-cms-*`) | `CMS_ATTRIBUTES` | `attributes` |
| Commands (`data-cms-command`) | `CMS_COMMANDS` | `commands` |
| Regions (`data-cms-region`) | `CMS_REGIONS` | `regions` |
| `data-cms-when` values | `CMS_WHEN_VALUES` | `whenValues` |
| Route keys (`routes`, `funnel`) | `ROUTE_KEYS` | `routeKeys` |
| Funnel modes | `FUNNEL_MODES` | `funnelModes` |
| Shop modes | `SHOP_MODES` | `shopModes` |
| SEO feelers | `SEO_FEELERS` | `seoFeelers` |
| SEO block | `SEO_SEED_FEELERS`, `SEO_SEED_VERSION` | `seo` (`{ seedVersion, feelers }`) |
| Form purposes, destinations, schema keys | `FORM_PURPOSES`, `DESTINATION_TYPES`, `LEAD_SCHEMA`, `INBOX_SCHEMA`, `SCHEMA_KEYS` | `formPurposes`, `destinationTypes`, `leadSchema`, `inboxSchema`, `schemaKeys` |
| Public and admin endpoints | `PUBLIC_SITE_ENDPOINTS`, `ADMIN_CONTENT_ENDPOINTS` | `publicEndpoints`, `adminEndpoints` |

`cmsCapabilities()` also returns `contractVersion`, `packageVersion` and `seedVersion` (2). Endpoint rows added after
version 1 carry `since`.

`ROUTE_KEYS` is the 2.3 list, then `legalTerms`, `legalPrivacy`, `legalCookies` and `partners` (all recorded for 2.4.0), then `blogCategory` (live early, with the category archive: in the feelers manifest from 2.4.2, in the registry for 2.5.0). The `search` route key is still not in the list. From 2.4.0 the public list also has `POST /api/cms/email/waitlist`, `GET /api/cms/collections`, `GET /api/cms/collections/:handle`, `GET /api/cms/discount/:code` (feature `shop.discounts`) and `GET /api/cms/feeds/google-products.xml` (feature `seo.productFeed`). The review slot names in `server/view-models/reviews.js` stay out of the live slot list until 2.5.0.

## Append-only

- A name is never renamed or removed, and an existing entry never moves. New names go to the end of their list.
  `ALL_CMS_SLOTS` keeps the version 1 slots first, in their old order.
- `test/fixtures/contract-v1.json` is the frozen version 1 contract: the exports as they stood before version 2,
  generated once and never edited. `test/contract-v2.test.js` fails when any of its values is missing from the live
  exports or has moved. A fixture for a later version is added only if the contract number ever changes again.
- `test/capabilities-runtime.test.js` scans the runtimes (`content-runtime.js` and, once they exist,
  `commerce-runtime.js`, `ssr-fill.js`, `page-shell.js` and `fragments.js`) and fails when one of them uses a slot or a
  `data-cms-*` attribute the contract does not declare. Declare the name before the code that uses it ships.

## The request registry

`test/fixtures/contract-v2-requests.json` has one row per name added after version 1:

```json
{ "name": "cart.count", "kind": "slot", "since": "2.3.0", "requester": "binding", "implementedBy": "binding" }
```

- `kind` is one of `pageKind`, `slot`, `schemaKey`, `attribute`, `command`, `region`, `whenValue`, `routeKey`,
  `funnelMode`, `shopMode`, `seoFeeler`, `publicEndpoint`, `adminEndpoint`. Endpoint rows also carry `method` and
  `path`, which must match the live row.
- `since` is the release that ships the name. `requester` is the area that asked for it (for example `binding`,
  `storefront`, `platform`, `email`, `seo`, `site-intelligence`); `implementedBy` is the area whose runtime handles it.
  A failing check names both.
- A row with `"liveEarly": true` belongs to a name that goes live before its release (the legal page route keys of 2.4, and `blogCategory`, recorded for 2.5.0): the registry test lets it be live early and still requires it live from its release.
- Rows for a later release are **reserved**: they document what is coming and must not be live yet. The `search`
  route key, for example, is reserved until its search page renderer ships. A reserved row may name a family
  (`reviews.*`); the release that ships it first adds a row for each name in it.

The registry test checks, for the release the live lists describe (the package version, or the newest
`CONTRACT_HISTORY` release when that is later):

1. every row with `since` up to that release is in its live list;
2. no row for a later release is live;
3. every live name that contract v1 did not have has a row;
4. the `CONTRACT_HISTORY` entry of each release lists exactly the rows of that release, by vocabulary (`added`) and by
   requester (`requesters`).

`test/release-guard.test.js` checks that a name goes live only with its runtime. For the version in `package.json`,
every live endpoint (a version 1 row, or one whose `since` is at or below that version) must be mounted on the site
app, and every command and route key the registry has for that version must be handled by its runtime. A runtime
handles a name when its module exports a handler map with that name as its own key and a function as the value:
`COMMAND_HANDLERS` in `server/commerce-runtime.js` for commands and `ROUTE_KEY_HANDLERS` in `server/routes-map.js` for
route keys. The name appearing anywhere else in the file (a comment, a label, another object) does not count. Rows of
a later release are not checked, so the test fails exactly when the version is raised to a release whose runtime is
not there yet. Its output lists what would still block the next release. A runtime under another file or export name
is added to `RUNTIMES` in that test.

## How to add a name

1. Add a row to `contract-v2-requests.json` with `since` set to the release that will ship the runtime for it.
2. In the release that ships that runtime, append the name to the end of its live list in `server/capabilities.js`
   and add it to that release's `CONTRACT_HISTORY` entry (create the entry for a new release).
3. Run `npm test`. The registry, append-only, runtime and release guard checks must pass.

Never edit or remove an existing row; a correction is a new row plus a note.

## Checks the site creator runs before it publishes

- `checkCmsSeedCompatibility(seed)` returns `{ ok, errors }` for a `cms.site.json`. Besides form destinations, schema
  keys, page kinds and slots it checks `contract.minCms` against the package version (a release candidate counts as its
  release), the seed and contract versions, route keys and alias targets, funnel steps and modes, the slots listed in
  `pages[].binding` (`slots`, `stamped`, `injected`) and `setup.sections['shop.mode']`. Page kinds are read as the
  normalizer reads them: a version 1 seed may only use the version 1 kinds (`pageKindsForSeedVersion(1)`), because a
  later kind in a version 1 seed is read as `other`. The shape of `seo` is checked where it is read.
- `checkCmsHtmlCompatibility(htmlByPath)` parses each page with htmlparser2 and returns `{ ok, errors, warnings, files }`.
  Every attribute with a value list or pattern in `CMS_ATTRIBUTES` is checked: `data-cms-slot`, `data-cms-command`,
  `data-cms-region`, `data-cms-item`, each `|` part of `data-cms-when`, and the others that have a list. Script text and
  comments are not markup. An attribute name the CMS does not know is a warning. htmlparser2 loads on first use, so the
  rest of the CMS starts without it.
- `cmsCapabilitiesPromptBlock()` is the closed vocabulary for the binding model: one line per vocabulary and at most
  1,400 characters. It says not to invent HTTP endpoints or any name not listed here.

## Seed version 2

`normalizeSiteSeed` reads a seed as version 2 only when `version` is 2 or higher. A version 1 seed (or one without a
version) normalizes to exactly the bytes earlier releases gave (`test/fixtures/seed-v1`). A version 2 seed also keeps
`contract`, `brand`, `publish`, `routes` (with `aliases`), `shell`, `theme`, `setup`, `funnel`, the page fields
`pageType`, `entity`, `kindSource` and `binding`, `catalog.source` and `catalog.confirmedAt`, `seo` (an object of at most
64 KB), `keptFromLive`, and `blog`. `pageSize` is kept when it is a whole number from 1 to 100. `categoryLinks` is a boolean: `false` stays false, `true` stays true, and a blog object that omits it becomes `true`. Any other value is dropped. A version 2 seed with no `blog` object does not gain one. A value that is not valid is dropped, never thrown: theme colours must be hex or `rgb()`,
theme strings are at most 120 characters and cannot leave their CSS declaration, class lists are at most 200
characters, and routes cannot point into `/api` or `/admin`.

`seedFileHash(buffer)` is the sha256 of the raw `cms.site.json` bytes with CRLF read as LF, as `sha256:<hex>`. It is
never computed from a parsed seed, so keys one reader drops cannot change it. `GET /api/cms/health` reports it for
the bytes the CMS loaded at start (`loadedSiteSeedHash`: `loadSiteSeed` reads the first candidate that exists and
reads as JSON, and hashes those same bytes). A file changed on disk after the start is not reported until the site
restarts, so the hash always belongs to the seed the CMS serves. The site creator hashes the bytes it publishes the
same way.

## Site start and health

`import { startSite } from '@damianhch/client-cms/site'` starts a client site the way the template `server.js` does
(`CMS_HUB_URL`, `CMS_SITE_KEY`, `CMS_PUBLIC_PATH`, `CMS_SITE_SEED`, `CMS_DATA_PATH`, `PORT`, then `cms.config.json`)
and listens on `0.0.0.0`. These come from the `env` option (default `process.env`); the CMS's other switches are read
from `process.env`. `legacyPrecedence: 'defined'` (the default) treats a set but empty `CMS_HUB_URL` as "no hub";
`'truthy'` lets it fall through to the file and then the default.

`GET /api/cms/health` is public and sent with `Cache-Control: no-store`. Its body has only these keys: `ok`,
`packageVersion`, `packageBuild`, `contractVersion`, `seedVersion` (the highest seed version it reads), `siteKeyFingerprint` (the first 12 hex characters of
sha256 of the site key), `seed` (`version`, `hash`, `generatedAt`, `publishTarget`), `shell`, `routes`, `hub`
(`reachable`, `source`, `checkedAt`; the address itself is never shown), `shop` (`mode`, `testMode`, `testOrders`,
`providersReady`), `ssr`, `data` and `uptimeSec`. The hub check is a plain `GET <hub>/api/health` without the site key,
at most once every 5 minutes and one at a time; the ready payment providers and the test order count are read in the
same check, each step capped at 5 seconds. A request never waits for that check: it gets the last result while the
next one runs in the background. Only the first request after a start waits, at most 0.8 seconds, and otherwise
answers with `hub.checkedAt` null.

- `seed.version`, `seed.hash`, `seed.generatedAt`, `seed.publishTarget`, `shell` and `routes` all describe the seed the
  CMS loaded at start.
- `hub.source` is `env`, `file` or `default` as `startSite()` resolved it. A `server.js` that mounts the CMS itself does
  not say, so the CMS reads it the same way: the address equals a set `CMS_HUB_URL` (`env`), else the `hubUrl` in
  `cms.config.json` in the folder of the site's `cms.site.json` (`file`; the working directory when the seed was given as
  an object or that folder has no config), else the default address (`default`); otherwise `unknown`. A `server.js`
  started from another folder still reports the right source.
- `shop.mode` is one of `SHOP_MODES` or `''` when the CMS does not know it yet, never a fixed default. It comes from
  the seed's `setup.sections['shop.mode']` (a mode, or `{ mode }`), else from the hub config the CMS holds: the
  cached hub answer, or the saved one once the cache has loaded it (`features.ecommerce` on gives `sell`, off gives
  `none`; a site without a hub link uses its local or fallback config). Health never calls the hub for it, so it stays
  `''` after a start until the CMS has read its hub config once (any `GET /api/cms/config` or admin request does, and
  so does the scheduler's first heartbeat about 10 seconds after start).

## Keys for other systems

From 2.4.0 a site can issue keys for a cash register or a stock system. The feature is `integrations.apiKeys`.
While it is not effective, these routes answer the same way as any other feature that is off. The behaviour is
described in [api-v1.md](api-v1.md).

| Method | Path |
|---|---|
| GET | `/api/cms/v1/products` |
| PATCH | `/api/cms/v1/products/:id/stock` |
| GET | `/api/cms/v1/orders` |
| GET | `/api/cms/v1/customers` |
| GET | `/api/cms/admin/api-keys` |
| POST | `/api/cms/admin/api-keys` |
| DELETE | `/api/cms/admin/api-keys/:id` |
| GET | `/api/cms/admin/api-keys/access-log` |

## Social profile links

`GET /api/cms/site-profile` is public and cacheable (`Cache-Control: public, max-age=60`). It needs no sign-in. The public site profile response is cached for up to 60 seconds, so switching the social profiles feature off reaches visitors within a minute, not instantly. The body is `{ name, contact, social }`. `name` is the site name from the public config allowlist (`publicConfig` in `server/public-config.js`). The general contact e-mail and phone are published in `contact` when the general settings have them. The General page says so on those two fields and in the social profiles hint. `social` maps a network to its saved https address: `facebook`, `instagram`, `linkedin`, `tiktok`, `youtube` and `x`. A network with no address is left out. Hub fields, tokens and the rest of the settings file are not copied.

A template element `[data-cms-slot="social.link"][data-cms-social="<network>"]` gets that address as `href` and `rel="noopener noreferrer"`. `target` stays as the template wrote it. A network with no address is hidden the same way an empty slot is hidden (`hidden`, and the inner content is cleared). The slot name is already in the contract registry. It is filled now and is not renamed. The settings spec seeds the `social` section once; an owner save stamps the section, and a later spec does not overwrite that save.
