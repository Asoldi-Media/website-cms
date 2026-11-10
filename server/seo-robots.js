/**
 * `GET /robots.txt` for a seed with an active `seo` block. Without one, the handler calls `next()` so the
 * site's own `public/robots.txt` is served as before.
 *
 * Public cart and account routes stay allowed: they are public site endpoints, and robots.txt must not
 * disallow one. Only the private admin prefixes are listed.
 */
import express from 'express';
import { canonicalBase, createSeoSeed, isIndexableHost } from './seo-host-guard.js';

/**
 * Prefixes that hold private routes and no public site endpoint.
 * `/api/cms/account` and `/api/cms/cart` are public, so they are not here.
 */
export const PRIVATE_API_PREFIXES = Object.freeze(['/api/cms/admin/', '/api/cms/shop/admin/']);

/**
 * The robots.txt body. LF line endings and a trailing newline. The Sitemap line is present only when
 * `indexable` is true and `canonicalOrigin` is a valid absolute http(s) URL.
 * @param {object} seed
 * @param {{indexable?: boolean}} [options]
 */
export function robotsTxt(seed, { indexable = false } = {}) {
  const lines = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin$',
    'Disallow: /admin/',
    ...PRIVATE_API_PREFIXES.map((prefix) => `Disallow: ${prefix}`),
  ];
  const origin = canonicalBase(seed?.seo?.canonicalOrigin);
  if (indexable && origin) lines.push(`Sitemap: ${origin}/sitemap.xml`);
  return `${lines.join('\n')}\n`;
}

/**
 * Router with `GET /robots.txt`. A router, not a bare function, so a mounted app shows the route.
 * Sets `X-Robots-Tag: noindex` when the request host is not indexable, because this response is sent
 * here and does not pass the host guard mounted after it.
 * @param {{siteSeed?: object, siteSeedPath?: string}} [options]
 */
export function createSeoRobots(options = {}) {
  const seoSeed = createSeoSeed(options);
  const router = express.Router({ caseSensitive: true, strict: true });
  router.get('/robots.txt', (req, res, next) => {
    const seed = seoSeed(req);
    if (!seed) return next();
    const indexable = isIndexableHost(req, seed);
    if (!indexable) res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(robotsTxt(seed, { indexable }));
  });
  return router;
}
