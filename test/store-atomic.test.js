import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../server/store.js';
import { createShopDb } from '../server/shop/db.js';
import { isTempName, removeStaleTemps, tempPathFor, withPathLock, writeFileAtomic, writeJsonAtomic } from '../server/atomic-write.js';
import {
  BACKUP_MAX_AGE_DAYS,
  BACKUP_MAX_SETS,
  BACKUP_PERSONAL_DATA_STORE,
  RESTORE_SKIPPED_BY_DEFAULT,
  backupDataDir,
  backupsDir,
  listBackups,
  pinBackup,
  pinHolds,
  pruneBackups,
  releaseBackupPin,
  restoreBackup,
  safeBackupLabel,
} from '../server/backup.js';

const CHILD = fileURLToPath(new URL('./_atomic-writer-child.js', import.meta.url));
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function tempDir(prefix = 'cms-atomic-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function seedOrders(dataPath, count) {
  const dir = path.join(dataPath, 'cms');
  mkdirSync(dir, { recursive: true });
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    rows.push({ id: `o${i}`, customerName: `Kunde ${i} ${'y'.repeat(700)}`, productName: 'Vare', createdAt: '2026-10-01T00:00:00.000Z', purchasedAt: '2026-10-01T00:00:00.000Z' });
  }
  writeFileSync(path.join(dir, 'orders.json'), JSON.stringify(rows));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function killDuringWrites(dataPath, killAfterMs) {
  rmSync(path.join(dataPath, 'child-ready'), { force: true });
  const child = spawn(process.execPath, [CHILD, dataPath], { stdio: 'ignore' });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const until = Date.now() + 15000;
  while (!existsSync(path.join(dataPath, 'child-ready'))) {
    if (Date.now() > until) {
      child.kill('SIGKILL');
      throw new Error('child never started writing');
    }
    await sleep(2);
  }
  await sleep(killAfterMs);
  child.kill('SIGKILL');
  await exited;
}

