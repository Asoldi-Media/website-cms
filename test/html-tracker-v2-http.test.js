// Version 2 request flow over HTTP: content routes filled on the server (shell and template), 404 in the shell,
// HEAD, validators, and the fail-open rules when filling throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SHELL_FOOTER, SHELL_HEADER, trackerSeed, withTrackerSite } from './_tracker-site.js';

const PRODUCTS = [
  { name: 'Birch Lamp', price: 100, stockQty: 5, kind: 'digital' },
  { name: 'Oak Shelf', price: 250, stockQty: 3, kind: 'digital' },
];
const POSTS = [{ title: 'Spring News', slug: 'spring-news' }];
const title = (html) => (/<title>([^<]*)<\/title>/.exec(html) || [])[1];
const h1 = (html) => (/<h1[^>]*>([^<]*)<\/h1>/.exec(html) || [])[1];
const regions = (html) => (html.match(/data-cms-region="main"/g) || []).length;

test('the product list, a product, a post and unknown slugs come from the server in the shell', async () => {
  await withTrackerSite(async ({ get, made }) => {
    const list = await get('/produkter');
    assert.equal(list.status, 200);
    for (const row of PRODUCTS) assert.ok(list.text.includes(row.name), row.name);
    for (const product of made.products) assert.ok(list.text.includes(`href="/produkter/${product.id}"`), product.id);
    assert.ok(list.text.includes(SHELL_HEADER));
    assert.equal(regions(list.text), 1);
    assert.match(list.text, /data-cms-ssr="1"/);

    const detail = await get(`/produkter/${made.products[0].id}`);
    assert.equal(detail.status, 200);
    assert.match(title(detail.text), /Birch Lamp/);
    assert.equal(h1(detail.text), 'Birch Lamp');

    const missing = await get('/produkter/does-not-exist');
    assert.equal(missing.status, 404);
    assert.ok(missing.text.includes(SHELL_FOOTER));
    assert.match(missing.headers.get('x-robots-tag') || '', /noindex/);

    const posts = await get('/blogg');
    assert.equal(posts.status, 200);
    assert.ok(posts.text.includes('Spring News'));
    assert.ok(posts.text.includes('href="/blogg/spring-news"'));
    const post = await get('/blogg/spring-news');
    assert.equal(post.status, 200);
    assert.match(title(post.text), /Spring News/);
    assert.equal(h1(post.text), 'Spring News');
    assert.ok(post.text.includes('Body text.'));
    const noPost = await get('/blogg/nope');
    assert.equal(noPost.status, 404);
    assert.ok(noPost.text.includes(SHELL_HEADER));
  }, { products: PRODUCTS, posts: POSTS });
});

test('a category route lists its products and an unknown category is a 404', async () => {
  await withTrackerSite(async ({ get, made, store }) => {
    const category = made.categories[0].category || made.categories[0];
    const lamp = made.products[0];
    store.updateProduct(lamp.id, { categoryId: category.id });
    const hit = await get(`/produkter/kategori/${category.id}`);
    assert.equal(hit.status, 200);
    assert.ok(hit.text.includes('Birch Lamp'));
    assert.equal(hit.text.includes('Oak Shelf'), false);
    assert.equal((await get('/produkter/kategori/nope')).status, 404);
  }, { categories: [{ name: 'Lamps' }], products: PRODUCTS });
});

