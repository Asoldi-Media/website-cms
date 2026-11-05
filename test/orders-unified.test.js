import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isReadOnlyOrder, listUnifiedOrders, normalizeOrder, orderSource, toUnifiedOrder, unifiedOrders } from '../server/orders.js';
import { MIGRATIONS, readMigrationsLedger, runMigrations } from '../server/migrations.js';
import { numberManualOrders } from '../server/migrations/2.3.0-orders-manual-numbers.js';
import { salesReport, vatReport } from '../server/shop/reports.js';
import { normalizeShopSettings } from '../server/shop/settings.js';
import { api, browser, createProduct, employee, payStripe, shopSettings, withShop } from './_shop-harness.js';
import { manualRow, outboxEvents, seedOrders, webOrder } from './_orders-helpers.js';

const WIDE = { from: 0, to: Date.now() + 86_400_000 };

async function buy(base, hub, items, email) {
  const v = browser(base);
  for (const item of items) assert.equal((await v.post('/cart/add', item)).status, 303);
  const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email });
  assert.equal(start.status, 303, start.text.slice(0, 200));
  const id = start.location.split('/').pop();
  hub.sessions.get(id).customerEmail = email;
  assert.equal((await payStripe(hub, v, id)).status, 200);
}

test('UO-1 a manual order is read in the shop shape: total, one line, M-number, paid, VAT from the shop settings', () => {
  const settings = normalizeShopSettings({});
  const manual = manualRow(2, { number: 'M-7', source: 'manual' });
  const view = toUnifiedOrder(manual, { settings });
  assert.equal(view.source, 'manual');
  assert.equal(view.totalMinor, 40000);
  assert.deepEqual(view.lines.map((l) => [l.name, l.quantity, l.lineTotalMinor]), [['Tjeneste 2', 1, 40000]]);
  assert.equal(view.number, 'M-7');
  assert.equal(view.paymentStatus, 'paid');
  assert.deepEqual(view.taxLines, [{ rate: 25, netMinor: 32000, taxMinor: 8000 }]);
  assert.equal(manual.totalMinor, undefined, 'the stored row is never changed');
  assert.equal(toUnifiedOrder(manualRow(1), { settings }).number, 'M-m1', 'a row without a number still has a stable one');
  assert.equal(toUnifiedOrder(manualRow(3, { status: 'cancelled' }), { settings }).paymentStatus, '', 'a cancelled manual order is not paid');
  const web = webOrder(1);
  assert.equal(toUnifiedOrder(web).totalMinor, web.totalMinor);
  assert.equal(toUnifiedOrder(web).source, 'web');
  assert.equal(orderSource({ source: 'import', lines: [] }), 'import');
  assert.equal(isReadOnlyOrder({ source: 'import' }), true);
  assert.equal(isReadOnlyOrder(web), false);
  // The same range gives the same count and revenue only once the manual orders are read in the shop shape.
  const rows = [webOrder(1), webOrder(2), webOrder(3), manualRow(1), manualRow(2)].map(normalizeOrder);
  assert.equal(salesReport(rows, WIDE).orders, 3, 'raw manual orders are not sales in the report');
  assert.equal(salesReport(unifiedOrders(rows, { settings }), WIDE).orders, 5);
});

