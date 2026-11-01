import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeShopSettings, SHOP_MODULES } from '../server/shop/settings.js';
import { NO_SHOP_MODULES, SHOP_EXTRA_PAGES, shopModulesFrom, shopPageBlocked, visibleShopPages } from '../client/shop-modules.js';
import { effectiveFromLegacy, navGroups, resolvePath } from '../client/app/access.js';

const ALL_LABELS = ['Timer', 'Rabatter', 'Gavekort', 'Abonnement', 'Omtaler', 'Forlatte kasser'];
const labels = (modules) => visibleShopPages(modules).map((page) => page.label);

test('the admin menu and the server know the same shop modules', () => {
  assert.deepEqual(SHOP_EXTRA_PAGES.map((page) => page.id), [...SHOP_MODULES]);
});

test('a shop saved before modules existed lists every optional page in the menu', () => {
  const legacy = normalizeShopSettings({ currency: 'nok', seller: { legalName: 'Kafé AS' } });
  assert.deepEqual(labels(shopModulesFrom(legacy.modules)), ALL_LABELS);
  assert.deepEqual(labels(shopModulesFrom(undefined)), ALL_LABELS, 'no modules key at all');
  assert.deepEqual(labels(shopModulesFrom({ reviews: null })), ALL_LABELS, 'null counts as never set');
  for (const page of SHOP_EXTRA_PAGES) assert.equal(shopPageBlocked(page.id, shopModulesFrom(legacy.modules)), false, page.id);
});

test('a module switched off leaves the menu and its page is blocked', () => {
  const settings = normalizeShopSettings({ modules: { reviews: false } });
  const modules = shopModulesFrom(settings.modules);
  assert.deepEqual(labels(modules), ALL_LABELS.filter((label) => label !== 'Omtaler'));
  assert.equal(shopPageBlocked('reviews', modules), true);
  assert.equal(shopPageBlocked('discounts', modules), false);
  assert.equal(shopPageBlocked('orders', modules), false, 'main shop pages are never blocked');
  assert.deepEqual(labels(shopModulesFrom({ reviews: 0, bookings: false })), ['Rabatter', 'Gavekort', 'Abonnement', 'Forlatte kasser']);
});

test('before settings load the menu shows no optional page', () => {
  assert.deepEqual(labels(NO_SHOP_MODULES), []);
});

test('the admin shell reads shop modules through these helpers', () => {
  const source = readFileSync(new URL('../client/app/Shell.jsx', import.meta.url), 'utf8');
  assert.match(source, /from '\.\.\/shop-modules\.js'/);
  const loads = (source.match(/setModules\(/g) || []).length;
  const viaHelper = (source.match(/setModules\((?:data && typeof data === 'object' \? )?shopModulesFrom\(/g) || []).length;
  const none = (source.match(/setModules\(NO_SHOP_MODULES\)/g) || []).length;
  assert.equal(loads, viaHelper + none, 'every settings load goes through shopModulesFrom (or shows no optional page)');
});

test('without the features endpoint, the shop menu follows the shop modules', () => {
  const ctx = (modules) => ({ rank: 'admin', effective: effectiveFromLegacy({ ecommerce: true }, modules) });
  const labels = (modules) => navGroups(ctx(modules)).flatMap((g) => g.items.map((r) => r.id));
  const all = labels(shopModulesFrom(undefined));
  for (const id of ['bookings', 'reviews', 'marketing.discounts', 'marketing.giftcards', 'marketing.subscriptions', 'orders.abandoned']) assert.ok(all.includes(id), id);
  const noReviews = labels(shopModulesFrom({ reviews: false }));
  assert.ok(!noReviews.includes('reviews'), 'a module switched off leaves the menu');
  assert.equal(resolvePath('/reviews', ctx(shopModulesFrom({ reviews: false }))).access, 'off', 'and its page shows "Ikke aktivert"');
  assert.deepEqual(labels(NO_SHOP_MODULES).filter((id) => ['bookings', 'reviews', 'orders.abandoned'].includes(id)), [], 'before settings load no optional page shows');
});
