/**
 * Toast queue outside React, so api.js and plain modules can show a message. ToastProvider
 * (Toast.jsx) subscribes and renders. Messages without a provider are kept (up to 20) until one
 * subscribes.
 */

let nextId = 1;
const listeners = new Set();
const pending = [];
const TONES = ['info', 'success', 'warning', 'danger'];

/** Normalise a toast: { id, tone, message, timeoutMs }. Errors stay longer and are announced assertively. */
export function makeToast(input) {
  const raw = typeof input === 'string' ? { message: input } : input || {};
  const tone = TONES.includes(raw.tone) ? raw.tone : 'info';
  return {
    id: raw.id || `t${nextId++}`,
    tone,
    message: String(raw.message || ''),
    timeoutMs: Number.isFinite(raw.timeoutMs) ? raw.timeoutMs : tone === 'danger' ? 8000 : 4000,
  };
}

/** Show a toast (string or { tone, message, timeoutMs }). Returns its id. */
export function notify(input) {
  const toast = makeToast(input);
  if (!toast.message) return null;
  if (!listeners.size) {
    pending.push(toast);
    if (pending.length > 20) pending.shift();
  }
  for (const fn of listeners) fn(toast);
  return toast.id;
}

/** Subscribe to toasts; pending ones are delivered at once. Returns an unsubscribe function. */
export function subscribeToasts(fn) {
  listeners.add(fn);
  while (pending.length) fn(pending.shift());
  return () => listeners.delete(fn);
}
