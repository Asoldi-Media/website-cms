// Content head. Negative control: importing this module throws ERR_MODULE_NOT_FOUND on the base tree.
// A builder that ignored `seo.version` would also fail the version-1 case below: normalizeSiteSeed drops the block,
// and buildContentHead must return null for that seed (and for a cart page).
import test from 'node:test';
import assert from 'node:assert/strict';
import { indexHtml } from '../server/html-splice.js';
import { renderInShell } from '../server/page-shell.js';
import { normalizeSiteSeed } from '../server/site-seed.js';
import { applyHead, buildContentHead } from '../server/seo-head.js';

const BRAND = 'Fjord Lantern';

function seed(extra = {}) {
  return {
    version: 2,
    site: { name: 'Fjord Lantern', language: 'nb' },
    brand: { name: 'Fallback Brand' },
    routes: {},
    seo: {
      version: 1,
      canonicalOrigin: 'https://example.com',
      language: 'nb',
      brand: BRAND,
      organization: { name: 'Fjord Lantern', logo: '/media/logo.png' },
      content: {
        blogPost: { titleTemplate: '{title} | {brand}' },
        productPage: { titleTemplate: '{name} | {brand}' },
      },
      ...extra,
    },
  };
}

const post = {
  id: 'post-1',
  title: 'Morning light on the quay',
  slug: 'morning-light',
  status: 'published',
  publishedAt: '2026-03-01T09:00:00.000Z',
  createdAt: '2026-02-01T09:00:00.000Z',
  updatedAt: '2026-03-02T09:00:00.000Z',
  authorName: 'Ada Writer',
  excerpt: 'A short note about morning light.',
  featuredImage: '/media/quay.jpg',
  blocks: [{ type: 'image', url: '/media/skip.jpg' }, { type: 'text', text: '<p>Block text that must not win.</p>' }],
};

const product = {
  id: 'lamp',
  name: 'Brass lantern',
  price: 279.2,
  description: '<p>A small brass lantern for the table.</p>',
  imageUrl: '/media/lantern.jpg',
  sku: 'LAMP-1',
  brand: 'Fjord Lantern',
  category: { id: 'lights', name: 'Lights' },
  updatedAt: '2026-04-02T08:00:00.000Z',
};

const shell = '<!doctype html><html><head><title>Old</title><meta name="description" content="old"><meta name="robots" content="noindex"><link rel="canonical" href="https://old.example/"><meta property="og:title" content="Old"></head><body><p>Keep body</p></body></html>';

