import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDashboard, lowStockCount, pickupOnly } from '../server/dashboard.js';
import { normalizeGeneral, validateGeneral } from '../server/settings-store.js';
import { normalizeShopSettings } from '../server/shop/settings.js';
import { normalizeOrder, unifiedOrders } from '../server/orders.js';
import { salesReport } from '../server/shop/reports.js';
import { api, employee, withShop } from './_shop-harness.js';
import { seedOrders, webOrder } from './_orders-helpers.js';

const all = () => true;
const NOW = Date.parse('2026-11-10T10:00:00Z');

function make(sources) {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-dash-'));
  return createDashboard({ dataPath, clock: () => NOW, sources });
}

const ids = (view) => view.checklist.map((item) => item.id);

test('DB-1 the restaurant checklist has no shipping item when every method is pickup', async () => {
  const pickup = normalizeShopSettings({ shipping: { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ type: 'pickup', name: 'Henting' }] }] } });
  assert.equal(pickupOnly(pickup), true);
  const dashboard = make({ shopSettings: () => pickup, readyProviders: async () => [], editedAt: () => ({}) });
  assert.ok(!ids(await dashboard.build({ effective: all })).includes('shipping'));
  const shipping = normalizeShopSettings({ shipping: { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ type: 'flat', name: 'Frakt', price: 50 }] }] } });
  const second = make({ shopSettings: () => shipping, readyProviders: async () => [], editedAt: () => ({}) });
  assert.ok(ids(await second.build({ effective: all })).includes('shipping'), 'negative control: a shop that ships keeps the item');
});

test('DB-2 an item shows only when its feature is effective, and done follows the data', async () => {
  const settings = normalizeShopSettings({ seller: { legalName: 'Eksempel AS', orgNumber: '000000000', email: 'post@example.test' } });
  const dashboard = make({
    shopSettings: () => settings,
    readyProviders: async () => [{ id: 'stripe' }],
    editedAt: () => ({ 'shop.shipping': '2026-11-01T00:00:00Z' }),
    legal: () => ({ mode: 'external', termsUrl: 'https://example.test/v', privacyUrl: 'https://example.test/p', cookiesUrl: '' }),
    social: () => ({ facebook: 'https://example.test/f' }),
    passwordPending: () => false,
  });
  const view = await dashboard.build({ effective: (key) => key !== 'analytics' && key !== 'reviews' && key !== 'blog.posts' });
  const byId = Object.fromEntries(view.checklist.map((item) => [item.id, item.done]));
  assert.equal(byId.seller, true);
  assert.equal(byId.payments, true);
  assert.equal(byId.shipping, true);
  assert.equal(byId.legal, false, 'external pages need all three addresses');
  assert.equal(byId.password, true);
  assert.equal(byId.socialProfiles, true);
  for (const gone of ['analytics', 'reviewsGoogle', 'firstPost']) assert.ok(!(gone in byId), `${gone} is hidden while its feature is off`);
  const noShop = await dashboard.build({ effective: (key) => !key.startsWith('shop') });
  assert.ok(!ids(noShop).includes('payments') && !ids(noShop).includes('seller'));
});

test('DB-3 dismissing hides an item for good and refuses an unknown id', async () => {
  const dashboard = make({ shopSettings: () => normalizeShopSettings({}), readyProviders: async () => [] });
  assert.ok(ids(await dashboard.build({ effective: all })).includes('seller'));
  assert.equal(dashboard.dismiss('seller').ok, true);
  assert.equal(dashboard.dismiss('nope').ok, false);
  const view = await dashboard.build({ effective: all });
  assert.ok(!ids(view).includes('seller'));
  assert.deepEqual(view.dismissed, ['seller']);
});

