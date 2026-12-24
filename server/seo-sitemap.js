/**
 * `GET /sitemap.xml`. Page URLs come from the site's sitemap file, posts and products only when their
 * route is bound. Without an active `seo` block, or without a valid `canonicalOrigin`, the handler calls
 * `next()` so the static file is served as before.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import express from 'express';
import { templateRouteForKind } from './content-pages.js';
import { listContentRoutes, resolveRoutes } from './routes-map.js';
import { createStore } from './store.js';
import { canonicalBase, createSeoSeed, isIndexableHost } from './seo-host-guard.js';

const ORIGIN_TOKEN = '__ASOLDI_SITE_ORIGIN__';
const KIND_FOR_KEY = Object.freeze({
  productIndex: 'product-index',
  product: 'product-page',
  productCategory: 'product-category',
  blogIndex: 'blog-index',
  blogPost: 'blog-post',
  blogCategory: 'blog-category',
});
const POST_KEYS = new Set(['blogIndex', 'blogPost', 'blogCategory']);
const PRODUCT_KEYS = new Set(['productIndex', 'product', 'productCategory']);

function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex) => safeCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec) => safeCode(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function safeCode(code) {
  return Number.isFinite(code) && code >= 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
}

function xmlText(raw) {
  const src = String(raw ?? '');
  let out = '';
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let last = 0;
  let match;
  while ((match = re.exec(src))) {
    out += decodeEntities(src.slice(last, match.index));
    out += match[1];
    last = match.index + match[0].length;
  }
  return (out + decodeEntities(src.slice(last))).trim();
}

function tagText(block, name) {
  const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return match ? xmlText(match[1]) : '';
}

function parsePageXml(xml) {
  const out = [];
  const re = /<url\b[^>]*>([\s\S]*?)<\/url>/gi;
  let match;
  const source = String(xml || '').replace(/<!--[sS]*?-->/g, '');
  while ((match = re.exec(source))) {
    const loc = tagText(match[1], 'loc');
    if (!loc) continue;
    out.push({
      loc,
      lastmod: tagText(match[1], 'lastmod'),
      changefreq: tagText(match[1], 'changefreq'),
      priority: tagText(match[1], 'priority'),
    });
  }
  return out;
}

function cleanPath(value) {
  let path = String(value || '').split(/[?#]/)[0];
  if (!path.startsWith('/') || path.startsWith('//')) return '';
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (path.split('/').includes('..')) return '';
  return path || '/';
}

function decodePath(path) {
  return path.split('/').map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  }).join('/');
}

/** Pathname of a loc: an absolute URL, a path, or a path after an origin placeholder. */
function routeFromLoc(loc) {
  const text = String(loc || '').trim();
  const tokenAt = text.indexOf(ORIGIN_TOKEN);
  if (tokenAt >= 0) return cleanPath(text.slice(tokenAt + ORIGIN_TOKEN.length) || '/');
  if (/^https?:\/\//i.test(text)) {
    try {
      return cleanPath(new URL(text).pathname);
    } catch {
      return '';
    }
  }
  return text.startsWith('/') ? cleanPath(text) : '';
}

function safePublicFile(publicPath, name) {
  if (!publicPath) return '';
  const base = basename(String(name || ''));
  if (!base || base === '.' || base === '..') return '';
  const root = resolve(publicPath);
  const full = resolve(root, base);
  return full === join(root, base) ? full : '';
}

function pagesFile(publicPath, seed) {
  const named = safePublicFile(publicPath, seed?.seo?.sitemap?.pagesFile || 'sitemap-pages.xml');
  if (named && existsSync(named)) return named;
  const fallback = safePublicFile(publicPath, 'sitemap.xml');
  if (fallback && existsSync(fallback)) return fallback;
  return '';
}

function pageRules(seed) {
  const rules = new Map();
  const pages = Array.isArray(seed?.seo?.pages) ? seed.seo.pages : [];
  for (const page of pages) {
    const route = routeFromLoc(page?.route);
    if (route) rules.set(decodePath(route), page);
  }
  return rules;
}

function dropped(rule) {
  return !!rule && (rule.indexable === false || rule.sample === true);
}

function formatLastmod(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function newest(values) {
  let best = '';
  let bestTime = -Infinity;
  for (const value of values) {
    const time = Date.parse(value);
    if (Number.isFinite(time) && time > bestTime) {
      bestTime = time;
      best = value;
    }
  }
  return best;
}

function includeKey(seed, key) {
  const sitemap = seed?.seo?.sitemap;
  if (POST_KEYS.has(key) && sitemap?.includePosts === false) return false;
  if (PRODUCT_KEYS.has(key) && sitemap?.includeProducts === false) return false;
  return true;
}

function isBound(seed, key) {
  const routes = resolveRoutes(seed);
  if (routes) return typeof routes[key] === 'string';
  const kind = KIND_FOR_KEY[key];
  return Boolean(kind && templateRouteForKind(seed, kind));
}

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]));
}

