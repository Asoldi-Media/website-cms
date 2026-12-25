// Blog category archive: one route key, five language paths, and a page of that category's public posts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_KINDS, ROUTE_KEYS } from '../server/capabilities.js';
import { DEFAULT_ROUTES, buildPath, computeSiteRoutes, matchRoute, resolveRoutes } from '../server/routes-map.js';
import { normalizeSiteSeed } from '../server/site-seed.js';
import { blogCategoriesWithPosts, blogIndexFragment } from '../server/content-fragments.js';
import { withTrackerSite, trackerSeed } from './_tracker-site.js';

const PRIOR_ROUTE_KEYS = Object.freeze([
  'productIndex',
  'product',
  'productCategory',
  'blogIndex',
  'blogPost',
  'cart',
  'checkout',
  'orderConfirmation',
  'account',
  'booking',
  'notFound',
  'legalTerms',
  'legalPrivacy',
  'legalCookies',
  'partners',
]);

const CATEGORY_PATHS = Object.freeze({
  nb: '/blogg/kategori/:slug',
  en: '/blog/category/:slug',
  sv: '/blogg/kategori/:slug',
  da: '/blog/kategori/:slug',
  de: '/blog/kategorie/:slug',
});

const posts = [
  { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
  { title: 'Cedar bench', slug: 'cedar-bench', categories: ['Field Notes'], status: 'published', publishedAt: '2026-04-04T08:00:00.000Z' },
  { title: 'Secret glaze', slug: 'secret-glaze', categories: ['workshop'], status: 'draft' },
];

function titles(html) {
  return [...html.matchAll(/<h2><a [^>]*>([^<]+)<\/a><\/h2>/g)].map((match) => match[1]);
}

test('blogCategory is appended and the five language paths resolve', () => {
  assert.deepEqual(ROUTE_KEYS.slice(0, PRIOR_ROUTE_KEYS.length), [...PRIOR_ROUTE_KEYS]);
  assert.equal(ROUTE_KEYS[PRIOR_ROUTE_KEYS.length], 'blogCategory');
  assert.equal(ROUTE_KEYS.length, PRIOR_ROUTE_KEYS.length + 1);
  assert.equal(PAGE_KINDS.includes('blog-category'), true);
  assert.equal(PAGE_KINDS.indexOf('blog-category'), PAGE_KINDS.lastIndexOf('blog-category'));
  const active = { hasStrings: () => true };
  for (const [lang, path] of Object.entries(CATEGORY_PATHS)) {
    assert.equal(DEFAULT_ROUTES[lang].blogCategory, path, lang);
    const resolved = resolveRoutes({ version: 2, site: { language: lang }, routes: {} }, active);
    assert.equal(resolved.blogCategory, path, lang);
    assert.equal(buildPath('blogCategory', { slug: 'workshop' }, resolved), path.replace(':slug', 'workshop'), lang);
    assert.deepEqual(matchRoute(path.replace(':slug', 'workshop'), resolved), { key: 'blogCategory', params: { slug: 'workshop' } });
  }
  assert.deepEqual(matchRoute('/blogg/harbor-notes', DEFAULT_ROUTES.nb), { key: 'blogPost', params: { slug: 'harbor-notes' } });
  assert.equal(buildPath('blogCategory', {}, DEFAULT_ROUTES.nb), null);
  assert.equal(resolveRoutes({ version: 2, site: { language: 'sv' }, routes: {} }).blogCategory, CATEGORY_PATHS.en);
  const fromPage = computeSiteRoutes({
    language: 'nb',
    pages: [{ route: '/journal/emne/notes', kind: 'blog-category' }],
  });
  assert.equal(fromPage.routes.blogCategory, '/journal/emne/:slug');
  assert.equal(fromPage.collisions.some((row) => row.key === 'blogCategory'), false);
  const blocked = computeSiteRoutes({
    language: 'nb',
    pages: [{ route: '/blogg/kategori/notes', kind: 'services' }],
  });
  assert.equal(blocked.routes.blogCategory, undefined);
  assert.ok(blocked.collisions.some((row) => row.key === 'blogCategory' && row.reason === 'page'));
});

test('an archive lists only the public posts of that category', async () => {
  await withTrackerSite(async ({ get }) => {
    const workshop = await get('/blogg/kategori/workshop');
    assert.equal(workshop.status, 200);
    assert.match(workshop.text, /<h1>Kategori: Workshop<\/h1>/);
    assert.match(workshop.text, /data-cms-page-kind="blog-category"/);
    assert.match(workshop.text, /name="robots" content="noindex,follow"/);
    assert.deepEqual(titles(workshop.text), ['Harbor notes']);
    assert.equal(workshop.text.includes('Cedar bench'), false);
    assert.equal(workshop.text.includes('Secret glaze'), false);
    assert.equal(workshop.text.includes('cms-pager'), false);

    const notes = await get('/blogg/kategori/field-notes');
    assert.equal(notes.status, 200);
    assert.match(notes.text, /<h1>Kategori: Field notes<\/h1>/);
    assert.deepEqual(titles(notes.text), ['Cedar bench']);
    assert.equal(notes.text.includes('Harbor notes'), false);

    const missing = await get('/blogg/kategori/missing-bay');
    assert.equal(missing.status, 404);
    assert.match(missing.text, /Siden ble ikke funnet/);
    assert.equal(missing.text.includes('Harbor notes'), false);

    const index = await get('/blogg');
    assert.equal(index.status, 200);
    assert.equal(index.text.includes('/blogg/kategori/'), false);
  }, { seed: trackerSeed(), posts });
});

test('category links point at the archive, and the archive uses the blog pager', async () => {
  const paged = [
    { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
    { title: 'Cedar bench', slug: 'cedar-bench', categories: ['workshop'], status: 'published', publishedAt: '2026-01-01T08:00:00.000Z' },
    { title: 'Kelp harvest', slug: 'kelp-harvest', categories: ['field-notes'], status: 'published', publishedAt: '2026-05-05T08:00:00.000Z' },
  ];
  await withTrackerSite(async ({ get }) => {
    const indexPages = [];
    for (let n = 1; n <= 3; n += 1) {
      const page = await get(n === 1 ? '/blogg' : `/blogg?page=${n}`);
      assert.equal(page.status, 200, `index page ${n}`);
      indexPages.push(page.text);
    }
    const index = indexPages.join('\n');
    assert.match(index, /href="\/blogg\/kategori\/workshop"/);
    assert.match(index, /href="\/blogg\/kategori\/field-notes"/);
    const post = await get('/blogg/harbor-notes');
    assert.equal(post.status, 200);
    assert.match(post.text, /href="\/blogg\/kategori\/workshop"/);
    const first = await get('/blogg/kategori/workshop');
    assert.equal(first.status, 200);
    assert.equal((first.text.match(/class="cms-post"/g) || []).length, 1);
    assert.match(first.text, /rel="next" href="\/blogg\/kategori\/workshop\?page=2"/);
    const second = await get('/blogg/kategori/workshop?page=2');
    assert.equal(second.status, 200);
    assert.match(second.text, /rel="prev" href="\/blogg\/kategori\/workshop"/);
    assert.equal(second.text.includes('rel="next"'), false);
    const seen = new Set([...titles(first.text), ...titles(second.text)]);
    assert.deepEqual([...seen].sort(), ['Cedar bench', 'Harbor notes']);
    assert.equal(first.text.includes('Kelp harvest') || second.text.includes('Kelp harvest'), false);
    assert.equal((await get('/blogg/kategori/workshop?page=3')).status, 404);
    assert.equal((await get('/blogg/kategori/workshop?page=0')).status, 404);
    const other = await get('/blogg/kategori/field-notes');
    assert.equal(other.status, 200);
    assert.deepEqual(titles(other.text), ['Kelp harvest']);
    assert.equal(other.text.includes('cms-pager'), false);
  }, { seed: trackerSeed({ blog: { pageSize: 1, categoryLinks: true } }), posts: paged });
});

test('the archive head names the category, canonicalizes to its own url, and noindexes a thin list', async () => {
  const origin = 'https://example.invalid';
  const host = { headers: { host: 'example.invalid' } };
  const seoPosts = [
    { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
    { title: 'Cedar bench', slug: 'cedar-bench', categories: ['workshop', 'field-notes'], status: 'published', publishedAt: '2026-04-04T08:00:00.000Z' },
  ];
  await withTrackerSite(async ({ get }) => {
    const canonical = (html) => (/<link[^>]+rel="canonical"[^>]+href="([^"]*)"/i.exec(html) || [])[1] || '';
    const robots = (html) => (/<meta[^>]+name="robots"[^>]+content="([^"]*)"/i.exec(html) || [])[1] || '';
    const ld = (html) => {
      const match = /<script type="application\/ld\+json" data-cms-seo>([\s\S]*?)<\/script>/.exec(html);
      assert.ok(match);
      const data = JSON.parse(match[1]);
      return Array.isArray(data) ? data : [data];
    };
    const first = await get('/blogg/kategori/workshop', host);
    assert.equal(first.status, 200);
    assert.match(first.text, /<title>Workshop \| Northwind Pantry<\/title>/);
    assert.match(first.text, /name="description" content="Innlegg i Workshop"/);
    assert.equal(canonical(first.text), `${origin}/blogg/kategori/workshop`);
    assert.equal((first.text.match(/rel="canonical"/g) || []).length, 1);
    assert.equal(robots(first.text), 'index,follow');
    const pageLd = ld(first.text);
    const collection = pageLd.find((row) => row['@type'] === 'CollectionPage');
    assert.equal(collection.url, `${origin}/blogg/kategori/workshop`);
    assert.equal(collection.mainEntity['@type'], 'ItemList');
    assert.equal(collection.mainEntity.itemListElement.length, 1);
    assert.equal(collection.mainEntity.itemListElement[0].position, 1);
    assert.equal(collection.mainEntity.itemListElement[0].name, titles(first.text)[0]);
    const crumbs = pageLd.find((row) => row['@type'] === 'BreadcrumbList');
    assert.deepEqual(crumbs.itemListElement.map((row) => row.name), ['Hjem', 'Blogg', 'Workshop']);
    assert.equal(crumbs.itemListElement[1].item, `${origin}/blogg`);
    const index = await get('/blogg', host);
    assert.equal(canonical(index.text), `${origin}/blogg`);
    assert.notEqual(canonical(first.text), canonical(index.text));
    const second = await get('/blogg/kategori/workshop?page=2', host);
    assert.equal(second.status, 200);
    assert.equal(canonical(second.text), `${origin}/blogg/kategori/workshop?page=2`);
    assert.notEqual(canonical(second.text), canonical(index.text));
    assert.equal(robots(second.text), 'index,follow');
    assert.equal(ld(second.text).find((row) => row['@type'] === 'CollectionPage').mainEntity.itemListElement.length, 1);
    const thin = await get('/blogg/kategori/field-notes', host);
    assert.equal(thin.status, 200);
    assert.equal(robots(thin.text), 'noindex,follow');
    assert.equal(canonical(thin.text), `${origin}/blogg/kategori/field-notes`);
    assert.notEqual(canonical(thin.text), canonical(index.text));
    const missing = await get('/blogg/kategori/missing-bay', host);
    assert.equal(missing.status, 404);
  }, {
    seed: trackerSeed({
      blog: { pageSize: 1 },
      seo: {
        version: 1,
        canonicalOrigin: origin,
        brand: 'Northwind Pantry',
        language: 'nb',
        content: { blogCategory: { titleTemplate: '{name} | {brand}' } },
      },
    }),
    posts: seoPosts,
  });
});

test('a version 2 blog block defaults categoryLinks to true, an explicit false stays false, and an old seed that omits it is unchanged', () => {
  const fresh = normalizeSiteSeed({ version: 2, blog: {} });
  assert.deepEqual(fresh.blog, { categoryLinks: true });
  const sized = normalizeSiteSeed({ version: 2, blog: { pageSize: 12 } });
  assert.deepEqual(sized.blog, { pageSize: 12, categoryLinks: true });
  const on = normalizeSiteSeed({ version: 2, blog: { categoryLinks: true, pageSize: 12 } });
  assert.equal(on.blog.categoryLinks, true);

  const off = normalizeSiteSeed({ version: 2, blog: { categoryLinks: false } });
  assert.deepEqual(off.blog, { categoryLinks: false });
  const offSized = normalizeSiteSeed({ version: 2, blog: { categoryLinks: false, pageSize: 8 } });
  assert.deepEqual(offSized.blog, { pageSize: 8, categoryLinks: false });

  const word = normalizeSiteSeed({ version: 2, blog: { categoryLinks: 'yes', pageSize: 4 } });
  assert.deepEqual(word.blog, { pageSize: 4 });
  const number = normalizeSiteSeed({ version: 2, blog: { categoryLinks: 1 } });
  assert.equal(number.blog, undefined);

  const bare = normalizeSiteSeed({ version: 2, site: { name: 'Old Harbor' }, pages: [{ route: '/blogg', kind: 'blog-index' }] });
  assert.equal(bare.blog, undefined);
  const migrated = normalizeSiteSeed({
    version: 2,
    site: { language: 'nb' },
    pages: [{ route: '/blogg/notat', kind: 'blog-post' }],
    routes: { blogIndex: '/blogg', blogPost: '/blogg/:slug' },
  });
  assert.equal(migrated.blog, undefined);
  const v1 = normalizeSiteSeed({ version: 1, blog: { categoryLinks: true, pageSize: 10 } });
  assert.equal(v1.blog, undefined);
  const unversioned = normalizeSiteSeed({ blog: { categoryLinks: false } });
  assert.equal(unversioned.blog, undefined);
});

test('the archive answers only the stored category slug', async () => {
  const rows = [
    { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
    { title: 'Blank mark', slug: 'blank-mark', categories: ['!!!'], status: 'published', publishedAt: '2026-03-03T08:00:00.000Z' },
    { title: 'River note', slug: 'river-note', categories: ['nyhå'], status: 'published', publishedAt: '2026-03-04T08:00:00.000Z' },
  ];
  await withTrackerSite(async ({ get }) => {
    const exact = await get('/blogg/kategori/workshop');
    assert.equal(exact.status, 200);
    assert.deepEqual(titles(exact.text), ['Harbor notes']);

    const folded = await get('/blogg/kategori/Workshop');
    assert.equal(folded.status, 301);
    assert.equal(folded.headers.get('location'), '/blogg/kategori/workshop');
    const paged = await get('/blogg/kategori/Workshop?page=2');
    assert.equal(paged.status, 301);
    assert.equal(paged.headers.get('location'), '/blogg/kategori/workshop?page=2');

    const hyphen = await get('/blogg/kategori/workshop---');
    assert.equal(hyphen.status, 404);
    assert.match(hyphen.text, /Siden ble ikke funnet/);
    const absent = await get('/blogg/kategori/Missing');
    assert.equal(absent.status, 404);
    assert.match(absent.text, /Siden ble ikke funnet/);

    const bang = await get('/blogg/kategori/!!!');
    assert.equal(bang.status, 404);
    assert.match(bang.text, /Siden ble ikke funnet/);
    const postSlug = await get('/blogg/kategori/post');
    assert.equal(postSlug.status, 200);
    assert.deepEqual(titles(postSlug.text), ['Blank mark']);

    const marked = await get(`/blogg/kategori/${encodeURIComponent('nyhå')}`);
    assert.equal(marked.status, 404);
    assert.match(marked.text, /Siden ble ikke funnet/);
    const stored = await get('/blogg/kategori/nyh');
    assert.equal(stored.status, 200);
    assert.deepEqual(titles(stored.text), ['River note']);
  }, { seed: trackerSeed(), posts: rows });
});

test('a trailing slash on a category archive path is handled like the other blog paths', async () => {
  await withTrackerSite(async ({ get }) => {
    const index = await get('/blogg');
    const indexSlash = await get('/blogg/');
    assert.equal(index.status, 200);
    assert.equal(indexSlash.status, index.status);
    assert.equal(indexSlash.headers.get('location'), null);
    const plain = await get('/blogg/kategori/workshop');
    const slash = await get('/blogg/kategori/workshop/');
    assert.notEqual(slash.status, 500);
    assert.equal(slash.status, plain.status);
    assert.equal(slash.headers.get('location'), null);
    assert.deepEqual(titles(slash.text), titles(plain.text));
    assert.deepEqual(titles(slash.text), ['Harbor notes']);
  }, { seed: trackerSeed(), posts });
});

test('an empty category segment is not an archive', async () => {
  await withTrackerSite(async ({ get }) => {
    for (const path of ['/blogg/kategori/', '/blogg/kategori//']) {
      const res = await get(path);
      assert.equal(res.status, 404, path);
      assert.match(res.text, /Siden ble ikke funnet/, path);
      assert.equal(res.text.includes('Harbor notes'), false, path);
    }
  }, { seed: trackerSeed(), posts });
});

test('a prototype-style category slug is not found', async () => {
  await withTrackerSite(async ({ get }) => {
    for (const slug of ['__proto__', 'constructor', 'toString']) {
      const res = await get(`/blogg/kategori/${slug}`);
      assert.equal(res.status, 404, slug);
      assert.match(res.text, /Siden ble ikke funnet/, slug);
      assert.equal(res.text.includes('Harbor notes'), false, slug);
    }
  }, { seed: trackerSeed(), posts });

  const stored = [
    ...posts,
    { title: 'Proto post', slug: 'proto-post', categories: ['constructor'], status: 'published', publishedAt: '2026-03-05T08:00:00.000Z' },
  ];
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg/kategori/constructor');
    assert.equal(res.status, 200);
    assert.deepEqual(titles(res.text), ['Proto post']);
    assert.equal((await get('/blogg/kategori/__proto__')).status, 404);
  }, { seed: trackerSeed(), posts: stored });
});

