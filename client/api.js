/**
 * The one fetch wrapper for the admin. Every panel calls the CMS API through it:
 *  - adds the session token (Authorization: Bearer) and JSON headers;
 *  - 401 -> clears the session and calls onUnauthorized (back to sign-in);
 *  - 403 { code: "feature_off" } -> toast "Ikke aktivert" and onFeatureOff (refresh features);
 *  - any other error -> toast with the server's message, then throws ApiError.
 * Pass { quiet: true } to handle errors yourself without a toast.
 */
import { notify } from './ui/toast-bus.js';

export const API_BASE = '/api/cms';
const TOKEN_KEY = 'adminToken';

/** Error thrown for a non-2xx response: status, code and the parsed body. */
export class ApiError extends Error {
  constructor(message, { status = 0, code = '', body = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function defaultStorage() {
  try {
    return globalThis.localStorage || null;
  }
  catch {
    return null;
  }
}

const config = {
  base: API_BASE,
  fetch: (...args) => globalThis.fetch(...args),
  storage: defaultStorage,
  onUnauthorized: () => {},
  onFeatureOff: () => {},
  toast: notify,
};

/** Override hooks (the shell sets onUnauthorized and onFeatureOff; tests inject fetch and storage). */
export function configureApi(options = {}) {
  for (const key of Object.keys(options)) {
    if (key in config && options[key] !== undefined) config[key] = options[key];
  }
}

/** The stored session token, or ''. */
export function getToken() {
  try {
    return config.storage()?.getItem(TOKEN_KEY) || '';
  }
  catch {
    return '';
  }
}

/** Store or clear (empty value) the session token. */
export function setToken(token) {
  try {
    const store = config.storage();
    if (!store) return;
    if (token) store.setItem(TOKEN_KEY, token);
    else store.removeItem(TOKEN_KEY);
  }
  catch {
    /* private mode */
  }
}

/** Plain-language message for a failed request (Norwegian; the shell's i18n replaces it later). */
export function errorMessage(status, body) {
  if (body && typeof body.message === 'string' && body.message.trim()) return body.message.trim();
  if (status === 0) return 'Fikk ikke kontakt med serveren. Sjekk nettet og prøv igjen.';
  if (status === 404) return 'Fant ikke det du ba om.';
  if (status === 409) return 'Noen andre har endret dette. Last inn siden på nytt.';
  if (status === 413) return 'Filen er for stor.';
  if (status === 429) return 'For mange forsøk. Vent litt og prøv igjen.';
  if (status >= 500) return 'Noe gikk galt hos oss. Prøv igjen om litt.';
  return `Forespørselen feilet (${status}).`;
}

/**
 * Call the CMS API.
 * @param {string} method GET, POST, PUT, PATCH or DELETE
 * @param {string} path path under /api/cms, e.g. '/shop/admin/orders?page=2'
 * @param {object|FormData|string} [body] JSON body, FormData (upload) or text
 * @param {{quiet?: boolean, raw?: boolean, headers?: object, signal?: AbortSignal}} [options]
 * @returns {Promise<any>} parsed JSON (or text, or the Response when raw)
 */
export async function apiRequest(method, path, body, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (typeof FormData !== 'undefined' && body instanceof FormData) payload = body;
  else if (typeof body === 'string') {
    payload = body;
    headers['Content-Type'] = headers['Content-Type'] || 'text/plain';
  }
  else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await config.fetch(`${config.base}${path}`, { method, headers, body: payload, signal: options.signal });
  }
  catch (error) {
    if (error?.name === 'AbortError') throw error;
    const message = errorMessage(0);
    if (!options.quiet) config.toast({ tone: 'danger', message });
    throw new ApiError(message, { status: 0, code: 'network' });
  }
  if (options.raw && res.ok) return res;
  const type = res.headers?.get?.('content-type') || '';
  const data = type.includes('application/json') ? await res.json().catch(() => null) : await res.text().catch(() => '');
  if (res.ok) return data;
  const json = data && typeof data === 'object' ? data : null;
  const code = json?.code || '';
  if (res.status === 401) {
    setToken('');
    config.onUnauthorized({ path });
    throw new ApiError(json?.message || 'Du er logget ut.', { status: 401, code: 'unauthorized', body: json });
  }
  if (res.status === 403 && code === 'feature_off') {
    const message = 'Denne funksjonen er ikke aktivert for nettsiden.';
    if (!options.quiet) config.toast({ tone: 'warning', message });
    config.onFeatureOff({ key: json?.key || '', path });
    throw new ApiError(message, { status: 403, code, body: json });
  }
  const message = errorMessage(res.status, json);
  if (!options.quiet) config.toast({ tone: 'danger', message });
  throw new ApiError(message, { status: res.status, code, body: json });
}

/** Shorthands: api.get(path), api.post(path, body), api.put, api.patch, api.del. */
export const api = {
  get: (path, options) => apiRequest('GET', path, undefined, options),
  post: (path, body, options) => apiRequest('POST', path, body, options),
  put: (path, body, options) => apiRequest('PUT', path, body, options),
  patch: (path, body, options) => apiRequest('PATCH', path, body, options),
  del: (path, options) => apiRequest('DELETE', path, undefined, options),
  request: apiRequest,
};
