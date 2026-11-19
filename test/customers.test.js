// The customer record (server/shop/customers.js): rows keyed by the normalized address, the list
// filters, consent evidence, the email engine's hook, customer.created once, and the admin list and
// CSV export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, browser, createProduct, employee, payStripe, withShop } from './_shop-harness.js';
import { consentTextHash, createCustomers, normalizeCustomerEmail, parseCustomerFilter } from '../server/shop/customers.js';
import { createShopDb } from '../server/shop/db.js';
import { createFileLock } from '../server/file-lock.js';

const NOW = Date.parse('2026-11-04T10:00:00Z');
const DAY = 86_400_000;

function setup() {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-customers-'));
  const emitted = [];
  const events = { emit: (type, data) => { emitted.push({ type, data }); return { type }; } };
  const customers = createCustomers({ db: createShopDb(dataPath), dataPath, events, clock: () => NOW });
  return { dataPath, emitted, customers, done: () => rmSync(dataPath, { recursive: true, force: true }) };
}

function order(id, email, totalMinor, daysAgo, extra = {}) {
  return { id, customerEmail: email, customerName: 'Kunde', customerPhone: '+4700000000', totalMinor, createdAt: new Date(NOW - daysAgo * DAY).toISOString(), ...extra };
}

test('rows are keyed by the normalized address, orders add up once, and customer.created is emitted once', () => {
  const { customers, emitted, done } = setup();
  try {
    assert.equal(normalizeCustomerEmail('  Ola@Example.COM '), 'ola@example.com');
    assert.equal(customers.upsertFromOrder(order('o1', ' Ola@Example.com', 10000, 10)).created, true);
    assert.equal(customers.upsertFromOrder(order('o2', 'ola@example.com', 5000, 2)).created, false);
    assert.equal(customers.upsertFromOrder(order('o2', 'OLA@example.com', 5000, 2)).created, false, 'the same order twice');
    assert.equal(customers.upsertFromOrder(order('o3', 'not-an-address', 5000, 2)), null);
    const row = customers.get('OLA@EXAMPLE.COM');
    assert.equal(row.email, 'ola@example.com');
    assert.deepEqual(row.orderIds, ['o1', 'o2']);
    assert.equal(row.orderCount, 2);
    assert.equal(row.totalSpentMinor, 15000);
    assert.equal(row.firstOrderAt, new Date(NOW - 10 * DAY).toISOString());
    assert.equal(row.lastOrderAt, new Date(NOW - 2 * DAY).toISOString());
    assert.deepEqual(row.sources, ['checkout']);
    assert.deepEqual(emitted.map((e) => [e.type, e.data.email]), [['customer.created', 'ola@example.com']]);
  } finally {
    done();
  }
});

test('an apostrophe in the local part is an address: the buyer gets a customer row; one in the domain is not', () => {
  const { customers, emitted, done } = setup();
  try {
    assert.equal(normalizeCustomerEmail(" O'Neil@Example.com "), "o'neil@example.com");
    assert.equal(normalizeCustomerEmail("o'neil@exam'ple.com"), '');
    assert.equal(customers.upsertFromOrder(order('o1', "O'Neil@example.com", 10000, 1)).created, true);
    assert.equal(customers.get("o'neil@example.com").orderCount, 1);
    assert.equal(customers.get('neil@example.com'), null, 'another address');
    assert.deepEqual(emitted.map((e) => e.data.email), ["o'neil@example.com"]);
  } finally {
    done();
  }
});

