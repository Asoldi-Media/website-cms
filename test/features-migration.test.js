import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EXISTING_SITE_OFF_KEYS, createFeatureStore, featureInputFromConfig, featuresPath, firstRunToggles, migrateFeatureToggles, readFeatureState } from '../server/feature-store.js';
import { MIGRATIONS, runMigrations } from '../server/migrations.js';
import { missingRequiredMigrations } from '../scripts/release-train.mjs';

const quiet = { warn() {}, log() {}, error() {} };

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-featmig-'));
}

function write(root, rel, value) {
  const file = path.join(root, 'cms', rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

const tier3 = { features: { users: true, ecommerce: true, blog: true, emailMarketing: true, analytics: true }, websitePlan: 'tier-3-ecommerce' };

test('migration: data wins over a module switched off; a module the owner switched off stays off without data', () => {
  const root = tempData();
  try {
    write(root, 'shop/discounts.json', [{ id: 'dc_1', method: 'code', code: 'VELKOMMEN' }]);
    write(root, 'shop/reviews.json', [{ id: 'rv_1', rating: 5 }]);
    write(root, 'shop/settings.json', { modules: { bookings: false, discounts: false, giftcards: false, subscriptions: false, reviews: false, abandoned: false } });
    const result = migrateFeatureToggles(root, { now: Date.parse('2026-11-01T10:00:00Z') });
    assert.equal(result.created, true);
    const state = readFeatureState(root);
    assert.equal(state.enabled['shop.discounts'], true, 'discounts exist');
    assert.equal(state.enabled['reviews.onsite'], true, 'reviews exist');
    assert.equal(state.enabled['shop.giftcards'], false, 'switched off and unused');
    assert.equal(state.enabled['email.automations.abandonedCart'], false);
    assert.equal(state.migratedFrom, 'shop.modules');
    assert.equal(state.migration.reasons['shop.discounts'], 'data');
    const store = createFeatureStore({ dataPath: root });
    const { resolved } = store.resolve(tier3);
    assert.ok(resolved.effective.has('shop.discounts'));
    assert.ok(resolved.effective.has('reviews.onsite'));
    assert.equal(resolved.effective.has('shop.giftcards'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('migration: an existing site gets the welcome, win-back and checkout-started email keys off; a new site follows the registry', () => {
  const existing = tempData();
  const fresh = tempData();
  try {
    write(existing, 'orders.json', [{ id: 'o1' }]);
    migrateFeatureToggles(existing);
    migrateFeatureToggles(fresh);
    const old = readFeatureState(existing);
    for (const key of EXISTING_SITE_OFF_KEYS) assert.equal(old.enabled[key], false, key);
    assert.equal(old.migration.existingSite, true);
    const created = readFeatureState(fresh);
    assert.deepEqual(created.enabled, {}, 'a new site sets nothing');
    assert.equal(created.migration.existingSite, false);
    const was = createFeatureStore({ dataPath: existing }).resolve(tier3).resolved;
    const now = createFeatureStore({ dataPath: fresh }).resolve(tier3).resolved;
    assert.equal(was.effective.has('email.automations.welcome'), false, 'no new email surprises a live site');
    assert.equal(now.effective.has('email.automations.welcome'), true, 'the registry default for a new site');
    assert.equal(was.effective.has('email.notifications.checkoutStarted'), false);
  } finally {
    rmSync(existing, { recursive: true, force: true });
    rmSync(fresh, { recursive: true, force: true });
  }
});

test('migration: consented checkouts or the cart-reminder module keep cart recovery on; booking products keep bookings on; a second run changes nothing', () => {
  const root = tempData();
  try {
    write(root, 'checkouts.json', [{ ref: 'chk_1', consent: true, status: 'expired' }]);
    write(root, 'products.json', [{ id: 'p1', name: 'Klipp', kind: 'booking' }]);
    write(root, 'shop/settings.json', { modules: { subscriptions: true } });
    const first = migrateFeatureToggles(root);
    assert.equal(first.changed, 1);
    const state = readFeatureState(root);
    assert.equal(state.enabled['email.automations.abandonedCart'], true);
    assert.equal(state.enabled['shop.bookings'], true);
    assert.equal(state.enabled['shop.subscriptions'], true, 'set on by the owner');
    const text = readFileSync(featuresPath(root), 'utf8');
    assert.deepEqual(migrateFeatureToggles(root), { changed: 0, created: false });
    assert.equal(readFileSync(featuresPath(root), 'utf8'), text, 'idempotent');
    assert.deepEqual(firstRunToggles(root).enabled['shop.bookings'], true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('migration: registered for 2.3.0 with the data rule the train requires, and run at boot under the migration ledger', () => {
  const entry = MIGRATIONS.find((m) => (m.provides || []).includes('features.existing-site-email-defaults'));
  assert.ok(entry, 'a migration provides the existing-site email defaults');
  assert.equal(entry.train, '2.3.0');
  assert.deepEqual(missingRequiredMigrations('2.3.0'), [], 'the 2.3.0 train check finds its required migration');
  const root = tempData();
  try {
    write(root, 'posts.json', [{ id: 'p1', title: 'Hei' }]);
    const result = runMigrations({ dataPath: root, version: '2.3.0', now: Date.parse('2026-11-01T10:00:00Z'), log: quiet });
    assert.equal(result.status, 'ok', JSON.stringify(result));
    assert.ok(result.ran.includes(entry.id));
    assert.equal(readFeatureState(root).enabled['email.automations.welcome'], false);
    assert.ok(result.backup, 'the existing data was backed up first');
    const again = runMigrations({ dataPath: root, version: '2.3.0', log: quiet });
    assert.equal(again.status, 'none');
    assert.equal(runMigrations({ dataPath: tempData(), version: '2.2.2', log: quiet }).ran.includes(entry.id), false, 'not before 2.3.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolution: with an old hub (no featureTree) the effective set comes from the legacy flags through bundles; a seed spec is merged, never replacing them', () => {
  const root = tempData();
  try {
    const store = createFeatureStore({ dataPath: root });
    const legacy = { features: { users: true, ecommerce: true }, websitePlan: null };
    const { resolved, input } = store.resolve(legacy);
    assert.equal(input.source, 'legacy');
    assert.ok(resolved.effective.has('shop'));
    assert.ok(resolved.effective.has('shop.checkout'), 'ecommerce maps to the ecom bundle');
    assert.equal(resolved.effective.has('email.campaigns'), false);
    // The analytics flag alone keeps automatic posts off; a seed spec adds a lock but keeps that default.
    const input2 = featureInputFromConfig({ features: { users: true, analytics: true, blog: true } }, { seedSpec: { locks: ['blog.posts'] } });
    assert.equal(input2.spec.defaults['blog.autoPosts'], false);
    assert.deepEqual(input2.spec.locks, ['blog.posts']);
    // A hub with the tree decides entitlement.
    const hubInput = featureInputFromConfig({ featureTree: { v: 1, registryVersion: '2.3.0', rev: 7, plan: 'tier-1-standard', services: ['site'], entitled: ['users', 'site', 'shop'], defaults: { shop: true }, values: {}, locks: [] } });
    assert.equal(hubInput.source, 'hub');
    assert.equal(hubInput.hubRev, 7);
    assert.equal(existsSync(featuresPath(root)), false, 'resolving never writes');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('migration: a new site whose folder already has a local hub stand-in or spec-written settings is still new; any other store counts as data', async () => {
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const fresh = tempData();
  const other = tempData();
  try {
    // Written before the first start of a local preview, and by the settings spec (not by the owner).
    write(fresh, 'dev-hub-config.json', { name: 'Lokal', features: { users: true } });
    write(fresh, 'site-settings.json', { sections: { general: { siteName: 'Lokal' } } });
    const router = createCmsRoutes({ dataPath: fresh, siteKey: 'fresh-site', adminSecret: 'test-secret', hubEnroll: false });
    router.cms.scheduler.stop();
    const state = readFeatureState(fresh);
    assert.equal(state.migration.existingSite, false, 'booted through the router: a new site');
    assert.equal(state.enabled['email.automations.welcome'], undefined, 'new sites follow the registry');
    // An unknown store is treated as data, so a live site is never taken for a new one.
    write(other, 'something-else.json', { rows: [1] });
    migrateFeatureToggles(other);
    assert.equal(readFeatureState(other).migration.existingSite, true);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});
