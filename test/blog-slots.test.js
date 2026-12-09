// Blog listings in the server-side fill: latest N, category and tag, featured, and hide until the first post.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fillListings, fillPage, makeContext } from '../server/ssr-fill.js';

const blogIndex = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/shells/stamped/blog-index.html'), 'utf8').replace(/\r\n/g, '\n');

const ctx = makeContext({
  site: { language: 'en', locale: 'en-GB', currency: 'USD' },
  routes: { blogPost: '/journal/:slug', blogIndex: '/journal', blogCategory: '/journal/topic/:slug' },
  blog: { categoryLinks: true },
});

const POSTS = [
  { id: 'p1', slug: 'cedar-smoke', title: 'Cedar smoke', publishedAt: '2023-11-20T08:00:00Z', categories: ['workshop'], tags: ['tools'] },
  { id: 'p2', slug: 'kelp-harvest', title: 'Kelp harvest', publishedAt: '2024-03-02T08:00:00Z', categories: ['field-notes'], tags: ['coast'] },
  { id: 'p3', slug: 'lantern-repair', title: 'Lantern repair', publishedAt: '2025-06-15T08:00:00Z', categories: ['workshop'], tags: ['tools'], featured: true },
  { id: 'p4', slug: 'tide-table', title: 'Tide table', publishedAt: '2026-03-01T08:00:00Z', categories: ['field-notes'], tags: ['coast'] },
  { id: 'p5', slug: 'quiet-harbor', title: 'Quiet harbor', publishedAt: '2026-08-09T08:00:00Z', categories: ['field-notes'], tags: ['harbor'], featured: true },
  { id: 'p6', slug: 'undated-sketch', title: 'Undated sketch', categories: ['sketch'], tags: ['draft'] },
];

const LATEST = ['Quiet harbor', 'Tide table', 'Lantern repair', 'Kelp harvest', 'Cedar smoke', 'Undated sketch'];

/** Twelve sections, different tags and class names, each with its own listing query. */
const SECTIONS = [
  {
    name: 'home teaser',
    titles: LATEST.slice(0, 3),
    html: `<div class="home-wrap"><section class="home-teaser" data-cms-listing="source=posts&sort=latest&limit=3"><article class="teaser-card" data-cms-slot="listing.item"><h3 class="teaser-title" data-cms-slot="listing.item.name">Demo teaser title</h3></article></section></div>`,
  },
  {
    name: 'sidebar',
    titles: LATEST.slice(0, 4),
    html: `<aside class="rail-notes" data-cms-listing="source=posts&sort=latest&limit=4"><ul class="rail-list"><li class="rail-item" data-cms-slot="listing.item"><span class="rail-label" data-cms-slot="listing.item.name">Demo rail title</span></li></ul></aside>`,
  },
  {
    name: 'footer latest',
    titles: LATEST.slice(0, 2),
    html: `<footer class="colophon-posts" data-cms-listing="source=posts&sort=latest&limit=2"><div class="foot-card" data-cms-slot="listing.item"><p class="foot-title" data-cms-slot="listing.item.name">Demo footer post</p></div></footer>`,
  },
  {
    name: 'full index',
    titles: LATEST,
    html: `<main class="journal-index" data-cms-listing="source=posts&sort=latest"><article class="journal-card" data-cms-slot="listing.item"><h2 class="journal-title" data-cms-slot="listing.item.name">Demo journal title</h2></article></main>`,
  },
  {
    name: 'category band',
    titles: ['Kelp harvest', 'Tide table', 'Quiet harbor'],
    html: `<section class="topic-band" data-cms-listing="source=posts&category=field-notes"><div class="topic-card" data-cms-slot="listing.item"><strong class="topic-name" data-cms-slot="listing.item.name">Demo topic name</strong></div></section>`,
  },
  {
    name: 'workshop limit',
    titles: ['Lantern repair'],
    html: `<div class="shop-log" data-cms-listing="source=posts&category=workshop&sort=latest&limit=1"><ol class="shop-list"><li class="shop-row" data-cms-slot="listing.item"><em class="shop-name" data-cms-slot="listing.item.name">Demo shop name</em></li></ol></div>`,
  },
  {
    name: 'category spelling',
    titles: ['Kelp harvest', 'Tide table', 'Quiet harbor'],
    html: `<section class="slug-band" data-cms-listing="source=posts&category=Field%20Notes"><article class="slug-card" data-cms-slot="listing.item"><h3 class="slug-title" data-cms-slot="listing.item.name">Demo slug title</h3></article></section>`,
  },
  {
    name: 'coast list',
    titles: ['Kelp harvest', 'Tide table'],
    html: `<ul class="coast-list" data-cms-listing="source=posts&tag=coast"><li class="coast-row" data-cms-slot="listing.item"><span class="coast-name" data-cms-slot="listing.item.name">Demo coast name</span></li></ul>`,
  },
  {
    name: 'featured row',
    titles: ['Lantern repair', 'Quiet harbor'],
    html: `<section class="front-feature" data-cms-listing="source=posts&featured=1"><article class="feature-card" data-cms-slot="listing.item"><h2 class="feature-title" data-cms-slot="listing.item.name">Demo feature title</h2></article></section>`,
  },
  {
    name: 'featured latest',
    titles: ['Quiet harbor', 'Lantern repair'],
    html: `<div class="hero-picks" data-cms-listing="source=posts&featured=true&sort=latest"><div class="hero-card" data-cms-slot="listing.item"><span class="hero-title" data-cms-slot="listing.item.name">Demo hero title</span></div></div>`,
  },
  {
    name: 'harbor mix',
    titles: ['Quiet harbor'],
    html: `<section class="harbor-mix" data-cms-listing="source=posts&category=field-notes&tag=harbor"><article class="harbor-card" data-cms-slot="listing.item"><h3 class="harbor-title" data-cms-slot="listing.item.name">Demo harbor title</h3></article></section>`,
  },
  {
    name: 'pager',
    titles: ['Quiet harbor'],
    html: `<ol class="pager-latest" data-cms-listing="source=posts&sort=latest&limit=1"><li class="pager-row" data-cms-slot="listing.item"><span class="pager-title" data-cms-slot="listing.item.name">Demo pager title</span></li></ol>`,
  },
];