test('a very long category segment answers 404 quickly', async () => {
  await withTrackerSite(async ({ get }) => {
    const started = Date.now();
    const res = await get(`/blogg/kategori/${'abcdefghij'.repeat(400)}`);
    assert.equal(res.status, 404);
    assert.match(res.text, /Siden ble ikke funnet/);
    assert.ok(Date.now() - started < 5000, 'a 4000-letter segment took more than 5 seconds');
  }, { seed: trackerSeed(), posts });
});

test('a percent-encoded slash in the segment is not an archive', async () => {
  await withTrackerSite(async ({ get }) => {
    for (const path of ['/blogg/kategori/workshop%2Fextra', '/blogg/kategori/workshop%2F']) {
      const res = await get(path);
      assert.equal(res.status, 404, path);
      assert.match(res.text, /Siden ble ikke funnet/, path);
      assert.equal(res.text.includes('Harbor notes'), false, path);
    }
  }, { seed: trackerSeed(), posts });
});

test('a category archive without an seo block noindexes one public post and indexes two', async () => {
  const rows = [
    { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
    { title: 'Cedar bench', slug: 'cedar-bench', categories: ['workshop', 'field-notes'], status: 'published', publishedAt: '2026-04-04T08:00:00.000Z' },
  ];
  const robots = (html) => (/<meta[^>]+name="robots"[^>]+content="([^"]*)"/i.exec(html) || [])[1] || '';
  await withTrackerSite(async ({ get }) => {
    const one = await get('/blogg/kategori/field-notes');
    assert.equal(one.status, 200);
    assert.equal(robots(one.text), 'noindex,follow');
    const two = await get('/blogg/kategori/workshop');
    assert.equal(two.status, 200);
    assert.equal(robots(two.text), 'index,follow');
  }, { seed: trackerSeed(), posts: rows });
});

