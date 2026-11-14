// Version 2 storefront over HTTP: the site shell, headers, the two-step cart,
// Stripe's return address, the confirmation cookie, and a version 1 site left as it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, browser, createProduct } from './_shop-harness.js';
import { SHELL_FOOTER, SHELL_HEADER, storefrontSeed, withStorefrontSite } from './_storefront-site.js';
import { startSite } from '../server/site.js';
import { storefrontStrings } from '../server/i18n/index.js';

const regions = (html) => (html.match(/data-cms-region="main"/g) || []).length;

test('the cart and checkout render in the site shell and the add-to-cart post returns to the cart', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'digital' });
    const v = browser(origin);
    const added = await v.post('/api/cms/cart/add', { product: product.id });
    assert.equal(added.status, 303);
    assert.equal(added.location, '/handlekurv');
    const cart = await v.get('/handlekurv');
    assert.equal(cart.status, 200);
    assert.ok(cart.text.includes(SHELL_HEADER));
    assert.ok(cart.text.includes(SHELL_FOOTER));
    assert.equal(regions(cart.text), 1);
    assert.match(cart.text, /data-cms-page-kind="cart"/);
    assert.match(cart.text, /Til kassen/);
    assert.equal(cart.text.includes('<form method="post" action="/api/cms/checkout">'), false);
    assert.equal(cart.headers.get('etag'), null);
    assert.equal(cart.headers.get('cache-control'), 'no-store');
    assert.equal(cart.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(cart.headers.get('x-robots-tag'), 'noindex, follow');
    const checkout = await v.get('/kasse');
    assert.equal(checkout.status, 200);
    assert.match(checkout.text, /data-cms-page-kind="checkout"/);
    const emailAt = checkout.text.indexOf('name="email"');
    for (const hit of checkout.text.matchAll(/name="provider"/g)) assert.ok(emailAt >= 0 && emailAt < hit.index);
    const head = await fetch(`${origin}/handlekurv`, { method: 'HEAD' });
    assert.equal(head.status, cart.status);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('cache-control'), 'no-store');
    const account = await v.get('/min-side');
    assert.equal(account.headers.get('cache-control'), 'no-store');
    assert.equal(account.headers.get('referrer-policy'), 'no-referrer');
    const legacyAccount = await v.get('/api/cms/account');
    assert.equal(legacyAccount.headers.get('cache-control'), 'no-store');
    assert.equal(legacyAccount.headers.get('etag'), null);
  });
});

test('Stripe returns to the confirmation route and the cookie shows the paid order', async () => {
  await withStorefrontSite(async ({ base, origin, hub, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'digital' });
    const v = browser(origin);
    assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).status, 303);
    const start = await v.post('/api/cms/checkout', { provider: 'stripe', terms: '1', email: 'kjoper@example.com' });
    assert.equal(start.status, 303, start.text.slice(0, 400));
    const id = start.location.split('/').pop();
    const session = hub.sessions.get(id);
    assert.equal(session.locale, 'nb');
    assert.match(session.successUrl, new RegExp(`^${origin}/kasse/bekreftelse\\?ref=chk_[0-9a-f]{24}&provider=stripe$`));
    session.paid = true;
    session.status = 'complete';
    const back = new URL(session.successUrl);
    const hop = await v.get(`${back.pathname}${back.search}&session_id=${id}`);
    assert.equal(hop.status, 302);
    assert.equal(hop.location, '/kasse/bekreftelse');
    const set = hop.headers.getSetCookie().find((row) => row.startsWith('cms_order_ref='));
    assert.ok(set, hop.headers.getSetCookie().join(' | '));
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Lax/);
    assert.match(set, /Path=\/kasse\/bekreftelse/);
    assert.match(set, /Max-Age=3600/);
    assert.equal(/Secure/.test(set), false);
    const page = await v.get('/kasse/bekreftelse');
    assert.equal(page.status, 200);
    assert.match(page.text, /Ordrenummer/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('etag'), null);
    const productPage = await v.get(`/produkter/${product.id}`);
    assert.equal(productPage.status, 200);
    assert.equal(productPage.headers.get('cache-control'), 'private, no-cache');
    assert.match(productPage.text, /data-cms-page-kind="product-page"/);
  });
});