const HIDE_FIXTURES = [
  {
    root: 'home-teaser',
    demos: ['Demo kelp headline', 'Demo kelp blurb', 'Demo empty harbor'],
    html: `<p>Kept quay note</p><section class="home-teaser" data-cms-listing="source=posts&hide=empty"><article class="teaser-card" data-cms-slot="listing.item"><h3 data-cms-slot="listing.item.name">Demo kelp headline</h3><p>Demo kelp blurb</p></article><p data-cms-slot="listing.empty" hidden>Demo empty harbor</p></section>`,
  },
  {
    root: 'rail-notes',
    demos: ['Demo rail title', 'Demo empty rail'],
    html: `<aside class="rail-notes" data-cms-listing="source=posts&sort=latest&hide=empty"><ul><li data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">Demo rail title</span></li></ul><p data-cms-slot="listing.empty" hidden>Demo empty rail</p></aside>`,
  },
  {
    root: 'colophon-posts',
    demos: ['Demo footer post'],
    html: `<footer class="colophon-posts" data-cms-listing="source=posts&category=missing-bay&hide=empty"><div data-cms-slot="listing.item"><p data-cms-slot="listing.item.name">Demo footer post</p></div></footer>`,
  },
];

const NEWS = `<section class="news-carousel" data-slide="harbor"><article class="news-slide"><h2>Harbor bulletin</h2><p>Posted from the quay desk at example.no</p></article><article class="news-slide"><h2>Second bulletin</h2></article></section>`;
const PORTFOLIO = `<div class="portfolio-grid"><figure class="shot"><img src="/media/pier.jpg" alt="North pier"><figcaption>North pier study</figcaption></figure><figure class="shot"><figcaption>Cedar shed study</figcaption></figure></div>`;
const QUOTES = `<ul class="quote-carousel"><li class="quote"><blockquote>Calm water, fair work.</blockquote><cite>N. Example</cite></li><li class="quote"><blockquote>The lamp kept through winter.</blockquote><cite>A. Example</cite></li></ul>`;

function fill(html, posts = POSTS, extra = {}) {
  return fillListings(html, { posts, products: extra.products || [], categories: extra.categories || [], ctx: extra.ctx || ctx, source: extra.source || '' });
}

