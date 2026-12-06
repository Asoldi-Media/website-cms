# SEO

These modules build the search head, `robots.txt`, `sitemap.xml`, the host guard and the redirect list.
`mountCmsAdmin` in `server/admin-static.js` mounts them in this order: redirects, then robots, then sitemap, then the
host guard, then the public HTML tracker. Static files come after that mount. The sitemap factory receives the site's
store or data path, and a `partnerPath` when the partner page is public ([site-routes.md](site-routes.md)).

Everything is a no-op unless the normalized seed has an `seo` object whose `version` is an integer of at least 1.
`normalizeSiteSeed` drops `seo` on a version 1 seed, so a version 1 file that still contains the block behaves exactly
as before. With no active block a running site is unchanged: each middleware calls `next()` and does not write the response.

## Hosts (`server/seo-host-guard.js`)

| Export | Signature |
|---|---|
| `seoActive` | `seoActive(seed)` |
| `createSeoSeed` | `createSeoSeed({ siteSeed, siteSeedPath })` → `seoSeed(req)` |
| `normalizeHost` | `normalizeHost(value)` |
| `requestHost` | `requestHost(req)` |
| `isIndexableHost` | `isIndexableHost(req, seed)` |
| `createSeoHostGuard` | `createSeoHostGuard({ siteSeed, siteSeedPath })` → middleware |

`seoSeed(req)` returns the normalized seed when `seo` is active, otherwise null. An object passed as `siteSeed` is
normalized once. Otherwise the first existing seed file is re-read only when its path, modification time or size
changes, so a static file request does not parse the seed again. Every middleware calls `seoSeed` first and calls
`next()` without touching the response when it returns null.

`requestHost` uses `x-forwarded-host` when that header is non-empty, otherwise `host`. The value is the first
comma-separated piece, trimmed. A value whose bytes are UTF-8 read as latin1 is decoded first. It is then lower-cased,
the port is removed (`[::1]:3000` stays `[::1]`), one trailing dot is removed, and `domainToASCII` turns Unicode and
punycode into the same ASCII host.

With no active `seo` block, `isIndexableHost` is true (no opinion). Otherwise it is false when `canonicalOrigin` is not
an absolute http(s) URL, or the request host is empty or staging. Staging is `localhost`, `127.0.0.1`, `::1`, `[::1]`,
`0.0.0.0`, and any host ending in `.hostingersite.com` or `.localhost`, even when the seed lists that host. A request
is indexable when its host equals an `indexableHosts` entry or the host of `canonicalOrigin`. Unless `wwwEqualsApex`
is false, a leading `www.` is ignored on both sides.

`createSeoHostGuard` sets `X-Robots-Tag: noindex` and continues. It runs for every method and path.

## Redirects (`server/seo-redirects.js`)

`resolveSeoRedirect(seed, { pathname, search })` returns `{ status, location }` or null.
`createSeoRedirects({ siteSeed, siteSeedPath })` is middleware for GET and HEAD. A path whose first segment is `api`
or `admin` is skipped. Entries that `seoRedirectErrors` reports are ignored.

One trailing slash is dropped from the request path (not from `/`). Segments are compared after percent-decoding,
case-sensitively. An entry with no `:param` wins over a pattern; patterns run in array order. A `:name` segment matches
one non-empty segment and is filled into the target with `encodeURIComponent`. The request query is appended unless the
target already has one. Status is 301, or 302 when the entry says so. A redirect to the same path is not sent.

## robots.txt (`server/seo-robots.js`)

`robotsTxt(seed, { indexable })` returns the body (LF, trailing newline):

```
User-agent: *
Allow: /
Disallow: /admin$
Disallow: /admin/
Disallow: /api/cms/admin/
Disallow: /api/cms/shop/admin/
Sitemap: <canonicalOrigin without a trailing slash>/sitemap.xml
```

The Sitemap line is included only when the request host is indexable and `canonicalOrigin` is a valid absolute http(s)
URL. There is no `Disallow: /` and no blanket `/api/` rule, so a page such as `/administrasjon` stays allowed.

`PRIVATE_API_PREFIXES` is `['/api/cms/admin/', '/api/cms/shop/admin/']`. `/api/cms/account` and `/api/cms/cart` are public
site endpoints (`account.page`, `cart.page`, `cart.add`, and the rest of that family), and robots.txt must not disallow
a public endpoint. The same is true of the product feed path. The two prefixes above are the private admin trees, and
each one matches at least one route on the CMS router.

