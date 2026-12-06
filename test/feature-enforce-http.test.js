import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, browser, createProduct, payStripe, withShop } from './_shop-harness.js';
import { resolveFeatures } from '../server/features.js';
import { createFeatureBlocks, createFeatureGuard, featureBlocksPath } from '../server/feature-routes.js';
import { runLocalBlogOnce } from '../server/local-blog-job.js';
import createCmsRoutes from '../server/routes.js';

// These tests read the sample posts, which a site only gets when asked for.
process.env.CMS_SEED_TEST_POSTS = '1';

/** site-config with a feature tree for a set of services and an agency spec. */
function siteConfig({ services, tierId = 'tier-1-standard', spec = {}, enforcement = 'log' }) {
  const resolved = resolveFeatures({ services, tierId, spec });
  const eff = (key) => resolved.effective.has(key);
  return {
    name: 'Butikk',
    features: { users: true, ecommerce: eff('shop'), blog: eff('blog'), analytics: eff('analytics') },
    ecommerceCatalogType: eff('shop') ? 'normal' : null,
    featureTree: { v: 1, registryVersion: '2.3.0', rev: 3, plan: tierId, services: resolved.services, entitled: [...resolved.entitled], defaults: spec.defaults || {}, values: resolved.values, locks: spec.locks || [] },
    featureEnforcement: enforcement,
  };
}

const ECOM = ['site', 'changes', 'blog', 'ecom'];

/** Switch the hub's answer and make the CMS read it now (GET /config always asks the hub). */
async function useConfig(hub, base, config) {
  hub.siteConfig = config;
  assert.equal((await fetch(`${base}/config`)).status, 200);
}

async function snapshot(base, admin) {
  const v = browser(base);
  const out = {};
  const posts = await fetch(`${base}/posts`);
  out.posts = { status: posts.status, body: await posts.text() };
  const post = await fetch(`${base}/posts/test-innlegg-1`);
  out.post = { status: post.status, body: await post.text() };
  const code = await v.post('/cart/code', { code: 'NOPE' });
  out.code = { status: code.status, location: code.location };
  const lists = await api(base, admin, 'GET', '/lists');
  out.lists = { status: lists.status, body: JSON.stringify(lists.data) };
  const reviews = await fetch(`${base}/reviews`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: 'nope' }) });
  out.reviews = { status: reviews.status, body: await reviews.text() };
  return out;
}

