import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  MIGRATIONS,
  applyRestoreRequest,
  cmsStateDir,
  migrationsLedgerPath,
  migrationsSummary,
  readMigrationsLedger,
  restoreRequestPath,
  runBootMigrations,
  runMigrations,
  trainAtOrBelow,
} from '../server/migrations.js';
import { backupDataDir, listBackups } from '../server/backup.js';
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
    assert.deepEqual(second, { status: 'none', ran: [], failed: null, backup: null });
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

test('a lock keeps two processes from migrating at once; a stale lock is taken over', () => {
  const root = site();
  try {
    mkdirSync(cmsStateDir(root), { recursive: true });
    const lock = path.join(cmsStateDir(root), 'migrations.lock');
    writeFileSync(lock, '{"pid":1}');
    const a = counter('t-a');
    assert.equal(runMigrations({ dataPath: root, version: '2.3.0', migrations: [a], now: Date.now(), log: quiet }).status, 'locked');
    assert.equal(a.calls, 0);
    const old = new Date(Date.now() - 11 * 60 * 1000);
    utimesSync(lock, old, old);
    assert.equal(runMigrations({ dataPath: root, version: '2.3.0', migrations: [a], now: Date.now(), log: quiet }).status, 'ok');
    assert.ok(!existsSync(lock), 'the lock is released');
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

test('boot runs migrations and the heartbeat reports them', async () => {
  const root = site();
  const hub = await fakeHub({ siteKey: 'migrate-site', config: { name: 'Site', features: { users: true } } });
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: 'migrate-site' });
  try {
    await fetch(`${cms.base}/config`);
    const beat = await waitFor(() => hub.state.heartbeats[0]);
    assert.ok(beat.migrations && Array.isArray(beat.migrations.items) && Array.isArray(beat.migrations.failed), 'heartbeat carries the migration summary');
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
    writeFileSync(path.join(root, 'cms', 'products.json'), '[]');
    assert.equal(run(['restore', '--data', root, '--id', id], log), 0);
    assert.equal(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'), '[{"id":"p1","name":"Genser"}]');
    assert.equal(run(['prune', '--data', root], log), 0);
    assert.equal(run(['list', '--data', path.join(root, 'missing')], log), 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
