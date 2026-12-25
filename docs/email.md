# Email engine

The CMS decides what mail a site sends and when; the Asoldi hub sends it. The CMS never holds a
mail provider key. The engine lives in `server/email/` and is created once per site by
`createCmsRoutes`. Nothing in it reads a new environment variable on a client host.

| File | What it does |
|---|---|
| `server/email/index.js` | the engine: mode, tick, wake, opt-out mirror, erase, status |
| `server/email/key.js` | the site's emailKey: pull, confirm, rotation, "Koble til e-post på nytt", signature check |
| `server/email/hub.js` | calls to the hub with the emailKey; the local outbox |
| `server/email/lease.js` | the lease with a fencing token shared by every process of the site |
| `server/email/jobs.js` | the tick's step executor, the `email.tick` scheduler job and the daily jobs |
| `server/email/secrets.js` | the engine's own secret and `deriveKey(purpose)` |
| `server/email/settings.js` | `cms/email/settings.json` and the settings spec's `email` section |
| `server/email/routes.js` | the email routes |

## Mode

The mode comes only from good answers of the hub's site config (`GET /api/hub/site-config`, through
the hub config cache). The hub adds an `email` block only for a site whose email it has switched on;
every other site's answer has no such field.

| Mode | When | What happens |
|---|---|---|
| `local` | no hub link (`CMS_HUB_URL` or the site key is missing), or `CMS_LOCAL_OPEN=1` | mail goes to the local outbox `cms/email/outbox/` (JSON plus an HTML copy), listed in the admin |
| `engine` | the block says `enabled`, not `paused`, `provisioned`, and this CMS holds the confirmed key | mail goes to the hub |
| `paused` | the block says `paused` (kill switch, or the hub could not read the site's email state: `hub_unavailable`), the key is not confirmed yet (`not_provisioned`; the CMS pulls it), or no good answer with a block came for 24 hours (`hub_unavailable`) | nothing is sent, nothing is closed; the tick keeps trying |
| `legacy` | the block says `enabled: false` (at once), or two good answers in a row had no block | the site keeps its old behaviour |
| `unknown` | no answer with a block yet | as legacy |

Stickiness: a failed fetch, a timeout or any non-200 answer never changes the mode. The last good
block is kept in `cms/email/meta.json` (`lastGoodEmailConfig` with its time) and used for 24 hours.
A site that has never had a block writes no email file at all; its count of missing blocks stays in
memory.

## The emailKey

The site key is public, so it never authenticates an email call. Each site gets an emailKey (32
random bytes, `ek_<n>`), kept in `cms/private/secrets/email-key.json` (mode 0600, never served,
never logged, never in a heartbeat body). It is fetched by pull (the hub's
`docs/email-credential.md` is the contract):

1. `POST <hub>/api/hub/email/provision-request` with `x-site-key` and the site credential
   (`x-site-credential`, server/hub-credential.js). Without a valid credential the hub answers
   `{ "ok": true }` and nothing else, so a caller that only knows the site key never gets a key.
   With one, the hub hands out its pending key, or issues one: the first key, or a new key for a site
   that already has one (a rotation). The hub counts at most 3 such requests per site and Oslo day.
2. The key in the answer is stored as pending.
3. `POST <hub>/api/hub/email/provision/confirm` with `x-email-key: <pending key>`. On 200 the key
   is committed and the one before it still verifies the hub's calls for 10 minutes; on 401 the
   pending key is dropped and the committed one stays. When the answer to a confirm is lost (the hub
   may have committed the key), the key stays pending: it already verifies the hub's calls, and the
   next tick (or the next hub answer with the email block) confirms it again without a new request.

One provisioning run (request, answer, confirm) at a time across every process that serves the
site: a run holds `cms/private/state/email-key.lock` from its first read to its last write, so two
processes never overwrite each other's key, pending key or request count, and never confirm keys
out of order. An automatic run does not wait for the lock (another process is provisioning; the next
tick looks again); a hint or the owner's button waits up to 25 seconds and otherwise answers
`busy` without changing anything. The lock is stale after 2 minutes of wall-clock time, or at once
when its process is gone.

The committed key is only ever replaced by a newly confirmed one; the CMS never deletes it. It asks
for a key:

- automatically, when a block says `provisioned: false`, when it has no key, or after the hub
  answered 401 to a call made with its key: at most once every 10 minutes and at most twice per
  Oslo day, so retries never use up the hub's allowance (a request the hub never answered keeps
  the 10 minutes but is not counted);
