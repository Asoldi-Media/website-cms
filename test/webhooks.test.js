import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { createPrivacyRegistry } from '../server/privacy/registry.js';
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
    writeFileSync(deliveryLogPath(root), '');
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
