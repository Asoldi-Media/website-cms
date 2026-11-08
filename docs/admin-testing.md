# Admin testing

Eight synthetic sites live in `test/fixtures/presets/<id>/`. Each folder has `preset.json` (what the site contains, and which menu groups and flows an owner should see) and `hub-config.json` (the site config a hub would send, usable as `CMS_DEV_HUB_CONFIG`).

- `shop-normal` — Fjordull, a normal catalog with size and colour variants, posts, reviews, orders, a discount and a gift card.
- `single-product` — Solkime, one product, posts and a few orders. `data.later` marks it as regulated; nothing stores that yet.
- `it-services` — Nordbyte, a site with a blog and no shop.
- `architect` — Havlinje, projects (one with a video), a team, partners and a blog.
- `restaurant-menu` — Bryggekjøkkenet, a menu with modifiers and allergens, pickup and delivery.
- `saas-tiers` — Skytavle, three subscription plans.
- `salon-bookings` — Lokkstua, booking services, appointments across two weeks, reviews and a team.
- `craftsman-local` — Tresmia, projects and reviews, including a one-star review, and no shop.

Names, addresses and dates are invented. Mail uses example.com, example.no or example.org. Links use example.com, example.no or a `.test` host.

## Seed

```sh
node scripts/cms-seed-preset.mjs --list
node scripts/cms-seed-preset.mjs --preset shop-normal --data <dir> [--now <ISO>] [--no-shift] [--force] [--json]
node scripts/cms-seed-preset.mjs --refresh-hub-config [--check]
```

The seed writes through the CMS stores. Dates in the preset move by `now` minus the preset's anchor, so an order placed on the anchor day lands on "today" and shows in the orders list. `--no-shift` keeps the dates. `--now` makes the move repeatable. The command refuses to run when `NODE_ENV` is `production`, refuses an unknown preset, and refuses a data folder whose `cms` directory already holds a file unless `--force`. It never deletes anything outside `{data}/cms`.

Collections, content entries and `later` have no store in this version. The summary lists them as kept. `--refresh-hub-config` rewrites each `hub-config.json` from the feature registry and exits 0, printing the ids it rewrote. `--check` changes nothing and exits 1 when a file would change.

Open one preset in the dev server:

```sh
CMS_DEV_HUB_CONFIG=test/fixtures/presets/shop-normal/hub-config.json node dev-server.mjs
```

## Browser smoke

Build the admin, then:

```sh
npm run build:admin && npm run test:admin -- --preset all
```

`npm run test:admin` is `node scripts/admin-smoke.mjs`. Exit 0 is a pass, 1 is a failed check, 2 means it could not run (no Playwright, or no `admin-dist/index.html`, in which case it says to run `npm run build:admin`).

Options:

- `--preset all` or `--preset shop-normal,it-services`
- `--widths 1440,390` (1440×900 and 390×844)
- `--jobs N` (default half the CPUs, at most 4). Each preset gets its own data folder, dev server and browser contexts; the presets with the most menu groups and data start first. The gallery runs beside these workers on its own dev server (seeded as `it-services`).
- `--axe-widths 1440,390` (the default): every route at both widths, after the page has had 400 ms without a DOM change. The first route of each preset and width is scanned as a whole page, so the menu and top bar are checked with that preset's menu. Every other route scans only `<main>`, once per structure across every preset: the fingerprint is the tags, roles, classes and colour declarations, with a run of identical siblings counted as one, plus the width. A second worker waits if that scan is already running. The line `scanned: N serious/critical` is a note.
- `--no-flows`, `--no-gallery`
- `--baseline <dir>` with the same `<preset>/<route id>-<width>.png` layout. More than 0.5 % of pixels different, or a different size, fails. A missing file is a note.
- `--shrink-pending` is refused unless the run covers every preset and both widths (a subset sees routes behind a locked menu as clean). It lowers a count in `scripts/admin-smoke/axe-pending.json` that went down, and drops a row that fell to zero. It never raises a count. Without the flag, a count that went down is printed as "can shrink".
- `--out test-results/admin`, `--port 4700`, `--modules <dir>`, `--cdp <url>[,<url>...]`, `--public-host <name|ip|auto>`. With several `--cdp` addresses each worker (and the gallery) uses its own browser, which matters for a headless Chromium without a GPU, where one browser draws every page's screenshots in one process.

Lines are prefixed with the preset id (or `gallery`) and printed when that job finishes, including its elapsed seconds and where they went (page loads, screenshots, axe, flows). The total time is printed at the end; a run past six minutes is not by itself a failure. A thrown error on one route, one flow, or one gallery step is a failure for that item and the run continues. Each dev server gets up to two minutes to answer (a busy machine can take over a minute to load the CMS); when it does not, or when it exits, the failure line carries the end of its output. Each job removes its temp folder after its dev server has exited.

For each route the smoke fails on a console or page error, the panel error screen, horizontal overflow, a raw enum, feature key or text key on screen, or more than 150 requests. The owner's menu must match the preset and `GET /api/cms/features`.

axe (serious or critical) fails. Inside `.cms-legacy` the count is distinct signatures (the tag plus its sorted class list), so the same select on every row counts once, and that count may be listed in `axe-pending.json`. The line says it is pending in a panel moved unchanged. A node outside `.cms-legacy` always fails; the file cannot excuse it. Colour contrast is not listed there: it is fixed in the stylesheet. Unnamed controls, untitled frames and keyboard-less scroll regions in those panels are named by `client/panels/shared/legacy-watch.js`, so the file is empty today. Every run writes `<out>/axe-observed.json` in the same shape, the highest distinct count per route and rule across presets and widths.

Flows run only when the preset names them, and each one checks the API afterwards: a product with three variants (the variants field sits under Advanced), a published post on the public list, an order set to shipped, a client feature switched off and on through `PUT /api/cms/features` (the shell follows), and the discount code `VINTER10` on the public cart. `toggle-feature-ui` is the Funksjoner page switch: it runs, and a failure is a note until that page writes the feature tree. `approve-post` and `discount-link` are notes ("not in this version") when a preset names them.

The gallery (`#/__ui`) is its own job on an `it-services` server, for a local session. The same checks run from `npm run test:ui-gallery`. Every interactive export of `client/ui/index.js` is in `KEYBOARD_COVERAGE` in `scripts/admin-smoke/gallery.mjs`; `test/admin-smoke-lib.test.js` fails if a new export is in neither that list nor `NON_INTERACTIVE`.

## Linux container

Same layout as [admin-shell.md](admin-shell.md): a `node:22-bookworm` container with the repo (and a built `admin-dist`) and its packages, Playwright mounted read-only, and `chromedp/headless-shell` containers on the same internal network, one per worker plus one for the gallery.

```sh
node scripts/admin-smoke.mjs --cdp http://<browser 1>:9222,http://<browser 2>:9222,... --public-host auto --modules <playwright dir> --out /out
```

`--public-host auto` uses the container's own private address, so local-open still applies.
