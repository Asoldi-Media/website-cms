// The email key record is changed by one provisioning run at a time across every process that
// serves the site (server/email/key.js): a run that cannot get the key lock changes and sends
// nothing, two processes that press "Koble til e-post på nytt" at once end with the key the hub
// holds, and two real CMS processes on one data folder lose no key and no request count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_KEY, fakeHub, listen } from './_shop-harness.js';
import { createEmailKey, emailKeyLockPath, emailKeyPath } from '../server/email/key.js';
import { createFileLock } from '../server/file-lock.js';
import { hubTarget } from '../server/hub-credential.js';
import { cmsSecretsDir } from '../server/secret.js';

const T0 = Date.parse('2026-11-04T09:00:00Z');
const HUB = 'https://hub.example.com';
const KEY = 'K'.repeat(43);
const CHILD = fileURLToPath(new URL('./_email-key-child.js', import.meta.url));
const quiet = { log() {}, warn() {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-email-key-'));
}

function writeKey(dataPath, hubUrl = HUB) {
  mkdirSync(cmsSecretsDir(dataPath), { recursive: true });
  writeFileSync(emailKeyPath(dataPath), JSON.stringify({ version: 1, hubOrigin: hubTarget(hubUrl).origin, committed: { keyId: 'ek_1', key: KEY, committedAt: new Date(T0).toISOString() }, previous: null, pending: null, lastRequestAt: '' }));
}

function readKeyFile(dataPath) {
  return JSON.parse(readFileSync(emailKeyPath(dataPath), 'utf8'));
}

/**
 * The hub's provisioning in memory, like the real one: a request hands out the pending key or
 * issues one (ek_<n+1>); a confirm commits the pending key, answers ok for the current key and 401
 * for anything else. fetchFor(delays) is one process's fetch: delays[i] ms pass between the hub's
 * decision on that process's call i and the answer reaching it.
 */
function memoryHub() {
  const hub = { seq: 1, key: KEY, keyId: 'ek_1', pendingKey: '', pendingKeyId: '', requests: 0 };
  function decide(pathname, init) {
    if (pathname === '/api/hub/email/provision-request') {
      hub.requests += 1;
      if (!hub.pendingKey) {
        hub.seq += 1;
        hub.pendingKey = randomBytes(32).toString('base64url');
        hub.pendingKeyId = `ek_${hub.seq}`;
      }
      return [200, { ok: true, keyId: hub.pendingKeyId, emailKey: hub.pendingKey }];
    }
    if (pathname === '/api/hub/email/provision/confirm') {
      const given = init?.headers?.['x-email-key'] || '';
      if (given && given === hub.pendingKey) {
        hub.key = hub.pendingKey;
        hub.keyId = hub.pendingKeyId;
        hub.pendingKey = '';
        return [200, { ok: true, keyId: hub.keyId }];
      }
      if (given && given === hub.key) return [200, { ok: true, keyId: hub.keyId }];
      return [401, { ok: false }];
    }
    return [404, {}];
  }
  hub.fetchFor = (delays = []) => {
    let call = 0;
    return async (url, init) => {
      const [status, body] = decide(new URL(url).pathname, init);
      const ms = delays[call] || 0;
      call += 1;
      if (ms) await sleep(ms);
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    };
  };
  return hub;
}

test('a run that cannot get the key lock changes and sends nothing: an automatic run answers busy at once, the owner after waiting', async () => {
  const dataPath = tempDir();
  const requests = [];
  const hubFetch = async (url) => {
    requests.push(new URL(url).pathname);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const key = createEmailKey({ dataPath, hubUrl: HUB, siteKey: SITE_KEY, hubFetch, clock: () => T0, log: quiet, runWaitMs: 300 });
    // Another process of the site holds the lock.
    const holder = createFileLock(emailKeyLockPath(dataPath));
    assert.equal(holder.tryAcquire(), true);
    let started = Date.now();
    assert.equal((await key.provision()).code, 'busy');
    assert.ok(Date.now() - started < 250, 'an automatic run does not wait');
    started = Date.now();
    assert.equal((await key.provision({ source: 'owner' })).code, 'busy');
    assert.ok(Date.now() - started >= 280, 'the owner waits for the other run first');
    assert.deepEqual(requests, [], 'no request went out');
    assert.equal(existsSync(emailKeyPath(dataPath)), false, 'nothing was written');
    holder.release();
    assert.equal((await key.provision({ source: 'owner' })).code, 'no-key');
    assert.deepEqual(requests, ['/api/hub/email/provision-request']);
    assert.equal(readKeyFile(dataPath).requests.total, 1);
    assert.equal(existsSync(emailKeyLockPath(dataPath)), false, 'the run gave the lock back');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('two processes press "Koble til e-post på nytt" at once: their runs never overlap, so the CMS ends with the key the hub holds', async () => {
  const dataPath = tempDir();
  try {
    writeKey(dataPath);
    const hub = memoryHub();
    // B's request is answered late; A's second confirm is answered late, after the hub committed.
    const b = createEmailKey({ dataPath, hubUrl: HUB, siteKey: SITE_KEY, hubFetch: hub.fetchFor([150, 0]), clock: () => T0, log: quiet, lock: { pid: 202, alive: () => true } });
    const a = createEmailKey({ dataPath, hubUrl: HUB, siteKey: SITE_KEY, hubFetch: hub.fetchFor([0, 0, 0, 200]), clock: () => T0, log: quiet, lock: { pid: 101, alive: () => true } });
    const fromB = b.provision({ source: 'owner' });
    await sleep(10);
    const fromA = (async () => [await a.provision({ source: 'owner' }), await a.provision({ source: 'owner' })])();
    const [resultB, resultsA] = await Promise.all([fromB, fromA]);
    assert.equal(resultB.code, 'committed', JSON.stringify(resultB));
    assert.deepEqual(resultsA.map((r) => r.code), ['committed', 'committed']);
    const record = readKeyFile(dataPath);
    assert.equal(record.committed.keyId, hub.keyId, 'the CMS holds the key id the hub holds');
    assert.equal(record.committed.key, hub.key, 'and the same key');
    assert.equal(record.pending, null);
    assert.equal(hub.pendingKey, '', 'every key the hub issued was confirmed');
    assert.equal(record.requests.total, hub.requests, 'each answered request counted once');
    assert.equal(hub.requests, 3, 'one request per run');
    assert.equal(existsSync(emailKeyLockPath(dataPath)), false);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

function runChild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`child exited ${code}: ${err.slice(0, 2000)}`))));
  });
}

