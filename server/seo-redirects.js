/**
 * The one redirect registry: `seo.redirects`. Exact paths win over `:param` patterns.
 * Nothing redirects unless the seed has an active `seo` block.
 */
import { seoRedirectErrors } from './capabilities.js';
import { createSeoSeed, seoActive } from './seo-host-guard.js';

function decodeSeg(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function segmentsOf(pathname) {
  let path = String(pathname || '/').split(/[?#]/)[0];
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return path.split('/').filter(Boolean).map(decodeSeg);
}

function usableRedirects(redirects) {
  if (!Array.isArray(redirects)) return [];
  const bad = new Set();
  for (const error of seoRedirectErrors(redirects)) {
    const match = /^seo\.redirects\[(\d+)\]/.exec(error);
    if (match) bad.add(Number(match[1]));
  }
  return redirects.filter((entry, index) => entry && !bad.has(index));
}

function isPattern(from) {
  return segmentsOf(from).some((part) => part.startsWith(':') && part.length > 1);
}

function matchEntry(entry, requestSegments) {
  const parts = segmentsOf(entry.from);
  if (parts.length !== requestSegments.length) return null;
  const params = {};
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.startsWith(':') && part.length > 1) {
      if (!requestSegments[i]) return null;
      params[part.slice(1)] = requestSegments[i];
    } else if (part !== requestSegments[i]) return null;
  }
  return params;
}

function encodeSegment(segment) {
  if (!segment || /^[\w.~:@!$&'()*+,;=%-]*$/.test(segment)) return segment;
  return encodeURIComponent(segment);
}

function fillPath(path, params) {
  return path.split('/').map((segment) => {
    if (segment.startsWith(':') && Object.prototype.hasOwnProperty.call(params, segment.slice(1))) {
      return encodeURIComponent(params[segment.slice(1)]);
    }
    return encodeSegment(segment);
  }).join('/');
}

function buildLocation(to, params, search) {
  const absolute = /^https?:\/\//i.test(to);
  let path;
  let existing;
  let origin = '';
  let hash = '';
  if (absolute) {
    const url = new URL(to);
    origin = url.origin;
    path = url.pathname;
    existing = url.search;
    hash = url.hash;
  } else {
    const query = to.indexOf('?');
    path = query === -1 ? to : to.slice(0, query);
    existing = query === -1 ? '' : to.slice(query);
  }
  let location = `${origin}${fillPath(path, params)}`;
  if (existing) location += existing;
  else if (search && search !== '?') location += search.startsWith('?') ? search : `?${search}`;
  return location + hash;
}

function samePath(pathname, location) {
  if (/^https?:\/\//i.test(location)) return false;
  return segmentsOf(pathname).join('/') === segmentsOf(location).join('/');
}

/** Percent-encode what a header cannot carry (anything outside printable ASCII). */
function headerSafe(value) {
  if (!value) return value;
  return String(value).replace(/[^!-~]/gu, (ch) => {
    try {
      return encodeURIComponent(ch);
    } catch {
      return '';
    }
  });
}

/**
 * The redirect a request path would get, or null. Pure. Entries `seoRedirectErrors` reports are ignored.
 * The request query is kept unless the target already has one. Never returns a redirect to the same path.
 * @param {object} seed
 * @param {{pathname?: string, search?: string}} request
 * @returns {{status: number, location: string}|null}
 */
export function resolveSeoRedirect(seed, { pathname = '/', search = '' } = {}) {
  if (!seoActive(seed)) return null;
  const requestSegments = segmentsOf(pathname);
  const entries = usableRedirects(seed.seo.redirects);
  const exact = entries.filter((entry) => !isPattern(entry.from));
  const patterns = entries.filter((entry) => isPattern(entry.from));
  let hit = null;
  let params = null;
  for (const entry of exact) {
    params = matchEntry(entry, requestSegments);
    if (params) {
      hit = entry;
      break;
    }
  }
  if (!hit) {
    for (const entry of patterns) {
      params = matchEntry(entry, requestSegments);
      if (params) {
        hit = entry;
        break;
      }
    }
  }
  if (!hit) return null;
  const location = headerSafe(buildLocation(String(hit.to), params, search));
  if (!location || samePath(pathname, location)) return null;
  return { status: hit.status === 302 ? 302 : 301, location };
}

/**
 * Middleware for GET and HEAD. Skips a path whose first segment is `api` or `admin`.
 * With no active `seo` block, calls `next()` without touching the response.
 * @param {{siteSeed?: object, siteSeedPath?: string}} [options]
 */
export function createSeoRedirects(options = {}) {
  const seoSeed = createSeoSeed(options);
  return function seoRedirects(req, res, next) {
    const seed = seoSeed(req);
    if (!seed) return next();
    const method = String(req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return next();
    const raw = String(req.originalUrl || req.url || '/');
    const queryAt = raw.indexOf('?');
    const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
    const search = queryAt === -1 ? '' : raw.slice(queryAt);
    const first = (segmentsOf(pathname)[0] || '').toLowerCase();
    if (first === 'api' || first === 'admin') return next();
    const hit = resolveSeoRedirect(seed, { pathname, search });
    if (!hit) return next();
    res.statusCode = hit.status;
    res.setHeader('Location', hit.location);
    res.end();
  };
}
