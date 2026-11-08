// The customer admin endpoints (list filters, view, CSV export, the consent summary, the person's export and erase
// through the personal-data registry) and the API's customer reads, each of which writes one access-log row that
// holds hashes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, employee } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { createTokenSigner } from '../server/admin-token.js';
import { createCustomerAccessLog, createCustomersApiReader, customerAccessLogPath } from '../server/privacy/access-log.js';
import { emailTombstone, privacyAuditPath } from '../server/privacy/registry.js';
import { createCustomers } from '../server/shop/customers.js';
import { createShopDb } from '../server/shop/db.js';

const DAY = 24 * 60 * 60_000;
const at = (days) => new Date(Date.now() - days * DAY).toISOString();

const CUSTOMERS = [
  { id: 'cus_trofast', email: 'trofast@example.test', name: 'Trofast Kunde', phone: '+4790000001', orderIds: ['o1', 'o2'], totalSpentMinor: 30000, firstOrderAt: at(200), lastOrderAt: at(10), tags: ['vip'], note: 'Liker blått', sources: ['checkout'], consent: { marketing: { status: 'granted', at: at(200), source: 'checkout', text: 'Ja takk', textHash: 'sha256:abc' } }, emailState: { evidence: { grade: 'checkout', at: at(200), textHash: 'sha256:abc', ipHash: 'h:1234' }, doubleOptIn: { required: false, confirmedAt: at(200) }, automations: { welcomeSentAt: at(199) } }, createdAt: at(200), updatedAt: at(10) },
  { id: 'cus_borte', email: 'borte@example.test', name: 'Borte Kunde', orderIds: ['o3'], totalSpentMinor: 10000, firstOrderAt: at(120), lastOrderAt: at(120), tags: [], note: '=SUM(A1)', sources: ['checkout'], consent: { marketing: null }, createdAt: at(120), updatedAt: at(120) },
];
const ORDERS = [
  { id: 'o1', number: '1001', lines: [], totalMinor: 10000, customerEmail: 'trofast@example.test', paymentStatus: 'paid', status: 'new', createdAt: at(200), purchasedAt: at(200) },
  { id: 'o2', number: '1002', lines: [], totalMinor: 20000, customerEmail: 'trofast@example.test', paymentStatus: 'paid', status: 'new', createdAt: at(10), purchasedAt: at(10) },
  { id: 'o3', number: '1003', lines: [], totalMinor: 10000, customerEmail: 'borte@example.test', paymentStatus: 'paid', status: 'new', createdAt: at(120), purchasedAt: at(120) },
];

function seedData(dataPath) {
  mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
  writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify(CUSTOMERS));
  writeFileSync(path.join(dataPath, 'cms', 'orders.json'), JSON.stringify(ORDERS));
}

const sso = () => ({ Authorization: `Bearer ${createTokenSigner('test-secret').sign({ role: 'admin', username: 'asoldi-support', rank: 'admin', sso: true, by: 'support@example.com' }, 60 * 60_000)}` });

