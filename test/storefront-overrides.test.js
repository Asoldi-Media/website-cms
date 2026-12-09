// Per-language replacements for storefront sentences. The frozen tables stay as they are.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { storefrontStrings } from '../server/i18n/index.js';
import { createOverridesStore, mergeStrings, validateOverrides } from '../server/i18n/overrides.js';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'storefront-overrides-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('merge applies an override and leaves the base table untouched', async (t) => {
  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  const base = storefrontStrings('en');
  const title = base.cart.title;
  const active = base.account.subStatus.active;

  await Promise.all([
    store.set('en', { 'cart.title': 'Basket' }),
    store.set('en', { 'account.subStatus.active': 'Running' }),
  ]);

  const saved = store.get('en');
  assert.equal(saved['cart.title'], 'Basket');
  assert.equal(saved['account.subStatus.active'], 'Running');

  const merged = mergeStrings('en', saved);
  assert.equal(merged.cart.title, 'Basket');
  assert.equal(merged.account.subStatus.active, 'Running');
  assert.equal(merged.account.subStatus.trialing, base.account.subStatus.trialing);
  assert.equal(merged.checkout.title, base.checkout.title);
  assert.equal(base.cart.title, title);
  assert.equal(base.account.subStatus.active, active);
  assert.equal(storefrontStrings('en'), base);
  assert.notEqual(merged, base);
  assert.notEqual(merged.cart, base.cart);
  assert.notEqual(merged.account.subStatus, base.account.subStatus);
  assert.notEqual(merged.checkout, base.checkout);
  assert.equal(Object.isFrozen(merged), true);
  assert.equal(Object.isFrozen(merged.cart), true);
  assert.equal(Object.isFrozen(merged.account.subStatus), true);
  assert.equal(Object.isFrozen(merged.checkout), true);
  assert.throws(() => { merged.cart.title = 'Nope'; });

  assert.equal(store.file, join(dir, 'cms', 'storefront-strings.json'));
  const disk = JSON.parse(readFileSync(store.file, 'utf8'));
  assert.equal(disk.en['cart.title'], 'Basket');
  assert.equal(disk.en['account.subStatus.active'], 'Running');
  assert.equal(disk.en.cart, undefined);
  assert.equal(base.cart.title, title);
});

test('unknown keys, markup and over-long text are rejected with a reason', async (t) => {
  const patch = {
    'missing.key': 'Nope',
    'cart.title': 'Price < 10',
    'cart.emptyTitle': 'y'.repeat(301),
    'cart.continueShopping': 'Keep browsing',
    'cart.update': 12,
  };
  const checked = validateOverrides('en', patch);
  assert.equal(checked.ok, false);
  const reason = Object.fromEntries(checked.errors.map((error) => [error.key, error.reason]));
  assert.equal(reason['missing.key'], 'unknown');
  assert.equal(reason['cart.title'], 'markup');
  assert.equal(reason['cart.emptyTitle'], 'too-long');
  assert.equal(reason['cart.update'], 'type');
  assert.equal(checked.clean['cart.continueShopping'], 'Keep browsing');
  assert.equal(checked.clean['cart.title'], undefined);

  const onlyTitle = { cart: { title: 'Cart' } };
  const limited = validateOverrides('en', { 'cart.title': 'Bag', 'cart.emptyTitle': 'Bag' }, onlyTitle);
  assert.equal(limited.clean['cart.title'], 'Bag');
  assert.equal(limited.errors.find((error) => error.key === 'cart.emptyTitle').reason, 'unknown');
  assert.equal(validateOverrides('en', { 'cart.title': 'Basket' }, storefrontStrings('en')).ok, true);
  assert.equal(validateOverrides('nb', { 'cart.title': 'Vogn' }, { nb: storefrontStrings('nb'), en: storefrontStrings('en') }).ok, true);
  assert.equal(validateOverrides('en', { 'cart.emptyTitle': 'y'.repeat(300) }).ok, true);

  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  const saved = await store.set('en', patch);
  assert.equal(saved.ok, false);
  assert.deepEqual(store.get('en'), {});
  assert.equal(existsSync(store.file), false);
  assert.equal((await store.set('en', { 'cart.emptyTitle': 'y'.repeat(300) })).ok, true);
  assert.equal(store.get('en')['cart.emptyTitle'].length, 300);
});