test('UO-2 the order list: tabs with counts, filters, search and paging', () => {
  const settings = normalizeShopSettings({});
  const rows = unifiedOrders([
    webOrder(1),
    webOrder(2, { fulfillment: { status: 'fulfilled', shipments: [] }, status: 'shipped' }),
    webOrder(3, { paymentStatus: 'pending', paymentProvider: 'reserve' }),
    webOrder(4, { test: true }),
    manualRow(5, { number: 'M-1', source: 'manual', status: 'shipped' }),
    webOrder(6, { status: 'cancelled', paymentStatus: 'pending' }),
  ], { settings });
  const all = listUnifiedOrders(rows, {});
  assert.equal(all.total, 6);
  assert.deepEqual(all.counts, { all: 6, unfulfilled: 2, unpaid: 1 });
  assert.deepEqual(listUnifiedOrders(rows, { tab: 'unfulfilled' }).rows.map((o) => o.id).sort(), ['w1', 'w4']);
  assert.deepEqual(listUnifiedOrders(rows, { tab: 'unpaid' }).rows.map((o) => o.id), ['w3']);
  assert.deepEqual(listUnifiedOrders(rows, { source: 'manual' }).rows.map((o) => o.id), ['m5']);
  assert.deepEqual(listUnifiedOrders(rows, { test: '1' }).rows.map((o) => o.id), ['w4']);
  assert.equal(listUnifiedOrders(rows, { test: '0' }).total, 5);
  assert.deepEqual(listUnifiedOrders(rows, { provider: 'reserve' }).rows.map((o) => o.id), ['w3']);
  assert.deepEqual(listUnifiedOrders(rows, { fulfillment: 'fulfilled' }).rows.map((o) => o.id).sort(), ['m5', 'w2']);
  assert.deepEqual(listUnifiedOrders(rows, { q: 'kunde3@EXAMPLE.test' }).rows.map((o) => o.id), ['w3']);
  assert.deepEqual(listUnifiedOrders(rows, { q: 'Tjeneste' }).rows.map((o) => o.id), ['m5']);
  assert.deepEqual(listUnifiedOrders(rows, { tab: 'unfulfilled', test: '0' }).counts, { all: 5, unfulfilled: 1, unpaid: 1 }, 'the counts follow the other filters');
  const paged = listUnifiedOrders(rows, { limit: 2, page: 2 });
  assert.equal(paged.rows.length, 2);
  assert.equal(paged.total, 6);
  assert.equal(listUnifiedOrders(rows, { limit: 9999 }).rows.length, 6, 'a page holds at most 200');
  assert.equal(listUnifiedOrders(rows, { from: '2999-01-01' }).total, 0);
});

test('UO-3 3 web orders and 2 manual orders: /orders/stats and /shop/admin/reports give the same count and revenue; each manual order has its own M-number', async () => {
  await withShop(async ({ base, admin }) => {
    const created = [];
    for (let i = 1; i <= 2; i += 1) {
      const res = await api(base, admin, 'POST', '/orders', { productName: `Tjeneste ${i}`, quantity: 1, amount: 250 * i, customerName: `Per ${i}`, number: 'HACK-1', source: 'web' });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      created.push(res.data);
    }
    assert.deepEqual(created.map((o) => o.number), ['M-1', 'M-2'], 'the number is the server\'s, never the body\'s');
    assert.deepEqual(created.map((o) => o.source), ['manual', 'manual']);
    assert.equal(new Set(created.map((o) => o.number)).size, 2);
    const stats = (await api(base, admin, 'GET', '/orders/stats?range=month')).data;
    const reports = (await api(base, admin, 'GET', `/shop/admin/reports?from=${encodeURIComponent(stats.from)}&to=${encodeURIComponent(stats.to)}`)).data;
    assert.equal(stats.count, reports.orders);
    assert.equal(stats.count, 5);
    assert.equal(stats.revenueMinor, reports.grossMinor);
    assert.equal(stats.revenue * 100, reports.grossMinor);
    assert.equal(stats.average, stats.revenue / 5);
    assert.deepEqual(reports.bySource.map((s) => [s.source, s.orders]).sort(), [['manual', 2], ['web', 3]]);
    for (const order of created) {
      const one = await api(base, admin, 'GET', `/orders/${order.id}`);
      assert.equal(one.status, 200);
      assert.equal(one.data.number, order.number);
      assert.equal(one.data.totalMinor, order.amount * 100);
    }
  }, { seed: (root) => seedOrders(root, [webOrder(1), webOrder(2), webOrder(3)]) });
});

test('UO-4 a manual order keeps its number and source when edited; a cancelled one drops out of the totals; a test one has a TEST- number', async () => {
  await withShop(async ({ base, admin }) => {
    const one = (await api(base, admin, 'POST', '/orders', { productName: 'Time', amount: 500, customerName: 'Per' })).data;
    const edited = await api(base, admin, 'PUT', `/orders/${one.id}`, { number: 'M-99', source: 'web', amount: 600, customerNote: 'x' });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.number, one.number);
    assert.equal(edited.data.source, 'manual');
    assert.equal(edited.data.amount, 600);
    assert.equal((await api(base, admin, 'GET', '/orders/stats?range=month')).data.revenueMinor, 60000);
    assert.equal((await api(base, admin, 'POST', `/orders/${one.id}/cancel`)).status, 200);
    assert.equal((await api(base, admin, 'GET', '/orders/stats?range=month')).data.count, 0);
    const test = (await api(base, admin, 'POST', '/orders', { productName: 'Prøve', amount: 10, customerName: 'Per', test: true })).data;
    assert.match(test.number, /^TEST-/);
    const next = (await api(base, admin, 'POST', '/orders', { productName: 'Time', amount: 100, customerName: 'Per' })).data;
    assert.equal(next.number, 'M-2', 'the M series has no gap for the test order or the refused ones');
    assert.equal((await api(base, admin, 'POST', '/orders', { amount: 5 })).status, 400);
    assert.equal((await api(base, admin, 'POST', '/orders', { productName: 'Time', amount: 100, customerName: 'Per' })).data.number, 'M-3', 'a refused order uses no number');
  });
});