`createSeoRobots({ siteSeed, siteSeedPath })` is an Express router with `GET /robots.txt`. With an active block it sends
`text/plain; charset=utf-8`. A host that is not indexable also gets `X-Robots-Tag: noindex`, because this response is
sent here and does not pass the host guard. Without an active block the handler calls `next()`, and the static
`public/robots.txt` is served as before.

## sitemap.xml (`server/seo-sitemap.js`)

`buildSitemapXml({ seed, publicPath, store })` builds the document. It reads the pages file; the rest does not depend
on the clock.

`createSeoSitemap({ siteSeed, siteSeedPath, publicPath, store, dataPath, ttlMs = 600000, clock = Date.now, partnerPath = null })` is an
Express router with `GET /sitemap.xml` and `router.invalidate()`. `store` needs `getAllPosts`, `getAllProducts` and
`getAllCategories`. When only `dataPath` is passed, the factory uses `createStore(dataPath)`. `partnerPath(seed)` may return one extra path (the partner page); an empty string adds nothing. The cache key includes that path.

No active `seo` block, or no valid `canonicalOrigin`, calls `next()` so the static file is served as before. Otherwise
the body is `application/xml; charset=utf-8`. A host that is not indexable gets `X-Robots-Tag: noindex`.

Page URLs come from `public/<seo.sitemap.pagesFile>` (the file name only; the default is `sitemap-pages.xml`). If that
file is missing, `public/sitemap.xml` is read. Each `<url>` contributes its `<loc>` (entities decoded, CDATA allowed),
`<lastmod>`, `<changefreq>` and `<priority>`. The route is the loc pathname: an absolute URL, a path, or a path after
an origin placeholder such as `__ASOLDI_SITE_ORIGIN__/x`. A route whose `seo.pages` entry has `indexable === false` or
`sample === true` is dropped. With neither file, the indexable, non-sample `seo.pages` entries are the pages.

Content rows come from `listContentRoutes`. A row is included only when its route is bound: with a route table, that
key's path is a string; without one, a seed page of the matching kind exists (`product-index`, `product-page`,
`product-category`, `blog-index`, `blog-post`). Posts are included unless `seo.sitemap.includePosts` is false, and
product rows unless `seo.sitemap.includeProducts` is false. A content path that is a non-indexable or sample
`seo.pages` route is dropped. `lastmod` is `updatedAt` as `YYYY-MM-DDThh:mm:ssZ`, omitted when it is not a date. An
index row uses the newest `updatedAt` of its items.

Every loc is the canonical origin, with no trailing slash, plus the path. Duplicates are removed, first wins. The body
is cached for `ttlMs` (ten minutes). It is rebuilt earlier when the seed, the pages file, or (when `dataPath` is set)
`cms/posts.json`, `cms/products.json` or `cms/categories.json` changes, and when `invalidate()` is called.

## Product feed (`server/seo-feed.js`)

`GET /api/cms/feeds/google-products.xml` is an RSS product feed for Google Merchant. It is served only when the site has an active SEO block, a canonical origin, the feature `seo.productFeed` is switched on, and the shop is open for sale. It stays off until that feature is on. Otherwise the address answers like any unknown address. Each public product that has a title, a price and an https image becomes one item (one item per variant when a product has several). A product that is missing one of those is left out. Prices are the gross price the shop shows, with the sale price added when a sale is on. The product link is the same path the sitemap uses.

## Content head (`server/seo-head.js`)

`buildContentHead({ kind, entity, seed, origin = '', shop = null, robots, hostIndexable, path })` returns
`{ title, description, canonical, robots, ogTags, jsonLd }` or null. Kinds: `blog-post`, `product-page`,
`product-index`, `product-category`, `blog-index`. Any other kind, or a seed that is not `seoActive`, returns null.

The origin is `seo.canonicalOrigin` when that is a valid absolute http(s) URL, otherwise `origin`. The path is `path`
when given, otherwise the route table (`product` slug is the product id, `blogPost` slug is `post.slug`, category slug
is the category id), otherwise the version 1 paths `/products/:id`, `/blog/:slug`, `/products` and `/blog`.