test('a gift card order can be placed without JavaScript', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Notat', price: 100, kind: 'digital' });
    const card = await api(base, admin, 'POST', '/shop/admin/giftcards', { amount: 100 });
    assert.equal(card.status, 201, JSON.stringify(card.data));
    const v = browser(origin);
    const steps = [];
    const step = (name, res) => {
      steps.push([name, res.status]);
      return res;
    };
    const added = step('add', await v.post('/api/cms/cart/add', { product: product.id }));
    assert.equal(added.location, '/handlekurv');
    const cart = step('cart', await v.get(added.location));
    assert.match(cart.text, /Til kassen/);
    const covered = step('gift card', await v.post('/api/cms/cart/giftcard', { code: card.data.code }));
    assert.equal(covered.location, '/handlekurv');
    step('cart again', await v.get(covered.location));
    const checkout = step('checkout page', await v.get('/kasse'));
    assert.match(checkout.text, /name="provider" value="giftcard"/);
    const paid = step('checkout post', await v.post('/api/cms/checkout', { provider: 'giftcard', terms: '1', email: 'kjoper@example.com' }));
    assert.equal(paid.status, 303, paid.text.slice(0, 500));
    assert.match(paid.location, /^\/kasse\/bekreftelse\?ref=chk_[0-9a-f]{24}$/);
    const hop = step('return', await v.get(paid.location));
    assert.equal(hop.status, 302);
    assert.equal(hop.location, '/kasse/bekreftelse');
    const page = step('confirmation', await v.get(hop.location));
    assert.equal(page.status, 200);
    assert.match(page.text, /Ordrenummer/);
    for (const [name, status] of steps) assert.ok(status >= 200 && status < 400, `${name}: ${status}`);
    assert.equal(steps.length, 8);
  });
});

test('the confirmation route drops any query, keeps only a valid reference, and shows nothing without one', async () => {
  await withStorefrontSite(async ({ base, origin, hub, admin }) => {
    const v = browser(origin);
    const bad = await v.get('/kasse/bekreftelse?ref=nope');
    assert.equal(bad.status, 302);
    assert.equal(bad.location, '/kasse/bekreftelse');
    assert.equal(bad.headers.getSetCookie().some((row) => row.startsWith('cms_order_ref=')), false);
    const other = await v.get('/kasse/bekreftelse?utm_source=mail');
    assert.equal(other.status, 302);
    assert.equal(other.location, '/kasse/bekreftelse');
    const none = await v.get('/kasse/bekreftelse');
    assert.equal(none.status, 200);
    assert.match(none.text, /Ingen bestilling å vise/);
    assert.equal(none.headers.get('cache-control'), 'no-store');
    const madeUp = await fetch(`${origin}/kasse/bekreftelse`, { headers: { cookie: 'cms_order_ref=chk_zz.%3Cb%3E' } });
    assert.equal(madeUp.status, 200);
    assert.match(await madeUp.text(), /Ingen bestilling å vise/);
    const unknown = await fetch(`${origin}/kasse/bekreftelse`, { headers: { cookie: `cms_order_ref=chk_${'0'.repeat(24)}` } });
    assert.equal(unknown.status, 400);
    // A payment left on the provider's page: the cancel link goes back to the checkout step.
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'digital' });
    await v.post('/api/cms/cart/add', { product: product.id });
    const start = await v.post('/api/cms/checkout', { provider: 'stripe', terms: '1', email: 'kjoper@example.com' });
    assert.equal(start.status, 303);
    const ref = new URL(hub.sessions.get(start.location.split('/').pop()).cancelUrl).searchParams.get('ref');
    const cancel = await v.get(`/api/cms/checkout/cancel?ref=${ref}`);
    assert.equal(cancel.status, 303);
    assert.equal(cancel.location, '/kasse');
  });
});