test('UO-5 the VAT report leaves imported orders out and counts manual orders unless the shop says no', async () => {
  const rows = [
    webOrder(1),
    manualRow(2, { number: 'M-1', source: 'manual', amount: 125 }),
    webOrder(3, { number: 'H-1', source: 'import', totalMinor: 99900 }),
  ];
  await withShop(async ({ base, admin }) => {
    const query = `from=2020-01-01&to=${new Date().toISOString().slice(0, 10)}`;
    const on = (await api(base, admin, 'GET', `/shop/admin/reports/vat?${query}`)).data;
    assert.equal(on.includesManual, true);
    assert.deepEqual(on.excluded, { import: 1, manual: 0 });
    const rate25 = on.rates.find((r) => r.rate === 25);
    assert.equal(rate25.salesTaxMinor, webOrder(1).taxMinor + 2500, 'the shop order and the manual order, not the import');
    const sales = (await api(base, admin, 'GET', `/shop/admin/reports?${query}`)).data;
    assert.equal(sales.orders, 3, 'the sales report still counts what was sold');
    await shopSettings(base, admin, { vatReport: { includeManual: false } });
    const off = (await api(base, admin, 'GET', `/shop/admin/reports/vat?${query}`)).data;
    assert.equal(off.includesManual, false);
    assert.deepEqual(off.excluded, { import: 1, manual: 1 });
    assert.equal(off.rates.find((r) => r.rate === 25).salesTaxMinor, webOrder(1).taxMinor);
    const csv = (await api(base, admin, 'GET', `/shop/admin/reports/orders.csv?${query}`)).data;
    assert.match(csv, /Kilde/, 'the CSV names the source once manual or imported orders are in it');
    assert.match(csv, /M-1/);
  }, { seed: (root) => seedOrders(root, rows) });
  // Pure: the same rule without the server.
  const settings = normalizeShopSettings({});
  const unified = unifiedOrders(rows.map(normalizeOrder), { settings });
  assert.equal(vatReport(unified, WIDE).taxMinor, webOrder(1).taxMinor + 2500);
  assert.equal(vatReport(unified, WIDE, { includeManual: false }).taxMinor, webOrder(1).taxMinor);
});

test('UO-6 the second order by one e-mail has customerOrderIndex 2 in order.paid', async () => {
  await withShop(async ({ base, hub, admin, root }) => {
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 10 });
    await buy(base, hub, [{ product: lamp.id }], 'repeat@example.test');
    await buy(base, hub, [{ product: lamp.id }], 'repeat@example.test');
    await buy(base, hub, [{ product: lamp.id }], 'other@example.test');
    const paid = outboxEvents(root).filter((e) => e.type === 'order.paid');
    assert.deepEqual(paid.map((e) => [e.data.customerEmail, e.data.customerOrderIndex, e.data.orderCount]), [
      ['repeat@example.test', 1, 1],
      ['repeat@example.test', 2, 2],
      ['other@example.test', 1, 1],
    ]);
  });
});

