# Orders, the shop mode and the seed's settings

How the shop's orders are read as one list, how a shop is opened and closed, and what the site seed
contributes when the hub has not. Settings spec basics are in [platform.md](platform.md).

## One order shape

Three kinds of order live in `cms/orders.json`:

| `source` | What it is | Number |
|---|---|---|
| `web` | A checkout in the shop (lines, payment, documents). | The shop's gap-free series (`1001`, or `TEST-1` in test mode). |
| `manual` | A sale the owner logged by hand in the admin (`POST /orders`): a product name and an amount. | `M-1`, `M-2`, ... its own gap-free series. A manual test order takes the next `TEST-` number. |
| `import` | A historic order from before the shop ran here (see below). Read-only. | `H-1`, `H-2`, ... its own series. |

A checkout order also stores `preset`: `service` when every line is a booking, otherwise `normal`. Menu ordering may set `orderType` to `pickup`, `delivery` or `dineIn`. Any other value is dropped when the order is normalised. The order list filter `orderType` matches that field.

`toUnifiedOrder()` (`server/orders.js`) reads any of them in the shop shape without changing the stored
row: a manual order gets `totalMinor` from its amount, one line, `source: 'manual'`, its number, and
counts as paid unless it is cancelled. Its VAT is the `taxLines` it carries, else the standard rate of
its country applied to the amount as a gross price.

The server owns `number`, `source`, `importKey` and `externalId`. A body that names them is ignored, and
an order keeps its number once it has one.

**Migration `2.3.0-orders-manual-numbers`** gives the manual orders of a site that existed before its
M-number in the order they were made (test orders and orders that already have a number are left
alone), marks them `source: 'manual'` and moves the counter. It is idempotent and runs after the
backup the migration runner takes first.

## Reports, stats and the VAT report

`/orders/stats` and `/shop/admin/reports` read the same unified orders through the same
`salesReport()`, so for one range they give the same count and revenue.
`/orders/stats` keeps `count`, `revenue` (major units) and `average`, and adds `revenueMinor` and `bySource`.
`salesReport()` adds `bySource` next to `byProvider`. Test orders are left out of both.
`/orders/stats` is the figure the admin's dashboard reads.

The VAT report (`/shop/admin/reports/vat`):

- never includes orders of the historic import;
- includes manual orders unless the shop setting `vatReport.includeManual` is false (on by default; the
  answer says `includesManual` and counts what each exclusion left out in `excluded`);
- needs a rate on a manual order: see the VAT rule above. A shop that does not want the derived rate
  in its VAT report turns the setting off.

The accountant's CSV (`/shop/admin/reports/orders.csv`) gets a `Kilde` column when it holds manual or
imported orders.

## The order list, bulk actions and print sheets

`GET /shop/admin/orders?tab=all|unfulfilled|unpaid&status=&payment=&fulfillment=&provider=&source=&orderType=&q=&from=&to=&test=0|1&page=&limit=50`
returns `{ rows, total, counts: { all, unfulfilled, unpaid } }`. The counts follow every filter except
the tab, status, payment and fulfillment ones, so each tab shows what it would list. Abandoned checkouts
are not orders and are not in the list.

`POST /shop/admin/orders/bulk { ids, action, carrier?, notify?, kind? }` (staff) answers
`{ action, results: [{ id, ok, error?, status? }], succeeded, failed }`, one result per id, in order. At most
200 ids; a failing id never stops the others. Actions: `ship` (a shipment with the carrier, the buyer is
notified unless `notify` is false; an order already sent is refused), `cancel` (the same rules as the single
cancel: a paid order is refused with the reason), `label` (notes on the order that a label was made),
`print` (adds `printUrl` for the sheet) and `export` (adds `csv` of the chosen orders).

`GET /shop/admin/orders/print?ids=a,b&kind=packing|picking` returns a printable page with print CSS: a
packing slip per order, or one picking list that adds up the same item over the orders. Every value is
escaped; the page has no script and is served with a locked-down content security policy.

An imported order is read-only: edit, ship, refund, resend, cancel, note and label answer 409. A numbered order keeps its test flag: a `PUT` cannot turn it into (or out of) a test order, so the number series stays gap-free.

## Historic orders import

