import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import './_admin.js';
import createCmsRoutes from '../server/routes.js';
import { createHubConfig, devHubConfigPath, hubConfigPath, hubConfigSiteTag, HUB_NOT_FOUND_DROP_MS } from '../server/hub-config.js';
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

/** A CMS with an injected clock (the test moves `clock.now`). `options` go to createCmsRoutes. */
async function bootWithClock({ dataPath, hubUrl, clock, localMode = false, options = {} }) {
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret', hubEnroll: false, clock: () => clock.now, localMode, ...options });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  return {
    base,
    router,
    close: () => {
      router.cms.scheduler.stop();
      server.closeAllConnections?.();
      return new Promise((r) => server.close(r));
    },
  };
}

/** A saved answer as the cache writes it for SITE_KEY at `hubUrl`. */
function writeSaved(root, hubUrl, config, extra = {}) {
  mkdirSync(path.dirname(hubConfigPath(root)), { recursive: true });
  writeFileSync(hubConfigPath(root), JSON.stringify({ v: 1, site: hubConfigSiteTag(hubUrl, SITE_KEY), savedAt: '2026-10-31T10:00:00.000Z', config, ...extra }));
}

async function waitFor(fn, ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

function signIn(base, username, password) {
  return fetch(`${base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) }).then((r) => r.status);
}

/**
 * A stub hub for the client admin password: site-config carries `pending` as pendingAdmin; a heartbeat with
 * adminApplied true marks it synced (pending = null) as the hub does, when `beatStatus` is 200.
 */
async function adminHub() {
  const state = { pending: null, beats: [], configStatus: 200, beatStatus: 200 };
  const app = express();
  app.use(express.json());
  app.get('/api/hub/site-config', (req, res) => {
    if (req.get('x-site-key') !== SITE_KEY) return res.status(404).json({ message: 'Site not found' });
    if (state.configStatus !== 200) return res.status(state.configStatus).json({ message: 'down' });
    return res.json({ name: 'Kafe', features: { users: true }, ...(state.pending ? { pendingAdmin: state.pending } : {}) });
  });
  app.post('/api/hub/heartbeat', (req, res) => {
    state.beats.push(req.body);
    if (state.beatStatus !== 200) return res.status(state.beatStatus).json({ message: 'down' });
    if (req.body?.adminApplied === true) state.pending = null;
    return res.json({ ok: true });
  });
  const server = await listen(app);
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); } };
}

const fallback = () => ({ features: { users: true, ecommerce: false }, name: 'Site', fallback: true });

test('hub config: 100 sequential catalog requests within 60 s cause at most one hub fetch', async () => {
  const hub = await stubHub();
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  // The scheduler's boot run (10 s after start in real time) fetches a fresh answer for its heartbeat by design;
  // it is kept out of this test, which a slow machine can stretch past 10 s. The first request's catch-up beat
  // shares the one fetch.
  const cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock, options: { bootDelayMs: 3_600_000 } });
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
  // site-config requests are taken and never answered, and the CMS waits up to 120 s for one. The check is
  // structural, not a stopwatch: each answer must come while no hub fetch has settled yet (no answer and no
  // error recorded), so it cannot have waited for the hub however slow the machine is. A request that did
  // wait would hang, and the 60 s client limit turns that into a failure.
  let asked = 0;
  const open = new Set();
  const app = express();
  app.get('/api/hub/site-config', (_req, res) => {
    asked += 1;
    open.add(res);
    res.on('close', () => open.delete(res));
  });
  app.post('/api/hub/heartbeat', (_req, res) => res.json({ ok: true }));
  const server = await listen(app);
  const hubUrl = `http://127.0.0.1:${server.address().port}`;
  const savedAnswer = { name: 'Kafe', features: { users: true, ecommerce: true }, ecommerceCatalogType: 'menu', featureEnforcement: 'log' };
  const unsettled = (cms) => {
    const status = cms.router.cms.hubConfig.status();
    return status.lastError === null && status.source !== 'hub';
  };
  try {
    for (const withSaved of [true, false]) {
      const root = tempData();
      if (withSaved) writeSaved(root, hubUrl, savedAnswer);
      const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
      const cms = await bootWithClock({ dataPath: root, hubUrl, clock, options: { hubTimeoutMs: 120_000, bootDelayMs: 3_600_000 } });
      try {
        const cart = await fetch(`${cms.base}/cart.json`, { signal: AbortSignal.timeout(60_000) });
        assert.equal(cart.status, 200);
        assert.ok(unsettled(cms), `the cart answered before any hub fetch settled (${withSaved ? 'saved answer' : 'nothing saved'})`);
        if (withSaved) {
          const catalog = await fetch(`${cms.base}/catalog`, { signal: AbortSignal.timeout(60_000) });
          assert.equal(catalog.status, 200, 'the saved answer enables the shop while the hub is silent');
          assert.ok(unsettled(cms), 'the catalog answered from the saved answer before any hub fetch settled');
          assert.equal(cms.router.cms.hubConfig.status().source, 'lkg');
        }
        await waitFor(() => asked >= 1 && open.size >= 1);
        assert.ok(unsettled(cms), 'the hub fetch was still open after the answers');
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

test('hub config: a scheduled heartbeat inside the cache time never reports a newer client admin password as applied', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const hub = await adminHub();
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  const cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock, options: { bootDelayMs: 3_600_000 } });
  try {
    // The scheduler's first run (with its heartbeat) happens now, so no request below starts one.
    await cms.router.cms.scheduler.tick();
    hub.state.pending = { username: 'eier', passwordHash: bcrypt.hashSync('forste-kode-123', 4) };
    assert.equal((await fetch(`${cms.base}/config`)).status, 200);
    await waitFor(() => hub.state.pending === null);
    assert.equal(await signIn(cms.base, 'eier', 'forste-kode-123'), 200, 'the first password is applied');
    // Within the 60 s cache the superadmin sets a second password; then the scheduled beat goes out.
    hub.state.pending = { username: 'eier', passwordHash: bcrypt.hashSync('andre-kode-456', 4) };
    await cms.router.cms.sendHeartbeat();
    // The beat fetched the hub's answer first, so it applied the second password before it reported it.
    assert.equal(hub.state.beats.at(-1).adminApplied, true);
    assert.equal(hub.state.pending, null, 'the hub marked the second password as synced');
    assert.equal(await signIn(cms.base, 'eier', 'andre-kode-456'), 200, 'the password the hub marked as synced works');
    assert.equal(await signIn(cms.base, 'eier', 'forste-kode-123'), 401, 'the first password no longer works');
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('hub config: a heartbeat after a failed hub fetch never reports a client admin password as applied', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const hub = await adminHub();
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  const cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock, options: { bootDelayMs: 3_600_000 } });
  try {
    await cms.router.cms.scheduler.tick();
    // The first password is applied, but the beat that reports it does not reach the hub.
    hub.state.beatStatus = 503;
    hub.state.pending = { username: 'eier', passwordHash: bcrypt.hashSync('forste-kode-123', 4) };
    await fetch(`${cms.base}/config`);
    await waitFor(() => hub.state.beats.some((b) => b.adminApplied === true));
    assert.equal(await signIn(cms.base, 'eier', 'forste-kode-123'), 200);
    // Now site-config fails, the superadmin sets a second password and the heartbeat endpoint works again.
    hub.state.configStatus = 500;
    hub.state.beatStatus = 200;
    const second = { username: 'eier', passwordHash: bcrypt.hashSync('andre-kode-456', 4) };
    hub.state.pending = second;
    const before = hub.state.beats.length;
    await cms.router.cms.sendHeartbeat();
    assert.equal(hub.state.beats.length, before + 1);
    assert.equal(hub.state.beats.at(-1).adminApplied, false, 'a cached answer after a failed fetch never claims the password');
    assert.equal(hub.state.pending, second, 'the second password stays pending on the hub');
    // Once site-config answers again, the second password arrives and works.
    hub.state.configStatus = 200;
    await fetch(`${cms.base}/config`);
    await waitFor(() => hub.state.pending === null);
    assert.equal(await signIn(cms.base, 'eier', 'andre-kode-456'), 200);
    assert.equal(await signIn(cms.base, 'eier', 'forste-kode-123'), 401);
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('createHubConfig: a saved answer written for another site key or hub address is not used', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  const offline = async () => { throw new Error('offline'); };
  const warnings = [];
  const log = { warn: (line) => warnings.push(line) };
  try {
    writeSaved(root, 'http://hub.test', { name: 'Saved', features: { users: true, ecommerce: true } });
    const same = createHubConfig({ hubUrl: 'http://hub.test/', siteKey: SITE_KEY, dataPath: root, fetchImpl: offline, fallback, clock: () => clock.now, log });
    assert.equal((await same.get()).name, 'Saved', 'the same site and hub (a trailing slash does not matter) use it');
    const otherKey = createHubConfig({ hubUrl: 'http://hub.test', siteKey: 'another-site', dataPath: root, fetchImpl: offline, fallback, clock: () => clock.now, log });
    assert.equal(otherKey.peek(), null, 'another site key does not see it');
    assert.equal((await otherKey.get()).fallback, true);
    const otherHub = createHubConfig({ hubUrl: 'http://other-hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl: offline, fallback, clock: () => clock.now, log });
    assert.equal((await otherHub.get()).fallback, true, 'another hub address does not see it');
    assert.ok(warnings.some((w) => w.includes('another site or hub')), 'a warning says why');
    assert.equal(readFileSync(hubConfigPath(root), 'utf8').includes(SITE_KEY), false, 'the site key itself is never written');
    // A file without the tag (written by hand or by an earlier build) is not used either.
    writeFileSync(hubConfigPath(root), JSON.stringify({ v: 1, savedAt: '2026-10-31T10:00:00.000Z', config: { name: 'Untagged' } }));
    const untagged = createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl: offline, fallback, clock: () => clock.now, log });
    assert.equal((await untagged.get()).fallback, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createHubConfig: a hub that answers 404 keeps the saved answer for 7 days, also across a restart, then drops it', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  let mode = 'ok';
  const fetchImpl = async () => (mode === 'ok'
    ? new Response(JSON.stringify({ name: 'Shop', features: { users: true, ecommerce: true } }), { status: 200 })
    : mode === '404'
      ? new Response(JSON.stringify({ message: 'Site not found' }), { status: 404 })
      : new Response(JSON.stringify({ message: 'down' }), { status: 500 }));
  const make = () => createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl, fallback, clock: () => clock.now, log: { warn() {} } });
  const DAY = 24 * HOUR;
  try {
    let cfg = make();
    assert.equal((await cfg.get()).features.ecommerce, true);
    mode = '404';
    clock.now += MINUTE * 2;
    assert.equal((await cfg.get({ fresh: true })).features.ecommerce, true, 'the first 404 keeps the saved answer');
    const since = cfg.status().notFoundSince;
    assert.ok(since);
    assert.equal(JSON.parse(readFileSync(hubConfigPath(root), 'utf8')).notFoundSince, since, 'the start of the 404 period is saved');
    clock.now += 3 * DAY;
    cfg = make(); // a restart keeps counting from the first 404
    assert.equal((await cfg.get()).features.ecommerce, true, 'after a restart on day 3 the saved answer still serves');
    await cfg.get({ fresh: true });
    assert.equal(cfg.status().notFoundSince, since);
    clock.now += 4 * DAY - MINUTE;
    assert.equal((await cfg.get({ fresh: true })).features.ecommerce, true, 'just under 7 days: still kept');
    clock.now += 2 * MINUTE;
    const dropped = await cfg.get({ fresh: true });
    assert.equal(dropped.fallback, true, 'after 7 days of 404 the fallback applies');
    assert.equal(existsSync(hubConfigPath(root)), false, 'the saved answer is dropped');
    assert.equal(make().peek(), null, 'a restart has nothing saved to serve');
    // A good answer starts over.
    mode = 'ok';
    clock.now += HOUR;
    assert.equal((await cfg.get({ fresh: true })).features.ecommerce, true);
    assert.equal(cfg.status().notFoundSince, null);
    assert.equal(JSON.parse(readFileSync(hubConfigPath(root), 'utf8')).notFoundSince, undefined);
    assert.equal(HUB_NOT_FOUND_DROP_MS, 7 * DAY);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createHubConfig: other hub failures never drop the saved answer, even for a year (negative control)', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  let mode = 'ok';
  const fetchImpl = async () => {
    if (mode === 'ok') return new Response(JSON.stringify({ name: 'Shop', features: { users: true, ecommerce: true } }), { status: 200 });
    if (mode === 'offline') throw new Error('fetch failed');
    return new Response('{}', { status: 503 });
  };
  try {
    const cfg = createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl, fallback, clock: () => clock.now, log: { warn() {} } });
    await cfg.get();
    for (const [i, failure] of ['503', 'offline', '503', 'offline'].entries()) {
      mode = failure;
      clock.now += 100 * 24 * HOUR;
      assert.equal((await cfg.get({ fresh: true })).features.ecommerce, true, `kept after ${(i + 1) * 100} days of ${failure}`);
      assert.equal(cfg.status().notFoundSince, null);
    }
    assert.ok(existsSync(hubConfigPath(root)));
  } finally {
    rmSync(root, { recursive: true, force: true });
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
    writeSaved(root, 'http://hub.test', { name: 'Saved', features: { users: true } });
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

test('createHubConfig: 200, one 404, eight days of 503 and a restart keep the saved answer; the next actual 404 drops it', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  let mode = 'ok';
  const fetchImpl = async () => (mode === 'ok'
    ? new Response(JSON.stringify({ name: 'Shop', features: { users: true, ecommerce: true } }), { status: 200 })
    : new Response('{}', { status: mode === '404' ? 404 : 503 }));
  const make = () => createHubConfig({ hubUrl: 'http://hub.test', siteKey: SITE_KEY, dataPath: root, fetchImpl, fallback, clock: () => clock.now, log: { warn() {} } });
  const DAY = 24 * HOUR;
  try {
    let cfg = make();
    assert.equal((await cfg.get()).features.ecommerce, true);
    mode = '404';
    clock.now += 2 * MINUTE;
    await cfg.get({ fresh: true });
    mode = '503';
    for (let day = 0; day < 8; day += 1) {
      clock.now += DAY;
      assert.equal((await cfg.get({ fresh: true })).features.ecommerce, true, `kept on day ${day + 1} of 503`);
    }
    cfg = make(); // the restart during the outage
    assert.ok(cfg.peek(), 'the saved answer is loaded after the restart');
    assert.equal((await cfg.get()).features.ecommerce, true, 'and served');
    assert.equal((await cfg.get({ fresh: true })).features.ecommerce, true, 'a 503 after the restart still keeps it');
    assert.ok(existsSync(hubConfigPath(root)));
    mode = '404';
    clock.now += 2 * MINUTE;
    assert.equal((await cfg.get({ fresh: true })).fallback, true, 'an actual 404 after the 7 days drops it');
    assert.equal(existsSync(hubConfigPath(root)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('hub config: a heartbeat handed an older answer never claims a newer client admin password as applied', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const hub = await adminHub();
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  const cms = await bootWithClock({ dataPath: root, hubUrl: hub.url, clock, options: { bootDelayMs: 3_600_000 } });
  try {
    await cms.router.cms.scheduler.tick();
    hub.state.pending = { username: 'eier', passwordHash: bcrypt.hashSync('forste-kode-123', 4) };
    await fetch(`${cms.base}/config`);
    await waitFor(() => hub.state.pending === null);
    const cached = cms.router.cms.hubConfig.current();
    assert.equal(cached.adminSynced, true);
    // The superadmin sets a second password; a beat that still holds the first answer must not claim it.
    const second = { username: 'eier', passwordHash: bcrypt.hashSync('andre-kode-456', 4) };
    hub.state.pending = second;
    await cms.router.cms.sendHeartbeat({ config: cached });
    if (hub.state.beats.at(-1).adminApplied === true) {
      assert.equal(await signIn(cms.base, 'eier', 'andre-kode-456'), 200, 'a claim is made only for a password that works');
    } else {
      assert.equal(hub.state.pending, second, 'the second password stays pending on the hub');
    }
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});