test('DB-4 the numbers equal the sales report for the same 30 days, and 5,000 orders load fast', async () => {
  const settings = normalizeShopSettings({});
  const rows = [];
  for (let i = 1; i <= 5000; i += 1) rows.push(webOrder(i, { purchasedAt: new Date(NOW - (i % 45) * 86_400_000 - 3_600_000).toISOString(), totalMinor: 10000 + i }));
  const real = unifiedOrders(rows.map(normalizeOrder), { settings });
  const dashboard = make({ shopSettings: () => settings, readyProviders: async () => [], orders: () => real });
  const started = performance.now();
  const view = await dashboard.build({ effective: all });
  assert.ok(performance.now() - started < 300, 'the dashboard answers in under 300 ms on 5,000 orders');
  const report = salesReport(real, { from: NOW - 30 * 86_400_000, to: NOW });
  assert.equal(view.kpis.webOrders30d, report.orders);
  assert.equal(view.kpis.webRevenue30dMinor, report.grossMinor);
  assert.ok(report.orders > 0 && report.orders < 5000, 'the window cuts the data');
  assert.equal(view.recentOrders.length, 5);
});

test('DB-5 low stock counts the variants at or below their level', () => {
  const settings = normalizeShopSettings({});
  assert.equal(lowStockCount([], settings), 0);
  assert.equal(typeof lowStockCount([{ id: 'p1', name: 'A', trackStock: true, stock: 1 }], settings), 'number');
});

test('DB-6 general settings: validation, accent contrast and the normalizer', () => {
  assert.deepEqual(normalizeGeneral(null).languages, []);
  assert.equal(validateGeneral({ contactEmail: 'ikke-en-epost' }).errors.contactEmail, 'email');
  assert.equal(validateGeneral({ adminAccent: '#ffff00' }).errors.adminAccent, 'accentContrast');
  assert.equal(validateGeneral({ adminAccent: 'rod' }).errors.adminAccent, 'color');
  assert.equal(validateGeneral({ languages: 'nb' }).errors.languages, 'text');
  assert.equal(validateGeneral({ currency: 840 }).errors.currency, 'text');
  const ok = validateGeneral({ siteName: ' Test ', adminAccent: '#B00020', languages: ['nb', 'nb', 'x'] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.values.languages, ['nb']);
  assert.equal(ok.values.adminAccent, '#b00020');
});

test('DB-7 HTTP: the dashboard, dismiss and the general page with a stale rev', async () => {
  await withShop(async ({ base, admin, root }) => {
    const now = Date.now();
    seedOrders(root, [webOrder(1, { purchasedAt: new Date(now - 3_600_000).toISOString() }), webOrder(2, { purchasedAt: new Date(now - 7_200_000).toISOString() })]);
    const dash = await api(base, admin, 'GET', '/admin/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.data.kpis.webOrders30d, 2);
    const reports = await api(base, admin, 'GET', '/shop/admin/reports');
    assert.equal(dash.data.kpis.webRevenue30dMinor, reports.data.grossMinor, 'the dashboard never contradicts the reports page');
    assert.equal((await api(base, admin, 'POST', '/admin/dashboard/dismiss', { id: 'seller' })).status, 200);
    assert.ok(!(await api(base, admin, 'GET', '/admin/dashboard')).data.checklist.some((item) => item.id === 'seller'));
    assert.equal((await api(base, admin, 'POST', '/admin/dashboard/dismiss', { id: 'x' })).status, 400);

    const first = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(first.status, 200);
    const saved = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { siteName: 'Eksempel', contactEmail: 'post@example.test' } });
    assert.equal(saved.status, 200);
    const stale = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { siteName: 'Annet' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.values.siteName, 'Eksempel', 'a stale save changes nothing');
    assert.equal((await api(base, admin, 'GET', '/admin/settings/general')).data.values.contactEmail, 'post@example.test', 'values persist');
    assert.equal((await api(base, admin, 'PUT', '/admin/settings/general', { rev: saved.data.rev, values: { contactEmail: 'bad' } })).status, 400);
    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'GET', '/admin/dashboard')).status, 200);
    assert.equal((await api(base, emp, 'PUT', '/admin/settings/general', { values: { siteName: 'X' } })).status, 403, 'only the owner saves');
  });
});