test('(a) the list filters: buyers, repeat, lapsed90, tag and spent-gt match the fixture', () => {
  const { customers, done } = setup();
  try {
    customers.upsertFromOrder(order('o1', 'repeat@example.com', 30000, 5));
    customers.upsertFromOrder(order('o2', 'repeat@example.com', 20000, 1));
    customers.upsertFromOrder(order('o3', 'lapsed@example.com', 9000, 120));
    customers.upsertFromOrder(order('o4', 'recent@example.com', 1000, 10));
    customers.setMarketingConsent('signup@example.com', { granted: true, source: 'form', text: 'Ja takk' });
    customers.update(customers.get('recent@example.com').id, { tags: ['VIP', 'nabo'], note: 'Ringer ofte' });
    const emails = (filter) => customers.list({ filter }).items.map((r) => r.email).sort();
    assert.deepEqual(emails('all'), ['lapsed@example.com', 'recent@example.com', 'repeat@example.com', 'signup@example.com']);
    assert.deepEqual(emails('buyers'), ['lapsed@example.com', 'recent@example.com', 'repeat@example.com']);
    assert.deepEqual(emails('repeat'), ['repeat@example.com']);
    assert.deepEqual(emails('lapsed90'), ['lapsed@example.com']);
    assert.deepEqual(emails('tag:vip'), ['recent@example.com']);
    assert.deepEqual(emails('spent-gt:100'), ['repeat@example.com']);
    assert.deepEqual(emails('spent-gt:80,5'), ['lapsed@example.com', 'repeat@example.com']);
    assert.equal(parseCustomerFilter('nonsense'), null);
    assert.equal(customers.list({ filter: 'nonsense' }), null);
    assert.deepEqual(customers.list({ q: 'REPEAT' }).items.map((r) => r.email), ['repeat@example.com']);
    const page = customers.list({ page: 2, pageSize: 3 });
    assert.equal(page.total, 4);
    assert.equal(page.items.length, 1);
  } finally {
    done();
  }
});

test('marketing consent is owned here: server time, exact text and its hash; a withdrawal keeps the evidence of when', () => {
  const { customers, emitted, done } = setup();
  try {
    const granted = customers.setMarketingConsent('Kari@Example.com', { granted: true, source: 'checkout-checkbox', text: 'Ja, send meg tilbud på e-post' });
    assert.equal(granted.email, 'kari@example.com');
    assert.deepEqual(granted.consent.marketing, { status: 'granted', at: new Date(NOW).toISOString(), source: 'checkout-checkbox', text: 'Ja, send meg tilbud på e-post', textHash: consentTextHash('Ja, send meg tilbud på e-post') });
    assert.deepEqual(granted.sources, ['consent']);
    assert.deepEqual(emitted.map((e) => e.type), ['customer.created'], 'a contact made by consent is a new customer');
    const withdrawn = customers.setMarketingConsent('kari@example.com', { granted: false, source: 'unsubscribe' });
    assert.equal(withdrawn.consent.marketing.status, 'withdrawn');
    assert.equal(emitted.length, 1);
    assert.throws(() => customers.setMarketingConsent('nope', { granted: true }));
  } finally {
    done();
  }
});

test('patchEmail is the email engine\'s hook: it merges into emailState and makes a row only when asked', () => {
  const { customers, emitted, done } = setup();
  try {
    assert.equal(customers.patchEmail('nobody@example.com', { eligibility: 'none' }), null, 'no row without create');
    assert.equal(customers.get('nobody@example.com'), null);
    customers.upsertFromOrder(order('o1', 'ola@example.com', 1000, 1));
    customers.patchEmail('OLA@example.com', { eligibility: 'eligible', engagement: { sent: 1 } });
    const row = customers.patchEmail('ola@example.com', { doubleOptIn: { required: false } });
    assert.equal(row.email, 'ola@example.com', 'the address field stays the address');
    assert.deepEqual(row.emailState, { eligibility: 'eligible', engagement: { sent: 1 }, doubleOptIn: { required: false } });
    const made = customers.patchEmail('ny@example.com', { eligibility: 'pending_doi' }, { create: true });
    assert.deepEqual(made.sources, ['email']);
    assert.deepEqual(emitted.map((e) => e.data.email), ['ola@example.com', 'ny@example.com']);
    assert.equal(customers.erase('NY@example.com'), 1);
    assert.equal(customers.erase('ny@example.com'), 0);
  } finally {
    done();
  }
});