test('HEAD answers like GET without a body, and the weak ETag gives a 304', async () => {
  await withTrackerSite(async ({ get, made }) => {
    for (const url of ['/produkter', `/produkter/${made.products[0].id}`, '/blogg', '/blogg/spring-news', '/produkter/nope']) {
      const full = await get(url);
      const head = await get(url, { method: 'HEAD' });
      assert.equal(head.status, full.status, url);
      assert.equal(head.text, '', url);
    }
    const first = await get('/produkter');
    assert.match(first.headers.get('etag'), /^W\//);
    assert.equal(first.headers.get('cache-control'), 'private, no-cache');
    const again = await get('/produkter', { headers: { 'if-none-match': first.headers.get('etag') } });
    assert.equal(again.status, 304);
    const changed = await get('/produkter', { headers: { 'if-none-match': 'W/"other"' } });
    assert.equal(changed.status, 200);
    assert.equal((await get('/produkter/nope')).headers.get('etag'), null);
  }, { products: PRODUCTS, posts: POSTS });
});

const TEMPLATE_PRODUCT = '<!doctype html><html><head><title>Demo product</title></head><body><h1 data-cms-slot="product.name">Demo name</h1><div data-cms-slot="product.price">1 kr</div><p>TEMPLATE_DEMO_TEXT</p></body></html>';
const TEMPLATE_POST = '<!doctype html><html><head><title>Demo post</title></head><body><h1 data-cms-slot="post.title">Demo title</h1><div data-cms-slot="post.body">demo body</div></body></html>';
const TEMPLATE_LIST = '<!doctype html><html><head><title>Demo list</title></head><body><ul data-cms-listing="products"><li data-cms-slot="listing.item"><a data-cms-slot="listing.item.name" href="#">Demo item</a></li></ul></body></html>';
const templateSeed = () => trackerSeed({
  pages: [
    { route: '/mal/produkt', kind: 'product-page', title: 'Product', binding: { mode: 'template' } },
    { route: '/mal/innlegg', kind: 'blog-post', title: 'Post', binding: { mode: 'template' } },
    { route: '/mal/produkter', kind: 'product-index', title: 'Products', binding: { mode: 'template' } },
  ],
});

test('a template page bound to a kind is filled on the server, and an unknown entity is a 404', async () => {
  await withTrackerSite(async ({ get, made }) => {
    const detail = await get(`/produkter/${made.products[1].id}`);
    assert.equal(detail.status, 200);
    assert.match(detail.text, /<h1[^>]*>Oak Shelf<\/h1>/);
    assert.ok(detail.text.includes('TEMPLATE_DEMO_TEXT'));
    assert.equal(detail.text.includes('Demo name'), false);
    assert.match(detail.text, /data-cms-ssr="1"/);
    const post = await get('/blogg/spring-news');
    assert.match(post.text, /<h1[^>]*>Spring News<\/h1>/);
    const list = await get('/produkter');
    assert.ok(list.text.includes('Birch Lamp') && list.text.includes('Oak Shelf'));
    assert.equal(list.text.includes('Demo item'), false);
    assert.equal((await get('/produkter/unknown')).status, 404);
    assert.equal((await get('/blogg/unknown')).status, 404);
  }, { seed: templateSeed(), products: PRODUCTS, posts: POSTS, files: { 'mal/produkt.html': TEMPLATE_PRODUCT, 'mal/innlegg.html': TEMPLATE_POST, 'mal/produkter.html': TEMPLATE_LIST } });
});

test('a filling error is a 503 with a retry hint on entity routes and the original page on a static page; health counts both', async () => {
  const staticPage = '<!doctype html><html><head><title>Static</title></head><body><p>ORIGINAL_STATIC_TEXT</p><ul data-cms-listing="products"><li data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">DEMO_ITEM</span></li></ul></body></html>';
  await withTrackerSite(async ({ get, store, made, origin }) => {
    const health = async () => (await (await fetch(`${origin}/api/cms/health`)).json()).ssr;
    const before = (await health()).errors24h;
    const real = store.getAllProducts;
    store.getAllProducts = () => {
      throw new Error('injected failure');
    };
    try {
      const entity = await get(`/produkter/${made.products[0].id}`);
      assert.equal(entity.status, 503);
      assert.equal(entity.headers.get('retry-after'), '30');
      assert.match(entity.headers.get('x-robots-tag'), /noindex/);
      assert.equal(entity.text.includes('TEMPLATE_DEMO_TEXT'), false);
      assert.equal(entity.text.includes('injected failure'), false);
      const page = await get('/om-oss');
      assert.equal(page.status, 200);
      assert.ok(page.text.includes('ORIGINAL_STATIC_TEXT'));
      assert.ok(page.text.includes('DEMO_ITEM'));
    } finally {
      store.getAllProducts = real;
    }
    const after = await health();
    assert.equal(after.errors24h - before, 2);
    assert.ok(after.lastErrorAt);
  }, { seed: templateSeed(), products: PRODUCTS, files: { 'mal/produkt.html': TEMPLATE_PRODUCT, 'om-oss.html': staticPage, 'index.html': '<html><body>home</body></html>' } });
});
