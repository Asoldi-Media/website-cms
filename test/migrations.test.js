import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import {
  MIGRATIONS,
  applyRestoreRequest,
  cmsStateDir,
  migrationsHoldPath,
  migrationsLedgerPath,
  migrationsLockPath,
  migrationsSummary,
  pruneBackupsUnderLock,
  readMigrationsHold,
  readMigrationsLedger,
  restoreRequestPath,
  runBootMigrations,
  runMigrations,
  staleLockReason,
  startDailyBackupPrune,
  trainAtOrBelow,
} from '../server/migrations.js';
import { backupDataDir, listBackups, pinBackup, pruneBackups, restoreBackup } from '../server/backup.js';
import { bootCms, fakeHub, waitFor } from './_cms-boot.js';

const quiet = { error() {}, warn() {}, log() {} };
const NOW = Date.parse('2026-11-01T10:00:00.000Z');

function site(withData = true) {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-migrate-'));
  if (withData) {
    mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'products.json'), '[{"id":"p1","name":"Genser"}]');
    writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), '[]');
  }
  return root;
}

function counter(id, train = '2.3.0', body = () => ({ changed: 1 })) {
  const m = { id, train, calls: 0, run(ctx) { m.calls += 1; return body(ctx); } };
  return m;
}

test('trainAtOrBelow compares x.y.z and refuses invalid versions', () => {
  assert.equal(trainAtOrBelow('2.3.0', '2.3.0'), true);
  assert.equal(trainAtOrBelow('2.3.0', '2.4.1'), true);
  assert.equal(trainAtOrBelow('2.4.0', '2.3.9'), false);
  assert.equal(trainAtOrBelow('2.3.0', '2.3.0-rc.1'), true, 'a release candidate runs its train');
  assert.equal(trainAtOrBelow('x', '2.3.0'), false);
});

