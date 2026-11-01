import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, browser, createProduct, payStripe, withShop } from './_shop-harness.js';
import { resolveFeatures } from '../server/features.js';
import { createFeatureBlocks, createFeatureGuard, featureBlocksPath } from '../server/feature-routes.js';
import { runLocalBlogOnce } from '../server/local-blog-job.js';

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
