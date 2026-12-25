# Admin shell

The client admin (`/admin`, and the package export `@damianhch/client-cms/ClientCMS`) is a shell around panels:

```
client/
  ClientCMS.jsx        the package export: renders app/AdminApp.jsx and brings admin-dist/client-cms.css
  admin-main.jsx       Vite entry for admin-dist (also opens the #/__ui gallery for support sessions)
  app/scope.js         the class (cms-admin-scope) the export puts on <html> while the admin is mounted
  app/head.js          the export's noindex robots tag, and the host's <html lang> and title given back on unmount
  app/AdminApp.jsx     sign-in, session check (GET /api/cms/admin/me), language, toasts
  app/Shell.jsx        sidebar (top bar + drawer below 1024 px), user menu, the routed panel
  app/router.js        hash router (#/orders/123?tab=refunds): parse, match, navigate, Link, useRoute, leave guard
  app/routes.js        the route table (plain data)
  app/access.js        which routes a user sees: features + rank
  app/session.js       bearer header for panels, the Stripe/PayPal return, sign-in and password calls
  i18n/                the shell's texts (nb.json, en.json), t(), useT(), addTexts(), formatters (fmt.js)
  panels/<area>/       panels by area; screens.jsx in each area is what the route table loads; an area with
                       texts of its own has nb.json, en.json and texts.js (which adds them when the area loads)
  ui/                  the design system (docs/design-system.md)
```

The admin opens on `#/home`. Deep links work after a reload and with the browser's back button: `#/orders`, `#/orders/:id`, `#/orders/abandoned`, `#/products`, `#/products/new`, `#/products/:id`, `#/customers/:id`, `#/bookings?view=week&date=2026-11-10`, `#/blog`, `#/blog/:id`, `#/reviews`, `#/marketing/discounts`, `#/marketing/giftcards`, `#/marketing/subscriptions`, `#/marketing/email`, `#/marketing/automations`, `#/marketing/email/templates`, `#/site?route=/om-oss`, `#/site/pages`, `#/site/media`, `#/site/forms`, `#/analytics`, `#/settings/:section`, `#/collections/:id`, `#/content/:type/:id` and `#/requests/new?ref=<element>`. A path the user may not open, or an unknown one, goes to the first route they may open. Detail routes (`#/orders/:id`, `#/products/:id`, `#/collections/:id`, ...) open the area's list until its panel is rebuilt. Content types and change requests (`pending: true` in the route table) keep their address and show "Ikke aktivert" with "Kommer i en senere versjon" until their screens land.

Stripe and PayPal onboarding return to `/admin?payments=stripe|paypal`; the shell drops the query and opens `#/settings/payments`.

## Routes, features and ranks

Each route in `app/routes.js` names a sidebar group, an i18n label, the feature key (or keys, any one of which opens it), the `tab` that `server/ranks.js` `canAccessTab` checks, `owner: true` for owner-only routes, and the lazily loaded screen (`load` + `screen`). A route is:

- **shown** when the rank may open it and its feature is effective;
- **"Ikke aktivert"** (`EmptyState` with a `LockBadge` saying why: switched off, not in the plan, or managed by Asoldi) when the rank may open it but the feature is off. When the site switched the feature off itself (a shop module on the hub flags, or a tree node in state `off`) and the user may open Funksjoner, a link leads there (`access.js` `switchOnPath`);
- **never shown or rendered** when the rank may not open it. Writers see the blog and the media library only; members see nothing; owner-only routes (test mode) are hidden from staff.

Features come from `GET /api/cms/features` (`{ rev, effective: { key: true }, values, nodes: [{ key, parent, labelNb, labelEn, state, lockText? }] }`). A CMS without that endpoint (404), or an answer of another shape, falls back to `featureTree` in `GET /api/cms/config` when present, else to the hub's legacy flags there (`ecommerce`, `blog`, `emailMarketing`, `analytics`, `general`, `users`) plus the shop modules from `GET /api/cms/shop/admin/settings`, so every site keeps the menu it had. Any other failure (a server error, the network) never swaps in the legacy flags: the shell keeps the features it shows, and when the first request fails it shows "Kunne ikke hente menyen" with a retry (`access.js` `featuresAfterError`). A `403 feature_off` from any API call reloads the features.

To add a route: add the row to `app/routes.js`, export the screen from the area's `panels/<area>/screens.jsx`, add the label to both `i18n/nb.json` and `i18n/en.json`. `test/admin-shell.test.js` checks that every route's screen exists and that no shell file imports a panel statically.

