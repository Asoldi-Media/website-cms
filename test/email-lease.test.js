// The email lease: one holder across processes, a fence that refuses a stale holder's writes, and
// two real CMS processes on one data folder ticking a simulated day with 50 due steps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_KEY, fakeHub, listen } from './_shop-harness.js';
import { emailMetaPath } from '../server/email/index.js';
import { emailIntentsPath, readIntents } from '../server/email/jobs.js';
import { emailKeyPath } from '../server/email/key.js';
import { StaleLeaseError, createEmailLease, emailFencePath } from '../server/email/lease.js';
import { hubTarget } from '../server/hub-credential.js';
import { cmsSecretsDir } from '../server/secret.js';

const T0 = Date.parse('2026-11-04T00:00:00Z');
const KEY = 'L'.repeat(43);
const CHILD = fileURLToPath(new URL('./_email-lease-child.js', import.meta.url));

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-email-lease-'));
}

test('the lease is exclusive, nests nowhere, and its fence refuses the writes of a holder that lost it', () => {
  const dataPath = tempDir();
  try {
    const a = createEmailLease({ dataPath, lock: { pid: 101, alive: () => true } });
    const b = createEmailLease({ dataPath, lock: { pid: 202, alive: () => true } });
    const first = a.acquire();
    assert.ok(first);
    assert.equal(first.fence, 1);
    assert.equal(a.acquire(), null, 'the same process cannot take it twice');
    assert.equal(b.acquire(), null, 'another process waits');
    assert.equal(a.fenced(first, () => 'written'), 'written');
    first.release();
    const second = b.acquire();
    assert.equal(second.fence, 2);
    second.release();

    // A holder that stalls past its lease: the next one takes over, and the stalled one can no longer write.
    const stalled = a.acquire();
    const c = createEmailLease({ dataPath, staleMs: -1, lock: { pid: 303, alive: () => true } });
    const next = c.acquire();
    assert.ok(next, 'a stale lease is taken over');
    assert.equal(next.fence, stalled.fence + 1);
    let wrote = false;
    assert.throws(() => a.fenced(stalled, () => { wrote = true; }), (error) => error instanceof StaleLeaseError && error.code === 'stale_lease');
    assert.equal(wrote, false, 'the stale write never ran');
    assert.equal(c.fenced(next, () => 'ok'), 'ok');
    assert.equal(JSON.parse(readFileSync(emailFencePath(dataPath), 'utf8')).fence, next.fence);
    next.release();
    assert.equal(a.unfenced(() => 'no lease needed'), 'no lease needed');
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

test('(e) two CMS processes on one data folder, each ticking every simulated minute for a day: 50 due steps, 0 duplicate sends, 0 lost updates', { timeout: 15 * 60_000 }, async () => {
  const hub = fakeHub();
  hub.state.email.key = KEY;
  hub.state.email.keyId = 'ek_1';
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const dataPath = tempDir();
  try {
    mkdirSync(cmsSecretsDir(dataPath), { recursive: true });
    writeFileSync(emailKeyPath(dataPath), JSON.stringify({ version: 1, hubOrigin: hubTarget(hubUrl).origin, committed: { keyId: 'ek_1', key: KEY, committedAt: new Date(T0).toISOString() }, previous: null, pending: null, lastRequestAt: '' }));
    const items = Array.from({ length: 50 }, (_, i) => ({
      id: `int_${String(i).padStart(2, '0')}`,
      kind: 'cart-recovery',
      email: `kunde${i}@example.com`,
      status: 'open',
      createdAt: new Date(T0).toISOString(),
      steps: [{ i: 0, dueAt: new Date(T0 + 30_000 + i * 28 * 60_000).toISOString(), result: 'pending', attempts: 0 }],
    }));
    mkdirSync(path.dirname(emailIntentsPath(dataPath)), { recursive: true });
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify({ version: 1, items }));

    const args = [dataPath, hubUrl, SITE_KEY, String(T0), String(24 * 60)];
    const [a, b] = await Promise.all([runChild(args), runChild(args)]);

    const sends = hub.state.email.sends;
    const perStep = new Map();
    for (const send of sends) perStep.set(`${send.ref}:${send.step}`, (perStep.get(`${send.ref}:${send.step}`) || 0) + 1);
    assert.equal(perStep.size, 50, 'every due step went out');
    assert.deepEqual([...perStep.values()].filter((n) => n > 1), [], '0 duplicate sends');
    assert.equal(sends.length, 50);
    assert.ok(sends.every((s) => s.kind === 'cart-recovery'));

    const rows = readIntents(dataPath).items;
    assert.equal(rows.length, 50, 'no row lost');
    assert.ok(rows.every((row) => row.status === 'done' && row.steps[0].result === 'sent' && row.steps[0].attempts === 1), 'every step marked sent once');
    assert.equal(new Set(rows.map((row) => row.steps[0].messageId)).size, 50);

    const meta = JSON.parse(readFileSync(emailMetaPath(dataPath), 'utf8'));
    assert.equal(meta.ticks, a.ran + b.ran, `0 lost updates of the tick counter (${a.ran} + ${b.ran})`);
    assert.equal(a.sent + b.sent, 50);
    assert.equal(a.ran + a.busy + Object.values(a.other).reduce((s, n) => s + n, 0), 24 * 60);
    assert.equal(b.ran + b.busy + Object.values(b.other).reduce((s, n) => s + n, 0), 24 * 60);
    assert.deepEqual({ ...a.other, ...b.other }, {}, 'no tick failed for another reason');
  } finally {
    await new Promise((r) => hubServer.close(r));
    rmSync(dataPath, { recursive: true, force: true });
  }
});
