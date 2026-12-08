/** Subscription list helpers. Pause and cancel both use the existing cancel call. */

/** True when the subscription is already ended. */
export function subscriptionEnded(row) {
  return ['canceled', 'cancelled'].includes(row?.status);
}

/**
 * POST /shop/admin/subscriptions/:id/cancel body.
 * Pause and "end at period end" send atPeriodEnd true. End now sends false.
 * @param {boolean} atPeriodEnd
 */
export function cancelPayload(atPeriodEnd) {
  return { atPeriodEnd: Boolean(atPeriodEnd) };
}

/**
 * Rows whose name, e-mail or order number match the query.
 * @param {object[]} rows
 * @param {string} query
 */
export function filterSubscriptions(rows, query) {
  const needle = String(query || '').trim().toLowerCase();
  const list = Array.isArray(rows) ? rows : [];
  if (!needle) return list;
  return list.filter((row) => {
    const lines = Array.isArray(row?.lines) ? row.lines.map((line) => line?.name || '').join(' ') : '';
    return `${row?.name || ''} ${row?.email || ''} ${row?.orderNumber || ''} ${lines}`.toLowerCase().includes(needle);
  });
}
