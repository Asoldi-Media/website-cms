// Per-language replacements for storefront sentences. The frozen tables stay as they are.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createFileLock } from '../server/file-lock.js';
import { storefrontStrings } from '../server/i18n/index.js';
import { createOverridesStore, mergeStrings, validateOverrides } from '../server/i18n/overrides.js';
import { mountAccount } from '../server/shop/account.js';
import { hashToken } from '../server/shop/index.js';

const CHILD = fileURLToPath(new URL('./_storefront-overrides-child.js', import.meta.url));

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

test('quotes, backslash, backtick, greater-than and control characters are rejected', () => {
  for (const ch of ["'", '"', '\\', '`', '>', '\n', '\r', '\u0000', '\u007f']) {
    const checked = validateOverrides('en', { 'cart.title': `Bag${ch}now` });
    assert.equal(checked.ok, false, JSON.stringify(ch));
    assert.equal(checked.errors[0].key, 'cart.title');
    assert.equal(checked.errors[0].reason, 'chars', JSON.stringify(ch));
    assert.equal(checked.clean['cart.title'], undefined);
  }
  assert.equal(validateOverrides('en', { 'cart.title': 'Price < 10' }).errors[0].reason, 'markup');
  assert.equal(validateOverrides('en', { 'cart.title': 'Fish & chips' }).ok, true);
});

test('an empty or blank override is refused', async (t) => {
  assert.equal(validateOverrides('en', { 'cart.title': '' }).errors[0].reason, 'empty');
  assert.equal(validateOverrides('en', { 'cart.title': '   ' }).errors[0].reason, 'empty');
  const kept = validateOverrides('en', { 'cart.title': ' Bag ' });
  assert.equal(kept.ok, true);
  assert.equal(kept.clean['cart.title'], ' Bag ');

  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  assert.equal((await store.set('en', { 'cart.title': '   ' })).ok, false);
  assert.equal(existsSync(store.file), false);
  assert.equal((await store.set('en', { 'cart.emptyTitle': 'y'.repeat(300) })).ok, true);
  assert.equal((await store.set('en', { 'cart.emptyTitle': 'y'.repeat(301) })).ok, false);
});

test('locale keys are unknown and a stored locale key is ignored', async (t) => {
  for (const key of ['locale.intl', 'locale.html', 'locale.stripe']) {
    const checked = validateOverrides('en', { [key]: 'x' });
    assert.equal(checked.ok, false, key);
    assert.equal(checked.errors[0].key, key);
    assert.equal(checked.errors[0].reason, 'unknown');
    assert.equal(checked.clean[key], undefined);
  }
  const base = storefrontStrings('en');
  const merged = mergeStrings('en', { 'locale.intl': 'x', 'locale.html': 'x', 'locale.stripe': 'x', 'cart.title': 'Basket' });
  assert.equal(merged.locale.intl, base.locale.intl);
  assert.equal(merged.locale.html, base.locale.html);
  assert.equal(merged.locale.stripe, base.locale.stripe);
  assert.equal(merged.cart.title, 'Basket');
  assert.equal(base.locale.intl, 'en-GB');

  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  mkdirSync(join(dir, 'cms'), { recursive: true });
  writeFileSync(store.file, JSON.stringify({
    en: { 'locale.intl': 'x', 'locale.html': 'x', 'locale.stripe': 'x', 'cart.title': 'Basket' },
  }));
  assert.deepEqual(store.get('en'), { 'cart.title': 'Basket' });
  assert.equal(mergeStrings('en', store.get('en')).locale.intl, 'en-GB');
});

test('prototype keys are unknown and do not pollute Object.prototype', async (t) => {
  const parsed = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}');
  const checked = validateOverrides('en', parsed);
  const reason = Object.fromEntries(checked.errors.map((error) => [error.key, error.reason]));
  assert.equal(reason['__proto__'], 'unknown');
  assert.equal(reason.constructor, 'unknown');
  assert.equal(Object.hasOwn(checked.clean, '__proto__'), false);
  assert.equal(Object.hasOwn(checked.clean, 'constructor'), false);
  assert.equal(Object.getPrototypeOf(checked.clean), Object.prototype);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(({}).polluted, undefined);

  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  mkdirSync(join(dir, 'cms'), { recursive: true });
  writeFileSync(store.file, '{"en":{"__proto__":"x","constructor":"y","cart.title":"Basket"}}');
  assert.equal(store.get('en')['cart.title'], 'Basket');
  assert.equal(Object.hasOwn(store.get('en'), '__proto__'), false);
  assert.equal(Object.hasOwn(store.get('en'), 'constructor'), false);
  assert.equal(Object.prototype.polluted, undefined);
});

test('a stored override whose placeholders no longer match is ignored', async (t) => {
  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir });
  mkdirSync(join(dir, 'cms'), { recursive: true });
  writeFileSync(store.file, JSON.stringify({
    en: {
      'product.lowStock': 'none left',
      'cart.discount': 'Half off',
      'cart.title': 'Basket',
    },
  }));
  assert.deepEqual(store.get('en'), { 'cart.title': 'Basket' });
  const merged = mergeStrings('en', store.get('en'));
  assert.equal(merged.product.lowStock, storefrontStrings('en').product.lowStock);
  assert.equal(merged.cart.discount, storefrontStrings('en').cart.discount);
  assert.equal(merged.cart.title, 'Basket');
});