test('renderPage can draw a page inside another shell file', async () => {
  await withStorefrontSite(async ({ origin, publicPath, cms }) => {
    writeFileSync(join(publicPath, 'kurv-mal.html'), '<!doctype html><html><head><title>Mal</title></head><body><header>OTHER_SHELL</header><main data-cms-region="main"></main></body></html>');
    const res = await fetch(`${origin}/other-cart`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('OTHER_SHELL'));
    assert.equal(html.includes(SHELL_HEADER), false);
    assert.match(html, /Handlekurven er tom/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    await assert.rejects(cms.storefront.renderPage({}, {}, 'blogPost'), /no storefront page/);
  }, {
    onApp: (app, router) => app.get('/other-cart', (req, res, next) => router.cms.storefront.renderPage(req, res, 'cart', { shellFile: 'kurv-mal.html' }).catch(next)),
  });
});

test('/min-side shows the account login inside the shell', async () => {
  await withStorefrontSite(async ({ origin }) => {
    const page = await browser(origin).get('/min-side');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(SHELL_HEADER));
    assert.ok(page.text.includes(SHELL_FOOTER));
    assert.match(page.text, /data-cms-page-kind="account"/);
    assert.match(page.text, /<form method="post" action="\/api\/cms\/account\/login">/);
    assert.match(page.text, /<input id="email" type="email" name="email"/);
  });
});

