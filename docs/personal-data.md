# Personal data

What a client site stores about people, how long, and how an export or an erase reaches it. The
client shop is the controller; Asoldi is the processor (the data processing agreement and its list
of subprocessors are in the hub, see [email-gdpr.md](email-gdpr.md)). This page is also the source
for the site's privacy page.

## The registry

`server/privacy/registry.js` is the one implementation of a person's export and erase. Every store
that holds personal data registers `{ id, owner, path, fields, retention: { days, action },
export(email), erase(email), retentionCandidates?(now), applyRetention?(now) }`; `server/privacy/stores.js` registers the
built-in ones, the email engine's store comes with the engine, the Conversions API pending file
and send log register from `server/integrations/meta-capi.js`, and webhook delivery snapshots
register from `server/integrations/webhooks.js`. A test
(`test/privacy-erase.test.js`) runs every flow that stores an address, erases it, and then scans
every JSON and JSON-lines file of the data folder: a new store file that holds an address and is not
registered fails it.

| Route (owner) | Body | Answer |
|---|---|---|
| `GET /api/cms/admin/privacy/stores` | | every registered store with its fields and retention |
| `POST /api/cms/admin/privacy/export` | `{ email, reason? }` | one JSON with a section per store |
| `POST /api/cms/admin/privacy/erase` | `{ email, confirm, reason? }` | `confirm` must repeat the address; `{ ok, email: <hash>, results, failed }` |
| `GET /api/cms/admin/privacy/retention` | | `{ mode, report }`: the retention mode and the last report (counts per store) |
| `GET /api/cms/admin/privacy/access-log` | | the API's reads of customer data, newest first (hashes only) |

- An Asoldi support session must give a `reason` (400 without one); it is written to the
  personal-data audit log and the sign-in audit log.
- Every export and erase appends a row to `cms/private/state/privacy-audit.jsonl` with a SHA-256
  hash of the address, never the address. The reason is stored without the address: where it names
  the address, both audit logs hold `[e-post]` in its place.
- An erase keeps going when one store fails and lists it in `failed` (answer 207); what the store
  did before it failed stays in its result. Repeating the erase is safe. The `email` store fails
  when the hub may hold the address (the site has had an email block or a key) and does not confirm
  its erase: an error answer, no answer, or no key on this site.