function decodeHandler(value) {
  const decoded = value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  const match = decoded.match(/^return confirm\((?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\)$/);
  assert.ok(match, decoded);
  const raw = match[1] ?? match[2];
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\(.)/g, '$1');
}

function accountHtml(strings) {
  const email = 'buyer@example.com';
  const token = 'account-token-1';
  const db = {
    getSettings: () => ({
      currency: 'nok',
      checkout: { accentColor: '#111827' },
      bookings: { timezone: 'Europe/Oslo', cancelHours: 24 },
    }),
    list(name) {
      if (name === 'sessions') return [{ tokenHash: hashToken(token), email, expiresAt: '2099-01-01T00:00:00.000Z' }];
      if (name === 'bookings') {
        return [{
          id: 'bk1', customerEmail: email, status: 'confirmed', productName: 'Cut', staffName: '',
          start: '2099-01-02T10:00:00.000Z', end: '2099-01-02T11:00:00.000Z',
        }];
      }
      if (name === 'subscriptions') {
        return [{
          id: 'sub1', email, status: 'active', cancelAtPeriodEnd: false,
          currentPeriodEnd: '2099-02-01T00:00:00.000Z', lines: [{ name: 'Soap' }],
        }];
      }
      return [];
    },
    save() {},
  };
  const shop = {
    db,
    store: { getAllOrders: () => [] },
    giftcards: { all: () => [] },
    rememberOrigin() {},
    getSiteName: async () => 'Example Shop',
  };
  const app = express();
  const router = express.Router();
  mountAccount(router, shop, {}, {
    siteOrigin: () => 'http://127.0.0.1',
    privateDir: tmpdir(),
    storefront: { strings: () => strings, href: () => '/account', setPage() {} },
  });
  app.use('/api/cms', router);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', async () => {
      try {
        const port = server.address().port;
        const res = await fetch(`http://127.0.0.1:${port}/api/cms/account`, {
          headers: { cookie: `asoldi_account=${token}` },
        });
        const text = await res.text();
        server.close(() => resolve(text));
      } catch (error) {
        server.close(() => reject(error));
      }
    });
  });
}

test('an override cannot break out of the account confirm handler', async () => {
  const plainEn = await accountHtml(storefrontStrings('en'));
  assert.equal(plainEn.includes(`onsubmit="return confirm('Cancel the appointment?')"`), true);
  assert.equal(plainEn.includes(`onsubmit="return confirm('Cancel the subscription?')"`), true);
  const plainNb = await accountHtml(storefrontStrings('nb'));
  assert.equal(plainNb.includes(`onsubmit="return confirm('Avbestille timen?')"`), true);
  assert.equal(plainNb.includes(`onsubmit="return confirm('Si opp abonnementet?')"`), true);

  const attack = 'x&#39;&quot;\u2028);alert(1)//';
  const patch = { 'account.cancelConfirm': attack, 'account.cancelSubConfirm': attack };
  assert.equal(validateOverrides('en', patch).ok, true);
  const html = await accountHtml(mergeStrings('en', patch));
  const handlers = [...html.matchAll(/onsubmit="([^"]*)"/g)].map((hit) => hit[1]);
  assert.equal(handlers.length, 2);
  assert.deepEqual(handlers.map(decodeHandler), [attack, attack]);
  assert.equal(html.includes(attack), false);
});

test('two stores writing one file keep both keys', { timeout: 20000 }, async (t) => {
  const dir = tempDir(t);
  const child = spawn(process.execPath, [CHILD, dir], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr.on('data', (chunk) => { err += chunk; });
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`child exited ${code}: ${err.slice(0, 500)}`))));
  });
  try {
    const marker = join(dir, 'child-read');
    const until = Date.now() + 8000;
    while (!existsSync(marker)) {
      if (Date.now() > until) throw new Error(`child never read the file: ${err.slice(0, 500)}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const parent = createOverridesStore({ dataPath: dir, lockWaitMs: 5000 });
    const saved = await parent.set('en', { 'cart.emptyTitle': 'Nothing here' });
    assert.equal(saved.ok, true, JSON.stringify(saved.errors));
    await exited;
    const got = parent.get('en');
    assert.equal(got['cart.title'], 'Basket');
    assert.equal(got['cart.emptyTitle'], 'Nothing here');
    assert.equal(existsSync(`${parent.file}.lock`), false);
  } finally {
    child.kill();
    await exited.catch(() => {});
  }
});

test('a busy lock is not written over', async (t) => {
  const dir = tempDir(t);
  const store = createOverridesStore({ dataPath: dir, lockWaitMs: 0, lock: { alive: () => true } });
  assert.equal((await store.set('en', { 'cart.title': 'Basket' })).ok, true);
  const holder = createFileLock(`${store.file}.lock`, { pid: 9_999_991, alive: () => true });
  assert.equal(holder.tryAcquire(), true);
  try {
    const blocked = await store.set('en', { 'cart.emptyTitle': 'Nothing here' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errors[0].reason, 'busy');
    assert.equal(store.get('en')['cart.title'], 'Basket');
    assert.equal(store.get('en')['cart.emptyTitle'], undefined);
  } finally {
    holder.release();
  }
});