`POST /shop/admin/orders/import` (owner) takes CSV (`text/csv`, 5 MB) or JSON (`[...]`, `{ orders: [...] }`
or `{ csv }`, 2 MB: the limit of the site's JSON parser; send larger lists as CSV), at most 5000 rows, `?dryRun=1` to see the result without writing. Column names are matched in
Norwegian and English: order id (`Ordrenummer`, `id`), date (`Dato`), name (`Kunde`), e-mail (`E-post`),
phone, total (`Totalt`, in kroner), currency, items (`Varer`) or `lines: [{ name, quantity, total }]`,
address, postal, city, country.

Dates are read day first when written `02.01.2025` or `2.1.2025` (with an optional time) and as ISO (`2025-01-02`). Other
all-numeric forms such as `03/04/2025` are refused as ambiguous. Totals may use `1 234,50`, `1.234,50`, `1234.50` or
`1,234.50`. The whole import runs as one pass over the orders and one over the customer list.

- Each row becomes a read-only order with its own date, `H-` number, and `source: 'import'`. It is
  counted as a sale, never in the VAT report, and never uses a real order number.
- The buyer's customer row is made or linked (order count, total spent, first and last order date) with
  `sources: ['import']` and no consent. An imported order never replaces the name, phone or address a
  customer already has.
- Nothing is emitted: no order or customer event reaches the automations.
- A re-run imports nothing twice: the key is the order id, or date, buyer, total and items.
- The answer: `{ dryRun, imported, duplicates, invalid: [{ row, message }], totalMinor, customersCreated, customersLinked }`.

A customer's `customerOrderIndex` in `order.paid` counts imported orders too: the first web order of a
buyer with three imported orders is their fourth.

## The shop mode

`sell` (orders are taken), `display` (products shown, nothing bought), `closed` (not open yet) or `none`.
It lives in `cms/shop-mode.json`, which older CMS versions never read or write, so a rollback followed by an
admin save cannot reset it. The mode that applies:

1. the file;
2. the `shop.mode` section an earlier version kept in `site-settings.json`;
3. `sell` for a version 1 seed or a site without a seed setup (today's behaviour);
4. `closed` for a version 2 seed whose setup is an e-commerce plan and names no mode;
5. `sell`.

The settings applier writes the file when a `shop.mode` section arrives. `GET /shop/admin/mode` shows
`{ mode, source, canSell, modes }`; `PUT /shop/admin/mode { mode }` (owner) changes it and stamps the section
as edited. Anything but `sell` answers `POST /cart/add` and `POST /checkout` with 409
(`{ code: 'shop-closed' | 'shop-display' | 'shop-none', mode, message }` for JSON, a short page otherwise).
Health reports the mode from the file. Other modules read it from `router.cms.shopMode` (`mode()` or `resolve()`).

## What the seed contributes

`specFromSeed(seed, { held })` (`server/setup-source.js`) is the spec the seed's `setup` block holds. It is
applied at first boot like any spec (the higher revision wins), and its sections that no spec decided yet
are applied through `applyUnheld()` after each hub spec too. Without a hub answer and without a saved one
(`hubUrl ''`, or a first boot with the hub down) the config takes its feature flags from
`setup.features.legacy` (or `setup.legacyFeatures`) and its catalog type from `setup.catalogType`.

A site without `setup` keeps today's defaults.

## Health and test orders

`health.shop.testOrders` follows the orders file, so a promotion that cleared the test orders shows `0`
at once instead of after the next hub check.

## Source order (which value wins)

| Question | Order, first match wins |
|---|---|
| The site's feature flags | the hub's answer (cached 60 seconds) -> the last good answer saved on disk -> the seed's `setup.legacyFeatures` / `setup.features.legacy` with its `catalogType` -> the built-in defaults |
| A settings section | a spec of a higher revision (the hub's `pendingSettings` or the seed's `setup`) -> for a section no spec decided: the seed's copy. A section the owner changed (edit time, or a value that differs from the hash the last spec left) is kept unless the spec forces it |
| The order of sections inside one spec | the order the spec lists them; each is validated and applied alone, so an invalid section never stops the rest |
| Settings sections and the hash rule | A section counts as edited when its edit time is newer or when its current value no longer hashes to the `appliedHash` a spec left. The hash covers the whole value the section's reader returns, so a CMS release that adds a default key to a shop section has to re-stamp the ledger in a migration, or every applied section reads as edited |
| The shop mode | `cms/shop-mode.json` -> a `shop.mode` section kept in `site-settings.json` -> `sell` for a seed of version 1 or without setup -> `closed` for a version 2 shop plan without a mode -> `sell` |
| A customer's name, phone and address | the owner's edit and the newest order; a historic import fills only what is empty |