test('a colliding page removes category links even when categoryLinks defaults to true', async () => {
  const seed = trackerSeed({
    blog: {},
    pages: [
      { route: '/blogg/kategori/notes', kind: 'services' },
      { route: '/blogg', kind: 'blog-index', title: 'Blogg', binding: { mode: 'template' } },
    ],
  });
  const normalized = normalizeSiteSeed(seed);
  assert.equal(normalized.blog.categoryLinks, true);
  assert.equal(resolveRoutes(normalized).blogCategory, undefined);
  const tpl = '<!doctype html><html><head><title>Blog</title></head><body><main><nav data-cms-slot="listing.filter"><a href="/old">Old</a></nav><article data-cms-slot="listing.item"><h2 data-cms-slot="listing.item.name">Demo</h2><span data-cms-slot="listing.item.category">Demo cat</span></article></main></body></html>';
  await withTrackerSite(async ({ get }) => {
    const index = await get('/blogg');
    assert.equal(index.status, 200);
    assert.match(index.text, /Harbor notes/);
    assert.equal(index.text.includes('?category='), false);
    assert.equal(index.text.includes('/kategori/'), false);
    assert.equal(index.text.includes('>Old<'), false);
    assert.equal(index.text.includes('Demo cat'), false);
    const post = await get('/blogg/harbor-notes');
    assert.equal(post.status, 200);
    assert.match(post.text, /Harbor notes/);
    assert.equal(post.text.includes('cms-post__categories'), false);
    assert.equal(post.text.includes('?category='), false);
    assert.equal(post.text.includes('/kategori/'), false);
  }, { seed, files: { 'blogg.html': tpl }, posts });
});

