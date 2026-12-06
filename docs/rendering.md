# Server-side rendering

From release 2.3.0 the CMS can send a page that is already filled: the product, post or listing is in the first
response, not put in by a script afterwards. These modules are the building blocks. They are pure (text in, text out) and
the request flow below calls them.

| Module | What it does |
|---|---|
| `server/html-splice.js` | Parses a page once, then changes it by splicing the original text. |
| `server/page-shell.js` | Puts CMS content into the site's own header and footer (`renderInShell`). |
| `server/neutral-shell.js` | The page the CMS draws when a site has no shell. |
| `server/ui/cms-ui.css.js`, `server/theme-css.js` | Styling of CMS-rendered controls from the site's theme. |
| `server/ssr-fill.js` | Fills `data-cms-slot` pages from catalog and post data. |
| `server/format.js` | Money and date text in the site's locale. |
| `server/sanitize.js` | The one HTML sanitizer, plus escaping helpers. |
| `server/content-runtime.js` | The browser runtime (version 6) and the `window.__CMS__` config. |

## Splicing (`html-splice.js`)

`indexHtml(html)` parses with htmlparser2 and records, for every element, where its start tag, content and end tag are in
the original text. A `Splicer` collects edits (`setInner`, `setAttr`, `replace`, `remove`, `insertBefore`, `append`, ...)
and `apply()` writes them in one pass. **Every byte outside an edit is returned as it was**: conditional comments,
unquoted attributes, unclosed `<p>`, `</div>` inside a `<script>` string, odd whitespace and line endings all survive. An
edit inside a range another edit replaces is dropped; setting an attribute to the value it already has changes nothing.
The content of a `<template>` is not indexed.

Parsed pages are cached by `compileFile(path)` per (path, mtime) and by `compileHtml(text)` per content hash, in an LRU
of at most 200 entries and 32 MB (`CompileCache`).

## Shell pages (`page-shell.js`)

`renderInShell({seed, body, head, kind, pageTitle, patches | store, publicPath})` returns `{html, source, warnings}`.
The shell is, in order:

1. `public/_cms/shell.html` (or `seed.shell.file`), when it has a `data-cms-region="main"` element,
2. only when `seed.shell.allowDerived`: a shell cut out of `public/index.html` (`deriveShell`: the header and footer, from
   `data-asoldi-section` marks or the first `header`/`[role=banner]` and last `footer`/`[role=contentinfo]`, when they
   are siblings),
3. the neutral shell.

A shell file without the region is not used: the neutral shell is, and a warning is logged once.

The renderer then:

- puts `body` inside `<div class="cms-ui">` in the main region (the caller passes markup that is already safe),
- applies the client's **published site edits to the chrome**: only edits whose keys are all in `seed.shell.chromeKeys`,
  for the route `seed.shell.sourceRoute`. A footer edit made on that route therefore shows on `/handlekurv`; an edit to
  the page's own content never reaches the shell. The shell body gets `data-asoldi-route` and `data-cms-shell-route`, so the
  browser applies the same edits,
- fills the `page.title` slot,
- passes the head to `applyHead(html, head)` with `head = {title, description, canonical, robots, ogTags, jsonLd}`; it
  removes the shell's title, description, canonical, robots, og/twitter and JSON-LD tags and writes the new ones once.
  The default `applyHead` in this file is a stand-in with that signature; pass the SEO module's own as `applyHead`,
- adds `<style id="cms-theme">` (the `--cms-*` variables from `seed.theme` and `seed.brand`, every value checked) and
  `<style id="cms-ui">`,
- sets `data-cms-ssr="1"` on `<html>` and `data-cms-page-kind` on `<body>`.

`defaultRobotsForKind(kind)` is the robots default per page kind (cart, checkout, order confirmation, account, thank-you,
search and utility pages `noindex,follow`; a 404 `noindex`; the rest `index,follow`).
`noticeFragment(text, {tone})` is a notice box with its text escaped: use it for anything that echoes a request value.

### Component styles

Every selector in `cms-ui.css.js` is wrapped whole in `:where()`, so it has no specificity: a rule of the template's own
stylesheet always wins, and a page that styles nothing still looks right. Fonts and body colours are inherited. Only
controls (buttons, inputs, tables, notices) use `--cms-primary`, `--cms-primary-contrast`, `--cms-border`,
`--cms-radius`, `--cms-focus` and friends. Every focusable control gets a 2 px `:focus-visible` outline.

