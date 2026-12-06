// Paged blog index: active only with seed.blog.pageSize; a seed without it renders every post as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withTrackerSite, trackerSeed } from './_tracker-site.js';

const posts = Array.from({ length: 25 }, (_, i) => ({
  title: `Entry number ${i + 1}`,
  slug: `entry-${i + 1}`,
  publishedAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
}));

const count = (text) => (text.match(/class="cms-post"/g) || []).length;

test('without blog.pageSize the index lists every post and has no pager (dark by default)', async () => {
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg');
    assert.equal(res.status, 200);
    assert.ok(count(res.text) >= 25);
    assert.ok(!res.text.includes('cms-pager'));
    assert.equal((await get('/blogg?page=2')).status, 200);
  }, { seed: trackerSeed(), posts });
});

test('with blog.pageSize 10, 25 posts make 3 pages, with prev and next links and 404 past the end', async () => {
  await withTrackerSite(async ({ get }) => {
    const total = count((await get('/blogg?page=1')).text) + count((await get('/blogg?page=2')).text) + count((await get('/blogg?page=3')).text);
    assert.ok(total >= 25 && total <= 30);
    const p1 = await get('/blogg');
    assert.equal(count(p1.text), 10);
    assert.ok(p1.text.includes('cms-pager'));
    assert.ok(p1.text.includes('rel="next" href="/blogg?page=2"'));
    assert.ok(!p1.text.includes('rel="prev"'));
    const p3 = await get('/blogg?page=3');
    assert.equal(count(p3.text), total - 20);
    assert.ok(p3.text.includes('rel="prev" href="/blogg?page=2"'));
    assert.ok(!p3.text.includes('rel="next"'));
    const seen = new Set();
    for (const n of [1, 2, 3]) for (const m of (await get(`/blogg?page=${n}`)).text.matchAll(/href="\/blogg\/(entry-\d+)"/g)) seen.add(m[1]);
    assert.equal(seen.size, 25);
    for (const n of [1, 2]) assert.equal(count((await get(`/blogg?page=${n}`)).text), 10);
    assert.equal((await get(`/blogg?page=${Math.ceil(total / 10) + 1}`)).status, 404);
    assert.equal((await get('/blogg?page=0')).status, 404);
    assert.equal((await get('/blogg?page=abc')).status, 404);
  }, { seed: trackerSeed({ blog: { pageSize: 10 } }), posts });
});

test('a template blog index is paged too and carries the pager', async () => {
  const tpl = '<!doctype html><html><head><title>T</title></head><body><main><section data-cms-listing="source=posts"><article data-cms-slot="listing.item"><h2 data-cms-slot="listing.item.name">Demo</h2></article></section></main></body></html>';
  await withTrackerSite(async ({ get }) => {
    const res = await get('/blogg');
    assert.equal(res.status, 200);
    assert.equal((res.text.match(/<article/g) || []).length, 10);
    assert.ok(res.text.includes('cms-pager'));
  }, {
    seed: trackerSeed({ blog: { pageSize: 10 }, pages: [{ route: '/blogg', kind: 'blog-index', title: 'Blog', binding: { mode: 'template' } }] }),
    files: { 'blogg.html': tpl }, posts,
  });
});
