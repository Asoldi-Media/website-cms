/**
 * The version 1 storefront pages, pinned. A site whose cms.site.json is version 1 (or has no version) must get the
 * same product, cart, result, message and account HTML as before the storefront moved into the page shell and its
 * strings moved into server/i18n. The pages are rendered twice: straight from the page functions with fixed inputs
 * (every branch of the markup), and over HTTP from a version 1 shop (what the routes pass to those functions).
 *
 * The expected HTML is in test/fixtures/storefront-v1/golden.json. It was written by this file on the tree before
 * that change; run with UPDATE_STOREFRONT_GOLDEN=1 only when a version 1 page is meant to change, and say why.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cartPage, layout, messagePage, productPage, resultPage, totalsTable } from '../server/shop/pages.js';
import { normalizeShopSettings } from '../server/shop/settings.js';
import { normalizeCommerceFields } from '../server/shop/product.js';
import { priceCart } from '../server/shop/pricing.js';
import { sellerBlock } from '../server/shop/documents.js';
import { api, browser, createProduct, shopSettings, withShop } from './_shop-harness.js';

const here = dirname(fileURLToPath(import.meta.url));
const GOLDEN = join(here, 'fixtures', 'storefront-v1', 'golden.json');
const UPDATE = process.env.UPDATE_STOREFRONT_GOLDEN === '1';
const NOW = Date.parse('2026-03-10T10:00:00Z');

/** The runtime script query is the one thing a version 1 page may change. */
function normalizeV(html) {
  return String(html).replace(/([?&]v=)[^"'&\s>]+/g, '$1N');
}

const seen = {};
const stored = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};

function golden(name, html) {
  const value = normalizeV(html);
  seen[name] = value;
  if (UPDATE) return;
  assert.ok(Object.prototype.hasOwnProperty.call(stored, name), `no golden HTML for ${name}`);
  assert.equal(value, stored[name], `${name} changed`);
}

test.after(() => {
  if (!UPDATE) return;
  mkdirSync(dirname(GOLDEN), { recursive: true });
  const sorted = Object.fromEntries(Object.keys(seen).sort().map((key) => [key, seen[key]]));
  writeFileSync(GOLDEN, `${JSON.stringify(sorted, null, 1)}\n`);
});

const SELLER = { legalName: 'Fjordlys Testbutikk AS', orgNumber: '123456789', address: 'Testveien 1', postal: '0000', city: 'Testby', email: 'post@example.com', phone: '+47 00 00 00 00' };

function settingsWith(over = {}) {
  return normalizeShopSettings({
    seller: SELLER,
    shipping: {
      zones: [
        {
          name: 'Norden',
          countries: ['NO', 'SE'],
          methods: [
            { id: 'post', type: 'flat', name: 'Postpakke', price: 99, estimateMinDays: 2, estimateMaxDays: 4 },
            { id: 'hent', type: 'pickup', name: 'Henting', pickupAddress: 'Testveien 1, 0000 Testby' },
          ],
        },
      ],
    },
    checkout: { termsUrl: '/salgsbetingelser' },
    bookings: { payMode: 'both', staff: [{ id: 'a', name: 'Anne Test' }, { id: 'b', name: 'Bo Test' }] },
    ...over,
  });
}

function product(raw) {
  return { enabled: true, description: '', included: [], ...raw, ...normalizeCommerceFields(raw) };
}

const LAMP = product({ id: 'lampe', name: 'Bordlampe <Nord>', price: 499, stockQty: 4, imageUrl: '/img/lampe.jpg', subtitle: 'Håndlaget', description: 'Messing og "glass".', included: ['Pære', 'Ledning'], extraOptions: [{ name: 'Gaveinnpakning', price: '39' }, { name: 'Tom', price: '' }] });
const SHIRT = product({
  id: 'skjorte',
  name: 'Skjorte',
  price: 600,
  salePrice: 450,
  saleFrom: '2026-03-01T00:00:00Z',
  saleTo: '2026-03-31T00:00:00Z',
  priceLog: [{ at: '2026-02-10T00:00:00Z', v: 'm-bla', p: 550 }],
  options: [{ name: 'Størrelse', values: ['M', 'L'] }, { name: 'Farge', values: ['Blå'] }],
  variants: [
    { id: 'm-bla', optionValues: { Størrelse: 'M', Farge: 'Blå' }, stockQty: 3 },
    { id: 'l-bla', optionValues: { Størrelse: 'L', Farge: 'Blå' }, stockQty: 0, price: 650 },
  ],
});
const CARD = product({ id: 'gavekort', name: 'Gavekort', kind: 'giftcard', giftcard: { amounts: [250, 500], allowCustom: true, min: 100, max: 5000 } });
const MASSAGE = product({ id: 'massasje', name: 'Massasje 60 min', kind: 'booking', price: 900, booking: { durationMinutes: 60, capacity: 1 } });
const CLASS = product({ id: 'kurs', name: 'Kveldskurs', kind: 'booking', price: 300, booking: { durationMinutes: 90, capacity: 8 } });
const BOX = product({ id: 'kasse', name: 'Grønnsakskasse', kind: 'subscription', price: 349, subscription: { interval: 'week', trialDays: 14 }, allergens: 'Selleri' });
const BOX2 = product({ id: 'kasse2', name: 'Fruktkasse', kind: 'subscription', price: 249, subscription: { interval: 'month' } });
const ASK = product({ id: 'spor', name: 'Skreddersøm', price: 'Fra 2000', contactInsteadOfPrice: true });

const providers = ['stripe', 'paypal'];
const SLOTS = [{ start: '2026-03-12T08:00:00.000Z', time: '09:00' }, { start: '2026-03-12T09:00:00.000Z', time: '10:00' }];
const REVIEWS = [{ rating: 5, name: 'Kari <b>', verified: true, text: 'Fin & god', reply: 'Takk!' }, { rating: 3, name: 'Per', verified: false, text: 'Grei', reply: '' }];

test('version 1 product page: every branch of the markup is unchanged', () => {
  const settings = settingsWith();
  const base = { settings, providers, siteName: 'Fjordlys', cartCount: 2, now: NOW };
  golden('product.simple', productPage({ ...base, product: LAMP, jsonLd: { '@type': 'Product', name: 'x</script>' } }));
  golden('product.variants-sale', productPage({ ...base, product: SHIRT, variantId: 'm-bla', reviews: REVIEWS, rating: { average: 4, count: 2 }, error: 'Velg <størrelse>' }));
  golden('product.variants-default', productPage({ ...base, product: { ...SHIRT, reviewsEnabled: false } }));
  golden('product.giftcard', productPage({ ...base, product: CARD }));
  golden('product.booking-no-date', productPage({ ...base, product: MASSAGE }));
  golden('product.booking-slots', productPage({ ...base, product: MASSAGE, date: '2026-03-12', slots: SLOTS }));
  golden('product.booking-empty-day', productPage({ ...base, product: CLASS, date: '2026-03-13', slots: [] }));
  golden('product.subscription-trial', productPage({ ...base, product: BOX }));
  golden('product.subscription', productPage({ ...base, product: BOX2 }));
  golden('product.contact', productPage({ ...base, product: ASK }));
  golden('product.no-providers', productPage({ ...base, providers: [], product: LAMP }));
  golden('product.test-mode', productPage({ ...base, settings: settingsWith({ orders: { testMode: true } }), product: LAMP }));
  golden('product.missing', productPage({ ...base, product: null }));
});

function priced(items, { settings = settingsWith(), country = 'NO', methodId = 'post', codes = [], discounts = [], giftcards = [], products = [LAMP, SHIRT, CARD, MASSAGE, CLASS, BOX, BOX2] } = {}) {
  const byId = new Map(products.map((p) => [p.id, p]));
  return priceCart({
    items,
    settings,
    country,
    methodId,
    codes,
    discounts,
    giftcards,
    email: '',
    now: NOW,
    getProduct: (id) => byId.get(id) || null,
    available: () => Infinity,
    checkBooking: () => null,
  });
}

const CART = { items: [], codes: [], giftcards: [], country: 'NO', methodId: 'post', email: 'kunde@example.com', consent: true, note: 'Ring <på>' };

test('version 1 cart page: every branch of the markup is unchanged', () => {
  const settings = settingsWith();
  const seller = sellerBlock(settings, 'Fjordlys');
  const base = { cart: CART, settings, providers, siteName: 'Fjordlys', cartCount: 3, seller };
  const discount = { id: 'd1', method: 'code', code: 'VAR10', title: 'Vårsalg', type: 'percent', value: 10, enabled: true, usedCount: 0, usedBy: {} };
  const goods = priced([{ productId: 'lampe', variantId: 'default', quantity: 2, extras: ['Gaveinnpakning'] }, { productId: 'skjorte', variantId: 'm-bla', quantity: 1, extras: [] }], { codes: ['VAR10'], discounts: [discount] });
  golden('cart.empty', cartPage({ ...base, priced: priced([]), errors: [{ message: 'Fjernet <x>' }] }));
  golden('cart.goods', cartPage({ ...base, priced: goods, notice: 'Lagt i <kurven>' }));
  golden('cart.goods-consent-html', cartPage({ ...base, priced: goods, consentHtml: '<div data-cms-consent>ok</div>' }));
  golden('cart.goods-consent-empty', cartPage({ ...base, priced: goods, consentHtml: '' }));
  golden('cart.goods-no-reminder', cartPage({ ...base, priced: goods, settings: settingsWith({ checkout: { reminderConsent: false } }) }));
  golden('cart.goods-pickup-sweden', cartPage({ ...base, priced: priced([{ productId: 'lampe', variantId: 'default', quantity: 1, extras: [] }], { country: 'SE', methodId: 'hent' }) }));
  golden('cart.goods-blocked-country', cartPage({ ...base, priced: priced([{ productId: 'lampe', variantId: 'default', quantity: 1, extras: [] }], { country: 'DE' }) }));
  golden('cart.goods-no-providers', cartPage({ ...base, providers: [], priced: goods }));
  const gift = { id: 'g1', code: 'GAVE-TEST-0001', last4: '0001', currency: 'nok', balanceMinor: 1_000_000 };
  golden('cart.giftcard-covers', cartPage({ ...base, priced: priced([{ productId: 'lampe', variantId: 'default', quantity: 1, extras: [] }], { giftcards: [gift] }) }));
  golden('cart.giftcard-covers-pickup', cartPage({ ...base, priced: priced([{ productId: 'lampe', variantId: 'default', quantity: 1, extras: [] }], { giftcards: [gift], methodId: 'hent' }) }));
  golden('cart.giftcard-gift', cartPage({ ...base, priced: priced([{ productId: 'gavekort', variantId: 'default', quantity: 1, extras: [], giftcard: { amount: 500, recipientName: 'Ola <Test>', recipientEmail: '', message: '' } }]) }));
  golden('cart.booking-both', cartPage({ ...base, priced: priced([{ productId: 'massasje', variantId: 'default', quantity: 1, extras: [], booking: { start: '2026-03-12T08:00:00.000Z', staffId: '' } }]) }));
  golden('cart.booking-reserve', cartPage({ ...base, settings: settingsWith({ bookings: { payMode: 'reserve' } }), priced: priced([{ productId: 'massasje', variantId: 'default', quantity: 1, extras: [], booking: { start: '2026-03-12T08:00:00.000Z', staffId: '' } }]) }));
  golden('cart.subscription', cartPage({ ...base, priced: priced([{ productId: 'kasse', variantId: 'default', quantity: 1, extras: [] }]) }));
  golden('cart.errors', cartPage({ ...base, priced: priced([{ productId: 'kasse', variantId: 'default', quantity: 1, extras: [] }, { productId: 'kasse2', variantId: 'default', quantity: 1, extras: [] }]) }));
  golden('cart.test-mode', cartPage({ ...base, settings: settingsWith({ orders: { testMode: true } }), priced: goods }));
  golden('cart.totals-table', totalsTable(goods));
});

const ORDER = {
  number: '1007',
  currency: 'NOK',
  paymentProvider: 'stripe',
  lines: [
    { quantity: 2, name: 'Bordlampe <Nord>', variantLabel: '', extras: ['Gaveinnpakning'], lineTotalMinor: 107600 },
    { quantity: 1, name: 'Skjorte', variantLabel: 'M / Blå', extras: [], lineTotalMinor: 45000, recurring: { interval: 'week' } },
  ],
  shippingMinor: 9900,
  shippingMethod: { name: 'Postpakke' },
  totalMinor: 162500,
};

test('version 1 result and message pages are unchanged', () => {
  const settings = settingsWith();
  golden('result.paid', resultPage({ ok: true, siteName: 'Fjordlys', settings, order: ORDER }));
  golden('result.reserved', resultPage({ ok: true, siteName: 'Fjordlys', settings, order: { ...ORDER, paymentProvider: 'reserve', shippingMinor: 0, lines: [{ quantity: 1, name: 'Massasje 60 min', extras: [], lineTotalMinor: 90000, booking: { start: '2026-03-12T08:00:00.000Z' } }] } }));
  golden('result.message', resultPage({ ok: true, siteName: 'Fjordlys', settings, message: 'Egen <melding>', order: ORDER }));
  golden('result.failed', resultPage({ ok: false, siteName: 'Fjordlys', settings }));
  golden('result.failed-message', resultPage({ ok: false, siteName: 'Fjordlys', settings, message: 'Kortet <ble> avvist' }));
  golden('result.pending', resultPage({ ok: false, pending: true, siteName: 'Fjordlys', settings }));
  golden('result.no-settings', resultPage({ ok: false, siteName: '' }));
  golden('message.ok', messagePage({ title: 'Sjekk <e-posten>', text: 'Tekst & mer', siteName: 'Fjordlys', settings, html: '<p>ekstra</p>' }));
  golden('message.error', messagePage({ title: 'Feil', text: 'Noe gikk galt', siteName: 'Fjordlys', settings, ok: false }));
  golden('message.no-text', messagePage({ title: 'Tittel', text: '', siteName: '', settings: null }));
  golden('layout.plain', layout({ title: 'Tittel', body: '<p>x</p>', siteName: '', cartCount: 0 }));
  golden('layout.full', layout({ title: 'Tittel <1>', body: '<p>x</p>', siteName: 'Fjordlys & co', accent: '#123456', cartCount: 4, head: '<meta name="x" content="y">' }));
});

/** Ids, codes, ports and refs differ per run; every other byte is compared. */
function stable(html, { origin = '', ids = {} } = {}) {
  let out = String(html);
  if (origin) out = out.split(origin).join('http://site.test');
  for (const [id, name] of Object.entries(ids)) out = out.split(id).join(name);
  return out;
}

test('version 1 storefront over HTTP: product, cart, account, withdrawal form and result pages are unchanged', async () => {
  await withShop(async ({ base, origin, admin }) => {
    await shopSettings(base, admin, {
      seller: SELLER,
      shipping: { zones: [{ name: 'Norden', countries: ['NO', 'SE'], methods: [{ id: 'post', type: 'flat', name: 'Postpakke', price: 99, estimateMinDays: 2, estimateMaxDays: 4 }, { id: 'hent', type: 'pickup', name: 'Henting', pickupAddress: 'Testveien 1, 0000 Testby' }] }] },
      checkout: { termsUrl: '/salgsbetingelser' },
    });
    const lamp = await createProduct(base, admin, { name: 'Bordlampe', price: 499, stockQty: 5, description: 'Messing og glass.', extraOptions: [{ name: 'Gaveinnpakning', price: '39' }] });
    const shirt = await createProduct(base, admin, {
      name: 'Skjorte',
      price: 600,
      options: [{ name: 'Størrelse', values: ['M', 'L'] }],
      variants: [{ id: 'm', optionValues: { Størrelse: 'M' }, stockQty: 3 }, { id: 'l', optionValues: { Størrelse: 'L' }, stockQty: 0 }],
    });
    const ids = { [lamp.id]: 'PRODUCT_LAMP', [shirt.id]: 'PRODUCT_SHIRT' };
    const discount = await api(base, admin, 'POST', '/shop/admin/discounts', { method: 'code', code: 'VAR10', title: 'Vårsalg', type: 'percent', value: 10 });
    assert.equal(discount.status, 201, JSON.stringify(discount.data));
    const card = await api(base, admin, 'POST', '/shop/admin/giftcards', { amount: 5000 });
    assert.equal(card.status, 201, JSON.stringify(card.data));
    ids[card.data.code] = 'GIFTCARD_CODE';
    ids[card.data.last4] = 'LST4';

    const v = browser(base);
    const page = await v.get(`/shop/product/${shirt.id}`);
    assert.equal(page.status, 200);
    golden('http.product', stable(page.text, { origin, ids }));
    const missing = await v.get('/shop/product/nope');
    assert.equal(missing.status, 404);
    golden('http.product-missing', stable(missing.text, { origin, ids }));

    const empty = await v.get('/cart');
    golden('http.cart-empty', stable(empty.text, { origin, ids }));
    assert.equal((await v.post('/cart/add', { product: lamp.id, quantity: '2', extras: 'Gaveinnpakning' })).status, 303);
    assert.equal((await v.post('/cart/add', { product: shirt.id, variant: 'm', quantity: '1' })).status, 303);
    const soldOut = await v.post('/cart/add', { product: shirt.id, variant: 'l', quantity: '1' });
    assert.equal(soldOut.status, 400);
    golden('http.add-sold-out', stable(soldOut.text, { origin, ids }));
    assert.equal((await v.post('/cart/code', { code: 'VAR10' })).status, 303);
    const badCode = await v.post('/cart/code', { code: 'FINNESIKKE' });
    golden('http.cart-bad-code', stable(badCode.text, { origin, ids }));
    assert.equal((await v.post('/cart/options', { country: 'NO', method: 'post' })).status, 303);
    const cart = await v.get('/cart');
    assert.equal(cart.status, 200);
    golden('http.cart', stable(cart.text, { origin, ids }));
    const noTerms = await v.post('/checkout', { provider: 'stripe', email: 'kunde@example.com' });
    assert.equal(noTerms.status, 400);
    golden('http.checkout-no-terms', stable(noTerms.text, { origin, ids }));

    assert.equal((await v.post('/cart/giftcard', { code: card.data.code })).status, 303);
    assert.equal((await v.post('/cart/options', { method: 'hent' })).status, 303);
    const covered = await v.get('/cart');
    golden('http.cart-giftcard', stable(covered.text, { origin, ids }));
    const paid = await v.post('/checkout', { provider: 'giftcard', terms: '1', email: 'kunde@example.com', name: 'Kari Test' });
    assert.equal(paid.status, 303);
    const result = await v.get(paid.location.replace(/^\/api\/cms/, ''));
    assert.equal(result.status, 200);
    ids[new URL(paid.location, origin).searchParams.get('ref')] = 'CHECKOUT_REF';
    golden('http.result', stable(result.text, { origin, ids }));

    golden('http.account-login', stable((await v.get('/account')).text, { origin, ids }));
    golden('http.account-login-bad', stable((await v.post('/account/login', { email: 'nei' })).text, { origin, ids }));
    golden('http.account-verify', stable((await v.get('/account/verify?token=abc')).text, { origin, ids }));
    golden('http.angreskjema', stable((await v.get('/angreskjema?order=1001')).text, { origin, ids }));
  });
});
