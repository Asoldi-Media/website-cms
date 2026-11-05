/**
 * Negative controls for the order totals, the shop mode, the seed's settings and the promotion: each test reads only
 * what the HTTP surface and the settings spec show, so it also runs on a tree without those changes, where it fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { api, browser, createProduct, payStripe, shopSettings, withShop } from './_shop-harness.js';
import { seedOrders, webOrder, withSite } from './_orders-helpers.js';

const zones = (price) => ({ zones: [{ id: 'no', name: 'Norge', countries: ['NO'], methods: [{ id: 'post', type: 'flat', name: 'Post', price }] }] });

test('NC-1 the dashboard figure and the sales report are one figure over web and manual orders, and manual orders are numbered', async () => {
  await withShop(async ({ base, admin }) => {
    const manual = [];
    for (const amount of [250, 500]) manual.push((await api(base, admin, 'POST', '/orders', { productName: 'Tjeneste', amount, customerName: 'Per' })).data);
    assert.deepEqual(manual.map((o) => o.number), ['M-1', 'M-2']);
    const stats = (await api(base, admin, 'GET', '/orders/stats?range=month')).data;
    const report = (await api(base, admin, 'GET', `/shop/admin/reports?from=${encodeURIComponent(stats.from)}&to=${encodeURIComponent(stats.to)}`)).data;
    assert.equal(stats.count, 5);
    assert.equal(report.orders, 5);
    assert.equal(stats.revenue * 100, report.grossMinor);
  }, { seed: (root) => seedOrders(root, [webOrder(1), webOrder(2), webOrder(3)]) });
});

test('NC-2 imported orders are read-only and out of the VAT report; the import route exists', async () => {
  await withShop(async ({ base, admin }) => {
    const res = await api(base, admin, 'POST', '/shop/admin/orders/import', [{ id: 'A-1', date: '2025-01-02', name: 'Test Person', email: 'p@example.test', total: 100 }]);
    assert.equal(res.status, 200);
    assert.equal(res.data.imported, 1);
    const id = (await api(base, admin, 'GET', '/orders')).data[0].id;
    assert.equal((await api(base, admin, 'POST', `/orders/${id}/cancel`)).status, 409);
    const vat = (await api(base, admin, 'GET', '/shop/admin/reports/vat?from=2020-01-01&to=2099-01-01')).data;
    assert.deepEqual(vat.rates, []);
  });
});

test('NC-3 bulk ship answers per id', async () => {
  await withShop(async ({ base, admin }) => {
    const res = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids: ['w1', 'w2'], notify: false });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.results.map((r) => [r.id, r.ok]), [['w1', true], ['w2', true]]);
  }, { seed: (root) => seedOrders(root, [webOrder(1), webOrder(2)]) });
});

test('NC-4 a closed shop takes no cart additions', async () => {
  const seed = { version: 2, setup: { rev: 1, tier: 'tier-3-ecommerce', sections: { 'shop.mode': { mode: 'closed' } } } };
  await withSite(async ({ base, admin }) => {
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 5 });
    assert.equal((await browser(base).post('/cart/add', { product: lamp.id })).status, 409);
  }, { siteSeed: seed });
});

test('NC-5 config flags come from setup.features.legacy when there is no hub answer', async () => {
  const saved = process.env.CMS_DEV_ECOMMERCE;
  delete process.env.CMS_DEV_ECOMMERCE;
  try {
    await withSite(async ({ base }) => {
      assert.equal((await (await fetch(`${base}/config`)).json()).features.ecommerce, true);
    }, { siteSeed: { version: 2, setup: { rev: 1, features: { legacy: { ecommerce: true } } } } });
  }
  finally {
    if (saved === undefined) delete process.env.CMS_DEV_ECOMMERCE;
    else process.env.CMS_DEV_ECOMMERCE = saved;
  }
});

test('NC-6 a seller saved by an older CMS after the seed was applied is not overwritten by the next revision', async () => {
  const seed = { version: 2, setup: { rev: 1, sections: { 'shop.seller': { legalName: 'Fra Oppsett AS' } } } };
  await withSite(async ({ base, root, admin, cms }) => {
    assert.equal((await api(base, admin, 'GET', '/shop/admin/settings')).data.seller.legalName, 'Fra Oppsett AS');
    // An older CMS saves the settings file directly: nothing is stamped.
    const file = path.join(root, 'cms', 'shop', 'settings.json');
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...stored, seller: { ...stored.seller, legalName: 'Eier Endret AS' } }));
    const result = cms.settingsSpec.applySpec({ rev: 2, sections: { 'shop.seller': { legalName: 'Fra Rev 2 AS' } } }, { source: 'hub' });
    assert.deepEqual(result.conflicts, ['shop.seller']);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/settings')).data.seller.legalName, 'Eier Endret AS');
  }, { siteSeed: seed });
});

test('NC-7 a promotion rev archives the test orders to a file before it clears them', async () => {
  await withShop(async ({ base, hub, admin, root, cms }) => {
    cms.settingsSpec.applySpec({ rev: 1, sections: { 'shop.orders': { testMode: true } } }, { source: 'hub' });
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 9 });
    const v = browser(base);
    await v.post('/cart/add', { product: lamp.id });
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email: 't@example.test' });
    assert.equal((await payStripe(hub, v, start.location.split('/').pop())).status, 200);
    assert.equal((await (await fetch(`${base}/health`)).json()).shop.testOrders, 1);
    cms.settingsSpec.applySpec({ rev: 2, sections: { 'shop.orders': { testMode: false } }, promotion: { at: new Date(Date.now() + 1000).toISOString(), by: 'Support', archive: true } }, { source: 'hub' });
    const dir = path.join(root, 'cms', 'private');
    const files = existsSync(dir) ? readdirSync(dir).filter((n) => /^test-archive-/.test(n)) : [];
    assert.equal(files.length, 1);
    assert.equal((await (await fetch(`${base}/health`)).json()).shop.testOrders, 0);
    await shopSettings(base, admin, {});
  });
});
