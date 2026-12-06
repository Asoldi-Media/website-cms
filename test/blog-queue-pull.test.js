import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { isPostPublic } from '../server/blog.js';
import { createBlogQueuePull, runBlogQueueOnce, blogQueueEnabled, postsPerWeekValue } from '../server/blog-queue-pull.js';
import { normalizePostV2 } from '../server/posts/model.js';
import createCmsRoutes, { mountCmsAdmin } from '../server/routes.js';
import { createStore } from '../server/store.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, listen, postJson } from './_cms-boot.js';

const WHEN = Date.parse('2026-06-15T15:30:00.000Z');
const WHEN_ISO = '2026-06-15T15:30:00.000Z';
const SITE_KEY = 'verksted-lia';

const SEED = {
  version: 2,
  site: { name: 'Eksempel Verksted', language: 'nb', locale: 'nb-NO' },
  routes: { blogIndex: '/blogg', blogPost: '/blogg/:slug' },
  shell: { file: '_cms/shell.html', sourceRoute: '/' },
  pages: [{ route: '/kontakt', title: 'Kontakt', kind: 'other', navLabel: 'Kontakt' }],
  seo: { version: 1, canonicalOrigin: 'https://example.invalid' },
};

const SHELL = '<!doctype html><html lang="nb"><head><meta charset="utf-8"><title>Shell</title></head><body><main data-cms-region="main"></main></body></html>';

function readyItem(extra = {}) {
  return {
    id: 'item-fukt-1',
    status: 'ready',
    contentHash: 'a'.repeat(64),
    title: 'Fukt i kjelleren på Lia',
    slug: 'fukt-i-kjelleren',
    excerpt: 'Slik ser du fukt tidlig.',
    html: '<h2>Tegn</h2><p>Se etter <strong>mørke</strong> flekker æøå. <a href="/kontakt" rel="sponsored">Kontakt</a> og <a href="https://partner.example/rad">partneren</a>.</p><script>alert("stjal")</script>',
    allowedExternalDomains: ['partner.example'],
    rel: 'noopener nofollow',
    categories: ['kjeller'],
    tags: ['fukt'],
    ...extra,
  };
}

function pendingItem() {
  return {
    id: 'item-venter-1',
    status: 'ready-client',
    contentHash: 'b'.repeat(64),
    title: 'Venter på gjennomgang',
    slug: 'venter',
    html: '<p>Ikke ute ennå.</p>',
  };
}

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function tempStore() {
  const root = mkdtempSync(path.join(tmpdir(), 'blog-pull-'));
  return { root, store: createStore(root) };
}

function pullFor(store, fetchImpl, extra = {}) {
  return createBlogQueuePull({
    hubUrl: 'http://127.0.0.1:9',
    siteKey: SITE_KEY,
    store,
    fetchImpl,
    queueEnabled: () => true,
    featureOn: () => true,
    enrolled: () => true,
    knownRoutes: () => ['/', '/kontakt', '/blogg'],
    clock: () => WHEN,
    log: { warn() {} },
    ...extra,
  });
}

test('normalizePostV2 keeps a valid auto marker and drops a partial one', () => {
  const hash = 'ab'.repeat(16);
  const post = normalizePostV2({ title: 'Fukt æøå', auto: { itemId: 'item-fukt-1', contentHash: hash }, blocks: [] });
  assert.deepEqual(post.auto, { itemId: 'item-fukt-1', contentHash: hash });
  assert.deepEqual(normalizePostV2(post).auto, post.auto);
  assert.equal(normalizePostV2({ title: 'Fukt', auto: { itemId: 'item-fukt-1' } }).auto, undefined);
  assert.equal(normalizePostV2({ title: 'Fukt', auto: { itemId: 'item-fukt-1', contentHash: 'not-hex' } }).auto, undefined);
  assert.equal(normalizePostV2({ title: 'Fukt', auto: { itemId: 'has space', contentHash: hash } }).auto, undefined);
});

test('the switch is a boolean true, and posts per week is an integer 0 to 3', () => {
  assert.equal(blogQueueEnabled({ blogQueue: { enabled: true } }), true);
  assert.equal(blogQueueEnabled({ blogQueue: { enabled: 'true' } }), false);
  assert.equal(blogQueueEnabled({}), false);
  assert.equal(blogQueueEnabled(null), false);
  assert.equal(postsPerWeekValue(0), 0);
  assert.equal(postsPerWeekValue(3), 3);
  assert.equal(postsPerWeekValue(1.5), null);
  assert.equal(postsPerWeekValue('2'), null);
  assert.equal(postsPerWeekValue(-1), null);
  assert.equal(postsPerWeekValue(4), null);
});

test('a tick stores a ready post once, updates on a new hash, and skips a bad hub', async () => {
  const { root, store } = tempStore();
  const seen = [];
  let failAck = true;
  const pull = pullFor(store, async (url, init = {}) => {
    seen.push({ url: String(url), headers: init.headers || {}, body: init.body });
    if (String(url).includes('/ack')) {
      if (failAck) {
        failAck = false;
        return json({ message: 'down' }, 500);
      }
      return json({ ok: true });
    }
    return json({ items: [readyItem(), pendingItem(), { id: 'item-annet', status: 'draft', title: 'Hoppes over', contentHash: 'c'.repeat(64) }] });
  });
  const first = await pull.run();
  assert.equal(first.pulled, 2);
  assert.equal(store.getAllPosts().length, 2);
  const ready = store.getAllPosts().find((post) => post.slug === 'fukt-i-kjelleren');
  const waiting = store.getAllPosts().find((post) => post.slug === 'venter');
  assert.equal(ready.status, 'published');
  assert.equal(ready.publishedAt, WHEN_ISO);
  assert.equal(ready.auto.itemId, 'item-fukt-1');
  assert.equal(isPostPublic(ready), true);
  assert.equal(waiting.status, 'pending');
  assert.equal(isPostPublic(waiting), false);
  const readyHtml = ready.blocks.map((block) => block.text || '').join('');
  assert.equal(readyHtml.includes('stjal'), false);
  assert.match(readyHtml, /href="\/kontakt"/);
  assert.match(readyHtml, /rel="noopener nofollow"/);
  assert.equal(readyHtml.includes('sponsored'), false);
  assert.equal(seen[0].headers['x-site-key'], SITE_KEY);
  assert.equal(store.getAllPosts().some((post) => post.slug === 'hoppes-over'), false);

  const second = await pull.run();
  assert.equal(second.pulled, 0);
  assert.equal(store.getAllPosts().length, 2);
  assert.equal(seen.filter((row) => row.url.endsWith('/ack')).length, 6);

  const changed = readyItem({ contentHash: 'd'.repeat(64), title: 'Fukt etter regn på Lia', slug: 'ny-adresse' });
  const updating = pullFor(store, async (url) => {
    if (String(url).endsWith('/ack')) return json({ ok: true });
    return json({ items: [changed] });
  });
  await updating.run();
  const posts = store.getAllPosts();
  assert.equal(posts.length, 2);
  const updated = posts.find((post) => post.auto?.itemId === 'item-fukt-1');
  assert.equal(updated.title, 'Fukt etter regn på Lia');
  assert.equal(updated.slug, 'fukt-i-kjelleren');
  assert.equal(updated.auto.contentHash, 'd'.repeat(64));
  rmSync(root, { recursive: true, force: true });
});

