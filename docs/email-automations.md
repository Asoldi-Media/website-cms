# E-mail automations

The automatic mail a shop sends besides cart reminders: the double opt-in and the welcome after a
sign-up, review requests after an order and win-back mail to customers who have not bought for a
while (`server/email/automations.js`). The engine, the consent rules and the templates they build on
are described in [email.md](email.md); the legal side in [email-gdpr.md](email-gdpr.md).

**Off unless the engine is on.** Nothing here runs on a site whose email engine is off (mode `legacy`
or `unknown`): no row, no file, no mail, and the routes below answer 404 `{ code: 'disabled' }`.
Each automation also needs its feature switch (`email.automations.welcome`, `.reviewRequest`,
`.winback`; a site that existed before 2.3.0 starts with welcome and win-back off) and its own
setting in the email settings.

## How a mail is sent

Every automatic mail is a step row in `cms/email/intents.json` that the step executor sends on the
next tick (every 5 minutes, or on the hub's wake), under the email lease, with `ref` = the row id and
step 0, so the hub never delivers it twice. The ids are fixed: one welcome row per contact, one review
request row per order and one win-back row per contact and day, so a second trigger adds nothing.

Right before each send the row is checked again, and closed (`stopped`) when any check fails:
the automation is switched off (`disabled`), the contact is gone (`no_contact`), the contact or the
hub's record holds an opt-out (`unsubscribed`), the consent does not allow it (`no_consent`), it was
sent already (`already_sent`), or a check of its own fails (below). A mail that cannot be built (no
site address yet, or the sender block is missing so the quality check fails) pauses the row, and the
next tick tries again. Every send carries the consent it rests on (`basis` and `grade`) and the
sender block, which the hub checks again.

Consent: the welcome needs an `eligible` contact (a confirmed sign-up, or the marketing box at a paid
checkout). Review requests and win-back need an `eligible` contact, or, only when the owner chose
`consent.mode = "softOptIn"`, a buyer who was shown the notice at checkout and did not say no
(`basis: 'soft-opt-in'`). An `unverified` consent never gets any of them.

After a send the contact's `emailState.automations` records it: `welcomeSentAt`, `winbackSentAt` and
`reviewRequestedOrderIds` (the last 50). These are the single-send guards; they stay when the row
itself is removed by retention.

## Double opt-in

A sign-up through a bound newsletter form, a form with a marketing box or `POST /leads` makes the
contact `pending_doi` and sends one `double-opt-in` mail (see [email.md](email.md)). Its link
`GET /api/cms/email/confirm?token=…` only shows a page in the shop's own look with the button
"Bekreft påmeldingen"; a page view changes nothing, so mail scanners cannot confirm. The `POST` from
the button confirms. The link works for 7 days.

Sign-up limits (all in `signup` of the email settings): a submission faster than `minFillSeconds`
after the page was shown, or with an altered render time, is accepted and sends no mail; one
confirmation mail per address per `cooldownDays` and at most `maxUnconfirmedSends`; more than
`alertPerDay` sign-ups in a day send the owner one notice, and above `pauseAbovePerDay` the
confirmation mail pauses until the owner resumes it (`POST /api/cms/email/signups/resume`).
Confirmation and welcome mail are their own class at the hub (at most 10 per site per day on the free
plan), so a flood of bot sign-ups never uses the capacity cart reminders need.

## Welcome

When a contact becomes `eligible` through a confirmed sign-up, one `welcome` row is due at once. A
form with a consent box while `consent.doubleOptIn` is off makes the contact eligible at once; its
welcome is due 5 minutes later. No other change (a checkout box, an import, a resubscribe) starts a
welcome. A contact gets at most one welcome from a site, ever. Optional single-use code: see Discounts.

## Review requests

On `review.request_due { orderId, productIds }` (emitted by the reviews feature when a request is
due) one `review-request` row is made for the order's address, due at once. Before sending:

- the order must still exist and be neither refunded (`refunded`) nor cancelled (`cancelled`);
- up to 3 of the order's products (those in `productIds`, or all lines when the event names none)
  that exist and have reviews turned on each get a block with their name, their picture when it is an
  https image the hub allows, and five rating links (1 to 5 stars) to the review form (a token link of
  the reviews feature when it offers one, else the product page with `?rating=n`);
- with no such product and no Google review link the row stops (`nothing_to_review`).

The Google button appears in every review request whenever `reviewRequest.googleReviewUrl` is set,
whatever the products, and nothing reads a rating to decide it: showing it only to happy buyers would
be review gating, which Google's rules and the consumer protection rules forbid. The link must be an
https link on `search.google.com/local/writereview` or `g.page/r/…`. The hub only delivers mail whose
links it allows, so the Google host needs a link rule in the hub's email settings.

## Win-back

A daily job at 10:00 Oslo time (only registered once win-back is switched on) picks customers whose
last order is at least `afterDays` (default 90) days old, that pass the consent rule, have no opt-out,
had no win-back in the last `repeatAfterDays` (default 180) and are not in an open cart reminder. The
oldest last order goes first, at most `maxPerDay` (default 20) a day. The mail can use
`{{lastOrderDate}}` (dd.mm.yyyy) and `{{lastProductName}}`.

## Discounts

`welcome.discount` and `winback.discount` (`{ type: 'percent' | 'amount' | 'free_shipping', value,
validDays, minSubtotal? }`, null for none) give each row one single-use code (`W` and 8 characters;
one use, one use per address, valid `validDays`, combines with nothing). A retry reuses the code.

## Settings and routes

| Route | Who | |
|---|---|---|
| `GET /api/cms/email/automations/:key` | owner | `welcome`, `winback` or `reviewRequest`: `{ key, settings, counts: { open, sent, stopped, paused } }` |
| `PUT /api/cms/email/automations/:key` | owner | welcome `{ enabled, discount }`; winback `{ enabled, afterDays, maxPerDay, repeatAfterDays, discount }`; reviewRequest `{ enabled, googleReviewUrl }`. Other fields 400 `unknown_fields`, a wrong type 400 `bad_value`, a link that is not a Google review link 400 `bad_google_review_url`. A change is stamped as the owner's, so a later settings spec leaves it alone |
| `GET /api/cms/email/privacy-notice?lang=nb\|en` | public | the privacy notice for the privacy page ([email-gdpr.md](email-gdpr.md)) |

The new settings fields (`winback.maxPerDay`, `winback.repeatAfterDays`, `winback.discount`,
`reviewRequest.googleReviewUrl`) are stored only once set, so a site that never uses them keeps the
same settings file and the same answers.

## Admin screens

`#/marketing/automations` (Automatiseringer) is the owner's screen for the three automations and the
abandoned-cart sequence. Each card has an on/off switch (held when its feature is off or not in the
plan), a link to the template editor (`#/marketing/email/templates`) and, while the engine is on, a
test send (`POST /api/cms/email/test-send`). The sequence is one to three steps. A delay is entered
as minutes, hours or days and stored as `delayMinutes` (30 minutes to 30 days). The screen refuses a
step that does not wait longer than the one before it, which is the same rule as `PUT
/api/cms/email/settings` (`400` `invalid_steps`). Saving writes `recovery.enabled` and
`recovery.steps`. Staff can open the page and are told that only the owner can change it.

`#/orders/abandoned` (Forlatte kasser) reads `GET /api/cms/email/status`. While the engine is on
(`engine`, `local` or `paused`) it shows the recovery figures from `GET /api/cms/email/reports`
(abandoned, contactable, contacted, recovered, recovered amount, rate) and the carts from `GET
/api/cms/email/recovery/intents`. A paused engine shows why. A cart whose address may still be mailed
can copy its recovery link (`recoverUrl` on that row, for the latest sent step). A masked address has
no contact action. While the engine is off (`legacy` or `unknown`) the page keeps the old checkout
list, shows that the engine is off, and offers no new actions. The sequence itself is edited from
Automatiseringer.

## Back in stock

When a product someone asked to be told about can be bought again, one mail goes out for that waitlist row. The mail names the product and links to its page. It carries an unsubscribe link and a `List-Unsubscribe` header. Following the link and confirming removes that one row. A second visit removes nothing. An address that was erased, or that already got a mail that UTC day, gets nothing that day. The mail is not sent while the engine is off or the back-in-stock feature is off. A second stock change for the same row does not send a second mail.