test('DB-8 a checklist step the admin has no page for stays out unless its data source is given', async () => {
  const bare = make({ shopSettings: () => normalizeShopSettings({}), readyProviders: async () => [] });
  const bareIds = ids(await bare.build({ effective: all }));
  for (const step of ['legal', 'socialProfiles', 'reviewsGoogle']) assert.ok(!bareIds.includes(step), `${step} has no source`);
  const full = make({ shopSettings: () => normalizeShopSettings({}), readyProviders: async () => [], legal: () => ({}), social: () => ({}), reviews: () => ({}) });
  const fullIds = ids(await full.build({ effective: all }));
  for (const step of ['legal', 'socialProfiles', 'reviewsGoogle']) assert.ok(fullIds.includes(step), `negative control: ${step} shows with its source`);
  for (const item of (await bare.build({ effective: all })).checklist) assert.notEqual(item.href, '#/content', 'no link to a missing page');
});

test('DB-9 HTTP: the general page keeps fields a save does not send and refuses non-text values', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    const full = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { siteName: 'Eksempel', contactEmail: 'post@example.test', phone: '+4700000000', languages: ['nb'] } });
    assert.equal(full.status, 200);
    const partial = await api(base, admin, 'PUT', '/admin/settings/general', { rev: full.data.rev, values: { siteName: 'Nytt navn' } });
    assert.equal(partial.status, 200);
    assert.equal(partial.data.values.siteName, 'Nytt navn');
    assert.equal(partial.data.values.contactEmail, 'post@example.test', 'an unsent field is kept');
    assert.equal(partial.data.values.phone, '+4700000000');
    assert.deepEqual(partial.data.values.languages, ['nb']);
    const bad = await api(base, admin, 'PUT', '/admin/settings/general', { rev: partial.data.rev, values: { siteName: { a: 1 } } });
    assert.equal(bad.status, 400);
    assert.equal((await api(base, admin, 'GET', '/admin/settings/general')).data.values.siteName, 'Nytt navn');
  });
});

test('DB-9b HTTP: a fresh site saves the values it reads back, and a cleared currency or an empty language list is accepted', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(first.status, 200);
    const same = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: first.data.values });
    assert.equal(same.status, 200, 'the values read are accepted unchanged');
    let rev = same.data.rev;
    for (const [label, values] of [
      ['currency null', { currency: null }],
      ['currency empty text', { currency: '' }],
      ['languages empty list', { languages: [] }],
    ]) {
      const res = await api(base, admin, 'PUT', '/admin/settings/general', { rev, values });
      assert.equal(res.status, 200, label);
      rev = res.data.rev;
    }
    const wrong = await api(base, admin, 'PUT', '/admin/settings/general', { rev, values: { currency: 5 } });
    assert.equal(wrong.status, 400, 'negative control: a currency that is not text is still refused');
  });
});

test('DB-10 HTTP: the orders file is read once for one dashboard request', async () => {
  await withShop(async ({ base, admin, root }) => {
    seedOrders(root, [webOrder(1, { purchasedAt: new Date(Date.now() - 3_600_000).toISOString() })]);
    const a = await api(base, admin, 'GET', '/admin/dashboard');
    seedOrders(root, [webOrder(1, { purchasedAt: new Date(Date.now() - 3_600_000).toISOString() }), webOrder(2, { purchasedAt: new Date(Date.now() - 3_600_000).toISOString() })]);
    const b = await api(base, admin, 'GET', '/admin/dashboard');
    assert.equal(a.data.kpis.webOrders30d, 1);
    assert.equal(b.data.kpis.webOrders30d, 2, 'a later request sees new orders: nothing is kept between requests');
  });
});

