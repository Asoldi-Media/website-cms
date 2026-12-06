// Back-in-stock mail. Negative control: importing the module throws ERR_MODULE_NOT_FOUND on the base tree.
// The second stock-change test stays green only while BOTH guards hold: the step id is an HMAC of the
// waitlist row (a second event adds no row) AND a row that already has notifiedAt is not queued again.
// Remove both and that test sends a second mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { createBackInStock } from '../server/email/back-in-stock.js';
import { generateSystemTemplate, resolveDesign } from '../server/email/brand-templates.js';
import { createEmailEngine } from '../server/email/index.js';
import { readIntents } from '../server/email/jobs.js';
import { renderEmail } from '../server/email/render.js';
import { createEventBus } from '../server/events.js';
import { createWaitlistStore } from '../server/waitlist.js';

const DAY = 24 * 60 * 60 * 1000;
const FORBIDDEN = ['rabatt', 'tilbud', 'discount', 'offer', 'sale', 'newsletter', 'nyhetsbrev'];
const IDENTITY = { legalName: 'Northwind Pantry AS', orgNumber: '123456789', address: 'Example Road 1, 0001 Oslo', email: 'post@example.com' };

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function request(port, method, target) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: target, method, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function product(id, name, extra = {}) {
  return { id, name, status: 'active', availability: 'in_stock', price: 10, stockQty: 5, imageUrl: 'https://cdn.example.com/p.jpg', ...extra };
}

async function open({ active = true, feature = true, origin = 'https://shop.example.com' } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'bis-'));
  let now = Date.parse('2026-11-01T12:00:00Z');
  const products = new Map();
  const customers = new Map();
  const pending = [];
  const emailState = {
    active: () => active,
    track(job) { pending.push(Promise.resolve(job)); },
    async settled() { while (pending.length) await Promise.all(pending.splice(0)); },
    async renderContext() {
      return { name: 'Northwind Pantry', design: resolveDesign({}), identity: IDENTITY, emailSettings: { language: 'en' } };
    },
    async templateFor(key, ctx) {
      return generateSystemTemplate(key, { design: ctx.design, language: 'en', siteName: ctx.name });
    },
  };
  const engine = createEmailEngine({
    dataPath: root,
    hubUrl: '',
    siteKey: '',
    clock: () => now,
    featureCheck: async () => ({ effective: true }),
  });
  const events = createEventBus({ dataPath: root, clock: () => now });
  const waitlist = createWaitlistStore({ dataPath: root, clock: () => now });
  const shop = { origin: () => origin, customers: { get: (email) => customers.get(email) || null } };
  const store = { getProductById: (id) => products.get(id) || null };
  const api = createBackInStock({
    dataPath: root,
    clock: () => now,
    engine,
    emailState,
    store,
    shop,
    events,
    waitlist,
    featureCheck: async () => ({ effective: feature }),
    fallbackOrigin: () => origin,
    getSeed: () => ({ version: 1 }),
  });
  return {
    root,
    products,
    customers,
    waitlist,
    events,
    engine,
    api,
    emailState,
    now: () => now,
    setNow(value) { now = value; },
    async settle() { await emailState.settled(); },
    async tick() { return engine.tick({ now }); },
    intents() { return readIntents(root).items; },
    close() { rmSync(root, { recursive: true, force: true }); },
  };
}

test('one stock rise sends one mail and marks the row notified', async () => {
  const site = await open();
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp'));
    const added = site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await site.settle();
    assert.equal(site.intents().length, 1);
    const result = await site.tick();
    assert.equal(result.sent, 1, JSON.stringify(site.intents()));
    assert.equal(site.engine.outbox.list().length, 1);
    assert.ok(site.waitlist.list()[0].notifiedAt);
    assert.equal(site.waitlist.list()[0].id, added.entry.id);
  } finally {
    site.close();
  }
});

test('a second stock change sends nothing more', async () => {
  // Negative control: this stays at one send only while the step id is the HMAC of the waitlist row
  // AND a row that already has notifiedAt is not queued again. Remove both guards and a second mail goes out.
  const site = await open();
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp'));
    site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await site.settle();
    assert.equal((await site.tick()).sent, 1);
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 5, qty: 0 });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 4 });
    await site.settle();
    assert.equal(site.intents().length, 1);
    assert.equal((await site.tick()).sent, 0);
    assert.equal(site.engine.outbox.list().length, 1);
  } finally {
    site.close();
  }
});

