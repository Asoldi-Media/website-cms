// Content runtime v6, run in linkedom: a page the server filled is left alone (only the cart badge may change), a
// version 1 page keeps the old fallbacks, a version 2 page drops them. The legacy runtime (v5) is the negative control.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { publicPost } from '../server/blog.js';
import { cmsConfigTag, cmsRuntimeConfig, contentRuntimeScript } from '../server/content-runtime.js';
import { normalizeBlockV2 } from '../server/posts/model.js';
import { contentRuntimeScript as legacyScript } from './fixtures/legacy-content-runtime.mjs';
import { fillPage, fillProduct, makeContext } from '../server/ssr-fill.js';
import { normalizeProduct, publicProduct } from '../server/catalog.js';
import { normalizeSiteSeed } from '../server/site-seed.js';

const stamped = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/shells/stamped/${name}`, import.meta.url)), 'utf8').split(String.fromCharCode(13) + '\n').join('\n');

const PRODUCTS = [
  publicProduct(normalizeProduct({ id: 'first', name: 'Første', price: 100, categoryId: 'a' })),
  publicProduct(normalizeProduct({ id: 'second', name: 'Andre', price: 200, categoryId: 'b', imageUrl: '/m/b.jpg' })),
  publicProduct(normalizeProduct({ id: 'third', name: 'Tredje', price: 300, categoryId: 'b' })),
];
const CATEGORIES = [{ id: 'a', name: 'Alfa' }, { id: 'b', name: 'Beta' }];
const POSTS = [
  { id: 'p1', slug: 'forste', title: 'Første innlegg', publishedAt: '2026-10-01T00:00:00Z' },
  { id: 'p2', slug: 'andre', title: 'Andre innlegg', publishedAt: '2026-10-02T00:00:00Z' },
];

/** Run a runtime script against `html` and report the mutations it made. */
async function run({ html, script = contentRuntimeScript(), path = '/', cookie = '', config = null, wait = 30, events = [] }) {
  // A linkedom window shares its properties with the process, so each run starts from a clean slate.
  for (const name of ['__cmsContentRuntime', '__CMS__', '__cmsContentRefresh']) delete globalThis[name];
  const { window, document } = parseHTML(html);
  if (config) window.__CMS__ = config;
  Object.defineProperty(document, 'cookie', { value: cookie, configurable: true });
  const records = [];
  const observer = new window.MutationObserver((list) => records.push(...list));
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const calls = [];
  const fetchStub = async (url) => {
    calls.push(url);
    const body = String(url).includes('catalog') ? { products: PRODUCTS, categories: CATEGORIES } : POSTS;
    return { ok: true, json: async () => body };
  };
  new Function('window', 'document', 'location', 'fetch', 'Promise', script)(window, document, { pathname: path }, fetchStub, Promise);
  await new Promise((resolve) => setTimeout(resolve, wait));
  for (const name of events) {
    window.dispatchEvent(new window.Event(name));
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  records.push(...observer.takeRecords());
  return { window, document, calls, records };
}

const textOf = (document, slot) => [...document.querySelectorAll(`[data-cms-slot="${slot}"]`)].map((el) => el.textContent.trim());
const V2 = { contract: 2, routes: { product: '/produkter/:slug', blogPost: '/blogg/:slug', cart: '/handlekurv' }, locale: 'nb-NO', currency: 'NOK' };

function ssrProductPage(count = 2) {
  const seed = normalizeSiteSeed({ version: 2, site: { language: 'nb', locale: 'nb-NO', currency: 'NOK' }, routes: V2.routes });
  const ctx = makeContext(seed, { cart: { count, total: null } });
  return fillProduct(stamped('product-page.html'), { product: PRODUCTS[1], products: PRODUCTS, categories: CATEGORIES, ctx }).html;
}

test('an SSR page gets no DOM mutations from the runtime and no data requests', async () => {
  const html = ssrProductPage(2);
  assert.match(html, /<html[^>]* data-cms-ssr="1"/);
  const result = await run({ html, path: '/produkter/second', cookie: 'asoldi_cart_count=2', config: { ...V2, ssr: true } });
  assert.equal(result.records.length, 0, `mutations: ${result.records.map((r) => r.type).join(',')}`);
  assert.deepEqual(result.calls, []);
});

test('on an SSR page only cart.count may change, and only when the cookie says otherwise', async () => {
  const html = ssrProductPage(2);
  const result = await run({ html, path: '/produkter/second', cookie: 'asoldi_cart_count=5', config: { ...V2, ssr: true } });
  assert.ok(result.records.length > 0);
  // Everything except the badge is the page the server sent.
  const blank = (text) => text.replace(/(<[^>]*data-cms-slot="cart\.count"[^>]*>)[^<]*(<\/)/g, '$1$2').replace(/ hidden(?=[ >])/g, '');
  const after = result.document.toString();
  assert.equal(blank(after).replace(/\s+/g, ' '), blank(parseHTML(html).document.toString()).replace(/\s+/g, ' '));
  assert.deepEqual(textOf(result.document, 'cart.count'), ['5']);
  assert.deepEqual(result.calls, []);
  assert.equal(textOf(result.document, 'product.name')[0], 'Andre');
});

test('negative control: the legacy runtime rewrites an SSR page it was given', async () => {
  const html = ssrProductPage(2);
  const legacy = await run({ html, script: legacyScript(), path: '/products/second', cookie: 'asoldi_cart_count=2' });
  assert.ok(legacy.records.length > 0, 'v5 mutates the filled page');
  assert.ok(legacy.calls.length > 0, 'and fetches the catalog');
});

test('a version 1 page falls back to the first product and the first post', async () => {
  const productPage = '<html><body data-asoldi-page-kind="product-page"><h1 data-cms-slot="product.name">demo</h1><span data-cms-slot="product.price">0</span></body></html>';
  const unknown = await run({ html: productPage, path: '/products/does-not-exist' });
  assert.deepEqual(textOf(unknown.document, 'product.name'), ['Første']);
  assert.deepEqual(textOf(unknown.document, 'product.price').map((t) => t.replace(/\s/g, ' ')), ['100 kr']);
  const postPage = '<html><body data-asoldi-page-kind="blog-post"><h1 data-cms-slot="post.title">demo</h1></body></html>';
  const post = await run({ html: postPage, path: '/blog/ukjent' });
  assert.deepEqual(textOf(post.document, 'post.title'), ['Første innlegg']);
  // The same page, with the runtime that came before, gives the same result.
  const before = await run({ html: productPage, script: legacyScript(), path: '/products/does-not-exist' });
  assert.deepEqual(textOf(before.document, 'product.name'), textOf(unknown.document, 'product.name'));
  assert.deepEqual(textOf(before.document, 'product.price'), textOf(unknown.document, 'product.price'));
});

test('a version 2 page has no products[0] or posts[0] fallback: the slots are hidden', async () => {
  const productPage = '<html><body data-asoldi-page-kind="product-page"><h1 data-cms-slot="product.name">demo</h1><span data-cms-slot="product.price">0</span></body></html>';
  const unknown = await run({ html: productPage, path: '/produkter/does-not-exist', config: V2 });
  assert.deepEqual(textOf(unknown.document, 'product.name'), ['demo']);
  assert.ok([...unknown.document.querySelectorAll('[data-cms-slot]')].every((el) => el.hasAttribute('hidden')));
  const postPage = '<html><body data-asoldi-page-kind="blog-post"><h1 data-cms-slot="post.title">demo</h1></body></html>';
  const post = await run({ html: postPage, path: '/blogg/ukjent', config: V2 });
  assert.ok(post.document.querySelector('[data-cms-slot="post.title"]').hasAttribute('hidden'));
  assert.deepEqual(textOf(post.document, 'post.title'), ['demo']);
  // A known product is filled, with the route from the config.
  const known = await run({ html: '<html><body data-asoldi-page-kind="product-page"><h1 data-cms-slot="product.name">demo</h1><a data-cms-slot="product.href" href="/x">l</a></body></html>', path: '/produkter/second', config: V2 });
  assert.deepEqual(textOf(known.document, 'product.name'), ['Andre']);
  assert.equal(known.document.querySelector('[data-cms-slot="product.href"]').getAttribute('href'), '/produkter/second');
  // `ssr` alone also makes a page version 2.
  const ssrFlag = await run({ html: productPage, path: '/x/does-not-exist', config: { ssr: true } });
  assert.ok(ssrFlag.document.querySelector('[data-cms-slot="product.name"]').hasAttribute('hidden'));
});

test('a version 2 page finds its kind from the routes in the config', async () => {
  const page = '<html><body><h1 data-cms-slot="product.name">demo</h1></body></html>';
  const result = await run({ html: page, path: '/produkter/third', config: V2 });
  assert.deepEqual(textOf(result.document, 'product.name'), ['Tredje']);
});

test('listings and pinned items of a version 2 page that was not filled on the server are filled in the browser', async () => {
  const html = `<html><body>