function renderXml(entries) {
  const urls = entries.map((entry) => {
    const parts = [`<loc>${xmlEscape(entry.loc)}</loc>`];
    if (entry.lastmod) parts.push(`<lastmod>${xmlEscape(entry.lastmod)}</lastmod>`);
    if (entry.changefreq) parts.push(`<changefreq>${xmlEscape(entry.changefreq)}</changefreq>`);
    if (entry.priority) parts.push(`<priority>${xmlEscape(entry.priority)}</priority>`);
    return `<url>${parts.join('')}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

function pageEntries(seed, publicPath) {
  const rules = pageRules(seed);
  const file = pagesFile(publicPath, seed);
  if (!file) {
    const out = [];
    for (const page of Array.isArray(seed?.seo?.pages) ? seed.seo.pages : []) {
      if (dropped(page)) continue;
      const path = routeFromLoc(page?.route);
      if (path) out.push({ path, lastmod: '', changefreq: '', priority: '' });
    }
    return out;
  }
  let xml;
  try {
    xml = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const row of parsePageXml(xml)) {
    const path = routeFromLoc(row.loc);
    if (!path || dropped(rules.get(decodePath(path)))) continue;
    out.push({
      path,
      lastmod: formatLastmod(row.lastmod),
      changefreq: String(row.changefreq || '').trim(),
      priority: String(row.priority || '').trim(),
    });
  }
  return out;
}

function extraEntries(extraPaths) {
  const out = [];
  for (const value of Array.isArray(extraPaths) ? extraPaths : []) {
    const path = cleanPath(value);
    if (path) out.push({ path, lastmod: '', changefreq: '', priority: '' });
  }
  return out;
}

function contentEntries(seed, store) {
  const rules = pageRules(seed);
  const kept = [];
  for (const row of listContentRoutes(seed, store)) {
    if (!includeKey(seed, row.key) || !isBound(seed, row.key)) continue;
    // A category with fewer than two public posts is noindex, so it stays out of the sitemap.
    if (row.key === 'blogCategory' && !(Number(row.count) >= 2)) continue;
    const path = cleanPath(row.path);
    if (!path || dropped(rules.get(decodePath(path)))) continue;
    kept.push({ key: row.key, path, updatedAt: row.updatedAt });
  }
  const productDates = kept.filter((row) => row.key === 'product').map((row) => row.updatedAt);
  const postDates = kept.filter((row) => row.key === 'blogPost').map((row) => row.updatedAt);
  return kept.map((row) => {
    let updatedAt = row.updatedAt;
    if (row.key === 'productIndex') updatedAt = newest(productDates);
    if (row.key === 'blogIndex') updatedAt = newest(postDates);
    return { path: row.path, lastmod: formatLastmod(updatedAt), changefreq: '', priority: '' };
  });
}

/**
 * Sitemap XML for a seed. Reads the pages file when `publicPath` is set. Everything else is pure.
 * @param {{seed?: object, publicPath?: string, store?: object}} options
 */
export function buildSitemapXml({ seed, publicPath = '', store = null, extraPaths = [] } = {}) {
  const origin = canonicalBase(seed?.seo?.canonicalOrigin);
  if (!origin) return '';
  const seen = new Set();
  const entries = [];
  for (const row of [...pageEntries(seed, publicPath), ...contentEntries(seed, store), ...extraEntries(extraPaths)]) {
    const key = decodePath(row.path);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      loc: `${origin}${row.path}`,
      lastmod: row.lastmod,
      changefreq: row.changefreq,
      priority: row.priority,
    });
  }
  return renderXml(entries);
}

function fileStamp(file) {
  if (!file) return 'none';
  try {
    const st = statSync(file);
    return `${file}:${st.mtimeMs}:${st.size}`;
  } catch {
    return `${file}:none`;
  }
}

function dataStamp(dataPath) {
  if (!dataPath) return '';
  return ['posts.json', 'products.json', 'categories.json'].map((name) => fileStamp(join(dataPath, 'cms', name))).join('|');
}

/**
 * Router with `GET /sitemap.xml`, plus `router.invalidate()`. The body is cached for `ttlMs` and rebuilt
 * sooner when `createSeoSeed` returns a different seed object, the pages file or (with `dataPath`) the content
 * files change, or after `invalidate()`.
 * @param {{siteSeed?: object, siteSeedPath?: string, publicPath?: string, store?: object, dataPath?: string, ttlMs?: number, clock?: () => number}} [options]
 */
export function createSeoSitemap({ siteSeed, siteSeedPath, publicPath = '', store = null, dataPath = '', ttlMs = 600000, clock = Date.now, partnerPath = null } = {}) {
  const seoSeed = createSeoSeed({ siteSeed, siteSeedPath });
  const db = store || (dataPath ? createStore(dataPath) : null);
  let cache = null;
  const router = express.Router({ caseSensitive: true, strict: true });
  router.get('/sitemap.xml', (req, res, next) => {
    const seed = seoSeed(req);
    if (!seed || !canonicalBase(seed.seo?.canonicalOrigin)) return next();
    const partner = typeof partnerPath === 'function' ? String(partnerPath(seed) || '') : '';
    const stamp = `${fileStamp(pagesFile(publicPath, seed))}|${dataStamp(dataPath)}|${partner}`;
    const now = Number(clock());
    // createSeoSeed returns a new object only when the seed file changed, so identity sees routes and language too.
    if (!cache || cache.seed !== seed || cache.stamp !== stamp || !(now - cache.at < ttlMs)) {
      cache = { seed, stamp, at: now, body: buildSitemapXml({ seed, publicPath, store: db, extraPaths: partner ? [partner] : [] }) };
    }
    if (!isIndexableHost(req, seed)) res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(cache.body);
  });
  router.invalidate = () => {
    cache = null;
  };
  return router;
}
