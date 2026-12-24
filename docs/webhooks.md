# Webhooks

The feature `integrations.webhooks` is off until it is switched on. While it is off, no delivery is sent and the settings routes answer the same way as other switched-off features.

An owner can register an https address and the event types it should receive. The signing secret is returned once, when the webhook is created and again when it is rotated. List and update answers never include it.

## Body

Each delivery is a JSON object:

```json
{"id":"evt_…","type":"order.paid","at":"2026-06-01T12:00:00.000Z","data":{}}
```

`id`, `type` and `at` are the bus event. `data` is that event's payload. The bytes of this object, exactly as sent, are the raw body used for the signature.

| Type | `data` |
|---|---|
| `order.created` | `{orderId, number, provider, totalMinor, currency, test}` |
| `order.paid` | `{orderId, number, checkoutRef, customerOrderIndex, orderCount, …}` |
| `order.fulfilled` | `{orderId, number, shipmentId, fulfilled}` |
| `order.refunded` | `{orderId, number, refundId, amountMinor, full}` |
| `order.cancelled` | `{orderId, number, by}` |
| `checkout.started` | `{ref, provider, amountMinor, currency, email, consent}` |
| `checkout.email_captured` | `{email, consent:{cartReminder}, items, totalMinor, currency}` |
| `checkout.status_changed` | `{ref, provider, status, from}` |
| `checkout.abandoned` | `{intentId, ref, provider, origin, consent, totalMinor, currency}` |
| `customer.created` | `{customerId, email}` |
| `customer.consent_changed` | `{email, from, to, source}` |
| `form.submitted` | `{formId, purpose, destination, kind, id}` |
| `lead.created` | `{lead:{id, email, listId}, form:{id, purpose, destination}}` |
| `review.created` | `{reviewId, productId, rating, verified}` |
| `review.approved` | not sent yet |
| `booking.created` | `{bookingId, productId, start, end, orderId, source}` |
| `booking.cancelled` | `{bookingId, productId, start, end, reason}` |
| `stock.changed` | `{productId, variantId, prevQty, qty}` |
| `stock.low` | `{productId, variantId, qty, lowStockAt}` |
| `product.updated` | `{productId, handle, status, changed}` |
| `product.availability_changed` | `{productId, from, to}` |
| `post.published` | not sent yet |
| `subscription.renewed` | `{subscriptionId, orderId, invoiceId}` |
| `subscription.cancelled` | `{subscriptionId, atPeriodEnd, status}` |
| `features.changed` | `{rev, set, by}` |
| `settings.applied` | `{rev, source, applied, conflicts, forced}` |
| `experiment.finished` | not sent yet |
| `review.request_due` | not sent yet |

A test send uses `webhook.test`. That type is not a bus event and cannot be chosen when saving a webhook.

## Headers

| Header | Value |
|---|---|
| `X-Cms-Signature` | `t=<unix seconds>,v1=<hex>` |
| `X-Cms-Event` | the event type |
| `X-Cms-Delivery` | the delivery id |

`v1` is the hex HMAC-SHA256 of the string `<t>.<raw body>`, using the webhook secret as the key. `t` is the unix time in seconds. Compute the HMAC over the raw body bytes, not over a re-parsed object.

A delivery is sent at least once. The same event can be sent again after a failure, and a retry uses a new attempt of the same delivery. Receivers dedupe on the body `id`. A retry keeps the same `X-Cms-Delivery`. A repeat claimed by another process, or a manual redeliver, has a new `X-Cms-Delivery` and the same body `id`. Send again repeats that event on purpose. The already-sent check is per process, so another process can send the same event too.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyCmsSignature(secret, header, rawBody) {
  const parts = Object.fromEntries(String(header).split(',').map((piece) => {
    const at = piece.indexOf('=');
    return [piece.slice(0, at), piece.slice(at + 1)];
  }));
  const timestamp = parts.t || '';
  const given = parts.v1 || '';
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
```

Reject a timestamp that is far from the current time. A mismatch means the body or the secret is wrong.

## Retries

The first attempt is immediate. After a failure the same delivery is tried again after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours. A response in the 200 range is success. Anything else is a failure, including a timeout and a network error. A redirect is not followed and is marked failed at once. After the sixth failure the delivery is marked failed. A delivery that is still waiting more than 24 hours after its last attempt is marked failed with the reason `stale` and is not sent. That includes the waiting attempts of a webhook that was switched off and later switched on: they are not all sent at once. Switching the feature off and back on does not send the events from the time it was off.

Sending a delivery again from the settings page starts a new series of attempts for the same event.

## Addresses

Only https addresses are accepted. The host is resolved once, to every address it has. If any address is loopback, private, link-local (including 169.254.169.254), carrier-grade NAT, multicast, unspecified, a documentation or benchmarking range, or an IPv6 form of those (including IPv4-mapped IPv6, Teredo and the local NAT64 prefix), the address is rejected. The connection tries the resolved addresses in order and uses the first that accepts it. The original host name is kept for the Host header and for TLS. A host that is already an IP address is not also sent as the TLS server name. The body read from a response stops at 64 KB. The call waits at most 10 seconds from the start, including name lookup and the time spent reading the body. A timeout after the first body byte counts as a response: the status is kept and the body may be short. A timeout before any body byte, including one that only got as far as the status line, is a failed attempt.

## Secret

`POST /api/cms/admin/webhooks/:id/rotate-secret` returns a new secret once. Deliveries after that use the new secret. The previous secret stops working.

## Routes

Owner only:

| Route | What it does |
|---|---|
| `GET /api/cms/admin/webhooks` | the webhooks, without secrets, and the event types |
| `POST /api/cms/admin/webhooks` | create one; the answer includes the secret once |
| `PATCH /api/cms/admin/webhooks/:id` | change the address, the events or whether it is on |
| `DELETE /api/cms/admin/webhooks/:id` | remove it |
| `POST /api/cms/admin/webhooks/:id/rotate-secret` | a new secret, returned once |
| `POST /api/cms/admin/webhooks/:id/test` | one `webhook.test` delivery |
| `GET /api/cms/admin/webhooks/deliveries` | recent deliveries; `webhookId` selects one webhook |
| `POST /api/cms/admin/webhooks/deliveries/:id/redeliver` | send that event again |

The delivery log keeps 30 days and at most 20,000 rows. Older rows, and the oldest deliveries past that cap, are dropped. The event payload is stored on the first row of a delivery only. Later attempts store a SHA-256 hash of the body, the attempt number, the status and the time. The log also records the delivery id, webhook id, event id and type, status code or error code, duration and a short response snippet. Addresses and long tokens in the snippet are removed. The secret and the signature are not written there. An export of a person's data includes the snapshots that name their address, and an erasure blanks that address in the snapshots.