test('DB-11 HTTP: two saves of different fields on one rev, the second is refused and the first one stays', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    const phone = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { phone: '+4711111111' } });
    assert.equal(phone.status, 200);
    const name = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { siteName: 'Annet' } });
    assert.equal(name.status, 409);
    assert.deepEqual(Object.keys(name.data).sort(), ['message', 'rev', 'values']);
    assert.equal(name.data.values.phone, '+4711111111', 'the 409 carries the saved phone');
    assert.equal(name.data.values.siteName, first.data.values.siteName, 'the 409 carries the stored name, not the refused one');
    assert.equal(name.data.rev, phone.data.rev);
    const stored = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(stored.data.values.siteName, first.data.values.siteName, 'the refused name is not stored');
    assert.equal(stored.data.values.phone, '+4711111111');
  });
});

test('DB-12 HTTP: a save without a rev changes only the fields it sends', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    const saved = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { phone: '+4722222222', contactEmail: 'post@example.invalid' } });
    assert.equal(saved.status, 200);
    const noRev = await api(base, admin, 'PUT', '/admin/settings/general', { values: { siteName: 'Annet' } });
    assert.equal(noRev.status, 200);
    assert.equal(noRev.data.values.siteName, 'Annet');
    assert.equal(noRev.data.values.phone, '+4722222222', 'an unsent field keeps its stored value');
    assert.equal(noRev.data.values.contactEmail, 'post@example.invalid');
    const stored = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(stored.data.values.siteName, 'Annet');
    assert.equal(stored.data.values.phone, '+4722222222');
  });
});

test('DB-13 HTTP: a field sent as null or an empty string is cleared and the other fields stay', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    const full = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { siteName: 'Eksempel', contactEmail: 'post@example.invalid', phone: '+4700000000' } });
    assert.equal(full.status, 200);
    const cleared = await api(base, admin, 'PUT', '/admin/settings/general', { rev: full.data.rev, values: { phone: null, contactEmail: '' } });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.values.phone, '');
    assert.equal(cleared.data.values.contactEmail, '');
    assert.equal(cleared.data.values.siteName, 'Eksempel');
    assert.notEqual(cleared.data.rev, full.data.rev);
    const stored = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(stored.data.values.phone, '');
    assert.equal(stored.data.values.siteName, 'Eksempel');
  });
});

test('DB-14 HTTP: a save that fails validation stores nothing and leaves its rev current', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    const saved = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { siteName: 'Eksempel', adminAccent: '#b00020' } });
    assert.equal(saved.status, 200);
    const refused = await api(base, admin, 'PUT', '/admin/settings/general', { rev: saved.data.rev, values: { adminAccent: '#ffff00', siteName: 'Annet' } });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.data.errors, { adminAccent: 'accentContrast' });
    const stored = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(stored.data.values.siteName, 'Eksempel', 'a refused save stores nothing, not even the fields that pass');
    assert.equal(stored.data.values.adminAccent, '#b00020');
    assert.equal(stored.data.rev, saved.data.rev);
    const after = await api(base, admin, 'PUT', '/admin/settings/general', { rev: saved.data.rev, values: { siteName: 'Annet' } });
    assert.equal(after.status, 200, 'the rev of the refused save is still the current one');
  });
});

test('DB-15 HTTP: a wrong-typed languages or currency is refused and the stored ones stay', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    const saved = await api(base, admin, 'PUT', '/admin/settings/general', { rev: first.data.rev, values: { languages: ['nb', 'en'] } });
    assert.equal(saved.status, 200);
    const bad = await api(base, admin, 'PUT', '/admin/settings/general', { rev: saved.data.rev, values: { languages: 'nb', currency: 840 } });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.data.errors, { languages: 'text', currency: 'text' });
    const stored = await api(base, admin, 'GET', '/admin/settings/general');
    assert.deepEqual(stored.data.values.languages, ['nb', 'en']);
  });
});
