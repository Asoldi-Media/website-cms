# Feature entitlements (feature tree v1)

The CMS, the hub and the Maker share one feature registry: [`server/feature-tree.json`](../server/feature-tree.json), resolved by [`server/features.js`](../server/features.js). It holds the CMS (WS6), email (WS7) and SEO (WS9) keys, one row per key with one type, scope, default, requirement list and owner. This page is the reviewed table that the golden test fixture [`test/fixtures/feature-matrix.json`](../test/fixtures/feature-matrix.json) was written from by hand.

- **Status:** frozen as v1 on 2026-10-23 (`test/fixtures/feature-keys.v1.json`, 85 keys, budget 90).
- **Sign-off:** the WS6, WS7 and WS9 tables were merged as recorded under "Reconciliation". Under the owner's full-autonomy decision of 2026-10-23 the merged table (question Q13, "approve as written") is the signed version; no further approval step exists.
- **After the freeze** keys are only appended. A key is never removed or renamed and never changes type, and an enum never loses a value. `test/features.test.js` enforces this.

## How a key becomes effective

```
services    = {site} ∪ tierServices(tierId) ∪ sitePlan.services ∪ sitePlan.oneTimeAddOns ∪ spec.grantServices − spec.revokeServices
entitled(k) = (some service's bundle carries k, closed over ancestors  OR  spec.grant has k or a child of k)
              AND spec.revoke does not have k AND (k is a root OR entitled(parent))
default(k)  = a bundle of the site says defaults[k] = on, else the key's own default
enabled(k)  = the client toggle (client-scope keys only, when entitled and not locked)
              else spec.defaults[k] else default(k)            (enums are always enabled)
effective(k)= entitled AND enabled AND effective(parent) AND every key in requires is effective
value(k)    = spec.values[k], else the highest-ranked bundle value, else sitePlan.catalogType (shop.catalog), else the default
```