test('a bound blog-category template lists the same posts and the category name', async () => {
  const tpl = '<!doctype html><html><head><title>Demo category</title></head><body><main><h1 data-cms-slot="page.title">Demo heading</h1><article data-cms-slot="listing.item"><h2 data-cms-slot="listing.item.name">Demo post</h2></article></main></body></html>';
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg/kategori/workshop');
    assert.equal(res.status, 200);
    assert.match(res.text, /<h1[^>]*>Workshop<\/h1>/);
    assert.match(res.text, /Harbor notes/);
    assert.equal(res.text.includes('Cedar bench'), false);
    assert.equal(res.text.includes('Secret glaze'), false);
    assert.equal(res.text.includes('Demo post'), false);
    assert.equal(res.text.includes('Demo heading'), false);
    assert.match(res.text, /name="robots" content="noindex,follow"/);
  }, {
    seed: trackerSeed({
      pages: [{ route: '/blogg/kategori/example', kind: 'blog-category', title: 'Kategori', binding: { mode: 'template' } }],
    }),
    files: { 'blogg/kategori/example.html': tpl },
    posts,
  });
});

/** The `[href, text]` pairs of the blog index category nav in document order, or null when the page has no nav. */
function blogNavLinks(html) {
  const nav = /<nav aria-label="Kategorier"><ul>([\s\S]*?)<\/ul><\/nav>/.exec(html);
  if (!nav) return null;
  return [...nav[1].matchAll(/<li><a href="([^"]*)">([^<]*)<\/a><\/li>/g)].map((match) => [match[1], match[2]]);
}