The title uses `seo.content.blogPost.titleTemplate` or `seo.content.productPage.titleTemplate` (`{title}`, `{name}`,
`{brand}`), otherwise `{title} | {brand}` for a post and `{name} | {brand}` otherwise. A post or product `seo.title`
wins over the template. The brand is `seo.brand`, then `seo.organization.name`, then `seed.brand.name`, then
`seed.site.name`. A title longer than 60 characters shortens the entity part with `…` (at least 20 characters of it
stay). The brand is never cut.

The description is `entity.seo.description`, then a post excerpt, then the text of the first text block, then a product
subtitle or description. Whitespace is collapsed and the text is cut at a word to at most 160 characters with `…`.

Robots is `noindex` when `hostIndexable` is false. Otherwise a `seo.pages` entry for the path with `indexable === false`
gives `noindex,follow`. Otherwise the `robots` argument is used, or `index,follow`.

`ogTags` is `{ property, content }` for `og:type` (`article`, `product` or `website`), title, description, url, image
(absolute), site name and locale (`nb_NO`, `en_US`, and the same shape for the other languages the seed names). A post
also gets `article:published_time` and `article:modified_time`. Empty values are left out.

`jsonLd` is plain objects with `@context` of `https://schema.org` and absolute URLs. A post is a `BlogPosting`
(headline, description, dates, author, publisher, image, `mainEntityOfPage`). The author is `seo.organization` when it
has a name, otherwise a `Person` from `authorName`, otherwise the brand. The publisher is an `Organization`; its logo
is an `ImageObject` when `seo.organization.logo` is set.

A product is a `Product`. The image is `images[].url` when that list is present, otherwise `imageUrl`. One `Offer` is
emitted per priced variant (`productVariants` and `variantPricing`): an object when there is one, an array when there
are several. `price` is a string with two decimals, or no decimals for a zero-decimal currency. `priceCurrency` is the
shop currency in upper case, or `NOK` when no shop is passed. Availability is `InStock`, `OutOfStock` when the product
is sold out or has no stock and does not allow backorders, or `BackOrder` when it has no stock and does allow
backorders. `url` is the canonical URL. `priceValidUntil` is set while a variant is on sale. There is no `offers`
entry when no variant has a price, or when `contactInsteadOfPrice` is set.

When `shop` is passed it is normalized with `normalizeShopSettings`. If the seller is VAT registered and
`tax.pricesIncludeTax` is false, the offer price is the gross price: `grossFromNet(toMinor(price), taxRateFor(...))`
in major units, using the product tax class (or `standard`) and the shop country. A price stored ex-VAT at 279.20 with
25 % VAT becomes `"349.00"`. Otherwise the stored price is used.

A listing with at least one item is an `ItemList` of `ListItem` (`position`, `url`, `name`). An empty list is left out. Posts are included only when `isPostPublic` says
so. Every kind also gets a `BreadcrumbList`: home (`Hjem` or `Home`), then the index (`Produkter`/`Products` or
`Blogg`/`Blog`; a category sits under the product index), then the entity.

`applyHead(html, head)` takes a `<head>` element or a whole document. Null or a non-object `head` returns `html`
unchanged. Inside the head, or before `<body>` when there is no `<head>`, it removes every `title`,
`meta[name=description]`, `meta[name=robots]`, `link` whose `rel` contains `canonical`, every `meta` whose `property`
or `name` starts with `og:`, `twitter:`, `article:` or `product:`, and every `script[type=application/ld+json]`.
Attribute names and values are compared case-insensitively. It then inserts, before `</head>`, the title, description,
canonical (only http(s), via `safeUrl`), robots, the Open Graph tags, and one
`<script type="application/ld+json" data-cms-seo>` holding the object when there is one item, or the array when there
are several. `<` in the JSON is written as `\u003c`, and U+2028 and U+2029 are escaped. Text and attribute values go
through `esc`. With no `<head>`, the tags go just after the `<html>` start tag, or after the doctype, or at the start.
Body content, including a `<title>` inside an `<svg>` in the body, is not touched. The edit is a splice, so every byte
outside those tags stays.

The page shell still has its own stand-in `applyHead` with the same signature. The storefront and the public HTML
tracker pass this module's `applyHead` when `buildContentHead` returns a head, so the JSON-LD on those pages is that
one `data-cms-seo` script. A head the shell builds itself (a title and robots only) still uses the stand-in.