test('admin: the list keeps its array shape with filters and X-Total-Count; the owner exports CSV with a BOM and a semicolon option', async () => {
  await withShop(async ({ base, hub, admin }) => {
    const product = await createProduct(base, admin, { name: 'Kopp', price: 150 });
    for (const email of ['a@example.com', 'a@example.com', 'b@example.com']) {
      const v = browser(base);
      assert.equal((await v.post('/cart/add', { product: product.id })).status, 303);
      const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email });
      const id = start.location.split('/').pop();
      hub.sessions.get(id).customerEmail = email;
      assert.equal((await payStripe(hub, v, id)).status, 200);
    }
    const all = await api(base, admin, 'GET', '/shop/admin/customers');
    assert.ok(Array.isArray(all.data));
    assert.equal(all.headers.get('x-total-count'), '2');
    const repeat = await api(base, admin, 'GET', '/shop/admin/customers?filter=repeat');
    assert.deepEqual(repeat.data.map((c) => [c.email, c.orderCount]), [['a@example.com', 2]]);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/customers?filter=bogus')).status, 400);
    const a = repeat.data[0];
    await api(base, admin, 'PUT', `/shop/admin/customers/${a.id}`, { tags: ['vip'], note: '=HYPERLINK("x")' });
    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'GET', '/shop/admin/customers/export.csv')).status, 403, 'the export is for the owner');
    const csv = await fetch(`${base}/shop/admin/customers/export.csv?sep=semicolon&filter=tag:vip`, { headers: admin });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    const bytes = Buffer.from(await csv.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
    const lines = bytes.subarray(3).toString('utf8').trim().split('\r\n');
    assert.equal(lines[0].split(';')[0], 'E-post');
    assert.equal(lines.length, 2);
    assert.match(lines[1], /^a@example\.com;/);
    assert.match(lines[1], /"'=HYPERLINK\(""x""\)"/, 'a formula is neutralized');
    const comma = await (await fetch(`${base}/shop/admin/customers/export.csv`, { headers: admin })).text();
    assert.equal(comma.replace(/^\uFEFF/, '').split('\r\n')[0].split(',').length, 10);
    const detail = await api(base, admin, 'GET', `/shop/admin/customers/${a.id}`);
    assert.equal(detail.data.orders.length, 2);
  });
});

test('the unpaged admin list and the owner\'s CSV export hold every customer (700 rows), a page at most 500', async () => {
  await withShop(async ({ base, root, admin }) => {
    const at = new Date(NOW).toISOString();
    const rows = Array.from({ length: 700 }, (_, i) => ({ id: `cus_${i}`, email: `kunde${i}@example.com`, name: '', phone: '', orderIds: [], totalSpentMinor: 0, tags: [], note: '', createdAt: at, updatedAt: at }));
    mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), JSON.stringify(rows));
    const all = await api(base, admin, 'GET', '/shop/admin/customers');
    assert.equal(all.data.length, 700, 'every row without paging');
    assert.equal(all.headers.get('x-total-count'), '700');
    const page = await api(base, admin, 'GET', '/shop/admin/customers?page=1&pageSize=1000');
    assert.equal(page.data.length, 500, 'a page is clamped to 500');
    const second = await api(base, admin, 'GET', '/shop/admin/customers?page=2&pageSize=500');
    assert.equal(second.data.length, 200);
    const csv = (await (await fetch(`${base}/shop/admin/customers/export.csv`, { headers: admin })).text()).replace(/^\uFEFF/, '').trim().split('\r\n');
    assert.equal(csv.length, 701, 'the header and all 700 customers');
    assert.equal(new Set(csv.slice(1).map((line) => line.split(',')[0])).size, 700);
  });
});

test('a customer change that cannot get the lock writes nothing and fails with busy; the admin answers 503 and a later change works', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-customers-busy-'));
  try {
    const db = createShopDb(dataPath);
    const customers = createCustomers({ db, dataPath, clock: () => NOW, lockWaitMs: 50 });
    const holder = createFileLock(path.join(dataPath, 'cms', 'private', 'state', 'customers.lock'));
    assert.equal(holder.tryAcquire(), true);
    assert.throws(() => customers.upsertFromOrder(order('o1', 'ola@example.com', 1000, 1)), { code: 'busy' });
    assert.throws(() => customers.setMarketingConsent('ola@example.com', { granted: true, text: 'Ja takk' }), { code: 'busy' });
    assert.deepEqual(db.list('customers'), [], 'nothing was written without the lock');
    holder.release();
    assert.equal(customers.upsertFromOrder(order('o1', 'ola@example.com', 1000, 1)).created, true);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
  await withShop(async ({ base, root, admin }) => {
    const at = new Date(NOW).toISOString();
    mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), JSON.stringify([{ id: 'cus_1', email: 'ola@example.com', orderIds: [], tags: [], note: '', createdAt: at, updatedAt: at }]));
    const holder = createFileLock(path.join(root, 'cms', 'private', 'state', 'customers.lock'));
    assert.equal(holder.tryAcquire(), true);
    const busy = await api(base, admin, 'PUT', '/shop/admin/customers/cus_1', { note: 'Ringer tilbake' });
    assert.equal(busy.status, 503);
    assert.equal(busy.data.code, 'busy');
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'shop', 'customers.json'), 'utf8'))[0].note, '', 'unchanged');
    holder.release();
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/customers/cus_1', { note: 'Ringer tilbake' })).status, 200);
  });
});