const sortedHrefs = (links) => links.map(([href]) => href).sort();

test('the blog index lists a category link for each category with a public post, and none for a draft-only or product category', async () => {
  const rows = [
    { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
    { title: 'Cedar bench', slug: 'cedar-bench', categories: ['Field Notes', 'workshop'], status: 'published', publishedAt: '2026-04-04T08:00:00.000Z' },
    { title: 'Unfinished', slug: 'unfinished', categories: ['drafts-only'], status: 'draft' },
  ];
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg');
    assert.equal(res.status, 200);
    const links = blogNavLinks(res.text);
    assert.ok(links, 'the blog index has its category nav');
    assert.deepEqual(sortedHrefs(links), ['/blogg/kategori/field-notes', '/blogg/kategori/workshop']);
    assert.deepEqual(links.find(([href]) => href === '/blogg/kategori/field-notes'), ['/blogg/kategori/field-notes', 'Field notes']);
    assert.equal(res.text.includes('/blogg/kategori/drafts-only'), false);
    assert.equal(res.text.includes('/blogg/kategori/hats'), false);
  }, { seed: trackerSeed({ blog: { categoryLinks: true } }), posts: rows, categories: [{ name: 'Hats' }] });
});

test('the blog index has no category nav when no public post names a category', async () => {
  const rows = [{ title: 'Plain notes', slug: 'plain-notes', status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' }];
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg');
    assert.equal(res.status, 200);
    assert.match(res.text, /Plain notes/);
    assert.equal(blogNavLinks(res.text), null);
  }, { seed: trackerSeed({ blog: { categoryLinks: true } }), posts: rows });
});

