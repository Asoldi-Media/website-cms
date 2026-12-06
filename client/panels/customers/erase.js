/**
 * The erase button may be pressed only when the typed address is the customer's address.
 * Comparison ignores case and surrounding spaces. An empty value never confirms.
 * @param {string} typed
 * @param {string} email
 * @returns {boolean}
 */
export function eraseConfirmed(typed, email) {
  const left = String(typed ?? '').trim().toLowerCase();
  const right = String(email ?? '').trim().toLowerCase();
  return left !== '' && left === right;
}
