// GET /api/cms/health on a booted CMS with a stand-in hub on 127.0.0.1: the explicit key list, no-store, the key
// fingerprint, the seed file hash, the hub check without the site key, and nothing secret or personal in the body.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import createCmsRoutes from '../server/routes.js';
import { isPublicAnalyticsEnabled, setPublicAnalyticsEnabled } from '../server/analytics-flag.js';
import { HEALTH_KEYS, createHealth, healthShopMode, noteSsrError, siteKeyFingerprint, ssrHealth } from '../server/health.js';
import { DEFAULT_HUB_URL, inferHubSource } from '../server/hub-source.js';
import { loadedSiteSeedHash, loadSiteSeed, seedFileHash } from '../server/site-seed.js';
import { listen } from './_cms-boot.js';

const SITE_KEY = 'health-site-key-0123456789abcdef';
const ADMIN_HASH = '$2a$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuvwxyz01234';

/**
 * Stand-in hub: its config carries a pending admin, which must never reach the health body. The site config
 * answers only after release(), so a test decides when the CMS first has a hub answer (the scheduler's catch-up
 * on the first request asks for it at once).
 */
async function standInHub({ features = { ecommerce: true } } = {}) {
  const state = { health: 0, sawKey: [], siteConfig: 0 };
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const app = express();
  app.use((req, _res, next) => {
    if (req.get('x-site-key') || req.query.site_key) state.sawKey.push(req.path);
    next();
  });
  app.get('/api/health', (_req, res) => {
    state.health += 1;
    res.json({ ok: true });
  });
  app.get('/api/hub/site-config', async (_req, res) => {
    state.siteConfig += 1;
    await released;
    res.json({ name: 'Example', features, pendingAdmin: { username: 'owner', passwordHash: ADMIN_HASH } });
  });
  app.use((_req, res) => res.status(404).json({ ok: false }));
  const server = await listen(app);
  return {
    state,
    release,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      release();
      return new Promise((r) => server.close(r));
    },
  };
}

/** Hub paths a CMS sends the site key to on its own: the shop status, and the scheduler's config fetch and heartbeat. */
const KEYED_HUB_PATHS = ['/api/hub/shop/status', '/api/hub/site-config', '/api/hub/heartbeat'];

const SEED_V2 = {
  version: 2,
  contract: { version: 2, minCms: '2.3.0' },
  generatedAt: '2026-11-02T10:00:00.000Z',
  site: { name: 'Example', language: 'nb', domain: 'example.test' },
  publish: { target: 'staging', at: '2026-11-02T10:00:00.000Z' },
  routes: { cart: '/handlekurv', product: '/produkter/:slug', aliases: { '/cart': 'cart' } },
  shell: { file: '_cms/shell.html', hash: `sha256:${'c'.repeat(64)}` },
  pages: [{ route: '/', kind: 'home' }],
  unknownKey: { kept: 'in the file only' },
};

