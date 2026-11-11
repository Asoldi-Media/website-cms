import test from 'node:test';
import assert from 'node:assert/strict';
import { api, browser, employee, withShop } from './_shop-harness.js';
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

test('SP-4 the owner switches content types on and off, an employee only reads', async () => {
  await withShop(async ({ base, admin }) => {
    const listed = await api(base, admin, 'GET', '/admin/content-types');
    assert.equal(listed.status, 200);
    assert.ok(listed.data.types.some((row) => row.key === 'projects' && row.enabled === true && row.builtIn === true));
    const saved = await api(base, admin, 'PUT', '/admin/content-types', { set: { projects: false } });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.types.find((row) => row.key === 'projects').enabled, false);
    assert.equal((await api(base, admin, 'GET', '/admin/content-types')).data.types.find((row) => row.key === 'projects').enabled, false, 'it persists');
    assert.equal((await api(base, admin, 'PUT', '/admin/content-types', { set: { nonsense: true } })).status, 400);
    assert.equal((await api(base, admin, 'PUT', '/admin/content-types', { set: { projects: 'yes' } })).status, 400);
    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'GET', '/admin/content-types')).status, 200);
    assert.equal((await api(base, emp, 'PUT', '/admin/content-types', { set: { team: false } })).status, 403);
  });
});

test('SP-5 a content type label given as a { nb, en } map is listed as text, and built-in types have a dictionary label', async () => {
  const { readFileSync } = await import('node:fs');
  await withShop(async ({ base, admin, root }) => {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    mkdirSync(join(root, 'cms'), { recursive: true });
    writeFileSync(join(root, 'cms', 'content-types.json'), JSON.stringify({ v: 1, rev: 1, types: { menuItems: { key: 'menuItems', label: { nb: 'Meny', en: 'Menu' }, enabled: true } }, ownerEnabled: {} }));
    const rows = (await api(base, admin, 'GET', '/admin/content-types')).data.types;
    assert.equal(rows.find((row) => row.key === 'menuItems').label, 'Meny');
    assert.ok(rows.every((row) => typeof row.label === 'string'));
    const nb = JSON.parse(readFileSync(new URL('../client/panels/settings/nb.json', import.meta.url), 'utf8'));
    const en = JSON.parse(readFileSync(new URL('../client/panels/settings/en.json', import.meta.url), 'utf8'));
    for (const row of rows.filter((r) => r.builtIn)) {
      assert.ok(nb[`featPage.type.${row.key}`] && en[`featPage.type.${row.key}`], `${row.key} has a label in both languages`);
    }
  });
});
