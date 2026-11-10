// The Norwegian and English storefront tables stay in step, and shop pages cannot carry the copy themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ESLint } from 'eslint';
import { ACTIVE_ROUTE_LANGUAGES } from '../server/routes-map.js';
import { REMINDER_EMAIL_REQUIRED_MESSAGE } from '../server/email/consent-block.js';
import { DEFAULT_TERMS, DEFAULT_WITHDRAWAL, normalizeShopSettings } from '../server/shop/settings.js';
import {
  STOREFRONT_LANGUAGES, fmt, hasStorefrontStrings, localizeMessage, localizeSetting, storefrontLanguage, storefrontStrings,
} from '../server/i18n/index.js';

function leaves(value, prefix = '') {
  const out = [];
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === 'object') out.push(...leaves(child, path));
    else out.push([path, child]);
  }
  return out;
}

function placeholders(text) {
  return [...String(text).matchAll(/\{(\w+)\}/g)].map((hit) => hit[1]);
}

test('Norwegian and English have the same keys and the same placeholders', () => {
  const nb = storefrontStrings('nb');
  const en = storefrontStrings('en');
  const nbLeaves = leaves(nb);
  const enMap = new Map(leaves(en));
  assert.deepEqual(nbLeaves.map(([key]) => key), [...enMap.keys()]);
  for (const [key, text] of nbLeaves) {
    assert.deepEqual(placeholders(text), placeholders(enMap.get(key)), key);
  }
  assert.deepEqual(STOREFRONT_LANGUAGES, ACTIVE_ROUTE_LANGUAGES);
  assert.equal(hasStorefrontStrings('sv'), false);
  assert.equal(storefrontStrings('sv'), nb);
});

test('the legal defaults and the reminder message match the shop constants', () => {
  const nb = storefrontStrings('nb');
  const checkout = normalizeShopSettings({}).checkout;
  assert.equal(nb.legal.terms, DEFAULT_TERMS);
  assert.equal(nb.legal.withdrawal, DEFAULT_WITHDRAWAL);
  assert.equal(nb.legal.buttonText, checkout.buttonText);
  assert.equal(nb.legal.reminderText, checkout.reminderText);
  assert.equal(nb.messages.reminderEmailRequired, REMINDER_EMAIL_REQUIRED_MESSAGE);
});

test('texts that sit inside a JavaScript string in an attribute carry no quote or backslash', () => {
  for (const lang of STOREFRONT_LANGUAGES) {
    const table = storefrontStrings(lang);
    for (const text of [table.account.cancelConfirm, table.account.cancelSubConfirm]) assert.equal(/['"\\]/.test(text), false, `${lang}: ${text}`);
  }
});

test('version 1 is Norwegian and version 2 follows the site language', () => {
  assert.equal(storefrontLanguage({ version: 1, site: { language: 'en' } }), 'nb');
  assert.equal(storefrontLanguage(null), 'nb');
  assert.equal(storefrontLanguage({ version: 2, site: { language: 'en' }, routes: {} }), 'en');
  assert.equal(storefrontLanguage({ version: 2, site: { language: 'sv' }, routes: {} }), 'en');
  assert.equal(storefrontLanguage({ version: 2, site: { language: '' }, routes: {} }), 'nb');
});

test('owner text and shop messages are translated only when they are still the defaults', () => {
  const en = storefrontStrings('en');
  const nb = storefrontStrings('nb');
  assert.equal(localizeSetting(nb.legal.terms, 'terms', en), en.legal.terms);
  assert.equal(localizeSetting('Owner terms.', 'terms', en), 'Owner terms.');
  assert.equal(localizeSetting(nb.legal.buttonText, 'buttonText', nb), nb.legal.buttonText);
  assert.equal(localizeMessage('Fant ikke produktet.', en), en.messages.productNotFound);
  assert.equal(localizeMessage('Fant ikke produktet.', nb), 'Fant ikke produktet.');
  assert.equal(localizeMessage(fmt(nb.messages.pricing.onlyLeft, { left: '2', name: 'Lampe' }), en), fmt(en.messages.pricing.onlyLeft, { left: '2', name: 'Lampe' }));
  assert.equal(localizeMessage('A message the shop did not write.', en), 'A message the shop did not write.');
});

test('shop page source cannot hold storefront copy', async () => {
  const eslint = new ESLint();
  const files = [
    'server/shop/pages.js',
    'server/shop/fragments.js',
    'server/shop/storefront.js',
    'server/shop/account.js',
    'server/shop/cart.js',
  ];
  const results = await eslint.lintFiles(files);
  const flagged = results.flatMap((result) => result.messages.filter((message) => message.ruleId === 'no-restricted-syntax').map((message) => `${result.filePath}:${message.line} ${message.message}`));
  assert.deepEqual(flagged, []);
  const sample = await eslint.lintText('export const label = "Handlekurv";\n', { filePath: 'server/shop/pages.js' });
  assert.equal(sample[0].messages.filter((message) => message.ruleId === 'no-restricted-syntax').length, 1);
});