async function bootSite({ hubUrl, seed = SEED_V2, crlf = false, hubSource = 'file', siteConfig = null, writeSeed = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cms-health-'));
  const publicPath = join(root, 'public');
  mkdirSync(join(publicPath, '_cms'), { recursive: true });
  writeFileSync(join(publicPath, 'index.html'), '<!doctype html><title>x</title>');
  writeFileSync(join(publicPath, '_cms', 'shell.html'), '<!doctype html><title>shell</title>');
  const seedPath = join(root, 'cms.site.json');
  const text = `${JSON.stringify(seed, null, 2)}\n`;
  if (writeSeed) writeFileSync(seedPath, crlf ? text.replace(/\n/g, '\r\n') : text);
  if (siteConfig) writeFileSync(join(root, 'cms.config.json'), JSON.stringify(siteConfig));
  const app = express();
  app.use(express.json());
  // A held site config (standInHub) must not time out while a test looks at health before releasing it.
  const router = createCmsRoutes({ dataPath: join(root, 'data'), hubUrl, siteKey: SITE_KEY, adminSecret: 'health-test-secret', siteSeedPath: seedPath, publicPath, hubEnroll: false, hubSource, hubTimeoutMs: 60_000 });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  return {
    base,
    text,
    close: async () => {
      router.cms.scheduler.stop();
      await new Promise((r) => server.close(r));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function allKeys(value, out = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.add(k); allKeys(v, out); }
  return out;
}

/** GET /health until the first hub check is done (the first answer may come before it, with checkedAt null). */
async function healthAfterHubCheck(base) {
  let res;
  let raw;
  let body;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    res = await fetch(`${base}/health`);
    raw = await res.text();
    body = JSON.parse(raw);
    if (body.hub.checkedAt) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { res, raw, body };
}

test('health answers with the explicit key list, no-store, the fingerprint and the seed file hash', async () => {
  const hub = await standInHub();
  const site = await bootSite({ hubUrl: hub.url, crlf: true });
  try {
    const { res, raw, body } = await healthAfterHubCheck(site.base);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(body), [...HEALTH_KEYS]);
    assert.equal(body.ok, true);
    assert.equal(body.contractVersion, 2);
    assert.equal(body.seedVersion, 2, "the highest cms.site.json version this CMS reads");
    assert.match(body.packageVersion, /^\d+\.\d+\.\d+/);
    assert.equal(body.siteKeyFingerprint, createHash('sha256').update(SITE_KEY).digest('hex').slice(0, 12));
    assert.equal(body.seed.hash, seedFileHash(Buffer.from(site.text)), 'hash of the file bytes, CRLF read as LF');
    assert.deepEqual({ ...body.seed, hash: undefined }, { version: 2, hash: undefined, generatedAt: '2026-11-02T10:00:00.000Z', publishTarget: 'staging' });
    assert.deepEqual(body.shell, { present: true, hash: SEED_V2.shell.hash });
    assert.deepEqual(body.routes, { cart: '/handlekurv', product: '/produkter/:slug' });
    assert.equal(body.hub.reachable, true);
    assert.equal(body.hub.source, 'file');
    assert.ok(Number.isFinite(Date.parse(body.hub.checkedAt)));
    assert.deepEqual(body.shop, { mode: '', testMode: false, testOrders: 0, providersReady: [] }, 'no hub config read yet: the shop mode is not known');
    assert.deepEqual(body.ssr, { errors24h: 0, lastErrorAt: null });
    assert.deepEqual(body.data, { writable: true });
    assert.equal(typeof body.uptimeSec, 'number');
    // Negative controls: no secret, no hub address, no hub data.
    for (const key of ['siteKey', 'pendingAdmin', 'passwordHash', 'hubUrl', 'adminSecret', 'username']) assert.ok(!allKeys(body).has(key), key);
    for (const secret of [SITE_KEY, ADMIN_HASH, hub.url, '127.0.0.1']) assert.ok(!raw.includes(secret), `the body names ${secret}`);
    assert.equal(hub.state.health, 1);
    assert.ok(!hub.state.sawKey.includes('/api/health'), 'the reachability check never sends the site key');
    assert.deepEqual(hub.state.sawKey.filter((path) => !KEYED_HUB_PATHS.includes(path)), [], 'only the calls the CMS already makes carry the key');
    assert.ok(hub.state.siteConfig <= 1, 'health never asks for the site config (only the scheduler\'s first catch-up does)');
    // Once the CMS has read its hub config (here the held answer, then /config), a shop site reports sell.
    hub.release();
    assert.equal((await fetch(`${site.base}/config`)).status, 200);
    const after = await (await fetch(`${site.base}/health`)).json();
    assert.equal(after.shop.mode, 'sell');
    assert.equal(hub.state.health, 1, 'the shop mode needs no extra hub check');
  } finally {
    await site.close();
    await hub.close();
  }
});

test('shop mode: the seed section first, then the hub config the CMS read, else not known; never a fixed default', async () => {
  const hub = await standInHub({ features: { ecommerce: false, blog: true } });
  try {
    // A site without a shop: '' before the CMS has a hub answer, 'none' after.
    const plain = await bootSite({ hubUrl: hub.url });
    try {
      assert.equal((await healthAfterHubCheck(plain.base)).body.shop.mode, '');
      hub.release();
      await fetch(`${plain.base}/config`);
      assert.equal((await (await fetch(`${plain.base}/health`)).json()).shop.mode, 'none', 'a site without a shop never reports sell');
    } finally {
      await plain.close();
    }
    // A version 2 seed that sets shop.mode closed reports closed at once, whatever the hub says.
    const closedSeed = { ...SEED_V2, setup: { sections: { 'shop.mode': { mode: 'closed' } } } };
    const closed = await bootSite({ hubUrl: hub.url, seed: closedSeed });
    try {
      assert.equal((await (await fetch(`${closed.base}/health`)).json()).shop.mode, 'closed');
      await fetch(`${closed.base}/config`);
      assert.equal((await (await fetch(`${closed.base}/health`)).json()).shop.mode, 'closed', 'the seed section wins over the hub features');
    } finally {
      await closed.close();
    }
  } finally {
    await hub.close();
  }
  // A site with no hub link: the config the CMS runs on is the fallback, so its features decide.
  const unlinked = await bootSite({ hubUrl: '' });
  const trackerBefore = isPublicAnalyticsEnabled();
  try {
    setPublicAnalyticsEnabled(!trackerBefore);
    assert.equal((await (await fetch(`${unlinked.base}/health`)).json()).shop.mode, process.env.CMS_DEV_ECOMMERCE === '1' ? 'sell' : 'none');
    assert.equal(isPublicAnalyticsEnabled(), !trackerBefore, 'a health request never flips the public analytics switch');
  } finally {
    setPublicAnalyticsEnabled(trackerBefore);
    await unlinked.close();
  }
});

test('healthShopMode and createHealth report only a known shop mode', async () => {
  assert.equal(healthShopMode(), '');
  assert.equal(healthShopMode({ seed: { setup: { sections: { 'shop.mode': 'display' } } } }), 'display');
  assert.equal(healthShopMode({ seed: { setup: { sections: { 'shop.mode': { mode: 'closed' } } } }, hubConfig: { features: { ecommerce: true } } }), 'closed');
  assert.equal(healthShopMode({ seed: { setup: { sections: { 'shop.mode': 'bogus' } } }, hubConfig: { features: { ecommerce: true } } }), 'sell', 'a mode outside the list falls through');
  assert.equal(healthShopMode({ hubConfig: { features: { ecommerce: false } } }), 'none');
  assert.equal(healthShopMode({ hubConfig: { name: 'x' } }), '', 'a config without features says nothing');
  assert.equal((await createHealth().body()).shop.mode, '', 'no default mode');
  assert.equal((await createHealth({ shopMode: () => 'bogus' }).body()).shop.mode, '');
  assert.equal((await createHealth({ shopMode: () => { throw new Error('x'); } }).body()).shop.mode, '');
});

test('the hub check runs at most once per five minutes', async () => {
  let calls = 0;
  let clock = 1_000_000;
  const health = createHealth({
    hubUrl: 'http://hub.test',
    hubSource: 'env',
    fetchImpl: async () => { calls += 1; return new Response('{}', { status: 200 }); },
    now: () => clock,
  });
  const first = await Promise.all([health.body(), health.body(), health.body()]);
  assert.equal(calls, 1, 'one check in flight');
  assert.equal(first[0].hub.reachable, true);
  clock += 4 * 60 * 1000;
  await health.body();
  assert.equal(calls, 1);
  clock += 2 * 60 * 1000;
  await health.body();
  assert.equal(calls, 2);
});

test('an unreachable, failing or redirecting hub is reported as not reachable; no hub is not reachable', async () => {
  for (const fetchImpl of [async () => { throw new Error('down'); }, async () => new Response('', { status: 503 }), async () => new Response('', { status: 302, headers: { location: 'http://elsewhere.test' } })]) {
    const body = await createHealth({ hubUrl: 'http://hub.test', fetchImpl }).body();
    assert.equal(body.hub.reachable, false);
    assert.equal(body.hub.source, 'unknown', 'a legacy server.js that does not say where the address came from');
  }
  let called = false;
  const none = await createHealth({ hubUrl: '', hubSource: 'env', fetchImpl: async () => { called = true; return new Response('{}'); } }).body();
  assert.deepEqual(none.hub, { reachable: false, source: 'env', checkedAt: null });
  assert.equal(called, false);
  assert.equal(none.siteKeyFingerprint, '');
});

test('a version 1 seed or a seed object reports version 1, no routes, no shell and no file hash', async () => {
  const body = await createHealth({ seed: () => ({ version: 1, generatedAt: '' }) }).body();
  assert.deepEqual(body.seed, { version: 1, hash: '', generatedAt: '', publishTarget: '' });
  assert.deepEqual(body.routes, {});
  assert.deepEqual(body.shell, { present: false, hash: '' });
});

const never = () => new Promise(() => {});

test('a hub that hangs never holds up the answer: the first one comes within about a second, later ones at once', async () => {
  let fetches = 0;
  const shop = { readyProviders: never, store: { getAllOrders: () => [] } };
  const health = createHealth({ hubUrl: 'http://hub.test', hubSource: 'env', fetchImpl: () => { fetches += 1; return never(); }, shop });
  const started = Date.now();
  const first = await health.body();
  const firstMs = Date.now() - started;
  assert.ok(firstMs < 1500, `the first answer took ${firstMs} ms`);
  assert.deepEqual(first.hub, { reachable: false, source: 'env', checkedAt: null }, 'not checked yet');
  assert.deepEqual(first.shop.providersReady, []);
  const again = Date.now();
  const second = await health.body();
  assert.ok(Date.now() - again < 200, 'a request while the check is still running answers at once');
  assert.equal(second.hub.checkedAt, null);
  assert.equal(fetches, 1, 'one check at a time');
});

test('a stale hub result is served while the next check runs in the background', async () => {
  let clock = 5_000_000;
  let release = null;
  let fetches = 0;
  const health = createHealth({
    hubUrl: 'http://hub.test',
    now: () => clock,
    fetchImpl: () => {
      fetches += 1;
      if (fetches === 1) return Promise.resolve(new Response('{}', { status: 200 }));
      return new Promise((resolve) => { release = () => resolve(new Response('', { status: 503 })); });
    },
  });
  const fresh = await health.body();
  assert.equal(fresh.hub.reachable, true);
  const firstCheckedAt = fresh.hub.checkedAt;
  clock += 6 * 60 * 1000;
  const started = Date.now();
  const stale = await health.body();
  assert.ok(Date.now() - started < 200, 'the stale answer does not wait for the hub');
  assert.equal(fetches, 2, 'the refresh started');
  assert.deepEqual(stale.hub, { reachable: true, source: 'unknown', checkedAt: firstCheckedAt });
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const next = await health.body();
  assert.equal(next.hub.reachable, false, 'the finished check is served next');
  assert.notEqual(next.hub.checkedAt, firstCheckedAt);
  assert.equal(fetches, 2);
});

test('ready providers are capped at the hub timeout, and test orders are counted once per check, not per request', async () => {
  let orderReads = 0;
  const shop = {
    db: { getSettings: () => ({ orders: { testMode: false } }) },
    store: { getAllOrders: () => { orderReads += 1; return [{ test: true }]; } },
    readyProviders: never,
  };
  const health = createHealth({ hubUrl: 'http://hub.test', fetchImpl: async () => new Response('{}', { status: 200 }), shop, hubTimeoutMs: 50, firstWaitMs: 1000 });
  const started = Date.now();
  const body = await health.body();
  assert.ok(Date.now() - started < 900, 'providers that never answer stop at the hub timeout');
  assert.equal(body.hub.reachable, true);
  assert.ok(body.hub.checkedAt);
  assert.deepEqual(body.shop, { mode: '', testMode: false, testOrders: 1, providersReady: [] });
  for (let i = 0; i < 5; i += 1) await health.body();
  assert.equal(orderReads, 1, 'orders are read in the cached check only');
});

test('the seed hash and the seed fields describe the seed the CMS loaded: the skipped candidate and a later file change never show', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cms-health-seedfile-'));
  const before = process.env.CMS_SITE_SEED;
  let server = null;
  try {
    const broken = join(root, 'broken.json');
    const good = join(root, 'good.json');
    writeFileSync(broken, '{ not json');
    const text = `${JSON.stringify({ version: 2, generatedAt: '2026-11-01T00:00:00.000Z', site: { name: 'Example' }, publish: { target: 'staging', at: '2026-11-01T00:00:00.000Z' } })}\n`;
    writeFileSync(good, text);
    process.env.CMS_SITE_SEED = good;
    const loaded = loadSiteSeed({ siteSeedPath: broken });
    assert.equal(loaded.generatedAt, '2026-11-01T00:00:00.000Z', 'the CMS loads the second candidate');
    assert.equal(loadedSiteSeedHash(loaded), seedFileHash(Buffer.from(text)));
    assert.equal(loadedSiteSeedHash(loadSiteSeed({ siteSeed: { version: 1 } })), '', 'a seed object has no file hash');
    assert.equal(loadedSiteSeedHash({ version: 1 }), '', 'nor does a seed loadSiteSeed did not read');
    const app = express();
    app.use('/api/cms', createCmsRoutes({ dataPath: join(root, 'data'), hubUrl: '', siteKey: SITE_KEY, adminSecret: 'health-test-secret', siteSeedPath: broken, publicPath: root, hubEnroll: false, hubSource: 'env' }));
    server = await listen(app);
    const base = `http://127.0.0.1:${server.address().port}/api/cms`;
    const first = (await (await fetch(`${base}/health`)).json()).seed;
    assert.deepEqual(first, { version: 2, hash: seedFileHash(Buffer.from(text)), generatedAt: '2026-11-01T00:00:00.000Z', publishTarget: 'staging' });
    assert.notEqual(first.hash, seedFileHash(readFileSync(broken)), 'negative control: never the hash of the file it skipped');
    // The file changes on disk; the CMS keeps serving the seed it loaded, and health keeps describing that seed.
    const changed = `${JSON.stringify({ version: 2, generatedAt: '2026-11-02T00:00:00.000Z', site: { name: 'Example, renamed' }, publish: { target: 'production', at: '2026-11-02T00:00:00.000Z' } })}\n`;
    writeFileSync(good, changed);
    const later = (await (await fetch(`${base}/health`)).json()).seed;
    assert.deepEqual(later, first, 'hash, generatedAt and publishTarget all come from the loaded snapshot');
    assert.notEqual(later.hash, seedFileHash(Buffer.from(changed)), 'negative control: the changed file is not reported before a restart');
  } finally {
    if (server) await new Promise((r) => server.close(r));
    if (before === undefined) delete process.env.CMS_SITE_SEED;
    else process.env.CMS_SITE_SEED = before;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a legacy server.js started from another folder still gets the hub source from the cms.config.json beside the seed', async () => {
  const hub = await standInHub();
  const before = process.env.CMS_HUB_URL;
  delete process.env.CMS_HUB_URL;
  // The working directory of this test run holds no cms.config.json; only the seed's folder does.
  const site = await bootSite({ hubUrl: hub.url, hubSource: '', siteConfig: { hubUrl: hub.url } });
  try {
    const { body } = await healthAfterHubCheck(site.base);
    assert.equal(body.hub.source, 'file');
  } finally {
    await site.close();
    await hub.close();
    if (before !== undefined) process.env.CMS_HUB_URL = before;
  }
});

test('a server.js that does not name the hub source gets the source startSite would name', () => {
  const file = { hubUrl: 'https://hub.example' };
  assert.equal(inferHubSource({ hubUrl: 'https://env.example', env: { CMS_HUB_URL: 'https://env.example' }, fileConfig: file }), 'env');
  assert.equal(inferHubSource({ hubUrl: '', env: { CMS_HUB_URL: '' }, fileConfig: file }), 'env', 'defined precedence: an empty CMS_HUB_URL means no hub');
  assert.equal(inferHubSource({ hubUrl: 'https://hub.example', env: { CMS_HUB_URL: '' }, fileConfig: file }), 'file', 'truthy precedence: an empty CMS_HUB_URL falls through to the file');
  assert.equal(inferHubSource({ hubUrl: 'https://hub.example', env: {}, fileConfig: file }), 'file');
  assert.equal(inferHubSource({ hubUrl: 'https://hub.example', env: {}, fileConfig: { hubUrl: ' https://hub.example ' } }), 'file', 'the defined server.js trims the file value');
  assert.equal(inferHubSource({ hubUrl: '', env: {}, fileConfig: { hubUrl: '' } }), 'file');
  assert.equal(inferHubSource({ hubUrl: DEFAULT_HUB_URL, env: {}, fileConfig: {} }), 'default');
  assert.equal(inferHubSource({ hubUrl: DEFAULT_HUB_URL, env: {}, fileConfig: { hubUrl: '' } }), 'default', 'truthy precedence: an empty file value falls through');
  // Negative controls: an address from neither place, or no address at all, is not guessed.
  assert.equal(inferHubSource({ hubUrl: 'https://other.example', env: { CMS_HUB_URL: 'https://env.example' }, fileConfig: file }), 'unknown');
  assert.equal(inferHubSource({ hubUrl: undefined, env: {}, fileConfig: {} }), 'unknown');
});

test('the shell file must sit inside the public folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cms-health-shell-'));
  try {
    writeFileSync(join(root, 'outside.html'), 'x');
    mkdirSync(join(root, 'public'));
    const body = await createHealth({ seed: () => ({ version: 2, shell: { file: '../outside.html' } }), publicPath: join(root, 'public') }).body();
    assert.equal(body.shell.present, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shop test mode, test orders and ready providers come from the shop', async () => {
  const shop = {
    db: { getSettings: () => ({ orders: { testMode: true } }) },
    store: { getAllOrders: () => [{ test: true }, { test: true }, { test: false }] },
    readyProviders: async () => ['stripe'],
  };
  const body = await createHealth({ shop, shopMode: () => 'closed' }).body();
  assert.deepEqual(body.shop, { mode: 'closed', testMode: true, testOrders: 2, providersReady: ['stripe'] });
});

test('ssr errors are counted for 24 hours', () => {
  const now = Date.parse('2026-11-02T12:00:00Z');
  const before = ssrHealth(now).errors24h;
  noteSsrError(now - 25 * 60 * 60 * 1000);
  noteSsrError(now - 60 * 1000);
  const health = ssrHealth(now);
  assert.equal(health.errors24h, before + 1);
  assert.equal(health.lastErrorAt, new Date(now - 60 * 1000).toISOString());
});

test('siteKeyFingerprint is the first 12 hex characters of sha256(key)', () => {
  assert.equal(siteKeyFingerprint('abc'), createHash('sha256').update('abc').digest('hex').slice(0, 12));
  assert.equal(siteKeyFingerprint(''), '');
});

test('a legacy server.js for a site with no seed file still gets the hub source from the cms.config.json beside the seed path', async () => {
  const hub = await standInHub();
  const before = process.env.CMS_HUB_URL;
  delete process.env.CMS_HUB_URL;
  const cwd = process.cwd();
  process.chdir(tmpdir());
  const site = await bootSite({ hubUrl: hub.url, hubSource: '', siteConfig: { hubUrl: hub.url }, writeSeed: false });
  try {
    const { body } = await healthAfterHubCheck(site.base);
    assert.equal(body.hub.source, 'file');
  } finally {
    process.chdir(cwd);
    await site.close();
    await hub.close();
    if (before !== undefined) process.env.CMS_HUB_URL = before;
  }
});
