/**
 * Admin session helpers shared by the shell and the panels: the bearer header for panels that
 * still call fetch themselves, the Stripe/PayPal return mapping, and sign-in / password calls,
 * whose 401 means "wrong password" rather than "signed out" (so they skip api.js).
 */
import { API_BASE, getToken } from '../api.js';

/** { Authorization: 'Bearer …' } for the stored session, or {}. One stable function for every panel. */
export function authHeaders() {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Stripe and PayPal onboarding return to /admin?payments=stripe. The admin shows that on
 * #/settings/payments: returns the URL to replace the current one with, or null.
 */
export function paymentsReturnUrl(location) {
  const search = new URLSearchParams(location?.search || '');
  if (!search.has('payments')) return null;
  search.delete('payments');
  const rest = search.toString();
  return `${location.pathname || '/admin'}${rest ? `?${rest}` : ''}#/settings/payments`;
}

async function post(path, body, fetchImpl, headers = {}) {
  let res;
  try {
    res = await fetchImpl(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }
  catch {
    return { ok: false, status: 0, data: {} };
  }
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data: data && typeof data === 'object' ? data : {} };
}

/** POST /admin/login. Resolves { ok, status, data } and never throws. */
export function signIn(username, password, fetchImpl = (...args) => globalThis.fetch(...args)) {
  return post('/admin/login', { username, password }, fetchImpl);
}

/** POST /admin/change-password for the signed-in user. Resolves { ok, status, data }. */
export function changePassword(currentPassword, newPassword, fetchImpl = (...args) => globalThis.fetch(...args)) {
  return post('/admin/change-password', { currentPassword, newPassword }, fetchImpl, authHeaders());
}

/** i18n key for a failed sign-in or password change, from the HTTP status. */
export function authErrorKey(kind, status) {
  if (status === 0) return 'error.network';
  if (status === 429) return 'error.tooMany';
  if (kind === 'login') return status === 401 || status === 400 ? 'login.failed' : 'error.server';
  if (status === 401) return 'password.wrongCurrent';
  if (status === 400) return 'password.rule';
  return 'error.server';
}
