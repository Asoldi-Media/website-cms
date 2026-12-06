/** Availability changes, the waitlist and preorder cart lines. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eventsPath, parseEvents } from '../server/events.js';
import { createWaitlistStore } from '../server/waitlist.js';
import { api, browser, createProduct, payStripe, withShop } from './_shop-harness.js';

const DAY = 24 * 60 * 60 * 1000;
const CONSENT = 'Email me when this item can be bought.';

function eventsOf(root) {
  try {
    return parseEvents(readFileSync(eventsPath(root), 'utf8'));
  }
  catch {
    return [];
  }
}

function availabilityEvents(root) {
  return eventsOf(root).filter((evt) => evt.type === 'product.availability_changed');
}

function hasKey(value, key) {
  if (!value || typeof value !== 'object')
    return false;
  if (Object.prototype.hasOwnProperty.call(value, key))
    return true;
  return Object.values(value).some((item) => hasKey(item, key));
}

async function sign(base, body) {
  const res = await fetch(`${base}/email/waitlist`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  }
  catch { /* not json */ }
  return { status: res.status, data };
}

const LINE_KEYS = [
  'key', 'productId', 'variantId', 'name', 'variantLabel', 'extras', 'sku', 'kind',
  'quantity', 'rate', 'unitGrossMinor', 'discountMinor', 'lineTotalMinor', 'taxMinor',
  'refundedQty', 'fulfilledQty', 'booking', 'giftcard', 'recurring',
];

test('availability changes emit once; an identical second save and an in-stock create emit 0', async () => {
  await withShop(async ({ base, admin, root }) => {
    const stock = await createProduct(base, admin, { name: 'Desk lamp', price: 100, stockQty: 4, availability: 'in_stock' });
    assert.deepEqual(availabilityEvents(root), [], 'creating in_stock is not a change from the default');
    assert.ok(eventsOf(root).some((evt) => evt.type === 'stock.changed' && evt.data.productId === stock.id), 'stock.changed still fires');

    const soon = await createProduct(base, admin, { name: 'Winter coat', price: 200, stockQty: 3, availability: 'coming_soon' });
    const first = availabilityEvents(root);
    assert.equal(first.length, 1);
    assert.deepEqual(first[0].data, { productId: soon.id, from: 'in_stock', to: 'coming_soon' });

    const renamed = await api(base, admin, 'PUT', `/products/${soon.id}`, { name: 'Winter coat', availability: 'coming_soon' });
    assert.equal(renamed.status, 200);
    assert.equal(availabilityEvents(root).length, 1, 'the same availability emits nothing');

    const moved = await api(base, admin, 'PUT', `/products/${soon.id}`, { availability: 'preorder' });
    assert.equal(moved.status, 200);
    const second = availabilityEvents(root);
    assert.equal(second.length, 2);
    assert.deepEqual(second[1].data, { productId: soon.id, from: 'coming_soon', to: 'preorder' });

    await api(base, admin, 'PUT', `/products/${soon.id}`, { availability: 'preorder', price: 210 });
    assert.equal(availabilityEvents(root).length, 2, 'a second identical availability emits 0');
  });
});

