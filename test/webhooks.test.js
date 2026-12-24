import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEventBus, eventCursorsPath } from '../server/events.js';
import { resolveFeatures } from '../server/features.js';
import {
  WEBHOOK_LOG_MAX,
  WEBHOOK_RETRY_DELAYS_MS,
  WEBHOOK_STALE_MS,
  WEBHOOK_TICK_BUDGET_MS,
  WEBHOOK_TICK_LIMIT,
  configureWebhooks,
  createWebhook,
  deliveryLogPath,
  getWebhook,
  listDeliveries,
  listWebhooks,
  redeliverWebhook,
  rotateWebhookSecret,
  runWebhookMaintenance,
  setWebhookTransport,
  updateWebhook,
  webhookMaintenanceDue,
  webhooksPath,
} from '../server/integrations/webhooks.js';
import { tempPathFor } from '../server/atomic-write.js';
import { createPrivacyRegistry } from '../server/privacy/registry.js';
import { cmsSecretsDir } from '../server/secret.js';
import { createScheduler, schedulerLockPath } from '../server/scheduler.js';
import { hashToken } from '../server/shop/index.js';
import { api, withShop } from './_shop-harness.js';

const PUBLIC = '93.184.216.34';
const quiet = { warn() {}, log() {}, error() {} };

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'cms-hooks-'));
}

function clockAt(iso = '2026-06-01T00:00:00.000Z') {
  return { t: Date.parse(iso) };
}

function start(root, { clock, request, resolve, scheduler, featureOn = () => true, log = quiet } = {}) {
  configureWebhooks({
    dataPath: root,
    featureOn,
    clock: () => clock.t,
    resolve: resolve || (async () => PUBLIC),
    request,
    scheduler,
  });
  return createEventBus({ dataPath: root, clock: () => clock.t, log, autoDispatch: false });
}

function logText(root) {
  try {
    return readFileSync(deliveryLogPath(root), 'utf8');
  }
  catch {
    return '';
  }
}

