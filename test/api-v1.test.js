/**
 * /api/cms/v1: scopes, stable pages, stock events, paid orders, and one customers access row per call.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { api, createProduct, withShop } from './_shop-harness.js';
import { createPiiHasher } from '../server/privacy/ip-hash.js';
import { cmsSecretsDir } from '../server/secret.js';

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

test('order pages return paid and refunded orders, skip test orders, and write one access row per call', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const token = await makeKey(base, admin, ['orders:read']);
    const id = token.split('_')[1];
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
      {
        id: 'ord_back', paymentStatus: 'refunded', paymentRef: 'refundsecretcard', updatedAt: SAME, createdAt: SAME,
      },
      {
        id: 'ord_test', test: true, paymentStatus: 'paid', paymentRef: 'testsecretcard', updatedAt: SAME, createdAt: SAME,
      },
    ]));
    const logPath = path.join(cmsSecretsDir(root), 'api-access-log.jsonl');
    const all = await api(base, bearer(token), 'GET', '/v1/orders?limit=10');
    assert.equal(all.status, 200, JSON.stringify(all.data));
    assert.deepEqual(all.data.items.map((item) => item.id), ['ord_a', 'ord_b', 'ord_back', 'ord_part']);
    assert.equal(all.data.items.find((item) => item.id === 'ord_part').paymentStatus, 'partially_refunded');
    assert.equal(all.data.items.find((item) => item.id === 'ord_back').paymentStatus, 'refunded');
    assert.equal(all.data.items.find((item) => item.id === 'ord_b').customerEmail, 'bee@example.invalid');
    const query = `/v1/orders?updated_since=${encodeURIComponent(SAME)}&limit=1`;
    const first = await api(base, bearer(token), 'GET', query);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.deepEqual(first.data.items.map((item) => item.id), ['ord_a']);
    const second = await api(base, bearer(token), 'GET', `${query}&cursor=${encodeURIComponent(first.data.nextCursor)}`);
    assert.deepEqual(second.data.items.map((item) => item.id), ['ord_b']);
    assert.ok(second.data.nextCursor);
    const body = JSON.stringify([all.data, first.data, second.data]);
    for (const hidden of ['4242424242424242', 'cus_secretcard', 'cs_secretcheckout', '9088', 'pi_othersecret', 'pendingsecretcard', 'partialsecretcard', 'refundsecretcard', 'testsecretcard', 'ord_wait', 'ord_test', 'stripeCustomerId']) {
      assert.equal(body.includes(hidden), false, hidden);
    }
    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 3, 'one access row per orders call');
    const rows = lines.map((line) => JSON.parse(line));
    assert.deepEqual(rows.map((row) => row.keyId), [id, id, id]);
    assert.deepEqual(rows.map((row) => row.count), [4, 1, 1]);
    assert.equal(readFileSync(logPath, 'utf8').includes('127.0.0.1'), false);
    assert.equal(readFileSync(logPath, 'utf8').includes('bee@example.invalid'), false);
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
    const logPath = path.join(cmsSecretsDir(root), 'api-access-log.jsonl');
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
    assert.equal(row.ipHash, createPiiHasher({ dataPath: root }).ipHash('127.0.0.1'));
    assert.match(row.ipHash, /^h:[a-f0-9]{32}$/);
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
    assert.equal(store.path, 'cms/private/secrets/api-access-log.jsonl');
    assert.equal(store.retention.days, 400);
    assert.equal(store.retention.action, 'delete');
  });
});

test('pages follow code-point order, so a cursor does not skip a row whose id differs only by case', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const token = await makeKey(base, admin, ['products:read']);
    writeFileSync(path.join(root, 'cms', 'products.json'), JSON.stringify([
      product('p-a', 'Lower', SAME, 1),
      product('p-A', 'Upper', SAME, 2),
    ]));
    const query = `/v1/products?updated_since=${encodeURIComponent(SAME)}&limit=1`;
    const first = await api(base, bearer(token), 'GET', query);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.deepEqual(first.data.items.map((item) => item.id), ['p-A']);
    const second = await api(base, bearer(token), 'GET', `${query}&cursor=${encodeURIComponent(first.data.nextCursor)}`);
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.deepEqual(second.data.items.map((item) => item.id), ['p-a']);
    assert.equal(second.data.nextCursor, null);
  });
});

function storedProduct(root, id) {
  return JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8')).find((row) => row.id === id);
}

test('a sold-out product stays sold out, a same count does not write, and a real change emits stock.changed once', async () => {
  await withShop(async ({ base, root, admin, cms }) => {
    await enableKeys(base, admin);
    const sold = await createProduct(base, admin, { name: 'Mug', price: 100, stockQty: 8, lowStockAt: 3 });
    const marked = await api(base, admin, 'PUT', `/products/${sold.id}`, { soldOut: true });
    assert.equal(marked.status, 200, JSON.stringify(marked.data));
    assert.equal(marked.data.soldOut, true);
    assert.equal(marked.data.stockQty, 0);
    const token = await makeKey(base, admin, ['products:stock', 'products:read']);
    const seen = [];
    cms.events.subscribe('api-v1-soldout', { handle: (evt) => seen.push(evt) });
    const before = storedProduct(root, sold.id).updatedAt;
    const same = await api(base, bearer(token), 'PATCH', `/v1/products/${sold.id}/stock`, { qty: 0 });
    assert.equal(same.status, 200, JSON.stringify(same.data));
    assert.equal(same.data.stock, 0);
    assert.equal(storedProduct(root, sold.id).soldOut, true);
    assert.equal(storedProduct(root, sold.id).stockQty, 0);
    assert.equal(storedProduct(root, sold.id).updatedAt, before);
    assert.deepEqual(seen, []);
    const changed = await api(base, bearer(token), 'PATCH', `/v1/products/${sold.id}/stock`, { qty: 4 });
    assert.equal(changed.status, 409, JSON.stringify(changed.data));
    assert.equal(changed.data.error.code, 'sold_out');
    assert.equal(storedProduct(root, sold.id).soldOut, true);
    assert.equal(storedProduct(root, sold.id).stockQty, 0);
    assert.equal(storedProduct(root, sold.id).updatedAt, before);
    assert.deepEqual(seen, []);

    const live = await createProduct(base, admin, { name: 'Bowl', price: 100, stockQty: 9, lowStockAt: 3 });
    seen.length = 0;
    const untouched = await api(base, bearer(token), 'PATCH', `/v1/products/${live.id}/stock`, { qty: 9 });
    assert.equal(untouched.status, 200, JSON.stringify(untouched.data));
    assert.equal(untouched.data.stock, 9);
    assert.deepEqual(seen, []);
    const moved = await api(base, bearer(token), 'PATCH', `/v1/products/${live.id}/stock`, { qty: 2 });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    assert.equal(moved.data.stock, 2);
    assert.equal(seen.filter((evt) => evt.type === 'stock.changed').length, 1);
    assert.equal(seen.filter((evt) => evt.type === 'stock.low').length, 1);
    const again = await api(base, admin, 'GET', `/products/${sold.id}`);
    assert.equal(again.data.soldOut, true);
    const listed = await api(base, bearer(token), 'GET', '/v1/products?limit=100');
    assert.equal(listed.status, 200, JSON.stringify(listed.data));
    assert.equal(listed.data.items.find((item) => item.id === sold.id).soldOut, true);
    assert.equal(listed.data.items.find((item) => item.id === live.id).soldOut, false);

    const shirt = await createProduct(base, admin, {
      name: 'Shirt', price: 100, soldOut: true,
      options: [{ name: 'Size', values: ['S'] }],
      variants: [{ id: 's', optionValues: { Size: 'S' }, stockQty: 4 }],
    });
    const shirtBefore = storedProduct(root, shirt.id).updatedAt;
    seen.length = 0;
    const sameVariant = await api(base, bearer(token), 'PATCH', `/v1/products/${shirt.id}/stock`, { variantId: 's', qty: 4 });
    assert.equal(sameVariant.status, 200, JSON.stringify(sameVariant.data));
    assert.equal(sameVariant.data.stock, 4);
    assert.equal(storedProduct(root, shirt.id).updatedAt, shirtBefore);
    const otherVariant = await api(base, bearer(token), 'PATCH', `/v1/products/${shirt.id}/stock`, { variantId: 's', qty: 9 });
    assert.equal(otherVariant.status, 409, JSON.stringify(otherVariant.data));
    assert.equal(otherVariant.data.error.code, 'sold_out');
    assert.equal(storedProduct(root, shirt.id).variants.find((variant) => variant.id === 's').stockQty, 4);
    assert.equal(storedProduct(root, shirt.id).soldOut, true);
    assert.equal(storedProduct(root, shirt.id).updatedAt, shirtBefore);
    assert.deepEqual(seen, []);
  });
});

test('an order with a truthy test value is left out of the order list', async () => {
  const line = readFileSync(new URL('../server/api-v1.js', import.meta.url), 'utf8').split('\n').find((row) => row.includes('getAllOrders()'));
  assert.match(line, /!order\.test/);
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const token = await makeKey(base, admin, ['orders:read']);
    writeFileSync(path.join(root, 'cms', 'orders.json'), JSON.stringify([
      { id: 'ord_real', paymentStatus: 'paid', updatedAt: SAME, createdAt: SAME },
      { id: 'ord_flag', test: 1, paymentStatus: 'paid', updatedAt: SAME, createdAt: SAME },
    ]));
    const all = await api(base, bearer(token), 'GET', '/v1/orders?limit=10');
    assert.equal(all.status, 200, JSON.stringify(all.data));
    assert.deepEqual(all.data.items.map((item) => item.id), ['ord_real']);
  });
});

test('the access log trim is registered by the caller, once, after the heartbeat that runs at boot', async () => {
  const { mountApiV1 } = await import('../server/api-v1.js');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const registered = [];
  const mounted = mountApiV1({ get() {}, post() {}, put() {}, patch() {}, delete() {} }, { dataPath: mkdtempSync(path.join(tmpdir(), 'api-v1-jobs-')), ownerAuth: () => {} });
  assert.deepEqual(registered, []);
  mounted.registerJobs({ register: (spec, run) => registered.push({ spec, run }) });
  assert.equal(registered.length, 1);
  assert.equal(registered[0].spec.id, 'apiAccess.compact');
  assert.equal(registered[0].spec.everyMs, 24 * 60 * 60 * 1000);
  assert.equal(typeof registered[0].run, 'function');
  const routes = readFileSync(new URL('../server/routes.js', import.meta.url), 'utf8');
  assert.ok(routes.indexOf("id: 'heartbeat'") > 0);
  assert.ok(routes.indexOf('apiV1.registerJobs(scheduler)') > routes.indexOf("id: 'heartbeat'"));
});
