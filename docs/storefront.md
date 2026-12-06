# Storefront

The shop pages (product, cart, checkout, order confirmation and the customer account) are rendered on the server and work without JavaScript.

## Version 1

A site with no `version`, with version 1, or with version 2 but no `routes` object, is served exactly as before. The pages are the documents in `server/shop/pages.js`. Adding a product sends the visitor to `/api/cms/cart`, and checkout is that same page. The copy is Norwegian.

Two checks apply on every site, including version 1. A `POST` to `/api/cms/cart/options` or `/api/cms/checkout` with a non-empty `website` field is refused (400) and nothing is saved. A `POST` to `/api/cms/cart/options` that carries an email address is limited to 20 calls from one client address in 15 minutes; the 21st is refused (429) and the cart cookie is left as it was.

## Version 2

A version 2 seed with a `routes` object uses the route table (`server/routes-map.js`). The defaults follow the site language: Norwegian `/handlekurv`, `/kasse`, `/kasse/bekreftelse`, `/min-side` and `/produkter/:slug`, or the English column when the language is English. The old `/api/cms/cart`, `/api/cms/checkout` and `/api/cms/shop/product/:id` addresses redirect there for GET and HEAD. POST stays on the API.

The cart and the checkout are two steps. The cart lists the lines, the codes and the total, and links on to checkout. The checkout page is one form: email first, then delivery when the order needs it, the note, the summary, the terms and the withdrawal text, and the payment buttons. No payment button is placed before the email field.

The pages are rendered inside the site shell (`renderInShell`): the published header and footer, with the shop markup in `data-cms-region="main"`. Cart, checkout, confirmation and account answers send `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex, follow`, and no ETag. A product page sends `Cache-Control: private, no-cache`. A generated legal page sends `Cache-Control: no-cache`. HEAD answers with the same status and an empty body.

### Confirmation

A return from the payment page lands on the confirmation route with `?ref=`. When the reference matches an order reference, the server sets an `HttpOnly` cookie (`cms_order_ref`, `SameSite=Lax`, path limited to the confirmation route, one hour) and redirects to the clean route. The clean route reads the cookie, confirms the payment and shows the order. The cookie stays, so a refresh shows the same order. Any other query string on the confirmation route is dropped the same way (a 302 to the clean route, and no cookie unless the reference is valid). With no cookie, or a cookie this site did not write, the page says there is no order to show. `GET /api/cms/checkout/return` still confirms an order and, on a version 2 site, shows it in the shell.

### Copy

Every storefront sentence lives in `server/i18n/storefront.nb.json` and `server/i18n/storefront.en.json`. The two files have the same keys. A version 1 site always uses the Norwegian file. A version 2 site uses the column that has a string file; a language without one uses English.

To add a language, add `server/i18n/storefront.<lang>.json` with every key, then add that language to the route table's active columns. Until then the column stays English.

`localizeSetting` leaves Norwegian text as the owner saved it. On an English site, a value that is still the Norwegian default (terms, withdrawal, the pay button, the reminder sentence, the default delivery method name) is replaced by the English default. Text the owner wrote is kept.

Shop errors are written in Norwegian by the pricing code. On an English site, a message that matches a fixed string or a `{placeholder}` pattern in the string file is shown in English.

### Checkout consent

While the email engine is on, the checkout page uses the shared consent block: the reminder box, the optional marketing box and the soft opt-in notice, every box unticked. On an English site the block uses the English consent strings. While the engine is off and the shop asks for a reminder, the reminder box is shown unticked. A privacy link is added when the site has a privacy address and the consent block does not already link to it.

### No JavaScript

The product form posts to `/api/cms/cart/add`. Quantity, codes and gift cards post their own forms. Choosing a delivery method posts the checkout form. With JavaScript that post goes to `/api/cms/cart/options`. Without JavaScript the order post carries the country and method: when they differ from the cart, they are saved and the checkout page is shown again with the new total. The date picker on a booking is its own GET form. Payment is a submit button on the checkout form.

## For the page router

`createStorefront(shop, options)` (`server/shop/storefront.js`) returns the storefront of one site. `createCmsRoutes` makes it, mounts its `/api/cms` routes and exposes it as `router.cms.storefront`.

- `v2`, `routes`, `lang` and `strings()` describe the site.
- `renderPage(req, res, key, { params, shellFile })` renders and sends the `cart`, `checkout`, `orderConfirmation`, `account` or `product` page (`params.slug` names the product). `shellFile` is a file in the public folder to use as the shell instead of the site shell, for a template page that keeps its own funnel step. Any other key is an error.
- `sitePages()` is the middleware a host can mount with `mountStorefrontPages(app, router)`; `startSite` does not, because the page router calls `renderPage` itself after the SEO redirects and host guard: GET and HEAD on those routes of a version 2 site, and `next()` for everything else, for a `bind` funnel step and for a product page bound to a template. `sitePages()` serves the legal routes without looking at the public folder. The template wins only through the page router, which calls `renderLegalPage` for a legal route that has no template file.
- `view` gives the account pages the same layout, message page and response headers.

## Later

Template-kept funnel pages (a funnel step whose mode is `bind`, and a product page whose binding mode is `template`) are left to the next handler. A `?code=` link to the discount route is not built yet. The account pages still use their current markup inside the shell. The booking page is not a storefront page yet.
