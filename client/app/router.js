/** Hash router for the admin (#/orders/123?tab=refunds): parse, match, navigate, Link, useRoute, leave guard. No dependency. */
import { createElement, useSyncExternalStore } from 'react';
import { hasUnsavedWork } from '../ui/dirty.js';

const win = typeof window === 'undefined' ? null : window;
const listeners = new Set();
let ask = async () => true;
const decode = (part) => { try { return decodeURIComponent(part); } catch { return part; } };

/** '#/orders/1?tab=x' -> { path: '/orders/1', query: { tab: 'x' }, hash: '#/orders/1?tab=x' }. */
export function parseHash(hash = '') {
  const raw = String(hash || '').replace(/^#\/?/, '');
  const cut = raw.indexOf('?');
  const path = `/${(cut < 0 ? raw : raw.slice(0, cut)).split('/').filter(Boolean).map(decode).join('/')}`;
  return { path, query: Object.fromEntries(new URLSearchParams(cut < 0 ? '' : raw.slice(cut + 1))), hash: `#/${raw}` };
}

/** Match '/orders/:id' (or '/marketing/email/templates/*') against a path: the params, or null. */
export function matchPath(pattern, path) {
  const want = pattern.split('/').filter(Boolean);
  const have = path.split('/').filter(Boolean);
  const rest = want[want.length - 1] === '*';
  if (rest ? have.length < want.length - 1 : have.length !== want.length) return null;
  const params = {};
  for (let i = 0; i < want.length; i += 1) {
    if (want[i] === '*') params['*'] = have.slice(i).join('/');
    else if (want[i].startsWith(':')) params[want[i].slice(1)] = have[i];
    else if (want[i] !== have[i]) return null;
  }
  return params;
}

/** Path and query -> '#/path?query' (empty query values are left out). */
export function toHash(path, query = {}) {
  const search = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return `#${path.startsWith('/') ? path : `/${path}`}${search ? `?${search}` : ''}`;
}

let snapshot = parseHash(win ? win.location.hash : '');
let adminPath = null; // the page the shell mounted on: once a host app has left it, the address is the host's
const commit = (hash) => { snapshot = parseHash(hash); for (const fn of [...listeners]) fn(); };
const away = () => adminPath !== null && win.location.pathname !== adminPath;

/** The question asked before leaving unsaved work (the shell installs its ConfirmDialog). */
export const setLeaveAsk = (fn) => { ask = typeof fn === 'function' ? fn : async () => true; };

// Back, forward, links and typed URLs all arrive here; unsaved work can keep the user on the page.
win?.addEventListener('hashchange', async () => {
  const before = snapshot.hash;
  if (win.location.hash === before || away()) return;
  if (hasUnsavedWork() && !(await ask())) return win.history.replaceState(null, '', before);
  commit(win.location.hash);
});

/** Go to '/orders/1' or '#/orders/1'. replace (redirects) skips the guard and the history entry. Off the admin's page it does nothing. */
export function navigate(to, { replace = false } = {}) {
  const hash = String(to).startsWith('#') ? String(to) : `#${to}`;
  if (!win || away()) return;
  if (!replace) win.location.hash = hash;
  else { win.history.replaceState(null, '', `${win.location.pathname}${win.location.search}${hash}`); commit(hash); }
}

/** The current route outside React. */
export const currentRoute = () => snapshot;

/** Listen for route changes. The first listener (the shell mounting) notes the admin's page and re-reads the address: a host app's pushState fires no hashchange. */
export function subscribeRoute(fn) {
  listeners.add(fn);
  if (listeners.size === 1 && win) adminPath = win.location.pathname;
  if (listeners.size === 1 && win && parseHash(win.location.hash).hash !== snapshot.hash) commit(win.location.hash);
  return () => listeners.delete(fn);
}

/** The current route ({ path, query, hash }); the component re-renders when it changes. */
export const useRoute = () => useSyncExternalStore(subscribeRoute, currentRoute, currentRoute);

/** <Link to="/orders/1">: a plain anchor, so middle-click and open-in-new-tab work. */
export function Link({ to, ...rest }) {
  return createElement('a', { ...rest, href: String(to).startsWith('#') ? to : `#${to}` });
}