test('UO-7 migration: manual orders get M-numbers in the order they were made, once; the series continues', async () => {
  const rows = [
    manualRow(3, { createdAt: '2026-03-03T10:00:00.000Z' }),
    webOrder(1),
    manualRow(1, { createdAt: '2026-01-01T10:00:00.000Z' }),
    manualRow(2, { createdAt: '2026-02-02T10:00:00.000Z', test: true }),
    manualRow(4, { createdAt: '2026-04-04T10:00:00.000Z', number: 'EGEN-1' }),
  ];
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-mig-'));
  try {
    seedOrders(root, rows);
    const first = numberManualOrders(root);
    assert.equal(first.changed, 2);
    const stored = JSON.parse(readFileSync(path.join(root, 'cms', 'orders.json'), 'utf8'));
    const byId = Object.fromEntries(stored.map((o) => [o.id, o]));
    assert.deepEqual([byId.m1.number, byId.m3.number], ['M-1', 'M-2']);
    assert.equal(byId.m1.source, 'manual');
    assert.equal(byId.w1.number, '1001');
    assert.equal(byId.m2.number, undefined, 'a test order is left alone');
    assert.equal(byId.m4.number, 'EGEN-1');
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'shop', 'counters.json'), 'utf8')).manual, 2);
    const again = numberManualOrders(root);
    assert.equal(again.changed, 0, 'running it again changes nothing');
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'orders.json'), 'utf8')), stored);
    // A run that stopped between the two writes: orders numbered, counter behind. The counter catches up and nothing repeats.
    writeFileSync(path.join(root, 'cms', 'shop', 'counters.json'), JSON.stringify({ manual: 0 }));
    numberManualOrders(root);
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'shop', 'counters.json'), 'utf8')).manual, 2);
    mkdirSync(path.join(root, 'empty'), { recursive: true });
    assert.deepEqual(numberManualOrders(path.join(root, 'empty')), { changed: 0, first: null, last: null });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // Through the migration runner of the 2.3.0 train (the registry entry), then a site start: the next manual order continues the series.
  await withShop(async ({ base, admin, root: siteRoot }) => {
    assert.equal(readMigrationsLedger(siteRoot).applied['2.3.0-orders-manual-numbers'].status, 'ok');
    const list = (await api(base, admin, 'GET', '/orders')).data;
    assert.deepEqual(list.filter((o) => o.id.startsWith('m')).map((o) => o.number).sort(), ['M-1', 'M-2']);
    const next = await api(base, admin, 'POST', '/orders', { productName: 'Ny', amount: 1, customerName: 'Per' });
    assert.equal(next.data.number, 'M-3');
  }, {
    seed: (siteRoot) => {
      seedOrders(siteRoot, [manualRow(1, { createdAt: '2026-01-01T10:00:00.000Z' }), manualRow(2, { createdAt: '2026-02-02T10:00:00.000Z' })]);
      assert.ok(MIGRATIONS.some((m) => m.id === '2.3.0-orders-manual-numbers' && m.train === '2.3.0'));
      const run = runMigrations({ dataPath: siteRoot, version: '2.3.0', log: { warn() {}, log() {}, error() {} } });
      assert.equal(run.status, 'ok', JSON.stringify(run));
    },
  });
});

test('UO-8 GET /shop/admin/orders: tab counts over web and manual orders, staff only', async () => {
  const rows = [webOrder(1), webOrder(2, { fulfillment: { status: 'fulfilled', shipments: [] }, status: 'shipped' }), webOrder(3, { paymentStatus: 'pending', paymentProvider: 'reserve' }), manualRow(4, { number: 'M-1', source: 'manual' })];
  await withShop(async ({ base, admin }) => {
    const emp = await employee(base, admin);
    const all = await api(base, emp, 'GET', '/shop/admin/orders');
    assert.equal(all.status, 200);
    assert.deepEqual(all.data.counts, { all: 4, unfulfilled: 2, unpaid: 1 });
    assert.equal(all.data.total, 4);
    const unfulfilled = (await api(base, admin, 'GET', '/shop/admin/orders?tab=unfulfilled&limit=1&page=2')).data;
    assert.equal(unfulfilled.total, 2);
    assert.equal(unfulfilled.rows.length, 1);
    assert.deepEqual((await api(base, admin, 'GET', '/shop/admin/orders?source=manual')).data.rows.map((o) => o.number), ['M-1']);
    assert.equal((await api(base, {}, 'GET', '/shop/admin/orders')).status, 401);
  }, { seed: (root) => seedOrders(root, rows) });
});

test('UO-9 an imported order cannot be edited, shipped, refunded, resent or cancelled', async () => {
  await withShop(async ({ base, admin }) => {
    const imported = webOrder(1, { number: 'H-1', source: 'import', paymentProvider: '', status: 'completed' });
    for (const [method, url, body] of [
      ['PUT', `/orders/${imported.id}`, { customNote: 'x' }],
      ['POST', `/orders/${imported.id}/ship`, {}],
      ['POST', `/orders/${imported.id}/refund`, { amount: '10' }],
      ['POST', `/orders/${imported.id}/resend`, { kind: 'order' }],
      ['POST', `/orders/${imported.id}/cancel`, {}],
    ]) {
      const res = await api(base, admin, method, url, body);
      assert.equal(res.status, 409, `${method} ${url}`);
      assert.match(res.data.message, /importert/);
    }
    assert.equal((await api(base, admin, 'GET', `/orders/${imported.id}`)).data.source, 'import');
  }, { seed: (root) => seedOrders(root, [webOrder(1, { number: 'H-1', source: 'import', paymentProvider: '', status: 'completed' })]) });
});