## Filling a template page (`ssr-fill.js`)

`makeContext(seed, {shopMode, catalogType, features, cart, fragments, categoryId, pageTitle})` collects what a fill reads
(locale, currency, price format, routes).

| Function | Fills |
|---|---|
| `fillProduct(html, {product, products, categories, ctx})` | `product.*` slots, `product.buy`/`product.related`, pinned items and listings on the page, `data-cms-when`, cart slots. `{notFound: true}` for no product. |
| `fillPost(html, {post, ...})` | `post.*` slots. `{notFound: true}` for no post. |
| `fillListings(html, {products, posts, categories, ctx, source})` | `listing.item`, `listing.empty`, `listing.group`/`listing.group.name`, `listing.filter`, `data-cms-listing` and `data-cms-listing-extra`. |
| `fillPinnedItems` | `data-cms-item="product:<id>"` blocks. A missing product hides the block, or leaves it with `data-cms-missing="keep"`. |
| `fillCart` | `cart.count`, `cart.link`, `cart.total`, `cart.crossSell`. |
| `applyWhen` | `data-cms-when` against the catalog type, the shop mode and the `accounts`/`bookings` features. |
| `fillRelated` | `product.related`: a ready-made fragment, else the cards of its own `listing.item`. |
| `fillPage` | The above for any page kind, plus the `page.title` slot. |

Rules:

- Text slots get escaped text. Rich text (post blocks, product descriptions) goes through `sanitize.js`. Image sources and
  links are checked with `safeUrl`.
- A slot with no data is hidden and emptied (unless it says `data-cms-missing="keep"`), so no demo text stays.
- A `data-cms-listing` element is its own listing: `source=catalog|posts`, `category=`, `ids=` (in that order), `limit=`,
  `group=none`. A `listing.group` element makes a product listing group by category, in category order, with products
  that have no category last. On a category page a listing that does not name a `category=` or `ids=` shows that page's
  category; one that names either keeps its own choice.
- **Compare-at price (førpris).** `product.comparePrice` and `listing.item.comparePrice` show a price only for a product
  on sale with a real førpris (the lowest price of the 30 days before the reduction). A raw `comparePrice` value is never
  shown. A card without one also loses any strikethrough price or "før 499,-" text the template carries, and a bare "Før"
  label around the empty slot (also one in an element of its own next to the slot). On a product page only a struck price in
  the small block that holds the product's price slot goes; a promo in the footer or a banner stays as the template wrote it.
- An image slot inside `<picture>` replaces the template's `<source>` elements, which would otherwise win over the image.
- **Cost.** The template page is parsed once and cached by content; a stage that changes nothing hands the parsed page to the
  next one, and the last stage (own slots, compare-at rule, cart slots, page title, `data-cms-ssr`) is one parse and one
  splice. A derived shell is cut and parsed once per `index.html` version.
- `product.buy`, `product.related` and `cart.crossSell` come from `ctx.fragments`; without a fragment they are hidden.
- Output carries `<html data-cms-ssr="1">`.

### Money (`format.js`)

Without `theme.priceFormat`, `formatMoney` uses the locale's currency style (`kr 1 299,00` for nb-NO/NOK, `$1,299.00`
for en-US/USD; Norwegian locales always put `kr` first, whatever the Node version's data says). With a `priceFormat`
(`symbol`, `position`, `decimals`, `dash`, `thousands`) the digits still follow the locale but the style is the
template's: `1 299 kr`, `kr 299,-`.

## Sanitizer (`sanitize.js`)

An allow-list on sanitize-html. The rich profile allows `p h2 h3 h4 ul ol li a strong em b i blockquote img figure
figcaption br hr table thead tbody tr th td`, `a[href]` and `img[src, alt]`; `h1` becomes `h2`, `h5` and `h6` become `h4`.
Links may be http, https, `mailto:`, `tel:` or relative; images http, https or relative. Everything else is dropped:
every `on*` attribute, `style`, `script`, `style` and `iframe` elements (their content too), `object`, `embed`, `svg`,
`math`, `javascript:`, `vbscript:` and `data:` URLs, protocol-relative URLs. Quotes in text become entities.

