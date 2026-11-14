// UTM touch is stored for 30 days only after analytics consent, then copied onto the order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberTouch } from '../server/attribution.js';
import { api, browser, createProduct, payStripe } from './_shop-harness.js';
import { withStorefrontSite } from './_storefront-site.js';

function cookieJar(header) {
  const pair = header.split(';')[0];
  const i = pair.indexOf('=');
  return { name: pair.slice(0, i), value: pair.slice(i + 1) };
}

test('rememberTouch writes nothing without analytics consent and keeps the first touch', () => {
  const res = { cookies: [], append(_name, value) { this.cookies.push(value); } };
  assert.equal(rememberTouch(res, { headers: { cookie: '' } }, { utm_source: 'newsletter' }), null);
  assert.deepEqual(res.cookies, []);
  const consent = encodeURIComponent(JSON.stringify({ v: 1, analytics: true, marketing: false, embeds: [] }));
  const granted = { headers: { cookie: `cms_consent=${consent}` } };
  const first = rememberTouch(res, granted, { utm_source: 'newsletter', utm_medium: 'email', landing: '/start' });
  assert.equal(first.first.utm_source, 'newsletter');
  assert.match(res.cookies[0], /^cms_attr=/);
  assert.match(res.cookies[0], /Max-Age=2592000/);
  const stored = cookieJar(res.cookies[0]);
  const again = { cookies: [], append(_name, value) { this.cookies.push(value); } };
  const second = rememberTouch(again, { headers: { cookie: `cms_consent=${consent}; ${stored.name}=${stored.value}` } }, { utm_source: 'ads', gclid: 'click-1' });
  assert.equal(second.first.utm_source, 'newsletter');
  assert.equal(second.last.utm_source, 'ads');
  assert.equal(second.last.gclid, 'click-1');
  assert.equal(second.first.gclid, undefined);
});

test('the order copies the touch only when analytics consent stored it', async () => {
  await withStorefrontSite(async ({ base, origin, hub, admin }) => {
    const product = await createProduct(base, admin, { name: 'Notat', price: 100, kind: 'digital' });
    const yes = browser(origin);
    const consent = await yes.postJson('/api/cms/consent', { analytics: true, marketing: false, version: 1 });
    assert.equal(consent.status, 200);
    const touch = await yes.postJson('/api/cms/attribution', { utm_source: 'newsletter', utm_medium: 'email', landing: '/start', referrer: 'https://news.example/story' });
    assert.equal(touch.status, 204);
    assert.ok(touch.headers.getSetCookie().some((row) => row.startsWith('cms_attr=') && row.includes('Max-Age=2592000')));
    await yes.postJson('/api/cms/attribution', { utm_source: 'ads', gclid: 'click-1' });
    const stored = JSON.parse(decodeURIComponent(yes.jar.get('cms_attr')));
    assert.equal(stored.first.utm_source, 'newsletter');
    assert.equal(stored.last.utm_source, 'ads');
    await yes.post('/api/cms/cart/add', { product: product.id });
    const paid = await yes.post('/api/cms/checkout', { provider: 'stripe', terms: '1', email: 'buyer@example.com' });
    assert.equal(paid.status, 303, paid.text.slice(0, 300));
    const paidBack = await payStripe(hub, yes, paid.location.split('/').pop());
    assert.equal(paidBack.status, 302);
    assert.equal((await yes.get(paidBack.location)).status, 200);

    const no = browser(origin);
    const skipped = await no.postJson('/api/cms/attribution', { utm_source: 'newsletter' });
    assert.equal(skipped.status, 204);
    assert.equal(no.jar.get('cms_attr'), undefined);
    await no.post('/api/cms/cart/add', { product: product.id });
    const plain = await no.post('/api/cms/checkout', { provider: 'stripe', terms: '1', email: 'plain@example.com' });
    assert.equal(plain.status, 303, plain.text.slice(0, 300));
    const plainBack = await payStripe(hub, no, plain.location.split('/').pop());
    assert.equal(plainBack.status, 302);
    assert.equal((await no.get(plainBack.location)).status, 200);

    const orders = await api(base, admin, 'GET', '/orders');
    assert.equal(orders.status, 200);
    const touched = orders.data.filter((order) => order.touch);
    const untouched = orders.data.filter((order) => !order.touch);
    assert.equal(touched.length, 1);
    assert.equal(untouched.length, 1);
    assert.equal(touched[0].touch.first.utm_source, 'newsletter');
    assert.equal(touched[0].touch.last.utm_source, 'ads');
    assert.equal(touched[0].touch.last.gclid, 'click-1');
  });
});

test('a new campaign visit replaces the last touch whole, a plain page view keeps it, and withdrawal expires the cookie', async () => {
  const consent = encodeURIComponent(JSON.stringify({ v: 1, analytics: true, marketing: false, embeds: [] }));
  const send = (cookies, headers, body) => {
    const res = { cookies: [], append(_n, v) { this.cookies.push(v); } };
    const req = { headers: { host: 'shop.example', cookie: [`cms_consent=${consent}`, ...cookies].join('; '), ...headers } };
    return { res, out: rememberTouch(res, req, body) };
  };
  const a = send([], {}, { utm_source: 'a', utm_campaign: 'camp' });
  const stored = cookieJar(a.res.cookies[0]);
  const b = send([`${stored.name}=${stored.value}`], {}, { utm_source: 'b' });
  assert.deepEqual(b.out.last, { utm_source: 'b' });
  assert.equal(b.out.first.utm_campaign, 'camp');
  const inner = send([`${stored.name}=${stored.value}`], {}, { landing: '/x', referrer: 'https://shop.example/y' });
  assert.deepEqual(inner.res.cookies, []);
  assert.equal(inner.out.last.utm_source, 'a');
  const huge = Object.fromEntries(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid', 'landing', 'referrer'].map((k) => [k, 'æ'.repeat(300)]));
  const big = send([], {}, huge);
  assert.ok(big.out && big.res.cookies.length === 1);

  await withStorefrontSite(async ({ origin }) => {
    const v = browser(origin);
    await v.postJson('/api/cms/consent', { analytics: true, marketing: false, version: 1 });
    await v.postJson('/api/cms/attribution', { utm_source: 'a' });
    assert.ok(v.jar.get('cms_attr'));
    await v.postJson('/api/cms/consent', { analytics: false, marketing: false, version: 1 });
    assert.equal(v.jar.get('cms_attr'), undefined);
  });
});
