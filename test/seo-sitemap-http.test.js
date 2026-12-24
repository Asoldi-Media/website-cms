// Sitemap. Negative control: importing the module throws ERR_MODULE_NOT_FOUND on the base tree.
// A handler that still built XML with no canonicalOrigin would fail the STATIC body assertion below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createStore } from '../server/store.js';
import { buildSitemapXml, createSeoSitemap } from '../server/seo-sitemap.js';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function request(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function locs(xml) {
  return [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]);
}

function seed(extra = {}, site = {}) {
  return {
    version: 2,
    site: { name: 'Northwind Pantry', language: 'nb', ...site },
    seo: { version: 1, canonicalOrigin: 'https://example.com', ...extra },
  };
}

const post = {
  id: 'post-1',
  title: 'Morning light',
  slug: 'morning-light',
  status: 'published',
  updatedAt: '2026-03-02T09:00:00.000Z',
};
const newer = {
  id: 'post-2',
  title: 'Evening tide',
  slug: 'evening-tide',
  status: 'published',
  updatedAt: '2026-05-01T12:00:00.000Z',
};
const draft = { id: 'post-3', title: 'Hidden', slug: 'hidden-note', status: 'draft', updatedAt: '2026-06-01T00:00:00.000Z' };
const product = { id: 'lamp', name: 'Brass lantern', price: 10, categoryId: 'lights', updatedAt: '2026-04-02T08:00:00.000Z' };
const category = { id: 'lights', name: 'Lights', updatedAt: '2026-01-01T00:00:00.000Z' };

function storeOf(data) {
  return {
    getAllPosts: () => data.posts,
    getAllProducts: () => data.products,
    getAllCategories: () => data.categories,
  };
}

