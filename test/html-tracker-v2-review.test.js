import test from 'node:test';
import assert from 'node:assert/strict';
import { trackerSeed, withTrackerSite } from './_tracker-site.js';

const title = (html) => (/<title>([^<]*)<\/title>/.exec(html) || [])[1];
const meta = (html, attr, name) => (new RegExp(`<meta ${attr}="${name}" content="([^"]*)">`).exec(html) || [])[1];
const product = { name: 'Birch Lamp', price: 100, kind: 'digital' };
const tpl = '<!doctype html><html><head><title>Demo product</title><meta name="description" content="DEMO_DESC"></head><body><h1 data-cms-slot="product.name">Demo name</h1></body></html>';
const postTpl = '<!doctype html><html><head><title>Demo post</title></head><body><h1 data-cms-slot="post.title">Demo title</h1></body></html>';

test('an seo redirect on a storefront-owned route fires through startSite and a custom server', async () => {
  const seed = trackerSeed({ seo: { version: 1, canonicalOrigin: 'https://shop.example.test', indexableHosts: ['shop.example.test'], redirects: [{ from: '/produkter/gammel-lampe', to: '/produkter', status: 301 }] } });
  const seen = {};
  for (const custom of [true, false]) {
    await withTrackerSite(async ({ get }) => {
      const r = await get('/produkter/gammel-lampe', { headers: { host: 'shop.example.test' } });
      seen[custom ? 'custom' : 'startSite'] = `${r.status} ${r.headers.get('location') || ''}`;
    }, { seed, custom, products: [product] });
  }
  assert.deepEqual(seen, { custom: '301 /produkter', startSite: '301 /produkter' });
});

test('a template-bound product page names the product in the head without an seo block', async () => {
  await withTrackerSite(async ({ get, made }) => {
    const r = await get(`/produkter/${made.products[0].id}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1[^>]*>Birch Lamp<\/h1>/);
    assert.match(title(r.text), /Birch Lamp/);
    assert.doesNotMatch(r.text, /DEMO_DESC/);
  }, { seed: trackerSeed({ pages: [{ route: '/mal/produkt', kind: 'product-page', binding: { mode: 'template' } }] }), files: { 'mal/produkt.html': tpl }, products: [product] });
});

test('a template-bound blog post keeps the letters of its excerpt in the head description', async () => {
  const excerpt = 'Fresh fish soup is served on Sundays';
  await withTrackerSite(async ({ get, made }) => {
    const post = made.posts[0];
    const r = await get(`/blogg/${post.slug || post.id}`);
    assert.equal(r.status, 200);
    assert.equal(meta(r.text, 'name', 'description'), excerpt);
    assert.equal(meta(r.text, 'property', 'og:description'), excerpt);
  }, {
    seed: trackerSeed({ pages: [{ route: '/mal/innlegg', kind: 'blog-post', binding: { mode: 'template' } }] }),
    files: { 'mal/innlegg.html': postTpl },
    posts: [{ title: 'Sunday Kitchen', excerpt }],
  });
});

test('whitespace runs and line breaks in an excerpt collapse to single spaces in the head description', async () => {
  await withTrackerSite(async ({ get, made }) => {
    const post = made.posts[0];
    const r = await get(`/blogg/${post.slug || post.id}`);
    assert.equal(r.status, 200);
    const description = meta(r.text, 'name', 'description');
    assert.equal(description, 'Two lines of text');
    assert.equal(meta(r.text, 'property', 'og:description'), description);
  }, {
    seed: trackerSeed({ pages: [{ route: '/mal/innlegg', kind: 'blog-post', binding: { mode: 'template' } }] }),
    files: { 'mal/innlegg.html': postTpl },
    posts: [{ title: 'Market Board', excerpt: 'Two   lines\nof   text' }],
  });
});

test('a kept funnel step without a template file is answered by the storefront on both servers', async () => {
  for (const custom of [true, false]) {
    await withTrackerSite(async ({ get }) => {
      const r = await get('/handlekurv');
      assert.equal(r.status, 200, custom ? 'custom' : 'startSite');
    }, { seed: trackerSeed({ funnel: { cart: { mode: 'keep' } } }), custom, products: [product] });
  }
});

test('an old product handle redirects to an address that resolves', async () => {
  for (const custom of [true, false]) {
    await withTrackerSite(async ({ get, store, made }) => {
      const id = made.products[0].id;
      store.updateProduct(id, { handle: 'birch' });
      store.updateProduct(id, { handle: 'birch-two' });
      const r = await get('/produkter/birch');
      assert.equal(r.status, 301);
      const next = await get(r.headers.get('location'));
      assert.equal(next.status, 200, custom ? 'custom' : 'startSite');
    }, { custom, products: [product] });
  }
});

test('a real file under a content prefix is served as a file', async () => {
  for (const custom of [true, false]) {
    await withTrackerSite(async ({ get }) => {
      const r = await get('/blogg/feed.xml');
      assert.equal(r.status, 200, custom ? 'custom' : 'startSite');
      assert.match(r.text, /<rss/);
      assert.equal((await get('/produkter/brochure.pdf')).status, 200);
    }, { files: { 'blogg/feed.xml': '<rss></rss>', 'produkter/brochure.pdf': 'PDF' }, custom });
  }
});
