# Site routes and the commerce runtime

A version 2 `cms.site.json` can name the paths for products, the blog, a blog category archive, the cart, checkout, the account, booking, the legal pages and the partner page. The table lives in `server/routes-map.js`. A version 1 seed has no route table. Those sites keep `/products`, `/blog` and `/api/cms/cart` exactly as before.

## Route table

| Key | nb | en | sv | da | de |
|---|---|---|---|---|---|
| productIndex | /produkter | /products | /produkter | /produkter | /produkte |
| product | /produkter/:slug | /products/:slug | /produkter/:slug | /produkter/:slug | /produkte/:slug |
| productCategory | /produkter/kategori/:slug | /products/category/:slug | /produkter/kategori/:slug | /produkter/kategori/:slug | /produkte/kategorie/:slug |
| blogIndex | /blogg | /blog | /blogg | /blog | /blog |
| blogPost | /blogg/:slug | /blog/:slug | /blogg/:slug | /blog/:slug | /blog/:slug |
| blogCategory | /blogg/kategori/:slug | /blog/category/:slug | /blogg/kategori/:slug | /blog/kategori/:slug | /blog/kategorie/:slug |
| cart | /handlekurv | /cart | /varukorg | /kurv | /warenkorb |
| checkout | /kasse | /checkout | /kassa | /kasse | /kasse |
| orderConfirmation | /kasse/bekreftelse | /checkout/confirmation | /kassa/bekraftelse | /kasse/bekraeftelse | /kasse/bestaetigung |
| account | /min-side | /account | /mina-sidor | /min-konto | /konto |
| booking | /bestill-time | /book | /boka | /book-tid | /termin |
| legalTerms | /salgsbetingelser | /terms | /kopvillkor | /handelsbetingelser | /agb |
| legalPrivacy | /personvern | /privacy | /integritetspolicy | /privatlivspolitik | /datenschutz |
| legalCookies | /informasjonskapsler | /cookies | /cookies | /cookies | /cookies |
| partners | /partnere | /partners | /partner | /partnere | /partner |

`notFound` is a route key with no default path. `legalTerms`, `legalPrivacy` and `legalCookies` use the page kind `legal`. `partners` has no template kind. A public HTML file at the partners path is served; the generated partner page is used only when that file is absent.

The partner page stays off until two switches are on: the cached site config has `linkNetwork.enabled` set to the boolean `true`, and the feature `seo.linkNetwork` is effective. While either is off, or the saved list is empty, that path answers 404. A file the site already has at the path is still served. The list is pulled from the hub about every six hours, not from a page request, and the sitemap includes the path only while the page is public.

## Language

`normalizeRouteLanguage` trims the tag, lower-cases it, turns `_` into `-` and keeps the primary subtag. `no`, `nb` and `nn` (including `nb-NO`) use the nb column. `en` uses en. `sv`, `da` and `de` use their own columns. Anything else is no column.

`routeLanguage` is the column a site actually gets. An empty language is nb. A column is active when `hasStrings(column)` says so. When the caller does not pass `hasStrings`, only nb and en are active. sv, da, de and unknown languages get the en column until their strings exist.

`defaultRoutes(language)` returns a fresh copy of that column.

## resolveRoutes

`resolveRoutes(seed)` returns null when the seed is older than version 2 or has no `routes` object. Otherwise it starts from the language defaults and copies each route key whose value is a safe path. A safe path starts with `/` and has no query, hash, whitespace, `..`, or a first segment of `api` or `admin`. A route key is at most 200 characters. An alias path is at most 300 characters, the same limit the seed reader uses. The value of an alias must be a route key. The seed is not changed.

After the copy, `resolveRoutes` applies the same page-collision rule as `computeSiteRoutes`, using `seed.pages` when that value is an array. A route that would claim a page of another kind is removed, or replaced by the language default when that default claims no such page. A seed with no pages array resolves as before. The collisions themselves are not returned.

## computeSiteRoutes