- on a `key-rotation` hint from the hub (signed with the current key): at once, at most once a
  minute and at most 3 requests that day in all;
- when the owner presses "Koble til e-post på nytt" (`POST /api/cms/email/reconnect`): always. The
  key in use stays, and mail keeps going, until the new key is confirmed; an answer without a key
  changes nothing, and a pending key the hub no longer knows is dropped and a new one asked for.

`GET /api/cms/email/status` shows `key.requestsToday`.

Every CMS → hub email call carries `x-email-key`. The heartbeat carries it too once the site has a key.

## Calls from the hub

The hub signs its calls with the emailKey:
`x-asoldi-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(emailKey, t + "." + METHOD + " " + path + "\n" + body)>`,
where `path` is the request path with its query as the CMS receives it (for example
`/api/cms/email/suppressions?since=2026-11-04T08%3A00%3A00.000Z`). The CMS accepts a signature within
±300 seconds made with its committed key, the previous key inside its grace time, or a stored
pending key (see the lost confirm above) for exactly that method, path and body; anything else, a signature made with the site key or seen on another
call included, gets 401. The body is the exact request body (the empty string for a GET); when the
host app already parsed JSON, the CMS checks the compact JSON form, which is what the hub sends.

| Route | Answer |
|---|---|
| `POST /api/cms/email/tick` | the wake: runs the tick (at most once a minute, whoever wakes) and answers `{ ran, dueSteps }` |
| `POST /api/cms/email/hub-event` | `{ type: "suppression" }` pulls the opt-out rows; `{ type: "key-rotation" }` pulls the new key |
| `GET /api/cms/email/suppressions[?since=]` | this site's opt-out mirror, for the hub's rebuild: `{ items, next }` |

## The tick

`email.tick` runs on the scheduler every 5 minutes (and in the scheduler's catch-up at start and
after an idle gap), only while the mode is `engine`, `local` or `paused`, so a site whose email is
off writes nothing for it. The hub's wake runs the same tick. Each tick:

1. takes the email lease (below); a second caller gets `busy`;
2. tells the tick listeners, and hands them the lease (cart recovery does its pass here, before any send);
3. fetches the site config; when that fetch fails, nothing changes but a note in `meta.json`
   (`hub_unavailable`), and the next good tick sends what is due;
4. pulls the key when it is missing, and pulls the hub's opt-out rows for the site (every tick, so a
   lost hint costs at most one tick);
5. sends the due steps of `cms/email/intents.json` (at most 100 per tick);
6. writes `lastTickAt` and the tick count.

### Daily jobs

`email.daily.0800` and `email.daily.1000` run at 08:00 and 10:00 Oslo time (with the scheduler's
catch-up) the handlers a kind's module adds with `engine.registerDaily('08:00' | '10:00', handler)`.
Each handler gets `{ now, held, engine }` and runs under the email lease. Without a handler, or
while the tick has no work, the job is not due and the scheduler writes nothing for it; no module
adds one yet.

### Test clock

With `CMS_EMAIL_TEST_CLOCK=1` (or `NODE_ENV=test`) the CMS also has `POST /api/cms/email/_tick`
`{ now, daily? }`: it runs the tick, and the handlers of a daily slot when `daily` names one, at the
simulated time `now`, and answers `{ now, tick, daily? }`. It answers only a direct loopback
connection with a local Host (no `X-Forwarded-For`). Without the variable the route does not exist;
never set it on a live site. A good site-config answer during a tick counts at the tick's time, so a
tick days ahead of the wall clock keeps the mode the hub gave instead of pausing as `hub_unavailable`.

### Steps

`intents.json` holds rows that send mail in steps (`{ id, kind, email, status, steps: [{ i, dueAt,
result, attempts, retryAt, sentAt, messageId }] }`). A kind's module registers a renderer
(`engine.registerRenderer(kind, { feature, render })`). The run reads the row again just before
render, and skips it when it is gone, no longer open (`open`, `abandoned`, `in_sequence`, `paused`),
or its first due step is no longer the same step. `render(intent, step, ctx)` may build the mail,
return `{ pause: reason }` (the row waits, it is not closed), `{ stop: reason, status }` (close it;
status is `converted`, `recovered`, `stopped` or `exhausted`, and `stopped` when omitted) or
`{ skip: 'late' }`. `ctx.update(mutate)` writes that one row under the lease. A kind without a
renderer waits. A renderer's feature that is not effective pauses the row (`feature_off`) without
closing it. After the last step is sent the row is `done` only while it is still open.