test('the blog index nav sits under the title and above the posts, and every page of a paged index shows it', async () => {
  const rows = [
    { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
    { title: 'Cedar bench', slug: 'cedar-bench', categories: ['workshop'], status: 'published', publishedAt: '2026-01-01T08:00:00.000Z' },
    { title: 'Kelp harvest', slug: 'kelp-harvest', categories: ['field-notes'], status: 'published', publishedAt: '2026-05-05T08:00:00.000Z' },
  ];
  await withTrackerSite(async ({ get }) => {
    const first = await get('/blogg');
    const title = first.text.indexOf('<h1>Blogg</h1>');
    const nav = first.text.indexOf('<nav aria-label="Kategorier">');
    const list = first.text.indexOf('<ul class="cms-posts">');
    assert.ok(title !== -1 && title < nav && nav < list, 'title, then the nav, then the post list');
    const expected = ['/blogg/kategori/field-notes', '/blogg/kategori/workshop'];
    assert.deepEqual(sortedHrefs(blogNavLinks(first.text) || []), expected);
    for (const n of [2, 3]) {
      const page = await get(`/blogg?page=${n}`);
      assert.equal(page.status, 200, `index page ${n}`);
      assert.deepEqual(sortedHrefs(blogNavLinks(page.text) || []), expected, `index page ${n}`);
    }
  }, { seed: trackerSeed({ blog: { pageSize: 1, categoryLinks: true } }), posts: rows });
});

test('the blog index nav is off when category links are off, and when a page takes the category route', async () => {
  const rows = [{ title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' }];
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg');
    assert.equal(res.status, 200);
    assert.match(res.text, /Harbor notes/);
    assert.equal(blogNavLinks(res.text), null);
    assert.equal(res.text.includes('/blogg/kategori/'), false);
  }, { seed: trackerSeed({ blog: { categoryLinks: false } }), posts: rows });

  const colliding = trackerSeed({ blog: { categoryLinks: true }, pages: [{ route: '/blogg/kategori/notes', kind: 'services' }] });
  assert.equal(resolveRoutes(normalizeSiteSeed(colliding)).blogCategory, undefined);
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg');
    assert.equal(res.status, 200);
    assert.match(res.text, /Harbor notes/);
    assert.equal(blogNavLinks(res.text), null);
    assert.equal(res.text.includes('/blogg/kategori/'), false);
  }, { seed: colliding, posts: rows });
});