## Loading

`vite.config.js` puts everything the entry imports statically into the `shell` chunk and each `client/panels/<area>/` into its own `panel-<area>` chunk, loaded when one of its routes opens. GrapesJS and the email template editor are the `email-editor` chunk, loaded only on `#/marketing/email/templates`. Both email routes render one screen (`EmailScreen`, with `view` from the route table), so moving between the lists and the templates keeps the panel and its unsaved template work. `#/marketing/automations` is its own screen in the same chunk. The first load (entry and shell) must stay at or below 300 KB of JavaScript; the browser smoke checks it.

## React hosts

The export `@damianhch/client-cms/ClientCMS` imports `admin-dist/client-cms.css`, which `npm run build:admin` writes (`scripts/client-cms-css.mjs`): the admin's Tailwind classes, compiled from `tailwind.config.js` over `client/`, with every rule under `:where(.cms-admin-scope)`, plus the design tokens. `ClientCMS` puts `cms-admin-scope` on `<html>` before the first paint and removes it when the last admin unmounts, so the host's other pages never match an admin rule, also when the host bundles the admin with them. `:where()` adds no specificity, so inside the admin the rules weigh what they weigh in `admin-dist`. The prebuilt `/admin` SPA keeps its own unscoped stylesheet. `test/admin-dist.test.js` checks that every theme class the shell and `client/ui` use is in the file, so rebuild `admin-dist` after changing them.

While it is mounted, `ClientCMS` also adds its own `<meta name="robots" content="noindex,nofollow" data-cms-admin>`, even when the host page has a robots tag of its own (a crawler follows the strictest one), and notes the host's `<html lang>` and title; when the last admin unmounts it removes the tag and puts the lang and the title back (`app/head.js`). The admin's hash router notes the page the shell mounted on: once the host has moved to another page (for example with the Back button), a late hash change or redirect there is the host's, and the admin leaves the address alone. The prebuilt SPA's `index.html` carries its own robots tag.

## Panels moved unchanged

Panels that came from the old single-file admin sit in `client/panels/` unchanged, each inside `LegacyPanel` (a `Page` with the `cms-legacy` class). `panels/shared/legacy-panel.css` shows their old dark utility classes on the light canvas and keeps wide tables inside the screen on phones. When a panel is rebuilt on `client/ui`, it drops the wrapper; the stylesheet goes when the last one has.

## Language and formats

Texts live in flat dictionaries: the shell's `client/i18n/nb.json` (the default) and `client/i18n/en.json`, part of the first load, and one pair per panel area that has texts of its own (`client/panels/<area>/nb.json` and `en.json`). The area's `texts.js` passes them to `addTexts()` when the area's chunk loads, and every panel file that uses them imports it (`import './texts.js';`), so translating a panel never grows the first load. An area's keys are its own (`payments.*`, `shopSettings.*`, `shopOps.*`, ...): no other area or the shell may use them, and no key may repeat another dictionary's. Shared shop pieces (`panels/shared/shop-ui.jsx`) format amounts (`kr`) and dates (`when`) in the admin language and Oslo time.

```js
import { useT } from '../../i18n/index.js';
const { t, fmt, lang } = useT();
t('nav.orders');                          // "Ordrer"
t('home.greeting', { name });             // "Hei, Kari."
t('staff.count', { count: 3 });           // plural entry { "one": …, "other": … } -> "3 innlogginger"
fmt.money(12950, 'NOK');                  // minor units -> "129,50 kr" / "NOK 129.50"
fmt.date(iso); fmt.dateTime(iso);         // Europe/Oslo, 24-hour clock
fmt.relative(iso); fmt.number(1234.5);
```

The language is the user's saved choice (`PUT /api/cms/admin/me { lang: 'nb' | 'en' }`, returned by `GET /api/cms/admin/me` and in the user list), else this browser's `localStorage` `cms.lang`, else `nb`. Switching it updates `<html lang>`. Asoldi support sessions keep their choice in their own browser only. Error toasts from `client/api.js` follow the language too.

## Checks