test('a process killed while store.js writes never leaves invalid JSON (100 kills)', { timeout: 240000 }, async () => {
  const workers = 4;
  const perWorker = 25;
  const roots = Array.from({ length: workers }, () => tempDir('cms-kill-'));
  try {
    for (const root of roots) seedOrders(root, 1500);
    let checked = 0;
    await Promise.all(roots.map(async (root, w) => {
      for (let i = 0; i < perWorker; i += 1) {
        // Spread the kill over the whole read-normalize-write cycle of a ~2 MB file.
        await killDuringWrites(root, (i * 7 + w * 3) % 45);
        const raw = readFileSync(path.join(root, 'cms', 'orders.json'), 'utf8');
        let rows;
        assert.doesNotThrow(() => { rows = JSON.parse(raw); }, `orders.json is valid JSON after kill ${w}/${i}`);
        assert.equal(rows.length, 1500, 'no order lost');
        checked += 1;
      }
    }));
    assert.equal(checked, workers * perWorker);
    // A kill may leave a temp file; it never ends in .json, so loaders and backups skip it.
    for (const root of roots) {
      for (const name of readdirSync(path.join(root, 'cms'))) {
        if (name.endsWith('.json')) JSON.parse(readFileSync(path.join(root, 'cms', name), 'utf8'));
        else if (name !== 'child-ready') assert.ok(isTempName(name), `unexpected file ${name}`);
      }
    }
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

test('store.js and shop db write through the atomic writer and leave no temp files', () => {
  const root = tempDir();
  try {
    const store = createStore(root);
    store.writeSettings({ siteName: 'A' });
    store.createOrder({ customerName: 'Ola', productName: 'Bok' });
    createShopDb(root).save('discounts', [{ id: 'd1', code: 'SOMMER', type: 'percent', value: 10 }]);
    const names = [...readdirSync(path.join(root, 'cms')), ...readdirSync(path.join(root, 'cms', 'shop'))];
    assert.equal(names.filter(isTempName).length, 0);
    assert.equal(store.getAllOrders().length, 1);
    const source = readFileSync(new URL('../server/store.js', import.meta.url), 'utf8');
    assert.ok(!/writeFileSync\(/.test(source), 'store.js has no in-place writeFileSync');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const FS_WRITERS = ['writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'createWriteStream'];

/**
 * fs write calls in a module's source, whatever their arguments: named imports from fs,
 * fs/promises or node:fs (aliases included), and calls through an fs namespace or default
 * import (fs.writeFileSync, fs.promises.writeFile, fsp.writeFile).
 */
function fsWriteCalls(source) {
  const calls = [];
  const named = new Map();
  const namespaces = new Set();
  const importRe = /import\s+([^;]*?)\s+from\s+['"](?:node:)?fs(?:\/promises)?['"]/g;
  for (const [, clause] of source.matchAll(importRe)) {
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const [name, alias] = part.trim().split(/\s+as\s+/);
        if (!name) continue;
        if (name === 'promises') namespaces.add(alias || name);
        else if (FS_WRITERS.includes(name)) named.set(alias || name, name);
      }
    }
    const outside = clause.replace(/\{[^}]*\}/, '').replace(/\*\s+as\s+/, '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const name of outside) namespaces.add(name);
  }
  for (const [local, name] of named) {
    for (const m of source.matchAll(new RegExp(`(?<![\\w.$])${local}\\s*\\(`, 'g'))) calls.push({ name, index: m.index });
  }
  for (const ns of namespaces) {
    for (const m of source.matchAll(new RegExp(`(?<![\\w.$])${ns}(?:\\.promises)?\\.(${FS_WRITERS.join('|')})\\s*\\(`, 'g'))) calls.push({ name: m[1], index: m.index });
  }
  return calls.map((c) => c.name).sort();
}

test('the in-place write detector sees writes whatever their arguments', () => {
  assert.deepEqual(fsWriteCalls("import { writeFileSync } from 'fs';\nconst text = JSON.stringify(x);\nwriteFileSync(file, text);"), ['writeFileSync']);
  assert.deepEqual(fsWriteCalls("import fs from 'node:fs';\nawait fs.promises.writeFile(file, body);"), ['writeFile']);
  assert.deepEqual(fsWriteCalls("import * as fs from 'fs';\nfs.writeFile(file, body, (err) => {});"), ['writeFile']);
  assert.deepEqual(fsWriteCalls("import { promises as fsp } from 'fs';\nawait fsp.writeFile(file, body);"), ['writeFile']);
  assert.deepEqual(fsWriteCalls("import { writeFile as put } from 'fs/promises';\nawait put(file, body);"), ['writeFile']);
  assert.deepEqual(fsWriteCalls("import { readFileSync } from 'fs';\nfunction writeFile(path, value) {}\nwriteFile(a, b);"), [], 'a local helper of the same name is not an fs write');
});

test('no server module writes a file in place outside the reviewed exceptions', () => {
  const dir = new URL('../server/', import.meta.url);
  const files = [];
  const walk = (url) => {
    for (const entry of readdirSync(url, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(new URL(`${entry.name}/`, url));
      else if (entry.name.endsWith('.js')) files.push(new URL(entry.name, url));
    }
  };
  walk(dir);
  // Reviewed exceptions: atomic-write.js is the writer; secret.js creates its files once with an
  // exclusive temp file and a link or rename; test-posts.js writes seed SVG images; the analytics
  // event log, the event outbox and the feature block log are append-only JSON lines, not JSON stores
  // (a reader skips a torn last line).
  const allowed = {
    'atomic-write.js': FS_WRITERS,
    'secret.js': ['writeFileSync'],
    'test-posts.js': ['writeFileSync'],
    'analytics-events.js': ['appendFileSync'],
    'events.js': ['appendFileSync'],
    'feature-routes.js': ['appendFileSync'],
  };
  const offenders = [];
  for (const url of files) {
    const rel = url.pathname.split('/server/')[1];
    for (const name of fsWriteCalls(readFileSync(url, 'utf8'))) {
      if (!(allowed[rel] || []).includes(name)) offenders.push(`${rel}: ${name}`);
    }
  }
  assert.deepEqual(offenders, [], 'files go through writeJsonAtomic or writeFileAtomic');
});

test('temp names are unique per call, never end in .json, and stale ones are removed', () => {
  const root = tempDir();
  try {
    const file = path.join(root, 'a.json');
    const a = tempPathFor(file);
    const b = tempPathFor(file);
    assert.notEqual(a, b);
    assert.ok(isTempName(path.basename(a)) && !a.endsWith('.json'));
    writeFileSync(a, '{"half":');
    writeFileSync(b, '{"half":');
    const old = new Date(Date.now() - 2 * HOUR);
    utimesSync(a, old, old);
    assert.deepEqual(removeStaleTemps(root), [path.basename(a)], 'only the old temp file goes');
    assert.ok(existsSync(b), 'a fresh temp file (maybe a live writer) stays');
    writeJsonAtomic(file, { ok: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a write that re-enters for the same path is queued and the last call wins', () => {
  const root = tempDir();
  try {
    const file = path.join(root, 'state.json');
    const order = [];
    const value = {
      n: 1,
      toJSON() {
        order.push('outer');
        // Re-entry: another write to the same path while the outer one is being serialised.
        writeJsonAtomic(file, { n: 2 });
        order.push('outer-done');
        return { n: 1 };
      },
    };
    writeJsonAtomic(file, value);
    assert.deepEqual(order, ['outer', 'outer-done']);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { n: 2 }, 'the queued (later) write lands last');
    writeFileAtomic(path.join(root, 'nested', 'deep.txt'), 'hei');
    assert.equal(readFileSync(path.join(root, 'nested', 'deep.txt'), 'utf8'), 'hei', 'folders are created');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('withPathLock serialises async read-modify-write on one path', async () => {
  const root = tempDir();
  try {
    const file = path.join(root, 'counter.json');
    writeJsonAtomic(file, { n: 0 });
    const bump = () => withPathLock(file, async () => {
      const { n } = JSON.parse(readFileSync(file, 'utf8'));
      await sleep(1);
      writeJsonAtomic(file, { n: n + 1 });
      return n + 1;
    });
    const failing = withPathLock(file, async () => { throw new Error('boom'); });
    const results = await Promise.all([bump(), bump(), failing.catch((e) => e.message), bump(), bump()]);
    assert.deepEqual(results, [1, 2, 'boom', 3, 4], 'one at a time, in call order; a failure does not block the queue');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).n, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function seedDataDir(root) {
  mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
  mkdirSync(path.join(root, 'cms', 'private', 'secrets'), { recursive: true });
  mkdirSync(path.join(root, 'cms', 'uploads'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'users.json'), '[{"id":"u1"}]');
  writeFileSync(path.join(root, 'cms', 'orders.json'), '[{"id":"o1"}]');
  writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), '[{"id":"c1"}]');
  writeFileSync(path.join(root, 'cms', 'private', 'secrets', 'secrets.json'), '{"adminSecret":"x"}');
  writeFileSync(path.join(root, 'cms', 'private', 'manual.pdf'), '%PDF');
  writeFileSync(path.join(root, 'cms', 'uploads', 'a.png'), 'png');
  writeFileSync(path.join(root, 'cms', 'orders.json.tmp-1-1'), '{"half":');
}

test('backupDataDir copies cms/*.json and cms/shop/*.json only, with a manifest', () => {
  const root = tempDir();
  try {
    seedDataDir(root);
    const now = new Date('2026-10-23T10:01:02.123Z');
    const set = backupDataDir(root, 'Pre 2.3.0 / migrations', { now });
    assert.equal(set.id, '2026-10-23T10-01-02-123Z-pre-2.3.0-migrations');
    assert.equal(path.dirname(set.dir), backupsDir(root));
    assert.deepEqual(set.files, ['orders.json', 'users.json', 'shop/customers.json']);
    assert.equal(readFileSync(path.join(set.dir, 'shop', 'customers.json'), 'utf8'), '[{"id":"c1"}]');
    assert.ok(!existsSync(path.join(set.dir, 'private')), 'secrets and shop files are not copied');
    assert.ok(!existsSync(path.join(set.dir, 'uploads')));
    assert.ok(!readdirSync(set.dir).some(isTempName), 'a crashed temp file is not copied');
    const manifest = JSON.parse(readFileSync(path.join(set.dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.createdAt, now.toISOString());
    assert.equal(Date.parse(manifest.expiresAt) - now.getTime(), BACKUP_MAX_AGE_DAYS * DAY);
    const again = backupDataDir(root, 'pre 2.3.0 / migrations', { now });
    assert.equal(again.id, `${set.id}-2`, 'same millisecond and label get a suffix, never overwrite');
    assert.equal(safeBackupLabel(''), 'backup');
    assert.equal(safeBackupLabel('../../etc'), 'etc');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('backups prune to 10 sets and to 30 days (injected clock)', () => {
  const root = tempDir();
  try {
    seedDataDir(root);
    const t0 = Date.parse('2026-10-01T00:00:00.000Z');
    const made = [];
    for (let i = 0; i < 12; i += 1) made.push(backupDataDir(root, `run-${i}`, { now: new Date(t0 + i * HOUR) }));
    let sets = listBackups(root);
    assert.equal(sets.length, BACKUP_MAX_SETS);
    assert.deepEqual(sets.map((s) => s.id), made.slice(2).map((m) => m.id).reverse(), 'the newest 10 stay, newest first');
    assert.deepEqual(made[10].pruned, [made[0].id]);
    assert.deepEqual(made[11].pruned, [made[1].id]);

    // 29 days after the last set: nothing has expired yet.
    assert.deepEqual(pruneBackups(root, { now: new Date(t0 + 11 * HOUR + 29 * DAY) }), []);
    // 30 days and 5.5 hours after t0: sets 2-5 (made at hours 2-5) are older than 30 days.
    const removed = pruneBackups(root, { now: new Date(t0 + 30 * DAY + 5 * HOUR + 30 * 60 * 1000) });
    assert.deepEqual(removed.sort(), made.slice(2, 6).map((m) => m.id).sort());
    sets = listBackups(root);
    assert.equal(sets.length, 6);

    // A crashed backup (no manifest) is removed after an hour, not before.
    const crashed = path.join(backupsDir(root), 'crashed-set');
    mkdirSync(crashed);
    const fresh = new Date();
    utimesSync(crashed, fresh, fresh);
    assert.ok(!pruneBackups(root, { now: new Date(fresh.getTime() + 10 * 60 * 1000), maxAgeDays: 10000 }).includes('crashed-set'));
    assert.ok(pruneBackups(root, { now: new Date(fresh.getTime() + 2 * HOUR), maxAgeDays: 10000 }).includes('crashed-set'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('restoreBackup puts a set back after a safety backup', () => {
  const root = tempDir();
  try {
    seedDataDir(root);
    const set = backupDataDir(root, 'before', { now: new Date('2026-10-20T00:00:00Z') });
    writeFileSync(path.join(root, 'cms', 'orders.json'), '[{"id":"o1"},{"id":"o2-broken-migration"}]');
    writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), '[]');
    const usersAfter = '[{"id":"u1","passwordHash":"changed-after-the-backup"}]';
    writeFileSync(path.join(root, 'cms', 'users.json'), usersAfter);
    const result = restoreBackup(root, set.id, { now: new Date('2026-10-21T00:00:00Z') });
    assert.deepEqual(result.restored, ['orders.json', 'shop/customers.json']);
    assert.deepEqual(result.skipped, ['users.json'], 'sign-in stores are left alone by default');
    assert.equal(readFileSync(path.join(root, 'cms', 'users.json'), 'utf8'), usersAfter, 'a password change made after the backup survives');
    assert.equal(readFileSync(path.join(root, 'cms', 'orders.json'), 'utf8'), '[{"id":"o1"}]');
    assert.equal(readFileSync(path.join(root, 'cms', 'shop', 'customers.json'), 'utf8'), '[{"id":"c1"}]');
    const safety = listBackups(root).find((s) => s.id === result.safety);
    assert.equal(readFileSync(path.join(safety.dir, 'orders.json'), 'utf8'), '[{"id":"o1"},{"id":"o2-broken-migration"}]', 'the replaced data is kept');
    const all = restoreBackup(root, set.id, { now: new Date('2026-10-21T01:00:00Z'), includeAuth: true });
    assert.deepEqual(all.restored, ['orders.json', 'users.json', 'shop/customers.json']);
    assert.notEqual(readFileSync(path.join(root, 'cms', 'users.json'), 'utf8'), usersAfter, 'includeAuth restores them too');
    assert.deepEqual([...RESTORE_SKIPPED_BY_DEFAULT].sort(), ['admin.json', 'audit.json', 'shop/audit.json', 'shop/loginTokens.json', 'shop/sessions.json', 'sso-nonces.json', 'users.json']);
    assert.throws(() => restoreBackup(root, 'nope'), /No complete backup set/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a pinned set survives count and age pruning until its pin ends', () => {
  const root = tempDir();
  try {
    seedDataDir(root);
    const start = Date.parse('2026-10-01T00:00:00Z');
    const pinned = backupDataDir(root, 'pre-migrations', { now: new Date(start) });
    pinBackup(root, pinned.id, { reason: 'before migrations t-a', now: new Date(start) });
    for (let i = 1; i <= 14; i += 1) backupDataDir(root, `n${i}`, { now: new Date(start + i * HOUR) });
    let sets = listBackups(root);
    assert.ok(sets.some((s) => s.id === pinned.id), 'kept past 10 newer sets');
    assert.equal(sets.filter((s) => !s.pin).length, BACKUP_MAX_SETS, 'it does not count towards the 10');
    pruneBackups(root, { now: new Date(start + 60 * DAY) });
    sets = listBackups(root);
    assert.deepEqual(sets.map((s) => s.id), [pinned.id], 'kept past 30 days while pinned; the rest expired');
    assert.equal(sets[0].pin.reason, 'before migrations t-a');
    const released = releaseBackupPin(root, pinned.id, { now: new Date(start + 60 * DAY) });
    assert.equal(released.until, new Date(start + 90 * DAY).toISOString());
    pruneBackups(root, { now: new Date(start + 89 * DAY) });
    assert.equal(listBackups(root).length, 1, 'still held until the released pin ends');
    pruneBackups(root, { now: new Date(start + 91 * DAY) });
    assert.equal(listBackups(root).length, 0, 'then it expires by age');
    assert.equal(pinHolds(null), false);
    assert.equal(pinHolds({ until: 'garbage' }), true, 'an unreadable end keeps the set');
    assert.equal(releaseBackupPin(root, 'missing'), null);
    assert.throws(() => pinBackup(root, 'missing'), /No complete backup set/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('backups are an expiring personal-data store', () => {
  assert.equal(BACKUP_PERSONAL_DATA_STORE.id, 'backups');
  assert.deepEqual({ ...BACKUP_PERSONAL_DATA_STORE.retention, pinned: undefined }, { days: 30, maxSets: 10, action: 'expire', pinned: undefined });
  assert.match(BACKUP_PERSONAL_DATA_STORE.retention.pinned, /until the migration .* succeeds/);
  assert.equal(BACKUP_PERSONAL_DATA_STORE.export('a@example.com'), null);
  assert.deepEqual(BACKUP_PERSONAL_DATA_STORE.erase('a@example.com'), { action: 'expire', withinDays: 30 });
});
