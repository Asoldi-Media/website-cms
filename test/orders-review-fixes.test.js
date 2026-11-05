/** Regression tests for the shop mode guard, the import's dates, amounts and speed, and read-only imported orders. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { importRowToOrder, parseImportDate } from '../server/orders-import.js';
import { api, createProduct, withShop } from './_shop-harness.js';
import { withSite } from './_orders-helpers.js';

const closedSeed = { version: 2, setup: { rev: 1, tier: 'tier-3-ecommerce', sections: { 'shop.mode': { mode: 'closed' } } } };

async function importCsv(base, admin, text) {
  const res = await fetch(`${base}/shop/admin/orders/import`, { method: 'POST', headers: { ...admin, 'Content-Type': 'text/csv' }, body: text });
  return { status: res.status, data: await res.json() };
}

test('RV-1 a closed shop holds the cart and checkout paths however they are spelled', async () => {
  await withSite(async ({ base, admin }) => {
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 5 });
    for (const route of ['/cart/add', '/cart/add/', '/CART/ADD', '/checkout', '/checkout/', '/CHECKOUT']) {
      const res = await fetch(`${base}${route}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ product: lamp.id, provider: 'stripe', terms: '1', email: 'a@example.test' }),
      });
      assert.equal(res.status, 409, route);
    }
  }, { siteSeed: closedSeed });
});

test('RV-2 day-first dates are read as day first; ambiguous numeric forms are refused', () => {
  assert.equal(new Date(parseImportDate('02.01.2025')).toISOString().slice(0, 10), '2025-01-02');
  assert.equal(new Date(parseImportDate('13.01.2025')).toISOString().slice(0, 10), '2025-01-13');
  assert.equal(new Date(parseImportDate('3.4.2025 14:30')).toISOString(), '2025-04-03T14:30:00.000Z');
  assert.equal(new Date(parseImportDate('2025-01-02')).toISOString().slice(0, 10), '2025-01-02');
  assert.ok(Number.isNaN(parseImportDate('31.02.2025')), 'a day the month does not have');
  assert.ok(Number.isNaN(parseImportDate('03/04/2025')), 'US or European: unknown');
  assert.equal(importRowToOrder({ date: '02.01.2025', name: 'A', total: 1 }).order.purchasedAt.slice(0, 10), '2025-01-02');
});

test('RV-3 a total with dots for thousands is read whole', () => {
  assert.equal(importRowToOrder({ date: '2024-01-01', name: 'A', total: '1.234,50' }).order.totalMinor, 123450);
  assert.equal(importRowToOrder({ date: '2024-01-01', name: 'A', total: '1 234,50' }).order.totalMinor, 123450);
  assert.equal(importRowToOrder({ date: '2024-01-01', name: 'A', total: '1234.50' }).order.totalMinor, 123450);
});

test('RV-4 an import of 1500 buyers is one pass: contiguous numbers, every customer linked, a few seconds', async () => {
  await withShop(async ({ base, admin }) => {
    const rows = ['Ordrenummer;Dato;Navn;E-post;Beløp'];
    for (let i = 1; i <= 1500; i += 1) rows.push(`X-${i};02.01.2025;Kunde ${i};kunde${i}@example.test;${i}`);
    const started = Date.now();
    const res = await importCsv(base, admin, rows.join('\n'));
    const took = Date.now() - started;
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.imported, 1500);
    assert.equal(res.data.customersCreated, 1500);
    assert.ok(took < 8000, `took ${took} ms`);
    const orders = (await api(base, admin, 'GET', '/orders')).data;
    assert.deepEqual(orders.map((o) => Number(o.number.slice(2))).sort((a, b) => a - b), Array.from({ length: 1500 }, (_, i) => i + 1));
    assert.equal(orders[0].purchasedAt.slice(0, 10), '2025-01-02');
    const again = await importCsv(base, admin, rows.join('\n'));
    assert.equal(again.data.imported, 0);
    assert.equal(again.data.duplicates, 1500);
  });
});

test('RV-5 an imported order takes no label and no note; a numbered order keeps its test flag', async () => {
  await withShop(async ({ base, admin }) => {
    assert.equal((await importCsv(base, admin, 'Ordrenummer;Dato;Navn;E-post;Beløp\nX-1;2025-01-02;Kari;kari@example.test;100')).data.imported, 1);
    const imported = (await api(base, admin, 'GET', '/orders')).data[0];
    const bulk = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'label', ids: [imported.id] });
    assert.equal(bulk.data.results[0].ok, false);
    assert.equal(bulk.data.results[0].status, 409);
    assert.equal((await api(base, admin, 'POST', `/orders/${imported.id}/note`, { text: 'hei' })).status, 409);
    const manual = (await api(base, admin, 'POST', '/orders', { productName: 'Tjeneste', amount: 100, customerName: 'Per' })).data;
    assert.equal(manual.number, 'M-1');
    const put = await api(base, admin, 'PUT', `/orders/${manual.id}`, { test: true });
    assert.equal(put.status, 200);
    assert.equal(put.data.test, false, 'the series stays gap-free');
  });
});

test('RV-6 health reports the mode the guard enforces for a shop plan without a mode', async () => {
  const saved = process.env.CMS_DEV_ECOMMERCE;
  process.env.CMS_DEV_ECOMMERCE = '1';
  try {
    await withSite(async ({ base, admin }) => {
      assert.equal((await api(base, admin, 'GET', '/shop/admin/mode')).data.mode, 'closed');
      const health = await (await fetch(`${base}/health`)).json();
      assert.equal(health.shop.mode, 'closed');
    }, { siteSeed: { version: 2, setup: { rev: 1, tier: 'tier-3-ecommerce', sections: {} } } });
  }
  finally {
    if (saved === undefined) delete process.env.CMS_DEV_ECOMMERCE;
    else process.env.CMS_DEV_ECOMMERCE = saved;
  }
});
