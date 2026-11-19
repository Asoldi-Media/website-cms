import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { api, shopSettings, withShop } from './_shop-harness.js';
import { shopModulesFrom, visibleShopPages } from '../client/shop-modules.js';

const menu = (modules) => visibleShopPages(shopModulesFrom(modules)).map((page) => page.label);

/** A 2.1.x shop: discounts and bookings in use, settings saved before modules existed. */
function seedLegacyShop(root) {
  const dir = path.join(root, 'cms', 'shop');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ currency: 'nok', seller: { legalName: 'Kafé AS' }, orders: { prefix: 'K' } }));
  writeFileSync(path.join(dir, 'discounts.json'), JSON.stringify([{ id: 'd1', code: 'SOMMER', type: 'percent', value: 10, active: true }]));
  writeFileSync(path.join(dir, 'bookings.json'), JSON.stringify([{ id: 'bk1', productId: 'p1', start: '2026-11-02T09:00:00.000Z', end: '2026-11-02T10:00:00.000Z', status: 'confirmed' }]));
}

test('a shop saved before modules existed shows every module, and its data is untouched', async () => {
  await withShop(async ({ base, admin }) => {
    const settings = await api(base, admin, 'GET', '/shop/admin/settings');
    assert.equal(settings.status, 200);
    assert.deepEqual(settings.data.modules, { bookings: true, discounts: true, giftcards: true, subscriptions: true, reviews: true, abandoned: true });
    assert.deepEqual(menu(settings.data.modules), ['Timer', 'Rabatter', 'Gavekort', 'Abonnement', 'Omtaler', 'Forlatte kasser'], 'the admin menu lists every page');
    assert.equal(settings.data.seller.legalName, 'Kafé AS');
    const discounts = await api(base, admin, 'GET', '/shop/admin/discounts');
    assert.equal(discounts.status, 200);
    assert.ok(JSON.stringify(discounts.data).includes('SOMMER'));
  }, { seed: seedLegacyShop });
});

const storedSettings = (root) => JSON.parse(readFileSync(path.join(root, 'cms', 'shop', 'settings.json'), 'utf8'));

test('the settings PUT no longer writes modules: a legacy shop gets no modules block and still reads every module on', async () => {
  await withShop(async ({ base, admin, root }) => {
    const saved = await shopSettings(base, admin, { modules: { reviews: false }, seller: { legalName: 'Nytt navn AS' } });
    assert.equal(saved.seller.legalName, 'Nytt navn AS', 'the rest of the PUT is saved');
    assert.equal(saved.modules.reviews, true, 'the sent modules are ignored');
    assert.equal('modules' in storedSettings(root), false, 'nothing about modules is written');
  }, { seed: seedLegacyShop });
});

test('a modules block stored by an earlier version stays exactly as it was, so the first-run migration still reads it', async () => {
  const seed = (root) => {
    seedLegacyShop(root);
    writeFileSync(path.join(root, 'cms', 'shop', 'settings.json'), JSON.stringify({ currency: 'nok', modules: { reviews: false } }));
  };
  await withShop(async ({ base, admin, root }) => {
    const before = await api(base, admin, 'GET', '/shop/admin/settings');
    assert.equal(before.data.modules.reviews, false, 'existing data reads unchanged');
    assert.equal(before.data.modules.bookings, true);
    const after = await shopSettings(base, admin, { modules: { reviews: true, bookings: false }, seller: { legalName: 'Nytt navn AS' } });
    assert.equal(after.modules.reviews, false, 'a PUT does not switch it back on');
    assert.equal(after.modules.bookings, true);
    assert.deepEqual(storedSettings(root).modules, { reviews: false }, 'the stored block is carried over untouched');
  }, { seed });
});
