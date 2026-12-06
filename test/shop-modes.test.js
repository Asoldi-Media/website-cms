// Shop modes, the notify-me form, and the booking page over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, browser, createProduct } from './_shop-harness.js';
import { storefrontSeed, withStorefrontSite } from './_storefront-site.js';
import { storefrontStrings } from '../server/i18n/index.js';

const copy = storefrontStrings('nb');

const contactPage = { id: 'contact', kind: 'contact', route: '/kontakt', title: 'Contact' };

test('closed and display modes refuse cart and checkout, and an unwired booking path stays closed', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Oak board', price: 100, stockQty: 4 });
    const v = browser(origin);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'closed' })).status, 200);
    const cart = await v.postJson('/api/cms/cart/add', { product: product.id });
    assert.equal(cart.status, 409);
    assert.equal(cart.data.code, 'shop-closed');
    const checkout = await v.postJson('/api/cms/checkout', { email: 'buyer@example.no' });
    assert.equal(checkout.status, 409);
    assert.equal(checkout.data.code, 'shop-closed');
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'display' })).status, 200);
    const shown = await v.postJson('/api/cms/cart/add', { product: product.id });
    assert.equal(shown.status, 409);
    assert.equal(shown.data.code, 'shop-display');
    const booking = await v.get('/bestill-time');
    assert.equal(booking.status, 404);
    assert.equal(booking.text.includes(copy.booking.title), false);
  });
});

test('the notify form shows only when the waitlist is advertised and stores one row', async () => {
  const seed = storefrontSeed({ pages: [contactPage] });
  await withStorefrontSite(async ({ base, origin, admin, root }) => {
    const product = await createProduct(base, admin, { name: 'Oak board', price: 100, stockQty: 4 });
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'closed' })).status, 200);
    const v = browser(origin);
    const page = await v.get(`/produkter/${product.id}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /action="\/api\/cms\/email\/waitlist"/);
    assert.match(page.text, /enctype="application\/x-www-form-urlencoded"/);
    assert.match(page.text, /name="_gotcha"/);
    assert.ok(page.text.includes(copy.product.notifyConsent));
    assert.ok(page.text.includes(`name="consentText" value="${copy.product.notifyConsent}"`));
    assert.ok(page.text.includes(copy.product.comingSoon));
    assert.match(page.text, /href="\/kontakt"/);
    const sent = await v.post('/api/cms/email/waitlist', {
      productId: product.id,
      email: 'reader@example.no',
      consent: '1',
      consentText: copy.product.notifyConsent,
      _gotcha: '',
    }, { headers: { accept: 'text/html', referer: `${origin}/produkter/${product.id}` } });
    assert.equal(sent.status, 303);
    assert.match(sent.location, /waitlist=ok/);
    const thanks = await v.get(sent.location);
    assert.ok(thanks.text.includes(copy.product.notifyDone));
    const rows = JSON.parse(readFileSync(join(root, 'cms', 'waitlist.json'), 'utf8')).entries;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].email, 'reader@example.no');
    assert.equal(rows[0].productId, product.id);
    const features = await api(base, admin, 'GET', '/features');
    assert.equal((await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'shop.preorder': false } })).status, 200);
    const hidden = await v.get(`/produkter/${product.id}`);
    assert.equal(hidden.text.includes('/api/cms/email/waitlist'), false);
    assert.match(hidden.text, /href="\/kontakt"/);
    assert.ok(hidden.text.includes(copy.product.comingSoon));
  }, { seed });
});

test('the booking page lists only public booking products and follows the shop mode', async () => {
  const seed = storefrontSeed({ routes: { booking: '/bestill-time' }, pages: [contactPage] });
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const v = browser(origin);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'sell' })).status, 200);
    const empty = await v.get('/bestill-time');
    assert.equal(empty.status, 200);
    assert.ok(empty.text.includes(copy.booking.empty));
    await createProduct(base, admin, { name: 'Oak table', price: 100, stockQty: 2, kind: 'physical' });
    await createProduct(base, admin, { name: 'Oak file', price: 100, kind: 'digital' });
    await createProduct(base, admin, { name: 'Oak consult', price: 100, kind: 'service' });
    const hour = await createProduct(base, admin, {
      name: 'Oak hour', price: 450, kind: 'booking', subtitle: 'A quiet hour', booking: { durationMinutes: 60 },
    });
    await createProduct(base, admin, { name: 'Oak draft', price: 450, kind: 'booking', status: 'draft', booking: { durationMinutes: 30 } });
    const page = await v.get('/bestill-time');
    assert.equal(page.status, 200);
    assert.match(page.text, /data-cms-page-kind="booking"/);
    assert.ok(page.text.includes('Oak hour'));
    assert.ok(page.text.includes('A quiet hour'));
    assert.ok(page.text.includes('450 kr'));
    assert.match(page.text, new RegExp(`href="/produkter/${hour.id}"`));
    for (const name of ['Oak table', 'Oak file', 'Oak consult', 'Oak draft']) assert.equal(page.text.includes(name), false);
    const product = await v.get(`/produkter/${hour.id}`);
    assert.equal(product.status, 200);
    assert.match(product.text, /type="date"|name="date"/);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'closed' })).status, 200);
    const closed = await v.get('/bestill-time');
    assert.ok(closed.text.includes(copy.product.comingSoon));
    assert.match(closed.text, /href="\/kontakt"/);
    assert.equal(closed.text.includes('Oak hour'), false);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'display' })).status, 200);
    const display = await v.get('/bestill-time');
    assert.match(display.text, /href="\/kontakt"/);
    assert.equal(display.text.includes(copy.product.comingSoon), false);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'none' })).status, 200);
    const none = await v.get('/bestill-time');
    assert.equal(none.status, 404);
    assert.match(none.text, /data-cms-page-kind="404"/);
  }, { seed });
});