const PAGES = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>https://old.example/about</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
<url><loc>https://old.example/secret</loc></url>
<url><loc>https://old.example/sample-page</loc></url>
<url><loc><![CDATA[__ASOLDI_SITE_ORIGIN__/hello]]></loc><lastmod>2026-01-02T03:04:05.000Z</lastmod></url>
</urlset>
`;

test('sitemap lists indexable pages and bound content, and skips drafts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seo-map-'));
  const publicPath = join(root, 'public');
  mkdirSync(publicPath);
  writeFileSync(join(publicPath, 'sitemap-pages.xml'), PAGES);
  const siteSeed = seed({
    pages: [
      { route: '/secret', indexable: false },
      { route: '/sample-page', sample: true },
    ],
  });
  siteSeed.routes = {};
  const data = {
    posts: [post, newer, draft],
    products: [product],
    categories: [category],
  };
  const xml = buildSitemapXml({ seed: siteSeed, publicPath, store: storeOf(data) });
  assert.equal(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), true);
  assert.equal(xml.includes('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'), true);
  assert.equal((xml.match(/<url>/g) || []).length, (xml.match(/<\/url>/g) || []).length);
  const found = locs(xml);
  assert.equal(found.includes('https://example.com/about'), true);
  assert.equal(found.includes('https://example.com/hello'), true);
  assert.equal(found.includes('https://example.com/secret'), false);
  assert.equal(found.includes('https://example.com/sample-page'), false);
  assert.equal(xml.includes('<changefreq>weekly</changefreq>'), true);
  assert.equal(xml.includes('<priority>0.8</priority>'), true);
  assert.equal(xml.includes('<loc>https://example.com/hello</loc><lastmod>2026-01-02T03:04:05Z</lastmod>'), true);
  assert.equal(found.includes('https://example.com/blogg/morning-light'), true);
  assert.equal(found.includes('https://example.com/blogg/evening-tide'), true);
  assert.equal(found.includes('https://example.com/blogg/hidden-note'), false);
  assert.equal(found.includes('https://example.com/produkter/lamp'), true);
  assert.equal(found.includes('https://example.com/produkter/kategori/lights'), true);
  assert.equal(xml.includes('<loc>https://example.com/blogg</loc><lastmod>2026-05-01T12:00:00Z</lastmod>'), true);
  assert.equal(xml.includes('<loc>https://example.com/produkter</loc><lastmod>2026-04-02T08:00:00Z</lastmod>'), true);

  const quiet = seed({ sitemap: { includePosts: false, includeProducts: false }, pages: siteSeed.seo.pages });
  quiet.routes = {};
  const quietXml = buildSitemapXml({ seed: quiet, publicPath, store: storeOf(data) });
  assert.equal(quietXml.includes('/blogg'), false);
  assert.equal(quietXml.includes('/produkter'), false);
  assert.equal(locs(quietXml).includes('https://example.com/about'), true);

  const unbound = seed({}, { language: 'en' });
  unbound.pages = [{ route: '/about.html', kind: 'about' }];
  const unboundXml = buildSitemapXml({ seed: unbound, publicPath: join(root, 'empty'), store: storeOf(data) });
  assert.equal(unboundXml.includes('/blog/'), false);
  assert.equal(unboundXml.includes('morning-light'), false);

  const bound = seed({}, { language: 'en' });
  bound.pages = [{ route: '/journal.html', kind: 'blog-post' }, { route: '/news.html', kind: 'blog-index' }];
  const boundXml = buildSitemapXml({ seed: bound, publicPath: join(root, 'empty'), store: storeOf({ posts: [post], products: [], categories: [] }) });
  assert.equal(locs(boundXml).includes('https://example.com/blog/morning-light'), true);
  assert.equal(locs(boundXml).includes('https://example.com/blog'), true);

  rmSync(root, { recursive: true, force: true });
});

test('sitemap lists a category archive only when two public posts share it, at the newest post date', () => {
  const siteSeed = seed();
  siteSeed.routes = {};
  const posts = [
    { id: 'a', slug: 'harbor-notes', status: 'published', categories: ['workshop', 'field-notes'], publishedAt: '2026-03-02T08:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'b', slug: 'cedar-bench', status: 'published', categories: ['workshop'], publishedAt: '2026-05-05T08:00:00.000Z', updatedAt: '2026-02-02T00:00:00.000Z' },
    { id: 'c', slug: 'secret-glaze', status: 'draft', categories: ['field-notes', 'empty-bay'], publishedAt: '2026-06-06T00:00:00.000Z', updatedAt: '2026-06-06T00:00:00.000Z' },
  ];
  const xml = buildSitemapXml({ seed: siteSeed, store: storeOf({ posts, products: [], categories: [] }) });
  const found = locs(xml);
  assert.equal(found.includes('https://example.com/blogg'), true);
  assert.equal(found.includes('https://example.com/blogg/kategori/workshop'), true);
  assert.equal(found.includes('https://example.com/blogg/kategori/field-notes'), false);
  assert.equal(found.includes('https://example.com/blogg/kategori/empty-bay'), false);
  assert.equal(found.filter((loc) => loc === 'https://example.com/blogg/kategori/workshop').length, 1);
  assert.notEqual('https://example.com/blogg/kategori/workshop', 'https://example.com/blogg');
  assert.equal(xml.includes('<loc>https://example.com/blogg/kategori/workshop</loc><lastmod>2026-05-05T08:00:00Z</lastmod>'), true);

  const quiet = seed({ sitemap: { includePosts: false } });
  quiet.routes = {};
  const quietXml = buildSitemapXml({ seed: quiet, store: storeOf({ posts, products: [], categories: [] }) });
  assert.equal(quietXml.includes('/kategori/'), false);
  assert.equal(quietXml.includes('/blogg'), false);

  const legacy = { version: 1, pages: [], seo: { version: 1, canonicalOrigin: 'https://example.com' } };
  const legacyXml = buildSitemapXml({ seed: legacy, store: storeOf({ posts, products: [], categories: [] }) });
  assert.equal(legacyXml.includes('/kategori/'), false);
  assert.equal(legacyXml.includes('/blog/category/'), false);
});

test('a missing pages file falls back, and pages in the seed are used when no file exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'seo-map-file-'));
  const publicPath = join(root, 'public');
  mkdirSync(publicPath);
  writeFileSync(join(publicPath, 'sitemap.xml'), '<urlset><url><loc>https://old.example/from-static</loc></url></urlset>');
  const fromStatic = buildSitemapXml({ seed: seed(), publicPath, store: storeOf({ posts: [], products: [], categories: [] }) });
  assert.equal(locs(fromStatic).includes('https://example.com/from-static'), true);

  const fromPages = buildSitemapXml({
    seed: seed({
      pages: [
        { route: '/about', indexable: true },
        { route: '/secret', indexable: false },
        { route: '/demo', sample: true },
      ],
    }),
    publicPath: join(root, 'none'),
    store: storeOf({ posts: [], products: [], categories: [] }),
  });
  assert.deepEqual(locs(fromPages), ['https://example.com/about']);
  rmSync(root, { recursive: true, force: true });
});

test('the sitemap is cached, then rebuilt after invalidate, the clock, a content write and a seed write', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seo-map-cache-'));
  const publicPath = join(root, 'public');
  mkdirSync(publicPath);
  writeFileSync(join(publicPath, 'sitemap-pages.xml'), '<urlset><url><loc>https://old.example/about</loc></url></urlset>');
  const data = { posts: [{ ...post }], products: [], categories: [] };
  let now = 0;
  const siteSeed = seed();
  siteSeed.routes = {};
  const router = createSeoSitemap({
    siteSeed,
    publicPath,
    store: storeOf(data),
    ttlMs: 1000,
    clock: () => now,
  });
  const app = express();
  app.use(router);
  const server = await listen(app);
  const port = server.address().port;
  try {
    const first = await request(port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(first.headers['x-robots-tag'], undefined);
    assert.equal(first.body.includes('morning-light'), true);
    data.posts.push({ ...newer });
    now = 500;
    const cached = await request(port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(cached.body, first.body);
    router.invalidate();
    const rebuilt = await request(port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(rebuilt.body.includes('evening-tide'), true);
    data.posts.push({ id: 'post-4', title: 'Late', slug: 'late-light', status: 'published', updatedAt: '2026-07-01T00:00:00.000Z' });
    now = 500;
    const still = await request(port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(still.body, rebuilt.body);
    now = 1500;
    const expired = await request(port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(expired.body.includes('late-light'), true);
    const local = await request(port, '/sitemap.xml', { host: 'localhost' });
    assert.equal(local.headers['x-robots-tag'], 'noindex');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a content file write and a seed file write rebuild the sitemap inside the ttl', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seo-map-disk-'));
  const publicPath = join(root, 'public');
  const dataPath = join(root, 'data');
  mkdirSync(publicPath);
  mkdirSync(join(dataPath, 'cms'), { recursive: true });
  writeFileSync(join(dataPath, 'cms', 'posts.json'), JSON.stringify([post]));
  writeFileSync(join(dataPath, 'cms', 'products.json'), '[]');
  writeFileSync(join(dataPath, 'cms', 'categories.json'), '[]');
  const seedPath = join(root, 'cms.site.json');
  const body = seed();
  body.routes = {};
  body.pages = [{ route: '/journal.html', kind: 'blog-post' }];
  writeFileSync(seedPath, JSON.stringify(body));
  const router = createSeoSitemap({ siteSeedPath: seedPath, publicPath, dataPath, ttlMs: 600000, clock: () => 10 });
  const app = express();
  app.use(router);
  const server = await listen(app);
  try {
    const first = await request(server.address().port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(first.body.includes('morning-light'), true);
    assert.equal(first.body.includes('evening-tide'), false);
    writeFileSync(join(dataPath, 'cms', 'posts.json'), JSON.stringify([post, newer]));
    const second = await request(server.address().port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(second.body.includes('evening-tide'), true);
    // A region tag also changes the file size, so this check does not rest on the modification time alone.
    body.site.language = 'en-GB';
    writeFileSync(seedPath, JSON.stringify(body));
    const english = await request(server.address().port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(english.body.includes('https://example.com/blog/evening-tide'), true);
    assert.equal(english.body.includes('/blogg/'), false);
    body.site.language = 'nb';
    writeFileSync(seedPath, JSON.stringify(body));
    body.seo.pages = [{ route: '/blogg/morning-light', indexable: false }];
    writeFileSync(seedPath, JSON.stringify(body));
    const third = await request(server.address().port, '/sitemap.xml', { host: 'example.com' });
    assert.equal(third.body.includes('morning-light'), false);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true });
  }
});

test('sitemap calls next when there is no canonical origin and when there is no seo block', async () => {
  async function serve(siteSeed) {
    const app = express();
    app.use(createSeoSitemap({ siteSeed, publicPath: '' }));
    app.get('/sitemap.xml', (_req, res) => {
      res.type('text/plain').send('STATIC');
    });
    const server = await listen(app);
    try {
      return await request(server.address().port, '/sitemap.xml', { host: 'example.com' });
    } finally {
      await close(server);
    }
  }
  const missingOrigin = await serve({ version: 2, seo: { version: 1, brand: 'Northwind Pantry' } });
  assert.equal(missingOrigin.status, 200);
  assert.equal(missingOrigin.body, 'STATIC');
  const noBlock = await serve({ version: 2, site: { name: 'Northwind Pantry' } });
  assert.equal(noBlock.body, 'STATIC');
  assert.equal(buildSitemapXml({ seed: { version: 2, seo: { version: 1 } } }), '');
});
