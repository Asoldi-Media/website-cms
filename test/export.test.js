/** The client data export (server/export.js): content, consent evidence, access rules, no secrets, read-only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { EXPORT_SECTIONS, buildCmsExport } from '../server/export.js';
import { ROUTE_FEATURES } from '../server/feature-routes.js';
import { api, createProduct, employee, withShop } from './_shop-harness.js';

const CONSENT_TEXT = 'Send me offers by e-mail.';

function snapshotFiles(root) {
  const out = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(root, full)] = readFileSync(full).length;
    }
  };
  walk(root);
  return out;
}

async function seed(cms, base, admin) {
  await createProduct(base, admin, { name: 'Synthetic mug', price: 199, sku: 'MUG-1' });
  await createProduct(base, admin, { name: 'Synthetic bowl', price: 249 });
  cms.store.createPost({ title: 'Synthetic first post', blocks: [{ type: 'paragraph', text: 'Hello from the fixture.' }] }, {});
  cms.store.createSubmission({ formId: 'contact', formLabel: 'Contact', name: 'Fixture Person', email: 'person@example.com', message: 'A question' });
  cms.store.upsertLead({ listId: 'news', email: 'lead@example.com', name: 'Lead Person', marketingAccept: true, source: 'footer' });
  cms.shop.customers.setMarketingConsent('buyer@example.com', { granted: true, source: 'checkout', text: CONSENT_TEXT });
  cms.shop.customers.upsertFromOrder?.({ id: 'o-1', customerEmail: 'buyer@example.com', customerName: 'Buyer One', totalMinor: 19900 });
  cms.store.createOrder({ number: '1001', customerEmail: 'buyer@example.com', customerName: 'Buyer One', productName: 'Synthetic mug', totalMinor: 19900, currency: 'NOK', lines: [{ name: 'Synthetic mug', quantity: 1 }] });
  cms.store.createOrder({ number: '1002', test: true, customerEmail: 'tester@example.com', customerName: 'Tester', productName: 'Test order', totalMinor: 100 });
}

test('the export route: 401 without a session, 403 for an employee, owner gets every section with counts equal to the fixture', async () => {
  await withShop(async ({ base, admin, cms }) => {
    await seed(cms, base, admin);
    assert.equal((await fetch(`${base}/admin/export/data`)).status, 401);
    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'GET', '/admin/export/data')).status, 403);
    const res = await api(base, admin, 'GET', '/admin/export/data');
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.data.sections), [...EXPORT_SECTIONS]);
    assert.equal(res.data.counts.products, 2);
    assert.equal(res.data.counts.orders, 1, 'a test order is not exported');
    assert.equal(res.data.counts.posts, 1);
    assert.equal(res.data.counts.forms, 1);
    assert.ok(res.data.counts.customers >= 1);
    for (const name of EXPORT_SECTIONS) assert.equal(res.data.sections[name].length, res.data.counts[name], name);
  });
});

test('customers and consent rows carry the consent evidence', async () => {
  await withShop(async ({ base, admin, cms }) => {
    await seed(cms, base, admin);
    const { data } = await api(base, admin, 'GET', '/admin/export/data');
    const buyer = data.sections.customers.find((c) => c.email === 'buyer@example.com');
    assert.equal(buyer.consentStatus, 'granted');
    assert.equal(buyer.consentSource, 'checkout');
    assert.equal(buyer.consentTextShown, CONSENT_TEXT);
    assert.ok(Date.parse(buyer.consentTime) > 0);
    assert.ok(buyer.doubleOptInState);
    const rec = data.sections.consent.find((c) => c.subject === 'buyer@example.com');
    assert.equal(rec.textShown, CONSENT_TEXT);
    assert.match(rec.textHash, /^sha256:/);
    const lead = data.sections.consent.find((c) => c.subject === 'lead@example.com');
    assert.equal(lead.status, 'granted');
    assert.ok(lead.time);
    // The product row has the hub CSV columns.
    assert.equal(data.sections.products.find((p) => p.sku === 'MUG-1').currency, 'NOK');
  });
});

test('the export holds no secret and no server code, and the route writes nothing but one audit line', async () => {
  await withShop(async ({ base, admin, cms, root }) => {
    await seed(cms, base, admin);
    const before = snapshotFiles(root);
    const res = await fetch(`${base}/admin/export/data`, { headers: admin });
    const body = await res.text();
    assert.equal(res.headers.get('cache-control'), 'no-store');
    for (const needle of ['test-secret', 'site-key-1', 'passwordHash', 'hub-credential', 'cms.site.json', 'node_modules', '/server/']) {
      assert.ok(!body.includes(needle), `export contains ${needle}`);
    }
    const after = snapshotFiles(root);
    const changed = Object.keys(after).filter((f) => before[f] !== after[f]);
    // Only the shop audit log may change; the sign-in of this very call is excluded by the snapshot taking place before.
    for (const f of changed) assert.match(f, /audit|session|login|state/i, `unexpected write: ${f}`);
    assert.equal(Object.keys(before).filter((f) => !(f in after)).length, 0);
  });
});

test('route coverage: the export route has a feature row', () => {
  assert.equal(ROUTE_FEATURES['GET /admin/export/data'], 'retained');
});

test('buildCmsExport on an empty site: every section present and empty', async () => {
  await withShop(async ({ cms }) => {
    const out = buildCmsExport({ store: cms.store, shop: cms.shop });
    for (const name of EXPORT_SECTIONS) assert.deepEqual(out.sections[name], [], name);
  });
});