API for other content types: `createSanitizer(profile)` with `RICH_PROFILE`, `INLINE_PROFILE` or `TEXT_PROFILE`;
`sanitizeRich`, `sanitizeInline`, `sanitizeText`, `htmlToText`; `richText(value)` (plain text becomes escaped paragraphs),
`renderBlocks(blocks)`; `safeUrl`, `safeLocalPath` (for `?next=` values), `esc`, `reflect` (for request values).

## Browser runtime (version 6)

The server writes `window.__CMS__ = {routes, locale, currency, ssr, contract}` (`cmsConfigTag(cmsRuntimeConfig(seed))`,
passed to `injectSiteRuntimes` as `cmsConfig`) before the content runtime, which is now injected as
`/api/cms/content-runtime.js?v=6`.

- A page with `<html data-cms-ssr>` is left alone: the runtime only updates `cart.count` (same text and hidden state as
  the server wrote, so normally no change at all). After a client-side navigation (`cms:navigated` on `window`, or
  `window.__cmsContentRefresh()`) it refreshes the cart badge and the listings.
- A version 2 page (`__CMS__.ssr` or `__CMS__.contract >= 2`) never falls back to the first product or post: an unknown
  one hides its slots. It builds links from `routes`, fills `data-cms-listing` and `data-cms-item` blocks, and does not add
  the floating cart button.
- A page without `__CMS__` behaves exactly as before, including the first-product and first-post fallbacks and the filling of a
  product or blog index that holds a `data-cms-listing`.
- On a version 2 page the text fields of a product are escaped and post html is cleaned (scripts, frames, event handlers,
  `javascript:` links removed) before it is written, also on pages the server did not fill.

## Request flow of a version 2 site (`html-tracker-v2.js`)

A seed with a route table (`routes`) is served by `createV2Tracker`, mounted by `mountCmsAdmin` after the SEO
redirects, robots.txt, sitemap.xml and the host guard. A seed without a route table keeps the version 1 tracker, byte for byte.

1. Alias redirects first (`/products/x` to `/produkter/x`, `routes.aliases`, old product handles): 301 with the query kept. An alias wins over a template file at the same address.
2. Product, category, post and the two listings are filled on the server: in the page bound to the kind when the seed has one, otherwise in the site shell with the fragments of `content-fragments.js`. An unknown slug is a 404 in the shell.
3. Cart, checkout and confirmation pages go to the storefront (`keep` leaves a template page alone, `bind` fills it).
4. Any other page in the public folder is served as it is, filled only when it has `data-cms-*` slots. A legal route (`legalTerms`, `legalPrivacy`, `legalCookies`) with no file there is the generated page in the site shell when `site.legalPages` is on, drawn by the storefront legal handler; otherwise it falls through. Extensionless files, `.well-known` and directories with an index page are served by static or as pages; a path that is nothing falls through.
5. `startSite` mounts the 404 after the static folder (`createNotFoundHandler`): the template's 404 page, or the shell. A custom server.js and a version 1 site keep Express's default 404. `mountCmsAdmin` never sends a 404.

HEAD answers like GET without a body. Pages the router builds carry a weak ETag and `Cache-Control: private, no-cache`; a matching `If-None-Match` gets 304. Product pages and 404s built by the storefront shell carry `private, no-cache` and no ETag; the router's own 404 and 503 answers are `no-store`. A real file under a content prefix (a feed, image or PDF) is served as a file. The booking route has no handler here; it needs a template file.

**Fail open.** If filling a template page fails, the original HTML is sent (200) and the error is counted. If a product, post, listing or storefront page cannot be built, the answer is 503 with `Retry-After: 30` and `X-Robots-Tag: noindex`, never a 200 with template text. `GET /api/cms/health` reports both as `ssr.errors24h` (and `ssr.lastErrorAt`).

**Indexing.** Without an active `seo` block every version 2 answer carries `X-Robots-Tag: noindex`. With one, the host guard decides (staging, `hostingersite.com`, localhost and unlisted hosts are noindex); product and post pages get the SEO head on both the template and the shell path; cart, checkout, account and the 404 are `noindex, follow`.
