import test from 'node:test';
import assert from 'node:assert/strict';
import { renderOrderSheets } from '../server/shop/order-print.js';
import { normalizeOrder } from '../server/orders.js';
import { api, employee, withShop } from './_shop-harness.js';
import { manualRow, seedOrders, webOrder } from './_orders-helpers.js';

const fifty = () => Array.from({ length: 50 }, (_, i) => webOrder(i + 1));

test('OB-1 bulk ship of 50 orders finishes in under 5 seconds and answers per id', async () => {
  await withShop(async ({ base, admin }) => {
    const ids = fifty().map((o) => o.id);
    const started = Date.now();
    const res = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids, carrier: 'posten', notify: false });
    const took = Date.now() - started;
    assert.equal(res.status, 200, JSON.stringify(res.data).slice(0, 300));
    assert.ok(took < 5000, `took ${took} ms`);
    assert.equal(res.data.results.length, 50);
    assert.deepEqual(res.data.results.map((r) => r.id), ids, 'one result per id, in the order asked');
    assert.ok(res.data.results.every((r) => r.ok && r.fulfillment === 'fulfilled'));
    assert.equal(res.data.succeeded, 50);
    assert.equal(res.data.failed, 0);
    const orders = (await api(base, admin, 'GET', '/orders')).data;
    assert.ok(orders.every((o) => o.fulfillment.status === 'fulfilled' && o.status === 'shipped' && o.fulfillment.shipments[0].carrier === 'posten'));
    // A second run reports each order, and ships none twice.
    const again = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids, notify: false });
    assert.equal(again.data.failed, 50);
    assert.ok(again.data.results.every((r) => !r.ok && r.status === 409));
    assert.equal((await api(base, admin, 'GET', '/orders')).data[0].fulfillment.shipments.length, 1);
  }, { seed: (root) => seedOrders(root, fifty()) });
});

test('OB-2 a failing id does not stop the others; shipping notifies the buyer unless told not to; staff may ship', async () => {
  await withShop(async ({ base, admin, hub }) => {
    const emp = await employee(base, admin);
    const res = await api(base, emp, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids: ['w1', 'nope', 'w2', 'w1'], carrier: 'bring' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.results.map((r) => [r.id, r.ok, r.status]), [['w1', true, undefined], ['nope', false, 404], ['w2', true, undefined]], 'a repeated id counts once');
    assert.equal(hub.documents.filter((d) => d.document.kind === 'shipped').length, 2, 'both buyers were told');
    await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids: ['w3'], notify: false });
    assert.equal(hub.documents.filter((d) => d.document.kind === 'shipped').length, 2, 'notify false sends nothing');
  }, { seed: (root) => seedOrders(root, [webOrder(1), webOrder(2), webOrder(3)]) });
});

test('OB-3 bulk cancel: unpaid orders are cancelled, a paid one is refused with its reason', async () => {
  await withShop(async ({ base, admin }) => {
    const res = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'cancel', ids: ['w1', 'w2', 'm3'] });
    assert.deepEqual(res.data.results.map((r) => [r.id, r.ok]), [['w1', false], ['w2', true], ['m3', true]]);
    assert.match(res.data.results[0].error, /Refunder/);
    assert.equal(res.data.results[0].status, 409);
    const orders = Object.fromEntries((await api(base, admin, 'GET', '/orders')).data.map((o) => [o.id, o]));
    assert.equal(orders.w1.status, 'new');
    assert.equal(orders.w2.status, 'cancelled');
    assert.equal(orders.m3.status, 'cancelled');
  }, { seed: (root) => seedOrders(root, [webOrder(1), webOrder(2, { paymentStatus: 'pending', paymentProvider: 'reserve' }), manualRow(3)]) });
});

