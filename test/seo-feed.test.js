// Product feed. Negative control: importing the module throws ERR_MODULE_NOT_FOUND on the base tree.
// A handler that answered 200, or a body other than Express's unknown-route page, fails the comparisons below.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { buildGoogleFeed, createGoogleFeedRoute } from '../server/seo-feed.js';
import { normalizeShopSettings } from '../server/shop/settings.js';

const REQUIRED = ['g:id', 'g:title', 'g:description', 'g:link', 'g:image_link', 'g:price', 'g:availability', 'g:condition'];

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function request(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function seed(extra = {}) {
  return {
    version: 2,
    site: { name: 'Northwind Pantry', language: 'en' },
    seo: { version: 1, canonicalOrigin: 'https://example.com', ...extra },
  };
}

const sale = {
  id: 'lamp',
  name: 'Lamp & Brass',
  status: 'active',
  price: 199,
  salePrice: 149,
  description: '<p>Warm light for the table.</p>',
  imageUrl: '/media/lamp.jpg',
  brand: 'Northwind',
  sku: 'LAMP-1',
  barcode: '1234567890123',
  categoryId: 'lights',
  availability: 'in_stock',
  stockQty: 4,
};
const variants = {
  id: 'mug',
  name: 'Stone mug',
  status: 'active',
  price: 20,
  imageUrl: 'https://cdn.example.com/mug.jpg',
  categoryId: 'lights',
  availability: 'in_stock',
  variants: [
    { id: 'red', enabled: true, price: 20, sku: 'MUG-R', barcode: '1111111111111', optionValues: { colour: 'Red' } },
    { id: 'blue', enabled: true, price: 22, sku: 'MUG-B', optionValues: { colour: 'Blue' } },
    { id: 'old', enabled: false, price: 5, optionValues: { colour: 'Old' } },
  ],
};
const bare = {
  id: 'bowl',
  name: 'Clay bowl',
  status: 'active',
  price: 40,
  categoryId: 'lights',
  availability: 'in_stock',
  stockQty: 2,
};
const categories = [
  { id: 'home', name: 'Home' },
  { id: 'lights', name: 'Lights', parentId: 'home' },
];

function settings() {
  return normalizeShopSettings({ currency: 'nok', seller: { legalName: 'Northwind Pantry AS', vatRegistered: true } });
}

function feedOf(products, extra = {}) {
  return buildGoogleFeed({ products, categories, settings: settings(), origin: 'https://example.com', now: Date.parse('2026-11-01T12:00:00Z'), seed: seed(), ...extra });
}

function itemBodies(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => match[1]);
}

test('the feed has every required field, skips a product with no image, and names the category path', () => {
  const { xml, items, skipped } = feedOf([sale, variants, bare]);
  assert.equal(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), true);
  assert.match(xml, /xmlns:g="http:\/\/base\.google\.com\/ns\/1\.0"/);
  const bodies = itemBodies(xml);
  assert.equal(bodies.length, items.length);
  assert.equal(bodies.length, 3);
  for (const body of bodies) {
    for (const name of REQUIRED) {
      const found = body.match(new RegExp(`<${name}>([^<]*)</${name}>`));
      assert.ok(found && found[1].trim(), `${name} in ${body}`);
    }
  }
  assert.deepEqual(skipped.filter((row) => row.id === 'bowl'), [{ id: 'bowl', reason: 'no_image' }]);
  assert.match(xml, /<g:title>Lamp &amp; Brass<\/g:title>/);
  assert.match(xml, /<g:price>199\.00 NOK<\/g:price>/);
  assert.match(xml, /<g:sale_price>149\.00 NOK<\/g:sale_price>/);
  assert.match(xml, /<g:image_link>https:\/\/example\.com\/media\/lamp\.jpg<\/g:image_link>/);
  assert.match(xml, /<g:link>https:\/\/example\.com\/products\/lamp<\/g:link>/);
  assert.equal(xml.includes('<p>'), false);
  assert.match(xml, /<g:id>red<\/g:id>/);
  assert.match(xml, /<g:id>blue<\/g:id>/);
  assert.equal(xml.includes('<g:id>old</g:id>'), false);
  assert.match(xml, /<g:item_group_id>mug<\/g:item_group_id>/);
  assert.match(xml, /<g:product_type>Home &gt; Lights<\/g:product_type>/);
  assert.match(xml, /<g:brand>Northwind<\/g:brand>/);
  assert.match(xml, /<g:gtin>1234567890123<\/g:gtin>/);
  assert.match(xml, /<g:mpn>LAMP-1<\/g:mpn>/);
});

test('a product that throws is skipped and the rest of the feed is still built', () => {
  const boom = { id: 'boom', status: 'active' };
  Object.defineProperty(boom, 'name', { get() { throw new Error('bad product'); } });
  const { xml, skipped } = feedOf([boom, sale]);
  assert.equal(skipped.some((row) => row.id === 'boom'), true);
  assert.match(xml, /<g:id>lamp<\/g:id>/);
});

