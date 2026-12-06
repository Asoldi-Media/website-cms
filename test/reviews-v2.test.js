import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, browser, createProduct, payStripe, withShop } from './_shop-harness.js';
import { importJsx } from './_jsx.js';
import { hashToken } from '../server/shop/index.js';
import { registerReferenceHook, registerVerifier } from '../server/reviews.js';
import { fillReviewSlots } from '../server/view-models/reviews.js';

const PLACE = 'ChIJtestplace01';
const GOOGLE = `https://search.google.com/local/reviews?placeid=${PLACE}`;
const SECRET = 'review-cookie-secret';
const CHECK_COOKIE = 'rv_check';

function signCookie(email) {
  const body = Buffer.from(JSON.stringify({ email })).toString('base64url');
  const sig = createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function cookieVerifier(_review, req) {
  const raw = String(req.headers?.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CHECK_COOKIE}=`));
  if (!raw) return null;
  const value = raw.slice(CHECK_COOKIE.length + 1);
  const cut = value.lastIndexOf('.');
  if (cut <= 0) return null;
  const body = value.slice(0, cut);
  const sig = value.slice(cut + 1);
  const expected = createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig.length !== expected.length || sig !== expected) return null;
  return { verified: true, verifiedBy: 'cookie' };
}

async function buy(base, hub, productId, email = 'ola@example.com') {
  const visitor = browser(base);
  assert.equal((await visitor.post('/cart/add', { product: productId })).status, 303);
  const start = await visitor.post('/checkout', { provider: 'stripe', terms: '1', email });
  assert.equal(start.status, 303, start.text.slice(0, 400));
  const id = start.location.split('/').pop();
  hub.sessions.get(id).customerEmail = email;
  assert.equal((await payStripe(hub, visitor, id)).status, 200);
}

function plantPlace(root) {
  writeFileSync(join(root, 'cms', 'site-settings.json'), JSON.stringify({ sections: { reviews: { googlePlaceId: PLACE } } }));
}

test('review slots clone each item and leave a page without them unchanged', () => {
  const plain = '<p data-cms-slot="product.name">X</p>';
  assert.equal(fillReviewSlots(plain, { items: [{ author: 'A', rating: 1, text: 't', date: '2026-01-01' }] }), plain);
  const html = [
    '<section>',
    '<p data-cms-slot="reviews.aggregate.onsite">0</p>',
    '<a data-cms-slot="reviews.policy" href="/old">old</a>',
    '<article data-cms-slot="reviews.item">',
    '<span data-cms-slot="reviews.item.stars" aria-label="old">old</span>',
    '<span data-cms-slot="reviews.item.author">old</span>',
    '<p data-cms-slot="reviews.item.text">old</p>',
    '<time data-cms-slot="reviews.item.date">old</time>',
    '<p data-cms-slot="reviews.item.reply">old</p>',
    '<span data-cms-slot="reviews.item.verified">old</span>',
    '</article>',
    '</section>',
  ].join('');
  const filled = fillReviewSlots(html, {
    items: [
      { author: 'Kari N.', rating: 4, text: 'Bra', date: '2026-02-01', reply: 'Takk', verified: true },
      { author: 'Per P.', rating: 1, text: 'Dårlig', date: '2026-02-02', reply: '', verified: false },
    ],
    aggregate: { onsite: { average: 2.5, count: 2, verifiedShare: 0.5 }, google: { average: null, count: 0, url: '', live: false } },
    policy: { url: '/personvern#omtaler', text: 'Slik verifiserer vi omtaler' },
  });
  assert.equal(filled.split('data-cms-slot="reviews.item"').length - 1, 2);
  assert.match(filled, /aria-label="4 av 5 stjerner"/);
  assert.match(filled, /Verifisert kjøp/);
  assert.match(filled, /hidden/);
  assert.match(filled, /href="\/personvern#omtaler"/);
  assert.match(filled, /Kari N\./);
  assert.match(filled, /Per P\./);
  assert.equal((filled.match(/Verifisert kjøp/g) || []).length, 1);
});

test('the reference button stays disabled until the writer allowed it', async () => {
  const { h, renderToStaticMarkup, ReferenceButton, featureReferenceDisabled } = await importJsx(`
    export { ReferenceButton, featureReferenceDisabled } from './client/panels/reviews/ReviewsPage.jsx';
    export { createElement as h } from 'react';
    export { renderToStaticMarkup } from 'react-dom/server.node';
  `);
  assert.equal(featureReferenceDisabled({ publishAsReference: false }), true);
  assert.equal(featureReferenceDisabled({ publishAsReference: true, status: 'approved' }), false);
  const off = renderToStaticMarkup(h(ReferenceButton, { review: { publishAsReference: false }, label: 'Fremhev som referanse' }));
  const on = renderToStaticMarkup(h(ReferenceButton, { review: { publishAsReference: true, status: 'approved' }, label: 'Fremhev som referanse' }));
  assert.match(off, /disabled/);
  assert.equal(off.includes('data-feature-reference="off"'), true);
  assert.equal(on.includes('disabled'), false);
});

test('public list, honest average, emails, business scope, reject reason and the old form', async () => {
  await withShop(async ({ base, admin, root }) => {
    plantPlace(root);
    const bag = await createProduct(base, admin, { name: 'Veske', price: 100, reviewsEnabled: true });
    const quiet = await createProduct(base, admin, { name: 'Stille', price: 10, reviewsEnabled: true });
    const visitor = browser(base);
    const post = (body) => visitor.postJson('/reviews', body);
    const high = await post({ product: bag.id, rating: 5, name: 'Kari N.', email: 'kari@example.com', text: 'Veldig bra', publishAsReference: true });
    const low = await post({ product: bag.id, rating: 1, name: 'Per P.', email: 'per@example.com', text: 'Ikke bra' });
    assert.equal(high.status, 201);
    assert.equal(low.status, 201);
    assert.equal(high.data.ok, true);
    assert.equal(high.data.googleReviewUrl, GOOGLE);
    assert.equal(low.data.googleReviewUrl, GOOGLE);
    const business = await post({ scope: 'business', rating: 4, name: 'Butikken', email: 'shop@example.com', text: 'Hyggelig sted' });
    assert.equal(business.status, 201, JSON.stringify(business.data));
    const honey = await post({ scope: 'business', rating: 5, name: 'Bot', email: 'bot@example.com', text: 'kjøp', website: 'https://spam.test' });
    assert.equal(honey.status, 400);

    const legacy = await visitor.post('/reviews', { product: bag.id, rating: '3', name: 'Old', email: 'old@example.com', text: 'Som før' });
    assert.equal(legacy.status, 201);

    let rows = (await api(base, admin, 'GET', '/shop/admin/reviews')).data;
    assert.equal(rows.find((row) => row.email === 'shop@example.com').scope, 'business');
    assert.equal(rows.find((row) => row.email === 'shop@example.com').productId, '');
    assert.equal(rows.find((row) => row.name === 'Old').status, 'pending');
    assert.equal(rows.find((row) => row.email === 'kari@example.com').publishAsReference, true);
    const pendingId = rows.find((row) => row.email === 'per@example.com').id;
    const refused = await api(base, admin, 'PUT', `/shop/admin/reviews/${pendingId}`, { status: 'rejected' });
    assert.equal(refused.status, 400);
    const other = await api(base, admin, 'PUT', `/shop/admin/reviews/${pendingId}`, { status: 'rejected', rejectReason: 'because' });
    assert.equal(other.status, 400);
    rows = (await api(base, admin, 'GET', '/shop/admin/reviews')).data;
    assert.equal(rows.find((row) => row.id === pendingId).status, 'pending');

    const kari = rows.find((row) => row.email === 'kari@example.com');
    const noFeature = rows.find((row) => row.email === 'per@example.com');
    assert.equal((await api(base, admin, 'PUT', `/shop/admin/reviews/${noFeature.id}`, { featured: true })).status, 400);
    const seen = [];
    const off = registerReferenceHook((payload) => seen.push(payload));
    try {
      assert.equal((await api(base, admin, 'PUT', `/shop/admin/reviews/${kari.id}`, { status: 'approved', featured: true })).status, 200);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].evidence.reviewId, kari.id);
      assert.equal(seen[0].evidence.type, 'review');
    } finally {
      off();
    }
    const again = await api(base, admin, 'PUT', `/shop/admin/reviews/${kari.id}`, { status: 'approved', featured: true });
    assert.equal(again.status, 200);
    assert.equal(again.data.history.length, 1);

    for (const row of rows) {
      if (row.email === 'kari@example.com' || row.email === 'per@example.com' || row.email === 'shop@example.com') {
        await api(base, admin, 'PUT', `/shop/admin/reviews/${row.id}`, { status: 'approved' });
      }
    }
    const listed = await visitor.get(`/reviews?scope=product&product=${bag.id}`);
    assert.equal(listed.status, 200);
    assert.equal(listed.data.aggregate.onsite.count, 2);
    assert.equal(listed.data.aggregate.onsite.average, 3);
    assert.ok(listed.data.items.some((item) => item.rating === 1));
    assert.ok(listed.data.items.some((item) => item.rating === 5));
    const page = await visitor.get(`/reviews?scope=product&product=${bag.id}&limit=1`);
    assert.equal(page.data.items.length, 1);
    assert.equal(page.data.aggregate.onsite.count, 2);
    assert.equal(page.data.aggregate.google.live, false);
    assert.equal(page.data.aggregate.google.url, GOOGLE);
    assert.equal(page.data.policy.url, '/personvern#omtaler');

    const emails = ['kari@example.com', 'per@example.com', 'shop@example.com', 'old@example.com'];
    const publicText = JSON.stringify(listed.data);
    assert.ok(listed.data.aggregate.onsite.count > 0);
    for (const email of emails) assert.equal(publicText.split(email).length - 1, 0, email);
    for (const item of listed.data.items) assert.equal(item.email, undefined);
    const adminText = JSON.stringify((await api(base, admin, 'GET', '/shop/admin/reviews')).data);
    for (const email of emails) assert.equal(adminText.split(email).length - 1, 1, email);

    const product = await visitor.get(`/products/${bag.id}`);
    assert.equal(product.data.aggregateRating.reviewCount, 2);
    assert.equal(product.data.aggregateRating.ratingValue, 3);
    assert.equal(product.data.rating.count, 2);
    assert.ok(Array.isArray(product.data.reviews));
    assert.equal(JSON.stringify(product.data.reviews).includes('kari@example.com'), false);
    const onlyBusiness = await visitor.get(`/products/${quiet.id}`);
    assert.equal(Object.prototype.hasOwnProperty.call(onlyBusiness.data, 'aggregateRating'), false);
  });
});

test('a registered cookie check accepts its own signature and an account that bought the product', async () => {
  const remove = registerVerifier(cookieVerifier);
  try {
    await withShop(async ({ base, admin, root, hub }) => {
      const bag = await createProduct(base, admin, { name: 'Veske', price: 100, reviewsEnabled: true });
      await buy(base, hub, bag.id, 'ola@example.com');
      const visitor = browser(base);
      const good = signCookie('ola@example.com');
      const bad = `${good.slice(0, -1)}${good.endsWith('a') ? 'b' : 'a'}`;
      const checked = await visitor.postJson('/reviews', {
        product: bag.id, rating: 5, name: 'Ola', email: 'ola@example.com', text: 'Kjøpt',
      }, { headers: { Cookie: `${CHECK_COOKIE}=${good}` } });
      assert.equal(checked.status, 201, JSON.stringify(checked.data));
      const tampered = await visitor.postJson('/reviews', {
        product: bag.id, rating: 4, name: 'Ukjent', email: 'ukjent@example.com', text: 'Ikke sjekket',
      }, { headers: { Cookie: `${CHECK_COOKIE}=${bad}` } });
      assert.equal(tampered.status, 201);
      writeFileSync(join(root, 'cms', 'shop', 'sessions.json'), JSON.stringify([{
        id: 'ses_test',
        email: 'ola@example.com',
        tokenHash: hashToken('account-token-test'),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        createdAt: new Date().toISOString(),
      }]));
      const account = await visitor.postJson('/reviews', {
        product: bag.id, rating: 5, name: 'Ola igjen', email: 'other@example.com', text: 'Innlogget',
      }, { headers: { Cookie: 'asoldi_account=account-token-test' } });
      assert.equal(account.status, 201, JSON.stringify(account.data));
      const rows = (await api(base, admin, 'GET', '/shop/admin/reviews')).data;
      const byCookie = rows.find((row) => row.name === 'Ola');
      const byTamper = rows.find((row) => row.name === 'Ukjent');
      const byAccount = rows.find((row) => row.name === 'Ola igjen');
      assert.equal(byCookie.verified, true);
      assert.equal(byCookie.verifiedBy, 'cookie');
      assert.equal(byCookie.via, 'request');
      assert.equal(byTamper.verified, false);
      assert.equal(byTamper.verifiedBy, 'none');
      assert.equal(byAccount.verified, true);
      assert.equal(byAccount.verifiedBy, 'account');
      assert.equal(byAccount.via, 'onsite');
    });
  } finally {
    remove();
  }
});

test('a store with only a business review has no product aggregate', async () => {
  await withShop(async ({ base, admin }) => {
    const bag = await createProduct(base, admin, { name: 'Veske', price: 100, reviewsEnabled: true });
    const visitor = browser(base);
    const sent = await visitor.postJson('/reviews', { rating: 2, name: 'Kari', email: 'kari@example.com', text: 'Bare butikken' });
    assert.equal(sent.status, 201);
    const row = (await api(base, admin, 'GET', '/shop/admin/reviews')).data[0];
    assert.equal(row.scope, 'business');
    assert.equal((await api(base, admin, 'PUT', `/shop/admin/reviews/${row.id}`, { status: 'approved' })).status, 200);
    const product = await visitor.get(`/products/${bag.id}`);
    assert.equal(Object.prototype.hasOwnProperty.call(product.data, 'aggregateRating'), false);
    assert.equal(product.data.rating, null);
    const list = await visitor.get('/reviews?scope=business');
    assert.equal(list.data.items.length, 1);
    assert.equal(list.data.items[0].rating, 2);
    assert.equal(list.data.aggregate.onsite.average, 2);
    assert.equal(list.data.aggregate.onsite.count, 1);
  });
});
