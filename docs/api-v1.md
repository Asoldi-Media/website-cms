# API for other systems

A site owner can issue keys so a cash register or a stock system can read the catalogue, change stock,
and read paid orders and customers. The feature is `integrations.apiKeys`. While it is not effective,
every route below answers the same way as any other feature that is off: a call that sends
`Authorization: Bearer …` gets `403` `{ "code": "feature_off", "key": "integrations.apiKeys" }`, and a
call without that header gets `404` `{ "code": "feature_off" }`.

The routes are also listed in [cms-contract.md](cms-contract.md#keys-for-other-systems).

## Authentication

Send the key in the header:

```http
Authorization: Bearer cmsk_<id>_<secret>
```

The key is shown once, when the owner creates it. It is never accepted in the query string. A query
parameter named `key`, `api_key`, `access_token` or `token`, or any query value that contains `cmsk_`,
is refused with `401` even when the header is valid. These routes do not use cookies.

A missing, malformed, wrong-length or unknown key, and a revoked key, all get `401`. Revoking takes
effect on the next request. A wrong length does not throw.

Each key allows a subset of these scopes:

| Scope | Allows |
|---|---|
| `products:read` | `GET /api/cms/v1/products` |
| `products:stock` | `PATCH /api/cms/v1/products/:id/stock` |
| `orders:read` | `GET /api/cms/v1/orders` |
| `customers:read` | `GET /api/cms/v1/customers` |

A key without the scope gets `403`.

## Errors

Failures are JSON: `{ "error": { "code", "message" } }`. The body never contains the key.

| Status | code | When |
|---|---|---|
| 400 | `bad_request` | A bad page query, or a stock body that is not a whole number, names both `qty` and `delta`, or would set stock below zero |
| 401 | `unauthorized` | The key is missing, malformed, revoked, or was sent in the query string |
| 403 | `forbidden` | The key does not have the scope |
| 404 | `not_found` | The product or the admin key id does not exist |
| 429 | `rate_limited` | The key has made more than 120 requests in the last minute |

`429` also sends `Retry-After` (seconds until the oldest request in that minute falls out of the window).
The limit is per key, on a rolling minute. The 121st request in that minute is refused. Once the window
has passed, the next request is counted again.

## Pages

`GET /api/cms/v1/products`, `GET /api/cms/v1/orders` and `GET /api/cms/v1/customers` share one page shape.

| Query | Meaning |
|---|---|
| `updated_since` | Optional ISO time. Rows whose `updatedAt` is earlier are left out. A row at that exact time is included. |
| `limit` | Optional, from 1 to 100. Default 50. |
| `cursor` | Optional. The `nextCursor` from the previous page. |

Rows are ordered by `updatedAt`, then by `id`. Two rows with the same `updatedAt` stay in `id` order on
every page, and a row is not skipped or repeated when the next page is read.

The body is `{ "items": [ … ], "nextCursor": "<cursor or null>" }`.

## Products

`GET /api/cms/v1/products` needs `products:read`. Each item has `id`, `name`, `handle`, `status`,
`updatedAt`, `sku`, `kind` and `variants`. A variant has `id`, `sku`, `label`, `price` and `stock`
(a number, or `null` when that variant has no stock count). Private files and the price history are
not included.

## Stock

`PATCH /api/cms/v1/products/:id/stock` needs `products:stock`. The body is `{ "variantId": "…", "qty": 4 }`
or `{ "variantId": "…", "delta": -1 }`. Send one of `qty` and `delta`, not both. `variantId` can be
omitted when the product has a single variant.

`qty` and `delta` must be whole numbers. The resulting count must be zero or higher. A result below
zero is refused and the stored count is left as it was. The change uses the same stock path as an
admin edit, so a change emits `stock.changed`, and `stock.low` when the count crosses the product's
low-stock line (or the shop default).

The response is `{ "productId", "variantId", "stock" }` with the new count.

## Orders

`GET /api/cms/v1/orders` needs `orders:read`. Only orders whose payment status is `paid` are returned,
with the same pages as products. An item has `id`, `number`, `status`, `paymentStatus`, `currency`,
`totalMinor`, `customerEmail`, `customerName`, `purchasedAt`, `createdAt`, `updatedAt` and `lines`
(`productId`, `variantId`, `name`, `sku`, `quantity`, `lineTotalMinor`). Card data, payment references
and provider customer ids are not included.

## Customers

`GET /api/cms/v1/customers` needs `customers:read`. An item has `id`, `email`, `name`, `orderCount`,
`consent` and `updatedAt`. `consent` is the contact's status from the e-mail state
(`eligible`, `pending_doi`, `unverified`, `suppressed` or `none`). No other customer fields are returned.

Each call appends exactly one row to `cms/private/api-access-log.jsonl`:

```json
{ "keyId": "<id>", "at": "<ISO time>", "count": 2, "ipHash": "<sha256 of the client address plus the site salt>" }
```

`count` is how many customer rows this response contains. The client address is not stored. Rows are
kept 400 days and removed when the scheduler runs. The same file is in the personal-data registry
([personal-data.md](personal-data.md)); an export for an address is empty, because the log has no address.

The owner reads the newest rows with `GET /api/cms/admin/api-keys/access-log`.

## Owner routes

Only the site owner can use these. Another rank gets `403`.

| Method | Path | Body |
|---|---|---|
| GET | `/api/cms/admin/api-keys` | `{ "keys": [ { "id", "label", "scopes", "createdAt", "lastUsedAt", "revokedAt" } ] }` |
| POST | `/api/cms/admin/api-keys` | `{ "label", "scopes": ["products:read"] }` → `201` and the same fields plus `key`, once |
| DELETE | `/api/cms/admin/api-keys/:id` | Sets `revokedAt`. Unknown id is `404`. |
| GET | `/api/cms/admin/api-keys/access-log` | `{ "rows": [ { "keyId", "at", "count", "ipHash" } ] }` |

The list and the log never include the secret or its hash.
