import test from 'node:test';
import assert from 'node:assert/strict';
import { api, browser, withShop } from './_shop-harness.js';
import { resolveFeatures } from '../server/features.js';

/** site-config with a feature tree for a set of services and an agency spec. */
function siteConfig({ services, tierId = 'tier-1-standard', spec = {}, enforcement = 'log' }) {
  const resolved = resolveFeatures({ services, tierId, spec });
  const eff = (key) => resolved.effective.has(key);
  return {
    name: 'Butikk',
    features: { users: true, ecommerce: eff('shop'), blog: eff('blog'), analytics: eff('analytics') },
    ecommerceCatalogType: eff('shop') ? 'normal' : null,
    featureTree: { v: 1, registryVersion: '2.3.0', rev: 3, plan: tierId, services: resolved.services, entitled: [...resolved.entitled], defaults: spec.defaults || {}, values: resolved.values, locks: spec.locks || [] },
    featureEnforcement: enforcement,
  };
}

async function useConfig(hub, base, config) {
  hub.siteConfig = config;
  assert.equal((await fetch(`${base}/config`)).status, 200);
}

const ECOM = ['site', 'changes', 'blog', 'ecom'];

test('SP-1 switching shop.discounts off takes Rabatter out of the tree and /cart/code answers 404 on the next request', async () => {
  await withShop(async ({ base, hub, admin }) => {
    await useConfig(hub, base, siteConfig({ services: ECOM, enforcement: 'on' }));
    const before = await api(base, admin, 'GET', '/features');
    assert.equal(before.data.effective['shop.discounts'], true);
    assert.notEqual((await browser(base).post('/cart/code', { code: 'NOPE' })).status, 404, 'the route answers while discounts are on');
    const saved = await api(base, admin, 'PUT', '/features', { rev: before.data.rev, set: { 'shop.discounts': false } });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.effective['shop.discounts'], undefined, 'the nav reads this tree, so Rabatter is gone');
    assert.equal((await browser(base).post('/cart/code', { code: 'NOPE' })).status, 404, 'within one request');
  });
});

test('SP-2 the shop status offers every mode with checkout and only the display catalog without it', async () => {
  await withShop(async ({ base, hub, admin }) => {
    await useConfig(hub, base, siteConfig({ services: ECOM }));
    const full = await api(base, admin, 'GET', '/shop/admin/mode');
    assert.deepEqual(full.data.allowed, ['sell', 'closed', 'display']);
    await useConfig(hub, base, siteConfig({ services: ['site', 'changes', 'blog'], spec: { defaults: { shop: true } } }));
    const display = await api(base, admin, 'GET', '/shop/admin/mode');
    assert.deepEqual(display.data.allowed, ['display'], 'a tier-1 catalog offers only Kun visning');
  });
});

test('SP-3 the About page lists versions and the outbox without secrets', async () => {
  await withShop(async ({ base, admin }) => {
    const about = await api(base, admin, 'GET', '/admin/about');
    assert.equal(about.status, 200);
    assert.equal(typeof about.data.packageVersion, 'string');
    assert.equal(typeof about.data.contractVersion, 'number');
    assert.ok(Array.isArray(about.data.outbox.subscribers));
    assert.ok(!/secret|token|key/i.test(JSON.stringify(Object.keys(about.data))), 'no secret-looking field');
  });
});
