/**
 * /api/cms/v1: scopes, stable pages, stock events, paid orders, and one customers access row per call.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { api, createProduct, withShop } from './_shop-harness.js';

const SAME = '2026-06-01T12:00:00.000Z';

function bearer(key) {
  return { Authorization: `Bearer ${key}` };
}

async function enableKeys(base, admin) {
  const features = await api(base, admin, 'GET', '/features');
  assert.equal(features.status, 200, JSON.stringify(features.data));
  const turned = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'integrations.apiKeys': true } });
  assert.equal(turned.status, 200, JSON.stringify(turned.data));
  assert.equal(turned.data.effective['integrations.apiKeys'], true);
}

async function makeKey(base, admin, scopes) {
  const created = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Desk', scopes });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  return created.data.key;
}

function product(id, name, updatedAt, stockQty) {
  return {
    id,
    name,
    price: 10,
    status: 'active',
    stockQty,
    updatedAt,
    createdAt: updatedAt,
    digitalFiles: [{ id: 'file1', name: 'secret.pdf', file: 'secret.pdf' }],
    priceLog: [{ at: updatedAt, v: 'default', p: 10, note: 'pricelog-secret' }],
  };
}

test('a key without products:stock gets 403 on a stock change and does not change the count', async () => {
  await withShop(async ({ base, admin, cms }) => {
    await enableKeys(base, admin);
    const productRow = await createProduct(base, admin, { name: 'Mug', price: 100, stockQty: 10, lowStockAt: 3 });
    const token = await makeKey(base, admin, ['products:read']);
    const seen = [];
    cms.events.subscribe('api-v1-scope', { handle: (evt) => seen.push(evt.type) });
    const denied = await api(base, bearer(token), 'PATCH', `/v1/products/${productRow.id}/stock`, { qty: 2 });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error.code, 'forbidden');
    assert.deepEqual(seen, []);
    const listed = await api(base, bearer(token), 'GET', '/v1/products');
    assert.equal(listed.status, 200);
    const row = listed.data.items.find((item) => item.id === productRow.id);
    assert.equal(row.variants.find((variant) => variant.id === 'default').stock, 10);
  });
});

test('updated_since pages stay in updatedAt then id order when the times are equal, and private files stay out', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const token = await makeKey(base, admin, ['products:read']);
    writeFileSync(path.join(root, 'cms', 'products.json'), JSON.stringify([
      product('p-c', 'C', SAME, 3),
      product('p-a', 'A', SAME, 1),
      product('p-b', 'B', SAME, 2),
      product('p-old', 'Old', '2026-01-01T00:00:00.000Z', 4),
    ]));
    const query = `/v1/products?updated_since=${encodeURIComponent(SAME)}&limit=2`;
    const first = await api(base, bearer(token), 'GET', query);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.deepEqual(first.data.items.map((item) => item.id), ['p-a', 'p-b']);
    assert.equal(JSON.stringify(first.data).includes('secret.pdf'), false);
    assert.equal(JSON.stringify(first.data).includes('pricelog-secret'), false);
    assert.deepEqual(first.data.items.map((item) => item.variants[0].stock), [1, 2]);
    const again = await api(base, bearer(token), 'GET', query);
    assert.deepEqual(again.data.items.map((item) => item.id), ['p-a', 'p-b']);
    const second = await api(base, bearer(token), 'GET', `${query}&cursor=${encodeURIComponent(first.data.nextCursor)}`);
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.deepEqual(second.data.items.map((item) => item.id), ['p-c']);
    assert.equal(second.data.nextCursor, null);
    assert.equal(JSON.stringify(second.data).includes('p-old'), false);
  });
});

test('a stock change goes through the shop stock path, so stock.changed and stock.low fire, and a count below zero is refused', async () => {
  await withShop(async ({ base, admin, cms }) => {
    await enableKeys(base, admin);
    const productRow = await createProduct(base, admin, { name: 'Mug', price: 100, stockQty: 10, lowStockAt: 3 });
    const token = await makeKey(base, admin, ['products:stock', 'products:read']);
    const seen = [];
    cms.events.subscribe('api-v1-stock', { handle: (evt) => seen.push(evt) });
    const denied = await api(base, bearer(token), 'PATCH', `/v1/products/${productRow.id}/stock`, { delta: -100 });
    assert.equal(denied.status, 400);
    assert.equal(denied.data.error.code, 'bad_request');
    assert.deepEqual(seen, []);
    const changed = await api(base, bearer(token), 'PATCH', `/v1/products/${productRow.id}/stock`, { qty: 2 });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    assert.deepEqual(changed.data, { productId: productRow.id, variantId: 'default', stock: 2 });
    const types = seen.map((evt) => evt.type);
    assert.ok(types.includes('stock.changed'));
    assert.ok(types.includes('stock.low'));
    const low = seen.find((evt) => evt.type === 'stock.low');
    assert.equal(low.data.qty, 2);
    assert.equal(low.data.lowStockAt, 3);
    assert.equal(low.data.productId, productRow.id);
    const listed = await api(base, bearer(token), 'GET', '/v1/products');
    const row = listed.data.items.find((item) => item.id === productRow.id);
    assert.equal(row.variants.find((variant) => variant.id === 'default').stock, 2);
  });
});

test('order pages return paid orders only, in a stable order, and leave card data out', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const token = await makeKey(base, admin, ['orders:read']);
    writeFileSync(path.join(root, 'cms', 'orders.json'), JSON.stringify([
      {
        id: 'ord_b', number: '1002', paymentStatus: 'paid', status: 'new', totalMinor: 2000, currency: 'NOK',
        customerEmail: 'bee@example.invalid', customerName: 'Bee', stripeCustomerId: 'cus_secretcard',
        paymentRef: '4242424242424242', providerCheckoutId: 'cs_secretcheckout',
        giftcardPayments: [{ id: 'gc1', last4: '9088', amountMinor: 100 }],
        updatedAt: SAME, createdAt: SAME, purchasedAt: SAME,
        lines: [{ productId: 'p', variantId: 'default', name: 'Mug', sku: 'M', quantity: 1, lineTotalMinor: 2000 }],
      },
      {
        id: 'ord_a', number: '1001', paymentStatus: 'paid', status: 'new', totalMinor: 1000, currency: 'NOK',
        customerEmail: 'ada@example.invalid', customerName: 'Ada', paymentRef: 'pi_othersecret',
        updatedAt: SAME, createdAt: SAME, purchasedAt: SAME, lines: [],
      },
      {
        id: 'ord_wait', paymentStatus: 'pending', paymentRef: 'pendingsecretcard', updatedAt: SAME, createdAt: SAME,
      },
      {
        id: 'ord_part', paymentStatus: 'partially_refunded', paymentRef: 'partialsecretcard', updatedAt: SAME, createdAt: SAME,
      },
    ]));
    const query = `/v1/orders?updated_since=${encodeURIComponent(SAME)}&limit=1`;
    const first = await api(base, bearer(token), 'GET', query);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.deepEqual(first.data.items.map((item) => item.id), ['ord_a']);
    const second = await api(base, bearer(token), 'GET', `${query}&cursor=${encodeURIComponent(first.data.nextCursor)}`);
    assert.deepEqual(second.data.items.map((item) => item.id), ['ord_b']);
    assert.equal(second.data.nextCursor, null);
    const body = JSON.stringify([first.data, second.data]);
    for (const hidden of ['4242424242424242', 'cus_secretcard', 'cs_secretcheckout', '9088', 'pi_othersecret', 'pendingsecretcard', 'partialsecretcard', 'ord_wait', 'ord_part', 'stripeCustomerId']) {
      assert.equal(body.includes(hidden), false, hidden);
    }
    assert.equal(second.data.items[0].customerEmail, 'bee@example.invalid');
  });
});

test('each customers call appends one access row with the key id and the page count, and no client address', async () => {
  await withShop(async ({ base, root, admin, cms }) => {
    await enableKeys(base, admin);
    const token = await makeKey(base, admin, ['customers:read']);
    const id = token.split('_')[1];
    mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), JSON.stringify([
      {
        id: 'cus_ada', email: 'ada@example.invalid', name: 'Ada', orderIds: ['ord_1'],
        consent: { marketing: { status: 'granted' } }, emailState: { evidence: { grade: 'checkout' } },
        updatedAt: SAME, createdAt: SAME,
      },
      {
        id: 'cus_bea', email: 'bea@example.invalid', name: 'Bea', orderIds: [],
        updatedAt: SAME, createdAt: SAME,
      },
    ]));
    const logPath = path.join(root, 'cms', 'private', 'api-access-log.jsonl');
    const first = await api(base, bearer(token), 'GET', '/v1/customers');
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const byId = Object.fromEntries(first.data.items.map((row) => [row.id, row]));
    assert.equal(byId.cus_ada.email, 'ada@example.invalid');
    assert.equal(byId.cus_ada.orderCount, 1);
    assert.equal(byId.cus_ada.consent, 'eligible');
    assert.equal(byId.cus_bea.consent, 'none');
    assert.equal(byId.cus_bea.orderCount, 0);
    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    const row = JSON.parse(lines[0]);
    assert.equal(row.keyId, id);
    assert.equal(row.count, first.data.items.length);
    assert.match(row.ipHash, /^[a-f0-9]{64}$/);
    assert.equal(readFileSync(logPath, 'utf8').includes('127.0.0.1'), false);
    assert.equal(readFileSync(logPath, 'utf8').includes('@'), false);
    assert.equal(readFileSync(logPath, 'utf8').includes('ada@example.invalid'), false);

    const second = await api(base, bearer(token), 'GET', '/v1/customers?limit=1');
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(second.data.items.length, 1);
    const after = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(after.length, 2);
    const added = JSON.parse(after[1]);
    assert.equal(added.keyId, id);
    assert.equal(added.count, 1);
    assert.equal(readFileSync(logPath, 'utf8').includes('127.0.0.1'), false);
    const adminLog = await api(base, admin, 'GET', '/admin/api-keys/access-log');
    assert.equal(adminLog.status, 200);
    assert.equal(adminLog.data.rows.length, 2);
    assert.equal(adminLog.data.rows[0].count, 1);
    assert.equal(adminLog.data.rows[0].keyId, id);
    const store = cms.privacy.list().find((item) => item.id === 'api-access-log');
    assert.equal(store.retention.days, 400);
    assert.equal(store.retention.action, 'delete');
  });
});