<section data-cms-listing="category=Beta&limit=2"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">x</b></div><aside data-cms-listing-extra>static</aside></section>
<div data-cms-item="product:first"><i data-cms-slot="product.name">x</i></div>
<div data-cms-item="product:gone"><i data-cms-slot="product.name">y</i></div>
<div data-cms-item="product:gone" data-cms-missing="keep"><i data-cms-slot="product.name">kept</i></div>
</body></html>`;
  const result = await run({ html, path: '/', config: V2 });
  assert.deepEqual(textOf(result.document, 'listing.item.name'), ['Andre', 'Tredje']);
  assert.equal(result.document.querySelector('aside'), null);
  const pinned = [...result.document.querySelectorAll('[data-cms-item]')];
  assert.equal(pinned[0].querySelector('i').textContent, 'Første');
  assert.ok(pinned[1].hasAttribute('hidden'));
  assert.ok(!pinned[2].hasAttribute('hidden'));
  assert.equal(pinned[2].textContent.trim(), 'kept');
});

test('after a client-side navigation an SSR page refreshes its listings and cart badge, not the entity', async () => {
  const html = `<html data-cms-ssr="1"><body data-asoldi-page-kind="product-page">
<h1 data-cms-slot="product.name">server value</h1><b data-cms-slot="cart.count">1</b>
<section data-cms-listing="limit=1"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">old</b></div></section>
</body></html>`;
  const quiet = await run({ html, path: '/produkter/second', cookie: 'asoldi_cart_count=1', config: V2 });
  assert.equal(quiet.records.length, 0);
  const navigated = await run({ html, path: '/produkter/second', cookie: 'asoldi_cart_count=1', config: V2, events: ['cms:navigated'] });
  assert.deepEqual(textOf(navigated.document, 'listing.item.name'), ['Første']);
  assert.deepEqual(textOf(navigated.document, 'product.name'), ['server value']);
  assert.ok(navigated.calls.length > 0);
});

test('the v1 floating cart button is not added on a version 2 page', async () => {
  const page = '<html><body><p>no cart slots</p></body></html>';
  const v1 = await run({ html: page, cookie: 'asoldi_cart_count=2' });
  assert.ok(v1.document.getElementById('asoldi-cart-fab'));
  const v2 = await run({ html: page, cookie: 'asoldi_cart_count=2', config: V2 });
  assert.equal(v2.document.getElementById('asoldi-cart-fab'), null);
});

test('a version 2 page shows the second product price with the site locale', async () => {
  const html = '<html><body data-asoldi-page-kind="product-page"><span data-cms-slot="product.price">0</span></body></html>';
  const result = await run({ html, path: '/produkter/second', config: { ...V2, locale: 'en-US', currency: 'USD' } });
  assert.equal(textOf(result.document, 'product.price')[0], '$200.00');
});

test('cmsConfigTag writes a safe script and nothing for an empty config', () => {
  assert.equal(cmsConfigTag(null), '');
  assert.equal(cmsConfigTag({}), '');
  const tag = cmsConfigTag({ routes: { cart: '/a</script>&' }, locale: 'nb-NO', currency: 'NOK', ssr: true, contract: 2 });
  assert.match(tag, /^<script>window\.__CMS__=\{.*\};<\/script>$/);
  assert.equal((tag.match(/<\/script>/g) || []).length, 1);
  const parsed = JSON.parse(tag.slice('<script>window.__CMS__='.length, -'; </script>'.length + 1));
  assert.deepEqual(parsed, { routes: { cart: '/a</script>&' }, locale: 'nb-NO', currency: 'NOK', ssr: true, contract: 2 });
  const seed = normalizeSiteSeed({ version: 2, site: { locale: 'nb-NO', currency: 'NOK' }, routes: { cart: '/handlekurv' } });
  assert.deepEqual(cmsRuntimeConfig(seed, { ssr: true }), { routes: { cart: '/handlekurv' }, locale: 'nb-NO', currency: 'NOK', ssr: true, contract: 2 });
  assert.equal(cmsRuntimeConfig(normalizeSiteSeed({ version: 1 })), null);
});

test('the runtime script has the version-6 pieces and parses', () => {
  const script = contentRuntimeScript();
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /window\.__CMS__/);
  assert.match(script, /data-cms-ssr/);
  assert.match(script, /data-cms-listing/);
  assert.match(script, /data-cms-item/);
  assert.doesNotMatch(legacyScript(), /__CMS__/);
});

test('SSR output and the browser runtime agree on the cart badge and the hidden state', async () => {
  const seed = normalizeSiteSeed({ version: 2, site: { language: 'nb', locale: 'nb-NO', currency: 'NOK' }, routes: V2.routes });
  for (const count of [0, 4]) {
    const html = fillPage('<html><body><a data-cms-slot="cart.link" href="/x"><b data-cms-slot="cart.count">9</b></a></body></html>', { kind: 'other', ctx: makeContext(seed, { cart: { count, total: null } }) }).html;
    const result = await run({ html, cookie: `asoldi_cart_count=${count}`, config: { ...V2, ssr: true } });
    assert.equal(result.records.length, 0, `count ${count}`);
  }
});

test('without window.__CMS__ a product index that holds a data-cms-listing is filled as it always was', async () => {
  const html = '<html><body data-asoldi-page-kind="product-index"><div data-cms-listing="limit=1"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">demo</b></div></div></body></html>';
  const names = async (script) => textOf((await run({ html, script, path: '/products' })).document, 'listing.item.name');
  assert.deepEqual(await names(legacyScript()), await names(contentRuntimeScript()));
  assert.ok((await names(contentRuntimeScript())).includes('Første'));
});

test('on a version 2 page that is not server-filled, catalog text and post html cannot become markup', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const html = '<html><body><div data-cms-item="product:first"><div data-cms-slot="product.description"></div></div></body></html>';
  const prior = PRODUCTS[0].description;
  PRODUCTS[0].description = evil;
  try {
    const result = await run({ html, config: { contract: 2 } });
    const box = result.document.querySelector('[data-cms-slot="product.description"]');
    assert.equal(box.querySelector('img'), null);
    assert.ok(box.textContent.includes('onerror'));
    const legacy = await run({ html, config: null });
    assert.equal(legacy.document.querySelector('[data-cms-slot="product.description"]').querySelector('img'), null, 'v1 does not fill pinned items');
  } finally {
    PRODUCTS[0].description = prior;
  }
});

test('a version 2 post body drops scripts, event handlers and javascript: links but keeps the text', async () => {
  const body = '<p onclick="x()">Hei <a href="javascript:alert(1)">lenke</a></p><script>alert(1)</script><img src="/ok.jpg" onerror="x()">';
  const html = '<html><body data-asoldi-page-kind="blog-post"><div data-cms-slot="post.body"></div></body></html>';
  const saved = POSTS[0].blocks;
  POSTS[0].blocks = [{ type: 'paragraph', html: body }];
  try {
    const result = await run({ html, path: '/blogg/forste', config: { contract: 2 } });
    const box = result.document.querySelector('[data-cms-slot="post.body"]');
    const text = box.innerHTML;
    assert.ok(box.textContent.includes('Hei'));
    assert.doesNotMatch(text, /onclick|onerror|javascript:|<script/i);
    assert.ok(text.includes('/ok.jpg'));
  } finally {
    POSTS[0].blocks = saved;
  }
});

test('a heading block renders as a heading and escaped text stays text', () => {
  const src = contentRuntimeScript();
  const start = src.indexOf('function postBody(post){');
  const end = src.indexOf('function coverUrl(post){');
  const fn = src.slice(start, end);
  const compact = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const postBody = new Function('V2', 'safeHtml', 'badUrl', 'compact', `${fn}; return postBody;`)(false, (html) => html, () => false, compact);
  const authored = normalizeBlockV2({ type: 'heading', level: 2, text: '&lt;img src=x onerror=alert(1)&gt;' });
  const hostile = postBody(publicPost({ id: 'p', title: 'T', slug: 't', status: 'published', blocks: [authored] }));
  assert.match(hostile, /<h2>/);
  assert.doesNotMatch(hostile, /<img\b[^>]*onerror/i);
  const plain = postBody(publicPost({
    id: 'p', title: 'T', slug: 't', status: 'published',
    blocks: [
      { type: 'heading', level: 2, text: 'Tegn' },
      { type: 'text', text: '<p>Se etter flekker.</p>' },
      { type: 'heading', level: 3, text: 'Mer' },
    ],
  }));
  assert.match(plain, /<h2[^>]*>Tegn<\/h2>/);
  assert.match(plain, /<h3[^>]*>Mer<\/h3>/);
  const raw = postBody({
    blocks: [
      { type: 'heading', level: 2, text: 'Fisk & chips' },
      { type: 'quote', text: "It's fresh" },
    ],
  });
  assert.match(raw, /<h2>Fisk & chips<\/h2>/);
  assert.match(raw, /<blockquote>It's fresh<\/blockquote>/);
  assert.doesNotMatch(raw, /<h2>[^<]*It's fresh/);
  const stored = postBody({
    blocks: [
      normalizeBlockV2({ type: 'heading', level: 2, text: 'Fisk & chips' }),
      normalizeBlockV2({ type: 'quote', text: "It's fresh" }),
    ],
  });
  assert.match(stored, /<h2>Fisk &amp; chips<\/h2>/);
  assert.match(stored, /<blockquote>It&#39;s fresh<\/blockquote>/);
  assert.doesNotMatch(stored, /&amp;amp;|&amp;#39/);
});
