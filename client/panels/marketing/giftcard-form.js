/** Gift card issue body and balance adjustment. The adjustment reason is required. */

/** The empty issue form. */
export function emptyIssue() {
  return { amount: '', recipientName: '', recipientEmail: '', message: '' };
}

/**
 * POST /shop/admin/giftcards body: amount in kroner, plus the recipient fields.
 * @param {object} form
 */
export function issuePayload(form) {
  return {
    amount: form?.amount ?? '',
    recipientName: form?.recipientName ?? '',
    recipientEmail: form?.recipientEmail ?? '',
    message: form?.message ?? '',
  };
}

/** True when the amount is a number greater than zero, as the previous issue button required. */
export function canIssue(form) {
  return Number(form?.amount) > 0;
}

/**
 * Which adjustment fields are missing. Amount may be negative (a deduction). Zero is refused.
 * @param {string} amount
 * @param {string} reason
 */
export function adjustmentProblem(amount, reason) {
  const value = String(amount ?? '').trim().replace(/\s/g, '').replace(',', '.');
  const numeric = /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
  return {
    amount: numeric == null || numeric === 0,
    reason: String(reason ?? '').trim().length === 0,
  };
}

/**
 * PUT /shop/admin/giftcards/:id body for a balance change. `adjust` is kroner, the same field as before.
 * @param {string} amount
 * @param {string} reason
 */
export function adjustmentPayload(amount, reason) {
  return { adjust: String(amount ?? '').trim(), reason: String(reason ?? '').trim() };
}

/**
 * Client-side search over code, name, e-mail and order number.
 * @param {object[]} rows
 * @param {string} query
 */
export function filterGiftcards(rows, query) {
  const needle = String(query || '').trim().toLowerCase();
  const list = Array.isArray(rows) ? rows : [];
  if (!needle) return list;
  return list.filter((card) => `${card?.code || ''} ${card?.recipientName || ''} ${card?.recipientEmail || ''} ${card?.orderNumber || ''}`.toLowerCase().includes(needle));
}