test('a site with its own blog index file gets no generated category nav', async () => {
  const tpl = '<!doctype html><html><head><title>T</title></head><body><main><section data-cms-listing="source=posts"><article data-cms-slot="listing.item"><h2 data-cms-slot="listing.item.name">Demo</h2></article></section></main></body></html>';
  const rows = [{ title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' }];
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg');
    assert.equal(res.status, 200);
    assert.match(res.text, /Harbor notes/);
    assert.equal(res.text.includes('Demo'), false);
    assert.equal(blogNavLinks(res.text), null);
    assert.equal(res.text.includes('/blogg/kategori/'), false);
  }, {
    seed: trackerSeed({ blog: { categoryLinks: true }, pages: [{ route: '/blogg', kind: 'blog-index', title: 'Blog', binding: { mode: 'template' } }] }),
    files: { 'blogg.html': tpl },
    posts: rows,
  });
});

test('the blog index category nav escapes each name and slug, and an entry without an id or a name gets no link', () => {
  const html = blogIndexFragment({
    posts: [],
    categories: [{ id: 'a"<b', name: 'A <i>"x"</i>' }, { id: '', name: 'Empty id' }, { id: 'no-name', name: '' }],
    ctx: { blogCategoryLinks: true },
    routes: DEFAULT_ROUTES.nb,
  });
  assert.match(html, /<nav aria-label="Kategorier"><ul><li><a href="\/blogg\/kategori\/a%22%3Cb">A &lt;i&gt;&quot;x&quot;&lt;\/i&gt;<\/a><\/li><\/ul><\/nav>/);
  assert.equal(html.includes('<i>'), false);
  assert.equal(html.includes('Empty id'), false);
  assert.equal(html.includes('no-name'), false);
});

