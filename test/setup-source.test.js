import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { legacyFeaturesOf, isShopSetup, specFromSeed } from '../server/setup-source.js';
import { createShopMode, modeSells, shopModePath } from '../server/shop-mode.js';
import { settingsSpecPath } from '../server/settings-spec.js';
import { api, browser, createProduct, employee, withShop } from './_shop-harness.js';
import { withSite } from './_orders-helpers.js';

const seller = { legalName: 'Eksempel Hus AS', orgNumber: '000000000', vatRegistered: true, city: 'Eksempelby' };
const zones = (price) => ({ zones: [{ id: 'no', name: 'Norge', countries: ['NO'], methods: [{ id: 'post', type: 'flat', name: 'Post', price }] }] });
const shopSeed = (setup = {}, over = {}) => ({
  version: 2,
  setup: { rev: 1, source: 'seed', tier: 'tier-3-ecommerce', sections: { 'shop.seller': seller, 'shop.shipping': zones(79), 'shop.mode': { mode: 'closed' } }, ...setup },
  ...over,
});

test('SS-1 the seed as a source: legacy flags, shop plan, and the spec for the sections no one else decided', () => {
  assert.equal(legacyFeaturesOf(null), null);
  assert.equal(legacyFeaturesOf({}), null);
  assert.deepEqual(legacyFeaturesOf({ features: { legacy: { ecommerce: true } } }), { ecommerce: true });
  assert.deepEqual(legacyFeaturesOf({ legacyFeatures: { blog: true }, features: { legacy: { ecommerce: true } } }), { blog: true }, 'legacyFeatures first');
  assert.equal(isShopSetup({ tier: 'tier-3-ecommerce' }), true);
  assert.equal(isShopSetup({ tier: 'tier-1-standard' }), false);
  assert.equal(isShopSetup({ tier: 'custom', features: { legacy: { ecommerce: true } } }), true);
  assert.equal(isShopSetup(null), false);
  const spec = specFromSeed(shopSeed({ force: ['shop.mode', 'shop.tax'] }));
  assert.equal(spec.rev, 1);
  assert.deepEqual(Object.keys(spec.sections), ['shop.seller', 'shop.shipping', 'shop.mode']);
  assert.deepEqual(spec.force, ['shop.mode'], 'a force for a section the spec does not carry is dropped');
  assert.deepEqual(Object.keys(specFromSeed(shopSeed(), { held: ['shop.seller', 'shop.mode'] }).sections), ['shop.shipping']);
  assert.equal(specFromSeed({ version: 2 }), null);
  assert.equal(specFromSeed({ setup: { rev: 2 } }), null);
  assert.deepEqual(Object.keys(specFromSeed({ setup: { rev: 0, sections: { 'shop.seller': seller, 'not.a.section': {} } } }).sections), ['shop.seller']);
});

test('SS-2 first boot with setup rev 1 applies the seller, the shipping and the mode', async () => {
  await withSite(async ({ base, root, admin }) => {
    const settings = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
    assert.equal(settings.seller.legalName, 'Eksempel Hus AS');
    assert.equal(settings.shipping.zones[0].methods[0].price, 79);
    const mode = (await api(base, admin, 'GET', '/shop/admin/mode')).data;
    assert.deepEqual([mode.mode, mode.source, mode.canSell], ['closed', 'file', false]);
    const file = JSON.parse(readFileSync(shopModePath(root), 'utf8'));
    assert.deepEqual([file.mode, file.source, file.rev], ['closed', 'seed', 1]);
    const state = JSON.parse(readFileSync(settingsSpecPath(root), 'utf8'));
    assert.equal(state.appliedRev, 1);
    assert.deepEqual(Object.keys(state.sections).sort(), ['shop.mode', 'shop.seller', 'shop.shipping']);
    assert.match(state.sections['shop.seller'].appliedHash, /^sha256:[0-9a-f]{64}$/);
    assert.equal((await fetch(`${base}/health`).then((r) => r.json())).shop.mode, 'closed');
  }, { siteSeed: shopSeed() });
});