test('a changed placeholder set is rejected', async (t) => {
  const dropped = validateOverrides('en', { 'product.lowStock': 'Only a few left' });
  assert.equal(dropped.ok, false);
  assert.equal(dropped.errors[0].key, 'product.lowStock');
  assert.equal(dropped.errors[0].reason, 'placeholders');
  assert.equal(validateOverrides('en', { 'product.lowStock': 'Only {left} left' }).errors[0].reason, 'placeholders');
  assert.equal(validateOverrides('en', { 'product.lowStock': 'Only {count} of {name}' }).ok, false);
  assert.equal(validateOverrides('en', { 'cart.businessDays': '{max} to {min} days' }).ok, true);
  assert.equal(validateOverrides('en', { 'product.lowStock': '{count} ({count})' }).ok, true);

  const fake = { cart: { title: 'Only {count} left' } };
  assert.equal(validateOverrides('en', { 'cart.title': '{count} here' }, fake).ok, true);
  assert.equal(validateOverrides('en', { 'cart.title': 'No count' }, fake).errors[0].reason, 'placeholders');

  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  const base = storefrontStrings('en').product.lowStock;
  assert.equal((await store.set('en', { 'product.lowStock': 'Only {left} left' })).ok, false);
  assert.deepEqual(store.get('en'), {});
  assert.equal((await store.set('en', { 'product.lowStock': '{count} remaining' })).ok, true);
  assert.equal(mergeStrings('en', store.get('en')).product.lowStock, '{count} remaining');
  assert.equal(storefrontStrings('en').product.lowStock, base);
});

test('reset restores the base text', async (t) => {
  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  const nb = storefrontStrings('nb');
  const title = nb.cart.title;
  assert.equal((await store.set('nb', { 'cart.title': 'Vogn', 'cart.emptyTitle': 'Tom vogn' })).ok, true);
  assert.equal((await store.set('en', { 'cart.title': 'Basket' })).ok, true);
  assert.equal(mergeStrings('nb', store.get('nb')).cart.title, 'Vogn');

  const reset = await store.reset('nb', ['cart.title']);
  assert.equal(reset.ok, true);
  const merged = mergeStrings('nb', store.get('nb'));
  assert.equal(merged.cart.title, title);
  assert.equal(merged.cart.emptyTitle, 'Tom vogn');
  assert.equal(nb.cart.title, title);
  assert.equal(store.get('nb')['cart.title'], undefined);
  assert.equal(store.get('en')['cart.title'], 'Basket');

  const disk = JSON.parse(readFileSync(store.file, 'utf8'));
  assert.equal(disk.nb['cart.emptyTitle'], 'Tom vogn');
  assert.equal(disk.nb['cart.title'], undefined);
  assert.equal(disk.en['cart.title'], 'Basket');
});

test('a language without a table is refused', async (t) => {
  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  const checked = validateOverrides('sv', { 'cart.title': 'Basket' });
  assert.equal(checked.ok, false);
  assert.equal(checked.errors[0].key, 'sv');
  assert.equal(checked.errors[0].reason, 'language');
  assert.deepEqual(checked.clean, {});
  assert.equal((await store.set('sv', { 'cart.title': 'Basket' })).ok, false);
  assert.equal((await store.reset('sv', ['cart.title'])).ok, false);
  assert.equal((await store.set('EN', { 'cart.title': 'Basket' })).ok, false);
  assert.deepEqual(store.get('sv'), {});
  assert.equal(existsSync(store.file), false);

  const nb = storefrontStrings('nb');
  const title = nb.cart.title;
  const merged = mergeStrings('sv', { 'cart.title': 'Basket' });
  assert.equal(merged.cart.title, title);
  assert.equal(nb.cart.title, title);
  assert.notEqual(merged, nb);
  assert.equal(Object.isFrozen(merged), true);
});

test('a corrupt store file reads as no overrides', async (t) => {
  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  assert.deepEqual(store.get('en'), {});
  assert.deepEqual(store.get('nb'), {});

  mkdirSync(join(dir, 'cms'), { recursive: true });
  for (const body of ['{', '', '[]', 'null', '"basket"', '5']) {
    writeFileSync(store.file, body);
    assert.deepEqual(store.get('en'), {}, body);
    assert.equal(mergeStrings('en', store.get('en')).cart.title, storefrontStrings('en').cart.title);
  }

  writeFileSync(store.file, JSON.stringify({
    en: {
      'cart.title': 'A <b>title</b>',
      'missing.key': 'Nope',
      'cart.emptyTitle': 'y'.repeat(301),
      'product.lowStock': 'none left',
      'cart.continueShopping': 'Keep browsing',
    },
  }));
  assert.deepEqual(store.get('en'), { 'cart.continueShopping': 'Keep browsing' });
  assert.equal(mergeStrings('en', store.get('en')).cart.title, storefrontStrings('en').cart.title);
  assert.equal(mergeStrings('en', store.get('en')).cart.continueShopping, 'Keep browsing');

  writeFileSync(store.file, '{');
  assert.equal((await store.set('en', { 'cart.title': 'Basket' })).ok, true);
  assert.equal(store.get('en')['cart.title'], 'Basket');
  assert.notEqual(storefrontStrings('en').cart.title, 'Basket');
});
