import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import './_admin.js';
import { createScheduler, lastDailySlot, schedulerLockPath, schedulerStatePath, zonedDate, zonedTimeToUtc } from '../server/scheduler.js';
import { createFileLock } from '../server/file-lock.js';
import { listen } from './_cms-boot.js';

const MINUTE = 60_000;
const quiet = { warn() {}, log() {}, error() {} };

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-sched-'));
}

/** Two simulated processes: same data folder and clock, different process ids. */
function processes(root, clock, count = 2) {
  return Array.from({ length: count }, (_, i) => createScheduler({ dataPath: root, clock: () => clock.now, log: quiet, lock: { pid: 900_000 + i, alive: () => true }, every: () => null }));
}

test('scheduler: Europe/Oslo wall-clock helpers', () => {
  // 08:00 in Oslo is 07:00 UTC in winter and 06:00 UTC in summer.
  assert.equal(new Date(zonedTimeToUtc({ y: 2026, m: 1, d: 15, hh: 8, mm: 0 })).toISOString(), '2026-01-15T07:00:00.000Z');
  assert.equal(new Date(zonedTimeToUtc({ y: 2026, m: 7, d: 15, hh: 8, mm: 0 })).toISOString(), '2026-07-15T06:00:00.000Z');
  assert.equal(zonedDate(Date.parse('2026-11-01T23:30:00Z')), '2026-11-02', 'after midnight in Oslo');
  assert.equal(new Date(lastDailySlot(Date.parse('2026-11-02T06:00:00Z'), '08:00')).toISOString(), '2026-11-01T07:00:00.000Z', 'before 08:00 the slot is yesterday');
  assert.equal(new Date(lastDailySlot(Date.parse('2026-11-02T09:00:00Z'), '08:00')).toISOString(), '2026-11-02T07:00:00.000Z');
  // The day after the spring change (23 hours long) still finds the previous date.
  assert.equal(new Date(lastDailySlot(Date.parse('2026-03-29T22:30:00Z'), '23:45')).toISOString(), '2026-03-29T21:45:00.000Z');
});