`computeSiteRoutes({ language, pages, funnel, hasStrings })` builds the `routes` object a site file would store, plus a `collisions` list. It does not change the pages. It never sets `notFound`.

1. Start from the language defaults.
2. The first `product-index` page sets `productIndex`. If there is none, the first `menu` page does. The first `blog-index` page sets `blogIndex`.
3. The first `product-page`, `blog-post`, `product-category` or `blog-category` page sets `product`, `blogPost`, `productCategory` or `blogCategory` to the parent of that page's path plus `/:slug`. A detail page directly under `/` is not used (`root-detail`).
4. For `cart`, `checkout`, `orderConfirmation`, `account` and `booking`: `bind` keeps `funnel[key].route` (or the first page of that kind when the funnel has no route). `synthesize` keeps the language default and, when a page of that kind has a different path, stores `aliases[page.route] = key`. `keep`, or no funnel entry, keeps the default.
5. A path that fails the safe-path rule is not used (`reserved`). The default stays.
6. One rule then settles page collisions, and `resolveRoutes` uses that same rule. For each route key, every page whose kind is not that key's kind and whose path the pattern matches is a `page` collision. When the language default is a different path and matches no such page, the key becomes that default. Otherwise the key is removed. If the default also matches pages of another kind, those are `page` collisions too. The page is left as it is. Kinds are: productIndex `product-index` and `menu`; product `product-page`; productCategory `product-category`; blogIndex `blog-index`; blogPost `blog-post`; blogCategory `blog-category`; cart `cart`; checkout `checkout`; orderConfirmation `order-confirmation`; account `account`; booking `booking`; legalTerms, legalPrivacy and legalCookies `legal`. `partners` has no template kind, so a client page on that path is a collision.
7. An alias is dropped when its path, with one trailing slash removed, is the path of a page of a different kind. `/` stays `/`. Each such page is a `page` collision. A synthesized alias may be 300 characters.

## matchRoute and buildPath

`matchRoute(pathname, routes)` returns `{ key, params }` or null. The path must start with `/`. Anything from the first `?` or `#` is ignored. Empty segments are dropped, so a trailing slash does not matter. Each segment is percent-decoded. A bad escape is no match. A first segment of `api` or `admin`, in any case, is no match. Patterns use `:name` for one segment. The match with the most literal segments wins. A tie keeps the earlier route key. Aliases are not matched here.

`buildPath(key, params, routes)` fills each `:name` with `encodeURIComponent`. A missing or empty parameter, or a key with no path, returns null.

## Aliases

`aliasRedirect` returns `{ status, location }` or null. Null routes (a version 1 seed, or a version 2 seed without `routes`) redirect nothing.

Mounted now, and only when the seed has a route table: `GET /api/cms/checkout?product=<id>` (301 to the product path, the `product` parameter is dropped, other parameters stay), `GET /api/cms/shop/product/:id` (301) and `GET /api/cms/cart` (302). Any other `/api` or `/admin` path is left alone, including checkout with no product. They are one middleware for GET and HEAD on those three paths, not extra routes, so the router keeps one route per method and path and OPTIONS answers as before. It calls `next()` when there is nothing to redirect, so the old pages still render.

The public HTML tracker calls the same `aliasRedirect` for a version 2 site that has a route table. That redirects `routes.aliases` (301), `/products`, `/products/:id`, `/blog` and `/blog/:slug` (301), and a product path whose slug `handleHistory` maps to a different non-empty handle (301). It also runs on an English site, where `/products/:slug` already is the product path.

A redirect whose path equals the request path is not sent.

## listContentRoutes

