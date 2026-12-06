/**
 * Bodies the order drawer posts. Same shape as the previous drawer: ship sends the form,
 * a refund sends the typed amount even when it is above what was paid.
 */

/**
 * POST /orders/:id/ship.
 * @param {{id: string}} order
 * @param {{carrier?: string, trackingNumber?: string, trackingUrl?: string, notify?: boolean}} form
 */
export function shipRequest(order, form = {}) {
  return {
    method: 'POST',
    path: `/orders/${order.id}/ship`,
    body: {
      carrier: form.carrier ?? '',
      trackingNumber: form.trackingNumber ?? '',
      trackingUrl: form.trackingUrl ?? '',
      notify: form.notify !== false,
    },
  };
}

/**
 * POST /orders/:id/refund. `form.lines` is `{ [lineKey]: quantity }`. An amount is sent as typed.
 * @param {{id: string}} order
 * @param {{lines?: object, shipping?: boolean, restock?: boolean, reason?: string, amount?: string|number}} form
 */
export function refundRequest(order, form = {}) {
  const body = {
    lines: Object.entries(form.lines || {})
      .filter(([, quantity]) => Number(quantity) > 0)
      .map(([key, quantity]) => ({ key, quantity: Number(quantity) })),
    shipping: Boolean(form.shipping),
    restock: form.restock !== false,
    reason: form.reason ?? '',
  };
  if (form.amount !== '' && form.amount != null) body.amount = form.amount;
  return { method: 'POST', path: `/orders/${order.id}/refund`, body };
}

/**
 * POST /orders/:id/resend.
 * @param {{id: string}} order
 * @param {string} kind order, shipped or credit-note
 */
export function resendRequest(order, kind) {
  return { method: 'POST', path: `/orders/${order.id}/resend`, body: { kind } };
}

/**
 * POST /orders/:id/note.
 * @param {{id: string}} order
 * @param {string} text
 */
export function noteRequest(order, text) {
  return { method: 'POST', path: `/orders/${order.id}/note`, body: { text } };
}

/**
 * POST /orders/:id/cancel.
 * @param {{id: string}} order
 */
export function cancelRequest(order) {
  return { method: 'POST', path: `/orders/${order.id}/cancel`, body: {} };
}

/**
 * Banner text for a failed call. Uses the server message when there is one.
 * @param {string|{message?: string, body?: {message?: string}}|null|undefined} error
 */
export function orderErrorText(error) {
  if (!error) return '';
  if (typeof error === 'string') return error.trim();
  const fromBody = error.body && typeof error.body.message === 'string' ? error.body.message : '';
  const message = (typeof error.message === 'string' && error.message.trim()) || fromBody;
  return String(message || '').trim();
}