test('list filters, view and the CSV export of the customer list', async () => {
  await withEmailSite(async ({ base, admin }) => {
    const all = await api(base, admin, 'GET', '/shop/admin/customers');
    assert.deepEqual(all.data.map((c) => c.id).sort(), ['cus_borte', 'cus_trofast']);
    assert.deepEqual((await api(base, admin, 'GET', '/shop/admin/customers?filter=repeat')).data.map((c) => c.id), ['cus_trofast']);
    assert.deepEqual((await api(base, admin, 'GET', '/shop/admin/customers?filter=lapsed90')).data.map((c) => c.id), ['cus_borte']);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/customers?filter=nonsense')).status, 400);
    const view = await api(base, admin, 'GET', '/shop/admin/customers/cus_trofast');
    assert.deepEqual(view.data.orders.map((o) => o.id).sort(), ['o1', 'o2']);
    const csv = await fetch(`${base}/shop/admin/customers/export.csv?sep=semicolon`, { headers: admin });
    assert.equal(csv.status, 200);
    const bytes = Buffer.from(await csv.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a byte order mark for Excel');
    const text = bytes.subarray(3).toString('utf8');
    assert.match(text.split('\r\n')[0], /^E-post;Navn;/);
    assert.ok(text.includes("'=SUM(A1)"), 'a formula-like note is quoted');
  }, { mode: 'local', siteSeed: SEED, seedData });
});

test('the consent summary of a customer, for staff, without hashes', async () => {
  await withEmailSite(async ({ base, admin }) => {
    const res = await api(base, admin, 'GET', '/shop/admin/customers/cus_trofast/privacy');
    assert.equal(res.status, 200);
    assert.equal(res.data.eligibility, 'eligible');
    assert.deepEqual(res.data.marketing, { status: 'granted', at: CUSTOMERS[0].consent.marketing.at, source: 'checkout' });
    assert.equal(res.data.evidence.grade, 'checkout');
    assert.ok(res.data.automations.welcomeSentAt);
    assert.equal(JSON.stringify(res.data).includes('h:1234'), false, 'no hash of the visitor\'s address');
    const none = await api(base, admin, 'GET', '/shop/admin/customers/cus_borte/privacy');
    assert.equal(none.data.eligibility, 'none');
    const staff = await employee(base, admin);
    assert.equal((await api(base, staff, 'GET', '/shop/admin/customers/cus_trofast/privacy')).status, 200);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/customers/cus_ukjent/privacy')).status, 404);
  }, { mode: 'local', siteSeed: SEED, seedData });
});

test('a customer\'s export and erase go through the registry: owner only, confirm repeats the address, support gives a reason', async () => {
  await withEmailSite(async ({ base, admin, dataPath, cms }) => {
    const staff = await employee(base, admin);
    assert.equal((await api(base, staff, 'POST', '/shop/admin/customers/cus_trofast/export', {})).status, 403);
    const exported = await api(base, admin, 'POST', '/shop/admin/customers/cus_trofast/export', {});
    assert.equal(exported.status, 200);
    assert.equal(exported.data.email, 'trofast@example.test');
    assert.deepEqual(Object.keys(exported.data.stores).sort(), cms.privacy.list().map((s) => s.id).sort(), 'a section per store');
    assert.deepEqual(exported.data.stores.customers.emailState, CUSTOMERS[0].emailState);

    assert.equal((await api(base, sso(), 'POST', '/shop/admin/customers/cus_trofast/export', {})).data.code, 'reason_required');
    assert.equal((await api(base, admin, 'POST', '/shop/admin/customers/cus_trofast/erase', { confirm: 'feil@example.test' })).data.code, 'confirm_required');
    assert.equal((await api(base, sso(), 'POST', '/shop/admin/customers/cus_trofast/erase', { confirm: 'trofast@example.test' })).data.code, 'reason_required');
    const erased = await api(base, sso(), 'POST', '/shop/admin/customers/cus_trofast/erase', { confirm: 'trofast@example.test', reason: 'Kunden ba om sletting' });
    assert.equal(erased.status, 200, JSON.stringify(erased.data));
    assert.equal(erased.data.email, emailTombstone('trofast@example.test'));
    assert.equal(cms.shop.customers.getById('cus_trofast'), null);
    const audit = readFileSync(privacyAuditPath(dataPath), 'utf8');
    assert.equal(audit.includes('trofast@example.test'), false);
    assert.deepEqual(audit.trim().split('\n').map((l) => JSON.parse(l).action), ['export', 'erase']);
    assert.equal((await api(base, admin, 'POST', '/shop/admin/customers/cus_trofast/erase', { confirm: 'trofast@example.test' })).status, 404, 'gone');
  }, { mode: 'engine', siteSeed: SEED, seedData });
});

test('every API read of customers writes one access-log row with hashes only; the owner can read the log', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-access-'));
  try {
    mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify(CUSTOMERS));
    const customers = createCustomers({ db: createShopDb(dataPath), dataPath });
    const hasher = { ipHash: (ip) => `h:${ip.length}` };
    const accessLog = createCustomerAccessLog({ dataPath, hasher });
    const reader = createCustomersApiReader({ customers, accessLog });
    const list = reader.list({ keyId: 'key_pos', ip: '203.0.113.9', filter: 'all' });
    assert.equal(list.items.length, 2);
    assert.deepEqual(list.items.find((c) => c.id === 'cus_trofast').consent, { marketing: 'granted', eligibility: 'eligible' });
    assert.equal('note' in list.items[0], false, 'the note stays in the admin');
    assert.equal(reader.get('cus_borte', { keyId: 'key_pos' }).email, 'borte@example.test');
    assert.equal(reader.get('cus_ukjent', { keyId: 'key_pos' }), null);
    assert.equal(reader.list({ keyId: 'key_pos', filter: 'nonsense' }), null);
    const rows = accessLog.rows();
    assert.equal(rows.length, 4, 'one row per call, a miss and a refused filter included');
    const [refused, miss, one, first] = rows;
    assert.deepEqual([first.count, first.keyId, first.via], [2, 'key_pos', 'api']);
    assert.deepEqual(first.customerIds.sort(), ['cus_borte', 'cus_trofast']);
    assert.deepEqual(first.emailHashes.sort(), [emailTombstone('borte@example.test'), emailTombstone('trofast@example.test')].sort());
    assert.equal(first.ipHash, 'h:11');
    assert.deepEqual([one.count, one.customerIds], [1, ['cus_borte']]);
    assert.deepEqual([miss.count, refused.count], [0, 0]);
    const text = readFileSync(customerAccessLogPath(dataPath), 'utf8');
    assert.equal(text.includes('@'), false, 'no address in the log');
    assert.equal(text.includes('203.0.113.9'), false, 'no client address');
    assert.equal(accessLog.rowsFor('borte@example.test').length, 2, 'the personal-data export finds the rows by hash');
    assert.equal(accessLog.removeExpired(Date.now() + 401 * DAY), 4);
    assert.equal(accessLog.rows().length, 0);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
  await withEmailSite(async ({ base, admin, cms }) => {
    createCustomersApiReader({ customers: cms.shop.customers, accessLog: cms.customerAccess }).get('cus_trofast', { keyId: 'key_pos' });
    const res = await api(base, admin, 'GET', '/admin/privacy/access-log');
    assert.equal(res.status, 200);
    assert.equal(res.data.rows.length, 1);
    assert.equal(res.data.rows[0].customerIds[0], 'cus_trofast');
    const staff = await employee(base, admin);
    assert.equal((await api(base, staff, 'GET', '/admin/privacy/access-log')).status, 403);
    assert.ok(cms.privacy.list().some((s) => s.id === 'customer-access' && s.retention.days === 400));
  }, { mode: 'local', siteSeed: SEED, seedData });
});