test('waitlist: one row per address, honeypot stores 0, consent has no ip, 404 when not advertised', async () => {
  await withShop(async ({ base, admin, root }) => {
    const soon = await createProduct(base, admin, { name: 'Winter coat', price: 200, stockQty: 3, availability: 'coming_soon' });
    const lamp = await createProduct(base, admin, { name: 'Desk lamp', price: 100, stockQty: 4 });
    const rows = () => readWaitlist(root);

    const bot = await sign(base, { productId: soon.id, email: 'bot@example.no', consent: true, consentText: CONSENT, _gotcha: 'filled' });
    assert.deepEqual(bot, { status: 200, data: { ok: true } });
    assert.equal(rows().length, 0, 'a filled honeypot stores 0 rows');

    const created = await sign(base, { productId: soon.id, email: 'Ada@Example.no', consent: true, consentText: CONSENT, variantId: 'default' });
    const form = await fetch(`${base}/email/waitlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ productId: soon.id, email: 'ada@example.no', consent: 'true', consentText: CONSENT }),
    });
    const again = { status: form.status, data: await form.json() };
    assert.deepEqual(created, again, 'a duplicate sign-up, including a form post, answers like a new one');
    assert.deepEqual(created.data, { ok: true });
    const list = rows();
    assert.equal(list.length, 1);
    const row = list[0];
    assert.equal(row.email, 'ada@example.no');
    assert.equal(row.productId, soon.id);
    assert.equal(row.variantId, 'default');
    assert.equal(row.consent.text, CONSENT);
    assert.match(row.consent.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(row.createdAt, row.consent.at);
    assert.equal(hasKey(row, 'ip'), false);
    assert.equal(hasKey(row, 'userAgent'), false);
    assert.equal(JSON.stringify(row).toLowerCase().includes('user-agent'), false);

    const sold = await createProduct(base, admin, { name: 'Empty shelf', price: 50, stockQty: 0 });
    const back = await sign(base, { productId: sold.id, email: 'shelf@example.no', consent: true, consentText: CONSENT });
    assert.equal(back.status, 200, 'out of stock can join');
    const bad = await sign(base, { productId: soon.id, email: 'not-an-email', consent: true, consentText: CONSENT });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.code, 'invalid');
    const stocked = await sign(base, { productId: lamp.id, email: 'ada@example.no', consent: true, consentText: CONSENT });
    assert.equal(stocked.status, 422);
    assert.equal(stocked.data.code, 'not_eligible');

    const hidden = await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'display' });
    assert.equal(hidden.status, 200);
    const closed = await sign(base, { productId: soon.id, email: 'more@example.no', consent: true, consentText: CONSENT });
    assert.equal(closed.status, 404);
    assert.deepEqual(closed.data, { code: 'not_available' });
    assert.equal(rows().filter((item) => item.email === 'more@example.no').length, 0);
  });
});

function readWaitlist(root) {
  const file = path.join(root, 'cms', 'waitlist.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8')).entries;
  }
  catch (err) {
    if (err.code === 'ENOENT')
      return [];
    throw err;
  }
}

test('waitlist is not advertised when preorder is off, and a preorder product then behaves like coming soon', async () => {
  await withShop(async ({ base, admin }) => {
    const soon = await createProduct(base, admin, { name: 'Winter coat', price: 200, stockQty: 3, availability: 'coming_soon' });
    const pre = await createProduct(base, admin, { name: 'Spring coat', price: 180, stockQty: 2, availability: 'preorder', requiresShipping: false });
    const visitor = browser(base);
    const blocked = await visitor.postJson('/cart/add', { product: soon.id });
    assert.equal(blocked.status, 409);
    assert.deepEqual(blocked.data, { code: 'coming_soon' });

    const open = await visitor.postJson('/cart/add', { product: pre.id });
    assert.equal(open.status, 200, JSON.stringify(open.data));
    assert.equal(open.data.items[0].preorder, true);

    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'closed' })).status, 200);
    const whileClosed = await sign(base, { productId: soon.id, email: 'closed@example.no', consent: true, consentText: CONSENT });
    assert.deepEqual(whileClosed, { status: 200, data: { ok: true } }, 'closed mode advertises the waitlist');
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'none' })).status, 200);
    const whileNone = await sign(base, { productId: soon.id, email: 'none@example.no', consent: true, consentText: CONSENT });
    assert.equal(whileNone.status, 404);
    assert.equal(whileNone.data.code, 'not_available');
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'sell' })).status, 200);

    const features = await api(base, admin, 'GET', '/features');
    const off = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'shop.preorder': false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    const hidden = await sign(base, { productId: soon.id, email: 'ada@example.no', consent: true, consentText: CONSENT });
    assert.equal(hidden.status, 404);
    assert.equal(hidden.data.code, 'not_available');
    const buyer = browser(base);
    const refused = await buyer.postJson('/cart/add', { product: pre.id });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.data, { code: 'coming_soon' });
  });
});

test('an in-stock order gains no preorder key; a preorder order line carries preorder true', async () => {
  await withShop(async ({ base, admin, hub }) => {
    const lamp = await createProduct(base, admin, { name: 'Desk lamp', price: 100, stockQty: 4, requiresShipping: false });
    const coat = await createProduct(base, admin, { name: 'Spring coat', price: 180, stockQty: 2, availability: 'preorder', requiresShipping: false });

    async function buy(product) {
      const visitor = browser(base);
      const added = await visitor.postJson('/cart/add', { product: product.id });
      assert.equal(added.status, 200, JSON.stringify(added.data));
      const start = await visitor.post('/checkout', { provider: 'stripe', terms: '1', email: 'buyer@example.no' });
      assert.equal(start.status, 303, start.text.slice(0, 400));
      const id = start.location.split('/').pop();
      hub.sessions.get(id).customerEmail = 'buyer@example.no';
      const receipt = await payStripe(hub, visitor, id);
      assert.equal(receipt.status, 200, receipt.text.slice(0, 300));
      const order = (await api(base, admin, 'GET', '/orders')).data[0];
      return { added, order };
    }

    const stock = await buy(lamp);
    assert.equal(Object.hasOwn(stock.added.data.items[0], 'preorder'), false);
    assert.deepEqual(Object.keys(stock.order.lines[0]), LINE_KEYS);
    assert.equal(JSON.stringify(stock.order).includes('preorder'), false);

    const ahead = await buy(coat);
    assert.equal(ahead.added.data.items[0].preorder, true);
    assert.equal(ahead.order.lines[0].preorder, true);
    assert.deepEqual(Object.keys(ahead.order.lines[0]), [...LINE_KEYS, 'preorder']);
  });
});

test('waitlist retention keeps day 29 and month 11, and drops day 30 and month 12', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-waitlist-'));
  try {
    let now = Date.parse('2026-01-15T00:00:00.000Z');
    const store = createWaitlistStore({ dataPath: root, clock: () => now });
    const open = store.add({ productId: 'p-open', email: 'open@example.no', consentText: CONSENT });
    const told = store.add({ productId: 'p-told', email: 'told@example.no', consentText: CONSENT });
    store.markNotified(told.entry.id, now);
    const late = store.add({ productId: 'p-late', email: 'late@example.no', consentText: CONSENT, now: Date.parse('2025-01-15T00:00:00.000Z') });
    store.markNotified(late.entry.id, now);

    assert.equal(store.purge(now + 29 * DAY), 0, 'day 29 after a notice keeps the row, even one created a year earlier');
    assert.equal(store.purge(now + 30 * DAY), 2, 'day 30 drops notified rows');
    assert.deepEqual(store.list().map((row) => row.id), [open.entry.id]);
    assert.equal(store.purge(Date.parse('2026-12-15T00:00:00.000Z')), 0, 'month 11 keeps an open row');
    assert.equal(store.purge(Date.parse('2027-01-15T00:00:00.000Z')), 1, 'month 12 drops an open row');
    assert.equal(store.list().length, 0);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('one mail per address per UTC day', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-waitlist-mail-'));
  try {
    const store = createWaitlistStore({ dataPath: root });
    const day = Date.parse('2026-06-01T10:00:00.000Z');
    assert.equal(store.canMail('Ada@Example.no', day), true);
    assert.equal(store.recordMail('ada@example.no', day), true);
    assert.equal(store.canMail('ada@example.no', day + 60_000), false);
    assert.equal(store.recordMail('ada@example.no', day + 60_000), false, 'a second record the same day sends 0');
    assert.equal(store.canMail('ada@example.no', day + DAY), true);
    assert.equal(store.recordMail('other@example.no', day), true);
    assert.equal(store.canMail('not-an-email', day), false);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the public waitlist route is rate limited per client address', async () => {
  await withShop(async ({ base, admin }) => {
    const soon = await createProduct(base, admin, { name: 'Winter coat', price: 200, stockQty: 3, availability: 'coming_soon' });
    for (let n = 0; n < 5; n += 1) {
      const res = await sign(base, { productId: soon.id, email: `person${n}@example.no`, consent: true, consentText: CONSENT });
      assert.equal(res.status, 200, String(n));
    }
    const blocked = await sign(base, { productId: soon.id, email: 'person9@example.no', consent: true, consentText: CONSENT });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.data.code, 'rate_limited');
  });
});