test('startSite serves the storefront routes of a version 2 seed and nothing new for version 1', async () => {
  for (const version of [2, 1]) {
    const root = mkdtempSync(join(tmpdir(), 'storefront-start-'));
    try {
      mkdirSync(join(root, 'public', '_cms'), { recursive: true });
      writeFileSync(join(root, 'public', '_cms', 'shell.html'), `<!doctype html><html><head><title>Shell</title></head><body><header>${SHELL_HEADER}</header><main data-cms-region="main"></main><footer>${SHELL_FOOTER}</footer></body></html>`);
      writeFileSync(join(root, 'cms.site.json'), JSON.stringify(version === 2 ? storefrontSeed() : { version: 1, site: { name: 'Example Shop', language: 'nb' } }));
      const { app } = startSite({ root, env: { CMS_HUB_URL: '', CMS_DATA_PATH: join(root, 'data') }, listen: false });
      const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/handlekurv`);
        const html = await res.text();
        if (version === 2) {
          assert.equal(res.status, 200);
          assert.ok(html.includes(SHELL_HEADER));
          assert.match(html, /data-cms-page-kind="cart"/);
        } else {
          assert.equal(res.status, 404);
        }
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('an English site uses the English cart and the English Stripe locale', async () => {
  await withStorefrontSite(async ({ base, origin, hub, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lamp', price: 100, stockQty: 5, kind: 'digital' });
    const v = browser(origin);
    assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).location, '/cart');
    const cart = await v.get('/cart');
    assert.match(cart.text, />Cart</);
    assert.match(cart.text, /Subtotal/);
    assert.match(cart.text, /Go to checkout/);
    for (const word of ['Handlekurv', 'Delsum', 'Til kassen', 'Oppdater frakt', 'Angrerett']) assert.equal(cart.text.includes(word), false, word);
    const start = await v.post('/api/cms/checkout', { provider: 'stripe', terms: '1', email: 'buyer@example.com' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const session = hub.sessions.get(start.location.split('/').pop());
    assert.equal(session.locale, 'en');
    assert.match(session.successUrl, /\/checkout\/confirmation\?ref=/);
    const parcel = await createProduct(base, admin, { name: 'Shelf', price: 300, stockQty: 5, kind: 'physical' });
    assert.equal((await v.post('/api/cms/cart/add', { product: parcel.id })).location, '/cart');
    const checkout = await v.get('/checkout');
    assert.equal(checkout.status, 200);
    const en = storefrontStrings('en');
    const nb = storefrontStrings('nb');
    for (const text of [`<h1>${en.checkout.title}</h1>`, en.legal.withdrawal, en.legal.termsCheckbox, en.cart.updateShipping, `${en.legal.buttonText}${en.checkout.payCard}`, en.legal.terms]) {
      assert.ok(checkout.text.includes(text), text);
    }
    for (const text of [`<h1>${nb.checkout.title}</h1>`, nb.legal.withdrawal, nb.legal.termsCheckbox, nb.cart.toCheckout, nb.legal.buttonText, nb.cart.updateShipping]) {
      assert.equal(checkout.text.includes(text), false, text);
    }
  }, { language: 'en' });
});

test('a version 1 site keeps the legacy cart and does not serve the new paths', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5 });
    const v = browser(origin);
    const added = await v.post('/api/cms/cart/add', { product: product.id });
    assert.equal(added.status, 303);
    assert.equal(added.location, '/api/cms/cart');
    const missing = await v.get('/handlekurv');
    assert.equal(missing.status, 404);
    const cart = await v.get('/api/cms/cart');
    assert.equal(cart.status, 200);
    assert.match(cart.text, /Handlekurv/);
    assert.equal(cart.text.includes(SHELL_HEADER), false);
    assert.equal(cart.headers.get('cache-control'), null);
  }, { version: 1 });
});

test('a bound cart route is left for the next handler', async () => {
  await withStorefrontSite(async ({ origin }) => {
    const v = browser(origin);
    const page = await v.get('/handlekurv');
    assert.equal(page.status, 200);
    assert.equal(page.text, 'NEXT');
    assert.equal(page.text.includes(SHELL_HEADER), false);
  }, {
    seed: storefrontSeed({ funnel: { cart: { mode: 'bind' } } }),
    onApp: (app) => app.get('/handlekurv', (_req, res) => res.type('html').send('NEXT')),
  });
});

test('closed, display and none shop modes change the product buy area', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'digital' });
    const v = browser(origin);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'closed' })).status, 200);
    let page = await v.get(`/produkter/${product.id}`);
    assert.match(page.text, /Kommer snart/);
    assert.match(page.text, /href="\/kontakt"/);
    assert.equal(page.text.includes('action="/api/cms/cart/add"'), false);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'display' })).status, 200);
    page = await v.get(`/produkter/${product.id}`);
    assert.equal(page.text.includes('Kommer snart'), false);
    assert.match(page.text, /href="\/kontakt"/);
    assert.equal(page.text.includes('action="/api/cms/cart/add"'), false);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'none' })).status, 200);
    page = await v.get(`/produkter/${product.id}`);
    assert.equal(page.text.includes('Kommer snart'), false);
    assert.equal(page.text.includes('href="/kontakt"'), false);
    assert.equal(page.text.includes('action="/api/cms/cart/add"'), false);
  }, { seed: storefrontSeed({ pages: [{ id: 'contact', kind: 'contact', route: '/kontakt', title: 'Contact' }] }) });
});

test('four or fewer variants are radios and a longer list is a select', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const few = await createProduct(base, admin, {
      name: 'Skjorte', price: 100, stockQty: 5,
      options: [{ name: 'Size', values: ['S', 'M'] }],
      variants: [{ id: 's', optionValues: { Size: 'S' }, stockQty: 2 }, { id: 'm', optionValues: { Size: 'M' }, stockQty: 2 }],
    });
    const many = await createProduct(base, admin, {
      name: 'Genser', price: 100, stockQty: 5,
      options: [{ name: 'Size', values: ['S', 'M', 'L', 'XL', 'XXL'] }],
      variants: ['S', 'M', 'L', 'XL', 'XXL'].map((size) => ({ id: size.toLowerCase(), optionValues: { Size: size }, stockQty: 2 })),
    });
    const v = browser(origin);
    const radios = await v.get(`/produkter/${few.id}`);
    assert.match(radios.text, /type="radio" name="variant"/);
    assert.equal(radios.text.includes('<select id="variant"'), false);
    const select = await v.get(`/produkter/${many.id}`);
    assert.match(select.text, /<select id="variant"/);
    assert.equal(select.text.includes('type="radio" name="variant"'), false);
  });
});

test('a cart opened with ?code=SOMMER redirects to the discount route and the code reaches the cart', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'digital' });
    const made = await api(base, admin, 'POST', '/shop/admin/discounts', { method: 'code', code: 'SOMMER', type: 'percent', value: 10 });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const v = browser(origin);
    const added = await v.post('/api/cms/cart/add', { product: product.id });
    assert.equal(added.status, 303);
    const hop = await v.get('/handlekurv?code=SOMMER');
    assert.equal(hop.status, 302);
    assert.equal(hop.location, '/api/cms/discount/SOMMER?next=/handlekurv');
    const applied = await v.get(hop.location);
    assert.equal(applied.status, 302);
    assert.equal(applied.location, '/handlekurv');
    const raw = v.jar.get('asoldi_cart');
    const body = raw.slice(0, raw.lastIndexOf('.'));
    const cart = JSON.parse(Buffer.from(body, 'base64url').toString());
    assert.deepEqual(cart.c, ['SOMMER']);
    const summary = await v.get('/api/cms/cart.json');
    assert.ok(summary.data.items[0].discountMinor > 0);
  });
});