test('SS-3 a site without setup keeps today\'s defaults: mode sell, nothing refused', async () => {
  await withShop(async ({ base, admin, root }) => {
    const mode = (await api(base, admin, 'GET', '/shop/admin/mode')).data;
    assert.deepEqual([mode.mode, mode.source, mode.canSell], ['sell', 'default-v1', true]);
    assert.equal(existsSync(shopModePath(root)), false, 'no file is written for a default');
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 5 });
    assert.equal((await browser(base).post('/cart/add', { product: lamp.id })).status, 303);
  });
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-mode-'));
  try {
    const store = (seed) => createShopMode({ dataPath: root, seed: () => seed });
    assert.deepEqual(store(null).resolve(), { mode: 'sell', source: 'default-v1' });
    assert.deepEqual(store({ version: 1 }).resolve(), { mode: 'sell', source: 'default-v1' });
    assert.deepEqual(store({ version: 2 }).resolve(), { mode: 'sell', source: 'default' }, 'a version 2 seed without a shop plan');
    assert.deepEqual(store({ version: 2, setup: { tier: 'tier-1-standard' } }).resolve(), { mode: 'sell', source: 'default' });
    assert.deepEqual(store({ version: 2, setup: { tier: 'tier-3-ecommerce' } }).resolve(), { mode: 'closed', source: 'default-closed' }, 'a version 2 shop plan without a mode is closed');
    assert.deepEqual(store({ version: 2, setup: { features: { legacy: { ecommerce: true } } } }).resolve(), { mode: 'closed', source: 'default-closed' });
    // A mode a version without this store kept in site-settings.json comes before the defaults, the file before both.
    const kept = createShopMode({ dataPath: root, seed: () => ({ version: 2, setup: { tier: 'tier-3-ecommerce' } }), siteSettings: { read: () => ({ 'shop.mode': { mode: 'display' } }) } });
    assert.deepEqual(kept.resolve(), { mode: 'display', source: 'section' });
    kept.write('sell', { source: 'admin' });
    assert.deepEqual(kept.resolve(), { mode: 'sell', source: 'file' });
    assert.throws(() => kept.write('open'), /Unknown shop mode/);
    assert.equal(modeSells('sell') && !modeSells('display') && !modeSells('closed') && !modeSells('none'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SS-4 a closed or display shop takes no cart additions and no orders; the owner opens it, and the change is hers', async () => {
  await withSite(async ({ base, admin, cms }) => {
    assert.equal(cms.shopMode.mode(), 'closed', 'other modules read the mode from router.cms');
    const emp = await employee(base, admin);
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 5 });
    const v = browser(base);
    const closed = await v.post('/cart/add', { product: lamp.id });
    assert.equal(closed.status, 409);
    assert.match(closed.text, /ikke åpen/);
    const asJson = await v.postJson('/cart/add', { product: lamp.id });
    assert.equal(asJson.status, 409);
    assert.deepEqual([asJson.data.code, asJson.data.mode], ['shop-closed', 'closed']);
    assert.equal((await v.post('/checkout', { provider: 'stripe', terms: '1' })).status, 409, 'no order either');
    assert.equal((await v.get('/cart')).status, 200, 'the cart page itself still opens');

    assert.equal((await api(base, emp, 'PUT', '/shop/admin/mode', { mode: 'display' })).status, 403, 'the owner only');
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'open' })).status, 400);
    const display = await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'display' });
    assert.deepEqual([display.status, display.data.mode, display.data.canSell], [200, 'display', false]);
    assert.equal((await v.postJson('/cart/add', { product: lamp.id })).data.code, 'shop-display');
    assert.deepEqual((await api(base, emp, 'GET', '/shop/admin/mode')).data.modes, ['sell', 'display', 'closed', 'none']);

    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'sell' })).status, 200);
    assert.equal((await v.post('/cart/add', { product: lamp.id })).status, 303);
    assert.ok(cms.settingsSpec.readState().editedAt['shop.mode'], 'a later spec reports a conflict instead of overwriting the owner');
    const spec = cms.settingsSpec.applySpec({ rev: 2, sections: { 'shop.mode': { mode: 'closed' } } }, { source: 'hub' });
    assert.deepEqual(spec.conflicts, ['shop.mode']);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/mode')).data.mode, 'sell');
    const forced = cms.settingsSpec.applySpec({ rev: 3, sections: { 'shop.mode': { mode: 'closed' } }, force: ['shop.mode'] }, { source: 'hub' });
    assert.deepEqual(forced.forced, ['shop.mode']);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/mode')).data.mode, 'closed');
  }, { siteSeed: shopSeed({ sections: { 'shop.mode': { mode: 'closed' } } }) });
});

