/**
 * Host rules for the SEO block. Every SEO middleware asks `createSeoSeed` first and leaves the response
 * alone when the seed has no active `seo` block. A staging host is never indexable.
 */
import { existsSync, statSync } from 'node:fs';
import { domainToASCII } from 'node:url';
import { loadSiteSeed, siteSeedFileCandidates } from './site-seed.js';

/** `seo` block version this CMS reads. */
export const SEO_BLOCK_VERSION = 1;

/** Hosts under these suffixes are staging and stay `noindex`. */
export const STAGING_HOST_SUFFIXES = Object.freeze(['.hostingersite.com', '.localhost']);

/** These hosts are staging even when a seed lists them as indexable. */
export const STAGING_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function plainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * True when the seed carries an `seo` object whose `version` is an integer of at least `SEO_BLOCK_VERSION`.
 * A version 1 seed never does: `normalizeSiteSeed` drops the block.
 * @param {object} [seed]
 */
export function seoActive(seed) {
  if (!plainObject(seed?.seo)) return false;
  const version = Number(seed.seo.version);
  return Number.isInteger(version) && version >= SEO_BLOCK_VERSION;
}

/**
 * True when `value` is an absolute http(s) URL with a host.
 * @param {unknown} value
 */
export function isHttpOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/**
 * `value` as an origin with no path and no trailing slash, or '' when it is not an absolute http(s) URL.
 * @param {unknown} value
 */
export function canonicalBase(value) {
  if (!isHttpOrigin(value)) return '';
  return new URL(String(value).trim()).origin;
}

function hasHighChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) >= 0x80) return true;
  }
  return false;
}

/** UTF-8 bytes that arrived as latin1 (what Node's HTTP parser does) become Unicode again. */
function recoverUtf8(value) {
  if (!hasHighChar(value)) return value;
  const decoded = Buffer.from(value, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? value : decoded;
}

function stripPort(host) {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end > 0 ? host.slice(0, end + 1) : host;
  }
  const colon = host.lastIndexOf(':');
  if (colon <= 0 || host.indexOf(':') !== colon) return host;
  return /^\d+$/.test(host.slice(colon + 1)) ? host.slice(0, colon) : host;
}

/**
 * One host: the first comma-separated value, trimmed, with a UTF-8-as-latin1 value decoded first, then lower-cased,
 * port removed (`[::1]:3000` stays `[::1]`), one trailing dot removed, then `domainToASCII`. '' when empty or invalid.
 * @param {unknown} value
 */
export function normalizeHost(value) {
  let host = recoverUtf8(String(value ?? '').split(',')[0].trim()).trim().toLowerCase();
  if (!host) return '';
  host = stripPort(host);
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host) return '';
  try {
    return domainToASCII(host) || '';
  } catch {
    return '';
  }
}

function headerValue(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return '';
  const want = name.toLowerCase();
  let raw = headers[want];
  if (raw == null) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === want) {
        raw = value;
        break;
      }
    }
  }
  if (Array.isArray(raw)) return raw.map((part) => String(part ?? '')).join(',');
  return raw == null ? '' : String(raw);
}

/**
 * The request host: `x-forwarded-host` when that header is non-empty, otherwise `host`.
 * Works on an Express request and on a plain `{ headers }` object.
 * @param {{headers?: object}} [req]
 */
export function requestHost(req) {
  const forwarded = headerValue(req, 'x-forwarded-host');
  if (forwarded.trim()) return normalizeHost(forwarded);
  return normalizeHost(headerValue(req, 'host'));
}

function isStagingHost(host) {
  if (!host) return false;
  if (STAGING_HOSTS.includes(host)) return true;
  if (STAGING_HOST_SUFFIXES.some((suffix) => host.length > suffix.length && host.endsWith(suffix))) return true;
  if (host.startsWith('www.')) return isStagingHost(host.slice(4));
  return false;
}

function comparableHost(host, ignoreWww) {
  const normalized = normalizeHost(host);
  if (!normalized) return '';
  return ignoreWww && normalized.startsWith('www.') ? normalized.slice(4) : normalized;
}

/**
 * Whether this request may be indexed. With no active `seo` block the answer is true (no opinion).
 * Otherwise false when `canonicalOrigin` is not an absolute http(s) URL, or the host is empty or staging.
 * A listed host matches the apex and `www.` form unless `wwwEqualsApex` is false. Punycode and Unicode both match.
 * @param {{headers?: object}} req
 * @param {object} [seed]
 */
export function isIndexableHost(req, seed) {
  if (!seoActive(seed)) return true;
  if (!isHttpOrigin(seed.seo.canonicalOrigin)) return false;
  const host = requestHost(req);
  if (!host || isStagingHost(host)) return false;
  const ignoreWww = seed.seo.wwwEqualsApex !== false;
  const want = comparableHost(host, ignoreWww);
  if (!want) return false;
  const allowed = new Set();
  const listed = Array.isArray(seed.seo.indexableHosts) ? seed.seo.indexableHosts : [];
  for (const entry of listed) {
    const next = comparableHost(entry, ignoreWww);
    if (next) allowed.add(next);
  }
  try {
    const originHost = comparableHost(new URL(String(seed.seo.canonicalOrigin).trim()).host, ignoreWww);
    if (originHost) allowed.add(originHost);
  } catch {
    /* canonicalOrigin was already checked */
  }
  return allowed.has(want);
}

function firstSeedFile(siteSeedPath) {
  for (const candidate of siteSeedFileCandidates({ siteSeedPath })) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      /* try the next candidate */
    }
  }
  return '';
}

/**
 * `seoSeed(req)` returns the normalized seed when its `seo` block is active, otherwise null.
 * An object in `siteSeed` is normalized once. Otherwise the first existing seed file is re-read, through
 * `loadSiteSeed`, only when its path, `mtimeMs` or size changed.
 * @param {{siteSeed?: object, siteSeedPath?: string}} [options]
 */
export function createSeoSeed({ siteSeed, siteSeedPath } = {}) {
  if (plainObject(siteSeed)) {
    const normalized = loadSiteSeed({ siteSeed });
    const active = seoActive(normalized) ? normalized : null;
    return function seoSeed() {
      return active;
    };
  }
  let cached = { file: '', mtimeMs: -1, size: -1, seed: null };
  return function seoSeed() {
    const file = firstSeedFile(siteSeedPath);
    if (!file) {
      cached = { file: '', mtimeMs: -1, size: -1, seed: null };
      return null;
    }
    let st;
    try {
      st = statSync(file);
    } catch {
      return null;
    }
    if (cached.file === file && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.seed;
    const loaded = loadSiteSeed({ siteSeedPath });
    const active = seoActive(loaded) ? loaded : null;
    cached = { file, mtimeMs: st.mtimeMs, size: st.size, seed: active };
    return active;
  };
}

/**
 * Middleware: an active `seo` block on a non-indexable host sets `X-Robots-Tag: noindex`, then continues.
 * Every method and path. With no active block the response is left untouched.
 * @param {{siteSeed?: object, siteSeedPath?: string}} [options]
 */
export function createSeoHostGuard(options = {}) {
  const seoSeed = createSeoSeed(options);
  return function seoHostGuard(req, res, next) {
    const seed = seoSeed(req);
    if (!seed) return next();
    if (!isIndexableHost(req, seed)) res.setHeader('X-Robots-Tag', 'noindex');
    return next();
  };
}