Each step goes out with `ref` = the row id and `step` = its index, so the hub's dedupe turns a repeat
after a crash into `409 duplicate`, which counts as sent. Answers: 200 sent; 409 `suppressed` stops
the row and mirrors the opt-out; 429 keeps the step with `retryAt`; 401, 403, 404 `disabled`, 503 and
an unreachable hub pause the row (never terminal on their own) and end the tick; any other refusal
fails the step.

### Lease and fencing

`cms/private/state/email-lease.lock` (pid, host and time; stale after 2 minutes of wall-clock time,
or at once when its process is gone) lets one process at a time run the tick. Taking it raises the
fence number in `state/email-fence.json`. Every write of the step rows, the opt-out mirror and the
tick fields of `meta.json` runs under a short write lock (`state/email-write.lock`) and only while
the lease's number is still the newest, so a process that stalled past its lease cannot overwrite
what the next holder wrote. Writes outside a tick (a mode change after a hub answer, a local note)
take the same write lock. The lease is exclusive within a process too.

## Settings

`cms/email/settings.json` (server/email/settings.js). `GET` and `PUT /api/cms/email/settings` are
for the owner (another rank gets 403). `PUT` takes the parts `sender`, `identity`, `recovery`,
`welcome`, `winback`, `reviewRequest`, `campaigns`, `ownerNotifications`, `design`, `signup`, `consent` and `language`;
each changed part is stamped as edited in the settings spec's edit map (`email.<part>`), so a later
`email` section from Asoldi leaves it alone and reports a conflict. `meta.editedAt` in the answer
shows the stamps.

## Other routes (signed in)

| Route | Who | Answer |
|---|---|---|
| `GET /api/cms/email/status` | staff | mode, reason, key id and times (never the key), last tick, due steps |
| `GET /api/cms/email/quota` | staff | `{ mode, quota }`: the hub's quota view for the site (engine mode) |
| `POST /api/cms/email/test` | owner | `{ to, subject?, text? }`: a test mail (kind `test`, subject `[TEST] …`); the hub delivers it only to a confirmed owner or a listed test address |
| `POST /api/cms/email/reconnect` | owner | pull and confirm a new key; the key in use stays until then. 200 with the new key id; 202 with `code` when no new key came (`no-key` when the hub gave none, for example after its 3 requests of the day; `hub-unreachable`, `hub-error`; `busy` when another process of the site was provisioning for 25 seconds) |
| `GET /api/cms/email/outbox` | staff | the local outbox (local mode) |

The route feature table guards these routes like every other: the engine's routes need `email`,
while the opt-out hint and the mirror stay open (`retained`), so an opt-out keeps reaching the site
after email is switched off.

## Contacts, consent and double opt-in

Everything in this section applies only while the engine is on for the site (mode `engine`, `local` or `paused`).
In `legacy` and `unknown` mode the forms, `POST /leads`, the cart and the template routes behave exactly as before.

**The email state.** A contact is a customer row (`cms/shop/customers.json`); its `emailState` holds the evidence of the
consent, the double opt-in, the cart reminder choice, a soft opt-in record and the opt-out mirror (`suppression`).
`eligibility` is computed from the row and also stored on it for filters; it is never typed by hand:

| Value | Meaning |
|---|---|
| `eligible` | marketing consent granted on evidence of grade `checkout`, `form-label` or `admin-import`, the double opt-in confirmed when it is required, not suppressed |
| `pending_doi` | granted, but the double opt-in is required and not confirmed |
| `unverified` | a consent from before the engine (grade `legacy`), or from `POST /leads` without a confirmation |
| `suppressed` | the hub's opt-out rows (unsubscribe, bounce, complaint, block) mirrored onto the contact |
| `none` | no marketing consent |

Evidence is the exact visible text, its `sha256`, the form heading, the button text, the form id, the page, the server time
and a salted hash of the visitor's address. A terms or privacy box (`termsAccept`) is never consent. A visitor's own
timestamps and ids are dropped; every time is the server's.

