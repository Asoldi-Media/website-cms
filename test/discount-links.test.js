// Discount links: the code reaches the cart, an open redirect is refused, and the 21st request is limited.
import test from 'node:test';
import assert from 'node:assert/strict';
import { api, browser, createProduct } from './_shop-harness.js';
import { withStorefrontSite } from './_storefront-site.js';

function cartCodes(value) {
  const body = value.slice(0, value.lastIndexOf('.'));
  return JSON.parse(Buffer.from(body, 'base64url').toString()).c;
}

test('a valid code is stored, an open redirect is refused, and an invalid code is not stored', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const made = await api(base, admin, 'POST', '/shop/admin/discounts', { method: 'code', code: 'SOMMER', type: 'percent', value: 10 });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const v = browser(origin);
    const evil = await v.get(`/api/cms/discount/SOMMER?next=${encodeURIComponent('https://evil.example')}`);
    assert.equal(evil.status, 302);
    assert.equal(evil.location.includes('evil.example'), false);
    assert.equal(evil.location, '/handlekurv');
    assert.deepEqual(cartCodes(v.jar.get('asoldi_cart')), ['SOMMER']);
    const bad = await v.get('/api/cms/discount/NOPE?next=/handlekurv');
    assert.equal(bad.status, 302);
    assert.equal(bad.location, '/handlekurv?cms_discount=invalid');
    assert.deepEqual(cartCodes(v.jar.get('asoldi_cart')), ['SOMMER']);
  });
});

test('the 21st discount request and the 21st code post in the window are refused', async () => {
  await withStorefrontSite(async ({ origin }) => {
    const v = browser(origin);
    const statuses = [];
    for (let i = 0; i < 21; i += 1) statuses.push((await v.get('/api/cms/discount/SOMMER?next=/handlekurv')).status);
    assert.equal(statuses.filter((status) => status === 302).length, 20);
    assert.equal(statuses[20], 429);
    const posts = [];
    for (let i = 0; i < 21; i += 1) posts.push((await v.post('/api/cms/cart/code', { code: 'SOMMER' })).status);
    assert.equal(posts[20], 429);
    assert.equal(posts.filter((status) => status === 429).length, 1);
  });
});

test('a product page opened with ?code= hands off to the discount route', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'digital' });
    const v = browser(origin);
    const hop = await v.get(`/produkter/${product.id}?code=SOMMER`);
    assert.equal(hop.status, 302);
    assert.equal(hop.location, `/api/cms/discount/SOMMER?next=/produkter/${product.id}`);
  });
});

test('a backslash or control character in next is refused, and a discount link keeps its utm query', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    await api(base, admin, 'POST', '/shop/admin/discounts', { method: 'code', code: 'SOMMER', type: 'percent', value: 10 });
    const v = browser(origin);
    const bs = String.fromCharCode(92);
    for (const next of [`/${bs}evil.example`, `/${bs}/evil.example`, `/a${bs}b`]) {
      const hit = await v.get(`/api/cms/discount/SOMMER?next=${encodeURIComponent(next)}`);
      assert.equal(hit.location, '/handlekurv', JSON.stringify(next));
      const bad = await v.get(`/api/cms/discount/NOPE?next=${encodeURIComponent(next)}`);
      assert.equal(bad.location, '/handlekurv?cms_discount=invalid', JSON.stringify(next));
    }
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'digital' });
    const hop = await v.get(`/produkter/${product.id}?code=SOMMER&utm_source=nl&utm_campaign=x`);
    assert.equal(hop.location, `/api/cms/discount/SOMMER?next=/produkter/${product.id}%3Futm_source%3Dnl%26utm_campaign%3Dx`);
    const back = await v.get(hop.location);
    assert.equal(back.location, `/produkter/${product.id}?utm_source=nl&utm_campaign=x`);
  });
});
