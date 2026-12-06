import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEventBus, eventCursorsPath, eventsPath, parseEvents } from '../server/events.js';
import { EVENT_TYPES, EVENT_TYPE_NAMES, isEventType } from '../server/event-types.js';
import { api, browser, createProduct, payStripe, shopSettings, withShop } from './_shop-harness.js';

const quiet = { warn() {}, log() {}, error() {} };
const MINUTE = 60_000;

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-events-'));
}

function outbox(root) {
  try {
    return parseEvents(readFileSync(eventsPath(root), 'utf8'));
  } catch {
    return [];
  }
}

/** The 18 event types the shop, forms and leads emit in this version. */
const WIRED = [
  'order.created', 'order.paid', 'order.fulfilled', 'order.refunded', 'order.cancelled',
  'checkout.started', 'checkout.email_captured', 'checkout.status_changed',
  'customer.created', 'form.submitted', 'lead.created', 'review.created',
  'booking.created', 'booking.cancelled', 'stock.changed', 'stock.low',
  'subscription.renewed', 'subscription.cancelled',
];

test('event catalogue: append-only names, each emitted type is listed, reserved types say so', () => {
  assert.equal(EVENT_TYPES.length, 28);
  assert.equal(new Set(EVENT_TYPE_NAMES).size, EVENT_TYPE_NAMES.length);
  for (const type of WIRED) assert.ok(isEventType(type), type);
  for (const row of EVENT_TYPES) assert.ok(row.emittedBy && (row.since === null || /^\d+\.\d+\.\d+$/.test(row.since)), row.type);
  const emittedNow = EVENT_TYPES.filter((row) => row.since).map((row) => row.type).sort();
  assert.deepEqual(emittedNow, [...WIRED, 'checkout.abandoned', 'customer.consent_changed', 'features.changed', 'settings.applied', 'product.updated', 'product.availability_changed'].sort());
  assert.equal(isEventType('order.exploded'), false);
});

