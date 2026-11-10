// Old addresses, the 404, and version 1 sites: a version 2 site redirects what it used to serve, answers an unknown
// address in its own shell through startSite and with Express's default through a custom server.js, and a version 1
// site gets exactly the bytes the tracker has always produced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHELL_FOOTER, SHELL_HEADER, trackerSeed, withTrackerSite } from './_tracker-site.js';
import { preparePublicHtml, resolveServedHtml } from '../server/html-tracker.js';
import { loadSiteSeed } from '../server/site-seed.js';

const PRODUCTS = [{ name: 'Birch Lamp', price: 100, kind: 'digital' }];

test('old product and blog addresses redirect to the localized routes and keep the query', async () => {
  await withTrackerSite(async ({ get, made }) => {
    const id = made.products[0].id;
    const product = await get(`/products/${id}?utm=1`);
    assert.equal(product.status, 301);
    assert.equal(product.headers.get('location'), `/produkter/${id}?utm=1`);
    const list = await get('/products');
    assert.equal(list.status, 301);
    assert.equal(list.headers.get('location'), '/produkter');
    assert.equal((await get('/blog')).headers.get('location'), '/blogg');
    const post = await get('/blog/spring-news');
    assert.equal(post.status, 301);
    assert.equal(post.headers.get('location'), '/blogg/spring-news');
    const head = await get('/products', { method: 'HEAD' });
    assert.equal(head.status, 301);
    const english = await get('/products/x');
    assert.equal(english.status, 301);
  }, { products: PRODUCTS });
});

test('a routes.aliases entry redirects even when a template file exists at that address', async () => {
  const seed = trackerSeed({ routes: { aliases: { '/gamle-lamper': 'productIndex' } } });
  await withTrackerSite(async ({ get }) => {
    const hit = await get('/gamle-lamper');
    assert.equal(hit.status, 301);
    assert.equal(hit.headers.get('location'), '/produkter');
  }, { seed, files: { 'gamle-lamper.html': '<html><body>OLD_FILE</body></html>' } });
});

test('an unknown address is a 404 in the shell through startSite and the Express default through a custom server', async () => {
  await withTrackerSite(async ({ get }) => {
    const missing = await get('/nope');
    assert.equal(missing.status, 404);
    assert.ok(missing.text.includes(SHELL_HEADER) && missing.text.includes(SHELL_FOOTER));
    assert.match(missing.headers.get('x-robots-tag'), /noindex/);
    assert.equal(missing.headers.get('etag'), null);
    const head = await get('/nope', { method: 'HEAD' });
    assert.equal(head.status, 404);
    assert.equal((await get('/api/cms/nothing-here')).text.includes(SHELL_HEADER), false);
  });
  await withTrackerSite(async ({ get }) => {
    const missing = await get('/nope');
    assert.equal(missing.status, 404);
    assert.equal(missing.text.includes(SHELL_HEADER), false);
    assert.match(missing.text, /Cannot GET \/nope/);
  }, { custom: true });
});

test('a template 404 page is used for an unknown address', async () => {
  const seed = trackerSeed({ pages: [{ route: '/mal/404', kind: '404', title: 'Missing' }] });
  await withTrackerSite(async ({ get }) => {
    const missing = await get('/nope');
    assert.equal(missing.status, 404);
    assert.ok(missing.text.includes('TEMPLATE_NOT_FOUND'));
    assert.equal(missing.text.includes(SHELL_HEADER), false);
  }, { seed, files: { 'mal/404.html': '<!doctype html><html><head><title>Missing</title></head><body>TEMPLATE_NOT_FOUND</body></html>' } });
});

const V1_FILES = {
  'index.html': '<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
  'om-oss.html': '<!doctype html><html><head><title>About</title></head><body><p>About us</p></body></html>',
  'blog.html': '<!doctype html><html><head><title>Blog</title></head><body><p>Blog list</p></body></html>',
};
const v1Seed = () => ({
  version: 1,
  site: { name: 'Example Shop', language: 'nb' },
  pages: [
    { route: '/', title: 'Home', kind: 'home' },
    { route: '/om-oss', title: 'About', kind: 'about' },
    { route: '/blog', title: 'Blog', kind: 'blog-index' },
    { route: '/blog/mal', title: 'Post', kind: 'blog-post' },
  ],
});

test('a version 1 site answers every route of its sitemap with the bytes the tracker has always produced', async () => {
  await withTrackerSite(async ({ get, publicPath, seedPath }) => {
    const seed = loadSiteSeed({ siteSeedPath: seedPath });
    for (const url of ['/', '/om-oss', '/blog', '/blog/anything', '/products/p1', '/products']) {
      const expected = preparePublicHtml(resolveServedHtml(publicPath, url, seed), { editor: false, analytics: false });
      const got = await get(url);
      if (!expected) {
        assert.equal(got.status, 404, url);
        continue;
      }
      assert.equal(got.status, 200, url);
      assert.equal(got.text, expected, url);
      assert.equal(got.headers.get('x-robots-tag'), null, url);
      assert.equal(got.headers.get('cache-control'), null, url);
    }
    const missing = await get('/nope');
    assert.equal(missing.status, 404);
    assert.match(missing.text, /Cannot GET \/nope/);
    assert.equal(readFileSync(join(publicPath, 'om-oss.html'), 'utf8'), V1_FILES['om-oss.html']);
  }, { seed: v1Seed(), files: V1_FILES, shell: false });
});

test('negative control: the same files under a version 2 seed are answered by the new flow', async () => {
  const seed = trackerSeed({ pages: v1Seed().pages });
  await withTrackerSite(async ({ get }) => {
    const page = await get('/om-oss');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('etag') || '', /^W\//);
    assert.equal(page.headers.get('x-robots-tag'), 'noindex');
    const missing = await get('/nope');
    assert.equal(missing.status, 404);
    assert.doesNotMatch(missing.text, /Cannot GET/);
  }, { seed, files: V1_FILES, shell: false });
});