async function verificationFromDocs() {
  const doc = readFileSync(new URL('../docs/webhooks.md', import.meta.url), 'utf8');
  const block = /```js\n([\s\S]*?)```/.exec(doc);
  assert.ok(block, 'docs/webhooks.md includes the verification snippet');
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-verify-'));
  const file = path.join(dir, 'verify.mjs');
  writeFileSync(file, block[1]);
  try {
    const mod = await import(pathToFileURL(file).href);
    assert.equal(typeof mod.verifyCmsSignature, 'function');
    return mod.verifyCmsSignature;
  }
  finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an order.paid delivery verifies with the documented signature', async () => {
  const verify = await verificationFromDocs();
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  try {
    const bus = start(root, {
      clock,
      request: async (options) => {
        seen.push(options);
        return { status: 200, body: 'ok' };
      },
    });
    const created = await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    assert.equal(created.status, 201);
    const secret = created.body.secret;
    assert.match(secret, /^[0-9a-f]{64}$/);
    const evt = bus.emit('order.paid', { orderId: 'ord_1', number: '1001', totalMinor: 2500, currency: 'NOK', test: true });
    await bus.dispatch();
    assert.equal(seen.length, 1);
    const call = seen[0];
    assert.equal(call.ip, PUBLIC);
    assert.equal(call.headers['X-Cms-Event'], 'order.paid');
    assert.match(call.headers['X-Cms-Delivery'], /^dlv_[0-9a-f]+$/);
    assert.match(call.headers['X-Cms-Signature'], /^t=\d+,v1=[0-9a-f]{64}$/);
    const body = JSON.parse(call.body);
    assert.equal(body.id, evt.id);
    assert.equal(body.type, 'order.paid');
    assert.equal(body.data.orderId, 'ord_1');
    assert.equal(verify(secret, call.headers['X-Cms-Signature'], call.body), true);
    assert.equal(verify(secret, call.headers['X-Cms-Signature'], `${call.body} `), false);
    assert.equal(verify('0'.repeat(64), call.headers['X-Cms-Signature'], call.body), false);
    assert.equal(listDeliveries(root)[0].status, 'succeeded');
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a 500 is retried at the five offsets and then failed', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  const scheduler = createScheduler({ dataPath: root, clock: () => clock.t, log: quiet });
  try {
    const bus = start(root, {
      clock,
      scheduler,
      request: async () => {
        seen.push(clock.t);
        return { status: 500, body: 'no' };
      },
    });
    assert.equal((await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] })).status, 201);
    bus.emit('order.paid', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(seen.length, 1);
    for (const delay of WEBHOOK_RETRY_DELAYS_MS) {
      const before = seen.length;
      clock.t += delay - 1;
      await scheduler.tick();
      assert.equal(seen.length, before, `not early by ${delay}ms`);
      clock.t += 1;
      await scheduler.tick();
      assert.equal(seen.length, before + 1, `due after ${delay}ms`);
    }
    assert.equal(seen.length, 1 + WEBHOOK_RETRY_DELAYS_MS.length);
    const latest = listDeliveries(root)[0];
    assert.equal(latest.attempt, 6);
    assert.equal(latest.status, 'failed');
    assert.equal(latest.statusCode, 500);
    clock.t += WEBHOOK_RETRY_DELAYS_MS.at(-1);
    await scheduler.tick();
    assert.equal(seen.length, 6);
  }
  finally {
    scheduler.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a redirect is not followed and is stored as a failed delivery', async () => {
  const root = tempData();
  const clock = clockAt();
  let calls = 0;
  try {
    const bus = start(root, {
      clock,
      request: async () => {
        calls += 1;
        return { status: 302, body: 'go', headers: { location: 'http://127.0.0.1/' } };
      },
    });
    const created = await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(calls, 1);
    const row = listDeliveries(root)[0];
    assert.equal(row.status, 'failed');
    assert.equal(row.statusCode, 302);
    assert.equal(row.errorCode, 'redirect');
    const again = await redeliverWebhook(root, row.id);
    assert.equal(again.status, 200);
    assert.notEqual(again.body.delivery.id, row.id);
    assert.equal(calls, 2);
    assert.equal(created.body.secret.length, 64);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the secret stays out of list, get and the delivery log, and emails leave the snippet', async () => {
  const root = tempData();
  const clock = clockAt();
  const lines = [];
  const log = { warn: (message) => lines.push(String(message)), log: (message) => lines.push(String(message)), error: (message) => lines.push(String(message)) };
  try {
    const bus = start(root, {
      clock,
      log,
      request: async () => ({ status: 200, body: 'see buyer@example.invalid and the secret follows' }),
    });
    const created = await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    const secret = created.body.secret;
    const id = created.body.webhook.id;
    // The response body includes the secret so a leak into the snippet would show up.
    sitesRequest(root, async () => ({ status: 200, body: `hello ${secret} buyer@example.invalid Bearer ${secret}` }));
    bus.emit('order.paid', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(JSON.stringify(listWebhooks(root)).includes(secret), false);
    assert.equal(JSON.stringify(getWebhook(root, id)).includes(secret), false);
    const patched = await updateWebhook(root, id, { enabled: true });
    assert.equal(JSON.stringify(patched.body).includes(secret), false);
    const rotated = await rotateWebhookSecret(root, id);
    assert.notEqual(rotated.body.secret, secret);
    assert.equal(JSON.stringify(listWebhooks(root)).includes(rotated.body.secret), false);
    const file = logText(root);
    const snippet = listDeliveries(root)[0].snippet;
    assert.equal(file.includes(secret), false);
    assert.equal(file.includes(rotated.body.secret), false);
    assert.equal(file.includes('buyer@example.invalid'), false);
    assert.equal(snippet.includes(secret), false);
    assert.equal(snippet.includes('buyer@example.invalid'), false);
    assert.match(snippet, /\[redacted\]/);
    assert.equal(lines.some((line) => line.includes(secret) || line.includes(rotated.body.secret)), false);
    clock.t += 31 * 24 * 60 * 60 * 1000;
    await runWebhookMaintenance(root);
    assert.equal(listDeliveries(root).length, 0);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function sitesRequest(root, request) {
  setWebhookTransport(root, { request });
}

test('one bus event delivered twice produces one delivery per webhook', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  try {
    const bus = start(root, {
      clock,
      request: async (options) => {
        seen.push(options.headers['X-Cms-Delivery']);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/one', events: ['order.paid'] });
    await createWebhook(root, { url: 'https://hooks.example.invalid/two', events: ['order.paid'] });
    bus.emit('order.created', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(seen.length, 0);
    bus.emit('order.paid', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(seen.length, 2);
    const cursors = JSON.parse(readFileSync(eventCursorsPath(root), 'utf8'));
    cursors.subscribers.webhooks.cursor = null;
    writeFileSync(eventCursorsPath(root), JSON.stringify(cursors));
    const second = createEventBus({ dataPath: root, clock: () => clock.t, log: quiet, autoDispatch: false });
    await second.dispatch();
    assert.equal(seen.length, 2);
    assert.equal(new Set(listDeliveries(root).map((row) => row.id)).size, 2);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('create rejects an unknown event type and an http address', async () => {
  const root = tempData();
  const clock = clockAt();
  let lookups = 0;
  try {
    start(root, { clock, request: async () => ({ status: 200, body: '' }), resolve: async () => { lookups += 1; return PUBLIC; } });
    const http = await createWebhook(root, { url: 'http://hooks.example.invalid/hook', events: ['order.paid'] });
    assert.equal(http.status, 400);
    assert.equal(http.body.code, 'https_only');
    const unknown = await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['not.a.type'] });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.code, 'unknown_event');
    const local = await createWebhook(root, { url: 'https://127.0.0.1/hook', events: ['order.paid'] });
    assert.equal(local.status, 400);
    assert.equal(local.body.code, 'blocked_address');
    assert.equal(lookups, 1);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function siteConfig({ services, enforcement }) {
  const resolved = resolveFeatures({ services, tierId: 'tier-1-standard', spec: {} });
  const tree = {
    v: 1,
    registryVersion: '2.3.0',
    rev: 3,
    services: resolved.services,
    entitled: [...resolved.entitled],
    defaults: {},
    values: resolved.values,
    locks: [],
  };
  tree.plan = 'tier-1-standard';
  return {
    name: 'Example',
    features: { users: true, ecommerce: true, blog: false, analytics: false },
    ecommerceCatalogType: 'normal',
    featureTree: tree,
    featureEnforcement: enforcement,
  };
}

test('with the feature off the routes answer like other switched-off features', async () => {
  await withShop(async ({ base, root, admin }) => {
    assert.equal((await fetch(`${base}/config`)).status, 200);
    const blocked = await api(base, admin, 'GET', '/admin/webhooks');
    assert.equal(blocked.status, 403);
    assert.deepEqual([blocked.data.code, blocked.data.key], ['feature_off', 'integrations.webhooks']);
    const meta = await api(base, admin, 'GET', '/admin/settings/integrations/meta');
    assert.equal(meta.status, 403);
    assert.equal(meta.data.code, 'feature_off');
    const features = await api(base, admin, 'GET', '/features');
    const turned = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'integrations.webhooks': true } });
    assert.equal(turned.status, 200, JSON.stringify(turned.data));
    setWebhookTransport(root, {
      resolve: async () => PUBLIC,
      request: async () => ({ status: 200, body: 'ok' }),
    });
    const created = await api(base, admin, 'POST', '/admin/webhooks', { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.match(created.data.secret, /^[0-9a-f]{64}$/);
    const listed = await api(base, admin, 'GET', '/admin/webhooks');
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(listed.data.webhooks).includes(created.data.secret), false);
    const http = await api(base, admin, 'POST', '/admin/webhooks', { url: 'http://hooks.example.invalid/hook', events: ['order.paid'] });
    assert.equal(http.status, 400);
    assert.equal(http.data.code, 'https_only');
    const unknown = await api(base, admin, 'POST', '/admin/webhooks', { url: 'https://hooks.example.invalid/hook', events: ['no.such'] });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.data.code, 'unknown_event');
  }, { siteConfig: siteConfig({ services: ['site', 'ecom'], enforcement: 'on' }) });
});

test('an old webhooks file is moved into the secrets folder once', () => {
  const root = tempData();
  const legacyDir = path.join(root, 'cms', 'private');
  try {
    mkdirSync(legacyDir, { recursive: true });
    const secret = 'ab'.repeat(32);
    writeFileSync(path.join(legacyDir, 'webhooks.json'), JSON.stringify({
      v: 1,
      webhooks: [{ id: 'wh_old', url: 'https://hooks.example.invalid/hook', events: ['order.paid'], enabled: false, createdAt: '2026-06-01T00:00:00.000Z', secret }],
    }));
    writeFileSync(path.join(legacyDir, 'webhook-deliveries.jsonl'), `${JSON.stringify({ id: 'dlv_old', webhookId: 'wh_old', eventId: 'evt_1', eventType: 'order.paid', attempt: 1, status: 'succeeded', at: '2026-06-01T00:00:00.000Z' })}\n`);
    configureWebhooks({ dataPath: root, featureOn: () => false });
    assert.equal(existsSync(path.join(legacyDir, 'webhooks.json')), false);
    assert.equal(existsSync(path.join(legacyDir, 'webhook-deliveries.jsonl')), false);
    assert.equal(existsSync(webhooksPath(root)), true);
    assert.equal(readFileSync(deliveryLogPath(root), 'utf8').includes('dlv_old'), true);
    assert.equal(listWebhooks(root)[0].id, 'wh_old');
    writeFileSync(path.join(legacyDir, 'webhooks.json'), JSON.stringify({
      v: 1,
      webhooks: [{ id: 'wh_should_not_win', url: 'https://hooks.example.invalid/other', events: ['order.paid'], enabled: false, createdAt: '2026-06-01T00:00:00.000Z', secret }],
    }));
    configureWebhooks({ dataPath: root, featureOn: () => false });
    assert.equal(existsSync(path.join(legacyDir, 'webhooks.json')), false);
    assert.equal(listWebhooks(root).some((row) => row.id === 'wh_old'), true);
    assert.equal(listWebhooks(root).some((row) => row.id === 'wh_should_not_win'), false);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shop file routes cannot list or download the webhook store', async () => {
  const secret = 'whsec-do-not-serve';
  await withShop(async ({ base, root, admin }) => {
    assert.equal(existsSync(path.join(root, 'cms', 'private', 'webhooks.json')), false);
    assert.equal(existsSync(path.join(root, 'cms', 'private', 'webhook-deliveries.jsonl')), false);
    assert.equal(readFileSync(webhooksPath(root), 'utf8').includes(secret), true);
    const listed = await api(base, admin, 'GET', '/shop/admin/files');
    assert.equal(listed.status, 200, JSON.stringify(listed.data));
    const names = listed.data.map((file) => file.file);
    assert.equal(names.includes('webhooks.json'), false);
    assert.equal(names.includes('webhook-deliveries.jsonl'), false);
    const product = await api(base, admin, 'POST', '/products', {
      name: 'Guide',
      price: 10,
      productType: 'normal',
      kind: 'digital',
      digitalFiles: [
        { id: 'hooks', name: 'webhooks.json', file: 'webhooks.json' },
        { id: 'log', name: 'webhook-deliveries.jsonl', file: 'webhook-deliveries.jsonl' },
      ],
    });
    assert.equal(product.status, 201, JSON.stringify(product.data));
    const grants = ['hooks', 'log'].map((fileId) => ({
      id: fileId,
      tokenHash: hashToken(`tok-${fileId}`),
      productId: product.data.id,
      fileId,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      downloadsLeft: 2,
    }));
    mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'shop', 'downloads.json'), JSON.stringify(grants));
    for (const fileId of ['hooks', 'log']) {
      const res = await fetch(`${base}/downloads/tok-${fileId}`);
      const text = await res.text();
      assert.equal(res.status, 404, fileId);
      assert.equal(text.includes(secret), false, fileId);
    }
  }, {
    seed(root) {
      const dir = path.join(root, 'cms', 'private');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'webhooks.json'), JSON.stringify({
        v: 1,
        webhooks: [{ id: 'wh_secret', url: 'https://hooks.example.invalid/hook', events: ['order.paid'], enabled: false, createdAt: '2026-06-01T00:00:00.000Z', secret }],
      }));
      writeFileSync(path.join(dir, 'webhook-deliveries.jsonl'), `${JSON.stringify({ id: 'dlv_secret', webhookId: 'wh_secret', eventId: 'evt_1', status: 'succeeded', at: '2026-06-01T00:00:00.000Z', event: { data: { email: 'buyer@example.invalid' } } })}\n`);
    },
  });
});

test('one tick sends at most the attempt cap or the time budget, and refreshes the scheduler lock', async () => {
  const root = tempData();
  const clock = clockAt();
  let calls = 0;
  let record = false;
  const ats = [];
  const scheduler = createScheduler({ dataPath: root, clock: () => clock.t, log: quiet });
  try {
    const bus = start(root, {
      clock,
      scheduler,
      request: async () => {
        calls += 1;
        if (record) {
          ats.push(JSON.parse(readFileSync(schedulerLockPath(root), 'utf8')).at);
          clock.t += 1000;
        }
        return { status: 500, body: 'no' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    for (let i = 0; i < WEBHOOK_TICK_LIMIT + 5; i += 1) bus.emit('order.paid', { orderId: `ord_${i}`, number: String(1000 + i) });
    await bus.dispatch();
    assert.equal(calls, WEBHOOK_TICK_LIMIT + 5);
    clock.t += WEBHOOK_RETRY_DELAYS_MS[0];
    record = true;
    await scheduler.tick();
    assert.equal(calls, (WEBHOOK_TICK_LIMIT + 5) + WEBHOOK_TICK_LIMIT);
    assert.ok(ats.length >= 2);
    assert.notEqual(ats[0], ats[1]);
    const still = listDeliveries(root).filter((row) => row.status === 'retrying' && row.attempt === 1);
    assert.equal(still.length, 5);
  }
  finally {
    scheduler.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a tick stops when the time budget is spent and leaves the rest due', async () => {
  const root = tempData();
  const clock = clockAt();
  let jump = false;
  let calls = 0;
  try {
    const bus = start(root, {
      clock,
      request: async () => {
        calls += 1;
        if (jump) clock.t += WEBHOOK_TICK_BUDGET_MS / 2;
        return { status: 500, body: 'no' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    for (let i = 0; i < 3; i += 1) bus.emit('order.paid', { orderId: `ord_${i}`, number: String(i) });
    await bus.dispatch();
    assert.equal(calls, 3);
    jump = true;
    clock.t += WEBHOOK_RETRY_DELAYS_MS[0];
    await runWebhookMaintenance(root);
    assert.equal(calls, 5);
    assert.equal(listDeliveries(root).filter((row) => row.attempt === 1 && row.status === 'retrying').length, 1);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('turning a webhook back on does not send retrying rows older than 24 hours', async () => {
  const root = tempData();
  const clock = clockAt();
  let calls = 0;
  const scheduler = createScheduler({ dataPath: root, clock: () => clock.t, log: quiet });
  try {
    const bus = start(root, {
      clock,
      scheduler,
      request: async () => {
        calls += 1;
        return { status: 500, body: 'no' };
      },
    });
    const created = await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(calls, 1);
    await updateWebhook(root, created.body.webhook.id, { enabled: false });
    clock.t += WEBHOOK_STALE_MS + 60_000;
    await updateWebhook(root, created.body.webhook.id, { enabled: true });
    await scheduler.tick();
    assert.equal(calls, 1);
    const row = listDeliveries(root)[0];
    assert.equal(row.status, 'failed');
    assert.equal(row.errorCode, 'stale');
  }
  finally {
    scheduler.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('later attempts store a body hash, and erase blanks the address while export includes it', async () => {
  const root = tempData();
  const clock = clockAt();
  const email = 'buyer@example.invalid';
  try {
    const bus = start(root, {
      clock,
      request: async () => ({ status: 200, body: 'ok' }),
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['customer.created'] });
    const evt = bus.emit('customer.created', { customerId: 'cus_1', email });
    await bus.dispatch();
    const lines = logText(root).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].event.data.email, email);
    assert.equal(lines[1].event, undefined);
    assert.equal(JSON.stringify(lines[1]).includes(email), false);
    const raw = JSON.stringify({ id: evt.id, type: evt.type, at: evt.at, data: evt.data });
    assert.equal(lines[1].bodyHash, createHash('sha256').update(raw).digest('hex'));
    const privacy = createPrivacyRegistry({ dataPath: root, clock: () => clock.t, log: quiet });
    const exported = await privacy.exportFor(email);
    assert.equal(JSON.stringify(exported.stores['webhook-deliveries']).includes(email), true);
    const erased = await privacy.erase(email);
    assert.equal(erased.results['webhook-deliveries'].changed, 1);
    const text = logText(root);
    assert.equal(text.includes(email), false);
    assert.equal(text.includes('cus_1'), true);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the due check does not re-read a replaced log, and a repeat does not send again', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  try {
    const bus = start(root, {
      clock,
      request: async () => {
        seen.push(1);
        return { status: 500, body: 'no' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(seen.length, 1);
    clock.t += WEBHOOK_RETRY_DELAYS_MS[0];
    assert.equal(webhookMaintenanceDue(root), true);
    const dueFile = path.join(cmsSecretsDir(root), 'webhook-due.json');
    const dueText = readFileSync(dueFile, 'utf8');
    writeFileSync(deliveryLogPath(root), '');
    // A due file newer than the log stays the cache, so a replaced log is not read again.
    writeFileSync(dueFile, dueText);
    assert.equal(webhookMaintenanceDue(root), true);
    const cursors = JSON.parse(readFileSync(eventCursorsPath(root), 'utf8'));
    cursors.subscribers.webhooks.cursor = null;
    writeFileSync(eventCursorsPath(root), JSON.stringify(cursors));
    await bus.dispatch();
    assert.equal(seen.length, 1);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the delivery log drops the oldest deliveries past the cap', async () => {
  const root = tempData();
  const clock = clockAt();
  try {
    start(root, { clock, request: async () => ({ status: 200, body: '' }) });
    const lines = [];
    for (let i = 0; i < WEBHOOK_LOG_MAX + 1; i += 1) {
      lines.push(JSON.stringify({ id: `dlv_${i}`, webhookId: 'wh_1', eventId: `evt_${i}`, eventType: 'order.paid', attempt: 1, status: 'succeeded', at: '2026-06-01T00:00:00.000Z' }));
    }
    mkdirSync(path.dirname(deliveryLogPath(root)), { recursive: true });
    writeFileSync(deliveryLogPath(root), `${lines.join('\n')}\n`);
    await runWebhookMaintenance(root);
    const left = logText(root).trim().split('\n').filter(Boolean);
    assert.equal(left.length, WEBHOOK_LOG_MAX);
    assert.equal(JSON.parse(left[0]).id, 'dlv_1');
    assert.equal(JSON.parse(left.at(-1)).id, `dlv_${WEBHOOK_LOG_MAX}`);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an event from while webhooks were off is not sent when they are turned on', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  let on = true;
  try {
    const bus = start(root, {
      clock,
      featureOn: () => on,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    bus.emit('order.paid', { orderId: 'ord_off', number: '1002' });
    await bus.dispatch();
    assert.deepEqual(seen, []);
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    await bus.dispatch();
    assert.deepEqual(seen, []);
    const cursors = JSON.parse(readFileSync(eventCursorsPath(root), 'utf8'));
    cursors.subscribers.webhooks.cursor = null;
    writeFileSync(eventCursorsPath(root), JSON.stringify(cursors));
    await bus.dispatch();
    assert.deepEqual(seen, []);
    clock.t += 1;
    bus.emit('order.paid', { orderId: 'ord_new', number: '1003' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_new']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function dueFile(root) {
  return path.join(cmsSecretsDir(root), 'webhook-due.json');
}

test('a due file missing an open row is rebuilt, and configure retries that row', async () => {
  const root = tempData();
  const clock = clockAt();
  let calls = 0;
  const request = async () => {
    calls += 1;
    return { status: 500, body: 'no' };
  };
  const scheduler = createScheduler({ dataPath: root, clock: () => clock.t, log: quiet });
  try {
    const bus = start(root, { clock, scheduler, request });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_1', number: '1001' });
    await bus.dispatch();
    assert.equal(calls, 1);
    const file = dueFile(root);
    const due = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(due.open.length, 1);
    writeFileSync(file, JSON.stringify({ ...due, open: [] }));
    const older = new Date(statSync(deliveryLogPath(root)).mtimeMs - 10_000);
    utimesSync(file, older, older);
    clock.t += WEBHOOK_RETRY_DELAYS_MS[0];
    await scheduler.tick();
    assert.equal(calls, 2, 'a due file older than the log is rebuilt and the row is retried');
    const again = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...again, open: [] }));
    configureWebhooks({
      dataPath: root,
      featureOn: () => true,
      clock: () => clock.t,
      resolve: async () => PUBLIC,
      request,
    });
    clock.t += WEBHOOK_RETRY_DELAYS_MS[1];
    await scheduler.tick();
    assert.equal(calls, 3, 'configure rebuilds a due file that dropped an open row');
  }
  finally {
    scheduler.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('booting with webhooks already off records the window so a later turn-on skips what arrived', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  let on = true;
  const switchFile = path.join(root, 'cms', 'private', 'state', 'webhook-switch.json');
  try {
    const first = start(root, {
      clock,
      featureOn: () => on,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    first.emit('order.paid', { orderId: 'ord_before', number: '1001' });
    await first.dispatch();
    assert.deepEqual(seen, ['ord_before']);
    on = false;
    const bus = createEventBus({ dataPath: root, clock: () => clock.t, log: quiet, autoDispatch: false });
    const opened = JSON.parse(readFileSync(switchFile, 'utf8'));
    assert.equal(typeof opened.offAt, 'string');
    assert.equal(opened.onAt, undefined);
    bus.emit('order.paid', { orderId: 'ord_off', number: '1002' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before']);
    on = true;
    clock.t += 1000;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before']);
    clock.t += 1000;
    bus.emit('order.paid', { orderId: 'ord_after', number: '1003' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before', 'ord_after']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a turn-on that cannot record the window keeps delivering and the next sync records it', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  let on = true;
  const warnings = [];
  const switchFile = path.join(root, 'cms', 'private', 'state', 'webhook-switch.json');
  try {
    const bus = start(root, {
      clock,
      featureOn: () => on,
      log: { warn: (message) => warnings.push(String(message)), log() {}, error() {} },
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    const before = bus.emit('order.paid', { orderId: 'ord_before', number: '1001' });
    await bus.dispatch();
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    bus.emit('order.paid', { orderId: 'ord_off', number: '1002' });
    const peeked = tempPathFor(switchFile);
    mkdirSync(peeked.replace(/-(\d+)$/, (_, n) => `-${Number(n) + 1}`));
    on = true;
    clock.t += 1000;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    assert.equal(JSON.parse(readFileSync(switchFile, 'utf8')).onAt, undefined);
    assert.equal(bus.readCursors().subscribers.webhooks.cursor, before.id);
    assert.match(warnings.join('\n'), /webhook window could not be saved/);
    clock.t += 1000;
    bus.emit('order.paid', { orderId: 'ord_keep', number: '1003' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before', 'ord_keep']);
    clock.t += 1000;
    bus.emit('features.changed', { rev: 4, set: { 'integrations.webhooks': true }, by: 'owner' });
    const closed = JSON.parse(readFileSync(switchFile, 'utf8'));
    assert.equal(typeof closed.onAt, 'string');
    assert.equal(Date.parse(closed.onAt), Date.parse('2026-06-01T00:00:01.000Z'));
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an event from before the switch-off that was never delivered is still sent after a turn-on', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  let on = true;
  const base = clock.t;
  try {
    const bus = start(root, {
      clock,
      featureOn: () => on,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_before', number: '1001' });
    clock.t = base + 1000;
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    clock.t = base + 2000;
    bus.emit('order.paid', { orderId: 'ord_off_1', number: '1002' });
    clock.t = base + 3000;
    bus.emit('order.paid', { orderId: 'ord_off_2', number: '1003' });
    // Already on the bus, stamped after the turn-on below.
    clock.t = base + 5000;
    bus.emit('order.paid', { orderId: 'ord_after', number: '1004' });
    clock.t = base + 4000;
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before', 'ord_after']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a turn-on with no cursor row or an empty event list moves nothing and does not throw', async () => {
  const missing = tempData();
  const missingClock = clockAt();
  const missingSeen = [];
  const missingWarnings = [];
  let missingOn = true;
  try {
    const bus = start(missing, {
      clock: missingClock,
      featureOn: () => missingOn,
      log: { warn: (message) => missingWarnings.push(String(message)), log() {}, error() {} },
      request: async (options) => {
        missingSeen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(missing, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    missingOn = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    bus.emit('order.paid', { orderId: 'ord_while_off', number: '1002' });
    const cursors = JSON.parse(readFileSync(eventCursorsPath(missing), 'utf8'));
    delete cursors.subscribers.webhooks;
    writeFileSync(eventCursorsPath(missing), JSON.stringify(cursors));
    missingWarnings.length = 0;
    missingOn = true;
    missingClock.t += 1000;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    assert.equal(missingWarnings.length, 0);
    const row = bus.readCursors().subscribers.webhooks;
    assert.equal(row.cursor, bus.readEvents().at(-1).id);
    missingClock.t += 1000;
    bus.emit('order.paid', { orderId: 'ord_next', number: '1003' });
    await bus.dispatch();
    assert.deepEqual(missingSeen, ['ord_next']);
  }
  finally {
    rmSync(missing, { recursive: true, force: true });
  }

  const empty = tempData();
  const offAt = '2026-06-01T00:00:00.000Z';
  const emptyClock = clockAt(offAt);
  const emptySeen = [];
  const emptyWarnings = [];
  const kept = 'evt_kept';
  try {
    const stateDir = path.join(empty, 'cms', 'private', 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(path.join(stateDir, 'webhook-switch.json'), JSON.stringify({ offAt }));
    writeFileSync(eventCursorsPath(empty), JSON.stringify({
      v: 1,
      subscribers: {
        webhooks: { cursor: kept, failing: { id: 'evt_old', attempts: 1 }, parked: [], delivered: 0 },
      },
    }));
    const bus = start(empty, {
      clock: emptyClock,
      featureOn: () => true,
      log: { warn: (message) => emptyWarnings.push(String(message)), log() {}, error() {} },
      request: async (options) => {
        emptySeen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    assert.equal(emptyWarnings.length, 0);
    assert.equal(bus.readEvents().length, 0);
    const row = bus.readCursors().subscribers.webhooks;
    assert.equal(row.cursor, kept);
    assert.equal(row.failing, null);
    const closed = JSON.parse(readFileSync(path.join(stateDir, 'webhook-switch.json'), 'utf8'));
    assert.equal(typeof closed.onAt, 'string');
    await createWebhook(empty, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    emptyClock.t += 1000;
    bus.emit('order.paid', { orderId: 'ord_next', number: '1001' });
    await bus.dispatch();
    assert.deepEqual(emptySeen, ['ord_next']);
  }
  finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('events inside the window at the head of the unread list are skipped without a delivery', async () => {
  const root = tempData();
  const clock = clockAt();
  const seen = [];
  let on = true;
  const base = clock.t;
  try {
    const bus = start(root, {
      clock,
      featureOn: () => on,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_old', number: '1001' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_old']);
    clock.t = base + 1000;
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    clock.t = base + 2000;
    bus.emit('order.paid', { orderId: 'ord_off_1', number: '1002' });
    clock.t = base + 4000;
    const lastInside = bus.emit('order.paid', { orderId: 'ord_off_2', number: '1003' });
    // Already on the bus, stamped after the turn-on below, so the walk stops on the line before it.
    clock.t = base + 5000;
    bus.emit('order.paid', { orderId: 'ord_after', number: '1004' });
    clock.t = base + 4000;
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    assert.equal(bus.readCursors().subscribers.webhooks.cursor, lastInside.id);
    assert.deepEqual(seen, ['ord_old']);
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_old', 'ord_after']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parking skips a long run of events from the off period and stops at the first one outside it', async () => {
  const root = tempData();
  const clock = clockAt();
  const base = clock.t;
  const seen = [];
  let on = true;
  try {
    const bus = start(root, {
      clock,
      featureOn: () => on,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_before', number: '1001' });
    await bus.dispatch();
    clock.t = base + 1000;
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    const run = [];
    for (let i = 0; i < 300; i += 1) {
      clock.t = base + 2000 + i;
      run.push(bus.emit('order.paid', { orderId: `ord_off_${i}`, number: `${2000 + i}` }).id);
    }
    // Appended after the run but stamped before the window, so the walk stops on it.
    clock.t = base + 500;
    bus.emit('order.paid', { orderId: 'ord_early', number: '1003' });
    clock.t = base + 5000;
    bus.emit('order.paid', { orderId: 'ord_after', number: '1004' });
    clock.t = base + 4000;
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    assert.equal(bus.readCursors().subscribers.webhooks.cursor, run.at(-1));
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before', 'ord_early', 'ord_after']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an event on the exact edges of the window is handled as before', async () => {
  const root = tempData();
  const clock = clockAt();
  const base = clock.t;
  const seen = [];
  let on = true;
  try {
    const bus = start(root, {
      clock,
      featureOn: () => on,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_before', number: '1001' });
    await bus.dispatch();
    clock.t = base + 1000;
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    // The window opens at base + 1000 and is closed by the turn-on at base + 4000.
    // The walk takes the two edge events and stops at the first one after the window.
    clock.t = base + 1000;
    bus.emit('order.paid', { orderId: 'ord_at_off', number: '1002' });
    clock.t = base + 4000;
    const atOn = bus.emit('order.paid', { orderId: 'ord_at_on', number: '1003' });
    clock.t = base + 4001;
    bus.emit('order.paid', { orderId: 'ord_after_on', number: '1004' });
    // Already on the bus after the walk stopped, so the delivery path decides each one.
    clock.t = base + 999;
    bus.emit('order.paid', { orderId: 'ord_before_off', number: '1005' });
    clock.t = base + 1000;
    bus.emit('order.paid', { orderId: 'ord_at_off_late', number: '1006' });
    clock.t = base + 4000;
    bus.emit('order.paid', { orderId: 'ord_at_on_late', number: '1007' });
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    assert.equal(bus.readCursors().subscribers.webhooks.cursor, atOn.id);
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before', 'ord_after_on', 'ord_before_off']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a window that is still open skips every newer event', async () => {
  const root = tempData();
  const clock = clockAt();
  const base = clock.t;
  const seen = [];
  try {
    const bus = start(root, {
      clock,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_before', number: '1001' });
    await bus.dispatch();
    // An open window (an offAt with no onAt) while the feature is on.
    const switchFile = path.join(root, 'cms', 'private', 'state', 'webhook-switch.json');
    mkdirSync(path.dirname(switchFile), { recursive: true });
    writeFileSync(switchFile, JSON.stringify({ offAt: new Date(base + 1000).toISOString() }));
    clock.t = base + 500;
    bus.emit('order.paid', { orderId: 'ord_early', number: '1002' });
    clock.t = base + 1000;
    bus.emit('order.paid', { orderId: 'ord_open_1', number: '1003' });
    clock.t = base + 9000;
    bus.emit('order.paid', { orderId: 'ord_open_2', number: '1004' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_before', 'ord_early']);
    assert.equal(JSON.parse(readFileSync(switchFile, 'utf8')).onAt, undefined);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a window change between two delivered events is honoured', async () => {
  const root = tempData();
  const clock = clockAt();
  const base = clock.t;
  const seen = [];
  const switchFile = path.join(root, 'cms', 'private', 'state', 'webhook-switch.json');
  try {
    const bus = start(root, {
      clock,
      request: async (options) => {
        const orderId = JSON.parse(options.body).data.orderId;
        seen.push(orderId);
        if (orderId === 'ord_first') {
          // Written while the first delivery is in flight, so the second event falls inside the new window.
          mkdirSync(path.dirname(switchFile), { recursive: true });
          writeFileSync(switchFile, JSON.stringify({ offAt: new Date(base + 1000).toISOString() }));
        }
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_first', number: '1001' });
    clock.t = base + 2000;
    bus.emit('order.paid', { orderId: 'ord_second', number: '1002' });
    await bus.dispatch();
    assert.deepEqual(seen, ['ord_first']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the window is read once per cursor walk, so removing the switch file mid-walk does not stop it', async () => {
  const root = tempData();
  const clock = clockAt();
  const base = clock.t;
  const seen = [];
  let on = true;
  const switchFile = path.join(root, 'cms', 'private', 'state', 'webhook-switch.json');
  try {
    const bus = start(root, {
      clock,
      featureOn: () => on,
      request: async (options) => {
        seen.push(JSON.parse(options.body).data.orderId);
        return { status: 200, body: 'ok' };
      },
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['order.paid'] });
    bus.emit('order.paid', { orderId: 'ord_before', number: '1001' });
    await bus.dispatch();
    clock.t = base + 1000;
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.webhooks': false }, by: 'owner' });
    for (let i = 0; i < 10; i += 1) {
      clock.t = base + 2000 + i;
      bus.emit('order.paid', { orderId: `ord_off_${i}`, number: `${2000 + i}` });
    }
    clock.t = base + 4000;
    on = true;
    // The switch file is removed as the walk reaches the third event after the cursor. A walk that reads
    // the window once already holds it and runs on; a walk that reads the file for each event stops here.
    const readEvents = bus.readEvents;
    bus.readEvents = () => new Proxy(readEvents(), {
      get(target, key, receiver) {
        if (key === '3') rmSync(switchFile, { force: true });
        return Reflect.get(target, key, receiver);
      },
    });
    let turnOn = null;
    try {
      turnOn = bus.emit('features.changed', { rev: 3, set: { 'integrations.webhooks': true }, by: 'owner' });
    }
    finally {
      bus.readEvents = readEvents;
    }
    assert.equal(existsSync(switchFile), false);
    // The walk covers the run, then the turn-on event itself: it is stamped at the turn-on time, inside the window.
    assert.equal(bus.readCursors().subscribers.webhooks.cursor, turnOn.id);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an address inside a longer string is exported and blanked', async () => {
  const root = tempData();
  const clock = clockAt();
  const local = 'ada';
  const otherLocal = 'bea';
  const host = 'shop.example';
  const email = `${local}@${host}`;
  const other = `${otherLocal}@${host}`;
  try {
    const bus = start(root, {
      clock,
      request: async () => ({ status: 200, body: 'ok' }),
    });
    await createWebhook(root, { url: 'https://hooks.example.invalid/hook', events: ['customer.created'] });
    bus.emit('customer.created', { customerId: 'cus_2', email: `Ada <${email}>`, note: other });
    await bus.dispatch();
    const privacy = createPrivacyRegistry({ dataPath: root, clock: () => clock.t, log: quiet });
    const exported = await privacy.exportFor(email);
    const snapshot = JSON.stringify(exported.stores['webhook-deliveries']);
    assert.equal(snapshot.includes(email), true);
    assert.equal(snapshot.includes(other), true);
    const erased = await privacy.erase(email);
    assert.equal(erased.results['webhook-deliveries'].changed, 1);
    const text = logText(root);
    assert.equal(text.includes(email), false);
    assert.equal(text.includes(other), true);
    assert.equal(text.includes('cus_2'), true);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unreadable secrets file does not cause the old copy to be removed', () => {
  const root = tempData();
  const legacyDir = path.join(root, 'cms', 'private');
  const legacy = path.join(legacyDir, 'webhooks.json');
  try {
    mkdirSync(legacyDir, { recursive: true });
    const secret = 'cd'.repeat(32);
    const body = JSON.stringify({
      v: 1,
      webhooks: [{ id: 'wh_kept', url: 'https://hooks.example.invalid/hook', events: ['order.paid'], enabled: false, createdAt: '2026-06-01T00:00:00.000Z', secret }],
    });
    writeFileSync(legacy, body);
    mkdirSync(webhooksPath(root), { recursive: true });
    configureWebhooks({ dataPath: root, featureOn: () => false });
    assert.equal(existsSync(legacy), true);
    assert.equal(readFileSync(legacy, 'utf8'), body);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the retry check does not ask the feature check while no delivery is open', () => {
  const root = tempData();
  try {
    let asked = 0;
    configureWebhooks({ dataPath: root, featureOn: () => { asked += 1; return true; } });
    const before = asked;
    for (let i = 0; i < 5; i += 1) assert.equal(webhookMaintenanceDue(root), false);
    assert.equal(asked, before, 'an idle tick leaves the feature check alone');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