test('scheduler: a job runs at most once per interval across two processes that share the data folder', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  try {
    const runs = [];
    const [a, b] = processes(root, clock);
    a.register({ id: 'sweep', everyMs: 5 * MINUTE }, () => runs.push({ by: 'a', at: clock.now }));
    b.register({ id: 'sweep', everyMs: 5 * MINUTE }, () => runs.push({ by: 'b', at: clock.now }));
    for (let minute = 0; minute < 60; minute += 1) {
      // Both wake each minute, in either order, sometimes at the same time.
      if (minute % 2) await Promise.all([a.tick(), b.tick()]);
      else {
        await b.tick();
        await a.tick();
      }
      clock.now += MINUTE;
    }
    assert.equal(runs.length, 12, 'one run per 5-minute interval over an hour');
    for (let i = 1; i < runs.length; i += 1) assert.ok(runs[i].at - runs[i - 1].at >= 5 * MINUTE, 'never twice in one interval');
    assert.ok(runs.some((r) => r.by === 'a') && runs.some((r) => r.by === 'b'), 'either process may run it');
    const state = JSON.parse(readFileSync(schedulerStatePath(root), 'utf8'));
    assert.equal(state.jobs.sweep.runs, 12);
    assert.ok(state.jobs.sweep.lastOkAt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler: while one process holds the lock the other runs nothing; a lock older than 2 minutes is taken over', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  try {
    const [, b] = processes(root, clock);
    let ran = 0;
    b.register({ id: 'job', everyMs: MINUTE }, () => { ran += 1; });
    const other = createFileLock(schedulerLockPath(root), { clock: () => clock.now, pid: 123_456, alive: () => true });
    assert.equal(other.tryAcquire(), true);
    assert.equal((await b.tick()).skipped, 'locked');
    assert.equal(ran, 0);
    clock.now += 3 * MINUTE;
    const result = await b.tick();
    assert.equal(result.skipped, null, 'a stale lock is taken over');
    assert.equal(ran, 1);
    assert.equal(existsSync(schedulerLockPath(root)), false, 'released after the tick');
    other.release();
    assert.equal(existsSync(schedulerLockPath(root)), false, 'the old holder never removes a lock that is not its own');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler: a daily 08:00 job missed during downtime runs once on the next poke inside its window, not again that day', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-02T06:00:00Z') }; // 07:00 in Oslo
  try {
    const runs = [];
    const make = () => {
      const s = createScheduler({ dataPath: root, clock: () => clock.now, log: quiet, every: () => null, pokeGapMs: MINUTE });
      s.register({ id: 'digest', at: '08:00', tz: 'Europe/Oslo' }, () => runs.push(new Date(clock.now).toISOString()), { catchUpWindowHours: 6 });
      return s;
    };
    // Yesterday's run is done, as on a live site.
    mkdirSync(path.dirname(schedulerStatePath(root)), { recursive: true });
    writeFileSync(schedulerStatePath(root), JSON.stringify({ v: 1, jobs: { digest: { lastRunAt: '2026-11-01T07:00:05.000Z' } } }));
    let s = make();
    await s.tick();
    assert.equal(runs.length, 0, '07:00: not due yet');
    // The app is down from 07:30 to 10:00 Oslo time (no ticks). The first request after that pokes.
    clock.now = Date.parse('2026-11-02T09:00:00Z');
    s = make();
    assert.equal(s.poke(), true);
    await s.running();
    assert.equal(runs.length, 1, 'caught up once at 10:00');
    clock.now += 30 * MINUTE;
    s.poke();
    await s.running();
    clock.now += 2 * 60 * MINUTE;
    await s.tick();
    assert.equal(runs.length, 1, 'not again that day');
    // Next day: the app sleeps through 08:00 and wakes at 15:00, outside the 6 h window.
    clock.now = Date.parse('2026-11-03T14:00:00Z');
    s = make();
    s.poke();
    await s.running();
    assert.equal(runs.length, 1, 'outside the catch-up window the day is skipped');
    clock.now = Date.parse('2026-11-04T07:00:30Z');
    await s.tick();
    assert.equal(runs.length, 2, 'runs again at the next 08:00');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler: interval jobs catch up once after a long gap; atBoot jobs run once per start; a failing job is recorded and retried', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  try {
    let beats = 0;
    let sweeps = 0;
    let fail = true;
    const make = () => {
      const s = createScheduler({ dataPath: root, clock: () => clock.now, log: quiet, every: () => null });
      s.register({ id: 'beat', everyMs: 15 * MINUTE }, () => { beats += 1; }, { atBoot: true });
      s.register({ id: 'sweep', everyMs: 5 * MINUTE }, () => {
        sweeps += 1;
        if (fail) throw new Error('disk busy');
      });
      return s;
    };
    let s = make();
    await s.tick({ boot: true });
    assert.deepEqual([beats, sweeps], [1, 1]);
    const state = JSON.parse(readFileSync(schedulerStatePath(root), 'utf8'));
    assert.match(state.jobs.sweep.lastError.message, /disk busy/);
    clock.now += 2 * MINUTE;
    s = make();
    await s.tick({ boot: true });
    assert.equal(beats, 2, 'a new start beats at once');
    assert.equal(sweeps, 1, 'the failed job waits for its interval');
    fail = false;
    clock.now += 6 * 60 * MINUTE; // six hours without ticks
    await s.tick();
    assert.deepEqual([beats, sweeps], [3, 2], 'one catch-up run each, not one per missed interval');
    await s.tick();
    assert.deepEqual([beats, sweeps], [3, 2]);
    assert.equal(JSON.parse(readFileSync(schedulerStatePath(root), 'utf8')).jobs.sweep.lastError, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler HTTP: the heartbeat reaches the hub at boot and every 15 simulated minutes without any /config request', async () => {
  const savedEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const beats = [];
  const configCalls = [];
  const hubApp = express();
  hubApp.use(express.json());
  hubApp.get('/api/hub/site-config', (req, res) => {
    configCalls.push(req.path);
    res.json({ name: 'Kafe', features: { users: true } });
  });
  hubApp.post('/api/hub/heartbeat', (req, res) => {
    beats.push(req.body);
    res.json({ ok: true });
  });
  const hub = await listen(hubApp);
  const root = tempData();
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath: root, hubUrl: `http://127.0.0.1:${hub.address().port}`, siteKey: 'tick-site', adminSecret: 'test-secret', hubEnroll: false, bootDelayMs: 50 }));
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  const tick = (now) => fetch(`${base}/_test/tick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now }) }).then((r) => r.json());
  try {
    for (let i = 0; i < 200 && !beats.length; i += 1) await new Promise((r) => setTimeout(r, 25));
    assert.equal(beats.length, 1, 'a beat at boot');
    assert.equal(beats[0].site_key, 'tick-site');
    for (const field of ['effective', 'effectiveHash', 'featuresRev', 'clientFeaturesRev', 'featureBlocksDaily', 'settingsRevApplied', 'settingsConflicts', 'migrations']) {
      assert.ok(field in beats[0], `the beat carries ${field}`);
    }
    assert.match(beats[0].effectiveHash, /^sha256:[0-9a-f]{64}$/);
    const start = Date.now();
    const iso = (offsetMin) => new Date(start + offsetMin * MINUTE).toISOString();
    const t1 = await tick(iso(5));
    assert.equal(t1.ran.includes('heartbeat'), false);
    await tick(iso(16));
    assert.equal(beats.length, 2, 'a beat after 15 minutes');
    await tick(iso(20));
    assert.equal(beats.length, 2);
    await tick(iso(31));
    await tick(iso(46));
    assert.equal(beats.length, 4, 'every 15 minutes');
    assert.equal(configCalls.length <= 4, true, 'the config is read from the cache, not once per beat');
  } finally {
    await new Promise((r) => server.close(r));
    await new Promise((r) => hub.close(r));
    rmSync(root, { recursive: true, force: true });
    if (savedEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv;
  }
});

test('scheduler HTTP: the test tick route exists only under NODE_ENV=test (negative control)', async () => {
  const savedEnv = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const root = tempData();
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath: root, siteKey: 'tick-site', adminSecret: 'test-secret' });
  app.use('/api/cms', router);
  const server = await listen(app);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/cms/_test/tick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now: '2030-01-01T00:00:00Z' }) });
    assert.equal(res.status, 404);
    assert.equal(router.stack.some((l) => l.route?.path === '/_test/tick'), false);
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
    if (savedEnv !== undefined) process.env.NODE_ENV = savedEnv;
  }
});

test('scheduler HTTP: without requests the first hub call waits for the boot delay (the server listens first)', async () => {
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const calls = [];
  const hubApp = express();
  hubApp.use(express.json());
  hubApp.use((req, res) => {
    calls.push(`${req.method} ${req.path}`);
    if (req.path === '/api/hub/site-config') return res.json({ name: 'Kafe', features: { users: true } });
    return res.json({ ok: true });
  });
  const hub = await listen(hubApp);
  const root = tempData();
  const app = express();
  app.use('/api/cms', createCmsRoutes({ dataPath: root, hubUrl: `http://127.0.0.1:${hub.address().port}`, siteKey: 'delay-site', adminSecret: 'test-secret', hubEnroll: false, bootDelayMs: 800 }));
  const server = await listen(app);
  try {
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(calls, [], 'nothing reaches the hub before the boot delay');
    for (let i = 0; i < 200 && !calls.includes('POST /api/hub/heartbeat'); i += 1) await new Promise((r) => setTimeout(r, 25));
    assert.ok(calls.includes('POST /api/hub/heartbeat'), 'the boot beat follows the delay');
  } finally {
    await new Promise((r) => server.close(r));
    await new Promise((r) => hub.close(r));
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler: stop() before the boot delay cancels the boot tick; a later start() schedules it again', async () => {
  const root = tempData();
  try {
    const timers = [];
    const later = (fn, ms) => {
      const t = { fn, ms, cancelled: false, unref() {} };
      timers.push(t);
      return t;
    };
    const cancelLater = (t) => { t.cancelled = true; };
    const scheduler = createScheduler({ dataPath: root, log: quiet, every: () => ({ unref() {} }), cancel: () => {}, later, cancelLater });
    const runs = [];
    scheduler.register({ id: 'beat', everyMs: 15 * MINUTE }, () => runs.push('beat'), { atBoot: true });
    scheduler.start({ bootDelayMs: 10_000 });
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 10_000);
    scheduler.stop();
    assert.equal(timers[0].cancelled, true, 'the boot timer is cleared');
    assert.equal(existsSync(path.join(root, 'cms')), false, 'nothing is written after stop');
    scheduler.start({ bootDelayMs: 10 });
    assert.equal(timers.length, 2, 'a new start schedules the boot tick again');
    timers[1].fn();
    while (scheduler.running()) await scheduler.running();
    await new Promise((r) => setImmediate(r));
    while (scheduler.running()) await scheduler.running();
    assert.deepEqual(runs, ['beat']);
    scheduler.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler: a job whose when() says false is not run and nothing is written for it', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  try {
    let work = false;
    const runs = [];
    const [s] = processes(root, clock, 1);
    s.register({ id: 'deliver', everyMs: MINUTE }, () => runs.push('deliver'), { when: () => work });
    await s.tick();
    clock.now += 5 * MINUTE;
    await s.tick();
    assert.deepEqual(runs, []);
    assert.equal(s.state().jobs.deliver, undefined, 'no state row while there is no work');
    work = true;
    clock.now += MINUTE;
    await s.tick();
    assert.deepEqual(runs, ['deliver']);
    assert.ok(s.state().jobs.deliver.lastRunAt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler HTTP: event delivery runs only while a durable subscriber exists', async () => {
  const savedEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const root = tempData();
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath: root, siteKey: 'deliver-site', adminSecret: 'test-secret', hubEnroll: false, bootDelayMs: 60_000 });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  const tick = (now) => fetch(`${base}/_test/tick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now }) }).then((r) => r.json());
  try {
    const start = Date.now();
    const iso = (offsetMin) => new Date(start + offsetMin * MINUTE).toISOString();
    assert.equal((await tick(iso(1))).ran.includes('events.dispatch'), false);
    assert.equal((await tick(iso(3))).ran.includes('events.dispatch'), false);
    assert.equal(router.cms.scheduler.state().jobs['events.dispatch'], undefined, 'no state writes for a no-op delivery');
    router.cms.events.subscribe('mailer', { durable: true, handle: () => {} });
    assert.equal((await tick(iso(5))).ran.includes('events.dispatch'), true);
  } finally {
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
    if (savedEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv;
  }
});

test('scheduler HTTP: the test tick route refuses a caller that is not a direct loopback connection, whatever its Host (negative control)', async () => {
  const savedEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const root = tempData();
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath: root, siteKey: 'tick-guard', adminSecret: 'test-secret', hubEnroll: false, bootDelayMs: 60_000 });
  app.use('/api/cms', router);
  const http = await import('node:http');
  // The same app, but every connection looks like it comes from a public address.
  const remote = http.createServer((req, res) => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: '203.0.113.7', configurable: true });
    app(req, res);
  });
  await new Promise((r) => remote.listen(0, '127.0.0.1', r));
  const local = await listen(app);
  const post = (port, headers = {}) => fetch(`http://127.0.0.1:${port}/api/cms/_test/tick`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ now: '2099-01-01T00:00:00Z' }) });
  try {
    const fromPublic = await post(remote.address().port, { Host: '127.0.0.1' });
    assert.equal(fromPublic.status, 404, 'a public address with a local Host is refused');
    const viaProxy = await post(local.address().port, { 'X-Forwarded-For': '203.0.113.7' });
    assert.equal(viaProxy.status, 404, 'a request through a proxy is refused');
    await router.cms.scheduler.running();
    const ranAt = Object.values(router.cms.scheduler.state().jobs).map((row) => row.lastRunAt);
    assert.ok(ranAt.every((at) => !String(at).startsWith('2099')), 'the clock was not moved for them');
    const direct = await post(local.address().port);
    assert.equal(direct.status, 200, 'a direct loopback call works');
    assert.equal((await direct.json()).now, '2099-01-01T00:00:00.000Z');
  } finally {
    router.cms.scheduler.stop();
    remote.closeAllConnections();
    await new Promise((r) => remote.close(r));
    await new Promise((r) => local.close(r));
    rmSync(root, { recursive: true, force: true });
    if (savedEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv;
  }
});
