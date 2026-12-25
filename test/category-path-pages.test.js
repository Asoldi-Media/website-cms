import test from 'node:test';
import assert from 'node:assert/strict';
import { withTrackerSite, trackerSeed } from './_tracker-site.js';
import { api, withShop } from './_shop-harness.js';

const page = '<!doctype html><html><head><title>Own category page</title></head><body><main><h1>Own category page MARKER</h1></main></body></html>';
const posts = [
  { title: 'Harbor notes', slug: 'harbor-notes', categories: ['workshop'], status: 'published', publishedAt: '2026-03-02T08:00:00.000Z' },
];

test('a version 2 page the site already has at a category-shaped path keeps answering when no post has that category', async () => {
  const seed = trackerSeed({ pages: [{ route: '/blogg/kategori/nyheter', kind: 'blog-category', title: 'Nyheter' }] });
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg/kategori/nyheter');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('Own category page MARKER'));
    assert.equal((await get('/blogg/kategori/finnes-ikke')).status, 404, 'a path with no file and no post is still not found');
  }, { seed, files: { 'blogg/kategori/nyheter.html': page }, posts });
});

test('a cloned static file at a category-shaped path answers without a seed page', async () => {
  const seed = trackerSeed({ pages: [] });
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg/kategori/nyheter');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('Own category page MARKER'));
  }, { seed, files: { 'blogg/kategori/nyheter.html': page }, posts });
});

test('a cloned category page keeps answering with a page query when the site pages its blog', async () => {
  const seed = trackerSeed({ blog: { pageSize: 2 }, pages: [] });
  await withTrackerSite(async ({ get }) => {
    for (const query of ['?page=2', '?page=abc', '?page=']) {
      const res = await get(`/blogg/kategori/nyheter${query}`);
      assert.equal(res.status, 200, query);
      assert.ok(res.text.includes('Own category page MARKER'), query);
    }
  }, { seed, files: { 'blogg/kategori/nyheter.html': page }, posts });
  // The same category once a public post has it: the archive replaces the page, and the pager rules apply again.
  const withPost = [...posts, { title: 'Nyheter notes', slug: 'nyheter-notes', categories: ['nyheter'], status: 'published', publishedAt: '2026-03-03T08:00:00.000Z' }];
  await withTrackerSite(async ({ get }) => {
    const archive = await get('/blogg/kategori/nyheter');
    assert.equal(archive.status, 200);
    assert.ok(archive.text.includes('Nyheter notes'));
    assert.equal(archive.text.includes('Own category page MARKER'), false);
    assert.equal((await get('/blogg/kategori/nyheter?page=abc')).status, 404);
    assert.equal((await get('/blogg/kategori/nyheter?page=2')).status, 404, 'past the last page');
  }, { seed, files: { 'blogg/kategori/nyheter.html': page }, posts: withPost });
});

test('an English site keeps its folder page at /blog/category/<slug>, and a category with posts still lists them', async () => {
  const seed = trackerSeed({ site: { name: 'Example Shop', language: 'en', locale: 'en-GB', currency: 'GBP' }, pages: [{ route: '/blog/category/design', kind: 'blog-category', title: 'Design' }] });
  await withTrackerSite(async ({ get }) => {
    const own = await get('/blog/category/design');
    assert.equal(own.status, 200);
    assert.ok(own.text.includes('Own category page MARKER'));
    const archive = await get('/blog/category/workshop');
    assert.equal(archive.status, 200);
    assert.ok(archive.text.includes('Harbor notes'));
  }, { seed, files: { 'blog/category/design/index.html': page }, posts });
});

test('a version 1 site answers 404 on category-shaped paths that have no file', async () => {
  const seed = { version: 1, site: { name: 'Example Shop', language: 'nb' }, pages: [] };
  await withTrackerSite(async ({ get }) => {
    for (const p of ['/blog/category/does-not-exist', '/blogg/kategori/x', '/blog/kategorie/x']) {
      const res = await get(p);
      assert.equal(res.status, 404, p);
      assert.equal(/Kategori/.test(res.text), false, p);
    }
  }, { seed, shell: false });
});

test('the public site profile follows the social.profiles feature', async () => {
  await withShop(async ({ base, admin, cms }) => {
    const general = await api(base, admin, 'GET', '/admin/settings/general');
    const saved = await api(base, admin, 'PUT', '/admin/settings/general', {
      rev: general.data.rev,
      socialRev: general.data.socialRev,
      values: {},
      social: { instagram: 'https://instagram.com/eksempelbutikk' },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.notDeepEqual(cms.socialProfiles(), {});
    const on = await fetch(`${base}/site-profile`);
    assert.equal(on.status, 200);
    assert.equal((await on.json()).social.instagram, 'https://instagram.com/eksempelbutikk');
    const features = await api(base, admin, 'GET', '/features');
    const off = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'social.profiles': false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    assert.deepEqual(cms.socialProfiles(), {});
    const closed = await fetch(`${base}/site-profile`);
    assert.equal(closed.status, 404);
    assert.equal((await closed.json()).code, 'feature_off');
    const again = await api(base, admin, 'GET', '/features');
    const back = await api(base, admin, 'PUT', '/features', { rev: again.data.rev, set: { 'social.profiles': true } });
    assert.equal(back.status, 200, JSON.stringify(back.data));
    assert.equal((await (await fetch(`${base}/site-profile`)).json()).social.instagram, 'https://instagram.com/eksempelbutikk');
  });
});
