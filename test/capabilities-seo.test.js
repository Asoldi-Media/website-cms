// SEO capabilities. Negative control: the new feeler exports throw ERR_MODULE_NOT_FOUND on the base tree.
// A check that added redirect errors for a seed with no seo block would fail the deep-equal below.
// Mounting the robots and sitemap factories as bare functions would fail stackHandles.
// The checks are append-only on purpose: a later release that appends a slot, an endpoint or a key still passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SEO_FEELERS, checkCmsSeedCompatibility, cmsCapabilities, seoRedirectErrors } from '../server/capabilities.js';
import { applyHead, buildContentHead } from '../server/seo-head.js';
import { createSeoHostGuard, isIndexableHost } from '../server/seo-host-guard.js';
import { createSeoRedirects } from '../server/seo-redirects.js';
import { createSeoRobots } from '../server/seo-robots.js';
import { createSeoSitemap } from '../server/seo-sitemap.js';

const EARLIER_KEYS = [
  'contractVersion', 'packageVersion', 'formPurposes', 'destinationTypes', 'seedDestinationTypes', 'pageKinds',
  'leadSchema', 'inboxSchema', 'schemaKeys', 'slots', 'slotAttr', 'whenAttr', 'injectOrder', 'content',
  'publicEndpoints', 'adminEndpoints', 'seedVersion', 'attributes', 'commands', 'regions', 'whenValues',
  'routeKeys', 'funnelModes', 'shopModes', 'seoFeelers',
];
const SEO_FEELER_NAMES = ['seo.contentHead', 'seo.sitemap', 'seo.robots', 'seo.hostGuard', 'seo.redirects'];

function stackHandles(stack, method, path) {
  for (const layer of stack || []) {
    if (!layer.match(path)) continue;
    if (layer.route) {
      if (layer.route._handles_method(method.toLowerCase())) return true;
      continue;
    }
    if (layer.handle && Array.isArray(layer.handle.stack)) {
      const rest = path.slice(layer.path.length) || '/';
      if (stackHandles(layer.handle.stack, method, rest.startsWith('/') ? rest : `/${rest}`)) return true;
    }
  }
  return false;
}

test('cmsCapabilities keeps every earlier key and appends seo', () => {
  const caps = cmsCapabilities();
  const keys = Object.keys(caps);
  assert.deepEqual(keys.slice(0, EARLIER_KEYS.length), EARLIER_KEYS);
  assert.ok(keys.indexOf('seo') >= EARLIER_KEYS.length);
  assert.deepEqual(SEO_FEELERS, SEO_FEELER_NAMES);
  assert.deepEqual(caps.seoFeelers, SEO_FEELER_NAMES);
  assert.equal(caps.seo.seedVersion, 1);
  // Append-only: these five come first; a later release may add feelers after them.
  assert.deepEqual(caps.seo.feelers.slice(0, 5), ['contentHead', 'sitemap', 'robots', 'hostGuard', 'redirects']);
  assert.equal(new Set(caps.seo.feelers).size, caps.seo.feelers.length);
  assert.equal(caps.seo.feelers.every((name) => !name.startsWith('seo.')), true);
  assert.equal(typeof buildContentHead, 'function');
  assert.equal(typeof applyHead, 'function');
  assert.equal(typeof createSeoSitemap, 'function');
  assert.equal(typeof createSeoRobots, 'function');
  assert.equal(typeof createSeoHostGuard, 'function');
  assert.equal(typeof isIndexableHost, 'function');
  assert.equal(typeof createSeoRedirects, 'function');
  const app = express();
  app.use(createSeoRobots({ siteSeed: { version: 2 } }));
  app.use(createSeoSitemap({ siteSeed: { version: 2 } }));
  assert.equal(stackHandles(app._router.stack, 'GET', '/robots.txt'), true);
  assert.equal(stackHandles(app._router.stack, 'GET', '/sitemap.xml'), true);
});

test('seoRedirectErrors names the bad entry and ignores a valid list', () => {
  assert.deepEqual(seoRedirectErrors(null), ['seo.redirects is not an array']);
  assert.deepEqual(seoRedirectErrors(['nope']), ['seo.redirects[0] is not an object']);
  const errors = seoRedirectErrors([
    { from: 'about', to: '/om-oss' },
    { from: '/gone', to: 'not a url' },
    { from: '/old', to: '/new', status: 307 },
    { from: '/same', to: '/same' },
    { from: '/blog/:slug', to: '/blogg/:id' },
    { from: '/a', to: '/b' },
    { from: '/a', to: '/c' },
  ]);
  assert.equal(errors.includes('seo.redirects[0] from is not a site path'), true);
  assert.equal(errors.includes('seo.redirects[1] to is not a site path or http(s) URL'), true);
  assert.equal(errors.includes('seo.redirects[2] status 307 is not 301 or 302'), true);
  assert.equal(errors.includes('seo.redirects[3] from and to are the same'), true);
  assert.equal(errors.includes('seo.redirects[4] to uses :id which is not in from'), true);
  assert.equal(errors.includes('seo.redirects[6] from is repeated'), true);
  assert.deepEqual(seoRedirectErrors([
    { from: '/blog/:slug', to: '/blogg/:slug' },
    { from: '/out', to: 'https://example.com/there' },
    { from: '/plain', to: '/other' },
  ]), []);
});

test('checkCmsSeedCompatibility reports redirects only when the seed has them', () => {
  const plain = { version: 2, site: { name: 'Northwind Pantry' } };
  const once = checkCmsSeedCompatibility(plain);
  const twice = checkCmsSeedCompatibility(JSON.parse(JSON.stringify(plain)));
  assert.deepEqual(once, twice);
  assert.equal(once.errors.some((error) => String(error).includes('redirect')), false);
  const bad = checkCmsSeedCompatibility({ version: 2, seo: { version: 1, redirects: [{ from: '/old', to: '/new', status: 307 }] } });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.includes('seo.redirects[0] status 307 is not 301 or 302'), true);
  const good = checkCmsSeedCompatibility({ version: 2, seo: { redirects: [{ from: '/about-us', to: '/om-oss' }] } });
  assert.equal(good.errors.some((error) => String(error).includes('seo.redirects')), false);
});