test('a pending migration runs once after one backup; the next boot is a no-op', () => {
  const root = site();
  try {
    const a = counter('t-a', '2.3.0', (ctx) => {
      const rows = ctx.readJson('products.json', []);
      ctx.writeJson('products.json', rows.map((r) => ({ ...r, status: r.status || 'active' })));
      return { changed: rows.length };
    });
    const b = counter('t-b', '2.3.0');
    const first = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a, b], now: NOW, log: quiet });
    assert.equal(first.status, 'ok');
    assert.deepEqual(first.ran, ['t-a', 't-b']);
    assert.match(first.backup, /^2026-11-01T10-00-00-000Z-pre-2\.3\.0-migrations$/);
    const backups = listBackups(root);
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(path.join(backups[0].dir, 'products.json'), 'utf8'), '[{"id":"p1","name":"Genser"}]', 'the backup has the data before the migration');
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'))[0].status, 'active');
    const ledger = readMigrationsLedger(root);
    assert.equal(ledger.applied['t-a'].status, 'ok');
    assert.equal(ledger.applied['t-a'].changed, 1);
    assert.equal(ledger.applied['t-a'].attempts, 1);
    assert.ok(migrationsLedgerPath(root).startsWith(cmsStateDir(root)), 'ledger lives in the private state folder');
    const second = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a, b], now: NOW + 1000, log: quiet });
    assert.deepEqual(second, { status: 'none', ran: [], failed: null, backup: null, pending: [] });
    assert.equal(a.calls, 1);
    assert.equal(listBackups(root).length, 1, 'no second backup');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('migrations wait for their train, and a fresh site needs no backup', () => {
  const root = site(false);
  try {
    const now23 = counter('t-23', '2.3.0');
    const now24 = counter('t-24', '2.4.0');
    const r1 = runMigrations({ dataPath: root, version: '2.3.0', migrations: [now23, now24], now: NOW, log: quiet });
    assert.deepEqual(r1.ran, ['t-23']);
    assert.equal(r1.backup, null, 'nothing to back up on a new site');
    assert.equal(now24.calls, 0);
    const r2 = runMigrations({ dataPath: root, version: '2.4.0', migrations: [now23, now24], now: NOW, log: quiet });
    assert.deepEqual(r2.ran, ['t-24']);
    assert.equal(now23.calls, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failure stops the run, is recorded with the backup, and is retried at the next boot', () => {
  const root = site();
  try {
    let broken = true;
    const a = counter('t-a');
    const b = counter('t-b', '2.3.0', () => { if (broken) throw new Error('bad row 7'); return { changed: 2 }; });
    const c = counter('t-c');
    const first = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a, b, c], now: NOW, log: quiet });
    assert.equal(first.status, 'failed');
    assert.equal(first.failed, 't-b');
    assert.deepEqual(first.ran, ['t-a']);
    assert.equal(c.calls, 0, 'later migrations wait');
    let ledger = readMigrationsLedger(root);
    assert.equal(ledger.applied['t-b'].status, 'failed');
    assert.equal(ledger.applied['t-b'].error, 'bad row 7');
    assert.equal(ledger.runs.at(-1).backup, first.backup);
    const summary = migrationsSummary(root);
    assert.deepEqual(summary.failed, ['t-b']);
    assert.equal(summary.lastRun.backup, first.backup);
    broken = false;
    const second = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a, b, c], now: NOW + 60000, log: quiet });
    assert.equal(second.status, 'ok');
    assert.deepEqual(second.ran, ['t-b', 't-c']);
    ledger = readMigrationsLedger(root);
    assert.equal(ledger.applied['t-b'].attempts, 2);
    assert.equal(a.calls, 1, 'the finished one is not rerun');
    assert.deepEqual(migrationsSummary(root).failed, []);
    const asyncOne = { id: 't-async', train: '2.3.0', run: async () => {} };
    const r = runMigrations({ dataPath: root, version: '2.3.0', migrations: [asyncOne], now: NOW, log: quiet });
    assert.equal(r.status, 'failed');
    assert.match(readMigrationsLedger(root).applied['t-async'].error, /synchronous/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeLock(root, body) {
  mkdirSync(cmsStateDir(root), { recursive: true });
  writeFileSync(migrationsLockPath(root), typeof body === 'string' ? body : JSON.stringify(body));
  return migrationsLockPath(root);
}

/** A process id that existed a moment ago and is gone now. */
function deadPid() {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

test('staleLockReason: old, unreadable, own id, dead process; live and other-host locks hold', () => {
  const alive = (pid) => pid === 4242;
  const opts = { host: 'web-1', pid: 100, alive };
  assert.equal(staleLockReason({ pid: 4242, host: 'web-1' }, 1000, opts), null, 'a live process holds it');
  assert.equal(staleLockReason({ pid: 4242, host: 'web-1' }, 11 * 60 * 1000, opts), 'old');
  assert.equal(staleLockReason({ pid: 100, host: 'web-1' }, 1000, opts), 'own-pid', 'a container restart reuses our id');
  assert.equal(staleLockReason({ pid: 7, host: 'web-1' }, 1000, opts), 'dead-pid');
  assert.equal(staleLockReason({ pid: 7 }, 1000, opts), 'dead-pid', 'a lock without host is from this host');
  assert.equal(staleLockReason({ pid: 7, host: 'web-2' }, 1000, opts), null, 'another host is judged by age only');
  assert.equal(staleLockReason(null, 1000, opts), null, 'an empty lock may be one being written');
  assert.equal(staleLockReason(null, 6000, opts), 'unreadable');
});

test('a live lock keeps two processes from migrating at once; a dead or old one is taken over at once', () => {
  const root = site();
  try {
    const a = counter('t-a');
    // The parent of this test process is alive and is not us.
    writeLock(root, { pid: process.ppid, host: hostname(), at: new Date().toISOString() });
    const locked = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a], log: quiet });
    assert.equal(locked.status, 'locked');
    assert.deepEqual(locked.pending, ['t-a'], 'the locked result names what still has to run');
    assert.equal(locked.holder.pid, process.ppid);
    assert.equal(a.calls, 0);
    const old = new Date(Date.now() - 11 * 60 * 1000);
    utimesSync(migrationsLockPath(root), old, old);
    assert.equal(runMigrations({ dataPath: root, version: '2.3.0', migrations: [a], log: quiet }).status, 'ok', 'a lock older than 10 minutes is stale');
    assert.ok(!existsSync(migrationsLockPath(root)), 'the lock is released');

    const b = counter('t-b');
    writeLock(root, { pid: deadPid(), host: hostname(), at: new Date().toISOString() });
    const took = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a, b], log: quiet });
    assert.equal(took.status, 'ok', 'a fresh lock of a process that is gone is taken over at once');
    assert.deepEqual(took.ran, ['t-b']);

    const c = counter('t-c');
    writeLock(root, { pid: process.pid, host: hostname(), at: new Date().toISOString() });
    assert.equal(runMigrations({ dataPath: root, version: '2.3.0', migrations: [c], log: quiet }).status, 'ok', 'our own id means an earlier process with the same id died');
    assert.ok(!readdirSync(cmsStateDir(root)).some((n) => n.includes('.stale-')), 'no renamed lock files are left behind');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('boot waits for a live lock that goes away, and runs the migrations', () => {
  const root = site();
  try {
    const lock = writeLock(root, { pid: process.ppid, host: hostname(), at: new Date().toISOString() });
    // Another process drops the lock after 300 ms while this one waits synchronously.
    const helper = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').rmSync(${JSON.stringify(lock)}, { force: true }), 300)`], { stdio: 'ignore' });
    const a = counter('t-a');
    const started = Date.now();
    const result = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a], log: quiet, lockWaitMs: 8000 });
    helper.kill();
    assert.equal(result.status, 'ok');
    assert.equal(a.calls, 1);
    assert.ok(Date.now() - started >= 250, 'it waited for the holder');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a locked boot serves, shows up in the heartbeat summary, and retries from a timer', () => {
  const root = site();
  try {
    writeLock(root, { pid: process.ppid, host: hostname(), at: new Date().toISOString() });
    const a = counter('t-a');
    const timers = [];
    const updates = [];
    const boot = runBootMigrations({
      dataPath: root, version: '2.3.0', migrations: [a], log: quiet, lockWaitMs: 0, retryMs: 1000, retries: 3,
      schedule: (fn, ms) => timers.push({ fn, ms }),
      onUpdate: (r) => updates.push(r),
    });
    assert.equal(boot.status, 'locked');
    const summary = migrationsSummary(root, { version: '2.3.0', migrations: [a], boot });
    assert.equal(summary.status, 'locked');
    assert.deepEqual(summary.pending, ['t-a'], 'the heartbeat shows the unmigrated site');
    assert.equal(summary.lockedBy.pid, process.ppid);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 1000);
    timers.shift().fn(); // still locked: schedules the next try
    assert.equal(updates.at(-1).status, 'locked');
    assert.equal(timers.length, 1);
    rmSync(migrationsLockPath(root));
    timers.shift().fn();
    assert.equal(updates.at(-1).status, 'ok');
    assert.equal(a.calls, 1);
    assert.equal(timers.length, 0, 'no more retries once it ran');
    const after = migrationsSummary(root, { version: '2.3.0', migrations: [a], boot: updates.at(-1) });
    assert.deepEqual([after.status, after.pending], ['ok', []]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failing migration over 12 boots keeps the pinned copy of the original data, and the summary names it', () => {
  const root = site();
  try {
    writeFileSync(path.join(root, 'cms', 'orders.json'), '[{"id":"o1","total":100}]');
    let broken = true;
    const multiply = counter('t-multiply', '2.3.0', (ctx) => {
      const rows = ctx.readJson('orders.json', []);
      ctx.writeJson('orders.json', rows.map((r) => ({ ...r, total: r.total * 100 })));
      if (broken) throw new Error('half done');
      return { changed: rows.length };
    });
    const MIN = 60 * 1000;
    const results = [];
    for (let i = 0; i < 12; i += 1) {
      results.push(runMigrations({ dataPath: root, version: '2.3.0', migrations: [multiply], now: NOW + i * MIN, log: quiet }));
      backupDataDir(root, 'manual', { now: new Date(NOW + i * MIN + 1000) }); // other backups keep coming
    }
    const first = results[0].backup;
    assert.ok(first);
    assert.ok(results.every((r) => r.status === 'failed' && r.backup === first), 'every retry reuses the first backup');
    assert.deepEqual(results.map((r) => r.reusedBackup), [false, ...Array(11).fill(true)]);
    const sets = listBackups(root);
    const original = sets.find((s) => s.id === first);
    assert.ok(original, 'the pre-migration set survived pruning');
    assert.equal(original.pin.until, null, 'pinned until the migration succeeds');
    assert.equal(JSON.parse(readFileSync(path.join(original.dir, 'orders.json'), 'utf8'))[0].total, 100, 'it holds the original data');
    assert.equal(sets.filter((s) => !s.pin).length, 10, 'the other sets are still pruned to 10');
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'orders.json'), 'utf8'))[0].total, 100 * 100 ** 12, 'the live data was damaged 12 times');
    let summary = migrationsSummary(root, { version: '2.3.0', migrations: [multiply] });
    assert.equal(summary.firstBackup, first);
    assert.deepEqual(summary.failed, ['t-multiply']);
    assert.deepEqual(summary.pending, ['t-multiply']);
    assert.equal(readMigrationsLedger(root).applied['t-multiply'].backup, first);
    assert.equal(readMigrationsLedger(root).applied['t-multiply'].attempts, 12);

    broken = false;
    const fixed = runMigrations({ dataPath: root, version: '2.3.0', migrations: [multiply], now: NOW + 13 * MIN, log: quiet });
    assert.equal(fixed.status, 'ok');
    assert.equal(fixed.backup, first);
    const released = listBackups(root).find((s) => s.id === first);
    assert.equal(released.pin.until, new Date(NOW + 13 * MIN + 30 * 24 * 3600 * 1000).toISOString(), 'kept 30 more days after success');
    summary = migrationsSummary(root, { version: '2.3.0', migrations: [multiply] });
    assert.equal(summary.firstBackup, first, 'still the set to restore for this release');
    assert.equal(readMigrationsLedger(root).pendingBackup, null);
    pruneBackups(root, { now: new Date(NOW + 44 * 24 * 3600 * 1000) });
    assert.ok(!listBackups(root).some((s) => s.id === first), 'and then it expires');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a process killed mid-migration: the next boot reuses the recorded backup', () => {
  const root = site();
  try {
    const crash = counter('t-crash', '2.3.0', () => { throw new Error('killed'); });
    runMigrations({ dataPath: root, version: '2.3.0', migrations: [crash], now: NOW, log: quiet });
    // A kill leaves only what was written before the migration ran: the recorded backup.
    const ledger = readMigrationsLedger(root);
    const pinned = ledger.pendingBackup.id;
    delete ledger.applied['t-crash'];
    ledger.runs = [];
    writeFileSync(migrationsLedgerPath(root), JSON.stringify(ledger));
    const ok = counter('t-crash');
    const next = runMigrations({ dataPath: root, version: '2.3.0', migrations: [ok], now: NOW + 1000, log: quiet });
    assert.equal(next.status, 'ok');
    assert.equal(next.backup, pinned);
    assert.equal(next.reusedBackup, true);
    assert.equal(listBackups(root).length, 1, 'no second backup');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runBootMigrations never throws', () => {
  const root = site();
  try {
    const dup = [counter('same'), counter('same')];
    const result = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: dup, now: NOW, log: quiet });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /duplicate/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the shipped registry: unique ids, valid trains, and the 2.3.0 temp-file clean-up', () => {
  const ids = MIGRATIONS.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const m of MIGRATIONS) {
    assert.match(m.train, /^\d+\.\d+\.\d+$/);
    assert.ok(m.id.startsWith(`${m.train}-`), `${m.id} is named after its train`);
    assert.ok(m.description);
  }
  const root = site();
  try {
    const cms = path.join(root, 'cms');
    const old = new Date(NOW - 60 * 60 * 1000);
    for (const name of ['orders.json.tmp-123-4', 'shop/customers.json.999.tmp']) {
      writeFileSync(path.join(cms, name), '{"half":');
      utimesSync(path.join(cms, name), old, old);
    }
    writeFileSync(path.join(cms, 'posts.json.tmp-5-6'), '{"live":'); // fresh: maybe a live writer
    utimesSync(path.join(cms, 'posts.json.tmp-5-6'), new Date(NOW), new Date(NOW));
    const result = runMigrations({ dataPath: root, version: '2.3.0', now: NOW, log: quiet });
    assert.equal(result.status, 'ok');
    assert.equal(readMigrationsLedger(root).applied['2.3.0-remove-stale-temp-files'].changed, 2);
    assert.deepEqual(readdirSync(cms).filter((n) => n.includes('.tmp')), ['posts.json.tmp-5-6']);
    assert.deepEqual(readdirSync(path.join(cms, 'shop')), ['customers.json']);
    assert.ok(existsSync(path.join(cms, 'products.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a restore request rolls the data back to a backup before migrations run', () => {
  const root = site();
  try {
    const set = backupDataDir(root, 'before-2.4.0', { now: new Date(NOW) });
    writeFileSync(path.join(root, 'cms', 'products.json'), '[{"id":"p1","name":"Genser","broken":true}]');
    mkdirSync(cmsStateDir(root), { recursive: true });
    writeFileSync(restoreRequestPath(root), JSON.stringify({ backupId: set.id, requestedBy: 'developer', reason: 'rollback 2.4.0' }));
    const result = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: [], now: NOW + 1000, log: quiet });
    assert.equal(result.restore.status, 'ok');
    assert.deepEqual(result.restore.restored, ['products.json', 'shop/customers.json']);
    assert.equal(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'), '[{"id":"p1","name":"Genser"}]');
    assert.ok(!existsSync(restoreRequestPath(root)), 'the request is used once');
    const run = readMigrationsLedger(root).runs.at(-1);
    assert.deepEqual([run.action, run.status, run.backupId, run.requestedBy], ['restore', 'ok', set.id, 'developer']);
    writeFileSync(restoreRequestPath(root), JSON.stringify({ backupId: 'missing-set' }));
    const bad = applyRestoreRequest(root, { now: NOW + 2000, log: quiet });
    assert.equal(bad.status, 'failed');
    assert.ok(!existsSync(restoreRequestPath(root)), 'a bad request is not retried forever');
    assert.equal(applyRestoreRequest(root, { log: quiet }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a restore reverts the migrations it undid, holds them for the running version, and keeps sign-in stores', () => {
  const root = site();
  try {
    writeFileSync(path.join(root, 'cms', 'users.json'), '[{"id":"u1","passwordHash":"old"}]');
    writeFileSync(path.join(root, 'cms', 'shop', 'sessions.json'), '[{"id":"s-revoked"}]');
    const mark = counter('t-mark', '2.3.0', (ctx) => {
      ctx.writeJson('products.json', ctx.readJson('products.json', []).map((r) => ({ ...r, marked: true })));
      return { changed: 1 };
    });
    const done = runMigrations({ dataPath: root, version: '2.3.0', migrations: [mark], now: NOW, log: quiet });
    assert.equal(done.status, 'ok');
    // After the release: a password change and a revoked session.
    writeFileSync(path.join(root, 'cms', 'users.json'), '[{"id":"u1","passwordHash":"new"}]');
    writeFileSync(path.join(root, 'cms', 'shop', 'sessions.json'), '[]');
    const firstBackup = migrationsSummary(root).firstBackup;
    assert.equal(firstBackup, done.backup);
    writeFileSync(restoreRequestPath(root), JSON.stringify({ backupId: firstBackup, requestedBy: 'developer', reason: 'rollback 2.3.0' }));
    const boot = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: [mark], now: NOW + 60000, log: quiet });
    assert.equal(boot.restore.status, 'ok');
    assert.deepEqual(boot.restore.reverted, ['t-mark']);
    assert.deepEqual(boot.restore.skipped.sort(), ['shop/sessions.json', 'users.json']);
    assert.equal(boot.status, 'held', 'the release being rolled back does not migrate the restored data again');
    assert.deepEqual(boot.pending, ['t-mark']);
    assert.equal(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'), '[{"id":"p1","name":"Genser"}]', 'data is back to before the migration');
    assert.equal(readFileSync(path.join(root, 'cms', 'users.json'), 'utf8'), '[{"id":"u1","passwordHash":"new"}]', 'the password change stays');
    assert.equal(readFileSync(path.join(root, 'cms', 'shop', 'sessions.json'), 'utf8'), '[]', 'the revoked session stays revoked');
    assert.equal(readMigrationsHold(root).version, '2.3.0');
    const summary = migrationsSummary(root, { version: '2.3.0', migrations: [mark], boot });
    assert.deepEqual([summary.status, summary.hold.version, summary.lastRestore.backupId], ['held', '2.3.0', firstBackup]);
    assert.equal(runMigrations({ dataPath: root, version: '2.3.0', migrations: [mark], now: NOW + 120000, log: quiet }).status, 'held', 'still held on every start of 2.3.0');
    assert.equal(mark.calls, 1);
    const fixForward = runMigrations({ dataPath: root, version: '2.3.1', migrations: [mark], now: NOW + 180000, log: quiet });
    assert.equal(fixForward.status, 'ok', 'a patch release releases the hold and migrates again');
    assert.deepEqual(fixForward.ran, ['t-mark']);
    assert.ok(!existsSync(migrationsHoldPath(root)));
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'))[0].marked, true);

    writeFileSync(restoreRequestPath(root), JSON.stringify({ backupId: firstBackup, includeAuth: true, holdMigrations: false }));
    const withAuth = applyRestoreRequest(root, { now: NOW + 240000, log: quiet, version: '2.3.1' });
    assert.deepEqual(withAuth.skipped, []);
    assert.equal(withAuth.held, null);
    assert.equal(readFileSync(path.join(root, 'cms', 'users.json'), 'utf8'), '[{"id":"u1","passwordHash":"old"}]', 'includeAuth restores sign-in stores too');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('boot migrates data before serving, and the heartbeat reports a failure, the pending ids and the pinned backup', async () => {
  const root = site();
  const hub = await fakeHub({ siteKey: 'migrate-site', config: { name: 'Site', features: { users: true } } });
  // Trains at or below the running package version, so both are pending at this boot.
  const migrations = [
    { id: '2.2.0-test-mark-products', train: '2.2.0', description: 'test', run(ctx) { ctx.writeJson('products.json', ctx.readJson('products.json', []).map((r) => ({ ...r, migrated: true }))); return { changed: 1 }; } },
    { id: '2.2.0-test-broken', train: '2.2.0', description: 'test', run() { throw new Error('bad row 3'); } },
  ];
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: 'migrate-site', migrations });
  try {
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'))[0].migrated, true, 'migrated before the first request');
    await fetch(`${cms.base}/config`);
    const beat = await waitFor(() => hub.state.heartbeats[0]);
    const m = beat.migrations;
    assert.deepEqual(m.failed, ['2.2.0-test-broken']);
    assert.deepEqual(m.pending, ['2.2.0-test-broken']);
    assert.equal(m.status, 'failed');
    assert.ok(m.firstBackup && listBackups(root).some((s) => s.id === m.firstBackup && s.pin), 'the heartbeat names the pinned pre-migration set');
    assert.equal(m.lastRun.backup, m.firstBackup);
    assert.deepEqual(m.items.map((i) => [i.id, i.status]).sort(), [['2.2.0-test-broken', 'failed'], ['2.2.0-test-mark-products', 'ok']]);
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('boot with the shipped registry reports no failures', async () => {
  const root = site();
  const hub = await fakeHub({ siteKey: 'migrate-site', config: { name: 'Site', features: { users: true } } });
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: 'migrate-site' });
  try {
    await fetch(`${cms.base}/config`);
    const beat = await waitFor(() => hub.state.heartbeats[0]);
    assert.ok(beat.migrations && Array.isArray(beat.migrations.items) && Array.isArray(beat.migrations.pending), 'heartbeat carries the migration summary');
    assert.deepEqual(beat.migrations.failed, []);
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('cms-backup CLI: list, create, request-restore (applied at the next boot), restore, prune', async () => {
  const { run } = await import('../scripts/cms-backup.mjs');
  const root = site();
  const out = [];
  const log = (line) => out.push(line);
  try {
    assert.equal(run(['list', '--data', root], log), 0);
    assert.equal(out.pop(), 'No backups.');
    assert.equal(run(['create', '--data', root, '--label', 'before-test'], log), 0);
    const id = listBackups(root)[0].id;
    assert.ok(out.pop().startsWith(`Created ${id} (2 files)`));
    assert.equal(run(['request-restore', '--data', root, '--id', 'nope'], log), 2, 'an unknown set is refused');
    writeFileSync(path.join(root, 'cms', 'products.json'), '[]');
    assert.equal(run(['request-restore', '--data', root, '--id', id, '--by', 'developer', '--reason', 'test'], log), 0);
    const boot = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: [], log: quiet });
    assert.equal(boot.restore.status, 'ok');
    assert.equal(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'), '[{"id":"p1","name":"Genser"}]');
    assert.equal(readMigrationsHold(root).version, '2.3.0', 'the request holds migrations by default');
    assert.equal(run(['release-hold', '--data', root], log), 0);
    assert.match(out.pop(), /Released the hold of 2\.3\.0/);
    assert.equal(readMigrationsHold(root), null);
    assert.equal(run(['release-hold', '--data', root], log), 0);
    assert.equal(out.pop(), 'No migration hold.');
    assert.equal(run(['request-restore', '--data', root, '--id', id, '--include-auth', '--no-hold'], log), 0);
    const request = JSON.parse(readFileSync(restoreRequestPath(root), 'utf8'));
    assert.deepEqual([request.includeAuth, request.holdMigrations], [true, false]);
    rmSync(restoreRequestPath(root));
    writeFileSync(path.join(root, 'cms', 'products.json'), '[]');
    writeFileSync(path.join(root, 'cms', 'admin.json'), '{"passwordHash":"rotated"}');
    const withAdmin = backupDataDir(root, 'with-admin', { now: new Date(Date.now() + 1000) }).id;
    writeFileSync(path.join(root, 'cms', 'admin.json'), '{"passwordHash":"rotated-again"}');
    assert.equal(run(['restore', '--data', root, '--id', withAdmin], log), 0);
    assert.ok(out.some((line) => /Left as they are \(sign-in, sessions, audit\): admin\.json/.test(line)));
    assert.equal(readFileSync(path.join(root, 'cms', 'admin.json'), 'utf8'), '{"passwordHash":"rotated-again"}');
    assert.equal(run(['restore', '--data', root, '--id', withAdmin, '--include-auth'], log), 0);
    assert.equal(readFileSync(path.join(root, 'cms', 'admin.json'), 'utf8'), '{"passwordHash":"rotated"}');
    writeFileSync(path.join(root, 'cms', 'products.json'), '[]');
    assert.equal(run(['restore', '--data', root, '--id', id], log), 0);
    assert.equal(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'), '[{"id":"p1","name":"Genser"}]');
    assert.equal(run(['prune', '--data', root], log), 0);
    assert.equal(run(['list', '--data', path.join(root, 'missing')], log), 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const DAY = 24 * 60 * 60 * 1000;

test('every boot prunes expired backups whatever its outcome, and so does the daily tick', () => {
  const root = site();
  try {
    const keep = backupDataDir(root, 'pinned', { now: new Date(NOW - 40 * DAY) });
    pinBackup(root, keep.id, { reason: 'test', now: new Date(NOW - 40 * DAY) });
    const old = backupDataDir(root, 'old', { now: new Date(NOW - 31 * DAY) });
    const recent = backupDataDir(root, 'recent', { now: new Date(NOW - 2 * DAY) });
    // Nothing pending: the 31-day-old set still goes, without any new backup being taken.
    const none = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: [], now: NOW, log: quiet });
    assert.equal(none.status, 'none');
    assert.deepEqual(none.pruned, [old.id]);
    assert.deepEqual(listBackups(root).map((s) => s.id).sort(), [keep.id, recent.id].sort(), 'the pinned set stays');

    // Held after a restore: still pruned.
    const held = counter('t-held');
    mkdirSync(cmsStateDir(root), { recursive: true });
    writeFileSync(migrationsHoldPath(root), JSON.stringify({ version: '2.3.0', at: new Date(NOW).toISOString() }));
    const heldBoot = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: [held], now: NOW + 29 * DAY, log: quiet });
    assert.equal(heldBoot.status, 'held');
    assert.deepEqual(heldBoot.pruned, [recent.id]);
    assert.equal(held.calls, 0);
    rmSync(migrationsHoldPath(root));

    // A broken registry (boot fails before the lock) still prunes.
    const another = backupDataDir(root, 'another', { now: new Date(NOW) });
    const broken = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: [counter('dup'), counter('dup')], now: NOW + 31 * DAY, log: quiet });
    assert.equal(broken.status, 'failed');
    assert.ok(!listBackups(root).some((s) => s.id === another.id), 'expired even though the boot failed');

    // The daily tick, with an injected clock and timer.
    const later = backupDataDir(root, 'later', { now: new Date(NOW + 40 * DAY) });
    const timers = [];
    let clockNow = NOW + 41 * DAY;
    const daily = startDailyBackupPrune({
      dataPath: root, log: quiet, clock: () => clockNow,
      every: (fn, ms) => { timers.push({ fn, ms }); return { unref() { timers.unrefd = true; } }; },
      cancel: () => { timers.cancelled = true; },
    });
    assert.deepEqual([timers.length, timers[0].ms, timers.unrefd], [1, 24 * 60 * 60 * 1000, true]);
    assert.deepEqual(timers[0].fn(), { status: 'ok', removed: [] }, 'nothing has expired yet');
    clockNow = NOW + 71 * DAY;
    writeLock(root, { pid: process.ppid, host: hostname(), at: new Date().toISOString() });
    assert.deepEqual(timers[0].fn(), { status: 'locked', removed: [] }, 'a day whose prune finds a live lock waits for the next one');
    assert.ok(listBackups(root).some((s) => s.id === later.id));
    rmSync(migrationsLockPath(root));
    assert.deepEqual(timers[0].fn(), { status: 'ok', removed: [later.id] });
    assert.deepEqual(listBackups(root).map((s) => s.id), [keep.id], 'only the pinned set is left');
    assert.ok(!existsSync(migrationsLockPath(root)), 'the tick releases the lock');
    daily.stop();
    assert.equal(timers.cancelled, true);
    assert.deepEqual(pruneBackupsUnderLock(root, { now: NOW + 100 * DAY, log: quiet }), { status: 'ok', removed: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a restore removes data files made after the set, so the fixed migration runs on a clean folder', () => {
  const root = site();
  try {
    // Creates features.json once (the data-exists rule: an existing file is left alone).
    const writeFeatures = (welcome) => (ctx) => {
      if (ctx.readJson('features.json', null)) return { changed: 0 };
      ctx.writeJson('features.json', { email: { welcome } });
      return { changed: 1 };
    };
    const bad = counter('2.3.0-features-json', '2.3.0', writeFeatures(true));
    const first = runMigrations({ dataPath: root, version: '2.3.0', migrations: [bad], now: NOW, log: quiet });
    assert.equal(first.status, 'ok');
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'features.json'), 'utf8')), { email: { welcome: true } }, 'the bad migration wrote the wrong default');
    writeFileSync(path.join(root, 'cms', 'shop', 'carts.json'), '[]');
    writeFileSync(path.join(root, 'cms', 'admin.json'), '{"passwordHash":"rotated"}');
    writeFileSync(restoreRequestPath(root), JSON.stringify({ backupId: first.backup, requestedBy: 'developer', reason: 'wrong features.json' }));
    const boot = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: [bad], now: NOW + 60000, log: quiet });
    assert.equal(boot.restore.status, 'ok');
    assert.deepEqual(boot.restore.removed, ['features.json', 'shop/carts.json']);
    assert.deepEqual(boot.restore.skipped, ['admin.json'], 'a sign-in store made after the set is left alone');
    assert.ok(!existsSync(path.join(root, 'cms', 'features.json')), 'the bad migration output is gone');
    assert.equal(readFileSync(path.join(root, 'cms', 'admin.json'), 'utf8'), '{"passwordHash":"rotated"}');
    const safety = listBackups(root).find((s) => s.id === boot.restore.safety);
    assert.ok(safety.files.includes('features.json') && safety.files.includes('shop/carts.json'), 'the pre-restore set keeps the removed files');
    assert.deepEqual(readMigrationsLedger(root).runs.at(-1).removed, ['features.json', 'shop/carts.json'], 'the ledger records the removal');
    assert.equal(boot.status, 'held');

    const fixed = counter('2.3.0-features-json', '2.3.0', writeFeatures(false));
    const forward = runMigrations({ dataPath: root, version: '2.3.1', migrations: [fixed], now: NOW + 120000, log: quiet });
    assert.equal(forward.status, 'ok');
    assert.deepEqual(forward.ran, ['2.3.0-features-json']);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'features.json'), 'utf8')), { email: { welcome: false } }, 'the fixed migration wrote its content');

    writeFileSync(restoreRequestPath(root), JSON.stringify({ backupId: first.backup, includeAuth: true, holdMigrations: false }));
    const withAuth = applyRestoreRequest(root, { now: NOW + 180000, log: quiet, version: '2.3.1' });
    assert.deepEqual(withAuth.removed, ['admin.json', 'features.json'], 'with includeAuth, sign-in stores made after the set go too');

    // A set whose manifest lost its file list is refused before anything changes.
    const set = backupDataDir(root, 'no-list', { now: new Date(NOW + 240000) });
    const manifest = JSON.parse(readFileSync(path.join(set.dir, 'manifest.json'), 'utf8'));
    delete manifest.files;
    writeFileSync(path.join(set.dir, 'manifest.json'), JSON.stringify(manifest));
    const before = readdirSync(path.join(root, 'cms')).sort();
    assert.throws(() => restoreBackup(root, set.id), /no file list/);
    assert.deepEqual(readdirSync(path.join(root, 'cms')).sort(), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a lock that cannot be read waits like a live one instead of spinning, and is taken over when old', () => {
  const root = site();
  try {
    mkdirSync(migrationsLockPath(root), { recursive: true }); // reading it fails with EISDIR, not ENOENT
    const a = counter('t-a');
    const started = Date.now();
    const locked = runMigrations({ dataPath: root, version: '2.3.0', migrations: [a], log: quiet, lockWaitMs: 400 });
    const took = Date.now() - started;
    assert.equal(locked.status, 'locked');
    assert.ok(took >= 350 && took < 5000, `it waited lockWaitMs and gave up (${took} ms)`);
    assert.equal(locked.holder.pid, null);
    assert.ok(locked.holder.error, 'the holder names the read error');
    assert.equal(a.calls, 0);
    const old = new Date(Date.now() - 11 * 60 * 1000);
    utimesSync(migrationsLockPath(root), old, old);
    assert.equal(runMigrations({ dataPath: root, version: '2.3.0', migrations: [a], log: quiet }).status, 'ok', 'an old unreadable lock is taken over');
    assert.ok(!existsSync(migrationsLockPath(root)));
    assert.ok(!readdirSync(cmsStateDir(root)).some((n) => n.includes('.stale-')), 'no renamed lock is left behind');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('release removes only our own lock, never one that another process took over meanwhile', () => {
  const root = site();
  try {
    const other = JSON.stringify({ pid: process.ppid, host: hostname(), at: new Date().toISOString() });
    // Simulates a run that outlived the 10-minute takeover: another process now holds the lock.
    const slow = counter('t-slow', '2.3.0', () => { writeFileSync(migrationsLockPath(root), other); return { changed: 0 }; });
    assert.equal(runMigrations({ dataPath: root, version: '2.3.0', migrations: [slow], log: quiet }).status, 'ok');
    assert.equal(readFileSync(migrationsLockPath(root), 'utf8'), other, 'the new holder keeps its lock');
    assert.ok(!readdirSync(cmsStateDir(root)).some((n) => n.includes('.stale-')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