`listContentRoutes(seed, store)` returns `{ key, path, id, updatedAt }` rows for a sitemap. One product index when the store has a product, then one product row per product (the slug is the product id, in `getAllProducts()` order). For a version 2 route table, one category row per category that has a product (the slug is the category id). One blog index when a post is public, then one row per public post (the slug is `post.slug`). For a version 2 route table, one blog category row per category slug on those posts (the slug is the stored category slug, `updatedAt` is the newest post in it). A category with fewer than two public posts is left out. Index rows use `id: ''`. `updatedAt` is the record's `updatedAt` or `''`. A missing store method counts as an empty list. A path that cannot be built is skipped. A version 1 seed uses `/products`, `/products/:slug`, `/blog` and `/blog/:slug`, and no category rows.

## Blog category archive

`blogCategory` is the route key in the table above, one path for each of nb, en, sv, da and de. Its page kind is `blog-category`. `computeSiteRoutes` sets the key from the first page of that kind, the same way it sets `blogPost`. A page of another kind on that path is a collision (`blogCategory` maps to `blog-category` in the collision rule).

`blog.categoryLinks` on a version 2 seed is a boolean. Existing version 2 sites that have a `blog` block and do not set `categoryLinks` start showing category links on upgrade (post cards, post pages, filter links). `categoryLinks: false` turns them off. An admin save which writes the normalized seed back stores `categoryLinks: true`. An explicit `true` stays true. A value that is not a boolean is dropped. A version 2 seed with no `blog` object, and every version 1 seed, keep the field absent, so category links stay off. The seed file is not rewritten on its own; the default is applied when the seed is read. When the `blogCategory` route does not resolve, no category links are written.

The archive head (`buildContentHead`, kind `blog-category`) titles the page from the category name (`{name} | {brand}`, or `seo.content.blogCategory.titleTemplate` when that is set). The meta description is a short sentence in the page language (`Innlegg i {name}` in Norwegian, `Posts in {name}` otherwise), unless the category has its own `seo.description`. The canonical URL is the archive path, not the blog index, including when the request path was the index. Page 2 and later add `?page=` to that path. Blog index page 2 and later canonicalise to the index path with `?page=N` (the English default is `/blog?page=N`).

An archive with fewer than two public posts (empty, or one post) is `noindex,follow`. A host that is not indexable stays `noindex`. A `seo.pages` entry with `indexable` false is `noindex,follow`, as for any other page.

The sitemap lists a blog category only when that category has at least two public posts and the path is indexable. `seo.sitemap.includePosts: false` leaves the category rows out with the other post URLs. `updatedAt` is the newest public post in the category.

JSON-LD is a `CollectionPage`. Its `mainEntity` is an `ItemList` of the public posts (`ListItem` with `position`, `url` and `name`). An empty list omits `mainEntity`. A `BreadcrumbList` follows: home, the blog index, then the category.

## ROUTE_KEY_HANDLERS

`ROUTE_KEY_HANDLERS` has one function per route key, including `notFound`. Each function calls `buildPath` for that key. The page renderers for these keys are added by later releases.

## Commerce runtime

`GET /api/cms/commerce-runtime.js` serves a small script. The route is `core`, so a site without a shop still receives it. `Cache-Control` is `public, max-age=3600`. The address is `/api/cms/commerce-runtime.js?v=1`. The script is built once per site from `commerceRoutes(seed)` and the site language.

The script listens for clicks in the capture phase (`window.addEventListener('click', onClick, true)`). A click on `[data-cms-command]` whose command is `cart.add`, `cart.open`, `checkout.start`, `account.open` or `booking.open` fires a `cms:command` event on that element. The event bubbles, and `detail.command` is the command name. It fires for every intercepted click, including a modified click that is left to the browser. The site analytics script listens for `cms:command` and counts it. `cart.add` counts as `add_to_cart`. The commerce script then calls `stopImmediatePropagation`, then `preventDefault`, then runs the command. A `form` is left to submit on its own. A modified click (ctrl, meta, shift, alt, or a button other than 0) on a link with `href` is not cancelled, so open-in-new-tab still works. Nothing is fetched when the script loads.

The product id is the element's `data-cms-product`, or its `data-cms-item` when that is `product:<id>`, or the same values on the nearest ancestor, or the ancestor's `data-cms-product-id`. The variant is `data-cms-variant` on the element or an ancestor. The quantity is `data-cms-qty` (an integer of at least 1, otherwise 1).

