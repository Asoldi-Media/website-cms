# Products

A product is one row in `cms/products.json`. Older rows keep every field they already had. New fields are added with a default, so a file from before this version still reads, prices and renders as it did.

## Stored fields

| Field | Default | Limit |
| --- | --- | --- |
| `status` | `active` | `active` or `draft` |
| `handle` | from the name, made unique | 80 characters |
| `handleHistory` | `[]` | 10 old handles |
| `images` | the legacy `imageUrl`, when that URL is safe | 20 |
| `categoryIds` | the legacy `categoryId`, when set | 20 |
| `collectionIds` | `[]` | 50 |
| `tags` | `[]` | 30, each 40 characters, stored lowercase |
| `relatedIds`, `upsellIds`, `crossSellIds` | `[]` | 20 each; ids that are not products are dropped on read |
| `custom` | `{}` | 30 keys; not included in the public payload |
| `availability` | `in_stock` | `in_stock`, `preorder` or `coming_soon` |
| `availableFrom` | `''` | `YYYY-MM-DD` or empty |
| `seo` | empty title, description, image; `noindex` false | title 70, description 320 |
| `priceLabel` | `''` | 200 characters of plain text |
| `plan` | `null` | interval `month`, `year` or empty; up to 30 feature lines |
| `modifierGroups` | `[]` | 20 groups, 50 options each |
| `translations` | `{}` | 10 languages (`en`, `nb-NO`, …) |

`imageUrl` stays equal to the first image. `categoryId` stays equal to the first category. A save that sends only `imageUrl` or only `categoryId` updates that first value and leaves the rest of the list.

`custom` is stored until a field schema exists. It is not returned by the public catalog.

## Description

The description is cleaned on every save (the admin, a CSV import, a first-boot seed and the startup migration) and again when a public payload is built.

- Text is plain, and stored as typed, unless it contains a known HTML element (`<p>`, `<div>`, `<img>`, …), a comment or doctype (`<!`), or a tag-like token that has an attribute value (`<x onclick=…>`). `Størrelse <M> passer` and `Pris <ca 100,->` are plain.
- Markup is reduced to the shared allow-list (the same cleaner posts use). Scripts, event handlers and `javascript:` URLs are dropped.
- A description image is kept only when its address is `http:` or `https:`, or a root-relative path that starts with one `/` (not `//`). `src="x"`, `images/a.jpg` and `//evil.test/a.jpg` are dropped.
- Plain text is stored unchanged, including characters such as `&` and `<`.
- The public payload adds `descriptionHtml`: safe markup, or the plain text escaped and split into paragraphs. A page inserts that HTML as it is and does not wrap it in another paragraph. When the slot element is itself a paragraph, a heading or a span, the browser runtime and the server fill drop the paragraph tags and separate paragraphs with two line breaks, so there is no `<p>` inside a `<p>`.
- The shop's own product page (`/api/cms/shop/product/:id`) shows a description with markup as that cleaned markup, and plain text exactly as before. Structured data (JSON-LD) carries the description as text.

## Handles

The handle is a lowercase slug of the name (`Bløtkake & Ost` becomes `blotkake-ost`). A handle made from the name, when that slug is already used, gets `-2`, then `-3`. Another product's id counts as a used handle, so a handle cannot hide that product. Renaming a product does not change its handle. Changing the handle keeps the previous one in `handleHistory` (the ten newest). An empty slug is rejected. An explicit handle that another product already uses, on create or on update, is rejected with `409` and `{ code: 'handle-taken', suggestion }`.

`GET /api/cms/products/:id/handle-check?handle=` (admin) answers `{ handle, available, suggestion }`.

## Status and availability

New products are `active` unless the save says `draft`. The public catalog and `GET /api/cms/products/:handle` return only `active` products. The shop's own product page, checkout and time slots answer `404` for a draft, the same as for an unknown id, and a draft cannot be added to the cart. A draft is not buyable.

`preorder` can be bought. `coming_soon` cannot. `availableFrom` is the date shown with a preorder.

## Price label and plans

A tier whose price was display text is stored as a number, the original text in `priceLabel`, and a plan whose call to action is contact. The number is the first amount with a money mark (`1499,-`, `349 kr`, `fra 3 500`, `990,-/mnd`), otherwise the first number that is not a count or a duration (`12 mnd` or `60 min` in front of the price), otherwise the first number. `1499,-/mnd` becomes price `1499`, label `1499,-/mnd`, interval `month`. `12 mnd binding – 399,-/mnd` becomes `399`. Text with no number becomes price `0` and an empty interval. Product pages and listing cards show `priceLabel` whenever it is set (in the browser runtime and when the server fills the page), so the visitor still reads the original text. A contact plan has no purchasable price: it cannot be put in the cart, and the shop's own product page keeps asking the visitor to get in touch. A save that changes the price without sending a label (the current admin form or the site editor) clears the label, so the new price shows.

## Startup migration

`2.3.0-products-v2` runs once, at startup, after the usual backup of the site's JSON. It gives every product a handle, marks existing rows `active`, cleans descriptions, and converts tier display prices as above. Running it again changes nothing. The heartbeat lists it with the other migrations (`migrations.items`, status `ok`, and the backup id).

## Public endpoints

`GET /api/cms/catalog` with no query is the same shape as before: `catalogType`, `name`, `checkout`, `categories`, `products`. Only active products are included. A query value that is not a plain string is ignored: a nested value such as `q[toString]` counts as absent, and a repeated value uses only its first string (`q[]=boxer&q[]=x` searches for `boxer`).

With any of `category`, `collection`, `tag`, `q`, `sort`, `page` or `limit`, the same shape also has `page`, `limit`, `total`, `pages` and `facets`. `sort` is `manual` (the default), `price-asc`, `price-desc`, `newest` or `best`. `limit` is 1–100, default 24. A sale price is the price used for sorting. Products with no positive price sort last. `facets.categories` and `facets.tags` count products matching every filter except that facet's own, so a visitor can switch category.

```
GET /api/cms/catalog?q=boxer&sort=price-asc&page=1&limit=12
```

`GET /api/cms/products/:handleOrId` returns the public product plus `buyable` and `rating` (`{ average, count }` from approved reviews, or `null`). The value may be the handle, the id, or an old handle. A draft or an unknown product is `404`.

Saving changes to a product in the admin (`PUT /api/cms/products/:id`) emits `product.updated` with `{ productId, handle, status, changed }`, where `changed` lists the fields whose value changed. Creating a product does not.

## Collections

`GET /api/cms/collections` returns `{ collections }` with `id`, `handle`, `title`, `kind` and `sortOrder` for each collection. `GET /api/cms/collections/:handle` returns those fields plus `products`, the public products in the collection. A missing handle is 404. Writing is signed in: `POST /api/cms/collections`, `PUT /api/cms/collections/:id`, `DELETE /api/cms/collections/:id`. `GET /api/cms/collections/admin/list` returns the full rows, including product ids and rules.