test('events: emit appends one line and runs in-process subscribers; unknown types and failing subscribers never throw', () => {
  const root = tempData();
  try {
    const bus = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
    const seen = [];
    bus.subscribe('audit', { handle: (evt) => seen.push(evt.type) });
    bus.subscribe('broken', { handle: () => { throw new Error('boom'); } });
    bus.subscribe('orders-only', { types: ['order.paid'], handle: (evt) => seen.push(`only:${evt.type}`) });
    const evt = bus.emit('order.created', { orderId: 'o1' });
    assert.match(evt.id, /^evt_[0-9a-z]{12}[0-9a-f]{10}$/);
    bus.emit('order.paid', { orderId: 'o1' });
    assert.equal(bus.emit('not.a.type', {}), null);
    assert.deepEqual(seen, ['order.created', 'order.paid', 'only:order.paid']);
    const lines = outbox(root);
    assert.deepEqual(lines.map((e) => e.type), ['order.created', 'order.paid']);
    assert.equal(lines[0].data.orderId, 'o1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('events: after a crash between the append and the delivery, a restart delivers each event exactly once per subscriber', async () => {
  const root = tempData();
  try {
    // Process 1: the subscribers exist, the events are written, the process dies before dispatching.
    const first = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
    first.subscribe('webhooks', { durable: true, handle: () => {} });
    first.subscribe('email', { durable: true, handle: () => {} });
    first.emit('order.paid', { orderId: 'a' });
    first.emit('checkout.started', { ref: 'r1' });
    first.emit('order.paid', { orderId: 'b' });
    // Process 2: catch-up from the cursors.
    const got = { webhooks: [], email: [] };
    const second = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
    second.subscribe('webhooks', { durable: true, handle: (evt) => got.webhooks.push(evt.id) });
    second.subscribe('email', { durable: true, types: ['order.paid'], handle: (evt) => got.email.push(evt.data.orderId) });
    await second.dispatch();
    assert.equal(got.webhooks.length, 3);
    assert.deepEqual(got.email, ['a', 'b']);
    // Process 3: nothing is delivered again.
    const third = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
    const again = [];
    third.subscribe('webhooks', { durable: true, handle: (evt) => again.push(evt.id) });
    third.subscribe('email', { durable: true, handle: (evt) => again.push(evt.id) });
    await third.dispatch();
    assert.deepEqual(again, []);
    const cursors = JSON.parse(readFileSync(eventCursorsPath(root), 'utf8')).subscribers;
    assert.equal(cursors.webhooks.cursor, outbox(root).at(-1).id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('events: a failing durable subscriber is retried with backoff, keeps its order, and a poisoned event is parked after 5 failures', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
  try {
    const bus = createEventBus({ dataPath: root, clock: () => clock.now, log: quiet, autoDispatch: false });
    const calls = [];
    bus.subscribe('hub-notify', {
      durable: true,
      handle: (evt) => {
        calls.push(evt.data.n);
        if (evt.data.n === 1) throw new Error('hub down');
      },
    });
    bus.emit('order.paid', { n: 1 });
    bus.emit('order.paid', { n: 2 });
    await bus.dispatch();
    assert.deepEqual(calls, [1], 'the next event waits: delivery is in order');
    await bus.dispatch();
    assert.deepEqual(calls, [1], 'no retry before the backoff (1 minute)');
    for (const wait of [1, 5, 30, 120]) {
      clock.now += wait * MINUTE + 1;
      await bus.dispatch();
    }
    assert.deepEqual(calls, [1, 1, 1, 1, 1, 2], 'parked after 5 failures, then the next event goes');
    const row = bus.readCursors().subscribers['hub-notify'];
    assert.equal(row.parked.length, 1);
    assert.equal(row.parked[0].attempts, 5);
    assert.match(row.parked[0].error, /hub down/);
    assert.equal(row.failing, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('events: compaction keeps 14 days and never drops an event at or after the lowest cursor', async () => {
  const root = tempData();
  const clock = { now: Date.parse('2026-10-01T10:00:00Z') };
  try {
    const bus = createEventBus({ dataPath: root, clock: () => clock.now, log: quiet, autoDispatch: false, maxLines: 1000 });
    let stuck = true;
    bus.subscribe('slow', { durable: true, handle: () => { if (stuck) throw new Error('later'); } });
    bus.subscribe('fast', { durable: true, handle: () => {} });
    for (let day = 0; day < 30; day += 1) {
      bus.emit('stock.changed', { day });
      clock.now += 24 * 60 * MINUTE;
    }
    await bus.dispatch();
    let result = bus.compact();
    assert.equal(result.dropped, 0, 'the slow subscriber still needs every event');
    stuck = false;
    clock.now += 3 * 60 * MINUTE;
    await bus.dispatch();
    result = bus.compact();
    const left = outbox(root);
    assert.ok(result.dropped >= 15, `dropped ${result.dropped}`);
    assert.ok(left.every((e) => clock.now - Date.parse(e.at) <= 14 * 24 * 60 * MINUTE), 'only the last 14 days stay');
    // A torn last line (a crash mid-append) is skipped, not fatal.
    appendFileSync(eventsPath(root), '{"id":"evt_x","type":"order.p');
    assert.equal(outbox(root).length, left.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('events HTTP: shop, form and lead flows emit the 18 wired event types; a failing durable subscriber never breaks a request', async () => {
  const savedOpen = process.env.CMS_LOCAL_OPEN;
  process.env.CMS_LOCAL_OPEN = '1';
  try {
    await withShop(async ({ base, root, hub, admin }) => {
      const json = { 'Content-Type': 'application/json' };
      // Stock, a low-stock line and a paid card order.
      const coffee = await createProduct(base, admin, { name: 'Kaffe', price: 199, stockQty: 5, lowStockAt: 3 });
      const v = browser(base);
      await v.post('/cart/add', { product: coffee.id, quantity: '3' });
      await v.post('/cart/options', { email: 'ola@example.com', consent: '1' });
      await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'ola@example.com' });
      assert.equal((await payStripe(hub, v, 'cs_test_1')).status, 200);
      const order = (await api(base, admin, 'GET', '/orders')).data[0];
      assert.equal((await api(base, admin, 'POST', `/orders/${order.id}/ship`, { carrier: 'posten', trackingNumber: '123' })).status, 200);
      assert.equal((await api(base, admin, 'POST', `/orders/${order.id}/refund`, { amount: 10 })).status, 200);
      // A cancelled checkout and an unpaid order that is cancelled.
      const w = browser(base);
      await w.post('/cart/add', { product: coffee.id });
      await w.post('/checkout', { provider: 'stripe', terms: '1', email: 'kari@example.com' });
      const ref = new URL(hub.sessions.get('cs_test_2').successUrl).searchParams.get('ref');
      assert.equal((await w.get(`/checkout/cancel?ref=${ref}`)).status, 303);
      const manual = await api(base, admin, 'POST', '/orders', { productName: 'Manuell', quantity: 1, amount: 100, customerName: 'Per' });
      assert.equal((await api(base, admin, 'POST', `/orders/${manual.data.id}/cancel`)).status, 200);
      // Bookings.
      const all = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['09:00', '17:00']]]));
      await shopSettings(base, admin, { bookings: { hours: all, payMode: 'both', minNoticeMinutes: 0 } });
      const cut = await createProduct(base, admin, { name: 'Klipp', price: 450, kind: 'booking', booking: { durationMinutes: 30 } });
      const start = new Date(Date.now() + 2 * 86_400_000);
      start.setUTCHours(10, 0, 0, 0);
      const booking = await api(base, admin, 'POST', '/shop/admin/bookings', { productId: cut.id, start: start.toISOString(), customerName: 'Kari', force: true });
      assert.equal(booking.status, 201);
      assert.equal((await api(base, admin, 'PUT', `/shop/admin/bookings/${booking.data.id}`, { status: 'cancelled' })).status, 200);
      // A subscription that renews and is cancelled.
      const box = await createProduct(base, admin, { name: 'Abonnement', price: 299, kind: 'subscription', subscription: { interval: 'month', intervalCount: 1 } });
      const s = browser(base);
      await s.post('/cart/add', { product: box.id });
      await s.post('/checkout', { provider: 'stripe', terms: '1', email: 'sub@example.com' });
      assert.equal((await payStripe(hub, s, 'cs_test_3')).status, 200);
      hub.invoices.set('in_2', { id: 'in_2', paid: true, subscriptionId: 'sub_cs_test_3', billingReason: 'subscription_cycle', amountMinor: 29900, currency: 'nok', customerEmail: 'sub@example.com' });
      await fetch(`${base}/checkout/notify`, { method: 'POST', headers: json, body: JSON.stringify({ type: 'invoice.paid', id: 'in_2' }) });
      const sub = (await api(base, admin, 'GET', '/shop/admin/subscriptions')).data[0];
      assert.equal((await api(base, admin, 'POST', `/shop/admin/subscriptions/${sub.id}/cancel`, { atPeriodEnd: true })).status, 200);
      // A review, a list signup and a form post.
      assert.equal((await fetch(`${base}/reviews`, { method: 'POST', headers: json, body: JSON.stringify({ productId: coffee.id, rating: 5, name: 'Ola', email: 'ola@example.com', text: 'God kaffe' }) })).status, 201);
      assert.equal((await fetch(`${base}/leads`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'news@example.com' }) })).status, 201);
      assert.equal((await fetch(`${base}/forms/contact/submit`, { method: 'POST', headers: { ...json, Accept: 'application/json' }, body: JSON.stringify({ name: 'Per', email: 'per@example.com', message: 'Hei' }) })).status, 201);

      const events = outbox(root);
      const types = new Set(events.map((e) => e.type));
      for (const type of WIRED) assert.ok(types.has(type), `${type} was emitted`);
      const paid = events.find((e) => e.type === 'order.paid' && e.data.orderId === order.id);
      assert.equal(paid.data.customerOrderIndex, 1);
      assert.equal(paid.data.orderCount, 1);
      const low = events.find((e) => e.type === 'stock.low');
      assert.deepEqual([low.data.productId, low.data.qty, low.data.lowStockAt], [coffee.id, 2, 3]);
      const changed = events.filter((e) => e.type === 'stock.changed' && e.data.productId === coffee.id);
      assert.ok(changed.some((e) => e.data.prevQty === 5 && e.data.qty === 2), 'the paid order took 3');
      const statuses = events.filter((e) => e.type === 'checkout.status_changed').map((e) => e.data.status);
      assert.ok(statuses.includes('paid') && statuses.includes('cancelled'));
      const captured = events.find((e) => e.type === 'checkout.email_captured');
      assert.equal(captured.data.email, 'ola@example.com');
      assert.equal(captured.data.consent.cartReminder, true);
      const booked = events.find((e) => e.type === 'booking.created');
      assert.ok(booked.data.start && booked.data.end, 'bookings carry start and end');
      const ids = events.map((e) => e.id);
      assert.equal(new Set(ids).size, ids.length, 'every event has its own id');
    });
  } finally {
    if (savedOpen === undefined) delete process.env.CMS_LOCAL_OPEN;
    else process.env.CMS_LOCAL_OPEN = savedOpen;
  }
});

test('events HTTP: a durable subscriber that throws in the serving process does not change the order flow', async () => {
  const flow = async ({ base, hub, admin }) => {
    const coffee = await createProduct(base, admin, { name: 'Te', price: 99 });
    const v = browser(base);
    const statuses = [];
    statuses.push((await v.post('/cart/add', { product: coffee.id })).status);
    statuses.push((await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'te@example.com' })).status);
    statuses.push((await payStripe(hub, v, 'cs_test_1')).status);
    const orders = (await api(base, admin, 'GET', '/orders')).data;
    return { statuses, orders: orders.map((o) => [o.paymentStatus, o.items?.length ?? null]) };
  };
  // The same flow without any durable subscriber (control).
  let control;
  await withShop(async (ctx) => {
    control = await flow(ctx);
  });
  await withShop(async (ctx) => {
    const attempts = [];
    // Subscribed on the bus of the router that serves the requests (dispatch wakes after each emit).
    ctx.cms.events.subscribe('broken', { durable: true, handle: (evt) => { attempts.push(evt.id); throw new Error('always'); } });
    const before = Date.now();
    const result = await flow(ctx);
    assert.deepEqual(result, control, 'the same answers and the same paid order as without the subscriber');
    assert.equal(result.orders[0][0], 'paid');
    for (let i = 0; i < 200 && !ctx.cms.events.readCursors().subscribers.broken?.failing; i += 1) await new Promise((r) => setTimeout(r, 25));
    while (ctx.cms.events.running()) await ctx.cms.events.running();
    const row = ctx.cms.events.readCursors().subscribers.broken;
    assert.ok(row.failing, 'the failure is kept for a retry');
    assert.equal(row.failing.attempts, 1);
    assert.equal(row.failing.error, 'always');
    const nextAt = Date.parse(row.failing.nextAt);
    assert.ok(nextAt >= before + MINUTE - 1000, 'the first retry waits a minute');
    assert.equal(new Set(attempts).size, 1, 'one failing event holds the queue; later events wait behind it');
  });
});

test('events: compaction skips while this process dispatches, and the dispatch keeps its lock', async () => {
  const root = tempData();
  try {
    const bus = createEventBus({ dataPath: root, log: quiet, autoDispatch: false, keepDays: 0 });
    let release;
    const gate = new Promise((r) => { release = r; });
    bus.subscribe('slow', { durable: true, handle: () => gate });
    bus.emit('order.created', { orderId: 'o1' });
    const running = bus.dispatch();
    await new Promise((r) => setImmediate(r));
    const lockFile = path.join(root, 'cms', 'private', 'state', 'events-dispatch.lock');
    assert.ok(readFileSync(lockFile, 'utf8').includes('"token"'), 'the dispatch holds the lock');
    assert.deepEqual(bus.compact(), { kept: 0, dropped: 0, cursorsRemoved: [], skipped: 'dispatching' });
    assert.ok(readFileSync(lockFile, 'utf8').includes('"token"'), 'still held after the compaction call');
    release();
    const stats = await running;
    assert.equal(stats.delivered, 1);
    assert.equal(bus.compact().skipped, null, 'after the dispatch the compaction runs');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('file lock: holds nest, so an inner release keeps the outer hold; a waiting acquire gives up after its time', async () => {
  const { acquireWaiting, createFileLock } = await import('../server/file-lock.js');
  const root = tempData();
  try {
    const file = path.join(root, 'x.lock');
    // Two holders that see each other as running processes on this host.
    const mine = createFileLock(file, { alive: () => true });
    const other = createFileLock(file, { pid: 9_999_991, alive: () => true });
    assert.equal(mine.tryAcquire(), true);
    assert.equal(mine.tryAcquire(), true, 'the holder takes it again');
    assert.equal(mine.holds, 2);
    mine.release();
    assert.equal(mine.held, true, 'the outer hold stays');
    assert.equal(other.tryAcquire(), false, 'another process still cannot take it');
    mine.release();
    assert.equal(mine.held, false);
    assert.equal(other.tryAcquire(), true, 'released for real after the last hold');
    const started = Date.now();
    assert.equal(acquireWaiting(mine, { waitMs: 120, stepMs: 20 }), false);
    assert.ok(Date.now() - started >= 100, 'it waited before giving up');
    other.release();
    assert.equal(acquireWaiting(mine, { waitMs: 120 }), true);
    mine.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('events: a cursor of a subscriber that is no longer registered stops keeping events after 14 days and is removed', async () => {
  const { writeJsonAtomic } = await import('../server/atomic-write.js');
  const DAY = 24 * 60 * MINUTE;
  const roots = { gone: tempData(), registered: tempData(), recent: tempData() };
  try {
    for (const [name, root] of Object.entries(roots)) {
      const clock = { now: Date.parse('2026-10-01T10:00:00Z') };
      const bus = createEventBus({ dataPath: root, clock: () => clock.now, log: quiet, autoDispatch: false });
      if (name === 'registered') bus.subscribe('mailer', { durable: true, handle: () => { throw new Error('not yet'); } });
      for (let day = 0; day < 30; day += 1) {
        bus.emit('stock.changed', { day });
        clock.now += DAY;
      }
      if (name !== 'registered') {
        // The row an earlier version left: a subscriber that never took an event (its cursor is null).
        const touched = name === 'recent' ? clock.now - 2 * DAY : Date.parse('2026-09-01T10:00:00Z');
        writeJsonAtomic(eventCursorsPath(root), { v: 1, subscribers: { mailer: { cursor: null, failing: null, parked: [], delivered: 0, since: '2026-09-01T10:00:00.000Z', seenAt: new Date(touched).toISOString() } } });
      }
      const result = bus.compact();
      const cursors = JSON.parse(readFileSync(eventCursorsPath(root), 'utf8')).subscribers;
      if (name === 'gone') {
        assert.ok(result.dropped >= 15, `an unregistered row from long ago keeps nothing (dropped ${result.dropped})`);
        assert.deepEqual(result.cursorsRemoved, ['mailer']);
        assert.equal(cursors.mailer, undefined, 'its row is removed from the cursor file');
      } else {
        // Negative controls: a registered subscriber, or one that ran in the last 14 days, still keeps its events.
        assert.equal(result.dropped, 0, `${name}: the row still keeps every event it has not taken`);
        assert.deepEqual(result.cursorsRemoved, []);
        assert.ok(cursors.mailer);
      }
    }
  } finally {
    for (const root of Object.values(roots)) rmSync(root, { recursive: true, force: true });
  }
});

test('events: eraseEmail blanks an address in every event, keeps ids and cursors, and leaves other addresses', async () => {
  const { EVENTS_PERSONAL_DATA_STORE } = await import('../server/events.js');
  const root = tempData();
  try {
    const bus = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
    const seen = [];
    bus.subscribe('mailer', { durable: true, handle: (evt) => { seen.push(evt); } });
    bus.emit('checkout.email_captured', { email: 'kunde@example.no', consent: { cartReminder: false }, items: [], totalMinor: 100, currency: 'NOK' });
    bus.emit('customer.created', { customerId: 'c1', email: 'Kunde@Example.no' });
    bus.emit('lead.created', { lead: { id: 'l1', email: 'annen@example.no', listId: 'x' }, form: null });
    await bus.dispatch();
    bus.emit('review.created', { reviewId: 'r1', productId: 'p1', rating: 5, verified: true, email: 'kunde@example.no' });
    const before = bus.readEvents().map((e) => e.id);
    const result = await bus.eraseEmail(' KUNDE@example.no ');
    assert.deepEqual(result, { changed: 3, skipped: null });
    const text = readFileSync(eventsPath(root), 'utf8');
    assert.equal(/kunde@example\.no/i.test(text), false, 'the address is gone from the outbox');
    assert.ok(text.includes('annen@example.no'), 'other addresses stay');
    assert.deepEqual(bus.readEvents().map((e) => e.id), before, 'ids and order stay, so cursors keep their place');
    await bus.dispatch();
    assert.deepEqual(seen.map((e) => e.type), ['checkout.email_captured', 'customer.created', 'lead.created', 'review.created']);
    assert.equal(seen[3].data.email, '', 'an event not delivered yet arrives without the address');
    assert.deepEqual(await bus.eraseEmail('kunde@example.no'), { changed: 0, skipped: null });
    assert.equal((await bus.eraseEmail('not-an-address')).skipped, 'invalid');
    assert.equal(EVENTS_PERSONAL_DATA_STORE.path, 'cms/private/state/events.jsonl');
    assert.equal(EVENTS_PERSONAL_DATA_STORE.retention.days, 14);
    assert.equal(EVENTS_PERSONAL_DATA_STORE.erase().method, 'eraseEmail');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