**Sign-ups.** A bound list form with a marketing box needs the box ticked; an e-mail-only form with the purpose
`newsletter` is itself the request. `POST /leads` with `marketingAccept` is a request too (grade `lead-api`, counted only
after the confirmation). Turning `consent.doubleOptIn` off waives the confirmation only for a bound form with a consent box; `POST /leads` and an e-mail-only form always confirm. If the hub answers a confirmation mail with `409 duplicate` (it already holds that step), the step moves on, so a later attempt after the cooldown is not refused again. A sole trader without an org number is named by the personal name in the footer (`{{senderPersonalName}}`). Both make the contact `pending_doi` and send the `double-opt-in` mail with a link to
`GET /api/cms/email/confirm?token=…` (a page with a button, which changes nothing, so mail scanners cannot confirm) and
`POST /api/cms/email/confirm` (the confirmation). The token is signed with a key derived from the site's email secret and
valid for 7 days (the page is in the shop's storefront look). The welcome, review requests and win-back that follow are in
[email-automations.md](email-automations.md). A site without the `email.newsletter` feature keeps a newsletter form post as an inbox message and
an owner notice, never as a list lead.

**Limits** (`signup` in the settings, defaults in brackets): one confirmation mail per address per `cooldownDays` (7), at
most `maxUnconfirmedSends` (2) in all, `alertPerDay` (30) sign-ups a day send the owner a notice, above
`pauseAbovePerDay` (100) the confirmation mail pauses for the site until the owner calls
`POST /api/cms/email/signups/resume`. The 11th list sign-up from one address in 15 minutes gets 429. The forms runtime
asks `GET /api/cms/forms/ts` for a signed render time and sends it as `_ts`; a submission faster than
`minFillSeconds` (3), older than 24 hours or with an altered `_ts` is accepted and sends no mail and makes no contact. A
submission without `_ts` (a browser without scripts) is let through.

**Hub rows.** Rows pulled into the opt-out mirror (every tick, a hub event, or a refusal) set `emailState.suppression`; a
`none` row (resubscribe) clears it. A confirmed new sign-up clears a local opt-out only when the mirror holds none.
`customer.consent_changed` is emitted with `{ email, from, to, source }` whenever the eligibility changes. Contacts go to
the hub (`POST /api/hub/email/contacts`) only when the hub's email block says `syncContacts: true`.

**Migration.** The first tick (or the start, when the engine is already on) runs the engine migration once
(`cms/email/state-meta.json`): every consent from before (marketing accept on a lead, a granted customer consent without
evidence) gets grade `legacy` and is therefore `unverified`, and the nine system templates are added. The migration
never makes anything `eligible`.

**Checkout.** The consent boxes come from `consentBlock` (`server/email/consent-block.js`): the cart reminder box, the marketing box
(`checkout.marketingConsent` in the shop settings: `{ enabled, text }`, off until set), the soft opt-in notice with its
"Nei takk" box (only with `consent.mode = "softOptIn"`) and the privacy line with a link to the site's privacy page. Every
box is unticked. With the reminder box ticked a small script makes the e-mail field required and posts the address to
`/api/cms/cart/options` as JSON on blur (the same address and choice is captured once, as `checkout.email_captured`).
`POST /checkout` answers 400 "Skriv inn e-post for å få påminnelse" for a ticked box without a valid address, for every
provider, unless `consent.reminderRequiresEmail` is switched off; then the box counts as ticked, the hub gets
`reminderConsent: true` (and `reminderTextHash`) without a CMS address, and the address the buyer types on the payment
page is used when the session expires. The cart cookie gains the compact key `so` (soft opt-out); older cookies parse as
before. A paid order with the marketing box ticked records the `checkout` evidence (no confirmation needed); without it
the contact stays at `none`.

## Templates and test mail

The nine system templates (`cart-recovery-1` to `-3`, `welcome`, `double-opt-in`, `review-request`, `winback`,
`back-in-stock`, `campaign-base`) are generated in Norwegian and English by `server/email/brand-templates.js` from the
design tokens: the owner's `design` settings, then the site seed's theme and brand, then the shop's checkout accent, then
defaults (a 600 px table layout, inline styles, a bulletproof button with an MSO fallback, a hidden preheader, the logo or the
logo text, the footer with the sender block and the unsubscribe link). An accent text, text or muted colour that fails
contrast 4.5 is replaced. No class name or id of the site's template is read, and the copy never describes what a product does.
They are stored in `email-templates.json` with the additive fields `system`, `kind`, `version` (and `edited` once the owner
changes the HTML), so the template editor loads them like any other. A client cannot make or delete a system template.

`server/email/render.js` merges a template: values are HTML-escaped except `cartLines` and `reviewButtons` (built by the CMS),
`{{#if name}}…{{/if}}` is the only conditional, unknown names are empty and `{{unsubscribeUrl}}` and `{{preferencesUrl}}`
stay for the hub. The text part is made from the HTML. `checkEmail` blocks a save or a send for: more than 100 KB, an image
that is not absolute https, has no alt text or sits on a host outside the hub's list (`imageHosts`, when the hub sends one), a
relative link, a button with contrast below 4.5, a missing unsubscribe link or sender block in a marketing mail, an
incomplete sender identity (`sender_identity_missing`: legal name, an org number or a personal name, address and e-mail from the shop's seller block, then
`identity` in the email settings), a subject outside 1 to 150 characters and a text part under 200 characters.
When the mail is relayed, the hub adds that footer itself: the CMS HTML then drops its own reason line, unsubscribe line and (except for a test or a confirmation) sender block. The text-length floor uses the text from before those pieces are removed.

| Route | Who | |
|---|---|---|
| `POST /api/cms/email/templates/:id/preview` | staff | `{ kind?, sample? }`: the template with sample data from the shop -> `{ subject, html, text, check }` |
| `POST /api/cms/email/templates/reset/:key` | owner | put a system template back to the generator's output |
| `POST /api/cms/email/test-send` | owner | `{ templateId \| automation, to? }`: a `[TEST]` mail (kind `test`); engine mode through the hub, otherwise into the local outbox; 422 when the mail fails the gate |
| `PUT /api/cms/email-templates/:id` | staff | a system template that fails the gate is refused with 422 and the reasons; other templates are saved and the answer carries `check` as a hint |

## Campaigns

Campaigns stay off until the feature `email.campaigns` is switched on. While it is off, every campaign route answers 404 except cancel, which only stops a send that is already going. A send also needs the owner's `campaigns.enabled` switch (false answers `campaigns_disabled`) and the hub's allowance (`campaigns_not_allowed` while the hub does not allow campaigns). Staff get 403 on every campaign route. While the email engine is off, every route answers 404 and nothing is written.

| Route | What it does |
|---|---|
| `GET /api/cms/email/campaigns` | the list, plus whether the hub allows a send |
| `POST /api/cms/email/campaigns` | a new draft |
| `GET /api/cms/email/campaigns/:id` | one campaign |
| `PUT /api/cms/email/campaigns/:id` | edit a draft (`name`, `subject`, `preheader`, `html`, `listIds`, `segmentId`, `codes`) |
| `DELETE /api/cms/email/campaigns/:id` | remove a draft or a cancelled campaign |
| `POST /api/cms/email/campaigns/:id/preview` | the eligible count and at most five masked addresses |
| `POST /api/cms/email/campaigns/:id/send` | send now, or at a time |
| `POST /api/cms/email/campaigns/:id/copy` | a new draft from a sent, failed, cancelled or expired campaign |
| `POST /api/cms/email/campaigns/:id/cancel` | stop a send; stays available when the feature is off |
| `GET /api/cms/email/campaigns/:id/results` | the hub's results |

The audience is the eligible contacts on the chosen lists, each address once, at most 2,000. A saved segment narrows that set and never adds a recipient. The body cannot name recipients. A send is also refused while another campaign is sending or scheduled, or when this one is already sent, failed or cancelled (`not_draft`). An expired campaign can be scheduled again. A send still waiting more than a day after it started, after it was due, or after the hub's retry time, expires instead of going out late. A hub 429 still goes out at the time the hub gives.

The campaigns panel lists each campaign and then walks through the mail, the audience, a test send,
send now or a later time, and the results. Send now and schedule are offered only for a draft or an
expired campaign. A sent or failed campaign stays as a record: the panel hides those send actions,
and a send the server refuses with `not_draft` tells the owner to make a copy. Sent, failed,
cancelled and expired campaigns can be copied into a new draft (`POST /email/campaigns/:id/copy`).

Cancel stays on a campaign that is already sending. The panel offers cancel only if it was already
open when campaigns were switched off; a fresh load with campaigns off shows only the banner.
While campaigns stay off, nothing is sent and the campaign keeps its status. When they are switched
on again, a send more than a day past its start, its due time or the hub's retry time expires instead
of going out late. The owner can schedule an expired campaign again, or make a copy.

### Segments

A segment is a saved set of filters (`cms/email/segments.json`): how many orders the contact has,
how recent the last order is, tags, and list membership. A campaign may name one with `segmentId`.
The segment only narrows the audience. Recipients stay the eligible contacts on the chosen lists,
and the filters then keep the ones that match. There is no consent filter: eligibility is always
required and is not a switch. The file stores the filters only, never an address, a contact name or
a contact id. A preview is the count and at most five masked addresses.

There is no HTTP route for segments. Callers use the segment store in the server module. A site
holds at most 50 segments, and a name is at most 80 characters. A filter accepts an order count
from 0 to 1,000, a last-order window from 1 to 3,650 days, at most 20 tags of 40 characters, and
at most 50 list ids of 80 characters. Unknown filter keys are dropped when a known key remains. A
filter set whose keys are all unknown is refused, and the error lists the dropped keys. The only
empty filter is `{}`: it adds no extra constraint.

A campaign that names no segment sends to the eligible contacts on the chosen lists. A segment
saved with no filters (`{}`) still drops a lead that has no customer row. A segment id that is not
stored, or a segment id when no segment store is configured, sends to nobody: the preview reports
count 0 and `reason: segment_unavailable`, and the send is refused with 409 `segment_unavailable`.
A stored segment whose filters are missing, not an object, only unknown keys, or not valid is
unreadable. It matches nobody. The list skips that row and reports `damaged: true`. A later create,
update or remove is refused and the file is left unchanged.

### Codes, drafts from a post and the estimate

`codes` on a campaign is the discount setting `{ type: 'percent' | 'fixed', value, validDays }`. A percent is a
whole number from 1 to 100. A fixed amount is a whole number of minor units above zero and at most 100000000 (5000 is 50 kr), and
`validDays` is 1 to 365, 14 by default. `PUT` takes `codes` on a draft only; `null` takes it off, and a bad setting
is refused with 400 `bad_value`. The row shows the setting, never a code. The helpers are in
`server/email/campaign-codes.js`; the engine methods are `createFromPost` and `estimate`, and neither is a route yet.

A code is made at send time, one for each recipient, when that recipient's mail is rendered, after the consent and
suppression checks. A row is made only when the subject, preheader or html uses a code field, and only after the mail
has been built and has passed the quality check with the sample code, so a recipient who is not sent to, a campaign
with codes but no code field and a mail that fails the check cost no discount row. The send-time check and the lint
see the sample code too. Each code is single use, usable once per
address, valid for `validDays` from the send, and combines with no other discount. The row id is a keyed hash of the
campaign and the lower-case address, so a retry of the same step finds the same row. A campaign sent again after it
expired gets a new window for each code nobody has used yet (the code stays the same); a used code keeps its window.
A code that is already taken is tried again, up to five times. The discount rows of a campaign are removed 30 days after they end (see below). Every code row has the same title, `Kampanjekode`, so the campaign's name shows nowhere in the cart or the admin.
The discount rows are read once for each tick of sends (or after 5 seconds, whichever comes first), not once for each recipient, and each new code is one write. The end-of-tick sweep reads the rows once when the tick held no index, and that one read also serves a removal. When the tick held an index, it reads the file again only when a row looks due to go, before the write: the extra read happens only when an index was held.
A step whose code cannot be made is paused (`render_failed`) with the reason on the
step, and the mail is not sent without its code. That includes a campaign that uses a code field but has lost its
valid `codes` setting since the send was accepted: the step is paused with `codes_missing` and no empty code goes out.

Campaign codes stay in the shop's discounts for 30 days after they end and are then removed. The sweep runs at the end of each email tick, after that tick's mail has gone out. It removes only rows a campaign made: a shop or cart-recovery row, a row with no end date and a row that has not yet ended stay, and a used code waits out the same 30 days. A campaign sent again after its rows are removed gets new codes. The discounts file is written once, and only when a row is removed. A failed sweep is logged without an address or a code, and sending is not affected.

Two merge fields: `{{discountCode}}` is the code and `{{discountEnds}}` is its last day, as dd.mm.yyyy in Oslo time.
A `{{#if discountCode}}` or `{{#if discountEnds}}` condition counts as a use of the field, with or without the field itself in the block.
A mail that uses either field needs a `codes` setting; without one the send, and a test mail, are refused with 422
`codes_missing`. A preview answers `sampleCode: "SAMPLE-CODE"` and makes no row, and a test mail shows that sample.

A draft from a published post (`createFromPost({ postId })` or `({ slug })`) is a draft campaign with no lists. The
subject is the title (at most 150 characters), the preheader is the excerpt or the first text paragraph (200), and
the html is a small body with the title, the excerpt, the reading time and one absolute link to the post's blog page
(`/blog/<slug>` on the site's origin, https or http on that origin). The slug is cut the way the blog pages cut it.
Post text is escaped, braces are removed, and the footer is only the sender and unsubscribe placeholders inside the
footer markers, so the hub's relay removes them and a local send checks them. Draft, pending and scheduled posts give
`not_published`; a post with no title gives `no_title`; an origin that is not http(s) gives `bad_origin`.

`estimate(id)` gives the audience count and the best-case time of a send: 100 steps per tick, one tick every 5
minutes, so `ceil(count / 100)` ticks, and 2,000 recipients is 20 ticks, 100 minutes. This is a best case, not a
promise. Other mail in the queue, a hub 429 pause or the hub's hold can make a send slower. `withinHold` is false
when the send would take the whole 24-hour hold or more. The estimate sends nothing and writes nothing.

## Cart recovery

With the engine on (`engine`, `local` or `paused`), an abandoned cart becomes one intent in
`cms/email/intents.json` (kind `cart-recovery`). With the engine off, none of this runs: no intent
file, no `ri` on the cart cookie, and the old one-email reminder still goes out. The recover link is
the exception. It keeps working for mail already sent.

Capture:

| Point | When |
|---|---|
| A | `POST /api/cms/cart/options` with an address. One open intent per address. The cart cookie gains `ri` (the intent id). |
| B | `checkout.started`, for every provider. The checkout row is copied onto that intent. |
| C | A Stripe session expires. The address typed on the payment page is used when the cart had none. The old reminder is not sent. |
| D | `POST /api/cms/cart/add`, `/cart/update` or `/cart/remove` when the cookie names an open intent. The snapshot is refreshed. |

Abandonment runs at the start of each tick:

| Cart | Abandoned when |
|---|---|
| No checkout, or the checkout row is gone | The cart is not empty and it has been idle for `recovery.idleMinutes` (default 60). |
| Stripe or PayPal, `pending` or `cancelled` | After the stock hold plus 10 minutes. |
| Stripe `expired` | At once (also from the expiry relay). |
| Reserve or gift card, still `pending` | 30 minutes after the checkout was created. |
| `failed` or `mismatch` | 30 minutes after the row was updated. |

A paid checkout, or a paid order of the same address after the intent was created, closes it. Status
`converted`, or `recovered` when the order is attributed to the intent (its recovery link, or the same
address within 7 days of a send; see below). With an address and the
reminder box ticked, the row becomes `abandoned` and its steps are scheduled (`recovery.steps`, one
to three, delays strictly increasing from 30 minutes to 30 days). Without an address or without the
box, it is `stopped` (`no_email` or `no_consent`): the address is replaced by `emailHash` (`hmac:`
and 32 hex characters), the name and the line items are dropped, and the row is deleted 30 days
later. `done` (every step sent) becomes `exhausted` 7 days after the last send.

Before a step is sent the renderer checks, in order: recovery turned off in the settings (pause),
a paid order (close), a suppression or a withdrawn reminder (stop), an empty or unsellable cart
(stop), more than 3 other sequences to that address in 30 days (stop, first step only), a step more
than 24 hours late (skip, except the last step within 7 days), and a missing public site address
(pause). A discount on the step creates one single-use code (`usageLimit` 1, `usageLimitPerEmail` 1,
title `Påminnelse –` the intent id). The link is
`/api/cms/cart/recover?token=…`. The token is an HMAC of the intent id and the step, so a retry sends
the same link. Opening it rebuilds the cart, adds the code when the discount still exists, sets `ri`
and `rs` (the step, 0 to 2) and the attribution cookie, and redirects to the cart page.

`GET /api/cms/email/recovery/intents` (staff) lists the rows, 50 per page, newest first. The address
is shown only while the row may still be contacted. Otherwise it is masked (`o***@example.com`), or
empty when only the hash remains. The route answers 404 while the engine is off.

The fixed limits live on `RECOVERY_DEFAULTS` in `server/email/recovery.js` (late skip 24 hours, final
step grace 7 days, cooldown 24 hours, 3 sequences per 30 days, attribution 7 days, unconsented rows
30 days, holds as in the table, 5000 intents, recover link 30 days). Idle time and the steps come
from the email settings.

The first tick with the engine on looks at the old one-email reminder once (`cms/email/recovery-meta.json`
records the run): a checkout that got that reminder in the last 7 days, with consent and an address,
becomes an intent whose step 0 is already sent (`messageId: "legacy"`), so the sequence goes on from
step 1 instead of starting over. Older reminders get nothing. Their links in `checkouts.json` keep working.

## Attribution and reports

`GET /api/cms/email/c/:token` is public. The token is base64url JSON (`src`, `ref`, `step`, `u`,
`add`) plus an HMAC from the email secret, not the admin secret, so a new admin secret leaves a link
in mail already sent working. When that secret file does not exist the route answers 404 and creates
nothing. A bad mac answers 400. `u` must be a relative path (`/handlekurv`, not `//` or a backslash)
or an http(s) URL of this site's own origin, otherwise 400 `bad_target`. `add` puts one of that
product in the cart when it can be bought. The answer is 303 to `u` and sets the cookie `asoldi_em`
(30 days, HttpOnly, SameSite=Lax, Secure on https) only when the visitor has granted the marketing choice
in `cms_consent`; otherwise the redirect carries no cookie and the order falls back to the address match.

Checkout copies that cookie onto the checkout row. The order copies it to `attribution.email` with
`method: "click"`. With no cookie, the newest intent of that address with a step sent in the last 7
days is stored as `method: "email-match"`. An order without either is unchanged. `touch` on the same
order is left as it was.

`GET /api/cms/email/reports?from&to` (staff, default the last 30 days) answers `{ from, to, recovery, hub }`.
`recovery` counts cart-recovery intents abandoned in the window, leaving out test rows:
`abandoned`, `emailable` (not the rows closed for no address or no consent), `contacted`, `recovered`,
`recoveredRevenueMinor`, `recoveryRate` (recovered / contacted, three decimals, or 0), `byStep`
(`step`, `sent`, `clicked`, `recovered`, `revenueMinor`) and `byMethod` (`click` and `email-match`).
`hub` is the hub's stats body when the mode is `engine` and that call answers 200, otherwise null.
The route answers 404 while the engine is off.

## Heartbeat

Once the hub has sent an email block, the heartbeat carries
`email: { mode, reason, provisioned, keyId, lastTickAt, dueSteps, oldestDueAt, lastError, last429At, leaseHolderPid }`
(no address, no key) and the `x-email-key` header.

## Personal data

The engine registers its stores with the personal-data registry ([personal-data.md](personal-data.md)):
an erase moves the address's opt-out row to its hash (it still blocks sends), removes its step rows
and the outbox mail to or naming the address (whole addresses only: jan@ is never hit by an erase of
an@), and asks the hub to erase its copy (`DELETE /api/hub/email/contacts`). When the hub may hold
the address (the site has had an email block or a key) and does not confirm the erase (an error
answer, unreachable, or no key here), the email store is reported as failed, so the erase answers
207 and can be repeated. The lawful basis of each kind of mail is in [email-gdpr.md](email-gdpr.md).

## Local end-to-end check

`node scripts/email-local-e2e.mjs --hub <path to an asoldi-website checkout>` boots that hub in safe
mode from an empty folder (no `.env`, outbound calls to this machine only) and this CMS with
`dev-server.mjs` (`CMS_HUB_URL`, `CMS_SITE_KEY`), links them with a local site credential, switches
email on for the test site with `devCmsTargets` pointing at the CMS, then checks: the key is pulled
and confirmed, a test send lands in the hub's safe-mode outbox, and the hub's wake runs the CMS tick.
It also checks that no key is issued before the site credential is in place, and that "Koble til
e-post på nytt" on the working site gets a new key confirmed on both sides while a test send still
goes out.
