/**
 * API keys: the secret is stored as a hash and shown once, a revoked key fails on the next
 * call, the per-key limit is 120 in a rolling minute, and a bad shape never throws.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { api, employee, withShop } from './_shop-harness.js';
import { API_ACCESS_CAP, API_ACCESS_TAIL_BYTES, createApiKeys } from '../server/integrations/api-keys.js';
import { createFileLock } from '../server/file-lock.js';
import { createAuthFailureLimiter } from '../server/api-v1.js';
import { createPiiHasher } from '../server/privacy/ip-hash.js';
import { cmsSecretsDir } from '../server/secret.js';
import { hashToken } from '../server/shop/index.js';

// POST /_test/tick is registered only when NODE_ENV is test.
process.env.NODE_ENV = 'test';

const DAY = 24 * 60 * 60 * 1000;

function secretOf(full, id) {
  return String(full || '').slice(`cmsk_${id}_`.length);
}

function bearer(key) {
  return { Authorization: `Bearer ${key}` };
}

async function enableKeys(base, admin) {
  const features = await api(base, admin, 'GET', '/features');
  assert.equal(features.status, 200, JSON.stringify(features.data));
  const turned = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'integrations.apiKeys': true } });
  assert.equal(turned.status, 200, JSON.stringify(turned.data));
  assert.equal(turned.data.effective['integrations.apiKeys'], true);
}

test('create returns the key once; the file keeps only the hash; revoke refuses the next call; the minute limit uses the injected clock', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-'));
  try {
    let now = 1_700_000_000_000;
    const keys = createApiKeys({ dataPath: root, clock: () => now });
    const created = await keys.create({ label: 'Desk', scopes: ['products:read', 'orders:read'] });
    assert.equal(created.ok, true);
    const secret = secretOf(created.key, created.record.id);
    assert.match(created.key, /^cmsk_[a-z0-9]{8}_[A-Za-z0-9_-]{32,80}$/);
    const listed = JSON.stringify(keys.list());
    assert.equal(listed.includes(secret), false);
    assert.equal(listed.includes(created.key), false);
    assert.equal(listed.includes('secretHash'), false);
    const raw = readFileSync(keys.path, 'utf8');
    assert.equal(raw.includes(secret), false);
    assert.equal(raw.includes(created.key), false);
    assert.match(raw, /"secretHash":\s*"[a-f0-9]{64}"/);
    assert.equal((await keys.authenticate(created.key)).id, created.record.id);
    assert.equal(await keys.revoke(created.record.id) && (await keys.authenticate(created.key)), null);

    const live = await keys.create({ label: 'Rate', scopes: ['products:read'] });
    for (let i = 0; i < 120; i += 1) assert.equal(keys.hit(live.record.id).limited, false, `hit ${i + 1}`);
    const blocked = keys.hit(live.record.id);
    assert.equal(blocked.limited, true);
    assert.equal(blocked.retryAfter, 60);
    now += 61_000;
    assert.equal(keys.hit(live.record.id).limited, false);

    now = Date.now() - 401 * DAY;
    const logged = keys.recordAccess({ keyId: live.record.id, count: 2, ip: '203.0.113.9' });
    assert.equal(logged.ipHash, createPiiHasher({ dataPath: root }).ipHash('203.0.113.9'));
    assert.match(logged.ipHash, /^h:[a-f0-9]{32}$/);
    const log = readFileSync(keys.accessPath, 'utf8');
    assert.equal(log.includes('203.0.113.9'), false);
    now = Date.now();
    assert.equal(keys.compactAccess(), 1);
    assert.equal(keys.readAccess().length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a hash of the wrong length and a key that is not cmsk_<id>_<secret> are refused without throwing', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-bad-'));
  try {
    const dir = path.join(root, 'cms', 'private', 'secrets');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'api-keys.json'), JSON.stringify({
      v: 1,
      keys: [{ id: 'abcd1234', label: 'Bad', scopes: ['products:read'], secretHash: 'ab', createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: null }],
    }));
    const keys = createApiKeys({ dataPath: root, clock: () => 1_000 });
    for (const token of ['nope', 'cmsk_short', 'cmsk_abcd1234_x', `cmsk_abcd1234_${'a'.repeat(32)}`, `cmsk_abcd1234_${'a'.repeat(200)}`]) {
      assert.equal(await keys.authenticate(token), null, token.slice(0, 24));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('while the feature is off the routes answer as a feature that is off', async () => {
  await withShop(async ({ base, admin }) => {
    const open = await fetch(`${base}/v1/products`);
    assert.equal(open.status, 404);
    assert.deepEqual(await open.json(), { code: 'feature_off', message: 'Not available' });
    const withBearer = await fetch(`${base}/v1/products`, { headers: { Authorization: `Bearer cmsk_abcd1234_${'a'.repeat(32)}` } });
    assert.equal(withBearer.status, 403);
    const lowerBearer = await fetch(`${base}/v1/products`, { headers: { Authorization: `bearer cmsk_abcd1234_${'a'.repeat(32)}` } });
    assert.equal(lowerBearer.status, 403);
    assert.equal((await withBearer.json()).code, 'feature_off');
    assert.equal((await api(base, admin, 'GET', '/admin/api-keys')).status, 403);
    const owned = await api(base, admin, 'GET', '/admin/api-keys');
    assert.equal(owned.data.code, 'feature_off');
    assert.equal(owned.data.key, 'integrations.apiKeys');
    assert.equal(owned.data.message, 'Denne funksjonen er ikke aktivert.');
  });
});

test('the owner list omits the secret, a query-string key is refused, a bad key is 401, and revoke applies on the next call', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const staff = await employee(base, admin);
    const staffDenied = await api(base, staff, 'POST', '/admin/api-keys', { label: 'Nope', scopes: ['products:read'] });
    assert.equal(staffDenied.status, 403);
    assert.equal(staffDenied.data.message, 'Forbidden');

    const created = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Desk', scopes: ['products:read'] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const token = created.data.key;
    const id = created.data.id;
    const secret = secretOf(token, id);
    assert.match(token, /^cmsk_[a-z0-9]{8}_[A-Za-z0-9_-]{32,80}$/);
    const listed = await api(base, admin, 'GET', '/admin/api-keys');
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(listed.data).includes(secret), false);
    assert.equal(JSON.stringify(listed.data).includes('secretHash'), false);
    const raw = readFileSync(path.join(cmsSecretsDir(root), 'api-keys.json'), 'utf8');
    assert.equal(raw.includes(secret), false);
    assert.equal(raw.includes(token), false);
    assert.match(raw, /"secretHash"/);

    const queried = await fetch(`${base}/v1/products?key=${encodeURIComponent(token)}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(queried.status, 401);
    const queriedBody = await queried.json();
    assert.equal(queriedBody.error.code, 'unauthorized');
    assert.equal(JSON.stringify(queriedBody).includes(secret), false);

    for (const bad of ['nope', 'cmsk_short', 'cmsk_abcd1234_x', `cmsk_abcd1234_${'a'.repeat(200)}`]) {
      const refused = await api(base, bearer(bad), 'GET', '/v1/products');
      assert.equal(refused.status, 401, bad);
      assert.equal(refused.data.error.code, 'unauthorized');
    }
    const ok = await api(base, bearer(token), 'GET', '/v1/products');
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const lower = await api(base, { Authorization: `bearer ${token}` }, 'GET', '/v1/products');
    assert.equal(lower.status, 200, JSON.stringify(lower.data));
    const upper = await api(base, { Authorization: `BEARER ${token}` }, 'GET', '/v1/products');
    assert.equal(upper.status, 200, JSON.stringify(upper.data));

    const revoked = await api(base, admin, 'DELETE', `/admin/api-keys/${id}`);
    assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
    assert.ok(revoked.data.revokedAt);
    assert.equal(JSON.stringify(revoked.data).includes(secret), false);
    const next = await api(base, bearer(token), 'GET', '/v1/products');
    assert.equal(next.status, 401);
    assert.equal(next.data.error.code, 'unauthorized');
    assert.equal(JSON.stringify(next.data).includes(secret), false);
  });
});

test('the 121st request in a minute is 429 with Retry-After, and the next request after the window succeeds', async () => {
  await withShop(async ({ base, admin }) => {
    await enableKeys(base, admin);
    const created = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Rate', scopes: ['products:read'] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const token = created.data.key;
    const secret = secretOf(token, created.data.id);
    const start = Date.parse('2026-08-01T12:00:00.000Z');
    const tick = await api(base, admin, 'POST', '/_test/tick', { now: new Date(start).toISOString() });
    assert.equal(tick.status, 200, JSON.stringify(tick.data));
    for (let i = 0; i < 120; i += 1) {
      const res = await api(base, bearer(token), 'GET', '/v1/products');
      assert.equal(res.status, 200, `request ${i + 1}: ${JSON.stringify(res.data)}`);
    }
    const blocked = await api(base, bearer(token), 'GET', '/v1/products');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.data.error.code, 'rate_limited');
    assert.equal(Number(blocked.headers.get('retry-after')), 60);
    assert.equal(JSON.stringify(blocked.data).includes(secret), false);
    const moved = await api(base, admin, 'POST', '/_test/tick', { now: new Date(start + 61_000).toISOString() });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    const again = await api(base, bearer(token), 'GET', '/v1/products');
    assert.equal(again.status, 200, JSON.stringify(again.data));
  });
});

test('lastUsedAt is written only when it is more than 5 minutes old, and a limited key does not write', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-used-'));
  try {
    let now = Date.parse('2026-08-01T12:00:00.000Z');
    const keys = createApiKeys({ dataPath: root, clock: () => now });
    const created = await keys.create({ label: 'Desk', scopes: ['products:read'] });
    await keys.authenticate(created.key);
    const stamped = readFileSync(keys.path, 'utf8');
    assert.match(stamped, /2026-08-01T12:00:00.000Z/);
    now += 1000;
    await keys.authenticate(created.key);
    assert.equal(readFileSync(keys.path, 'utf8'), stamped, 'a later call inside 5 minutes does not write');
    now = Date.parse('2026-08-01T12:00:00.000Z') + 5 * 60 * 1000;
    await keys.authenticate(created.key);
    assert.equal(readFileSync(keys.path, 'utf8'), stamped, 'exactly 5 minutes is not more than 5 minutes');
    now += 1;
    await keys.authenticate(created.key);
    assert.match(readFileSync(keys.path, 'utf8'), /2026-08-01T12:05:00.001Z/);

    const raw = JSON.parse(readFileSync(keys.path, 'utf8'));
    raw.keys[0].lastUsedAt = '2020-01-01T00:00:00.000Z';
    writeFileSync(keys.path, JSON.stringify(raw));
    const frozen = readFileSync(keys.path, 'utf8');
    const limitedStore = createApiKeys({ dataPath: root, clock: () => Date.parse('2026-08-01T12:00:00.000Z') });
    for (let i = 0; i < 120; i += 1)
      assert.equal(limitedStore.hit(created.record.id).limited, false);
    const limited = await limitedStore.authenticate(created.key);
    assert.equal(limited.limited, true);
    assert.ok(limited.retryAfter >= 1);
    assert.equal(readFileSync(keys.path, 'utf8'), frozen, 'a key over its limit does not write');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a damaged key file refuses every key and is not overwritten', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-badfile-'));
  try {
    const keys = createApiKeys({ dataPath: root, clock: () => 1_000 });
    mkdirSync(cmsSecretsDir(root), { recursive: true });
    const broken = '{broken';
    writeFileSync(keys.path, broken);
    await assert.rejects(() => keys.create({ label: 'Desk', scopes: ['products:read'] }), { code: 'corrupt' });
    await assert.rejects(() => keys.revoke('abcd1234'), { code: 'corrupt' });
    assert.throws(() => keys.list(), { code: 'corrupt' });
    await assert.rejects(() => keys.authenticate(`cmsk_abcd1234_${'a'.repeat(32)}`), { code: 'corrupt' });
    assert.equal(readFileSync(keys.path, 'utf8'), broken);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('files left in cms/private are moved into the secrets folder, and a later copy does not replace them', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-move-'));
  try {
    const legacyDir = path.join(root, 'cms', 'private');
    mkdirSync(legacyDir, { recursive: true });
    const legacyKeys = path.join(legacyDir, 'api-keys.json');
    const legacyLog = path.join(legacyDir, 'api-access-log.jsonl');
    const row = { id: 'abcd1234', label: 'Old', scopes: ['products:read'], secretHash: 'ab'.repeat(32), createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: null };
    writeFileSync(legacyKeys, JSON.stringify({ v: 1, keys: [row] }));
    writeFileSync(legacyLog, `${JSON.stringify({ keyId: 'abcd1234', at: '2026-01-01T00:00:00.000Z', count: 1, ipHash: 'h:abc' })}\n`);
    const keys = createApiKeys({ dataPath: root, clock: () => 1_000 });
    assert.equal(existsSync(legacyKeys), false);
    assert.equal(existsSync(legacyLog), false);
    assert.equal(keys.list()[0].id, 'abcd1234');
    assert.match(readFileSync(keys.accessPath, 'utf8'), /abcd1234/);
    assert.equal(keys.personalStore().path, 'cms/private/secrets/api-access-log.jsonl');
    const kept = readFileSync(keys.path, 'utf8');
    writeFileSync(legacyKeys, JSON.stringify({ v: 1, keys: [{ ...row, id: 'ffffffff' }] }));
    createApiKeys({ dataPath: root, clock: () => 1_000 });
    assert.equal(existsSync(legacyKeys), false);
    assert.equal(readFileSync(keys.path, 'utf8'), kept);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a revoke and a create win over another store that already read the key file', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-race-'));
  const now = Date.parse('2026-08-01T12:00:00.000Z');
  const keys = createApiKeys({ dataPath: root, clock: () => now });
  const created = await keys.create({ label: 'Desk', scopes: ['products:read'] });
  const sab = new SharedArrayBuffer(8);
  const flag = new Int32Array(sab);
  const worker = new Worker(`
    import { createRequire } from 'node:module';
    import { parentPort, workerData } from 'node:worker_threads';
    const require = createRequire(import.meta.url);
    const fs = require('node:fs');
    const orig = fs.readFileSync;
    const flag = new Int32Array(workerData.sab);
    let paused = false;
    fs.readFileSync = function (...args) {
      const out = orig.apply(fs, args);
      if (!paused && String(args[0]).endsWith('api-keys.json')) {
        paused = true;
        Atomics.store(flag, 0, 1);
        Atomics.notify(flag, 0);
        Atomics.wait(flag, 1, 0, 5000);
      }
      return out;
    };
    const { createApiKeys } = await import(workerData.moduleUrl);
    const store = createApiKeys({ dataPath: workerData.root, clock: () => workerData.now });
    try {
      const row = await store.authenticate(workerData.token);
      parentPort.postMessage({ id: row && row.id || null, limited: Boolean(row && row.limited) });
    } catch (error) {
      parentPort.postMessage({ error: String(error && error.message || error) });
    }
  `, {
    eval: true,
    workerData: {
      sab,
      root,
      now,
      token: created.key,
      moduleUrl: new URL('../server/integrations/api-keys.js', import.meta.url).href,
    },
  });
  const message = new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  try {
    if (Atomics.load(flag, 0) === 0) {
      const woke = Atomics.wait(flag, 0, 0, 5000);
      assert.notEqual(woke, 'timed-out');
    }
    const revoked = await keys.revoke(created.record.id);
    assert.ok(revoked.revokedAt);
    const extra = await keys.create({ label: 'Till', scopes: ['orders:read'] });
    assert.equal(extra.ok, true);
    Atomics.store(flag, 1, 1);
    Atomics.notify(flag, 1);
    const result = await Promise.race([
      message,
      new Promise((_, reject) => setTimeout(() => reject(new Error('race worker timed out')), 8000)),
    ]);
    assert.equal(result.error, undefined, result.error);
    assert.equal(result.id, null, 'the key stays revoked');
    const stored = JSON.parse(readFileSync(keys.path, 'utf8'));
    assert.ok(stored.keys.find((row) => row.id === created.record.id).revokedAt);
    assert.ok(stored.keys.some((row) => row.id === extra.record.id), 'the key created meanwhile is still there');
  } finally {
    await worker.terminate();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the access log read uses the tail, and compact keeps the 400-day rule and the row cap', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-log-'));
  try {
    const now = Date.parse('2026-08-01T12:00:00.000Z');
    const keys = createApiKeys({ dataPath: root, clock: () => now });
    mkdirSync(cmsSecretsDir(root), { recursive: true });
    const line = (keyId, at) => `${JSON.stringify({ keyId, at, count: 1, ipHash: 'h:abc', pad: 'x'.repeat(1000) })}\n`;
    const many = Array.from({ length: 80 }, (_, i) => line(`k${String(i).padStart(3, '0')}`, '2026-08-01T12:00:00.000Z')).join('');
    assert.ok(Buffer.byteLength(many) > API_ACCESS_TAIL_BYTES);
    writeFileSync(keys.accessPath, many);
    const tail = keys.readAccess({ limit: 500 });
    assert.ok(tail.length < 80, `tail length ${tail.length}`);
    assert.equal(tail.some((row) => row.keyId === 'k000'), false);
    assert.equal(tail[0].keyId, 'k079');

    const fresh = `${JSON.stringify({ keyId: 'new', at: '2026-08-01T12:00:00.000Z', count: 1, ipHash: 'h:abc' })}\n`;
    writeFileSync(keys.accessPath, fresh.repeat(API_ACCESS_CAP + 1));
    assert.equal(keys.compactAccess(now), 1);
    assert.equal(readFileSync(keys.accessPath, 'utf8').trim().split('\n').length, API_ACCESS_CAP);

    const oldAt = new Date(now - 401 * 24 * 60 * 60 * 1000).toISOString();
    const oldLine = `${JSON.stringify({ keyId: 'old', at: oldAt, count: 1, ipHash: 'h:abc' })}\n`;
    writeFileSync(keys.accessPath, fresh.repeat(API_ACCESS_CAP) + oldLine);
    keys.compactAccess(now);
    const kept = readFileSync(keys.accessPath, 'utf8');
    assert.equal(kept.includes('"keyId":"old"'), false);
    assert.equal(kept.trim().split('\n').length, API_ACCESS_CAP);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('failed authentications are limited per address, expire, and the map stays bounded', async () => {
  let now = 1_000;
  const limiter = createAuthFailureLimiter({ clock: () => now, limit: 2, windowMs: 1_000, maxKeys: 2 });
  const source = readFileSync(new URL('../server/api-v1.js', import.meta.url), 'utf8');
  assert.equal(source.includes('blocked('), false);
  assert.equal(limiter.note('a').limited, false);
  assert.equal(limiter.note('a').limited, false);
  now = 1_500;
  assert.equal(limiter.note('a').limited, true);
  assert.equal(limiter.note('a').limited, true);
  assert.equal(limiter.size, 1);
  now = 2_000;
  assert.equal(limiter.note('a').limited, false, 'a call at the limit records nothing, so the address is free once those hits expire');
  assert.equal(limiter.note('b').limited, false);
  assert.equal(limiter.note('c').limited, false);
  assert.equal(limiter.size, 2, 'the oldest address is dropped when the map is full');
  now += 1_001;
  assert.equal(limiter.note('b').limited, false);
  assert.equal(limiter.size, 1);

  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const created = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Desk', scopes: ['products:read'] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const token = created.data.key;
    const start = Date.parse('2026-08-01T12:00:00.000Z');
    assert.equal((await api(base, admin, 'POST', '/_test/tick', { now: new Date(start).toISOString() })).status, 200);
    const locked = { Authorization: 'Bearer nope', 'X-Forwarded-For': '203.0.113.10' };
    for (let i = 0; i < 30; i += 1) {
      const res = await api(base, locked, 'GET', '/v1/products');
      assert.equal(res.status, 401, `failure ${i + 1}`);
    }
    const file = path.join(cmsSecretsDir(root), 'api-keys.json');
    const opened = await api(base, { Authorization: `Bearer ${token}`, 'X-Forwarded-For': '203.0.113.10' }, 'GET', '/v1/products');
    assert.equal(opened.status, 200, JSON.stringify(opened.data));
    const afterOpen = readFileSync(file, 'utf8');
    const blocked = await api(base, { Authorization: 'Bearer nope', 'X-Forwarded-For': '203.0.113.10' }, 'GET', '/v1/products');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.data.error.code, 'rate_limited');
    assert.equal(blocked.data.error.message, 'Too many attempts.');
    assert.equal(Number(blocked.headers.get('retry-after')), 60);
    assert.equal(readFileSync(file, 'utf8'), afterOpen, 'a failing request from a locked address does not write');
    const other = await api(base, { Authorization: 'Bearer nope', 'X-Forwarded-For': '203.0.113.11' }, 'GET', '/v1/products');
    assert.equal(other.status, 401);
    const later = await api(base, admin, 'POST', '/_test/tick', { now: new Date(start + 61_000).toISOString() });
    assert.equal(later.status, 200, JSON.stringify(later.data));
    const again = await api(base, locked, 'GET', '/v1/products');
    assert.equal(again.status, 401);
  });
});

test('shop file routes never list or send the key file or the access log', async () => {
  await withShop(async ({ base, root, admin, cms }) => {
    // The first request wakes the scheduler, whose access log trim moves a legacy key file out of this folder. Let that tick finish before the legacy files are written.
    await cms.scheduler.tick();
    const dir = path.join(root, 'cms', 'private');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'api-keys.json'), 'marker-keys-file');
    writeFileSync(path.join(dir, 'api-keys.json.old'), 'marker-keys-old');
    writeFileSync(path.join(dir, 'api-access-log.jsonl'), 'marker-log-file');
    writeFileSync(path.join(dir, 'api-access-log.jsonl.old'), 'marker-log-old');
    writeFileSync(path.join(dir, 'manual.pdf'), '%PDF-1.4 test');
    const listed = await api(base, admin, 'GET', '/shop/admin/files');
    assert.equal(listed.status, 200, JSON.stringify(listed.data));
    const names = listed.data.map((row) => row.file);
    assert.equal(names.includes('api-keys.json'), false);
    assert.equal(names.includes('api-keys.json.old'), false);
    assert.equal(names.includes('api-access-log.jsonl'), false);
    assert.equal(names.includes('api-access-log.jsonl.old'), false);
    assert.equal(names.includes('manual.pdf'), true);
    const removed = await api(base, admin, 'DELETE', '/shop/admin/files/api-keys.json');
    assert.equal(removed.status, 404);
    assert.equal(readFileSync(path.join(dir, 'api-keys.json'), 'utf8'), 'marker-keys-file');
    const removedOld = await api(base, admin, 'DELETE', '/shop/admin/files/api-keys.json.old');
    assert.equal(removedOld.status, 404);
    assert.equal(readFileSync(path.join(dir, 'api-keys.json.old'), 'utf8'), 'marker-keys-old');

    const product = await api(base, admin, 'POST', '/products', {
      name: 'Bok',
      price: 99,
      productType: 'normal',
      kind: 'digital',
      digitalFiles: [
        { id: 'keys', name: 'x', file: 'api-keys.json' },
        { id: 'log', name: 'y', file: 'api-access-log.jsonl' },
        { id: 'ok', name: 'manual.pdf', file: 'manual.pdf' },
      ],
    });
    assert.equal(product.status, 201, JSON.stringify(product.data));
    const grants = ['keys', 'log', 'ok'].map((fileId) => ({
      id: fileId,
      tokenHash: hashToken(`tok-${fileId}`),
      productId: product.data.id,
      fileId,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      downloadsLeft: 3,
    }));
    mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'shop', 'downloads.json'), JSON.stringify(grants));
    for (const fileId of ['keys', 'log']) {
      const res = await fetch(`${base}/downloads/tok-${fileId}`);
      assert.equal(res.status, 404, fileId);
      const text = await res.text();
      assert.equal(text.includes('marker-keys-file'), false);
      assert.equal(text.includes('marker-log-file'), false);
    }
    const ok = await fetch(`${base}/downloads/tok-ok`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '%PDF-1.4 test');
  });
});

test('a damaged key file makes create and revoke answer 500 and does not replace the file', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const created = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Desk', scopes: ['products:read'] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const file = path.join(cmsSecretsDir(root), 'api-keys.json');
    const broken = '{broken';
    writeFileSync(file, broken);
    const again = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Till', scopes: ['orders:read'] });
    assert.equal(again.status, 500, JSON.stringify(again.data));
    const revoked = await api(base, admin, 'DELETE', `/admin/api-keys/${created.data.id}`);
    assert.equal(revoked.status, 500, JSON.stringify(revoked.data));
    const listed = await api(base, admin, 'GET', '/admin/api-keys');
    assert.equal(listed.status, 500, JSON.stringify(listed.data));
    const refused = await api(base, { Authorization: `Bearer ${created.data.key}` }, 'GET', '/v1/products');
    assert.equal(refused.status, 503, JSON.stringify(refused.data));
    assert.equal(refused.data.error.code, 'unavailable');
    assert.equal(Number(refused.headers.get('retry-after')), 2);
    assert.equal(readFileSync(file, 'utf8'), broken);
  });
});

test('calls inside 5 minutes of the last use do not take the key lock', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-lock-'));
  try {
    let now = Date.parse('2026-08-01T12:00:00.000Z');
    let takes = 0;
    const keys = createApiKeys({
      dataPath: root,
      clock: () => now,
      lockFactory(file, options) {
        const lock = createFileLock(file, options);
        const tryAcquire = lock.tryAcquire.bind(lock);
        lock.tryAcquire = () => {
          takes += 1;
          return tryAcquire();
        };
        return lock;
      },
    });
    const created = await keys.create({ label: 'Desk', scopes: ['products:read'] });
    takes = 0;
    assert.equal((await keys.authenticate(created.key)).id, created.record.id);
    assert.equal(takes, 1, 'the first use writes lastUsedAt and takes the lock');
    takes = 0;
    now += 1000;
    for (let i = 0; i < 5; i += 1)
      assert.equal((await keys.authenticate(created.key)).id, created.record.id);
    assert.equal(takes, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a lock timeout is 503 and is not counted as a failed key', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const created = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Desk', scopes: ['products:read'] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const ip = { 'X-Forwarded-For': '203.0.113.40' };
    for (let i = 0; i < 29; i += 1) {
      const res = await api(base, { Authorization: 'Bearer nope', ...ip }, 'GET', '/v1/products');
      assert.equal(res.status, 401, `failure ${i + 1}`);
    }
    const lockPath = path.join(cmsSecretsDir(root), 'api-keys.lock');
    writeFileSync(lockPath, JSON.stringify({ pid: 1, host: hostname(), token: 'held-by-other', at: new Date().toISOString() }));
    const file = path.join(cmsSecretsDir(root), 'api-keys.json');
    const before = readFileSync(file, 'utf8');
    const busy = await api(base, { Authorization: `Bearer ${created.data.key}`, ...ip }, 'GET', '/v1/products');
    assert.equal(busy.status, 503, JSON.stringify(busy.data));
    assert.equal(busy.data.error.code, 'unavailable');
    assert.equal(Number(busy.headers.get('retry-after')), 2);
    assert.equal(readFileSync(file, 'utf8'), before);
    unlinkSync(lockPath);
    const still = await api(base, { Authorization: 'Bearer nope', ...ip }, 'GET', '/v1/products');
    assert.equal(still.status, 401, 'a lock timeout is not counted toward the address lock');
  });
});

test('a damaged key file on a read is 503 and is not counted as a failed key', async () => {
  await withShop(async ({ base, root, admin }) => {
    await enableKeys(base, admin);
    const created = await api(base, admin, 'POST', '/admin/api-keys', { label: 'Desk', scopes: ['products:read'] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const ip = { 'X-Forwarded-For': '203.0.113.41' };
    for (let i = 0; i < 29; i += 1) {
      const res = await api(base, { Authorization: 'Bearer nope', ...ip }, 'GET', '/v1/products');
      assert.equal(res.status, 401, `failure ${i + 1}`);
    }
    const file = path.join(cmsSecretsDir(root), 'api-keys.json');
    const broken = '{broken';
    writeFileSync(file, broken);
    const shaped = `cmsk_abcd1234_${'a'.repeat(32)}`;
    const corrupt = await api(base, { Authorization: `Bearer ${shaped}`, ...ip }, 'GET', '/v1/products');
    assert.equal(corrupt.status, 503, JSON.stringify(corrupt.data));
    assert.equal(corrupt.data.error.code, 'unavailable');
    assert.equal(Number(corrupt.headers.get('retry-after')), 2);
    assert.equal(readFileSync(file, 'utf8'), broken);
    const still = await api(base, { Authorization: 'Bearer nope', ...ip }, 'GET', '/v1/products');
    assert.equal(still.status, 401, 'a damaged key file is not counted toward the address lock');
  });
});

test('an old kept-aside copy older than 30 days is removed and a younger one is kept', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-aside-age-'));
  try {
    const legacyDir = path.join(root, 'cms', 'private');
    const secretsDir = cmsSecretsDir(root);
    mkdirSync(secretsDir, { recursive: true });
    mkdirSync(legacyDir, { recursive: true });
    const liveKeys = '{"v":1,"keys":[{"id":"kept0001","label":"Till"}]}';
    const liveLog = '{"keyId":"kept0001","at":"2026-01-01T00:00:00.000Z","count":1,"ipHash":"h:notarealhash"}\n';
    writeFileSync(path.join(secretsDir, 'api-keys.json'), liveKeys);
    writeFileSync(path.join(secretsDir, 'api-access-log.jsonl'), liveLog);
    const secretsAside = path.join(secretsDir, 'api-keys.json.old');
    const decoy = path.join(legacyDir, 'notes.txt.old');
    writeFileSync(secretsAside, 'marker-secrets-aside-quill');
    writeFileSync(decoy, 'marker-decoy-quill');
    const staleKeys = path.join(legacyDir, 'api-keys.json.old');
    const freshLog = path.join(legacyDir, 'api-access-log.jsonl.old');
    writeFileSync(staleKeys, 'marker-stale-keys-quill');
    writeFileSync(freshLog, 'marker-fresh-log-quill');
    const staleAt = new Date(Date.now() - 31 * DAY);
    const freshAt = new Date(Date.now() - DAY);
    utimesSync(staleKeys, staleAt, staleAt);
    utimesSync(freshLog, freshAt, freshAt);
    utimesSync(secretsAside, staleAt, staleAt);
    utimesSync(decoy, staleAt, staleAt);
    createApiKeys({ dataPath: root, clock: () => 1_000 });
    assert.equal(existsSync(staleKeys), false);
    assert.equal(readFileSync(freshLog, 'utf8'), 'marker-fresh-log-quill');
    assert.equal(readFileSync(path.join(secretsDir, 'api-keys.json'), 'utf8'), liveKeys);
    assert.equal(readFileSync(path.join(secretsDir, 'api-access-log.jsonl'), 'utf8'), liveLog);
    assert.equal(readFileSync(secretsAside, 'utf8'), 'marker-secrets-aside-quill');
    assert.equal(readFileSync(decoy, 'utf8'), 'marker-decoy-quill');

    const freshKeys = path.join(legacyDir, 'api-keys.json.old');
    writeFileSync(freshKeys, 'marker-fresh-keys-quill');
    utimesSync(freshKeys, freshAt, freshAt);
    utimesSync(freshLog, staleAt, staleAt);
    createApiKeys({ dataPath: root, clock: () => 1_000 });
    assert.equal(readFileSync(freshKeys, 'utf8'), 'marker-fresh-keys-quill');
    assert.equal(existsSync(freshLog), false);
    assert.equal(readFileSync(path.join(secretsDir, 'api-keys.json'), 'utf8'), liveKeys);
    assert.equal(readFileSync(path.join(secretsDir, 'api-access-log.jsonl'), 'utf8'), liveLog);
    assert.equal(readFileSync(secretsAside, 'utf8'), 'marker-secrets-aside-quill');
    assert.equal(readFileSync(decoy, 'utf8'), 'marker-decoy-quill');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A secrets copy holding one placeholder key, and the legacy path of the same file. The key text is invented. */