test('an erased address and an unsubscribed address get no mail', async () => {
  const erased = await open();
  try {
    erased.products.set('lamp', product('lamp', 'Brass lamp'));
    erased.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: erased.now() });
    erased.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await erased.settle();
    assert.equal(erased.intents().length, 1);
    erased.waitlist.eraseEmail('ada@example.com');
    const result = await erased.tick();
    assert.equal(result.sent, 0, JSON.stringify(erased.intents()));
    assert.equal(erased.engine.outbox.list().length, 0);
    assert.equal(erased.intents()[0].closeReason, 'erased');
  } finally {
    erased.close();
  }

  const opted = await open();
  try {
    opted.products.set('lamp', product('lamp', 'Brass lamp'));
    const added = opted.waitlist.add({ productId: 'lamp', email: 'bea@example.com', consentText: 'Tell me when it is back', now: opted.now() });
    opted.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await opted.settle();
    opted.waitlist.remove(added.entry.id);
    const result = await opted.tick();
    assert.equal(result.sent, 0, JSON.stringify(opted.intents()));
    assert.equal(opted.intents()[0].closeReason, 'unsubscribed');
  } finally {
    opted.close();
  }
});

test('the mail names the product, links to it, and carries the unsubscribe header', async () => {
  const site = await open();
  const app = express();
  site.api.mount(app);
  const server = await listen(app);
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp'));
    const added = site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await site.settle();
    const intent = site.intents()[0];
    const built = await site.api.renderer.render(intent, intent.steps[0], { now: site.now() });
    const header = built.payload.headers['List-Unsubscribe'];
    assert.match(header, /^<https:\/\/shop\.example\.com\/api\/cms\/email\/waitlist\/unsubscribe\?t=/);
    assert.equal(built.payload.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    const blob = `${built.payload.html}\n${built.payload.text}`.toLowerCase();
    for (const word of FORBIDDEN) assert.equal(blob.includes(word), false, word);
    assert.match(built.payload.html, /Brass lamp/);
    assert.match(built.payload.text, /Brass lamp/);
    assert.match(built.payload.html, /https:\/\/shop\.example\.com\/products\/lamp/);
    assert.match(built.payload.text, /https:\/\/shop\.example\.com\/products\/lamp/);
    assert.match(built.payload.html, /\/email\/waitlist\/unsubscribe\?t=/);
    const link = new URL(header.slice(1, -1));
    const target = `${link.pathname.replace('/api/cms', '')}${link.search}`;
    const ask = await request(server.address().port, 'GET', target);
    assert.equal(ask.status, 200);
    assert.match(ask.body, /<form method="post"/);
    const first = await request(server.address().port, 'POST', target);
    assert.equal(first.status, 200);
    assert.equal(site.waitlist.list().some((row) => row.id === added.entry.id), false);
    const second = await request(server.address().port, 'POST', target);
    assert.equal(second.status, 200);
    assert.equal(second.body, first.body);
    assert.equal(site.waitlist.list().length, 0);
    const bad = await request(server.address().port, 'GET', '/email/waitlist/unsubscribe?t=not-a-token');
    assert.equal(bad.status, 400);
    const badPost = await request(server.address().port, 'POST', '/email/waitlist/unsubscribe?t=not-a-token');
    assert.equal(badPost.status, 400);
  } finally {
    await close(server);
    site.close();
  }
});

test('the feature off or the engine off adds no row', async () => {
  for (const options of [{ feature: false }, { active: false }]) {
    const site = await open(options);
    try {
      site.products.set('lamp', product('lamp', 'Brass lamp'));
      site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
      site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
      await site.settle();
      assert.equal(site.intents().length, 0);
      assert.equal((await site.tick()).sent, 0);
    } finally {
      site.close();
    }
  }
});

test('a product that is still not buyable adds no row', async () => {
  const site = await open();
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp', { availability: 'coming_soon', stockQty: 5 }));
    site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await site.settle();
    assert.equal(site.intents().length, 0);
  } finally {
    site.close();
  }
});

