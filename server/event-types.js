/**
 * The event catalogue. Append only: a type is never renamed or removed, and its payload only
 * gains fields. `emittedBy` names the part of the CMS that emits it; `since` is the first version
 * that does. Types marked `since: null` are reserved for later work and not emitted yet.
 */
export const EVENT_TYPES = Object.freeze([
    { type: 'order.created', emittedBy: 'shop checkout', since: '2.3.0', note: '{orderId, number, provider, totalMinor, currency, test}' },
    { type: 'order.paid', emittedBy: 'shop checkout', since: '2.3.0', note: '{orderId, number, checkoutRef, customerOrderIndex, orderCount, ...}' },
    { type: 'order.fulfilled', emittedBy: 'shop orders', since: '2.3.0', note: '{orderId, number, shipmentId, fulfilled}' },
    { type: 'order.refunded', emittedBy: 'shop orders', since: '2.3.0', note: '{orderId, number, refundId, amountMinor, full}' },
    { type: 'order.cancelled', emittedBy: 'shop orders', since: '2.3.0', note: '{orderId, number, by}' },
    { type: 'checkout.started', emittedBy: 'shop checkout', since: '2.3.0', note: '{ref, provider, amountMinor, currency, email, consent}' },
    { type: 'checkout.email_captured', emittedBy: 'shop cart', since: '2.3.0', note: '{email, consent:{cartReminder}, items, totalMinor, currency}' },
    { type: 'checkout.status_changed', emittedBy: 'shop checkout', since: '2.3.0', note: '{ref, provider, status, from}' },
    { type: 'checkout.abandoned', emittedBy: 'email engine', since: '2.3.0', note: '{intentId, ref, provider, origin, consent, totalMinor, currency}' },
    { type: 'customer.created', emittedBy: 'shop customers', since: '2.3.0', note: '{customerId, email}' },
    { type: 'customer.consent_changed', emittedBy: 'email state', since: '2.3.0', note: '{email, from, to, source}: a contact email eligibility changed' },
    { type: 'form.submitted', emittedBy: 'forms', since: '2.3.0', note: '{formId, purpose, destination, kind, id}' },
    { type: 'lead.created', emittedBy: 'forms and leads', since: '2.3.0', note: '{lead:{id, email, listId}, form:{id, purpose, destination}}' },
    { type: 'review.created', emittedBy: 'shop reviews', since: '2.3.0', note: '{reviewId, productId, rating, verified}' },
    { type: 'review.approved', emittedBy: 'reviews', since: null, note: 'moderation' },
    { type: 'booking.created', emittedBy: 'shop bookings', since: '2.3.0', note: '{bookingId, productId, start, end, orderId, source}' },
    { type: 'booking.cancelled', emittedBy: 'shop bookings', since: '2.3.0', note: '{bookingId, productId, start, end, reason}' },
    { type: 'stock.changed', emittedBy: 'shop stock', since: '2.3.0', note: '{productId, variantId, prevQty, qty}' },
    { type: 'stock.low', emittedBy: 'shop stock', since: '2.3.0', note: '{productId, variantId, qty, lowStockAt}' },
    { type: 'product.updated', emittedBy: 'products', since: '2.3.0', note: '{productId, handle, status, changed}' },
    { type: 'product.availability_changed', emittedBy: 'products', since: '2.4.0', note: '{productId, from, to}' },
    { type: 'post.published', emittedBy: 'blog', since: null, note: 'blog' },
    { type: 'subscription.renewed', emittedBy: 'shop subscriptions', since: '2.3.0', note: '{subscriptionId, orderId, invoiceId}' },
    { type: 'subscription.cancelled', emittedBy: 'shop subscriptions', since: '2.3.0', note: '{subscriptionId, atPeriodEnd, status}' },
    { type: 'features.changed', emittedBy: 'features', since: '2.3.0', note: '{rev, set, by}' },
    { type: 'settings.applied', emittedBy: 'settings spec', since: '2.3.0', note: '{rev, source, applied, conflicts, forced}' },
    { type: 'experiment.finished', emittedBy: 'experiments', since: null, note: 'split tests' },
    { type: 'review.request_due', emittedBy: 'reviews', since: null, note: '{orderId, productIds}: a review request is due for an order (the email automations send it)' },
]);

/** Every catalogued type name. */
export const EVENT_TYPE_NAMES = Object.freeze(EVENT_TYPES.map((row) => row.type));

/** True for a catalogued type. */
export function isEventType(type) {
    return EVENT_TYPE_NAMES.includes(String(type || ''));
}