test('enforcement log mode: no response changes compared with off, and the would-block hits are counted (negative control)', async () => {
  // Discounts switched off by the owner, the blog and email not in the plan: every request below hits a key that is off.
  const plan = { services: ['site', 'changes', 'ecom'], spec: { revoke: ['blog'] } };
  await withShop(async ({ base, root, hub, admin }) => {
    await useConfig(hub, base, siteConfig({ ...plan, enforcement: 'log' }));
    assert.equal((await api(base, admin, 'PUT', '/features', { rev: 1, set: { 'shop.discounts': false, 'reviews.onsite': false } })).status, 200);
    await useConfig(hub, base, siteConfig({ ...plan, enforcement: 'off' }));
    const off = await snapshot(base, admin);
    assert.equal(existsSync(featureBlocksPath(root)), false, 'off mode records nothing');
    await useConfig(hub, base, siteConfig({ ...plan, enforcement: 'log' }));
    const logged = await snapshot(base, admin);
    assert.deepEqual(logged, off, 'log mode serves exactly what off mode serves');
    assert.equal(off.posts.status, 200, 'posts still served in log mode');
    const lines = readFileSync(featureBlocksPath(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const keys = new Set(lines.map((l) => l.key));
    for (const key of ['blog.posts', 'shop.discounts', 'forms.lists', 'reviews.onsite']) assert.ok(keys.has(key), `${key} counted`);
    assert.ok(lines.every((l) => l.mode === 'log'));
    // The heartbeat reports today's count.
    await fetch(`${base}/config`);
    let beat;
    for (let i = 0; i < 100 && !beat; i += 1) {
      beat = hub.heartbeats.find((b) => (b.featureBlocksDaily || []).some((d) => d.count >= 5));
      if (!beat) await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(beat, 'a heartbeat carries the daily block count');
    const today = beat.featureBlocksDaily.at(-1);
    assert.match(today.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(today.top.some((t) => t.key === 'blog.posts' && t.route === 'GET /posts'));
  });
});

test('enforcement on mode: posts are 404 when the blog is off even though posts exist; a discount code is 404 when discounts are off', async () => {
  await withShop(async ({ base, hub, admin }) => {
    await useConfig(hub, base, siteConfig({ services: ECOM, enforcement: 'log' }));
    assert.equal((await fetch(`${base}/posts`)).status, 200, 'the sample posts exist');
    assert.equal((await api(base, admin, 'PUT', '/features', { rev: 1, set: { 'shop.discounts': false, 'blog.posts': false } })).status, 200);
    await useConfig(hub, base, siteConfig({ services: ECOM, enforcement: 'on' }));
    const posts = await fetch(`${base}/posts`);
    assert.equal(posts.status, 404);
    assert.equal((await posts.json()).code, 'feature_off');
    assert.equal((await fetch(`${base}/posts/test-innlegg-1`)).status, 404);
    const code = await browser(base).post('/cart/code', { code: 'SOMMER' });
    assert.equal(code.status, 404);
    assert.match(code.text, /Ikke tilgjengelig/, 'a form post gets a page');
    const adminCall = await api(base, admin, 'GET', '/admin/posts');
    assert.equal(adminCall.status, 403);
    assert.deepEqual([adminCall.data.code, adminCall.data.key], ['feature_off', 'blog.posts']);
    assert.equal((await api(base, admin, 'GET', '/features')).status, 200, 'the features themselves are core');
    assert.equal((await fetch(`${base}/cart.json`)).status, 200, 'what is on keeps working');
  });
});

test('enforcement on mode: payment notices and refunds of existing orders still work with the shop off', async () => {
  await withShop(async ({ base, hub, admin }) => {
    await useConfig(hub, base, siteConfig({ services: ECOM, enforcement: 'on' }));
    const coffee = await createProduct(base, admin, { name: 'Kaffe', price: 199 });
    const v = browser(base);
    await v.post('/cart/add', { product: coffee.id });
    await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'ola@example.com' });
    // The shop is switched off while the buyer pays.
    await useConfig(hub, base, siteConfig({ services: ['site', 'changes', 'blog'], enforcement: 'on' }));
    assert.equal((await fetch(`${base}/catalog`)).status, 404, 'the catalog is gone');
    assert.equal((await v.post('/cart/add', { product: coffee.id })).status, 404, 'no new carts');
    assert.equal((await payStripe(hub, v, 'cs_test_1')).status, 200, 'the return of a started payment finalizes it');
    const notify = await fetch(`${base}/checkout/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkout.completed', id: 'cs_test_1' }) });
    assert.equal(notify.status, 200);
    const order = (await api(base, admin, 'GET', '/orders')).data[0];
    assert.equal(order.paymentStatus, 'paid');
    const refund = await api(base, admin, 'POST', `/orders/${order.id}/refund`, { amount: 50 });
    assert.equal(refund.status, 200, JSON.stringify(refund.data));
    assert.equal((await api(base, admin, 'GET', `/orders/${order.id}`)).status, 200);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/reports/vat')).status, 200, 'bookkeeping reports stay');
  });
});

test('enforcement on mode: a tier-1 site whose spec turns on the display catalog serves /catalog but takes no orders', async () => {
  await withShop(async ({ base, hub, admin }) => {
    await useConfig(hub, base, siteConfig({ services: ['site', 'changes', 'blog'], spec: { defaults: { shop: true } }, enforcement: 'log' }));
    await createProduct(base, admin, { name: 'Lunsjmeny', price: 149 });
    await useConfig(hub, base, siteConfig({ services: ['site', 'changes', 'blog'], spec: { defaults: { shop: true } }, enforcement: 'on' }));
    const catalog = await fetch(`${base}/catalog`);
    assert.equal(catalog.status, 200, 'bound menus keep working');
    assert.equal((await catalog.json()).products.length, 1);
    assert.equal((await browser(base).post('/cart/add', { product: 'x' })).status, 404, 'no checkout on a display catalog');
  });
});

test('feature guard: an error resolving the tree or reading the config allows the request', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-guard-'));
  try {
    const blocks = createFeatureBlocks({ dataPath: root, flushDelayMs: 0 });
    const broken = createFeatureGuard({ getConfig: async () => ({ featureEnforcement: 'on' }), isEffective: () => { throw new Error('bad tree'); }, blocks, log: { warn() {} } });
    assert.equal((await broken.check('shop')).allowed, true);
    const noConfig = createFeatureGuard({ getConfig: async () => { throw new Error('down'); }, isEffective: () => false, blocks });
    assert.equal((await noConfig.check('shop')).allowed, true);
    const on = createFeatureGuard({ getConfig: async () => ({ featureEnforcement: 'on' }), isEffective: () => false, blocks });
    assert.deepEqual(await on.check('shop', { route: 'GET /catalog' }), { allowed: false, effective: false, mode: 'on' });
    assert.equal((await on.check('core')).allowed, true);
    assert.equal(blocks.today(), 1);
    assert.equal(blocks.daily().at(-1).top[0].route, 'GET /catalog');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('local posts run only while blog.autoPosts is effective', async () => {
  const result = await runLocalBlogOnce({ env: { LOCAL_BLOG_ENABLED: '1' }, featureOn: async () => false });
  assert.deepEqual(result, { ok: false, skipped: 'feature-off' });
  const disabled = await runLocalBlogOnce({ env: {}, featureOn: async () => true });
  assert.equal(disabled.skipped, 'disabled', 'the env switch still comes first');
  const notConfigured = await runLocalBlogOnce({ env: { LOCAL_BLOG_ENABLED: '1' }, featureOn: async () => true });
  assert.equal(notConfigured.skipped, 'not-configured');
});

function blockLines(root) {
  return existsSync(featureBlocksPath(root)) ? readFileSync(featureBlocksPath(root), 'utf8').split('\n').filter((l) => l.trim()) : [];
}

test('feature blocks: the 500-line day cap holds across three restarts on the same day', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-blocks-'));
  try {
    const clock = { now: Date.parse('2026-11-01T09:00:00Z') };
    for (let start = 0; start < 3; start += 1) {
      // Each start is a new process: nothing carried over in memory.
      const blocks = createFeatureBlocks({ dataPath: root, clock: () => clock.now, flushDelayMs: 0 });
      for (let i = 0; i < 300; i += 1) {
        blocks.record({ key: 'blog.posts', route: 'GET /posts', mode: 'log' });
        clock.now += 1000;
      }
      blocks.flush();
    }
    assert.equal(blockLines(root).length, 500, 'at most 500 lines that day');
    const blocks = createFeatureBlocks({ dataPath: root, clock: () => clock.now, flushDelayMs: 0 });
    assert.equal(blocks.today(), 900, 'every block is still counted');
    // The next day writes lines again.
    clock.now = Date.parse('2026-11-02T09:00:00Z');
    blocks.record({ key: 'blog.posts', route: 'GET /posts', mode: 'log' });
    assert.equal(blockLines(root).length, 501);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('feature blocks: a second process sees the lines the first one wrote (a recount every 50 lines)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-blocks-'));
  try {
    const clock = { now: Date.parse('2026-11-01T09:00:00Z') };
    const a = createFeatureBlocks({ dataPath: root, clock: () => clock.now, flushDelayMs: 0 });
    const b = createFeatureBlocks({ dataPath: root, clock: () => clock.now, flushDelayMs: 0 });
    for (let i = 0; i < 400; i += 1) {
      a.record({ key: 'shop', route: 'GET /catalog', mode: 'log' });
      b.record({ key: 'shop', route: 'GET /catalog', mode: 'log' });
    }
    const n = blockLines(root).length;
    assert.ok(n >= 500 && n < 600, `two processes stay close to the cap (${n} lines)`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('feature blocks: prune keeps the lines of the last 14 days, and the daily job is registered', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-blocks-'));
  try {
    const DAY = 24 * 60 * 60 * 1000;
    const clock = { now: Date.parse('2026-10-01T10:00:00Z') };
    const blocks = createFeatureBlocks({ dataPath: root, clock: () => clock.now, flushDelayMs: 0 });
    for (let d = 0; d < 20; d += 1) {
      for (let i = 0; i < 3; i += 1) blocks.record({ key: 'blog.posts', route: 'GET /posts', mode: 'log' });
      clock.now += DAY;
    }
    clock.now -= DAY; // the last day written: 2026-10-20
    assert.deepEqual(blocks.prune({ now: clock.now }), { kept: 42, dropped: 18 });
    const dates = new Set(blockLines(root).map((l) => JSON.parse(l).at.slice(0, 10)));
    assert.equal(dates.size, 14);
    assert.ok(!dates.has('2026-10-06') && dates.has('2026-10-07') && dates.has('2026-10-20'));
    assert.deepEqual(blocks.prune({ now: clock.now }), { kept: 42, dropped: 0 }, 'a second run changes nothing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const routerRoot = mkdtempSync(path.join(tmpdir(), 'asoldi-blocks-'));
  try {
    const router = createCmsRoutes({ dataPath: routerRoot, siteKey: 'prune-site', adminSecret: 'test-secret' });
    router.cms.scheduler.stop();
    assert.ok(router.cms.scheduler.jobIds().includes('features.blocks.prune'));
  } finally {
    rmSync(routerRoot, { recursive: true, force: true });
  }
});

test('enforcement log mode: the site tracker records no would-blocks on a plan without analytics', async () => {
  await withShop(async ({ base, root, hub }) => {
    // Tier 1 without the analytics key.
    await useConfig(hub, base, siteConfig({ services: ['site', 'changes', 'blog'], enforcement: 'log' }));
    assert.equal((await fetch(`${base}/analytics/collect.js`)).status, 200);
    const collect = await fetch(`${base}/analytics/collect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [{ type: 'pageview', path: '/' }] }) });
    assert.equal(collect.status, 200);
    const tracker = blockLines(root).map((l) => JSON.parse(l)).filter((l) => l.route.includes('/analytics/collect'));
    assert.deepEqual(tracker, []);
    // In on mode the tracker keeps collecting too.
    await useConfig(hub, base, siteConfig({ services: ['site', 'changes', 'blog'], enforcement: 'on' }));
    assert.equal((await fetch(`${base}/analytics/collect.js`)).status, 200);
  });
});