`cart.open`, `checkout.start` and `account.open` go to those routes. `booking.open` goes to the product path when the element has a product, otherwise to the booking route. An empty target uses the element's own `href`.

`cart.add` ignores a second click while the element is `aria-busy`. It reads `GET /api/cms/catalog` (credentials `same-origin`) and keeps the answer in `sessionStorage` under `cms:catalog:v1` for 60 seconds. Storage errors are ignored. A failed catalog read is not stored. When the catalog has the product and it has more than one variant with no variant chosen, or its kind is `booking` or `giftcard`, or `buyable` is false, the click opens the product path and does not post. Otherwise it `POST`s JSON `{ productId, variantId, quantity }` to `/api/cms/cart/add` (`variantId` only when set). On success it writes `count` into every `[data-cms-slot="cart.count"]`, shows the badge when the count is above zero, and updates `#asoldi-cart-fab span` when that exists. `data-cms-then="cart"` opens the cart. `data-cms-then="checkout"` opens checkout. Any other value, including `stay` and the default, shows a toast. A 400 response when the catalog was not available opens the product path. Any other failure shows the server's `message` as text, or the failed string, with no cart link.

The toast is one `<div id="cms-toast" class="cms-ui cms-toast" role="status" aria-live="polite" aria-atomic="true">`. Text is set with `textContent`. A success toast also has a link to the cart (`strings.viewCart`). The box is fixed at the bottom right, with padding, a 1px border, a shadow, and the `--cms-radius` and `--cms-bg` tokens. The link is underlined and keeps the browser's own focus outline (the toast sets no outline style). The text is cleared after 6 seconds unless focus is inside the toast. After a keyboard `cart.add` (a click with `detail === 0`), the cart link is focused.

At load, each `form[data-cms-command="cart.add"]` without an `action` gets `action="/api/cms/cart/add"` and `method="post"`. A hidden `product` input is added from the form's product id when the form has no field named `product`.

Routes inside the script are `window.__CMS__.routes` when that object exists, otherwise the routes embedded in the script.

`injectSiteRuntimes` adds the script after the content runtime when the seed is version 2, or when the HTML contains `data-cms-command`, and never in the visual editor. A version 1 page without that attribute is unchanged. Injecting twice adds the script once.

## No-JavaScript fallbacks

`COMMAND_HANDLERS` has one function per command. The server can set the result on the element:

- `cart.add` with `form: true` is `{ action: '/api/cms/cart/add', method: 'post' }`. Without a form it is the product path, or null when there is no product id.
- `cart.open`, `checkout.start` and `account.open` are links to those routes, or null when the route is empty.
- `booking.open` is the product path when a product id is given, otherwise the booking route, or null when that route is empty.

A site without routes uses `/api/cms/cart` for the cart and checkout, `/api/cms/account` for the account, `/api/cms/shop/product/:slug` for the product, and no booking path. `commandFallback` returns null for a command that is not in the map.

Toast strings are Norwegian for nb and English for every other active language. A later release can move them to the shared storefront strings.

The shop pages that use these routes are described in [docs/storefront.md](storefront.md).

## Upgrade note: generated legal pages (CMS 2.4)

`resolveRoutes` fills defaults for every route key, so on CMS 2.4 a v2 site, including a seed made before the legal keys existed, serves the generated legal page at the default legal paths (`legalTerms`, `legalPrivacy`, `legalCookies`) when `site.legalPages` is on and the public folder has no page at that path. A file at the path is served as it is. A site that already has data has `site.legalPages` pinned off, so those paths stay the template page or a 404. External mode serves nothing and points at the owner's own addresses.

The English text of each generated page is a translation of the Norwegian text. The Norwegian text governs if the two differ, and the English page says so in its first line. `test/legal-parity.test.js` checks that the two languages match: the same sections in the same order, the same numbers and the same obligations.