function asideSetup(root) {
  const legacyDir = path.join(root, 'cms', 'private');
  const secretsDir = cmsSecretsDir(root);
  mkdirSync(secretsDir, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  const secret = 'test-key-0001-test-key-0001-test-key-0001';
  const hash = createHash('sha256').update(secret).digest('hex');
  const secretsKeys = JSON.stringify({ v: 1, keys: [{ id: 'testkey1', label: 'Till', scopes: ['products:read'], secretHash: hash, createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: null }] });
  const secretsFile = path.join(secretsDir, 'api-keys.json');
  writeFileSync(secretsFile, secretsKeys);
  return { legacy: path.join(legacyDir, 'api-keys.json'), secretsFile, secretsKeys, key: `cmsk_testkey1_${secret}` };
}

test('a legacy file last changed over 30 days ago is removed on the same pass that sets it aside', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-aside-stale-'));
  try {
    const { legacy, secretsFile, secretsKeys, key } = asideSetup(root);
    writeFileSync(legacy, 'marker-legacy-stale-0001');
    const staleAt = new Date(Date.now() - 31 * DAY);
    utimesSync(legacy, staleAt, staleAt);
    const keys = createApiKeys({ dataPath: root, clock: () => 1_000 });
    assert.equal(existsSync(legacy), false);
    assert.equal(existsSync(`${legacy}.old`), false);
    assert.equal(readFileSync(secretsFile, 'utf8'), secretsKeys);
    assert.equal((await keys.authenticate(key))?.id, 'testkey1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a recently changed legacy file stays as a kept-aside copy', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-aside-fresh-'));
  try {
    const { legacy, secretsFile, secretsKeys } = asideSetup(root);
    const legacyBytes = '{"v":1,"keys":[{"id":"oldkey01","label":"Old"}]}';
    writeFileSync(legacy, legacyBytes);
    const freshAt = new Date(Date.now() - 3 * DAY);
    utimesSync(legacy, freshAt, freshAt);
    createApiKeys({ dataPath: root, clock: () => 1_000 });
    assert.equal(existsSync(legacy), false);
    assert.equal(readFileSync(`${legacy}.old`, 'utf8'), legacyBytes);
    assert.ok(Math.abs(statSync(`${legacy}.old`).mtimeMs - freshAt.getTime()) < 1000, 'the rename keeps the modified time');
    assert.equal(readFileSync(secretsFile, 'utf8'), secretsKeys);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('when the secrets file already exists, the old copy is kept aside as .old', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-aside-'));
  try {
    const legacyDir = path.join(root, 'cms', 'private');
    mkdirSync(cmsSecretsDir(root), { recursive: true });
    mkdirSync(legacyDir, { recursive: true });
    const kept = JSON.stringify({ v: 1, keys: [{ id: 'newkey01', label: 'New' }] });
    const old = JSON.stringify({ v: 1, keys: [{ id: 'oldkey01', label: 'Old' }] });
    writeFileSync(path.join(cmsSecretsDir(root), 'api-keys.json'), kept);
    writeFileSync(path.join(legacyDir, 'api-keys.json'), old);
    createApiKeys({ dataPath: root, clock: () => 1_000 });
    assert.equal(readFileSync(path.join(cmsSecretsDir(root), 'api-keys.json'), 'utf8'), kept);
    assert.equal(existsSync(path.join(legacyDir, 'api-keys.json')), false);
    assert.equal(readFileSync(path.join(legacyDir, 'api-keys.json.old'), 'utf8'), old);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a key row without an id is kept on the next write', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-api-keys-row-'));
  try {
    mkdirSync(cmsSecretsDir(root), { recursive: true });
    const keys = createApiKeys({ dataPath: root, clock: () => 1_000 });
    const nameless = { label: 'Nameless', scopes: ['products:read'], secretHash: 'ab'.repeat(32) };
    const named = { id: 'abcd1234', label: 'Desk', scopes: ['products:read'], secretHash: 'cd'.repeat(32), createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, revokedAt: null };
    writeFileSync(keys.path, JSON.stringify({ v: 1, keys: [nameless, named] }));
    assert.equal(keys.list().some((row) => row.label === 'Nameless'), true);
    await keys.create({ label: 'Till', scopes: ['orders:read'] });
    const stored = JSON.parse(readFileSync(keys.path, 'utf8'));
    assert.equal(stored.keys.some((row) => row.label === 'Nameless' && !row.id), true);
    assert.equal(stored.keys.some((row) => row.id === 'abcd1234'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