test('OB-4 bulk label notes the label on each order; export returns a CSV of the chosen orders; print returns the sheet address', async () => {
  await withShop(async ({ base, admin }) => {
    const label = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'label', ids: ['w1', 'w2'], carrier: 'posten' });
    assert.equal(label.data.succeeded, 2);
    assert.match((await api(base, admin, 'GET', '/orders/w1')).data.events.at(-1).text, /Fraktetikett skrevet ut \(posten\)/);
    const exp = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'export', ids: ['w2', 'm3'] });
    assert.match(exp.data.csv, /1002/);
    assert.match(exp.data.csv, /M-1/);
    assert.doesNotMatch(exp.data.csv, /1001/, 'only the chosen orders');
    const print = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'print', ids: ['w1', 'w2', 'nope'], kind: 'picking' });
    assert.equal(print.data.succeeded, 2);
    assert.match(print.data.printUrl, /\/shop\/admin\/orders\/print\?kind=picking&ids=w1,w2$/);
  }, { seed: (root) => seedOrders(root, [webOrder(1), webOrder(2), manualRow(3, { number: 'M-1', source: 'manual' })]) });
});

test('OB-5 bulk input is checked: action, ids and the limit', async () => {
  await withShop(async ({ base, admin }) => {
    assert.equal((await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'delete', ids: ['w1'] })).status, 400);
    assert.equal((await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids: [] })).status, 400);
    assert.equal((await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'ship' })).status, 400);
    const many = Array.from({ length: 201 }, (_, i) => `id${i}`);
    const res = await api(base, admin, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids: many });
    assert.equal(res.status, 400);
    assert.match(res.data.message, /200/);
    assert.equal((await api(base, {}, 'POST', '/shop/admin/orders/bulk', { action: 'ship', ids: ['w1'] })).status, 401);
  });
});

test('OB-6 print sheets: a packing slip per order and a picking list, escaped, with print CSS and no scripts', async () => {
  const rows = [
    webOrder(1, { customerName: '<img src=x onerror=alert(1)> Ola', customNote: 'Ring <b>før</b> levering', shippingAddress: { line: 'Gate 1', postal: '7014', city: 'Trondheim', country: 'NO' } }),
    webOrder(2),
    webOrder(3, { lines: webOrder(3).lines.map((l) => ({ ...l, name: 'Lampe 1', productId: 'p1', variantId: 'default', quantity: 2 })) }),
  ];
  await withShop(async ({ base, admin }) => {
    const packing = await fetch(`${base}/shop/admin/orders/print?ids=w1,w2&kind=packing`, { headers: admin });
    assert.equal(packing.status, 200);
    assert.match(packing.headers.get('content-type'), /text\/html/);
    assert.equal(packing.headers.get('cache-control'), 'no-store');
    assert.match(packing.headers.get('content-security-policy'), /default-src 'none'/);
    const html = await packing.text();
    assert.equal((html.match(/<section class="sheet">/g) || []).length, 2, 'one sheet per order');
    assert.match(html, /@media print/);
    assert.match(html, /Pakkseddel 1001/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; Ola/);
    assert.doesNotMatch(html, /<img src=x/);
    assert.doesNotMatch(html, /<script/i);
    assert.match(html, /Ring &lt;b&gt;før&lt;\/b&gt; levering/);
    assert.match(html, /7014 Trondheim/);
    const picking = await (await fetch(`${base}/shop/admin/orders/print?ids=w1,w3&kind=picking`, { headers: admin })).text();
    assert.match(picking, /Plukkliste/);
    assert.match(picking, /<td class="qty">3<\/td>/, 'the same item on two orders is picked once, 1 + 2');
    assert.match(picking, /1001, 1003/);
    assert.equal((await fetch(`${base}/shop/admin/orders/print?ids=w1&kind=tickets`, { headers: admin })).status, 400);
    assert.equal((await fetch(`${base}/shop/admin/orders/print?ids=nope`, { headers: admin })).status, 404);
    assert.equal((await fetch(`${base}/shop/admin/orders/print`, { headers: admin })).status, 400);
    assert.equal((await fetch(`${base}/shop/admin/orders/print?ids=w1`)).status, 401);
  }, { seed: (root) => seedOrders(root, rows) });
  assert.throws(() => renderOrderSheets([normalizeOrder(webOrder(1))], 'tickets'), /Unknown print kind/);
});
