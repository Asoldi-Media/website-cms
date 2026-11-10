// English checkout copy, a delivery change posted without JavaScript, a version 2 seed
// with no route table, and a non-ASCII confirmation cookie path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { api, browser, createProduct, shopSettings } from './_shop-harness.js';
import { storefrontSeed, withStorefrontSite } from './_storefront-site.js';
import { consentBlock, consentTexts, textHash } from '../server/email/consent-block.js';
import { storefrontStrings } from '../server/i18n/index.js';
import { readCart, writeOrderRef } from '../server/shop/cart.js';
import { normalizeShopSettings } from '../server/shop/settings.js';

const NORWEGIAN_CONSENT_HASH = 'sha256:b43e463e65928d3de198714a578228190001bbc810731999c9d5ad94d2aced13';

function main(html) {
  const mark = html.indexOf('data-cms-region="main"');
  const open = mark < 0 ? -1 : html.indexOf('>', mark);
  const end = open < 0 ? -1 : html.indexOf('</main>', open);
  return open < 0 || end < 0 ? html : html.slice(open + 1, end);
}

test('consentBlock without strings is the Norwegian block, and strings replace those defaults', () => {
  const checkout = {
    reminderConsent: true,
    reminderText: 'Send meg en påminnelse på e-post hvis jeg ikke fullfører bestillingen.',
    marketingConsent: { enabled: true, text: '' },
  };
  const emailSettings = { consent: { mode: 'softOptIn' } };
  const plain = consentBlock({ checkout, emailSettings, privacyUrl: '/personvern' });
  assert.equal(textHash(plain), NORWEGIAN_CONSENT_HASH);
  const nb = storefrontStrings('nb').consent;
  assert.equal(consentBlock({ checkout, emailSettings, privacyUrl: '/personvern', strings: nb }), plain);
  const en = storefrontStrings('en').consent;
  const localized = consentBlock({ checkout, emailSettings, privacyUrl: '/personvern', strings: en });
  assert.equal(localized.includes('Ja takk'), false);
  assert.equal(localized.includes('Nei takk'), false);
  assert.equal(localized.includes('Vi bruker e-postadressen'), false);
  assert.ok(localized.includes(en.marketingDefault));
  assert.ok(localized.includes(en.softOptInNotice));
  assert.ok(localized.includes(en.softOptOut));
  assert.ok(localized.includes(en.privacyLine));
  assert.ok(localized.includes(en.privacyLink));
  assert.ok(localized.includes(`textContent=${JSON.stringify(en.emailRequiredLabel)}`));
  const texts = consentTexts({ checkout: { ...checkout, reminderText: storefrontStrings('en').legal.reminderText }, emailSettings, strings: en });
  assert.equal(texts.reminder.textHash, textHash(storefrontStrings('en').legal.reminderText));
  assert.equal(texts.marketing.text, en.marketingDefault);
  assert.equal(texts.marketing.textHash, textHash(en.marketingDefault));
  assert.equal(texts.softOptIn.textHash, textHash(en.softOptInNotice));
  const still = consentTexts({ checkout, emailSettings });
  assert.match(still.marketing.text, /Ja takk, send meg nyheter og tilbud/);
  assert.match(still.softOptIn.text, /Du kan reservere deg her eller i hver e-post/);
});

test('an English checkout shows the English consent texts and stores their hash', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms }) => {
    await shopSettings(base, admin, { checkout: { reminderConsent: true, marketingConsent: { enabled: true, text: '' } } });
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { mode: 'softOptIn' } })).status, 200);
    const product = await createProduct(base, admin, { name: 'Lamp', price: 300, stockQty: 5, kind: 'physical' });
    const v = browser(origin);
    assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).status, 303);
    const page = await v.get('/checkout');
    assert.equal(page.status, 200);
    const region = main(page.text);
    const en = storefrontStrings('en');
    for (const text of ['påminnelse', 'Ja takk', 'Nei takk', 'Vi bruker e-postadressen']) assert.equal(region.includes(text), false, text);
    for (const text of [en.legal.reminderText, en.consent.marketingDefault, en.consent.softOptInNotice, en.consent.softOptOut, en.consent.privacyLine, en.consent.privacyLink, en.consent.emailRequiredLabel]) {
      assert.ok(region.includes(text), text);
    }
    const posted = await v.post('/api/cms/checkout', { provider: 'stripe', terms: '1', email: 'buyer@example.com', consent: '1', marketing: '1' });
    assert.equal(posted.status, 303, posted.text.slice(0, 300));
    const row = cms.shop.readCheckouts()[0];
    assert.equal(row.consentEvidence.reminder.textHash, textHash(en.legal.reminderText));
    assert.equal(row.consentEvidence.marketing.textHash, textHash(en.consent.marketingDefault));
    assert.equal(row.consentEvidence.softOptIn.textHash, textHash(en.consent.softOptInNotice));
  }, {
    email: 'local',
    seed: storefrontSeed({
      language: 'en',
      pages: [{ id: 'privacy', kind: 'legal', route: '/privacy', title: 'Privacy' }],
    }),
  });
});

