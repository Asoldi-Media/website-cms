// The seller line, the totals and the withdrawal text are the same bytes on the legacy cart
// page and on the version 2 checkout page, including text the owner wrote themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browser, createProduct, shopSettings } from './_shop-harness.js';
import { readCart } from '../server/shop/cart.js';
import { sellerBlock } from '../server/shop/documents.js';
import { sellerLine, termsCheckbox, termsParagraph, totalsTable, withdrawalParagraph } from '../server/shop/fragments.js';
import { cartPage } from '../server/shop/pages.js';
import { withStorefrontSite } from './_storefront-site.js';

async function pricedCart(cms, visitor) {
  const cookie = [...visitor.jar].map(([name, value]) => `${name}=${value}`).join('; ');
  const cart = readCart({ headers: { cookie } }, cms.shop.adminSecret);
  const settings = cms.shop.db.getSettings();
  const name = await cms.shop.getSiteName();
  const priced = cms.shop.priceFor(cart);
  const seller = sellerBlock(settings, name);
  return { cart, settings, priced, seller, name };
}

function snippets(settings, priced, seller) {
  return {
    seller: sellerLine(seller),
    totals: totalsTable(priced),
    terms: termsParagraph(settings),
    withdrawal: withdrawalParagraph(settings),
    box: termsCheckbox(),
  };
}

test('the version 2 checkout shows the same legal snippets as the legacy cart page', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms }) => {
    await shopSettings(base, admin, {
      seller: { legalName: 'Example Handel AS', orgNumber: '123456789', address: 'Eksempelveien 1', postal: '0001', city: 'Testby', email: 'post@example.com', phone: '+47 00 00 00 00', vatRegistered: true },
      checkout: { termsUrl: 'https://example.com/terms' },
    });
    const product = await createProduct(base, admin, { name: 'Lampe', price: 199, stockQty: 4, kind: 'digital' });
    const v = browser(origin);
    assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).status, 303);
    const state = await pricedCart(cms, v);
    const parts = snippets(state.settings, state.priced, state.seller);
    const legacy = cartPage({
      priced: state.priced, cart: state.cart, settings: state.settings, providers: await cms.shop.readyProviders(),
      siteName: state.name, seller: state.seller,
    });
    const page = await v.get('/kasse');
    assert.equal(page.status, 200);
    for (const html of [legacy, page.text]) {
      assert.ok(html.includes(parts.seller), parts.seller);
      assert.ok(html.includes(parts.totals), parts.totals);
      assert.ok(html.includes(parts.terms), parts.terms);
      assert.ok(html.includes(parts.withdrawal), parts.withdrawal);
      assert.ok(html.includes(parts.box), parts.box);
    }
    assert.match(parts.withdrawal, /angrerettloven/);
    assert.match(parts.withdrawal, /href="\/api\/cms\/angreskjema"/);
  });
});

test('owner-written terms and withdrawal text are shown unchanged on both pages', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms }) => {
    const termsText = 'Owner terms for Example Handel. Prices include VAT.';
    const withdrawalText = 'Owner withdrawal text for Example Handel. Fourteen days.';
    await shopSettings(base, admin, {
      seller: { legalName: 'Example Handel AS', orgNumber: '123456789', email: 'post@example.com' },
      checkout: { termsText, withdrawalText },
    });
    const product = await createProduct(base, admin, { name: 'Lampe', price: 50, stockQty: 2, kind: 'digital' });
    const v = browser(origin);
    await v.post('/api/cms/cart/add', { product: product.id });
    const state = await pricedCart(cms, v);
    const legacy = cartPage({
      priced: state.priced, cart: state.cart, settings: state.settings, providers: await cms.shop.readyProviders(),
      siteName: state.name, seller: state.seller,
    });
    const page = await v.get('/kasse');
    for (const html of [legacy, page.text]) {
      assert.ok(html.includes(termsText));
      assert.ok(html.includes(withdrawalText));
      assert.equal(html.includes('Ved å bestille godtar du salgsbetingelsene.'), false);
    }
  });
});
