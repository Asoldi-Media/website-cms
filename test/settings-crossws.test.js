import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSettingsSpec, createSiteSettings, registerBuiltInSections } from '../server/settings-spec.js';
import { createShopMode } from '../server/shop-mode.js';
import { createShopDb } from '../server/shop/db.js';
import { featureRegistry } from '../server/features.js';
import { api, browser, createProduct, payStripe, shopSettings, withShop } from './_shop-harness.js';
import { filesMatching, webOrder, seedOrders, withSite } from './_orders-helpers.js';

const quiet = { warn() {}, log() {}, error() {} };
const zones = (price) => ({ zones: [{ id: 'no', name: 'Norge', countries: ['NO'], methods: [{ id: 'post', type: 'flat', name: 'Post', price }] }] });
const seller = { legalName: 'Eksempel Hus AS', orgNumber: '000000000', vatRegistered: true };

test('CW-1 seed rev 1 is applied, the client edits shipping, hub rev 2 changes shipping and the seller: shipping is kept and reported as a conflict', async () => {
  const seed = { version: 2, setup: { rev: 1, sections: { 'shop.seller': seller, 'shop.shipping': zones(79), 'shop.mode': { mode: 'closed' } } } };
  await withSite(async ({ base, admin, hub, cms }) => {
    assert.equal((await api(base, admin, 'GET', '/shop/admin/settings')).data.shipping.zones[0].methods[0].price, 79);
    await shopSettings(base, admin, { shipping: zones(55) });
    hub.siteConfig = { ...hub.siteConfig, pendingSettings: { rev: 2, sections: { 'shop.shipping': zones(99), 'shop.seller': { legalName: 'Fra Hub AS' } } } };
    await fetch(`${base}/config`);
    let settings;
    for (let i = 0; i < 200; i += 1) {
      settings = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
      if (settings.seller.legalName === 'Fra Hub AS') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(settings.seller.legalName, 'Fra Hub AS', 'the seller the client never changed follows the hub');
    assert.equal(settings.shipping.zones[0].methods[0].price, 55, "the client's shipping is not overwritten");
    assert.deepEqual(cms.settingsSpec.report().settingsConflicts, ['shop.shipping']);
    assert.equal(cms.settingsSpec.report().settingsRevApplied, 2);
  }, { hub: true, siteConfig: { name: 'Eksempel', features: { ecommerce: true } }, siteSeed: seed });
});

/** Two test orders, a lead and a form answer from before the promotion, one real order kept. */
async function withStagingData(fn) {
  await withShop(async (ctx) => {
    const { base, hub, admin, cms } = ctx;
    // Staging runs in test mode by a spec (rev 1); the owner has not touched the orders settings.
    cms.settingsSpec.applySpec({ rev: 1, sections: { 'shop.orders': { testMode: true } } }, { source: 'hub' });
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 9 });
    for (const email of ['t1@example.test', 't2@example.test']) {
      const v = browser(base);
      await v.post('/cart/add', { product: lamp.id });
      const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email });
      const id = start.location.split('/').pop();
      hub.sessions.get(id).customerEmail = email;
      assert.equal((await payStripe(hub, v, id)).status, 200);
    }
    const lead = await fetch(`${base}/leads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'lead@example.test' }) });
    assert.equal(lead.status, 201);
    await fn(ctx);
  }, {
    seed: (root) => {
      seedOrders(root, [webOrder(9)]);
      writeFileSync(path.join(root, 'cms', 'submissions.json'), JSON.stringify([{ id: 's1', formId: 'contact', name: 'Tester', email: 'form@example.test', message: 'Hei', createdAt: '2026-01-01T10:00:00.000Z' }]));
    },
  });
}

const health = async (base) => (await fetch(`${base}/health`)).json();
const promotion = () => ({ at: new Date(Date.now() + 5000).toISOString(), by: 'Support', archive: true });

test('CW-2 a promotion rev archives the 2 test orders, their customers and the staging leads, clears them, and health reports 0 test orders', async () => {
  await withStagingData(async ({ base, admin, root, cms }) => {
    const before = await health(base);
    assert.deepEqual([before.shop.testMode, before.shop.testOrders], [true, 2]);
    const result = cms.settingsSpec.applySpec({ rev: 2, sections: { 'shop.orders': { testMode: false } }, promotion: promotion() }, { source: 'hub' });
    assert.deepEqual(result.applied, ['shop.orders']);
    const files = filesMatching(path.join(root, 'cms', 'private'), /^test-archive-.+\.json$/);
    assert.equal(files.length, 1);
    const archive = JSON.parse(readFileSync(path.join(root, 'cms', 'private', files[0]), 'utf8'));
    assert.deepEqual(archive.orders.map((o) => o.number).sort(), ['TEST-1', 'TEST-2']);
    assert.deepEqual(archive.customers.map((c) => c.email).sort(), ['t1@example.test', 't2@example.test']);
    assert.deepEqual(archive.leads.map((l) => l.email), ['lead@example.test']);
    assert.deepEqual(archive.submissions.map((s) => s.id), ['s1']);
    assert.equal(archive.promotion.by, 'Support');
    assert.ok(archive.orders.every((o) => o.customerEmail), 'the archive holds the whole rows');
    // Cleared: only the real order is left; no customers, leads or form answers.
    assert.deepEqual((await api(base, admin, 'GET', '/orders')).data.map((o) => o.id), ['w9']);
    assert.deepEqual((await api(base, admin, 'GET', '/shop/admin/customers')).data, []);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'leads.json'), 'utf8')), []);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'submissions.json'), 'utf8')), []);
    const after = await health(base);
    assert.deepEqual([after.shop.testMode, after.shop.testOrders], [false, 0]);
    const audit = (await api(base, admin, 'GET', '/shop/admin/audit')).data.find((row) => row.action === 'test-data-promotion');
    assert.deepEqual([audit.by, audit.orders, audit.customers, audit.leads, audit.submissions], ['Support', 2, 2, 1, 1]);
    assert.equal(audit.archive, files[0]);
    // The archive is a store of personal data: the export finds the address, the erase removes the rows, the retention job removes the file.
    const exported = await cms.privacy.exportFor('t1@example.test');
    assert.ok(Object.keys(exported.stores['test-archive'][files[0]]).includes('orders'));
    const erased = await cms.privacy.erase('t1@example.test', { actor: 'test' });
    assert.ok(erased.results['test-archive'].removed >= 2, 'the order and the customer row');
    const trimmed = JSON.parse(readFileSync(path.join(root, 'cms', 'private', files[0]), 'utf8'));
    assert.deepEqual(trimmed.orders.map((o) => o.number), ['TEST-2']);
    const report = await cms.privacy.applyRetention(Date.now() + 31 * 86_400_000);
    assert.deepEqual(report.stores['test-archive'], { action: 'delete', candidates: 1, removed: 0 }, 'report mode counts the archive and keeps it');
    assert.equal(existsSync(path.join(root, 'cms', 'private', files[0])), true);
    const retention = await cms.privacy.applyRetention(Date.now() + 31 * 86_400_000, { mode: 'delete' });
    assert.deepEqual(retention.stores['test-archive'], { action: 'delete', candidates: 1, removed: 1 });
    assert.equal(existsSync(path.join(root, 'cms', 'private', files[0])), false);
  });
});

test('CW-3 test mode turned off without a promotion, or with archive false, leaves the test data where it is', async () => {
  await withStagingData(async ({ base, root, cms }) => {
    const plain = cms.settingsSpec.applySpec({ rev: 2, sections: { 'shop.orders': { testMode: false } } }, { source: 'hub' });
    assert.deepEqual(plain.applied, ['shop.orders']);
    assert.deepEqual((await health(base)).shop, { ...(await health(base)).shop, testMode: false, testOrders: 2 });
    assert.deepEqual(filesMatching(path.join(root, 'cms', 'private'), /^test-archive-/), []);
    // Back to test mode, then a promotion that does not ask for the archive.
    cms.settingsSpec.applySpec({ rev: 3, sections: { 'shop.orders': { testMode: true } } }, { source: 'hub' });
    cms.settingsSpec.applySpec({ rev: 4, sections: { 'shop.orders': { testMode: false } }, promotion: { at: new Date().toISOString(), by: 'Support', archive: false } }, { source: 'hub' });
    assert.equal((await health(base)).shop.testOrders, 2);
    assert.deepEqual(filesMatching(path.join(root, 'cms', 'private'), /^test-archive-/), []);
  });
});

test('CW-4 a promotion whose archive cannot be written changes nothing; one that cannot clear after saving is audited', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-promo-'));
  try {
    const shopDb = createShopDb(root);
    shopDb.saveSettings({ orders: { testMode: true } });
    const spec = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
    const calls = [];
    registerBuiltInSections(spec, {
      shopDb,
      siteSettings: createSiteSettings(root),
      shopMode: createShopMode({ dataPath: root }),
      promotion: {
        archive: () => {
          calls.push('archive');
          throw new Error('disk full');
        },
        clear: () => calls.push('clear'),
      },
    });
    const refused = spec.applySpec({ rev: 1, sections: { 'shop.orders': { testMode: false } }, promotion: { at: '2026-11-01T00:00:00.000Z', by: 'Support', archive: true } }, { source: 'hub' });
    assert.deepEqual(calls, ['archive']);
    assert.deepEqual(refused.rejected.map((r) => r.name), ['shop.orders']);
    assert.equal(shopDb.getSettings().orders.testMode, true, 'nothing was saved');
    // The archive works but clearing fails: the mode is off, the failure is in the audit log.
    const spec2 = createSettingsSpec({ dataPath: path.join(root, 'two'), registry: featureRegistry(), log: quiet });
    registerBuiltInSections(spec2, {
      shopDb,
      siteSettings: createSiteSettings(path.join(root, 'two')),
      promotion: {
        archive: () => ({ file: 'x' }),
        clear: () => {
          throw new Error('locked');
        },
      },
    });
    const done = spec2.applySpec({ rev: 1, sections: { 'shop.orders': { testMode: false } }, promotion: { at: '2026-11-01T00:00:00.000Z', by: 'Support', archive: true } }, { source: 'hub' });
    assert.deepEqual(done.applied, ['shop.orders']);
    assert.equal(shopDb.getSettings().orders.testMode, false);
    assert.equal(shopDb.list('audit').at(-1).action, 'test-data-promotion-failed');
    mkdirSync(path.join(root, 'x'), { recursive: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