test('an ex-VAT price is shown gross', () => {
  const shop = normalizeShopSettings({
    currency: 'nok',
    seller: { legalName: 'Northwind Pantry AS', vatRegistered: true },
    tax: { pricesIncludeTax: false },
  });
  const { xml } = feedOf([{ ...sale, salePrice: '' }], { settings: shop });
  assert.match(xml, /<g:price>248\.75 NOK<\/g:price>/);
  assert.equal(xml.includes('g:sale_price'), false);
});

async function pair(handler) {
  const bareApp = express();
  const gated = express();
  if (handler) gated.get('/feeds/google-products.xml', handler);
  const left = await listen(bareApp);
  const right = await listen(gated);
  try {
    const missing = await request(left.address().port, '/feeds/google-products.xml');
    const answered = await request(right.address().port, '/feeds/google-products.xml');
    return { missing, answered };
  } finally {
    await close(left);
    await close(right);
  }
}

test('a seed without an seo version, a feature that is off, and a closed shop match an unknown route', async () => {
  const store = { getAllProducts: () => [sale], getAllCategories: () => categories };
  const open = { resolve: () => ({ mode: 'sell' }) };
  const cases = [
    createGoogleFeedRoute({ siteSeed: { version: 1, site: { name: 'Northwind' }, seo: { version: 1, canonicalOrigin: 'https://example.com' } }, store, featureOn: () => true, shopMode: open, getSettings: settings }),
    createGoogleFeedRoute({ siteSeed: { version: 2, site: { name: 'Northwind', language: 'en' }, seo: { canonicalOrigin: 'https://example.com' } }, store, featureOn: () => true, shopMode: open, getSettings: settings }),
    createGoogleFeedRoute({ siteSeed: seed(), store, featureOn: () => false, shopMode: open, getSettings: settings }),
    createGoogleFeedRoute({ siteSeed: seed(), store, featureOn: () => true, shopMode: { resolve: () => ({ mode: 'closed' }) }, getSettings: settings }),
  ];
  for (const handler of cases) {
    const { missing, answered } = await pair(handler);
    assert.equal(answered.status, missing.status);
    assert.equal(answered.body, missing.body);
    assert.equal(answered.status, 404);
    assert.match(answered.body, /Cannot GET \/feeds\/google-products\.xml/);
  }
});

test('an open shop with the feature on serves the feed', async () => {
  const store = { getAllProducts: () => [sale, variants, bare], getAllCategories: () => categories };
  const app = express();
  app.get('/feeds/google-products.xml', createGoogleFeedRoute({
    siteSeed: seed(),
    store,
    getSettings: settings,
    shopMode: { resolve: () => ({ mode: 'sell' }) },
    featureOn: () => true,
    clock: () => Date.parse('2026-11-01T12:00:00Z'),
  }));
  const server = await listen(app);
  try {
    const res = await request(server.address().port, '/feeds/google-products.xml');
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /application\/xml;\s*charset=utf-8/);
    assert.equal(itemBodies(res.body).length, 3);
    assert.match(res.body, /<g:product_type>Home &gt; Lights<\/g:product_type>/);
    assert.equal(res.body.includes('bowl'), false);
  } finally {
    await close(server);
  }
});

test('a price of zero or below, and an image that is not a path or an https address, skip the item', () => {
  const mk = (id, extra) => ({ id, name: 'Mug', status: 'active', price: 10, imageUrl: 'https://cdn.example.com/a.jpg', availability: 'in_stock', ...extra });
  const out = feedOf([mk('zero', { price: 0 }), mk('neg', { price: -5 }), mk('data', { imageUrl: 'data:image/png;base64,AAA' }), mk('js', { imageUrl: 'javascript:alert(1)' }), mk('ok', {}), mk('rel', { imageUrl: '/img/a.jpg' })]);
  assert.deepEqual(out.items.map((row) => row['g:id']).sort(), ['ok', 'rel']);
  assert.deepEqual(out.skipped.map((row) => `${row.id}:${row.reason}`).sort(), ['data:no_image', 'js:no_image', 'neg:no_price', 'zero:no_price']);
  assert.match(out.items.find((row) => row['g:id'] === 'rel')['g:image_link'], /^https:\/\/example\.com\/img\/a\.jpg$/);
});

test('invalid XML characters are removed and the title and id are cut to Google limits', () => {
  const out = feedOf([{ id: 'i'.repeat(80), name: `Mug\uFFFE\uFFFF\uD800 ${'x'.repeat(300)}\uDC00`, status: 'active', price: 10, imageUrl: 'https://cdn.example.com/a.jpg', availability: 'in_stock' }]);
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0]['g:id'].length, 50);
  assert.ok(out.items[0]['g:title'].length <= 150);
  assert.doesNotMatch(out.xml, /[\uFFFE\uFFFF\uD800-\uDFFF]/);
});