- Addresses match only as whole addresses, ignoring case: an erase or export of an@example.no finds
  "An@Example.no", "<an@example.no>", "mailto:an@example.no", "?email=an@example.no",
  "kunde/an@example.no" and "{an@example.no}", never jan@example.no, j.an@example.no,
  x+an@example.no, o'an@example.no or an@example.no.example (`server/privacy/match.js`). The same
  rule decides which outbox mail goes. An apostrophe may stand in the local part of an address
  (o'neil@example.com), so such an address can be exported and erased and gets a customer row.

## Inventory and retention

| Store | Personal data | Retention | Erase |
|---|---|---|---|
| `leads` (`cms/leads.json`) | e-mail, name, phone, message, consent and terms evidence | two years after the last activity; a live subscriber (an eligible contact) is kept | delete the rows |
| `submissions` (`cms/submissions.json`, form inbox) | form answers | two years after they came in | delete the rows that mention the address |
| `customers` (`cms/shop/customers.json`) | e-mail, name, phone, address, order totals, tags, note, marketing consent, the email engine's state | while the orders are kept; a sign-up that never confirmed (no order, no opt-out) 30 days after its last confirmation mail; a contact with no order left, no eligible consent and no opt-out two years after its last change | delete the row |
| `orders` (`cms/orders.json`) | buyer name, e-mail, phone, address, order lines | the bookkeeping period | keep the row for bookkeeping, remove the address, mark `gdprErasedAt` |
| `checkouts` (`cms/checkouts.json`) | e-mail, name, cart, reminder consent | finished checkouts 90 days after they started (the daily `privacy.retention` job) | delete the rows |
| `shop` (`cms/shop/*.json`) | bookings, subscriptions, gift cards, reviews, discount use, sign-in links, sessions, downloads, stock holds, the shop audit log (the withdrawal form's row keeps a salted hash of the client address, never the address) | paid items for bookkeeping | sign-in links, sessions, downloads and holds are deleted; bookings, subscriptions, gift cards and reviews keep what bookkeeping needs without the address, name or phone; discount use counts move to a hashed key; the audit rows lose the address and the client address hash |
| `email` (`cms/email/*`) | opt-out rows, mail steps, cart-recovery intents (the address while the sequence runs; a hash only when there was no consent, and those rows are deleted after 30 days), the local outbox; the hub's copy (message log, opt-out record, the mail provider) | step rows 90 days after they close; rows without consent 30 days (an emptied cart keeps the address up to 30 days, then a hash for 30 more); opt-outs while the site exists | the opt-out moves to a hashed key (it still blocks sends), step rows and outbox mail go, the hub is asked to erase its copy |
| `test-archive` (`cms/private/test-archive-*.json`) | what a promotion to production cleared: the test orders and the bookings, customers, leads and form answers they or staging made | 30 days after it was made (the daily `privacy.retention` job) | the rows that name the address are removed |
| `events` (`cms/private/state/events.jsonl`) | addresses in checkout, customer, lead and review events | 14 days | the address is blanked at once |
| `backups` (`cms/backups/*`) | copies of the stores | at most 30 days and 10 sets | reached when the backup expires |
| `customer-access` (`cms/private/state/customer-access.jsonl`) | hashes of the addresses and the customer ids read through the API, the key id, a salted hash of the client address | 400 days | kept (it holds no address); the export lists the rows of the address's hash |
| `api-access-log` (`cms/private/secrets/api-access-log.jsonl`) | the key id, when, how many rows were returned, a salted hash of the client address | 400 days, and at most 50,000 rows (the daily privacy job and the scheduler) | nothing to erase; an export is empty |
| `analytics-events` (`cms/analytics-events/*.jsonl`) | daily visitor and session keys (made on the server, new every day), device class, page path with its query string, link target, referrer, host | 26 months after the day of the visit, whole day files (the daily `privacy.retention` job) | the address is replaced in the rows that hold it, as written or percent-encoded in a page address (`an%40example.no`, also encoded twice), judged as a whole address after decoding |
| `capi-pending` (`cms/private/capi-pending.json`) | client address, browser and Meta browser and click ids, held only until a purchase is reported and only when the cookie banner granted marketing | 7 days, and at most 500 rows (the module deletes them on every write and when the daily job counts them, in either retention mode) | delete the rows |
| `capi-log` (`cms/private/capi-log.json`) | event id and the checkout ref of a reported purchase. No access key, no e-mail address and no hash of one, no raw address | 30 days, the last 200 rows (the daily `privacy.retention` job) | delete the rows |
| `webhook-deliveries` (`cms/private/secrets/webhook-deliveries.jsonl`) | e-mail addresses in the first snapshot of a delivery. Later attempts store a hash of the body, not the snapshot | 30 days and at most 20,000 rows | the address is blanked in the snapshot |
| `blog-queue-tombstones` (`cms/blog-queue-tombstones.json`) | none (a queue item id, its content hash, when it was pulled, a fingerprint of the post, and a refused hash when a later delivery was blocked) | 365 days after the pull | nothing to erase; an export is empty |

Not personal data: the feature block log keeps routes and keys, and settings hold the business's
own contact details. The visit tracker keeps no cookie and no stable id. Its rows are in the
inventory above, because a page address can carry what a visitor typed.

A purchase is reported to Meta only when the cookie banner's marketing choice, copied onto the
checkout as `consentSnapshot` at the moment checkout started, granted marketing. That copy decides.
Withdrawing the choice later does not stop a purchase that was already allowed, and granting it
later does not send a purchase that was refused. The e-mail checkbox is a different consent and is
never read for this.

## Retention

The `privacy.retention` job (daily at 04:10 Oslo time, under the scheduler's lock) asks each store for
the rows past its keep time (`retentionCandidates(now)`; the rules are in the table above). What it
does with them depends on the site's setting `privacy.retention.mode` (`cms/privacy-settings.json`,
set through the `privacy` section of the settings spec):

- `report` (the default, on every site after the update): it counts the candidates per store and
  removes nothing, except the Conversions API pending file. That file holds a raw client address, so
  the module deletes rows older than 7 days when the job counts them and on every write, whichever
  mode the site is in, and the report counts those deleted rows under `removed` as well as
  `candidates`. The report is saved in `cms/private/state/privacy-retention.json`, shown to the
  owner (`GET /api/cms/admin/privacy/retention`) and sent in the heartbeat as `privacyRetention:
  { mode, at, candidates: { store: n }, removed: { store: n }, firstDeletion }` (counts only, never an
  address).
- `delete`: before the site's first deletion it makes a backup set (`before-retention`, in
  `cms/backups`; when the backup fails nothing is removed and the report says `backup_failed`), then
  each store removes exactly its candidates, and one audit row per store goes to
  `privacy-audit.jsonl`: `{ action: 'retention', store, removed, emails: [<sha256 tombstones>],
  backupId }`.

For `analytics-events` the report counts day files. A pinned `before-retention` backup set holding
the expired day files is made before the first time day files are removed on a site, also when the
site has deleted from other stores before (the report records it under `storeFirstDeletion`). Later
runs remove the day files that expire after that without a new copy.

A business's records are removed on its behalf only after it has seen its report: a site is switched
to `delete` on its own, through the settings spec.

## The customer record

`server/shop/customers.js`: one row per buyer or contact, keyed by the trimmed lower-case address.

- An order adds itself to its customer (`orderIds`, `orderCount`, `totalSpentMinor`, first and last
  order time); `customer.created` is emitted once per new row.
- Every change runs under a short lock shared by every process of the site. When the lock cannot be
  had within 3 seconds nothing is written: the admin answers 503 `busy`, and an order that could
  not update its customer row is saved all the same (a warning names the order).
- Marketing consent is owned here: `consent.marketing = { status: 'granted' | 'withdrawn', at,
  source, text, textHash }`, with the server's time and the exact text the person saw.
- `patchEmail(email, patch)` is the email engine's hook: it merges into the row's `emailState`
  (`email` stays the address).
- Admin: `GET /api/cms/shop/admin/customers?filter=buyers|repeat|lapsed90|tag:<tag>|spent-gt:<kr>&q=&page=&pageSize=`
  (an array, with `X-Total-Count`; every matching row without `page`/`pageSize`, at most 500 per
  page with them), `GET …/customers/:id`, `PUT …/customers/:id { tags, note }`, and for the owner
  `GET …/customers/export.csv?filter=&sep=semicolon` (every matching customer; UTF-8 with a byte
  order mark; a cell that starts like a formula is quoted).
- A customer's personal data (`server/privacy/customers-admin.js`):
  `GET …/customers/:id/privacy` (staff) gives the consent summary read from the email state
  (eligibility, the marketing consent, the evidence without hashes, the confirmation, the opt-out,
  the cart reminder choice and the automations sent); `POST …/customers/:id/export` and
  `POST …/customers/:id/erase { confirm }` (owner; Asoldi support must give a `reason`) run the
  registry's export and erase for that customer's address.

## The API access log

Every read of customer rows through `createCustomersApiReader` (`server/privacy/access-log.js`) writes one row per call to `cms/private/state/customer-access.jsonl`: `{ at, via, actor, keyId, count, customerIds,
emailHashes, ipHash }`, also for a call that found nothing. The addresses are kept only as SHA-256
tombstones and the client address as a salted hash. Rows are kept 400 days; the owner reads them with
`GET /api/cms/admin/privacy/access-log`.

`GET /api/cms/v1/customers` and `GET /api/cms/v1/orders` each write one row per call to `cms/private/secrets/api-access-log.jsonl`: `{ keyId, at, count, ipHash }`.
`ipHash` is the site's salted HMAC of the client address (the same hash as the other logs). The address itself is not stored. Rows older than 400
days, and rows past 50,000, are removed when the scheduler runs. The owner reads them with `GET /api/cms/admin/api-keys/access-log`.

## Salted hashes

`server/privacy/ip-hash.js` hashes IP addresses with a salt kept in
`cms/private/secrets/pii-salt` (made on first use, mode 0600): the same address on the same site
gives the same hash, and no other site's hash matches. The withdrawal form (angreskjema) is its first
user: its audit row keeps `ipHash` instead of the client address.