- Service ids are WS8's ids exactly (`SERVICE_CATALOG` and `ONE_TIME_ADDON_CATALOG` in the hub's delivery vocabulary). Unknown ids are reported in `unknownServices` and never guessed; aliases such as `nettbutikk` are resolved by the writer, not here.
- `site` is always present and cannot be revoked.
- A hub that knows an older registry sends its `entitled` list and `registryVersion`. Keys whose `since` is newer than that version are entitled from the CMS's own bundles (version skew rule). Two guards keep a bad list from switching keys off (each adds a line to the result's `warnings`):
  - a `registryVersion` that is not `x.y.z` (for example the tree's `v` sent by mistake) makes the CMS ignore the hub's list; its own bundles decide every key;
  - when the list has a parent but none of the children the hub knows, while the CMS bundles entitle some of them (the signature of a hub that collapsed `blog.posts` into `blog`), the CMS bundles decide those children.
- Alias keys are accepted wherever stored data can carry them: `spec.grant`, `spec.revoke`, `spec.locks`, `spec.defaults`, `spec.values`, client toggles and `has()`. When a map holds both the alias and the real key, the real key wins. `validateFeatureSpec` still rejects aliases, so writers store real keys.
- An old hub (no tree) sends the 7 legacy flags. `treeInputFromLegacy` maps each true flag to a service: `ecommerce → ecom`, `blog → blog`, `emailMarketing → email`, `analytics → seo`, `socialSync → social`, `general → site`, `users → site`. The legacy flags derived back from the tree (`legacyFromTree`) cover every flag that was true, except `socialSync`, which is always false (the stub tab is removed). When `analytics` is the only source of `seo` (the tier does not include it), the returned input carries `spec.defaults['blog.autoPosts'] = false`. Merge it under any agency spec with `mergeFeatureSpecs(input.spec, agencySpec)` (the agency's own defaults and values win per key, lists are joined); never replace `input.spec` with the agency spec.
- `shopModeCap`: `sell` when `shop.checkout` is effective, `display` when only `shop` is, else none.
- Scope `client` keys can be switched by the site owner inside the entitlement; `agency` keys only through the hub spec. A key in `spec.locks` is agency-controlled.
- The hub keeps a synced copy (WS6.7): `lib/cms-features.js` (this `features.js`, byte for byte) and `data/cms-feature-tree.json`. If that tree is missing or fails validation, importing the hub copy does not throw: it logs the error, its constants are empty, each feature function throws the load error, and `featureRegistryStatus()` returns `{ ok: false, error }` for the hub to report at boot. In the CMS a broken `server/feature-tree.json` fails the import (a build error). `node scripts/release-train.mjs check <version> --hub <hub repo>` checks the pair; the WS6.7 sync script should build the copied tree with `createFeatureRegistry` before it writes either file.

## Reconciliation (WS6 + WS7 + WS9 + owner decisions of 2026-10-23)

| Topic | Decision |
|---|---|
| Blog (owner Q19) | `blog` and `blog.posts` are in the `site` and `blog` bundles, so every tier has the client-written blog. `blog.autoPosts` (automatic posts, owner WS9) is in the `seo` bundle only, so it starts at Tier 2. No other bundle may carry it (matches WS8's `SERVICE_EXCLUSIVE_FEATURES`). |
| Old name `blog.localPosts` | Kept as an alias of `blog.autoPosts` (WS6 revision 1 and WS9.46 used it). The validator rejects the alias and names the key; `normalizeFeatureKey` maps it. |
| Backlink network (owner Q52) | `seo.linkNetwork` (the name WS6, WS8 and WS9 already use) is entitled by WS8's `backlinks` service, which every Tier 2 and Tier 3 plan carries, and is on by default. `seo.backlinkNetwork` is an alias. A custom plan with `seo` but without `backlinks` has no network. |
| Standalone mode (owner Q58) | Cancelled. `site.standalone` and `email.ownProvider` are not keys; the `thirdpartyhost` add-on entitles no CMS key. Cancellation stops hub services through the hub (WS8.59), not through a feature. |
| Tier services | Copied from WS8's `TIER_SERVICES`: Tier 1 has `site, changes, blog`; Tier 2 adds `seo, social, email, backlinks`; Tier 3 adds `ecom, dashboard, multilingual`. |
| SEO keys (WS9.46) | WS9's names are used as is. `seo.reports` is a parent with `seo.reports.basic` (seo bundle) and `seo.reports.advanced` (dashboard bundle, requires basic; WS9 sends one report and advanced replaces basic). `seo.tracking.aiAssistants`, `seo.liveAudit` and `seo.multilingual` are added. `seo.meta` became `seo.contentHead` (alias kept). |
| Email keys (WS7 §3.7) | WS7's rows are kept, with WS6's reconciled requirements: `email.automations.reviewRequest` requires `shop` and is in the `ecom` and `booking` bundles; `abandonedCart`, `winback`, `backInStock`, `notifications.checkoutStarted` and `notifications.repeatCustomer` require `shop.checkout`. `email.doubleOptIn` defaults on (WS7 owns the key). `email.automations.welcome` defaults on for new sites; the 2.3.0 migration (WS6.5) writes it off for existing sites. |
| WS7 acceptance (e) superseded | WS7's own check (H appendix, WS7 task acceptance (e): "welcome default is off and reviewRequest is T2") is replaced by this table: `email.automations.welcome` defaults **on** in the registry and `email.automations.reviewRequest` comes from the `ecom` and `booking` bundles (Tier 3, or the booking add-on), not from Tier 2. WS7's tests assert the registry's values. Existing sites still get welcome, winback and checkout-started written **off** by WS6.5's first-boot migration, so no live client starts sending new email. `scripts/release-train.mjs check 2.3.0` fails until a migration that `provides` `features.existing-site-email-defaults` is in `MIGRATIONS`. |
| Legacy `analytics` flag | Maps to the `seo` service (statistics with `analytics.level=basic` and the basic report, as the old flag gave). Automatic posts belong to the paid SEO package (owner Q19), so when the flag is the only source of `seo`, `blog.autoPosts` defaults off for that site; it stays entitled and can be switched on. |
| Key count | 85 keys (WS6 revision 2 counted 81 before the WS9 and owner changes: −2 standalone keys, +1 `blog.posts`, +5 WS9 keys). Budget 90. |

## Tier services

| Tier | Services |
|---|---|
| `tier-1-standard` | site, changes, blog |
| `tier-2-seo` | site, changes, blog, seo, social, email, backlinks |
| `tier-3-ecommerce` | site, changes, blog, seo, social, email, backlinks, ecom, dashboard, multilingual |
| `custom` | (none; services come from the sitePlan) |

## Service bundles

| Service (WS8 id) | Keys (`x.*` direct children, `x.**` the whole subtree) | Defaults / values |
|---|---|---|
| `site` | `users.*`, `site.*`, `forms`, `forms.wizard`, `content.*`, `blog`, `blog.posts`, `social`, `social.profiles`, `shop`, `shop.catalog`, `seo`, `seo.keywords`, `seo.onPage`, `seo.contentHead`, `seo.sitemap`, `integrations`, `integrations.scripts` |  |
| `changes` | `changeRequests` |  |
| `seo` | `analytics`, `analytics.level`, `seo.agreedKeywords`, `seo.reports`, `seo.reports.basic`, `seo.tracking.**`, `seo.localPack`, `seo.backlinkTargets`, `seo.searchConsole`, `seo.liveAudit`, `blog.autoPosts` | analytics.level=basic |
| `social` | `reviews`, `reviews.onsite`, `reviews.google`, `social`, `social.profiles` |  |
| `email` | `email`, `email.newsletter`, `email.doubleOptIn`, `email.campaigns`, `email.automations`, `email.automations.welcome`, `forms.lists` |  |
| `blog` | `blog`, `blog.posts` |  |
| `ecom` | `shop.**`, `reviews.onsite`, `email.automations.abandonedCart`, `email.automations.winback`, `email.automations.reviewRequest`, `email.automations.backInStock`, `email.notifications.**`, `email.customDomain`, `integrations.webhooks`, `integrations.apiKeys`, `integrations.metaCapi`, `experiments`, `seo.productFeed` | shop=on |
| `dashboard` | `analytics`, `analytics.level`, `seo.reports.advanced` | analytics.level=advanced |
| `multilingual` | `i18n.**`, `seo.multilingual` |  |
| `unlimited` | (none) |  |
| `catalog` | `shop`, `shop.catalog` | shop=on |
| `booking` | `shop`, `shop.catalog`, `shop.checkout`, `shop.payments`, `shop.payments.stripe`, `shop.payments.vipps`, `shop.bookings`, `shop.giftcards`, `shop.accounts`, `reviews.onsite`, `email.automations.reviewRequest`, `email.notifications` | shop=on, shop.bookings=on |
| `backlinks` | `seo.linkNetwork` |  |
| `pos` | `integrations.webhooks`, `integrations.apiKeys` |  |
| `thirdpartyhost` | (none) |  |

## Keys

"Bundles (direct)" lists the services whose bundle names the key; parents also join every bundle of their children (closure).

| # | Key | Type | Bundles (direct) | Scope | Default | Requires | Owner | Label (nb) |
|---|---|---|---|---|---|---|---|---|
| 1 | `users` | bool | (closure only) | agency | on |  | WS6 | Brukere |
| 2 | `users.ranks` | bool | site | client | on |  | WS6 | Roller og tilganger |
| 3 | `site` | bool | (closure only) | agency | on |  | WS6 | Nettside |
| 4 | `site.editor` | bool | site | agency | on |  | WS6 | Rediger nettside |
| 5 | `site.media` | bool | site | agency | on |  | WS6 | Mediebibliotek |
| 6 | `site.legalPages` | bool | site | client | on |  | WS6 | Juridiske sider |
| 7 | `site.consent` | bool | site | agency | on |  | WS6 | Samtykke |
| 8 | `site.customFields` | bool | site | client | on |  | WS6 | Egendefinerte felt |
| 9 | `forms` | bool | site | agency | on |  | WS6 | Skjemaer |
| 10 | `forms.wizard` | bool | site | client | off |  | WS6 | Veiviser |
| 11 | `forms.lists` | bool | email | client | on |  | WS7 | E-postlister |
| 12 | `content` | bool | (closure only) | agency | on |  | WS6 | Innhold |
| 13 | `content.customTypes` | bool | site | agency | on |  | WS6 | Egne innholdstyper |
| 14 | `blog` | bool | site, blog | client | on |  | WS6 | Blogg |
| 15 | `blog.posts` | bool | site, blog | client | on |  | WS6 | Innlegg |
| 16 | `blog.autoPosts` | bool | seo | client | on |  | WS9 | Automatiske innlegg |
| 17 | `social` | bool | site, social | agency | on |  | WS6 | Sosiale medier |
| 18 | `social.profiles` | bool | site, social | client | on |  | WS6 | Sosiale profiler |
| 19 | `reviews` | bool | social | agency | on |  | WS6 | Omtaler |
| 20 | `reviews.onsite` | bool | social, ecom, booking | client | on |  | WS6 | Omtaler på nettsiden |
| 21 | `reviews.google` | bool | social | client | on |  | WS6 | Google-omtaler |
| 22 | `shop` | bool | site, ecom, catalog, booking | agency | off (ecom: on, catalog: on, booking: on) |  | WS6 | Nettbutikk |
| 23 | `shop.catalog` | enum normal/tiers/menu | site, ecom, catalog, booking | agency | normal |  | WS6 | Katalogtype |
| 24 | `shop.checkout` | bool | ecom, booking | agency | on |  | WS6 | Kasse |
| 25 | `shop.payments` | bool | ecom, booking | agency | on |  | WS6 | Betaling |
| 26 | `shop.payments.stripe` | bool | ecom, booking | client | on |  | WS6 | Kort (Stripe) |
| 27 | `shop.payments.paypal` | bool | ecom | client | on |  | WS6 | PayPal |
| 28 | `shop.payments.vipps` | bool | ecom, booking | client | off | shop.payments.stripe | WS6 | Vipps |
| 29 | `shop.discounts` | bool | ecom | client | on |  | WS6 | Rabatter |
| 30 | `shop.giftcards` | bool | ecom, booking | client | off |  | WS6 | Gavekort |
| 31 | `shop.subscriptions` | bool | ecom | client | off |  | WS6 | Abonnement |
| 32 | `shop.bookings` | bool | ecom, booking | client | off (booking: on) | shop.checkout | WS6 | Timebestilling |
| 33 | `shop.digital` | bool | ecom | client | off |  | WS6 | Digitale produkter |
| 34 | `shop.accounts` | bool | ecom, booking | client | on |  | WS6 | Min side |
| 35 | `shop.upsell` | bool | ecom | client | on |  | WS6 | Mersalg |
| 36 | `shop.preorder` | bool | ecom | client | on |  | WS6 | Forhåndsbestilling |
| 37 | `shop.shipping` | bool | ecom | client | on |  | WS6 | Frakt |
| 38 | `shop.shipping.carrier` | bool | ecom | client | off |  | WS6 | Fraktetiketter (Bring) |
| 39 | `shop.menuOrdering` | bool | ecom | client | off | shop.checkout | WS6 | Bestilling fra meny |
| 40 | `email` | bool | email | agency | on |  | WS7 | E-post |
| 41 | `email.newsletter` | bool | email | client | on |  | WS7 | Nyhetsbrev |
| 42 | `email.doubleOptIn` | bool | email | client | on |  | WS7 | Bekreft påmelding |
| 43 | `email.campaigns` | bool | email | client | on |  | WS7 | Kampanjer |
| 44 | `email.automations` | bool | email | client | on |  | WS7 | Automatiseringer |
| 45 | `email.automations.welcome` | bool | email | client | on |  | WS7 | Velkomst-e-post |
| 46 | `email.automations.abandonedCart` | bool | ecom | client | on | shop.checkout | WS7 | Forlatte handlekurver |
| 47 | `email.automations.winback` | bool | ecom | client | off | shop.checkout | WS7 | Vinn tilbake kunder |
| 48 | `email.automations.reviewRequest` | bool | ecom, booking | client | on | shop | WS7 | Be om omtale |
| 49 | `email.automations.backInStock` | bool | ecom | client | on | shop.checkout | WS7 | Tilbake på lager |
| 50 | `email.notifications` | bool | ecom, booking | client | on |  | WS7 | Varsler til deg |
| 51 | `email.notifications.checkoutStarted` | bool | ecom | client | off | shop.checkout | WS7 | Varsel ved påbegynt kjøp |
| 52 | `email.notifications.repeatCustomer` | bool | ecom | client | on | shop.checkout | WS7 | Varsel ved gjenkjøp |
| 53 | `email.customDomain` | bool | ecom | agency | off |  | WS7 | Eget e-postdomene |
| 54 | `analytics` | bool | seo, dashboard | agency | on |  | WS6 | Statistikk |
| 55 | `analytics.level` | enum basic/advanced | seo, dashboard | agency | basic (seo: basic, dashboard: advanced) |  | WS6 | Statistikknivå |
| 56 | `seo` | bool | site | agency | on |  | WS9 | SEO |
| 57 | `seo.keywords` | bool | site | agency | on |  | WS9 | Søkeord |
| 58 | `seo.onPage` | bool | site | agency | on |  | WS9 | SEO på sidene |
| 59 | `seo.contentHead` | bool | site | client | on |  | WS9 | SEO-felt |
| 60 | `seo.sitemap` | bool | site | agency | on |  | WS9 | Nettstedskart |
| 61 | `seo.agreedKeywords` | bool | seo | agency | on |  | WS9 | Avtalte søkeord |
| 62 | `seo.reports` | bool | seo | agency | on |  | WS9 | SEO-rapporter |
| 63 | `seo.reports.basic` | bool | seo | agency | on |  | WS9 | Enkel rapport |
| 64 | `seo.reports.advanced` | bool | dashboard | agency | on | seo.reports.basic | WS9 | Utvidet rapport |
| 65 | `seo.tracking` | bool | seo | agency | on |  | WS9 | Rangeringssporing |
| 66 | `seo.tracking.organic` | bool | seo | agency | on |  | WS9 | Google-søk |
| 67 | `seo.tracking.maps` | bool | seo | agency | on |  | WS9 | Google Maps |
| 68 | `seo.tracking.aiOverview` | bool | seo | agency | on |  | WS9 | Google AI-oversikt |
| 69 | `seo.tracking.aiAssistants` | bool | seo | agency | on |  | WS9 | AI-assistenter |
| 70 | `seo.localPack` | bool | seo | agency | on |  | WS9 | Lokalt søk |
| 71 | `seo.linkNetwork` | bool | backlinks | agency | on |  | WS9 | Lenkenettverk |
| 72 | `seo.backlinkTargets` | bool | seo | agency | on |  | WS9 | Lenkemål |
| 73 | `seo.searchConsole` | bool | seo | agency | on |  | WS9 | Search Console |
| 74 | `seo.liveAudit` | bool | seo | agency | on |  | WS9 | Månedlig SEO-sjekk |
| 75 | `seo.productFeed` | bool | ecom | agency | on | shop | WS9 | Produktfeed |
| 76 | `seo.multilingual` | bool | multilingual | agency | on |  | WS9 | SEO på flere språk |
| 77 | `integrations` | bool | site | agency | on |  | WS6 | Integrasjoner |
| 78 | `integrations.scripts` | bool | site | client | on |  | WS6 | Skript og sporing |
| 79 | `integrations.webhooks` | bool | ecom, pos | client | off |  | WS6 | Webhooks |
| 80 | `integrations.apiKeys` | bool | ecom, pos | client | off |  | WS6 | API-nøkler |
| 81 | `integrations.metaCapi` | bool | ecom | client | off | integrations.scripts, site.consent | WS6 | Meta Conversions API |
| 82 | `experiments` | bool | ecom | client | off |  | WS6 | Splittester |
| 83 | `changeRequests` | bool | changes | agency | on |  | WS6 | Be om endring |
| 84 | `i18n` | bool | multilingual | agency | off |  | WS6 | Flere språk |
| 85 | `i18n.content` | bool | multilingual | agency | off |  | WS6 | Oversatt innhold |

## Expected effective keys for 12 profiles

E = effective, o = entitled but off, - = not entitled.

- **P1 tier1**: `{"sitePlan":{"tierId":"tier-1-standard"}}`
- **P2 tier2**: `{"sitePlan":{"tierId":"tier-2-seo"}}`
- **P3 tier3**: `{"sitePlan":{"tierId":"tier-3-ecommerce","catalogType":"normal"}}`
- **P4 customSiteEcom**: `{"sitePlan":{"tierId":"custom","services":["site","ecom"]}}`
- **P5 customLegacyEcom**: `{"legacy":{"websitePlan":"custom","ecommerceCatalogType":"tiers","features":{"users":true,"ecommerce":true,"analytics":false,"blog":false,"socialSync":false,"emailMarketing":false,"general":false}}}`
- **P6 tier1Ecom**: `{"sitePlan":{"tierId":"tier-1-standard","services":["site","changes","blog","ecom"]}}`
- **P7 tier1Catalog**: `{"sitePlan":{"tierId":"tier-1-standard","services":["site","changes","blog","catalog"],"catalogType":"menu"}}`
- **P8 tier2Booking**: `{"sitePlan":{"tierId":"tier-2-seo","services":["booking"]}}`
- **P9 tier3RevokeSubscriptions**: `{"sitePlan":{"tierId":"tier-3-ecommerce"},"spec":{"revoke":["shop.subscriptions"]}}`
- **P10 legacyTier3NoSpec**: `{"legacy":{"websitePlan":"tier-3-ecommerce","ecommerceCatalogType":"normal","features":{"users":true,"analytics":true,"ecommerce":true,"blog":true,"socialSync":true,"emailMarketing":true,"general":true}}}`
- **P11 tier2Pos**: `{"sitePlan":{"tierId":"tier-2-seo","oneTimeAddOns":["pos"]}}`
- **P12 tier3Thirdpartyhost**: `{"sitePlan":{"tierId":"tier-3-ecommerce","oneTimeAddOns":["thirdpartyhost"]}}`

| Key | P1 | P2 | P3 | P4 | P5 | P6 | P7 | P8 | P9 | P10 | P11 | P12 |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `users` | E | E | E | E | E | E | E | E | E | E | E | E |
| `users.ranks` | E | E | E | E | E | E | E | E | E | E | E | E |
| `site` | E | E | E | E | E | E | E | E | E | E | E | E |
| `site.editor` | E | E | E | E | E | E | E | E | E | E | E | E |
| `site.media` | E | E | E | E | E | E | E | E | E | E | E | E |
| `site.legalPages` | E | E | E | E | E | E | E | E | E | E | E | E |
| `site.consent` | E | E | E | E | E | E | E | E | E | E | E | E |
| `site.customFields` | E | E | E | E | E | E | E | E | E | E | E | E |
| `forms` | E | E | E | E | E | E | E | E | E | E | E | E |
| `forms.wizard` | o | o | o | o | o | o | o | o | o | o | o | o |
| `forms.lists` | - | E | E | - | - | - | - | E | E | E | E | E |
| `content` | E | E | E | E | E | E | E | E | E | E | E | E |
| `content.customTypes` | E | E | E | E | E | E | E | E | E | E | E | E |
| `blog` | E | E | E | E | E | E | E | E | E | E | E | E |
| `blog.posts` | E | E | E | E | E | E | E | E | E | E | E | E |
| `blog.autoPosts` | - | E | E | - | - | - | - | E | E | E | E | E |
| `social` | E | E | E | E | E | E | E | E | E | E | E | E |
| `social.profiles` | E | E | E | E | E | E | E | E | E | E | E | E |
| `reviews` | - | E | E | E | E | E | - | E | E | E | E | E |
| `reviews.onsite` | - | E | E | E | E | E | - | E | E | E | E | E |
| `reviews.google` | - | E | E | - | - | - | - | E | E | E | E | E |
| `shop` | o | o | E | E | E | E | E | E | E | E | o | E |
| `shop.catalog` | o | o | E | E | E | E | E | E | E | E | o | E |
| `shop.checkout` | - | - | E | E | E | E | - | E | E | E | - | E |
| `shop.payments` | - | - | E | E | E | E | - | E | E | E | - | E |
| `shop.payments.stripe` | - | - | E | E | E | E | - | E | E | E | - | E |
| `shop.payments.paypal` | - | - | E | E | E | E | - | - | E | E | - | E |
| `shop.payments.vipps` | - | - | o | o | o | o | - | o | o | o | - | o |
| `shop.discounts` | - | - | E | E | E | E | - | - | E | E | - | E |
| `shop.giftcards` | - | - | o | o | o | o | - | o | o | o | - | o |
| `shop.subscriptions` | - | - | o | o | o | o | - | - | - | o | - | o |
| `shop.bookings` | - | - | o | o | o | o | - | E | o | o | - | o |
| `shop.digital` | - | - | o | o | o | o | - | - | o | o | - | o |
| `shop.accounts` | - | - | E | E | E | E | - | E | E | E | - | E |
| `shop.upsell` | - | - | E | E | E | E | - | - | E | E | - | E |
| `shop.preorder` | - | - | E | E | E | E | - | - | E | E | - | E |
| `shop.shipping` | - | - | E | E | E | E | - | - | E | E | - | E |
| `shop.shipping.carrier` | - | - | o | o | o | o | - | - | o | o | - | o |
| `shop.menuOrdering` | - | - | o | o | o | o | - | - | o | o | - | o |
| `email` | - | E | E | E | E | E | - | E | E | E | E | E |
| `email.newsletter` | - | E | E | - | - | - | - | E | E | E | E | E |
| `email.doubleOptIn` | - | E | E | - | - | - | - | E | E | E | E | E |
| `email.campaigns` | - | E | E | - | - | - | - | E | E | E | E | E |
| `email.automations` | - | E | E | E | E | E | - | E | E | E | E | E |
| `email.automations.welcome` | - | E | E | - | - | - | - | E | E | E | E | E |
| `email.automations.abandonedCart` | - | - | E | E | E | E | - | - | E | E | - | E |
| `email.automations.winback` | - | - | o | o | o | o | - | - | o | o | - | o |
| `email.automations.reviewRequest` | - | - | E | E | E | E | - | E | E | E | - | E |
| `email.automations.backInStock` | - | - | E | E | E | E | - | - | E | E | - | E |
| `email.notifications` | - | - | E | E | E | E | - | E | E | E | - | E |
| `email.notifications.checkoutStarted` | - | - | o | o | o | o | - | - | o | o | - | o |
| `email.notifications.repeatCustomer` | - | - | E | E | E | E | - | - | E | E | - | E |
| `email.customDomain` | - | - | o | o | o | o | - | - | o | o | - | o |
| `analytics` | - | E | E | - | - | - | - | E | E | E | E | E |
| `analytics.level` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo` | E | E | E | E | E | E | E | E | E | E | E | E |
| `seo.keywords` | E | E | E | E | E | E | E | E | E | E | E | E |
| `seo.onPage` | E | E | E | E | E | E | E | E | E | E | E | E |
| `seo.contentHead` | E | E | E | E | E | E | E | E | E | E | E | E |
| `seo.sitemap` | E | E | E | E | E | E | E | E | E | E | E | E |
| `seo.agreedKeywords` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.reports` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.reports.basic` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.reports.advanced` | - | - | E | - | - | - | - | - | E | E | - | E |
| `seo.tracking` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.tracking.organic` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.tracking.maps` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.tracking.aiOverview` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.tracking.aiAssistants` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.localPack` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.linkNetwork` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.backlinkTargets` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.searchConsole` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.liveAudit` | - | E | E | - | - | - | - | E | E | E | E | E |
| `seo.productFeed` | - | - | E | E | E | E | - | - | E | E | - | E |
| `seo.multilingual` | - | - | E | - | - | - | - | - | E | E | - | E |
| `integrations` | E | E | E | E | E | E | E | E | E | E | E | E |
| `integrations.scripts` | E | E | E | E | E | E | E | E | E | E | E | E |
| `integrations.webhooks` | - | - | o | o | o | o | - | - | o | o | o | o |
| `integrations.apiKeys` | - | - | o | o | o | o | - | - | o | o | o | o |
| `integrations.metaCapi` | - | - | o | o | o | o | - | - | o | o | - | o |
| `experiments` | - | - | o | o | o | o | - | - | o | o | - | o |
| `changeRequests` | E | E | E | - | - | E | E | E | E | E | E | E |
| `i18n` | - | - | o | - | - | - | - | - | o | o | - | o |
| `i18n.content` | - | - | o | - | - | - | - | - | o | o | - | o |

Expected enum values: `shop.catalog` is `normal` everywhere except P5 (`tiers`, from the legacy catalog type) and P7 (`menu`, from the sitePlan). `analytics.level` is `basic` with `seo` alone and `advanced` with `dashboard`. Shop mode cap: none for P1, P2 and P11; `display` for P7; `sell` for the rest.
