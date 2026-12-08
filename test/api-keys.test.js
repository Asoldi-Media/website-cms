/**
 * API keys: the secret is stored as a hash and shown once, a revoked key fails on the next
 * call, the per-key limit is 120 in a rolling minute, and a bad shape never throws.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, employee, withShop } from './_shop-harness.js';
import { createApiKeys } from '../server/integrations/api-keys.js';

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
    assert.match(logged.ipHash, /^[a-f0-9]{64}$/);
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
    const dir = path.join(root, 'cms', 'private');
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
    const raw = readFileSync(path.join(root, 'cms', 'private', 'api-keys.json'), 'utf8');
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
