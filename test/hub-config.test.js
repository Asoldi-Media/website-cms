import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import './_admin.js';
import createCmsRoutes from '../server/routes.js';
import { createHubConfig, devHubConfigPath, hubConfigPath } from '../server/hub-config.js';
import { listen } from './_cms-boot.js';

const SITE_KEY = 'cache-site';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-hubcfg-'));
}

/** A stub hub whose site-config answer and status the test changes; counts every fetch. */
async function stubHub(answer = { name: 'Kafe', features: { users: true, ecommerce: true }, ecommerceCatalogType: 'menu' }) {
  const state = { fetches: 0, status: 200, answer, delayMs: 0 };
  const app = express();
  app.get('/api/hub/site-config', async (req, res) => {
    state.fetches += 1;
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    if (req.get('x-site-key') !== SITE_KEY) return res.status(404).json({ message: 'Site not found' });
    if (state.status !== 200) return res.status(state.status).json({ message: 'down' });
    return res.json(state.answer);
  });
  app.post('/api/hub/heartbeat', (_req, res) => res.json({ ok: true }));
  const server = await listen(app);
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

/** A CMS with an injected clock (the test moves `clock.now`). */
async function bootWithClock({ dataPath, hubUrl, clock, localMode = false }) {
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret', hubEnroll: false, clock: () => clock.now, localMode }));
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

const fallback = () => ({ features: { users: true, ecommerce: false }, name: 'Site', fallback: true });

test('hub config: 100 sequential catalog requests within 60 s cause at most one hub fetch', async () => {
  const hub = await stubHub();
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  const cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock });
  try {
    for (let i = 0; i < 100; i += 1) {
      const res = await fetch(`${cms.base}/catalog`);
      assert.equal(res.status, 200, 'the hub enables the shop');
      clock.now += 500; // 100 requests over 50 s
    }
    assert.ok(hub.state.fetches <= 1, `the hub was asked ${hub.state.fetches} times`);
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('hub config: with the hub failing after one success, /config keeps the last good features for 24 h, also after a restart', async () => {
  const hub = await stubHub();
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  let cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock });
  try {
    const first = await fetch(`${cms.base}/config`).then((r) => r.json());
    assert.equal(first.features.ecommerce, true);
    assert.ok(existsSync(hubConfigPath(root)), 'the good answer is saved');
    hub.state.status = 500;
    for (let t = 0; t <= 24 * HOUR; t += 2 * HOUR) {
      clock.now += 2 * HOUR;
      const body = await fetch(`${cms.base}/config`).then((r) => r.json());
      assert.equal(body.features.ecommerce, true, `features kept after ${t / HOUR} h`);
      assert.equal(body.name, 'Kafe');
    }
    await cms.close();
    // A restart while the hub is down serves the saved answer.
    cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock });
    const after = await fetch(`${cms.base}/config`).then((r) => r.json());
    assert.equal(after.features.ecommerce, true);
    assert.equal((await fetch(`${cms.base}/catalog`)).status, 200);
    const saved = JSON.parse(readFileSync(hubConfigPath(root), 'utf8'));
    assert.equal(saved.config.name, 'Kafe');
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('hub config: without a saved answer and with the hub down, the CMS behaves as the built-in fallback (negative control)', async () => {
  const hub = await stubHub();
  hub.state.status = 503;
  const down = tempData();
  const offline = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  const a = await bootWithClock({ dataPath: down, hubUrl: hub.url, clock });
  const b = await bootWithClock({ dataPath: offline, hubUrl: '', clock });
  try {
    const withDownHub = await fetch(`${a.base}/config`).then((r) => r.json());
    const withoutHub = await fetch(`${b.base}/config`).then((r) => r.json());
    assert.deepEqual(withDownHub, withoutHub, 'same answer as a site that has no hub');
    assert.equal(withDownHub.features.ecommerce, false);
    assert.equal((await fetch(`${a.base}/catalog`)).status, 404);
    assert.equal(existsSync(hubConfigPath(down)), false, 'a failed answer is never saved');
  } finally {
    await a.close();
    await b.close();
    await hub.close();
    rmSync(down, { recursive: true, force: true });
    rmSync(offline, { recursive: true, force: true });
  }
});

test('hub config: a dev-hub-config granting the shop is ignored unless local mode is on and there is no hub (negative control)', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(devHubConfigPath(root), JSON.stringify({ name: 'Lokal', features: { users: true, ecommerce: true }, ecommerceCatalogType: 'normal' }));
  const saved = process.env.CMS_LOCAL_OPEN;
  delete process.env.CMS_LOCAL_OPEN;
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const server = await bootWithClock({ dataPath: root, hubUrl: '', clock, localMode: false });
    try {
      const body = await fetch(`${server.base}/config`).then((r) => r.json());
      assert.equal(body.features.ecommerce, false, 'the file grants nothing outside local mode');
      assert.notEqual(body.name, 'Lokal');
      assert.equal((await fetch(`${server.base}/catalog`)).status, 404);
      assert.ok(warnings.some((w) => w.includes('dev-hub-config.json')), 'a warning names the ignored file');
    }
    finally {
      await server.close();
    }
    const local = await bootWithClock({ dataPath: root, hubUrl: '', clock, localMode: true });
    try {
      const body = await fetch(`${local.base}/config`).then((r) => r.json());
      assert.equal(body.features.ecommerce, true, 'local mode without a hub reads the file');
      assert.equal(body.name, 'Lokal');
    }
    finally {
      await local.close();
    }
  } finally {
    console.warn = warn;
    if (saved !== undefined) process.env.CMS_LOCAL_OPEN = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('createHubConfig: one fetch in flight, stale-while-revalidate after the TTL, a stale flag after a failure', async () => {
  const root = tempData();
  const clock = { now: 1_000_000 };
  let calls = 0;
  let status = 200;
  let release;
  const fetchImpl = async () => {
    calls += 1;
    await new Promise((r) => { release = r; setTimeout(r, 30); });
    return new Response(JSON.stringify({ name: `answer ${calls}` }), { status, headers: { 'content-type': 'application/json' } });
  };
  try {
    const cfg = createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl, fallback, clock: () => clock.now, log: { warn() {} } });
    const [a, b, c] = await Promise.all([cfg.get(), cfg.get(), cfg.get()]);
    assert.equal(calls, 1, 'concurrent first calls share one fetch');
    assert.deepEqual([a.name, b.name, c.name], ['answer 1', 'answer 1', 'answer 1']);
    clock.now += 30_000;
    assert.equal((await cfg.get()).name, 'answer 1');
    assert.equal(calls, 1, 'fresh for 60 s');
    clock.now += 31_000;
    const stale = await cfg.get();
    assert.equal(stale.name, 'answer 1', 'served from memory while it revalidates');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(calls, 2);
    assert.equal((await cfg.get()).name, 'answer 2');
    status = 500;
    clock.now += 61_000;
    assert.equal((await cfg.get({ fresh: true })).name, 'answer 2', 'a failure keeps the last good answer');
    assert.equal(cfg.status().stale, true);
    assert.equal(cfg.status().lastError.status, 500);
    const before = calls;
    await cfg.get();
    await cfg.get();
    assert.equal(calls, before, 'no new attempt before the TTL passes');
    status = 200;
    clock.now += 61_000;
    await cfg.get({ fresh: true });
    assert.equal(cfg.status().stale, false);
    release?.();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createHubConfig: only a 200 JSON object is saved; one-shot fields never reach the disk; fallback only without a saved answer', async () => {
  const root = tempData();
  const clock = { now: 5_000_000 };
  const answers = [
    { status: 200, body: { name: 'Good', pendingAdmin: { username: 'eier', passwordHash: '$2b$04$abc' }, pendingSettings: { rev: 2, sections: {} }, clientAdmin: { email: 'eier@example.com' } } },
    { status: 200, body: '[1,2,3]' },
    { status: 200, body: 'not json' },
    { status: 204, body: '' },
    { status: 302, body: '' },
  ];
  let i = 0;
  const fetchImpl = async () => {
    const next = answers[Math.min(i, answers.length - 1)];
    i += 1;
    const text = typeof next.body === 'string' ? next.body : JSON.stringify(next.body);
    return new Response(next.status === 204 ? null : text, { status: next.status });
  };
  const seen = [];
  try {
    const cfg = createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl, fallback, clock: () => clock.now, log: { warn() {} } });
    cfg.onChange((event) => seen.push(event));
    assert.equal((await cfg.get()).name, 'Good');
    assert.equal(seen[0].raw.pendingAdmin.username, 'eier', 'listeners see the one-shot fields');
    const text = readFileSync(hubConfigPath(root), 'utf8');
    for (const hidden of ['pendingAdmin', 'pendingSettings', 'clientAdmin', '$2b$', 'eier@example.com']) assert.equal(text.includes(hidden), false, hidden);
    for (let k = 0; k < 4; k += 1) {
      clock.now += 61_000;
      assert.equal((await cfg.get({ fresh: true })).name, 'Good', `bad answer ${k + 2} keeps the good one`);
    }
    assert.equal(JSON.parse(readFileSync(hubConfigPath(root), 'utf8')).config.name, 'Good', 'no bad answer overwrote the file');
    assert.equal(seen.length, 1, 'listeners run only for good answers');
    // A new process without the hub: the saved answer, stale; never the fallback.
    const restarted = createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl: async () => { throw new Error('offline'); }, fallback, clock: () => clock.now, log: { warn() {} } });
    const served = await restarted.get();
    assert.equal(served.name, 'Good');
    assert.equal(served.fallback, undefined);
    assert.equal(restarted.status().source, 'lkg');
    assert.equal(restarted.status().stale, true);
    rmSync(hubConfigPath(root));
    const empty = createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl: async () => { throw new Error('offline'); }, fallback, clock: () => clock.now, log: { warn() {} } });
    assert.equal((await empty.get()).fallback, true, 'the fallback only when nothing was saved');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('hub config: the client admin password from the hub is applied through the change hook', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const hub = await stubHub({ name: 'Kafe', features: { users: true }, pendingAdmin: { username: 'kari', passwordHash: bcrypt.hashSync('kari-sin-kode-1', 4) } });
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  const cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock });
  try {
    assert.equal((await fetch(`${cms.base}/config`)).status, 200);
    const login = await fetch(`${cms.base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'kari', password: 'kari-sin-kode-1' }) });
    assert.equal(login.status, 200);
    assert.equal(readFileSync(hubConfigPath(root), 'utf8').includes('kari'), false, 'the password hash is never saved with the config');
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('hub config: a hub that never answers does not hold up the first requests after a restart, with or without a saved answer', async () => {
  // site-config requests are taken and never answered (the CMS gives up after its 10 s timeout).
  let asked = 0;
  const app = express();
  app.get('/api/hub/site-config', () => {
    asked += 1;
  });
  app.post('/api/hub/heartbeat', (_req, res) => res.json({ ok: true }));
  const server = await listen(app);
  const hubUrl = `http://127.0.0.1:${server.address().port}`;
  const savedAnswer = { name: 'Kafe', features: { users: true, ecommerce: true }, ecommerceCatalogType: 'menu', featureEnforcement: 'log' };
  // The CMS waits up to 10 s for the hub; well under that means nothing waited for it (about 0.1 s on an idle machine).
  const bound = 4000;
  try {
    for (const withSaved of [true, false]) {
      const root = tempData();
      if (withSaved) {
        mkdirSync(path.dirname(hubConfigPath(root)), { recursive: true });
        writeFileSync(hubConfigPath(root), JSON.stringify({ v: 1, savedAt: '2026-10-31T10:00:00.000Z', config: savedAnswer }));
      }
      const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
      const cms = await bootWithClock({ dataPath: root, hubUrl, clock });
      try {
        const started = Date.now();
        const cart = await fetch(`${cms.base}/cart.json`);
        const cartMs = Date.now() - started;
        assert.equal(cart.status, 200);
        assert.ok(cartMs < bound, `the cart answered in ${cartMs} ms (${withSaved ? 'saved answer' : 'nothing saved'})`);
        if (withSaved) {
          const t = Date.now();
          const catalog = await fetch(`${cms.base}/catalog`);
          const catalogMs = Date.now() - t;
          assert.equal(catalog.status, 200, 'the saved answer enables the shop while the hub is silent');
          assert.ok(catalogMs < bound, `the catalog answered in ${catalogMs} ms from the saved answer`);
          assert.ok(asked >= 1, 'a background fetch was started');
        }
      } finally {
        server.closeAllConnections();
        await cms.close();
        rmSync(root, { recursive: true, force: true });
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('hub config: peek() never waits; it loads the saved answer, else gives null for a linked site', async () => {
  const root = tempData();
  try {
    const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
    let fetches = 0;
    const never = () => { fetches += 1; return new Promise(() => {}); };
    const cfg = createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl: never, fallback, clock: () => clock.now, log: { warn() {} } });
    assert.equal(cfg.peek(), null, 'nothing saved and no answer yet');
    mkdirSync(path.dirname(hubConfigPath(root)), { recursive: true });
    writeFileSync(hubConfigPath(root), JSON.stringify({ v: 1, savedAt: '2026-10-31T10:00:00.000Z', config: { name: 'Saved', features: { users: true } } }));
    assert.equal(cfg.peek().name, 'Saved');
    assert.equal(cfg.status().stale, true);
    assert.equal(fetches, 0, 'peek asks nobody');
    assert.equal((await cfg.get()).name, 'Saved', 'the first get serves the saved answer without waiting');
    assert.equal(fetches, 1, 'and starts one fetch in the background');
    const unlinked = createHubConfig({ hubUrl: '', siteKey: SITE_KEY, dataPath: root, fallback, clock: () => clock.now });
    assert.equal(unlinked.peek().fallback, true, 'a site without a hub peeks its fallback');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