function titles(html) {
  return [...html.matchAll(/data-cms-slot="listing\.item\.name"[^>]*>([^<]*)</g)].map((match) => match[1]);
}

function stripClass(html) {
  return html.replace(/\sclass="[^"]*"/g, '');
}

test('twelve blog sections bind to the newest posts or the category the query names', () => {
  assert.equal(SECTIONS.length, 12);
  let bound = 0;
  for (const section of SECTIONS) {
    assert.deepEqual(titles(fill(section.html)), section.titles, section.name);
    bound += 1;
  }
  assert.equal(bound, 12);
});

test('news, portfolio and testimonial carousels without listing marks stay byte identical', () => {
  let falseBinds = 0;
  for (const html of [NEWS, PORTFOLIO, QUOTES]) {
    const out = fill(html, POSTS, { source: 'posts', products: [{ id: 'bowl', name: 'Cedar bowl', price: 40, categoryId: 'wood' }] });
    if (out !== html) falseBinds += 1;
    assert.equal(out, html);
  }
  assert.equal(falseBinds, 0);
});

test('class names do not change a filled blog section', () => {
  let compared = 0;
  for (const section of SECTIONS) {
    const original = fill(section.html);
    const ablated = fill(section.html.replace(/ class="[^"]*"/g, ' class="x"'));
    assert.equal(stripClass(ablated), stripClass(original), section.name);
    compared += 1;
  }
  assert.ok(compared > 0);
  const bitten = SECTIONS[0].html.replace('data-cms-slot="listing.item.name"', 'data-x="listing.item.name"');
  assert.notEqual(stripClass(fill(bitten)), stripClass(fill(SECTIONS[0].html)));
});

test('hide=empty removes a post listing with nothing to show and leaves a filled one', () => {
  for (const fixture of HIDE_FIXTURES) {
    const out = fill(fixture.html, []);
    for (const demo of fixture.demos) assert.equal(out.includes(demo), false, demo);
    assert.equal(out.includes(fixture.root), false, fixture.root);
  }
  const filteredOut = fill(HIDE_FIXTURES[2].html, POSTS);
  for (const demo of HIDE_FIXTURES[2].demos) assert.equal(filteredOut.includes(demo), false, demo);
  assert.equal(filteredOut.includes(HIDE_FIXTURES[2].root), false);
  for (const title of LATEST) assert.equal(filteredOut.includes(title), false, title);
  assert.equal(fill(HIDE_FIXTURES[0].html, []).includes('Kept quay note'), true);
  const one = fill(`<section class="home-teaser" data-cms-listing="source=posts&sort=latest&limit=1&hide=empty"><article data-cms-slot="listing.item"><h3 data-cms-slot="listing.item.name">Demo kelp headline</h3></article></section>`);
  assert.deepEqual(titles(one), ['Quiet harbor']);
  assert.equal(one.includes('Demo kelp headline'), false);
  assert.equal(one.includes('Tide table'), false);
  const kept = fill(`<section class="keep-empty" data-cms-listing="source=posts"><article data-cms-slot="listing.item"><h2 data-cms-slot="listing.item.name">Demo keep</h2></article><p data-cms-slot="listing.empty" hidden>Nothing published</p></section>`, []);
  assert.match(kept, /class="keep-empty"/);
  assert.match(kept, /data-cms-slot="listing.empty">Nothing published/);
  assert.doesNotMatch(kept, /listing\.empty" hidden/);
  const catalog = fill(`<section class="dish-grid" data-cms-listing="source=catalog&hide=empty"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">Demo dish</b></div><p data-cms-slot="listing.empty" hidden>No dishes</p></section>`, []);
  assert.match(catalog, /class="dish-grid"/);
  assert.match(catalog, /data-cms-slot="listing.empty">No dishes/);
});

test('a blog index of v1 posts ignores category and stays byte identical without the new keys', () => {
  const v1 = [
    { id: '1', slug: 'older-note', title: 'Older note', excerpt: 'First line', publishedAt: '2020-01-02', authorName: 'Ada Example' },
    { id: '2', slug: 'newer-note', title: 'Newer note', excerpt: 'Second line', publishedAt: '2026-04-04', authorName: 'Bea Example' },
  ];
  const once = fillPage(blogIndex, { kind: 'blog-index', posts: v1, ctx }).html;
  const twice = fillPage(blogIndex, { kind: 'blog-index', posts: v1, ctx }).html;
  assert.equal(once, twice);
  assert.deepEqual(titles(once), ['Older note', 'Newer note']);
  assert.match(once, /<h1>Blogg<\/h1>/);
  assert.match(once, /<title>Demo blog<\/title>/);
  const card = `<article data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">Demo post</span></article>`;
  const oldKeys = 'source=posts&limit=2';
  const emptyNew = 'source=posts&limit=2&tag=&featured=&sort=&hide=';
  const oldOut = fill(`<section data-cms-listing="${oldKeys}">${card}</section>`, v1);
  const newOut = fill(`<section data-cms-listing="${emptyNew}">${card}</section>`, v1);
  assert.equal(newOut.replace(emptyNew, oldKeys), oldOut);
  const categoryOut = fill(`<section data-cms-listing="source=posts&category=x">${card}</section>`, v1);
  const plainOut = fill(`<section data-cms-listing="source=posts">${card}</section>`, v1);
  assert.equal(categoryOut.replace('source=posts&category=x', 'source=posts'), plainOut);
  assert.deepEqual(titles(categoryOut), ['Older note', 'Newer note']);
  const page = fillListings(blogIndex, { posts: [], ctx, source: 'posts' });
  assert.match(page, /<h1>Blogg<\/h1>/);
  assert.match(page, /data-cms-slot="listing.empty"/);
  assert.match(page, /Ingen innlegg/);
  const narrowed = fill(`<section data-cms-listing="source=posts">${card}</section>`, POSTS, { ctx: { ...ctx, categoryId: 'workshop' } });
  assert.equal(titles(narrowed).length, POSTS.length);
  const tagged = fill(`<section data-cms-listing="source=posts&tag=coast">${card}</section>`, v1);
  assert.deepEqual(titles(tagged), ['Older note', 'Newer note']);
  const filter = `<nav data-cms-slot="listing.filter"><a href="/old">Old topic</a></nav>${card}`;
  assert.match(fill(filter, v1, { source: 'posts' }), /href="\/old">Old topic/);
});

test('sort=latest, featured and tag filter posts and leave ids in query order', () => {
  const shuffled = [POSTS[5], POSTS[0], POSTS[4], POSTS[2], POSTS[1], POSTS[3]];
  const card = `<div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">Demo</b></div>`;
  assert.deepEqual(titles(fill(`<section data-cms-listing="source=posts&sort=latest">${card}</section>`, shuffled)), LATEST);
  const tied = [
    { id: 'a', slug: 'first-bell', title: 'First bell', publishedAt: '2024-05-05T12:00:00Z', categories: ['workshop'], tags: ['tools'] },
    { id: 'b', slug: 'second-bell', title: 'Second bell', publishedAt: '2024-05-05T12:00:00Z', categories: ['workshop'], tags: ['tools'] },
    { id: 'c', slug: 'no-bell', title: 'No bell', publishedAt: 'someday', categories: ['sketch'], tags: ['draft'] },
  ];
  assert.deepEqual(titles(fill(`<section data-cms-listing="source=posts&sort=latest">${card}</section>`, tied)), ['First bell', 'Second bell', 'No bell']);
  const featured = [...POSTS, { id: 'n', slug: 'not-picked', title: 'Not picked', publishedAt: '2026-12-01T00:00:00Z', categories: ['workshop'], tags: ['tools'], featured: false }];
  assert.deepEqual(titles(fill(`<section data-cms-listing="source=posts&featured=1">${card}</section>`, featured)), ['Lantern repair', 'Quiet harbor']);
  assert.deepEqual(titles(fill(`<section data-cms-listing="source=posts&tag=Coast">${card}</section>`)), ['Kelp harvest', 'Tide table']);
  const mapped = [...POSTS, { id: 'm', slug: 'mapped-note', title: 'Mapped note', publishedAt: '2026-01-01T00:00:00Z', categories: ['Field Notes'], tags: ['Coast'] }];
  assert.deepEqual(titles(fill(`<section data-cms-listing="source=posts&category=field-notes&tag=coast">${card}</section>`, mapped)), ['Kelp harvest', 'Tide table', 'Mapped note']);
  assert.deepEqual(titles(fill(`<section data-cms-listing="source=posts&sort=latest&ids=cedar-smoke,quiet-harbor">${card}</section>`)), ['Cedar smoke', 'Quiet harbor']);
  assert.deepEqual(titles(fill(`<section data-cms-listing="source=posts&category=workshop&featured=1">${card}</section>`)), ['Lantern repair']);
  const none = fill(`<section data-cms-listing="source=posts&featured=1"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">Demo</b></div><p data-cms-slot="listing.empty" hidden>No featured</p></section>`, [{ id: 'z', slug: 'plain', title: 'Plain note', categories: [], tags: [] }]);
  assert.match(none, /data-cms-slot="listing.empty">No featured/);
  assert.deepEqual(titles(none), []);
});

test('a planted post from another category is left out of the filter', () => {
  const planted = { id: 'px', slug: 'other-trade', title: 'Other trade', publishedAt: '2026-12-01T00:00:00Z', categories: ['other-trade'], tags: ['other'] };
  const out = fill(`<section data-cms-listing="source=posts&category=field-notes"><article data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">Demo</span></article></section>`, [...POSTS, planted]);
  const found = titles(out);
  assert.equal(found.filter((title) => title === 'Other trade').length, 0);
  assert.equal(found.length, 3);
});

test('a posts page leaves listing.filter alone unless the seed turns category links on', () => {
  const html = `<nav data-cms-slot="listing.filter"><a href="/old-topic">Old topic</a></nav><section data-cms-listing="source=posts"><article data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">Demo</span></article></section>`;
  const off = makeContext({ site: { language: 'en', locale: 'en-GB', currency: 'USD' }, routes: { blogPost: '/journal/:slug', blogIndex: '/journal' } });
  const out = fill(html, POSTS, { ctx: off });
  assert.match(out, /Old topic/);
  assert.doesNotMatch(out, /\?category=/);
});

test('a posts page fills listing.filter from the category slugs the posts use', () => {
  const html = `<nav class="topic-nav" data-cms-slot="listing.filter"><a class="topic-link" href="/old-topic">Old topic</a></nav><section data-cms-listing="source=posts"><article data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">Demo</span></article></section>`;
  const out = fill(html);
  assert.deepEqual([...out.matchAll(/<a class="topic-link" href="([^"]+)">([^<]+)<\/a>/g)].map((match) => [match[1], match[2]]), [
    ['/journal/topic/workshop', 'Workshop'],
    ['/journal/topic/field-notes', 'Field notes'],
    ['/journal/topic/sketch', 'Sketch'],
  ]);
  assert.doesNotMatch(out, /aria-current|Old topic/);
  const bare = makeContext({ site: { language: 'en', locale: 'en-GB', currency: 'USD' }, routes: { blogPost: '/journal/:slug' }, blog: { categoryLinks: true } });
  const fallback = fill(html, POSTS, { ctx: bare });
  assert.doesNotMatch(fallback, /\?category=/);
  assert.match(fallback, /<nav class="topic-nav" data-cms-slot="listing.filter"><\/nav>/);
  const emptyTax = fill(html, [{ id: 'e', slug: 'empty-tax', title: 'Empty tax', categories: [], tags: [] }]);
  assert.match(emptyTax, /<nav class="topic-nav" data-cms-slot="listing.filter"><\/nav>/);
  const both = `<nav data-cms-slot="listing.filter"><a class="chip" href="/old">Old chip</a></nav><section data-cms-listing="source=catalog"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">x</b></div></section><section data-cms-listing="source=posts"><article data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">y</span></article></section>`;
  const mixed = fill(both, POSTS, { products: [{ id: 'bowl', name: 'Cedar bowl', price: 40, categoryId: 'wood' }], categories: [{ id: 'wood', name: 'Woodshop' }] });
  assert.match(mixed, /href="\/products\?category=wood">Woodshop/);
  assert.doesNotMatch(mixed, /field-notes|Old chip/);
  const inner = `<p>Kept quay note</p><section class="home-teaser" data-cms-listing="source=posts&category=missing-bay&hide=empty"><nav data-cms-slot="listing.filter"><a href="/old">Old topic</a></nav><article data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">Demo kelp headline</span></article></section>`;
  const removed = fill(inner);
  assert.equal(removed.includes('Old topic'), false);
  assert.equal(removed.includes('Demo kelp headline'), false);
  assert.match(removed, /Kept quay note/);
});