- `npm test`: the router, routes and access rules, i18n and formatters, the text check, the `/admin/me` language, the dev hub config, and that `./ClientCMS` renders the shell.
- `npm run test:ui-lint` (`scripts/i18n-check.mjs`): parses `client/` with the Babel parser and fails on visible JSX text, `label`/`placeholder`/`title`/`aria-label` literals and rendered strings that do not come from `t()`, on `toLocale*String()` without a locale, on `t()` keys that neither the shell's `nb.json` nor the file's own area has, on a file that uses its area's keys without importing the area's `texts.js`, on an area key that repeats another dictionary's, on an area dictionary without a `texts.js` that adds it, and on any `en.json` missing a key or plural form of the `nb.json` next to it. Brand names in `client/i18n/allowlist.json` may stand alone. Panels moved unchanged are listed with their current counts in `scripts/i18n-check.pending.json`; a count may only go down (`--shrink-pending` lowers it), and every other file must be clean.
- `npm run build:admin && npm run test:admin-shell -- --modules <dir with node_modules/playwright>`: the browser smoke (`scripts/admin-shell-smoke.mjs`). It starts `dev-server.mjs` with a temporary data folder and the synthetic shop preset `test/fixtures/dev-hub/shop.json`, signs in through local-open and checks every route at 1440 and 390 px (no console or page error, no horizontal scroll, no raw enum, feature key or text key on screen, a screenshot each in `test-results/admin/`), deep links after a reload and the back button, the first-load size and where the email editor loads, the Asoldi sign-in landing against a stand-in hub on 127.0.0.1, a used sign-in link, the Stripe/PayPal return, the menu (from GET /api/cms/features, or the old tabs when it answers 404), a retry instead of the old tabs when that request fails with a server error, which routes show "Ikke aktivert", a writer's routes, the language switch (in English the home page, every settings page and the shop pages show no Norwegian wording from the dictionaries), a switched-off shop module's link to Funksjoner, and the export's stylesheet in a host page (it styles nothing until the scope class is on `<html>`). Requests to other hosts are listed as notes. `--preset test/fixtures/dev-hub/site.json` runs the same checks on a site without the shop.

On the operator PC the smoke runs in throwaway containers on an internal Docker network with its own headless Chromium, like the gallery check in `docs/design-system.md`: copy the repository (with the server's run-time packages: `express`, `bcryptjs`, `multer` and what they need) into a `node:22-bookworm` container, mount Playwright read-only, start `chromedp/headless-shell` on the same network and run

```sh
node scripts/admin-shell-smoke.mjs --cdp http://<browser container>:9222 --public-host auto --modules <playwright dir> --out /out
```

`--public-host auto` uses the container's own private address, so local-open still applies.

`npm run test:admin` runs the same kind of browser pass on eight synthetic sites (a normal shop, one product, a site with no shop, and the other shapes). Presets, the seed command and the options are in [admin-testing.md](admin-testing.md).

## Home, Generelt, Funksjoner and Butikkstatus

- **Home** (`GET /admin/dashboard`): the checklist of setup steps, the shop numbers (orders and revenue of the last 30 days, counted the way the sales report counts them, so manually logged orders are included) and what needs doing today. A checklist step shows only when the admin has a page for it and its feature is on; `legal`, `socialProfiles` and `reviewsGoogle` appear only if the caller gives their data source. The stored orders are read once per request.
- **Generelt** (`#/settings/general`, `GET/PUT /admin/settings/general`): site name, contact details, languages and admin accent. A save carries the revision it was loaded with (409 when stale). A field the save does not send keeps its stored value; a value of the wrong type (not text, or not a list for languages) is refused with 400. A save without a revision skips the stale check but still changes only the fields it sends, merged with the values stored at the moment of the save; a field sent as `null` or an empty string is cleared.
- **Funksjoner** (`#/settings/features`): the feature tree as a hierarchy plus the content-type switches (`GET/PUT /admin/content-types`, owner only). It does not depend on the shop feature. Content type labels from a spec may be a string or a { nb, en } map; the list returns the Norwegian text.
- **Butikkstatus** (`#/settings/shop-status`, `GET/PUT /shop/admin/mode`): open, closed for now, or display only. `allowed` lists what the plan offers; the others are shown disabled with the reason.
- `SupportDisclosure` wraps technical detail for support staff; `npm run test:ui-lint` runs the jargon check over JSX text, placeholders and aria labels and skips text inside it.

## Dev server presets

`CMS_DEV_HUB_CONFIG=<file.json> node dev-server.mjs` takes the site config (name, legacy feature flags, catalog type, plan) from a JSON file shaped like the hub's `GET /api/hub/site-config` answer, served by a stand-in hub on 127.0.0.1 that answers nothing else (it never confirms a sign-in link or a payment). Without it every module is on, as before. It is refused when `NODE_ENV` is `production`.