test('SS-5 with no hub and no saved answer the config takes its flags from setup.features.legacy', async () => {
  const flags = (ecommerce) => ({ version: 2, setup: { rev: 1, features: { legacy: { ecommerce, blog: true } }, catalogType: 'menu' } });
  const config = async (base) => (await fetch(`${base}/config`)).json();
  // The shop tests switch the dev shop flag on for the whole process; this test needs it off.
  const saved = process.env.CMS_DEV_ECOMMERCE;
  delete process.env.CMS_DEV_ECOMMERCE;
  try {
    await withSite(async ({ base }) => {
      const body = await config(base);
      assert.equal(body.features.ecommerce, true);
      assert.equal(body.features.blog, true);
      assert.equal(body.ecommerceCatalogType, 'menu');
    }, { siteSeed: flags(true) });
    await withSite(async ({ base }) => {
      const body = await config(base);
      assert.equal(body.features.ecommerce, false);
      assert.equal(body.features.blog, true);
    }, { siteSeed: flags(false) });
  }
  finally {
    if (saved === undefined) delete process.env.CMS_DEV_ECOMMERCE;
    else process.env.CMS_DEV_ECOMMERCE = saved;
  }
});

test('SS-6 a section the hub spec never named comes from the seed, the ones it decided do not', async () => {
  await withSite(async ({ base, admin, cms }) => {
    // The hub spec (rev 2) decided the seller; shipping and mode came from the seed at boot (rev 1).
    const first = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
    assert.equal(first.shipping.zones[0].methods[0].price, 79);
    const noop = cms.settingsSpec.applyUnheld({ rev: 1, sections: { 'shop.seller': { legalName: 'Annet AS' }, 'shop.shipping': zones(1) } });
    assert.deepEqual(noop, { status: 'noop', applied: [], conflicts: [], rejected: [] }, 'both were decided by the first spec');
    const sections = { 'shop.tax': { pricesIncludeTax: false }, 'shop.seller': { legalName: 'Annet AS' } };
    const second = cms.settingsSpec.applyUnheld({ rev: 1, sections });
    assert.deepEqual(second.applied, ['shop.tax']);
    const settings = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
    assert.equal(settings.tax.pricesIncludeTax, false);
    assert.equal(settings.seller.legalName, 'Eksempel Hus AS', 'the held seller is not touched');
    assert.equal(cms.settingsSpec.readState().appliedRev, 1, 'the applied revision does not move');
  }, { siteSeed: shopSeed() });
});

test('SS-7 a hub spec that came first and never named shipping or the mode: the seed fills them at boot', async () => {
  // The state of a site the hub already reached: revision 4 applied, naming only the seller.
  const seedState = (root) => {
    mkdirSync(path.join(root, 'cms', 'private', 'state'), { recursive: true });
    writeFileSync(settingsSpecPath(root), JSON.stringify({ appliedRev: 4, appliedSource: 'hub', appliedAt: '2026-11-01T10:00:00.000Z', editedAt: {}, conflicts: [], rejected: [], deferred: {}, history: [{ rev: 4, source: 'hub', at: '2026-11-01T10:00:00.000Z', applied: ['shop.seller'], stored: [], conflicts: [], forced: [], rejected: [], skipped: [], deferred: [] }] }));
  };
  await withSite(async ({ base, admin, root, cms }) => {
    const settings = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
    assert.equal(settings.shipping.zones[0].methods[0].price, 79, 'the seed shipping was applied');
    assert.equal(settings.seller.legalName, '', 'the seller was for the hub to decide, not the seed');
    assert.equal(JSON.parse(readFileSync(shopModePath(root), 'utf8')).mode, 'closed');
    const state = cms.settingsSpec.readState();
    assert.equal(state.appliedRev, 4, 'the applied revision did not move');
    assert.deepEqual(Object.keys(state.sections).sort(), ['shop.mode', 'shop.shipping']);
  }, { siteSeed: shopSeed(), seed: seedState });
});
