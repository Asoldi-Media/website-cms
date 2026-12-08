/**
 * The status dictionary: every enum a screen can show (order, payment, fulfilment, booking, post,
 * review, subscription, checkout) with its client-facing label key and tone. A screen never prints
 * a raw value such as `partially_refunded` or `no_show`; it goes through statusLabel() or
 * statusMap() (which StatusBadge takes), and an unknown value reads "Ukjent".
 */
import { t } from './index.js';

/** kind -> value -> tone. The label of kind/value is the key `status.<kind>.<value>`. */
export const STATUS = Object.freeze({
  order: { new: 'info', confirmed: 'info', packed: 'info', shipped: 'success', completed: 'success', cancelled: 'danger' },
  payment: { paid: 'success', pending: 'warning', unpaid: 'warning', partially_refunded: 'warning', refunded: 'neutral', failed: 'danger' },
  fulfilment: { unfulfilled: 'warning', partial: 'info', fulfilled: 'success' },
  booking: { pending: 'warning', confirmed: 'success', completed: 'neutral', cancelled: 'danger', no_show: 'danger' },
  post: { draft: 'neutral', scheduled: 'info', published: 'success', pending: 'warning' },
  review: { pending: 'warning', approved: 'success', hidden: 'neutral', rejected: 'danger' },
  subscription: { active: 'success', trialing: 'info', past_due: 'danger', paused: 'neutral', unpaid: 'danger', canceled: 'neutral', cancelled: 'neutral' },
  checkout: { held: 'info', paid: 'success', expired: 'warning' },
});

/** The label of one value, or "Ukjent" for a value the dictionary does not know. */
export function statusLabel(kind, value) {
  const tone = STATUS[kind]?.[value];
  return tone ? t(`status.${kind}.${value}`) : t('ui.unknown');
}

/** { value: { label, tone } } for StatusBadge. */
export function statusMap(kind) {
  return Object.fromEntries(Object.entries(STATUS[kind] || {}).map(([value, tone]) => [value, { label: t(`status.${kind}.${value}`), tone }]));
}