test('the same address on two products gets one mail that day and the other the next day', async () => {
  const site = await open();
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp'));
    site.products.set('mug', product('mug', 'Stone mug'));
    site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.waitlist.add({ productId: 'mug', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    site.events.emit('stock.changed', { productId: 'mug', prevQty: 0, qty: 3 });
    await site.settle();
    assert.equal(site.intents().length, 2);
    const first = await site.tick();
    assert.equal(first.sent, 1, JSON.stringify(site.intents()));
    assert.equal(site.engine.outbox.list().length, 1);
    assert.equal(site.waitlist.list().filter((row) => row.notifiedAt).length, 1);
    site.setNow(site.now() + DAY);
    const second = await site.tick();
    assert.equal(second.sent, 1, JSON.stringify(site.intents()));
    assert.equal(site.engine.outbox.list().length, 2);
    assert.equal(site.waitlist.list().filter((row) => row.notifiedAt).length, 2);
  } finally {
    site.close();
  }
});

test('the footer follows the mode the job runs under', async () => {
  const site = await open();
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp'));
    site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await site.settle();
    const intent = site.intents()[0];
    site.engine.mode = () => ({ mode: 'local', reason: 'not_linked' });
    const relayed = await site.api.renderer.render(intent, intent.steps[0], { now: site.now(), mode: 'engine' });
    assert.equal(relayed.payload.html.includes('{{preferencesUrl}}'), false);
    site.engine.mode = () => ({ mode: 'engine', reason: '' });
    const local = await site.api.renderer.render(intent, intent.steps[0], { now: site.now(), mode: 'local' });
    assert.match(local.payload.html, /\{\{\s*preferencesUrl\s*\}\}/);
  } finally {
    site.close();
  }
});

test('engine mode drops the CMS footer links; local mode keeps the waitlist link', async () => {
  const site = await open();
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp'));
    site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await site.settle();
    const intent = site.intents()[0];
    const local = await site.api.renderer.render(intent, intent.steps[0], { now: site.now() });
    assert.match(local.payload.html, /\/email\/waitlist\/unsubscribe\?t=/);
    assert.match(local.payload.html, /\{\{\s*preferencesUrl\s*\}\}/);
    assert.match(local.payload.html, /Sender:/);
    site.engine.mode = () => ({ mode: 'engine', reason: '' });
    const relayed = await site.api.renderer.render(intent, intent.steps[0], { now: site.now() });
    assert.equal(relayed.payload.html.includes('/email/waitlist/unsubscribe'), false);
    assert.equal(relayed.payload.html.includes('{{preferencesUrl}}'), false);
    assert.equal(relayed.payload.html.includes('Sender:'), false);
    assert.equal(relayed.payload.html.includes('You receive this email'), false);
    assert.match(relayed.payload.html, /Brass lamp/);
    assert.match(relayed.payload.html, /© \d{4}/);
    assert.match(relayed.payload.headers['List-Unsubscribe'], /\/email\/waitlist\/unsubscribe\?t=/);
  } finally {
    site.close();
  }
});

test('only the back-in-stock template may point its unsubscribe link at the CMS', () => {
  const design = resolveDesign({});
  const plain = generateSystemTemplate('back-in-stock', { design, language: 'en', siteName: 'Northwind Pantry' });
  const linked = generateSystemTemplate('back-in-stock', { design, language: 'en', siteName: 'Northwind Pantry', unsubscribeField: 'waitlistUnsubscribeUrl' });
  assert.match(plain.html, /href="\{\{unsubscribeUrl\}\}"/);
  assert.equal(plain.html.includes('waitlistUnsubscribeUrl'), false);
  assert.match(linked.html, /href="\{\{waitlistUnsubscribeUrl\}\}"/);
  assert.equal(linked.html.includes('{{unsubscribeUrl}}'), false);
  const values = { shopName: 'Northwind Pantry', shopUrl: 'https://shop.example.com', productName: 'Brass lamp', productUrl: 'https://shop.example.com/products/lamp' };
  for (const key of ['welcome', 'winback', 'review-request', 'campaign-base']) {
    const left = generateSystemTemplate(key, { design, language: 'en', siteName: 'Northwind Pantry' });
    const right = generateSystemTemplate(key, { design, language: 'en', siteName: 'Northwind Pantry', unsubscribeField: 'waitlistUnsubscribeUrl' });
    assert.equal(left.html, right.html, key);
    const renderedLeft = renderEmail(left, { identity: IDENTITY, design, values });
    const renderedRight = renderEmail(right, { identity: IDENTITY, design, values });
    assert.equal(renderedLeft.html, renderedRight.html, key);
    assert.equal(renderedLeft.text, renderedRight.text, key);
  }
});

test('a site address that is not https mints no unsubscribe link and no mail goes out', async () => {
  const site = await open({ origin: 'http://shop.example.com' });
  try {
    site.products.set('lamp', product('lamp', 'Brass lamp'));
    site.waitlist.add({ productId: 'lamp', email: 'ada@example.com', consentText: 'Tell me when it is back', now: site.now() });
    site.events.emit('stock.changed', { productId: 'lamp', prevQty: 0, qty: 5 });
    await site.settle();
    const result = await site.tick();
    assert.equal(result.sent || 0, 0);
    assert.equal(site.engine.outbox.list().length, 0);
  } finally {
    site.close();
  }
});