test('a deleted post is not created again, and a client edit is not overwritten or republished', async () => {
  const { root, store } = tempStore();
  let current = readyItem();
  const pull = pullFor(store, async (url) => (String(url).includes('/ack') ? json({ ok: true }) : json({ items: [current] })));
  await pull.run();
  const [post] = store.getAllPosts();
  assert.equal(store.deletePost(post.id).ok, true);
  await pull.run();
  assert.equal(store.getAllPosts().length, 0);

  await pull.run();
  assert.equal(store.getAllPosts().length, 0);
  const again = pullFor(store, async (url) => (String(url).includes('/ack') ? json({ ok: true }) : json({ items: [readyItem({ id: 'item-ny', slug: 'ny-tekst', contentHash: 'e'.repeat(64) })] })));
  await again.run();
  const created = store.getAllPosts()[0];
  const edited = store.updatePost(created.id, { title: 'Eierens tittel', status: 'draft' }, { id: 'u1', name: 'Eier' });
  assert.equal(edited.ok, true);
  const changed = pullFor(store, async (url) => (String(url).includes('/ack') ? json({ ok: true }) : json({ items: [readyItem({ id: 'item-ny', slug: 'ny-tekst', contentHash: 'f'.repeat(64), title: 'Ny versjon fra huben' })] })));
  await changed.run();
  const after = store.getPostById(created.id);
  assert.equal(after.status, 'draft');
  assert.equal(after.title, 'Eierens tittel');
  rmSync(root, { recursive: true, force: true });
});

test('two overlapping runs share one pull, and a closed switch never calls out', async () => {
  const { root, store } = tempStore();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let fetches = 0;
  const pull = pullFor(store, async (url) => {
    if (String(url).endsWith('/blog-queue')) {
      fetches += 1;
      await gate;
      return json({ items: [readyItem()] });
    }
    return json({ ok: true });
  });
  const first = pull.run();
  const second = pull.run();
  assert.equal(first, second);
  release();
  await first;
  assert.equal(fetches, 1);
  assert.equal(store.getAllPosts().length, 1);

  let calls = 0;
  const dark = pullFor(store, async () => { calls += 1; throw new Error('called'); }, {
    queueEnabled: () => { throw new Error('unread'); },
    knownRoutes: () => { throw new Error('routes'); },
  });
  assert.equal(dark.serves(), false);
  const skipped = await dark.run();
  assert.equal(skipped.skipped, 'off');
  assert.equal(calls, 0);

  const listWarnings = [];
  const oldHub = await runBlogQueueOnce({
    hubUrl: 'http://127.0.0.1:9',
    siteKey: SITE_KEY,
    store,
    fetchImpl: async () => json({ ok: true }),
    queueEnabled: () => true,
    featureOn: () => true,
    enrolled: () => true,
    log: { warn(message) { listWarnings.push(String(message)); } },
  });
  assert.equal(oldHub.ok, false);
  assert.equal(oldHub.skipped, 'hub');
  assert.equal(listWarnings.length, 1);

  const missing = await runBlogQueueOnce({
    hubUrl: 'http://127.0.0.1:9',
    siteKey: SITE_KEY,
    store,
    fetchImpl: async () => json({ message: 'missing' }, 404),
    queueEnabled: () => true,
    featureOn: () => true,
    enrolled: () => true,
    log: { warn() {} },
  });
  assert.equal(missing.skipped, 'nothing');
  assert.equal(store.getAllPosts().length, 1);

  const denied = await runBlogQueueOnce({
    hubUrl: 'http://127.0.0.1:9',
    siteKey: SITE_KEY,
    store,
    fetchImpl: async () => { throw new Error('down'); },
    queueEnabled: () => true,
    featureOn: () => true,
    enrolled: () => true,
    log: { warn() {} },
  });
  assert.equal(denied.skipped, 'hub');
  assert.equal(store.getAllPosts().length, 1);

  const quiet = pullFor(store, async () => { calls += 1; throw new Error('called'); }, {
    featureOn: () => { throw new Error('no feature'); },
  });
  assert.equal((await quiet.run()).skipped, 'feature-off');
  const unsigned = pullFor(store, async () => { calls += 1; throw new Error('called'); }, { enrolled: () => false });
  assert.equal((await unsigned.run()).skipped, 'not-enrolled');
  assert.equal(calls, 0);

  const many = Array.from({ length: 21 }, (_, index) => readyItem({
    id: `item-cap-${index}`,
    slug: `cap-${index}`,
    title: `Innlegg ${index}`,
    contentHash: (index + 1).toString(16).padStart(64, '0'),
  }));
  const capped = pullFor(store, async (url) => (String(url).endsWith('/ack') ? json({ ok: true }) : json({ items: many })));
  await capped.run();
  assert.equal(store.getAllPosts().filter((post) => String(post.auto?.itemId || '').startsWith('item-cap-')).length, 20);
  rmSync(root, { recursive: true, force: true });
});

async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((resolve) => globalThis.setTimeout(resolve, 20));
  }
  return false;
}

function queueCalls(state) {
  return state.calls.filter((row) => String(row.path || '').includes('/blog-queue') || String(row.path || '').includes('/blog-settings'));
}

async function startHub({ config, items = [], postsPerWeek = 1, onAck = null, settingsGet = true } = {}) {
  const state = { calls: [], items, postsPerWeek, settingsOpen: settingsGet, holdAcks: false, heldAnswered: 0, held: [] };
  // While `holdAcks` is on, a `published` ack is not answered until `releaseAcks()`.
  state.releaseAcks = () => {
    state.holdAcks = false;
    for (const release of state.held.splice(0)) release();
  };
  const app = express();
  app.use(express.json());
  const note = (req) => {
    state.calls.push({
      method: req.method,
      path: req.path,
      key: req.get('x-site-key') || '',
      credential: req.get('x-site-credential') || '',
      body: req.body,
    });
  };
  app.get('/api/hub/site-config', (req, res) => { note(req); res.json(config); });
  app.post('/api/hub/heartbeat', (req, res) => { note(req); res.json({ ok: true }); });
  app.get('/api/hub/sites/me/blog-queue', (req, res) => {
    note(req);
    res.json({ items: state.items });
  });
  app.post('/api/hub/sites/me/blog-queue/:id/ack', (req, res) => {
    note(req);
    if (onAck) return onAck(req, res);
    if (state.holdAcks && req.body?.status === 'published') {
      state.held.push(() => { state.heldAnswered += 1; res.json({ ok: true }); });
      return undefined;
    }
    res.json({ ok: true });
  });
  app.get('/api/hub/sites/me/blog-settings', (req, res) => {
    note(req);
    if (state.settingsOpen === false) return res.status(404).json({ message: 'no' });
    res.json({ cadence: state.postsPerWeek });
  });
  app.put('/api/hub/sites/me/blog-settings', (req, res) => {
    note(req);
    if (typeof req.body?.cadence === 'number') state.postsPerWeek = req.body.cadence;
    res.json({ cadence: state.postsPerWeek });
  });
  app.use((req, res) => { note(req); res.status(404).json({ message: 'no' }); });
  const server = await listen(app);
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function writeCredential(dataPath, hubUrl) {
  const origin = new URL(hubUrl).origin;
  const credential = randomBytes(32).toString('base64url');
  const dir = path.join(dataPath, 'cms', 'private', 'secrets');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'hub-credential.json'), `${JSON.stringify({
    version: 1,
    credential,
    createdAt: '2026-06-01T00:00:00.000Z',
    hubOrigin: origin,
    enrolledAt: '2026-06-01T00:00:00.000Z',
    enrolledHub: origin,
  }, null, 2)}\n`);
  return credential;
}

