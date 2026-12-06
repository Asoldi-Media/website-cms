# Meta conversions

Purchases can be sent to Meta's Conversions API. The feature `integrations.metaCapi` is off until it is switched on (the registry default is off). While it is off, no Purchase is sent and the settings routes are not served.

A Purchase goes out only when all of these are true:

- the feature is effective;
- a pixel id is saved (5 to 20 digits) and an access token is saved;
- a privacy URL is set (the consent privacy URL, or the legal privacy URL);
- the visitor granted the banner's marketing category at checkout. The e-mail checkbox is a different consent and is never read here.

The token is written only to `cms/private/secrets/meta-capi-token` (mode 0600). It is sent in the request body, never in the address, and it is never written to a log, a checkout row or an export. The read answer says `tokenSet` and does not return the token. A test order is sent only when a test event code is set.

The order is subscribed from `order.paid`. An order paid while the feature was off is not sent later. Pending rows (`cms/private/capi-pending.json`) keep the address, browser and Meta browser ids for 7 days, at most 500 rows, and only when marketing consent was granted. The delivery log (`cms/private/capi-log.json`) keeps the event id and checkout ref for 30 days, at most 200 rows. Both are personal-data stores and follow export, erase and retention.

Owner only:

| Route | What it does |
|---|---|
| `GET /api/cms/admin/settings/integrations/meta` | pixel id, test event code, and whether a token is set |
| `PUT /api/cms/admin/settings/integrations/meta` | save those, or `capiToken` / `clearToken`. A stale `rev` is 409. A pixel or a token without a privacy URL is 400 |
| `GET /api/cms/admin/settings/integrations/meta/deliveries` | the recent delivery log |
| `POST /api/cms/admin/settings/integrations/meta/test` | one test event |

See also [consent.md](consent.md) for the marketing category.
