# Email and personal data: lawful basis, balancing tests and subprocessors

What the email engine ([email.md](email.md)) does with people's addresses, on what basis, and who
handles the data. The client shop is the controller; Asoldi is the processor and sends the mail
through its hub. The registry of stores, retention and the export and erase routes are in
[personal-data.md](personal-data.md).

**What is built today.** The engine core sends owner test mail and holds the opt-out record; the
purchase documents and owner notices of the shop are sent as before. The kinds below (reminders,
sign-ups, review requests, win-back, campaigns) are added by later versions, each with the safeguards
listed for it. Everything marked *(planned: …)* is the rule that version must build; it is not
active until that version is released, and a site's privacy text must not describe it as active
before then.

## Lawful basis per kind of mail

| Kind | What it is | Basis | Opt-out in the mail |
|---|---|---|---|
| order, booking, gift card, shipping, credit note, renewal, withdrawal, sign-in link | documents of a purchase or an account | performance of the contract (GDPR Art. 6(1)(b)); bookkeeping law for the documents | no |
| `cart-recovery` | up to three reminders about a cart the buyer left | consent (Art. 6(1)(a)): the reminder box at checkout, with the text the buyer saw and the time | yes |
| `double-opt-in` | the confirmation link after a sign-up | the person's own request | link to confirm |
| `welcome` | the first mail after a confirmed sign-up | consent, confirmed by the link | yes |
| `back-in-stock` | the one notice the person asked for | the person's own request | yes |
| `review-request` | a request to review what was bought | consent; or, only when the owner switches it on, the existing-customer exception for similar products (marketing law §15(3)) with a balancing test below | yes |
| `winback` | a reminder to a customer who has not bought for a while | as review requests | yes |
| `campaign` | newsletters and offers | consent that is not `unverified` | yes |
| `test` | a test of a template to the owner or a listed address | not a mail to a customer | yes |
| owner notices (order, checkout started, daily digest) | mail to the shop owner about the shop | legitimate interest (below) | no |

The hub checks each send again (consent present and graded, the sender's identity in the footer,
the opt-out record, the address not blocked) and puts an unsubscribe link and one-click headers in
every mail that is not a purchase document. A terms or privacy checkbox is never marketing consent.

**Evidence and confirmation.** Every marketing consent stores the exact visible text and its hash, the form heading, the button
text, the page, the server time and a salted hash of the visitor's address (never the address). A consent from before the engine
is `unverified` and never receives marketing mail; a sign-up through a form or `POST /leads` counts only after the
confirmation link is used; a paid order with the marketing box ticked needs no confirmation. The contact's state is described in
[email.md](email.md#contacts-consent-and-double-opt-in).

## Balancing tests (legitimate interest, Art. 6(1)(f))

For each processing that does not rest on consent or the contract:

**Owner notices about checkouts and orders** (the buyer's address shown masked).
- Purpose: the shop learns that a sale started or happened, so it can deliver and help.
- Necessity: the shop cannot run without knowing its orders; for a started checkout only the masked
  address and the cart are shown.
- Balancing: the buyer expects the shop to see the purchase; nothing is sent to the buyer; the notice
  goes only to the shop's confirmed owner addresses.
- Safeguards: no tracking; *(planned: the version that adds checkout-started notices)* a masked
  address in checkout notices and a daily cap per site.

**Abandonment statistics and rows without consent** *(planned: the version that adds cart
reminders; today a checkout row is kept as before, and finished checkouts are removed 90 days after
they started)*.
- Purpose: the shop sees how many checkouts were left, without contacting anyone.
- Necessity: counts and cart values need no address; a row without reminder consent keeps only a
  salted hash of the address once the cart is left.
- Balancing: no contact is made; the hash cannot be read back.
- Safeguards: such rows are deleted after 30 days; they never become customer records.

**The opt-out record.**
- Purpose: honour an unsubscribe for good, also after the person's data is erased.
- Necessity: without a record the address could be mailed again from an old list.
- Balancing: it serves the person's own wish; after an erase only a hash of the address is kept.
- Safeguards: the hub and the site keep only scope, source and time; the hub never uses the provider's
  account-wide block for one shop's opt-out.

**Review requests and win-back mail under the existing-customer exception** *(planned: the version
that adds review requests and win-back mail, with the owner's switch for the exception, off by
default; until then no such mail is sent)*.
- Purpose: ask a customer about similar products they bought.
- Necessity: limited to customers of a paid order who were told at checkout and did not object.
- Balancing: the customer chose to buy and was offered a simple way to say no at checkout and in
  every mail.
- Safeguards: never newsletters or campaigns; at most one such mail per order, with frequency limits.

**Test sends.**
- Purpose: let the owner check a template.
- Necessity: only to the owner's confirmed addresses or addresses Asoldi lists for testing.
- Safeguards: the hub refuses any other recipient, caps tests per day and marks them `[TEST]`.

## Retention

| Data | Kept |
|---|---|
| step rows with consent (reminders and the like) | 90 days after they close (the daily retention job) |
| finished checkouts | 90 days after they started (the daily retention job) |
| rows without consent | *(planned: cart reminders)* a hash only once the cart is left; deleted after 30 days |
| unconfirmed sign-ups | the confirmation link works for 30 days; the contact stays until the owner removes it (the retention job removes no contacts in this version) |
| the opt-out record | while the site exists (as a hash after an erase) |
| the hub's message log | *(planned: the hub's daily log pruning)* 400 days, as evidence of what was sent on what basis |

## Subprocessors

The binding list of subprocessors is the hub's generated annex to the data processing agreement,
**version dpa-1** (asoldi-website `docs/databehandleravtale-appendix.md`, made from
`lib/legal/hosts-register.json`). A change to the list makes a new version there. For the email
engine the relevant ones are:

| Subprocessor | Role in the mail |
|---|---|
| Brevo (Sendinblue SAS, France, EEA) | sends the shop's marketing and automatic mail |
| Resend (Resend, Inc., USA, EU standard contractual clauses) | sends purchase documents and owner notices |
| Hostinger (Hostinger International Ltd., Lithuania, EEA) | hosts the hub and the client site with its data |
| Stripe and PayPal | payments that start a checkout reminder or an order mail |

The hub refuses every kind of mail except `test` for a site whose data processing agreement is not
accepted or attested, and its site-config then tells the CMS that email is not enabled.
