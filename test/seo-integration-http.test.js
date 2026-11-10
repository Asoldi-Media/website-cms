// The SEO head, robots and host guard on the version 2 request flow. Negative control: with the seo block removed
// (or before the guard was mounted ahead of the tracker) every case below changes: no canonical, a noindex header
// on the indexable host, or an indexable header on a staging host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { trackerSeed, withTrackerSite } from './_tracker-site.js';

const ORIGIN = 'https://shop.example.test';
const PRODUCTS = [{ name: 'Birch Lamp', price: 100, stockQty: 5, kind: 'digital' }];
const POSTS = [{ title: 'Spring News', slug: 'spring-news' }];
const seoSeed = (extra = {}) => trackerSeed({ seo: { version: 1, canonicalOrigin: ORIGIN, indexableHosts: ['shop.example.test'], wwwEqualsApex: true }, ...extra });
const host = (name) => ({ headers: { host: name } });
const robotsMeta = (html) => (/<meta[^>]+name="robots"[^>]+content="([^"]*)"/i.exec(html) || [])[1] || '';
const canonical = (html) => (/<link[^>]+rel="canonical"[^>]+href="([^"]*)"/i.exec(html) || [])[1] || '';
const countOf = (html, re) => (html.match(re) || []).length;

test('product and post pages get the SEO head on the shell path, and the guard decides indexing', async () => {
  await withTrackerSite(async ({ get, made }) => {
    const path = `/produkter/${made.products[0].id}`;
    const ok = await get(path, host('shop.example.test'));
    assert.equal(ok.status, 200);
    assert.equal(canonical(ok.text), `${ORIGIN}${path}`);
    assert.equal(countOf(ok.text, /rel="canonical"/g), 1);
    assert.doesNotMatch(ok.headers.get('x-robots-tag') || '', /noindex/);
    assert.doesNotMatch(robotsMeta(ok.text), /noindex/);

    const www = await get(path, host('www.shop.example.test'));
    assert.doesNotMatch(www.headers.get('x-robots-tag') || '', /noindex/);

    const post = await get('/blogg/spring-news', host('shop.example.test'));
    assert.equal(canonical(post.text), `${ORIGIN}/blogg/spring-news`);
    assert.doesNotMatch(post.headers.get('x-robots-tag') || '', /noindex/);

    for (const other of ['lilac-otter-123456.hostingersite.com', 'localhost', '127.0.0.1', 'other.example.test']) {
      const res = await get(path, host(other));
      assert.match(res.headers.get('x-robots-tag') || '', /noindex/, other);
    }
  }, { seed: seoSeed(), products: PRODUCTS, posts: POSTS });
});

test('cart, checkout and the 404 are noindex,follow while a product stays indexable', async () => {
  await withTrackerSite(async ({ get }) => {
    for (const path of ['/handlekurv', '/kasse']) {
      const res = await get(path, host('shop.example.test'));
      assert.equal(res.status, 200, path);
      assert.match(robotsMeta(res.text), /noindex/, path);
      assert.match(robotsMeta(res.text), /follow/, path);
    }
    const missing = await get('/produkter/does-not-exist', host('shop.example.test'));
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('x-robots-tag') || '', /noindex/);
    assert.match(robotsMeta(missing.text), /noindex/);
    const unknown = await get('/nope', host('shop.example.test'));
    assert.equal(unknown.status, 404);
    assert.match(unknown.headers.get('x-robots-tag') || '', /noindex/);
  }, { seed: seoSeed(), products: PRODUCTS });
});

test('a template page bound to the product kind gets the SEO head too', async () => {
  const template = '<!doctype html><html lang="nb"><head><meta charset="utf-8"><title>Template</title></head><body><h1 data-cms-field="name">x</h1></body></html>';
  await withTrackerSite(async ({ get, made }) => {
    const path = `/produkter/${made.products[0].id}`;
    const res = await get(path, host('shop.example.test'));
    assert.equal(res.status, 200);
    assert.equal(canonical(res.text), `${ORIGIN}${path}`);
    assert.doesNotMatch(res.headers.get('x-robots-tag') || '', /noindex/);
    const staging = await get(path, host('x-1.hostingersite.com'));
    assert.match(staging.headers.get('x-robots-tag') || '', /noindex/);
  }, {
    seed: seoSeed({ pages: [{ kind: 'product-page', file: 'produkt.html', binding: { mode: 'template' } }] }),
    files: { 'produkt.html': template },
    products: PRODUCTS,
  });
});

test('without an seo block every version 2 response is noindex until the guard can decide', async () => {
  await withTrackerSite(async ({ get, made }) => {
    const res = await get(`/produkter/${made.products[0].id}`, host('shop.example.test'));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('x-robots-tag') || '', /noindex/);
    assert.equal(canonical(res.text), '');
  }, { products: PRODUCTS });
});