test('posting a different delivery method without JavaScript updates the cart and shows the new total', async () => {
  await withStorefrontSite(async ({ base, origin, hub, admin, cms }) => {
    await shopSettings(base, admin, {
      shipping: {
        zones: [{
          name: 'Norge',
          countries: ['NO'],
          methods: [
            { id: 'post', type: 'flat', name: 'Post', price: 99 },
            { id: 'hent', type: 'pickup', name: 'Hent' },
          ],
        }],
      },
    });
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'physical' });
    const v = browser(origin);
    assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).status, 303);
    const first = await v.post('/api/cms/checkout', { email: 'buyer@example.com', country: 'NO', method: 'hent', terms: '1', provider: 'stripe' });
    assert.equal(first.status, 200, first.text.slice(0, 400));
    assert.match(first.text, /data-cms-page-kind="checkout"/);
    assert.match(first.text, /name="method" value="hent"[^>]*checked/);
    assert.equal(first.text.includes('199 kr'), false);
    const cookie = [...v.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const cart = readCart({ headers: { cookie } }, cms.shop.adminSecret);
    assert.equal(cart.methodId, 'hent');
    assert.equal(cart.country, 'NO');
    assert.equal(cms.shop.readCheckouts().length, 0);
    assert.equal(hub.sessions.size, 0);
    const second = await v.post('/api/cms/checkout', { email: 'buyer@example.com', country: 'NO', method: 'hent', terms: '1', provider: 'stripe' });
    assert.equal(second.status, 303, second.text.slice(0, 400));
    const row = cms.shop.readCheckouts()[0];
    assert.equal(row.priced.shipping.method.id, 'hent');
    assert.equal(row.priced.shipping.method.type, 'pickup');
    assert.equal(row.priced.shipping.amountMinor, 0);
    assert.equal(hub.sessions.size, 1);
    const session = [...hub.sessions.values()][0];
    assert.equal(session.shipping ?? null, null);
  });
});

test('posting the delivery the page already shows places the order at once', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms }) => {
    await shopSettings(base, admin, {
      shipping: { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ id: 'post', type: 'flat', name: 'Post', price: 99 }, { id: 'hent', type: 'pickup', name: 'Hent' }] }] },
    });
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'physical' });
    const v = browser(origin);
    await v.post('/api/cms/cart/add', { product: product.id });
    const page = await v.get('/kasse');
    const shown = (/name="method" value="([^"]+)"[^>]*checked/.exec(page.text) || [])[1];
    assert.ok(shown);
    const res = await v.post('/api/cms/checkout', { email: 'buyer@example.com', country: 'NO', method: shown, terms: '1', provider: 'stripe' });
    assert.equal(res.status, 303, res.text.slice(0, 300));
    assert.equal(cms.shop.readCheckouts().length, 1);
  });
});

test('a version 2 seed with no routes stays on the Norwegian pages', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const account = await browser(origin).get('/api/cms/account');
    assert.equal(account.status, 200);
    assert.match(account.text, /<html lang="nb">/);
    assert.match(account.text, /<title>Min side /);
    assert.equal(account.text.includes('My account'), false);
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 1, kind: 'physical' });
    const v = browser(origin);
    const added = await v.post('/api/cms/cart/add', { product: product.id, quantity: '2' });
    assert.equal(added.status, 400);
    assert.match(added.text, /Bare 1 igjen av Lampe\./);
    const missing = await v.postJson('/api/cms/cart/add', { product: 'missing' });
    assert.equal(missing.status, 404);
    assert.equal(missing.data.message, 'Fant ikke produktet.');
  }, { seed: { version: 2, site: { language: 'en' } } });
});

test('the order reference cookie path is percent-encoded once', () => {
  const raw = [];
  writeOrderRef({ append: (_n, value) => raw.push(value) }, 'chk_abc', { path: '/kasse/fullført' });
  assert.match(raw[0], /Path=\/kasse\/fullf%C3%B8rt;/);
  const encoded = [];
  writeOrderRef({ append: (_n, value) => encoded.push(value) }, 'chk_abc', { path: '/kasse/fullf%C3%B8rt' });
  assert.match(encoded[0], /Path=\/kasse\/fullf%C3%B8rt;/);
  assert.equal(encoded[0].includes('%25'), false);
  const ascii = [];
  writeOrderRef({ append: (_n, value) => ascii.push(value) }, 'chk_abc', { path: '/kasse/bekreftelse' });
  assert.match(ascii[0], /Path=\/kasse\/bekreftelse;/);
});

test('a raw non-ASCII confirmation route sets the encoded cookie path', async () => {
  await withStorefrontSite(async ({ origin }) => {
    const ref = `chk_${'ab'.repeat(12)}`;
    const hop = await browser(origin).get(`/kasse/fullført?ref=${ref}`);
    assert.equal(hop.status, 302);
    const set = hop.headers.getSetCookie().find((row) => row.startsWith('cms_order_ref='));
    assert.ok(set, hop.headers.getSetCookie().join(' | '));
    assert.match(set, /Path=\/kasse\/fullf%C3%B8rt/);
    assert.equal(set.includes('%25'), false);
  }, { seed: storefrontSeed({ routes: { orderConfirmation: '/kasse/fullført' } }) });
});

test('the default delivery method name follows the site language and a custom name stays', async () => {
  assert.equal(storefrontStrings('nb').shipping.defaultMethod, normalizeShopSettings({}).shipping.zones[0].methods[0].name);
  assert.equal(storefrontStrings('en').shipping.defaultMethod, 'Delivery included');
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lamp', price: 100, stockQty: 5, kind: 'physical' });
    const v = browser(origin);
    assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).status, 303);
    const checkout = await v.get('/checkout');
    assert.ok(checkout.text.includes('Delivery included'));
    assert.equal(checkout.text.includes('Frakt inkludert'), false);
    await shopSettings(base, admin, {
      shipping: { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ id: 'bud', type: 'flat', name: 'Bud', price: 49 }] }] },
    });
    const custom = await v.get('/checkout');
    assert.ok(custom.text.includes('Bud'));
    assert.equal(custom.text.includes('Delivery included'), false);
    assert.equal(custom.text.includes('Frakt inkludert'), false);
  }, { language: 'en' });
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'physical' });
    const v = browser(origin);
    assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).status, 303);
    const checkout = await v.get('/kasse');
    assert.ok(checkout.text.includes('Frakt inkludert'));
  });
});