test('feature guard: a request never waits for the hub; with no config at hand it is served and checked in the background', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-guard-'));
  try {
    const blocks = createFeatureBlocks({ dataPath: root, flushDelayMs: 0 });
    let resolveConfig;
    const pending = new Promise((r) => { resolveConfig = r; });
    const guard = createFeatureGuard({ getConfig: () => pending, peekConfig: () => null, isEffective: () => false, blocks });
    let nexted = 0;
    guard.middleware({ method: 'GET', path: '/posts' }, {}, () => { nexted += 1; });
    assert.equal(nexted, 1, 'served at once');
    assert.equal(blocks.today(), 0);
    resolveConfig({ featureEnforcement: 'log' });
    await new Promise((r) => setImmediate(r));
    assert.equal(blocks.today(), 1, 'recorded when the config came');
    // A config at hand that says on refuses at once, without asking getConfig.
    const seen = [];
    const on = createFeatureGuard({ getConfig: () => new Promise(() => {}), peekConfig: () => ({ featureEnforcement: 'on' }), isEffective: () => false, blocks });
    const res = { status(code) { seen.push(code); return this; }, json() { return this; }, type() { return this; }, send() { return this; } };
    on.middleware({ method: 'GET', path: '/posts', get: () => '' }, res, () => seen.push('next'));
    assert.deepEqual(seen, [404]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('local posts: a site without blog.autoPosts says so once per start, naming the key', async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, LOCAL_BLOG_ENABLED: process.env.LOCAL_BLOG_ENABLED };
  process.env.NODE_ENV = 'test';
  process.env.LOCAL_BLOG_ENABLED = '1';
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-blogjob-'));
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  const express = (await import('express')).default;
  const { listen } = await import('./_cms-boot.js');
  const app = express();
  app.use(express.json());
  // No hub: the built-in config has no SEO bundle, so blog.autoPosts is not on.
  const router = createCmsRoutes({ dataPath: root, siteKey: 'blog-site', adminSecret: 'test-secret', hubEnroll: false, bootDelayMs: 60_000 });
  app.use('/api/cms', router);
  const server = await listen(app);
  const tick = (now) => fetch(`http://127.0.0.1:${server.address().port}/api/cms/_test/tick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now }) }).then((r) => r.json());
  try {
    const start = Date.now();
    await tick(new Date(start + 60_000).toISOString());
    await tick(new Date(start + 7 * 60 * 60_000).toISOString());
    await tick(new Date(start + 14 * 60 * 60_000).toISOString());
    assert.ok(router.cms.scheduler.state().jobs['blog.autoPosts'].runs >= 3, 'the job ran on every tick');
    const told = lines.filter((l) => l.includes('[local-blog]') && l.includes('blog.autoPosts'));
    assert.equal(told.length, 1, told.join(' | '));
  } finally {
    console.log = log;
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