function ld(html) {
  const scripts = [...html.matchAll(/<script type="application\/ld\+json" data-cms-seo>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  const data = JSON.parse(scripts[0][1]);
  return Array.isArray(data) ? data : [data];
}

function attr(el, name) {
  const want = name.toLowerCase();
  for (const [key, value] of Object.entries(el.attribs || {})) {
    if (key.toLowerCase() === want) return String(value || '');
  }
  return '';
}

function isManaged(el) {
  const tag = String(el.tag || '').toLowerCase();
  if (tag === 'title') return true;
  if (tag === 'meta') {
    const name = attr(el, 'name').toLowerCase();
    const property = attr(el, 'property').toLowerCase();
    if (name === 'description' || name === 'robots') return true;
    return ['og:', 'twitter:', 'article:', 'product:'].some((prefix) => name.startsWith(prefix) || property.startsWith(prefix));
  }
  if (tag === 'link') return attr(el, 'rel').toLowerCase().split(/\s+/).includes('canonical');
  if (tag === 'script') return attr(el, 'type').toLowerCase() === 'application/ld+json';
  return false;
}

function inScope(index, el) {
  const head = index.elements.find((item) => item.tag === 'head');
  const body = index.elements.find((item) => item.tag === 'body');
  if (head) return el !== head && index.within(el, head);
  if (body) return el.openStart < body.openStart;
  return true;
}

/** Bytes with the managed head tags removed, so a splice that touches anything else fails the compare. */
function unmanaged(html) {
  const index = indexHtml(html);
  const ranges = index.elements.filter((el) => isManaged(el) && inScope(index, el)).map((el) => [el.openStart, el.end]);
  ranges.sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of ranges) {
    out += html.slice(cursor, start);
    cursor = end;
  }
  return out + html.slice(cursor);
}

function scoped(html, tag) {
  const index = indexHtml(html);
  return index.elements.filter((el) => el.tag === tag && isManaged(el) && inScope(index, el));
}

test('blog and product heads carry the entity title, canonical, description, robots and JSON-LD', () => {
  const blog = buildContentHead({ kind: 'blog-post', entity: post, seed: seed() });
  assert.ok(blog);
  assert.equal(blog.title, `${post.title} | ${BRAND}`);
  assert.equal(blog.canonical, 'https://example.com/blogg/morning-light');
  assert.equal(blog.description, 'A short note about morning light.');
  assert.equal(blog.robots, 'index,follow');
  const blogHtml = applyHead(shell, blog);
  assert.equal(blogHtml.includes('<p>Keep body</p>'), true);
  assert.equal((blogHtml.match(/<meta name="description"/g) || []).length, 1);
  assert.equal((blogHtml.match(/<meta name="robots"/g) || []).length, 1);
  assert.equal((blogHtml.match(/<link rel="canonical"/g) || []).length, 1);
  assert.equal((blogHtml.match(/<title>/g) || []).length, 1);
  const blogLd = ld(blogHtml);
  const posting = blogLd.find((row) => row['@type'] === 'BlogPosting');
  assert.equal(posting.headline, post.title);
  assert.equal(posting.datePublished, post.publishedAt);
  assert.equal(posting.author['@type'], 'Organization');
  assert.equal(posting.author.name, 'Fjord Lantern');
  assert.equal(posting.publisher['@type'], 'Organization');
  assert.equal(posting.publisher.logo['@type'], 'ImageObject');
  assert.equal(posting.publisher.logo.url, 'https://example.com/media/logo.png');
  assert.equal(posting.mainEntityOfPage['@id'], blog.canonical);
  assert.equal(posting.image, 'https://example.com/media/quay.jpg');
  const crumbs = blogLd.find((row) => row['@type'] === 'BreadcrumbList');
  assert.deepEqual(crumbs.itemListElement.map((row) => row.name), ['Hjem', 'Blogg', post.title]);

  const exVat = { currency: 'nok', country: 'NO', seller: { vatRegistered: true }, tax: { pricesIncludeTax: false, rates: [{ country: 'NO', taxClass: 'standard', rate: 25 }] } };
  const goods = buildContentHead({ kind: 'product-page', entity: product, seed: seed(), shop: exVat });
  const goodsHtml = applyHead(shell, goods);
  const offer = ld(goodsHtml).find((row) => row['@type'] === 'Product');
  assert.equal(offer.name, product.name);
  assert.equal(offer.offers.price, '349.00');
  assert.equal(offer.offers.priceCurrency, 'NOK');
  assert.equal(offer.offers.availability, 'https://schema.org/InStock');
  assert.equal(offer.offers.url, 'https://example.com/produkter/lamp');
  assert.equal(goods.canonical, offer.offers.url);
  assert.equal(goodsHtml.includes(`<title>${goods.title}</title>`), true);
  const goodsCrumbs = ld(goodsHtml).find((row) => row['@type'] === 'BreadcrumbList');
  assert.deepEqual(goodsCrumbs.itemListElement.map((row) => row.name), ['Hjem', 'Produkter', 'Lights', 'Brass lantern']);

  const included = buildContentHead({ kind: 'product-page', entity: product, seed: seed(), shop: { currency: 'nok', country: 'NO', seller: { vatRegistered: true }, tax: { pricesIncludeTax: true } } });
  assert.equal(included.jsonLd[0].offers.price, '279.20');
  const unregistered = buildContentHead({ kind: 'product-page', entity: product, seed: seed(), shop: { currency: 'nok', country: 'NO', seller: { vatRegistered: false }, tax: { pricesIncludeTax: false, rates: [{ country: 'NO', taxClass: 'standard', rate: 25 }] } } });
  assert.equal(unregistered.jsonLd[0].offers.price, '279.20');
  assert.equal(unregistered.jsonLd[0].offers.priceCurrency, 'NOK');
});

test('title template keeps the brand, listings list public items, and a non-indexable host is noindex', () => {
  const longTitle = 'M'.repeat(80);
  const fitted = buildContentHead({ kind: 'blog-post', entity: { ...post, title: longTitle }, seed: seed() });
  assert.equal(fitted.title.endsWith(BRAND), true);
  assert.equal(fitted.title.includes('…'), true);
  assert.equal(fitted.title.includes(longTitle), false);
  assert.ok(fitted.title.length <= 60);

  const hugeBrand = 'B'.repeat(50);
  const oversized = buildContentHead({
    kind: 'blog-post',
    entity: { ...post, title: 'M'.repeat(40) },
    seed: seed({ brand: hugeBrand, organization: { name: hugeBrand }, content: { blogPost: { titleTemplate: '{brand}: {title}' } } }),
  });
  assert.equal(oversized.title.startsWith(`${hugeBrand}: `), true);
  assert.equal(oversized.title.includes('…'), true);

  const personSeed = seed();
  delete personSeed.seo.organization;
  personSeed.seo.brand = '';
  const person = buildContentHead({ kind: 'blog-post', entity: post, seed: personSeed });
  assert.equal(person.jsonLd[0].author['@type'], 'Person');
  assert.equal(person.jsonLd[0].author.name, 'Ada Writer');

  const fromBlock = buildContentHead({ kind: 'blog-post', entity: { ...post, excerpt: '', seo: { description: '  Chosen   description.  ' } }, seed: seed() });
  assert.equal(fromBlock.description, 'Chosen description.');
  const blockOnly = buildContentHead({ kind: 'blog-post', entity: { ...post, excerpt: '' }, seed: seed() });
  assert.equal(blockOnly.description, 'Block text that must not win.');
  const clipped = buildContentHead({ kind: 'blog-post', entity: { ...post, excerpt: `${'word '.repeat(50)}end` }, seed: seed() });
  assert.ok(clipped.description.length <= 160);
  assert.equal(clipped.description.endsWith('…'), true);

  const bareIndex = buildContentHead({ kind: 'blog-index', entity: { items: [] }, seed: seed() });
  assert.equal(bareIndex.jsonLd.some((row) => row['@type'] === 'ItemList'), false);
  assert.equal(bareIndex.jsonLd.find((row) => row['@type'] === 'BreadcrumbList').itemListElement[1].name, 'Blogg');
  const listing = buildContentHead({
    kind: 'blog-index',
    entity: { title: 'Journal', items: [{ title: 'Live', slug: 'live', status: 'published' }, { title: 'Hidden', slug: 'hidden', status: 'draft' }] },
    seed: seed(),
  });
  const list = listing.jsonLd.find((row) => row['@type'] === 'ItemList');
  assert.equal(list.itemListElement.length, 1);
  assert.equal(list.itemListElement[0].url, 'https://example.com/blogg/live');
  assert.equal(list.itemListElement[0].name, 'Live');
  const trail = listing.jsonLd.find((row) => row['@type'] === 'BreadcrumbList');
  assert.equal(listing.title, `Journal | ${BRAND}`);
  assert.deepEqual(trail.itemListElement.map((row) => row.name), ['Hjem', 'Blogg']);

  const hidden = buildContentHead({ kind: 'blog-post', entity: post, seed: seed(), hostIndexable: false });
  assert.equal(hidden.robots, 'noindex');
  const page = buildContentHead({ kind: 'blog-post', entity: post, seed: seed({ pages: [{ route: '/blogg/morning-light', indexable: false }] }) });
  assert.equal(page.robots, 'noindex,follow');

  const noRoutes = { ...seed() };
  delete noRoutes.routes;
  const v1Path = buildContentHead({ kind: 'product-page', entity: product, seed: noRoutes });
  assert.equal(v1Path.canonical, 'https://example.com/products/lamp');

  const yen = buildContentHead({ kind: 'product-page', entity: { ...product, price: 349 }, seed: seed({ language: 'en' }), shop: { currency: 'jpy', country: 'JP', seller: { vatRegistered: false } } });
  assert.equal(yen.jsonLd[0].offers.price, '349');
  assert.equal(yen.jsonLd[0].offers.priceCurrency, 'JPY');

  const many = buildContentHead({
    kind: 'product-page',
    entity: {
      ...product,
      variants: [
        { id: 'a', sku: 'A', price: 10, enabled: true, stockQty: 0 },
        { id: 'b', sku: 'B', price: 12, enabled: true, stockQty: 0 },
      ],
      backorders: 'yes',
      images: [{ url: '/a.jpg' }, { url: 'https://cdn.example/b.jpg' }],
    },
    seed: seed(),
  });
  assert.equal(Array.isArray(many.jsonLd[0].offers), true);
  assert.equal(many.jsonLd[0].offers[0].availability, 'https://schema.org/BackOrder');
  assert.deepEqual(many.jsonLd[0].image, ['https://example.com/a.jpg', 'https://cdn.example/b.jpg']);
  const quiet = buildContentHead({ kind: 'product-page', entity: { ...product, contactInsteadOfPrice: true }, seed: seed() });
  assert.equal(quiet.jsonLd[0].offers, undefined);
  const sold = buildContentHead({ kind: 'product-page', entity: { ...product, soldOut: true }, seed: seed() });
  assert.equal(sold.jsonLd[0].offers.availability, 'https://schema.org/OutOfStock');
  const sale = buildContentHead({ kind: 'product-page', entity: { ...product, salePrice: 200, saleTo: '2026-12-31T00:00:00.000Z' }, seed: seed(), shop: exVatShop() });
  assert.equal(sale.jsonLd[0].offers.priceValidUntil, '2026-12-31');
});

function exVatShop() {
  return { currency: 'nok', country: 'NO', seller: { vatRegistered: true }, tax: { pricesIncludeTax: false, rates: [{ country: 'NO', taxClass: 'standard', rate: 25 }] } };
}

test('a version 1 seed and a version 2 seed without seo produce no head', () => {
  const v1 = normalizeSiteSeed({ version: 1, site: { name: 'Fjord Lantern' }, seo: { version: 1, canonicalOrigin: 'https://example.com', brand: BRAND } });
  assert.equal(v1.seo, undefined);
  assert.equal(buildContentHead({ kind: 'blog-post', entity: post, seed: v1 }), null);
  assert.equal(buildContentHead({ kind: 'product-page', entity: product, seed: { version: 2, site: { name: 'Fjord Lantern' } } }), null);
  assert.equal(buildContentHead({ kind: 'cart', entity: product, seed: seed() }), null);
});

test('applyHead rewrites ten head shapes once and leaves every other byte alone', () => {
  const head = {
    title: 'Northwind Pantry',
    description: 'Fresh goods from the coast',
    canonical: 'https://example.com/about',
    robots: 'index,follow',
    ogTags: [{ property: 'og:title', content: 'Northwind Pantry' }, { property: 'og:description', content: 'Fresh goods from the coast' }],
    jsonLd: [{ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Northwind Pantry' }, { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [] }],
  };
  const pages = [
    '<HTML><HEAD><TITLE>Old</TITLE><META NAME="DESCRIPTION" CONTENT="D"><META property="OG:TITLE" content="X"><META name="twitter:card" content="summary"></HEAD><BODY>BODY1</BODY></HTML>',
    '<html><head><meta name=description content=old><title>T</title></head><body>BODY2</body></html>',
    "<html><head><meta name='description' content='old'><link rel='canonical' href='https://old.example/'></head><body>BODY3</body></html>",
    '<html><head><meta name="robots" content="noindex" /><meta name="description" content="a" /></head><body>BODY4</body></html>',
    '<html><head><meta name="description" content="one"><meta name="description" content="two"><title>T</title></head><body>BODY5</body></html>',
    '<html><head lang="nb" data-x="1"><title>T</title></head><body><script type="application/ld+json">{"@type":"Thing"}</script>BODY6</body></html>',
    '<html><head><!-- <title>keep</title> --><title>T</title></head><body>BODY7</body></html>',
    '<html><head><script>var s = "<title>keep</title>";</script><title>T</title></head><body>BODY8</body></html>',
    '\uFEFF<!doctype html>\r\n<html>\r\n<head>\r\n<title>T</title>\r\n</head>\r\n<body>BODY9\r\n</body>\r\n</html>',
    '<!doctype html><html><script type="application/ld+json">{"@graph":[{"@type":"WebSite"}]}</script><title>T</title><body><svg><title>icon</title></svg>BODY10</body></html>',
  ];
  for (const html of pages) {
    const once = applyHead(html, head);
    const twice = applyHead(once, head);
    assert.equal(twice, once);
    assert.equal(unmanaged(once), unmanaged(html));
    const bodyAt = html.search(/<body\b/i);
    assert.equal(once.slice(once.search(/<body\b/i)), html.slice(bodyAt));
    assert.equal(scoped(once, 'title').length, 1);
    assert.equal(scoped(once, 'meta').filter((el) => attr(el, 'name').toLowerCase() === 'description').length, 1);
    assert.equal(scoped(once, 'meta').filter((el) => attr(el, 'name').toLowerCase() === 'robots').length, 1);
    assert.equal(scoped(once, 'link').length, 1);
    assert.equal(scoped(once, 'script').filter((el) => 'data-cms-seo' in el.attribs).length, 1);
    const parsed = ld(once);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]['@type'], 'WebSite');
  }
  const comment = applyHead(pages[6], head);
  assert.equal(comment.includes('<!-- <title>keep</title> -->'), true);
  const script = applyHead(pages[7], head);
  assert.equal(script.includes('"<title>keep</title>"'), true);
  const loose = applyHead(pages[9], head);
  assert.equal(loose.includes('<svg><title>icon</title></svg>'), true);
  assert.equal(loose.includes('@graph'), false);
  assert.equal(loose.includes('data-x'), false);
  const keptAttr = applyHead(pages[5], head);
  assert.equal(keptAttr.includes('data-x="1"'), true);
  assert.equal(keptAttr.includes('{"@type":"Thing"}'), true);
  assert.equal(applyHead(shell, null), shell);
  assert.equal(applyHead(shell, 'nope'), shell);
  const unsafe = applyHead('<html><head></head><body>B</body></html>', { ...head, canonical: 'javascript:alert(1)' });
  assert.equal(unsafe.includes('canonical'), false);
  const noBody = '<!doctype html><title>T</title><meta name="description" content="d"><p>x</p><svg><title>icon</title></svg>';
  const noBodyOnce = applyHead(noBody, head);
  assert.equal(applyHead(noBodyOnce, head), noBodyOnce);
  assert.equal((noBodyOnce.match(/<title>/g) || []).length, 2);
  assert.equal(noBodyOnce.includes('<title>Northwind Pantry</title>'), true);
  assert.equal(noBodyOnce.includes('<p>x</p><svg><title>icon</title></svg>'), true);
});

test('a blog category archive uses its own title, canonical and CollectionPage, and a thin list is noindex', () => {
  const posts = [
    { title: 'Harbor notes', slug: 'harbor-notes', status: 'published' },
    { title: 'Cedar bench', slug: 'cedar-bench', status: 'published' },
    { title: 'Secret glaze', slug: 'secret-glaze', status: 'draft' },
  ];
  const category = { id: 'workshop', slug: 'workshop', name: 'Workshop', items: posts };
  const head = buildContentHead({ kind: 'blog-category', entity: category, seed: seed() });
  const index = buildContentHead({ kind: 'blog-index', entity: { title: 'Journal', items: posts }, seed: seed() });
  assert.equal(head.title, `Workshop | ${BRAND}`);
  assert.equal(head.description, 'Innlegg i Workshop');
  assert.equal(head.canonical, 'https://example.com/blogg/kategori/workshop');
  assert.equal(head.robots, 'index,follow');
  assert.notEqual(head.canonical, index.canonical);
  assert.equal((head.jsonLd.filter((row) => row['@type'] === 'ItemList')).length, 0);
  const page = head.jsonLd.find((row) => row['@type'] === 'CollectionPage');
  assert.equal(page.name, 'Workshop');
  assert.equal(page.url, head.canonical);
  assert.equal(page.mainEntity['@type'], 'ItemList');
  assert.deepEqual(page.mainEntity.itemListElement.map((row) => ({ position: row.position, name: row.name, url: row.url })), [
    { position: 1, name: 'Harbor notes', url: 'https://example.com/blogg/harbor-notes' },
    { position: 2, name: 'Cedar bench', url: 'https://example.com/blogg/cedar-bench' },
  ]);
  const crumbs = head.jsonLd.find((row) => row['@type'] === 'BreadcrumbList');
  assert.deepEqual(crumbs.itemListElement.map((row) => row.name), ['Hjem', 'Blogg', 'Workshop']);
  assert.equal(crumbs.itemListElement[1].item, index.canonical);
  assert.equal(crumbs.itemListElement[2].item, head.canonical);

  const named = seed({
    content: {
      blogPost: { titleTemplate: '{title} | {brand}' },
      productPage: { titleTemplate: '{name} | {brand}' },
      blogCategory: { titleTemplate: '{brand}: {name}' },
    },
  });
  const custom = buildContentHead({ kind: 'blog-category', entity: category, seed: named });
  assert.equal(custom.title, `${BRAND}: Workshop`);
  assert.equal(custom.description, 'Innlegg i Workshop');
  const englishSeed = seed();
  englishSeed.seo.language = 'en';
  englishSeed.site.language = 'en';
  assert.equal(buildContentHead({ kind: 'blog-category', entity: category, seed: englishSeed }).description, 'Posts in Workshop');

  const thin = buildContentHead({ kind: 'blog-category', entity: { ...category, items: [posts[0]] }, seed: seed() });
  assert.equal(thin.robots, 'noindex,follow');
  assert.equal(thin.canonical, 'https://example.com/blogg/kategori/workshop');
  const empty = buildContentHead({ kind: 'blog-category', entity: { ...category, items: [] }, seed: seed() });
  assert.equal(empty.robots, 'noindex,follow');
  assert.equal(empty.jsonLd.find((row) => row['@type'] === 'CollectionPage').mainEntity, undefined);
  const later = new Date(Date.now() + 86400000).toISOString();
  const waiting = buildContentHead({
    kind: 'blog-category',
    entity: {
      ...category,
      items: [posts[0], { title: 'Later note', slug: 'later-note', status: 'scheduled', scheduledAt: later }],
    },
    seed: seed(),
  });
  assert.equal(waiting.robots, 'noindex,follow');

  const paged = buildContentHead({
    kind: 'blog-category',
    entity: { ...category, page: 2, postCount: 2, items: [posts[1]] },
    seed: seed(),
  });
  assert.equal(paged.canonical, 'https://example.com/blogg/kategori/workshop?page=2');
  assert.notEqual(paged.canonical, index.canonical);
  assert.equal(paged.robots, 'index,follow');
  assert.equal(paged.jsonLd.find((row) => row['@type'] === 'CollectionPage').mainEntity.itemListElement.length, 1);
  assert.equal(paged.jsonLd.find((row) => row['@type'] === 'BreadcrumbList').itemListElement[1].item, 'https://example.com/blogg');
  const indexPaged = buildContentHead({ kind: 'blog-index', entity: { items: posts, page: 2 }, seed: seed() });
  assert.equal(indexPaged.canonical, 'https://example.com/blogg?page=2');

  const forced = buildContentHead({ kind: 'blog-category', entity: category, seed: seed(), path: '/blogg' });
  assert.equal(forced.canonical, 'https://example.com/blogg/kategori/workshop');
  const described = buildContentHead({
    kind: 'blog-category',
    entity: { ...category, seo: { description: 'Notes from the bench.' } },
    seed: seed(),
  });
  assert.equal(described.description, 'Notes from the bench.');
  const hidden = buildContentHead({ kind: 'blog-category', entity: { ...category, items: [] }, seed: seed(), hostIndexable: false });
  assert.equal(hidden.robots, 'noindex');
});

test('applyHead works as the page shell head writer: one set of head tags on the neutral shell', () => {
  const site = normalizeSiteSeed(seed());
  const head = buildContentHead({ kind: 'blog-post', entity: post, seed: site });
  const { html } = renderInShell({ seed: site, body: '<p>Post body</p>', head, kind: 'blog-post', applyHead });
  const index = indexHtml(html);
  const inHead = (test) => index.elements.filter((el) => test(el) && inScope(index, el)).length;
  assert.equal(inHead((el) => el.tag === 'title'), 1);
  assert.equal(inHead((el) => el.tag === 'meta' && attr(el, 'name') === 'description'), 1);
  assert.equal(inHead((el) => el.tag === 'meta' && attr(el, 'name') === 'robots'), 1);
  assert.equal(inHead((el) => el.tag === 'link' && attr(el, 'rel') === 'canonical'), 1);
  assert.equal(inHead((el) => el.tag === 'script' && attr(el, 'type') === 'application/ld+json'), 1);
  assert.equal(html.includes(`<link rel="canonical" href="${head.canonical}">`), true);
  assert.equal(html.includes('<p>Post body</p>'), true);
  // Negative control: without a head the shell keeps its own title only, and there is no data-cms-seo script.
  const bare = renderInShell({ seed: site, body: '<p>Post body</p>', kind: 'blog-post', applyHead }).html;
  assert.equal(bare.includes('data-cms-seo'), false);
});