test('two real CMS processes on one data folder, each pressing reconnect 8 times: every run confirms, no key and no request count is lost', { timeout: 120_000 }, async () => {
  const hub = fakeHub();
  const email = hub.state.email;
  email.key = KEY;
  email.keyId = 'ek_1';
  email.seq = 1;
  email.dailyLimit = 1000;
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const dataPath = tempDir();
  try {
    writeKey(dataPath, hubUrl);
    const args = [dataPath, hubUrl, SITE_KEY, String(T0), '8'];
    const [first, second] = await Promise.all([runChild(args), runChild(args)]);
    assert.deepEqual(first.codes, { committed: 8 }, JSON.stringify(first));
    assert.deepEqual(second.codes, { committed: 8 }, JSON.stringify(second));
    const record = readKeyFile(dataPath);
    assert.equal(record.committed.key, email.key, 'the CMS holds the key the hub holds');
    assert.equal(record.committed.keyId, email.keyId);
    assert.equal(record.pending, null);
    assert.equal(email.pendingKey, '');
    assert.equal(email.provisionRequests, 16, 'one request per run');
    assert.equal(record.requests.total, 16, 'every request counted once');
    assert.equal(existsSync(emailKeyLockPath(dataPath)), false);
  } finally {
    await new Promise((r) => hubServer.close(r));
    rmSync(dataPath, { recursive: true, force: true });
  }
});