test('the blog index fragment writes no category nav for an empty list, for category links off, for a route that does not resolve, or without categories', () => {
  const categories = [{ id: 'workshop', name: 'Workshop' }];
  const on = { blogCategoryLinks: true };
  assert.equal(blogIndexFragment({ posts: [], categories: [], ctx: on, routes: DEFAULT_ROUTES.nb }).includes('<nav'), false);
  assert.equal(blogIndexFragment({ posts: [], ctx: on, routes: DEFAULT_ROUTES.nb }).includes('<nav'), false);
  assert.equal(blogIndexFragment({ posts: [], categories, ctx: { blogCategoryLinks: false }, routes: DEFAULT_ROUTES.nb }).includes('<nav'), false);
  assert.equal(blogIndexFragment({ posts: [], categories, ctx: on, routes: { ...DEFAULT_ROUTES.nb, blogCategory: undefined } }).includes('<nav'), false);
  const linked = blogIndexFragment({ posts: [], categories, ctx: on, routes: DEFAULT_ROUTES.nb });
  assert.match(linked, /<nav aria-label="Kategorier"><ul><li><a href="\/blogg\/kategori\/workshop">Workshop<\/a><\/li><\/ul><\/nav>/);
});

test('blogCategoriesWithPosts lists each stored slug once, in first-seen order, and skips what is not a slug', () => {
  const list = blogCategoriesWithPosts([
    { categories: ['workshop', '', 'field-notes'] },
    { categories: 'pond' },
    null,
    { categories: ['workshop', 7, null, 'pond'] },
    { title: 'No categories' },
  ]);
  assert.deepEqual(list, [
    { id: 'workshop', name: 'Workshop' },
    { id: 'field-notes', name: 'Field notes' },
    { id: 'pond', name: 'Pond' },
  ]);
  assert.deepEqual(blogCategoriesWithPosts([]), []);
  assert.deepEqual(blogCategoriesWithPosts(), []);
});