async function withSite(fn, { config, items, regulated = false, enrolled = true, onAck = null, settingsGet = true } = {}) {
  const hub = await startHub({ config, items, onAck, settingsGet });
  const root = mkdtempSync(path.join(tmpdir(), 'blog-pull-http-'));
  const dataPath = path.join(root, 'data');
  const publicPath = path.join(root, 'public');
  mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
  writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
  mkdirSync(path.join(dataPath, 'cms'), { recursive: true });
  const sections = regulated ? { compliance: { regulated: true, approvalRequired: true, categories: [] } } : {};
  writeFileSync(path.join(dataPath, 'cms', 'site-settings.json'), `${JSON.stringify({ sections })}\n`);
  const credential = enrolled ? writeCredential(dataPath, hub.url) : '';
  let server = null;
  let router = null;
  try {
    router = createCmsRoutes({
      hubUrl: hub.url,
      siteKey: SITE_KEY,
      dataPath,
      siteSeed: SEED,
      publicPath,
      hubEnroll: false,
      bootDelayMs: 600_000,
      clock: () => WHEN,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/cms', router);
    mountCmsAdmin(app, { publicPath, siteSeed: SEED, cms: router.cms });
    server = await listen(app);
    const origin = `http://127.0.0.1:${server.address().port}`;
    await fn({ origin, base: `${origin}/api/cms`, hub, router, credential });
  } finally {
    router?.cms?.scheduler?.stop();
    if (server) await new Promise((resolve) => server.close(resolve));
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function login(base) {
  for (let i = 0; i < 20; i += 1) {
    const res = await postJson(`${base}/admin/login`, { username: 'admin', password: TEST_ADMIN_PASSWORD });
    if (res.status === 200 && res.data?.token) return bearer(res.data.token);
    await new Promise((resolve) => globalThis.setTimeout(resolve, 50));
  }
  throw new Error('login failed');
}

async function send(base, method, route, { headers, body } = {}) {
  const res = await globalThis.fetch(`${base}${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, text, data };
}

async function page(origin, route) {
  const res = await globalThis.fetch(`${origin}${route}`);
  return { status: res.status, text: await res.text() };
}

const ENABLED = { name: 'Eksempel Verksted', websitePlan: 'tier-2-seo', blogQueue: { enabled: true } };

test('one tick publishes a ready item on the blog and in the sitemap, and a pending item waits for approval', async () => {
  await withSite(async ({ origin, base, hub, router, credential }) => {
    assert.ok(router.cms.scheduler.jobIds().includes('blog.queuePull'));
    await router.cms.scheduler.tick();
    const queue = hub.state.calls.filter((row) => row.path === '/api/hub/sites/me/blog-queue');
    const acks = hub.state.calls.filter((row) => row.path.endsWith('/ack'));
    assert.equal(queue.length, 1);
    assert.equal(queue[0].key, SITE_KEY);
    assert.equal(queue[0].credential, credential);
    assert.equal(acks.length, 2);
    assert.equal(acks.every((row) => row.key === SITE_KEY && row.credential === credential), true);

    const posts = router.cms.store.getAllPosts();
    assert.equal(posts.length, 2);
    const ready = posts.find((post) => post.auto?.itemId === 'item-fukt-1');
    const waiting = posts.find((post) => post.auto?.itemId === 'item-venter-1');
    assert.equal(ready.status, 'published');
    assert.equal(ready.publishedAt, WHEN_ISO);
    assert.equal(waiting.status, 'pending');

    const live = await page(origin, '/blogg/fukt-i-kjelleren');
    assert.equal(live.status, 200);
    assert.equal(live.text.includes('Fukt i kjelleren på Lia'), true);
    assert.equal(live.text.includes('æøå'), true);
    assert.equal(live.text.includes('stjal'), false);
    assert.equal(live.text.includes('item-fukt-1'), false);
    const hidden = await page(origin, '/blogg/venter');
    assert.equal(hidden.status, 404);
    assert.equal(hidden.text.includes('Venter på gjennomgang'), false);

    const map = await page(origin, '/sitemap.xml');
    assert.equal(map.text.includes('https://example.invalid/blogg/fukt-i-kjelleren'), true);
    assert.equal(map.text.includes('https://example.invalid/blogg/venter'), false);

    const auth = await login(base);
    const approved = await send(base, 'POST', `/admin/posts/${waiting.id}/approve`, { headers: auth });
    assert.equal(approved.status, 200, approved.text);
    const shown = await page(origin, '/blogg/venter');
    assert.equal(shown.status, 200);
    assert.equal(shown.text.includes('Venter på gjennomgang'), true);
    const mapAfter = await page(origin, '/sitemap.xml');
    assert.equal(mapAfter.text.includes('https://example.invalid/blogg/venter'), true);

    const forged = await send(base, 'PUT', `/admin/posts/${ready.id}`, {
      headers: auth,
      body: { title: 'Fukt i kjelleren på Lia', auto: { itemId: 'item-annen', contentHash: 'e'.repeat(64) } },
    });
    assert.equal(forged.status, 200, forged.text);
    assert.equal(router.cms.store.getPostById(ready.id).auto.itemId, 'item-fukt-1');

    const beforeQueue = hub.state.calls.filter((row) => row.path === '/api/hub/sites/me/blog-queue').length;
    await router.cms.blogQueue.run();
    assert.equal(router.cms.store.getAllPosts().length, 2);
    assert.equal(hub.state.calls.filter((row) => row.path === '/api/hub/sites/me/blog-queue').length, beforeQueue + 1);

    const config = await send(base, 'GET', '/config');
    assert.equal(config.data.blogQueue, undefined);
    const beforeSettings = hub.state.calls.filter((row) => row.path === '/api/hub/sites/me/blog-settings').length;
    const setting = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.deepEqual(setting.data, { enabled: true, postsPerWeek: 1 });
    assert.equal(hub.state.calls.filter((row) => row.method === 'GET' && row.path === '/api/hub/sites/me/blog-settings').length, beforeSettings + 1);
    const saved = await send(base, 'PUT', '/admin/blog/auto', { headers: auth, body: { postsPerWeek: 2 } });
    assert.deepEqual(saved.data, { enabled: true, postsPerWeek: 2 });
    const afterSave = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.deepEqual(afterSave.data, { enabled: true, postsPerWeek: 2 });
    const settingsCalls = () => hub.state.calls.filter((row) => row.path === '/api/hub/sites/me/blog-settings');
    assert.equal(settingsCalls().filter((row) => row.method === 'PUT').at(-1).body.cadence, 2);
    assert.equal(settingsCalls().every((row) => row.key === SITE_KEY && row.credential === credential), true);
    const count = settingsCalls().length;
    for (const postsPerWeek of [4, -1, 1.5, '2']) {
      const bad = await send(base, 'PUT', '/admin/blog/auto', { headers: auth, body: { postsPerWeek } });
      assert.equal(bad.status, 400, JSON.stringify(postsPerWeek));
    }
    assert.equal(settingsCalls().length, count);
    const anonymous = await send(base, 'GET', '/admin/blog/auto');
    assert.equal(anonymous.status, 401);
    assert.equal(settingsCalls().length, count);
  }, { config: ENABLED, items: [readyItem(), pendingItem()] });
});

test('a crash after the post is stored does not create a second post on the next pull', async () => {
  let acks = 0;
  await withSite(async ({ router }) => {
    await router.cms.hubConfig.get();
    const first = await router.cms.blogQueue.run();
    assert.equal(first.acked, 0);
    assert.equal(router.cms.store.getAllPosts().length, 1);
    const second = await router.cms.blogQueue.run();
    assert.equal(second.acked, 1);
    assert.equal(router.cms.store.getAllPosts().length, 1);
    assert.equal(acks, 2);
  }, {
    config: ENABLED,
    items: [readyItem()],
    onAck: (_req, res) => {
      acks += 1;
      if (acks === 1) return res.status(500).json({ message: 'down' });
      return res.json({ ok: true });
    },
  });
});

test('a regulated site stores a ready item as pending and does not publish it', async () => {
  await withSite(async ({ origin, router }) => {
    await router.cms.hubConfig.get();
    await router.cms.blogQueue.run();
    const [post] = router.cms.store.getAllPosts();
    assert.equal(post.status, 'pending');
    assert.equal(post.approval?.state, 'pending');
    assert.equal(post.publishedAt, '');
    assert.equal(post.auto.itemId, 'item-fukt-1');
    assert.equal(isPostPublic(post), false);
    const live = await page(origin, '/blogg/fukt-i-kjelleren');
    assert.equal(live.status, 404);
    const map = await page(origin, '/sitemap.xml');
    assert.equal(map.text.includes('fukt-i-kjelleren'), false);
  }, { config: ENABLED, items: [readyItem()], regulated: true });
});

test('a site with nothing switched on makes no pull calls and renders the same bytes', async () => {
  await withSite(async ({ origin, hub, router }) => {
    const beforePage = await page(origin, '/blogg/fukt-i-kjelleren');
    const beforeMap = await page(origin, '/sitemap.xml');
    const ran = await router.cms.blogQueue.run();
    assert.equal(ran.skipped, 'off');
    assert.equal(queueCalls(hub.state).length, 0);
    await router.cms.scheduler.tick();
    assert.equal(queueCalls(hub.state).length, 0);
    const afterPage = await page(origin, '/blogg/fukt-i-kjelleren');
    const afterMap = await page(origin, '/sitemap.xml');
    assert.equal(afterPage.status, beforePage.status);
    assert.equal(afterPage.text, beforePage.text);
    assert.equal(afterMap.text, beforeMap.text);
    assert.equal(router.cms.store.getAllPosts().length, 0);
  }, { config: { name: 'Eksempel Verksted', websitePlan: 'tier-2-seo' }, items: [readyItem()] });
});

test('the setting is not fetched when the feature, the switch or the credential is off', async () => {
  await withSite(async ({ base, hub, router }) => {
    await router.cms.hubConfig.get();
    const auth = await login(base);
    const closed = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.deepEqual(closed.data, { enabled: false, postsPerWeek: null });
    const put = await send(base, 'PUT', '/admin/blog/auto', { headers: auth, body: { postsPerWeek: 1 } });
    assert.equal(put.status, 404);
    assert.equal(queueCalls(hub.state).length, 0);
  }, { config: { name: 'Eksempel Verksted', websitePlan: 'tier-2-seo', blogQueue: { enabled: 'true' } }, enrolled: true });

  await withSite(async ({ base, hub, router }) => {
    await router.cms.hubConfig.get();
    const auth = await login(base);
    const missing = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.equal(missing.status, 404);
    const unsigned = await send(base, 'PUT', '/admin/blog/auto', { headers: auth, body: { postsPerWeek: 1 } });
    assert.equal(unsigned.status, 404);
    assert.equal(queueCalls(hub.state).length, 0);
  }, { config: ENABLED, enrolled: false });

  await withSite(async ({ base, hub, router }) => {
    await router.cms.hubConfig.get();
    const auth = await login(base);
    const off = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.equal(off.status, 404);
    assert.equal(queueCalls(hub.state).length, 0);
  }, { config: { name: 'Eksempel Verksted', websitePlan: 'tier-1-standard', blogQueue: { enabled: true } }, enrolled: true });
});

test('a 404 on the queue means nothing to pull and does not try another route', async () => {
  const { root, store } = tempStore();
  const urls = [];
  const result = await runBlogQueueOnce({
    hubUrl: 'http://127.0.0.1:9',
    siteKey: SITE_KEY,
    store,
    fetchImpl: async (url) => { urls.push(String(url)); return json({ message: 'missing' }, 404); },
    queueEnabled: () => true,
    featureOn: () => true,
    enrolled: () => true,
    log: { warn() {}, debug() {} },
  });
  assert.equal(result.skipped, 'nothing');
  assert.deepEqual(urls, ['http://127.0.0.1:9/api/hub/sites/me/blog-queue']);
  assert.equal(store.getAllPosts().length, 0);
  rmSync(root, { recursive: true, force: true });
});

test('an ack echoes the item contentHash, and a hash that is not 64 lowercase hex is not acked', async () => {
  const { root, store } = tempStore();
  const acks = [];
  const warnings = [];
  const odd = 'sha256-3q2+7w==';
  const pull = pullFor(store, async (url, init = {}) => {
    if (String(url).endsWith('/ack')) {
      acks.push(JSON.parse(init.body));
      return json({ ok: true });
    }
    return json({ items: [readyItem({ contentHash: odd })] });
  }, { log: { warn(message) { warnings.push(String(message)); } } });
  await pull.run();
  assert.equal(store.getAllPosts().length, 0);
  assert.equal(acks.length, 0);
  assert.equal(warnings.some((line) => line.includes('bad hash')), true);
  const good = 'd'.repeat(64);
  const again = pullFor(store, async (url, init = {}) => {
    if (String(url).endsWith('/ack')) {
      acks.push(JSON.parse(init.body));
      return json({ ok: true });
    }
    return json({ items: [readyItem({ id: 'item-ok', slug: 'ok-tekst', contentHash: good })] });
  });
  await again.run();
  assert.equal(acks.at(-1).contentHash, good);
  assert.equal(acks.at(-1).status, 'published');
  rmSync(root, { recursive: true, force: true });
});

test('a body that sanitises to nothing is not published and is ack-failed', async () => {
  const { root, store } = tempStore();
  const acks = [];
  const pull = pullFor(store, async (url, init = {}) => {
    if (String(url).endsWith('/ack')) {
      acks.push(JSON.parse(init.body));
      return json({ ok: true });
    }
    return json({ items: [readyItem({ html: '<script>alert(1)</script><style>p{}</style>' })] });
  });
  await pull.run();
  assert.equal(store.getAllPosts().filter((post) => post.status === 'published').length, 0);
  assert.equal(acks.length, 1);
  assert.equal(acks[0].status, 'ack-failed');
  assert.equal(acks[0].contentHash, 'a'.repeat(64));
  rmSync(root, { recursive: true, force: true });
});

test('a hub body over 1 MB in bytes fails the pull, including the text fallback', async () => {
  const { root, store } = tempStore();
  const pull = pullFor(store, async () => ({
    ok: true,
    status: 200,
    text: async () => 'æ'.repeat(600_000),
  }));
  const result = await pull.run();
  assert.equal(result.ok, false);
  assert.equal(store.getAllPosts().length, 0);
  rmSync(root, { recursive: true, force: true });
});

test('a failed cadence read keeps the last saved value and the control stays available', async () => {
  await withSite(async ({ base, hub }) => {
    const auth = await login(base);
    hub.state.postsPerWeek = 3;
    const fromHub = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.equal(fromHub.status, 200, fromHub.text);
    assert.equal(fromHub.data.postsPerWeek, 3);
    assert.equal(hub.state.calls.some((row) => row.method === 'GET' && row.path === '/api/hub/sites/me/blog-settings'), true);
    hub.state.settingsOpen = false;
    const first = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.data.enabled, true);
    // The successful read above is kept on this site, so the failed read answers with it.
    assert.equal(first.data.postsPerWeek, 3);
    hub.state.settingsOpen = true;
    const put = await send(base, 'PUT', '/admin/blog/auto', { headers: auth, body: { postsPerWeek: 2 } });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.data.postsPerWeek, 2);
    hub.state.settingsOpen = false;
    const again = await send(base, 'GET', '/admin/blog/auto', { headers: auth });
    assert.equal(again.status, 200, again.text);
    assert.deepEqual(again.data, { enabled: true, postsPerWeek: 2 });
  }, { config: ENABLED });
});

test('a refused re-delivery keeps the stored tombstone, and a deleted post stays deleted', async () => {
  await withSite(async ({ hub, router }) => {
    await router.cms.hubConfig.get();
    hub.state.items = [readyItem()];
    await router.cms.blogQueue.run();
    const [post] = router.cms.store.getAllPosts();
    assert.ok(post);
    hub.state.items = [readyItem({ contentHash: 'b'.repeat(64), html: '<p>Melatonin hjelper mot søvnløshet.</p>' })];
    await router.cms.blogQueue.run();
    const ackOf = () => hub.state.calls.filter((row) => String(row.path).endsWith('/ack'));
    assert.equal(ackOf().at(-1).body.status, 'ack-failed');
    const kept = router.cms.store.blogPullTombstone('item-fukt-1');
    assert.equal(kept.refused, false);
    assert.equal(kept.refusedHash, 'b'.repeat(64));
    assert.equal(kept.contentHash, 'a'.repeat(64));
    await router.cms.blogQueue.run();
    assert.equal(ackOf().at(-1).body.status, 'ack-failed');
    assert.equal(router.cms.store.deletePost(post.id).ok, true);
    hub.state.items = [readyItem({ contentHash: 'c'.repeat(64), html: '<p>Ren tekst om fukt.</p>' })];
    await router.cms.blogQueue.run();
    assert.equal(router.cms.store.getAllPosts().length, 0);
  }, { config: ENABLED, items: [], regulated: true });
});

test('an ack dropped on the network is sent again on the next tick', async () => {
  const { root, store } = tempStore();
  let drop = true;
  const acks = [];
  let items = [readyItem()];
  const pull = pullFor(store, async (url, init = {}) => {
    if (String(url).endsWith('/ack')) {
      if (drop) {
        drop = false;
        throw new Error('drop');
      }
      acks.push(JSON.parse(init.body));
      return json({ ok: true });
    }
    return json({ items });
  });
  const first = await pull.run();
  assert.equal(first.acked, 0);
  assert.equal(store.getAllPosts().length, 1);
  items = [];
  const second = await pull.run();
  rmSync(root, { recursive: true, force: true });
  assert.equal(second.acked, 1);
  assert.equal(acks.length, 1);
  assert.equal(acks[0].status, 'published');
  assert.equal(acks[0].contentHash, 'a'.repeat(64));
  assert.equal(acks[0].slug, 'fukt-i-kjelleren');
});

function hubAcceptsAck(body) {
  if (body.reason != null && (typeof body.reason !== 'string' || body.reason.length > 200)) return false;
  if (body.blockedTerms != null) {
    if (!Array.isArray(body.blockedTerms) || body.blockedTerms.length > 20) return false;
    for (const term of body.blockedTerms) {
      if (typeof term !== 'string' || term.length < 1 || term.length > 80) return false;
    }
  }
  return true;
}

test('a refusal ack is trimmed to the hub limits, including a 109-character claim term', async () => {
  const term = 't'.repeat(109);
  const recorded = [];
  const store = {
    posts: [],
    tombs: [],
    getAllPosts() { return this.posts; },
    createPost() {
      return {
        ok: false,
        code: 'claims-blocked',
        error: `\u0001${'r'.repeat(250)}`,
        terms: [`  ${term}  `, '', term, 'kept'],
      };
    },
    blogPullTombstones() { return this.tombs.map((row) => ({ ...row })); },
    blogPullTombstone(id) { return this.blogPullTombstones().find((row) => row.id === id) || null; },
    rememberBlogPull(entry) {
      const id = String(entry?.id || '');
      this.tombs = this.tombs.filter((row) => row.id !== id);
      if (id) this.tombs.push({ ...entry });
    },
  };
  const pull = pullFor(store, async (url, init = {}) => {
    if (String(url).endsWith('/ack')) {
      const body = JSON.parse(init.body);
      if (!hubAcceptsAck(body)) return json({ message: 'no' }, 400);
      recorded.push(body);
      return json({ ok: true });
    }
    return json({ items: [readyItem()] });
  });
  await pull.run();
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].status, 'ack-failed');
  assert.deepEqual(recorded[0].blockedTerms, ['t'.repeat(80), 'kept']);
  assert.equal(recorded[0].reason, 'r'.repeat(200));
  assert.equal(recorded[0].contentHash, 'a'.repeat(64));
});

test('a refused item is not described as stored when the ack fails', async () => {
  const warnings = [];
  const store = {
    getAllPosts: () => [],
    createPost: () => ({ ok: false, code: 'claims-blocked', error: 'blocked', terms: ['melatonin'] }),
    blogPullTombstones: () => [],
    blogPullTombstone: () => null,
    rememberBlogPull() {},
  };
  const pull = pullFor(store, async (url) => (
    String(url).endsWith('/ack') ? json({ message: 'down' }, 500) : json({ items: [readyItem()] })
  ), { log: { warn(message) { warnings.push(String(message)); } } });
  await pull.run();
  const line = warnings.find((entry) => entry.includes('the hub did not accept the ack'));
  assert.equal(typeof line, 'string');
  assert.equal(line.includes('did not store item-fukt-1'), true);
  assert.equal(line.includes('stored item-fukt-1 but'), false);
});

test('a batch longer than 20 items is capped and a warning is logged', async () => {
  const { root, store } = tempStore();
  const warnings = [];
  const many = Array.from({ length: 21 }, (_, index) => readyItem({
    id: `item-over-${index}`,
    slug: `over-${index}`,
    title: `Innlegg ${index}`,
    contentHash: (index + 1).toString(16).padStart(64, '0'),
  }));
  const pull = pullFor(store, async (url) => (
    String(url).endsWith('/ack') ? json({ ok: true }) : json({ items: many })
  ), { log: { warn(message) { warnings.push(String(message)); } } });
  await pull.run();
  const stored = store.getAllPosts().filter((post) => String(post.auto?.itemId || '').startsWith('item-over-'));
  rmSync(root, { recursive: true, force: true });
  assert.equal(stored.length, 20);
  assert.equal(warnings.some((line) => line.includes('21') && line.includes('20')), true);
});

test('a missing title or an unknown status is ack-failed, and a bad id or a bad hash is only logged', async () => {
  const { root, store } = tempStore();
  const acks = [];
  const warnings = [];
  const pull = pullFor(store, async (url, init = {}) => {
    if (String(url).endsWith('/ack')) {
      acks.push({ url: String(url), body: JSON.parse(init.body) });
      return json({ ok: true });
    }
    return json({
      items: [
        readyItem({ id: 'item-notitle', title: '   ', slug: 'ingen', contentHash: 'a'.repeat(64) }),
        readyItem({ id: 'bad id', slug: 'bad', contentHash: 'b'.repeat(64) }),
        readyItem({ id: 'item-badhash', slug: 'bad-hash', contentHash: 'sha256-3q2+7w==' }),
        readyItem({ id: 'item-draft', status: 'draft', slug: 'kladd', contentHash: 'c'.repeat(64) }),
      ],
    });
  }, { log: { warn(message) { warnings.push(String(message)); } } });
  await pull.run();
  const ids = acks.map((row) => decodeURIComponent(row.url.split('/').at(-2))).sort();
  const posts = store.getAllPosts().length;
  rmSync(root, { recursive: true, force: true });
  assert.deepEqual(ids, ['item-draft', 'item-notitle']);
  assert.equal(acks.every((row) => row.body.status === 'ack-failed' && row.body.contentHash.length === 64), true);
  assert.equal(posts, 0);
  assert.equal(warnings.some((line) => line.includes('bad id')), true);
  assert.equal(warnings.some((line) => line.includes('bad hash')), true);
});

test('publishing a pending pulled post sends a second ack with the same hash', async () => {
  await withSite(async ({ base, hub, router }) => {
    await router.cms.hubConfig.get();
    await router.cms.scheduler.tick();
    const waiting = router.cms.store.getAllPosts().find((post) => post.auto?.itemId === 'item-venter-1');
    assert.equal(waiting.status, 'pending');
    const auth = await login(base);
    const approved = await send(base, 'POST', `/admin/posts/${waiting.id}/approve`, { headers: auth });
    assert.equal(approved.status, 200, approved.text);
    const ackRows = () => hub.state.calls.filter((row) => String(row.path).includes('item-venter-1') && String(row.path).endsWith('/ack'));
    // The hub call goes out after the answer to the editor.
    await waitFor(() => ackRows().length >= 2);
    const acks = ackRows();
    assert.equal(acks.length, 2);
    assert.equal(acks[0].body.status, 'pending-client');
    assert.equal(acks[1].body.status, 'published');
    assert.equal(acks[1].body.contentHash, 'b'.repeat(64));
    assert.equal(acks[1].body.slug, waiting.slug);
    assert.equal(acks[1].body.contentHash, acks[0].body.contentHash);
  }, { config: ENABLED, items: [pendingItem()] });
});

// ---- Owed published acks, ack outcomes and the 429 / network stops ----

/** A faithful stand-in for the hub's queue and ack routes (same rules as blog-queue-routes.js). */
function stubHub(initial) {
  const state = {
    now: WHEN,
    items: new Map(initial.map((row) => [row.id, { ...row, hubStatus: 'ready' }])),
    acks: [],
    mode: 'on',
    forced: null,
    retryAfter: null,
  };
  const reply = (status, body = {}, headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
    json: async () => body,
  });
  async function fetchImpl(url, init = {}) {
    const href = String(url);
    if (href.endsWith('/ack')) {
      const id = decodeURIComponent(href.split('/').at(-2));
      const body = JSON.parse(init.body);
      state.acks.push({ id, body });
      if (state.mode === 'down') throw new TypeError('fetch failed');
      if (state.mode === 'disabled') return reply(404, { code: 'disabled' });
      if (state.forced) {
        const forced = typeof state.forced === 'function' ? state.forced(id, body) : state.forced;
        if (forced) {
          const answer = typeof forced === 'object' ? forced : { status: forced, body: {} };
          return reply(answer.status, answer.body, state.retryAfter ? { 'retry-after': String(state.retryAfter) } : {});
        }
      }
      const row = state.items.get(id);
      if (!row) return reply(404, { code: 'not_found' });
      if (row.hubStatus === 'pending-client' && body.status === 'published' && body.contentHash === row.contentHash) {
        row.hubStatus = 'published';
        row.slug = body.slug;
        return reply(200, { ok: true });
      }
      if (row.hubStatus !== 'delivered' && row.hubStatus !== 'ready') {
        return row.contentHash === body.contentHash ? reply(200, { ok: true, idempotent: true }) : reply(409, { code: 'content' });
      }
      if (row.contentHash !== body.contentHash) return reply(409, { code: 'content' });
      row.hubStatus = body.status;
      row.slug = body.slug;
      return reply(200, { ok: true });
    }
    if (state.mode === 'down') throw new TypeError('fetch failed');
    if (state.mode === 'disabled') return reply(404, { code: 'disabled' });
    const items = [];
    for (const row of state.items.values()) {
      // A pending-client item is not served again; a ready item that was never acked is.
      if (row.hubStatus === 'ready' || row.hubStatus === 'delivered') items.push({ ...row });
      if (row.hubStatus === 'ready') row.hubStatus = 'delivered';
    }
    return reply(200, { items });
  }
  return { state, fetchImpl, status: (id) => state.items.get(id)?.hubStatus };
}

function owedOf(store, id) {
  return store.blogPullTombstone(id)?.ackOwed === true;
}

function pendingPost(store, itemId) {
  return store.getAllPosts().find((post) => post.auto?.itemId === itemId);
}

function stubPull(store, hub, extra = {}) {
  return pullFor(store, hub.fetchImpl, { clock: () => hub.state.now, ...extra });
}

test('a 409 clears the owed ack, a 500 keeps it, and a clean tick sends it', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([readyItem()]);
  hub.state.forced = 500;
  const pull = stubPull(store, hub);
  await pull.run();
  assert.equal(owedOf(store, 'item-fukt-1'), true);
  await pull.run();
  assert.equal(owedOf(store, 'item-fukt-1'), true);
  hub.state.forced = null;
  const clean = await pull.run();
  assert.equal(clean.acked >= 1, true);
  assert.equal(owedOf(store, 'item-fukt-1'), false);
  assert.equal(hub.status('item-fukt-1'), 'published');

  const second = stubHub([readyItem({ id: 'item-409', contentHash: 'c'.repeat(64) })]);
  second.state.forced = 409;
  const { store: other, root: otherRoot } = tempStore();
  await stubPull(other, second).run();
  assert.equal(owedOf(other, 'item-409'), false);
  const count = second.state.acks.length;
  second.state.forced = null;
  second.state.items.clear();
  await stubPull(other, second).run();
  assert.equal(second.state.acks.length, count, 'nothing is owed, so nothing is sent');
  rmSync(root, { recursive: true, force: true });
  rmSync(otherRoot, { recursive: true, force: true });
});

test('400 and the hub\'s own 404 not_found settle an owed ack, and a plain 404, 401, 403 and 3xx keep it', async () => {
  const notFound = { status: 404, body: { code: 'not_found' } };
  for (const [code, settles] of [[400, true], [notFound, true], [404, false], [401, false], [403, false], [302, false], [503, false]]) {
    const { root, store } = tempStore();
    const hub = stubHub([readyItem()]);
    hub.state.forced = code;
    const warnings = [];
    await stubPull(store, hub, { log: { warn: (line) => warnings.push(String(line)) } }).run();
    assert.equal(owedOf(store, 'item-fukt-1'), !settles, `status ${JSON.stringify(code)}`);
    if (code === 400) assert.equal(warnings.filter((line) => line.includes('(400)')).length, 1);
    assert.equal(warnings.some((line) => /x-site|credential|secret/i.test(line)), false);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a hub 404 with code disabled keeps the ack owed until the hub is on again', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([readyItem()]);
  const pull = stubPull(store, hub);
  hub.state.mode = 'on';
  // The queue answers, then the hub is paused before the ack lands.
  const original = hub.fetchImpl;
  let pulledOnce = false;
  const wrapped = async (url, init) => {
    if (String(url).endsWith('/ack')) hub.state.mode = 'disabled';
    pulledOnce = true;
    return original(url, init);
  };
  const paused = pullFor(store, wrapped, { clock: () => hub.state.now });
  await paused.run();
  assert.equal(pulledOnce, true);
  assert.equal(owedOf(store, 'item-fukt-1'), true);
  assert.equal(hub.status('item-fukt-1'), 'delivered');
  hub.state.mode = 'disabled';
  await pull.run();
  assert.equal(owedOf(store, 'item-fukt-1'), true);
  hub.state.mode = 'on';
  await pull.run();
  assert.equal(owedOf(store, 'item-fukt-1'), false);
  assert.equal(hub.status('item-fukt-1'), 'published');
  rmSync(root, { recursive: true, force: true });
});

test('a pending post that goes pending, draft, published reaches published on the hub on the next tick', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([pendingItem()]);
  const pull = stubPull(store, hub);
  await pull.run();
  assert.equal(hub.status('item-venter-1'), 'pending-client');
  const post = pendingPost(store, 'item-venter-1');
  assert.equal(store.updatePost(post.id, { status: 'draft' }, {}).ok, true);
  assert.equal(store.updatePost(post.id, { status: 'published' }, {}).ok, true);
  // No notify call at all: the tombstone alone decides.
  hub.state.now += 6 * 3600 * 1000;
  await pull.run();
  assert.equal(hub.status('item-venter-1'), 'published');
  assert.equal(owedOf(store, 'item-venter-1'), false);
  const sent = hub.state.acks.filter((row) => row.body.status === 'published');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.contentHash, 'b'.repeat(64));
  rmSync(root, { recursive: true, force: true });
});

test('a client-edited slug longer than the hub accepts is acked capped, so the hub still reaches published', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([pendingItem()]);
  const pull = stubPull(store, hub);
  await pull.run();
  const post = pendingPost(store, 'item-venter-1');
  assert.equal(store.updatePost(post.id, { slug: 'x'.repeat(200), status: 'published' }, {}).ok, true);
  hub.state.now += 6 * 3600 * 1000;
  await pull.run();
  assert.equal(hub.status('item-venter-1'), 'published');
  const sent = hub.state.acks.filter((row) => row.body.status === 'published');
  assert.equal(sent.length, 1);
  assert.ok(String(sent[0].body.slug).length <= 120, `slug ${String(sent[0].body.slug).length} chars`);
  rmSync(root, { recursive: true, force: true });
});

test('a scheduled pending post is acked published once its time comes', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([pendingItem()]);
  const pull = stubPull(store, hub);
  await pull.run();
  const post = pendingPost(store, 'item-venter-1');
  const at = new Date(WHEN + 2 * 3600 * 1000).toISOString();
  assert.equal(store.updatePost(post.id, { status: 'scheduled', scheduledAt: at }, {}).ok, true);
  hub.state.now += 6 * 3600 * 1000;
  await pull.run();
  // Still scheduled on disk? The read flips it, so it was due by this tick's time on the real clock only when the date has passed.
  store.publishDuePosts(new Date(WHEN + 3 * 3600 * 1000));
  assert.equal(pendingPost(store, 'item-venter-1').status, 'published');
  hub.state.now += 6 * 3600 * 1000;
  await pull.run();
  assert.equal(hub.status('item-venter-1'), 'published');
  assert.equal(owedOf(store, 'item-venter-1'), false);
  rmSync(root, { recursive: true, force: true });
});

test('a restored published revision is acked published', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([pendingItem()]);
  const pull = stubPull(store, hub);
  await pull.run();
  const post = pendingPost(store, 'item-venter-1');
  store.updatePost(post.id, { status: 'published' }, {});
  store.updatePost(post.id, { status: 'draft' }, {});
  const withRevisions = pendingPost(store, 'item-venter-1');
  const revision = withRevisions.revisions.find((row) => row.status === 'published');
  assert.ok(revision, 'a published revision exists');
  const restored = store.restorePostRevision(post.id, revision.n, {});
  assert.equal(restored.ok, true);
  assert.equal(restored.post.status, 'published');
  const notify = await pull.notifyPublished(restored.post, withRevisions);
  assert.equal(notify.ok, true);
  assert.equal(hub.status('item-venter-1'), 'published');
  rmSync(root, { recursive: true, force: true });
});

test('publishing while the CMS gate is off is owed locally with no hub call, and goes out when the gate is on', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([pendingItem()]);
  let on = true;
  const pull = stubPull(store, hub, { featureOn: () => on });
  await pull.run();
  const post = pendingPost(store, 'item-venter-1');
  const published = store.updatePost(post.id, { status: 'published' }, {});
  on = false;
  const before = hub.state.acks.length;
  const result = await pull.notifyPublished(published.post, post);
  assert.equal(result.ok, false);
  assert.equal(hub.state.acks.length, before);
  assert.equal(owedOf(store, 'item-venter-1'), true);
  assert.equal(store.blogPullTombstone('item-venter-1').status, 'published');
  assert.equal(hub.status('item-venter-1'), 'pending-client');
  on = true;
  await pull.run();
  assert.equal(hub.status('item-venter-1'), 'published');
  assert.equal(owedOf(store, 'item-venter-1'), false);
  rmSync(root, { recursive: true, force: true });
});

test('a published ack that meets a disabled hub is sent after the hub is on again', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([pendingItem()]);
  const pull = stubPull(store, hub);
  await pull.run();
  const post = pendingPost(store, 'item-venter-1');
  const published = store.updatePost(post.id, { status: 'published' }, {});
  hub.state.mode = 'disabled';
  assert.equal((await pull.notifyPublished(published.post, post)).ok, false);
  assert.equal(owedOf(store, 'item-venter-1'), true);
  await pull.run();
  assert.equal(owedOf(store, 'item-venter-1'), true);
  hub.state.mode = 'on';
  await pull.run();
  assert.equal(hub.status('item-venter-1'), 'published');
  assert.equal(owedOf(store, 'item-venter-1'), false);
  rmSync(root, { recursive: true, force: true });
});

test('a 429 stops acking for the tick, keeps the rest owed and honours Retry-After', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([
    readyItem({ id: 'item-a', slug: 'a', title: 'A', contentHash: '1'.repeat(64) }),
    readyItem({ id: 'item-b', slug: 'b', title: 'B', contentHash: '2'.repeat(64) }),
    readyItem({ id: 'item-c', slug: 'c', title: 'C', contentHash: '3'.repeat(64) }),
  ]);
  hub.state.forced = 429;
  hub.state.retryAfter = 120;
  const pull = stubPull(store, hub, { siteKey: 'rate-limited-site' });
  await pull.run();
  assert.equal(hub.state.acks.length, 1);
  for (const id of ['item-a', 'item-b', 'item-c']) assert.equal(owedOf(store, id), true, id);
  hub.state.forced = null;
  // 60 seconds later: still held.
  hub.state.now += 60 * 1000;
  await pull.run();
  assert.equal(hub.state.acks.length, 1);
  hub.state.now += 61 * 1000;
  await pull.run();
  for (const id of ['item-a', 'item-b', 'item-c']) assert.equal(owedOf(store, id), false, id);
  assert.equal(hub.status('item-c'), 'published');
  rmSync(root, { recursive: true, force: true });
});

test('owed acks stop after the first network error', async () => {
  const { root, store } = tempStore();
  for (const id of ['item-a', 'item-b', 'item-c']) {
    store.rememberBlogPull({ id, contentHash: 'd'.repeat(64), pulledAt: WHEN_ISO, fingerprint: '', status: 'published', slug: id, refused: false, ackOwed: true });
  }
  let calls = 0;
  const pull = pullFor(store, async (url) => {
    if (String(url).endsWith('/ack')) {
      calls += 1;
      throw new TypeError('fetch failed');
    }
    return json({ items: [] });
  });
  const result = await pull.run();
  assert.equal(result.ok, true);
  assert.equal(calls, 1);
  assert.equal(['item-a', 'item-b', 'item-c'].every((id) => owedOf(store, id)), true);
  rmSync(root, { recursive: true, force: true });
});

test('an owed ack set during the await survives when the first ack settles', async () => {
  const { root, store } = tempStore();
  const hub = stubHub([pendingItem()]);
  const original = hub.fetchImpl;
  const pull = pullFor(store, async (url, init) => {
    const answer = await original(url, init);
    if (String(url).endsWith('/ack') && JSON.parse(init.body).status === 'pending-client') {
      // The editor published the post while this ack was in flight.
      const post = pendingPost(store, 'item-venter-1');
      const published = store.updatePost(post.id, { status: 'published' }, {});
      assert.equal(published.ok, true);
      store.rememberBlogPull({ ...store.blogPullTombstone('item-venter-1'), status: 'published', ackOwed: true });
    }
    return answer;
  }, { clock: () => hub.state.now });
  await pull.run();
  assert.equal(owedOf(store, 'item-venter-1'), true);
  hub.state.now += 6 * 3600 * 1000;
  await pull.run();
  assert.equal(hub.status('item-venter-1'), 'published');
  assert.equal(owedOf(store, 'item-venter-1'), false);
  rmSync(root, { recursive: true, force: true });
});

test('a pulled slug is cut to 120 characters, also when it is built from the title', async () => {
  const { root, store } = tempStore();
  const longTitle = `Fukt i kjelleren ${'og mugg i veggene '.repeat(12)}`.trim();
  const hub = stubHub([
    readyItem({ id: 'item-long-slug', slug: `lang-${'x'.repeat(200)}`, contentHash: '4'.repeat(64) }),
    readyItem({ id: 'item-long-title', slug: '', title: longTitle, contentHash: '5'.repeat(64) }),
  ]);
  await stubPull(store, hub).run();
  for (const id of ['item-long-slug', 'item-long-title']) {
    const post = pendingPost(store, id);
    assert.equal(post.slug.length <= 120, true, id);
    assert.equal(post.slug.length > 20, true, id);
  }
  assert.equal(hub.state.acks.every((row) => row.body.slug.length <= 120 && row.body.slug.length > 0), true);
  assert.equal(hub.status('item-long-title'), 'published');
  rmSync(root, { recursive: true, force: true });
});

test('an unreachable hub does not delay the answer to an approve or a post edit', async () => {
  await withSite(async ({ base, hub, router }) => {
    await router.cms.hubConfig.get();
    await router.cms.scheduler.tick();
    const auth = await login(base);
    const waiting = router.cms.store.getAllPosts().find((post) => post.auto?.itemId === 'item-venter-1');
    assert.equal(waiting.status, 'pending');
    hub.state.holdAcks = true;
    const started = Date.now();
    const approved = await send(base, 'POST', `/admin/posts/${waiting.id}/approve`, { headers: auth });
    const took = Date.now() - started;
    assert.equal(approved.status, 200, approved.text);
    assert.equal(hub.state.heldAnswered, 0, 'the hub has not answered yet');
    assert.equal(took < 1000, true, `took ${took} ms`);
    // The owed flag is already on disk before any fetch finished.
    assert.equal(router.cms.store.blogPullTombstone('item-venter-1').ackOwed, true);
    hub.state.releaseAcks();
    await waitFor(() => router.cms.store.blogPullTombstone('item-venter-1').ackOwed !== true);
    assert.equal(router.cms.store.blogPullTombstone('item-venter-1').ackOwed === true, false);
  }, {
    config: ENABLED,
    items: [pendingItem()],
    onAck: null,
  });
});

test('with no hub site config and default settings the blog pull scheduler is not serving', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'blog-pull-quiet-'));
  const router = createCmsRoutes({ dataPath: root, adminSecret: 'test-secret', hubEnroll: false, bootDelayMs: 600_000 });
  try {
    const ran = await router.cms.scheduler.tick({ boot: true });
    assert.deepEqual([router.cms.scheduler.jobIds().includes('blog.queuePull'), ran.ran.includes('blog.queuePull')], [true, false]);
  } finally {
    router.cms.scheduler.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
