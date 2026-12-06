// The e-mail automations: double opt-in and welcome, the sign-up limits under a flood of bot sign-ups, review requests (the Google
// button never depends on a rating), win-back, the opt-out stop, the owner's settings routes and the dark default.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { api, employee } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { eligibility } from '../server/email/email-state.js';
import { readIntents } from '../server/email/jobs.js';

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
const DAY = 24 * 60 * 60_000;
const IDENTITY = { legalName: 'Nordlys Handel AS', orgNumber: '123456789', address: 'Testveien 1, 0150 Oslo', email: 'post@example.com' };
const GOOGLE = 'https://search.google.com/local/writereview?placeid=TESTPLACE123';

function post(base, url, body, headers = {}) {
  return fetch(`${base}${url}`, { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });
}

function row(cms, email) {
  return cms.shop.customers.get(email);
}

function confirmToken(html) {
  const m = /token=([A-Za-z0-9_.%-]+)/.exec(html || '');
  return m ? decodeURIComponent(m[1]) : '';
}

function sendsOf(email, kind) {
  return email.sends.filter((s) => s.kind === kind);
}

function outboxHtml(cms, kind) {
  const row = cms.emailEngine.outbox.list(20).find((item) => item.kind === kind);
  assert.ok(row, kind);
  return readFileSync(path.join(cms.emailEngine.outbox.dir, `${row.messageId.replace(/^local_/, '')}.html`), 'utf8');
}

/** The sender block, the automations' settings and their feature switches (an existing site starts with them off). */
async function setup(base, admin, automations = {}) {
  assert.equal((await api(base, admin, 'PUT', '/email/settings', { identity: IDENTITY })).status, 200);
  const features = await api(base, admin, 'GET', '/features');
  const set = { 'email.automations.welcome': true, 'email.automations.reviewRequest': true, 'email.automations.winback': true };
  const on = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  for (const [key, body] of Object.entries(automations)) {
    const res = await api(base, admin, 'PUT', `/email/automations/${key}`, body);
    assert.equal(res.status, 200, JSON.stringify(res.data));
  }
}

async function tick(cms, at = null) {
  await cms.emailState.settled();
  // The time is taken after the work started by events has written its rows.
  const now = at ?? Date.now();
  // The site's own scheduler may hold the e-mail lease for a moment (its boot tick): try again then.
  for (let i = 0; i < 50; i += 1) {
    const result = await cms.emailEngine.tick({ now });
    if (result.ran) return result;
    assert.equal(result.reason, 'busy', JSON.stringify(result));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the e-mail lease stayed busy');
}

const old = (days) => new Date(Date.now() - days * DAY).toISOString();

/** A paid order of `email` with one line per product id. */
function order(id, email, productIds, { days = 3, over = {} } = {}) {
  const at = old(days);
  return {
    id,
    number: String(2000 + Number(id.replace(/\D/g, '') || 0)),
    lines: productIds.map((pid, i) => ({ key: `${pid}|default`, productId: pid, variantId: 'default', name: `Vare ${pid}`, kind: 'physical', quantity: 1, rate: 25, unitGrossMinor: 10000, lineTotalMinor: 10000, taxMinor: 2000, fulfilledQty: 0, refundedQty: 0, i })),
    totalMinor: 10000 * productIds.length,
    currency: 'NOK',
    customerName: 'Kari Kunde',
    customerEmail: email,
    status: 'new',
    paymentProvider: 'stripe',
    paymentStatus: 'paid',
    createdAt: at,
    purchasedAt: at,
    ...over,
  };
}

/** A customer row with an eligible checkout consent (or `consent: 'unverified' | 'none'`). */
function customer(email, orderIds, { lastOrderDays = 3, consent = 'eligible', state = {} } = {}) {
  const at = old(lastOrderDays);
  const granted = { status: 'granted', at, source: 'checkout', text: 'Ja takk, send meg nyheter', textHash: 'sha256:abc' };
  return {
    id: `cus_${email.split('@')[0]}`,
    email,
    name: 'Kari Kunde',
    orderIds,
    totalSpentMinor: 10000,
    firstOrderAt: at,
    lastOrderAt: at,
    tags: [],
    note: '',
    sources: ['checkout'],
    consent: { marketing: consent === 'none' ? null : granted },
    emailState: consent === 'eligible' ? { evidence: { grade: 'checkout', at, textHash: 'sha256:abc' }, doubleOptIn: { required: false, confirmedAt: at }, ...state } : { ...state },
    createdAt: at,
    updatedAt: at,
  };
}

function seedShop({ products = [], orders = [], customers = [], intents = [] } = {}) {
  return (dataPath) => {
    mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(dataPath, 'cms', 'products.json'), JSON.stringify(products));
    writeFileSync(path.join(dataPath, 'cms', 'orders.json'), JSON.stringify(orders));
    writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify(customers));
    if (intents.length) {
      mkdirSync(path.join(dataPath, 'cms', 'email'), { recursive: true });
      writeFileSync(path.join(dataPath, 'cms', 'email', 'intents.json'), JSON.stringify({ version: 1, items: intents }));
    }
  };
}

const product = (id, over = {}) => ({ id, name: `Vare ${id}`, price: 100, reviewsEnabled: true, ...over });

test('(a) a newsletter sign-up gives one confirmation mail and no welcome; the GET page changes nothing; the POST confirms and one welcome follows', async () => {
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin, { welcome: { enabled: true } });
    assert.equal((await post(base, '/forms/frm_footer/submit', { email: 'kari@example.com', _cms_page: '/' })).status, 201);
    await tick(cms);
    assert.equal(sendsOf(email, 'double-opt-in').length, 1);
    assert.equal(sendsOf(email, 'welcome').length, 0, 'no welcome before the confirmation');
    const doiHtml = sendsOf(email, 'double-opt-in')[0].html;
    assert.match(doiHtml, /Avsender:/);
    assert.doesNotMatch(doiHtml, /\{\{\s*preferencesUrl\s*\}\}/);
    assert.doesNotMatch(doiHtml, /Du får denne e-posten/);
    const token = confirmToken(doiHtml);
    assert.ok(token);

    const files = ['cms/shop/customers.json', 'cms/email/signups.json'].map((f) => path.join(dataPath, f));
    const before = files.map((f) => (existsSync(f) ? readFileSync(f, 'utf8') : null));
    for (let i = 0; i < 2; i += 1) {
      const page = await fetch(`${base}/email/confirm?token=${encodeURIComponent(token)}`);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, /Bekreft påmeldingen/);
      assert.match(html, /class="btn block"/, 'the storefront look');
      assert.match(html, /noindex/);
    }
    assert.deepEqual(files.map((f) => (existsSync(f) ? readFileSync(f, 'utf8') : null)), before, 'a page view writes nothing');
    assert.equal(eligibility(row(cms, 'kari@example.com')), 'pending_doi');
    assert.equal(readIntents(dataPath).items.length, 0, 'no welcome row yet');

    assert.equal((await post(base, '/email/confirm', { token })).status, 200);
    assert.equal(eligibility(row(cms, 'kari@example.com')), 'eligible');
    await tick(cms);
    const welcome = sendsOf(email, 'welcome');
    assert.equal(welcome.length, 1);
    assert.equal(welcome[0].to.email, 'kari@example.com');
    assert.equal(welcome[0].consent.basis, 'consent');
    assert.notEqual(welcome[0].consent.grade, 'unverified');
    assert.equal(welcome[0].sender.legalName, IDENTITY.legalName);
    assert.doesNotMatch(welcome[0].html, /\{\{\s*unsubscribeUrl\s*\}\}/);
    assert.doesNotMatch(welcome[0].html, /Avsender:/);
    assert.match(welcome[0].html, /© \d{4}/);
    assert.match(welcome[0].ref, /^wel_[0-9a-f]{24}$/);
    assert.equal(welcome[0].ref.includes('kari'), false);
    assert.ok(row(cms, 'kari@example.com').emailState.automations.welcomeSentAt);

    // A second click, more ticks and a later tick send no second welcome.
    assert.equal((await post(base, '/email/confirm', { token })).status, 200);
    await tick(cms);
    await tick(cms, Date.now() + 10 * 60_000);
    assert.equal(sendsOf(email, 'welcome').length, 1);
  }, { mode: 'engine', siteSeed: SEED });
});

test('local mode keeps the CMS footer on the confirmation and the welcome', async () => {
  await withEmailSite(async ({ base, cms, admin }) => {
    await setup(base, admin, { welcome: { enabled: true } });
    assert.equal((await post(base, '/forms/frm_footer/submit', { email: 'lokal@example.com', _cms_page: '/' })).status, 201);
    await tick(cms);
    const doi = outboxHtml(cms, 'double-opt-in');
    assert.match(doi, /Avsender:/);
    assert.match(doi, /\{\{\s*preferencesUrl\s*\}\}/);
    assert.match(doi, /Du får denne e-posten/);
    const token = confirmToken(doi);
    assert.equal((await post(base, '/email/confirm', { token })).status, 200);
    await tick(cms);
    const welcome = outboxHtml(cms, 'welcome');
    assert.match(welcome, /\{\{\s*unsubscribeUrl\s*\}\}/);
    assert.match(welcome, /Avsender:/);
    assert.match(welcome, /Du får denne e-posten/);
  }, { mode: 'local', siteSeed: SEED });
});

test('(a) welcome off: a confirmed sign-up gets no welcome; the confirmation link works 7 days', async () => {
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin);
    await post(base, '/forms/frm_footer/submit', { email: 'ola@example.com' });
    await tick(cms);
    const token = confirmToken(sendsOf(email, 'double-opt-in')[0].html);
    assert.equal(cms.emailState.readDoiToken(token, Date.now() + 6 * DAY).ok, true);
    assert.equal(cms.emailState.readDoiToken(token, Date.now() + 8 * DAY).code, 'expired');
    assert.equal((await post(base, '/email/confirm', { token })).status, 200);
    await tick(cms);
    assert.equal(sendsOf(email, 'welcome').length, 0);
  }, { mode: 'engine', siteSeed: SEED });
});

test('(a) with the confirmation turned off a box form gets its welcome 5 minutes later', async () => {
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin, { welcome: { enabled: true } });
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { doubleOptIn: false } })).status, 200);
    assert.equal((await post(base, '/forms/frm_box/submit', { email: 'boks@example.com', samtykke: 'on' })).status, 201);
    await tick(cms);
    assert.equal(sendsOf(email, 'double-opt-in').length, 0);
    assert.equal(eligibility(row(cms, 'boks@example.com')), 'eligible');
    await tick(cms, Date.now() + 4 * 60_000);
    assert.equal(sendsOf(email, 'welcome').length, 0, 'not before 5 minutes');
    await tick(cms, Date.now() + 6 * 60_000);
    assert.equal(sendsOf(email, 'welcome').length, 1);
  }, { mode: 'engine', siteSeed: SEED });
});

test('(b, c) 50 bot sign-ups: at most 10 confirmation mails, one surge notice, recovery capacity untouched; one address 3 times a week gets one mail', async () => {
  await withEmailSite(async ({ base, origin, cms, admin, email, hub }) => {
    await setup(base, admin);
    email.quota = { s: 10, p1: 40 };
    const form = SEED.forms[0];
    for (let i = 0; i < 50; i += 1) {
      // A bot with a valid render time (the time trap does not catch it) from 50 addresses.
      const ts = cms.emailState.checkFormTs(cms.emailState.issueFormTs(Date.now() - 10_000));
      assert.equal(ts.valid && !ts.tooFast && !ts.tooOld, true);
      await cms.emailState.signup({ email: `bot${i}@example.com`, grade: 'form-label', form, page: '/', origin, consentGiven: true, strictDoi: true });
    }
    await cms.emailState.settled();
    assert.equal(email.used.s, 10, 'the sign-up class is capped at 10');
    assert.ok(sendsOf(email, 'double-opt-in').length >= 10);
    assert.equal(email.used.p1, 0, 'no recovery capacity used');
    assert.equal(email.quota.p1 - email.used.p1, 40);
    assert.equal(hub.formPosts.filter((p) => p._cms_form === 'Mange påmeldinger').length, 1, 'one surge notice');

    email.quota = null;
    // The same address signs up 3 times in a week: one confirmation mail is delivered (each mail the hub
    // accepts has its own ref and step; a repeat of the same step would be refused by the hub as a duplicate).
    for (let i = 0; i < 3; i += 1) {
      await post(base, '/forms/frm_footer/submit', { email: 'samme@example.com' });
      await cms.emailState.settled();
    }
    const delivered = new Set(sendsOf(email, 'double-opt-in').filter((s) => s.to.email === 'samme@example.com').map((s) => `${s.ref}:${s.step}`));
    assert.equal(delivered.size, 1);
    assert.equal(row(cms, 'samme@example.com').emailState.doubleOptIn.sends, 1);
  }, { mode: 'engine', siteSeed: SEED });
});

test('(d) a review request for an order with 2 review-enabled products has 2 product blocks; a repeat or a refund before it sends nothing', async () => {
  const seedData = seedShop({
    products: [product('p1'), product('p2'), product('p3', { reviewsEnabled: false })],
    orders: [order('w1', 'kari@example.test', ['p1', 'p2', 'p3']), order('w2', 'per@example.test', ['p1'])],
    customers: [customer('kari@example.test', ['w1']), customer('per@example.test', ['w2'])],
  });
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin);
    cms.events.emit('review.request_due', { orderId: 'w1', productIds: ['p1', 'p2', 'p3'] });
    await tick(cms);
    const sent = sendsOf(email, 'review-request');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to.email, 'kari@example.test');
    assert.equal((sent[0].html.match(/rating=5/g) || []).length, 2, 'two product blocks');
    for (let n = 1; n <= 5; n += 1) assert.equal((sent[0].html.match(new RegExp(`rating=${n}"`, 'g')) || []).length, 2);
    assert.equal(sent[0].html.includes('Vare p3'), false, 'reviews off for p3');
    assert.deepEqual(row(cms, 'kari@example.test').emailState.automations.reviewRequestedOrderIds, ['w1']);

    cms.events.emit('review.request_due', { orderId: 'w1', productIds: [] });
    await tick(cms);
    assert.equal(sendsOf(email, 'review-request').length, 1, 'one request per order');

    // Refunded before the request went out: nothing.
    cms.events.emit('review.request_due', { orderId: 'w2', productIds: ['p1'] });
    await cms.emailState.settled();
    const orders = JSON.parse(readFileSync(path.join(dataPath, 'cms', 'orders.json'), 'utf8'));
    orders.find((o) => o.id === 'w2').paymentStatus = 'refunded';
    writeFileSync(path.join(dataPath, 'cms', 'orders.json'), JSON.stringify(orders));
    await tick(cms);
    assert.equal(sendsOf(email, 'review-request').length, 1);
    const w2 = readIntents(dataPath).items.find((r) => r.orderId === 'w2');
    assert.deepEqual([w2.status, w2.closeReason], ['stopped', 'refunded']);
  }, { mode: 'engine', siteSeed: SEED, seedData });
});

test('(d) a review request leaves out a fully refunded line and sends nothing for an unpaid order', async () => {
  const partial = order('w1', 'delvis@example.test', ['p1', 'p2'], { over: { paymentStatus: 'partially_refunded' } });
  partial.lines[0].refundedQty = 1;
  const seedData = seedShop({
    products: [product('p1'), product('p2', { reviewsEnabled: false })],
    orders: [partial, order('w2', 'ubetalt@example.test', ['p1'], { over: { paymentStatus: 'pending' } })],
    customers: [customer('delvis@example.test', ['w1']), customer('ubetalt@example.test', ['w2'])],
  });
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin);
    cms.events.emit('review.request_due', { orderId: 'w1' });
    cms.events.emit('review.request_due', { orderId: 'w2' });
    await tick(cms);
    assert.equal(sendsOf(email, 'review-request').length, 0, 'the only review-enabled line was refunded; the other order is unpaid');
    const rows = readIntents(dataPath).items;
    assert.equal(rows.find((r) => r.orderId === 'w2').closeReason, 'unpaid');
    assert.equal(rows.find((r) => r.orderId === 'w1').closeReason, 'nothing_to_review');
  }, { mode: 'engine', siteSeed: SEED, seedData });
});

test('(e) the Google review button is in every review request when the link is set, whatever the products and ratings', async () => {
  const seedData = seedShop({
    products: [product('p1'), product('p2'), product('p3'), product('p4', { reviewsEnabled: false })],
    orders: [order('w0', 'a@example.test', ['p4']), order('w1', 'b@example.test', ['p1']), order('w2', 'c@example.test', ['p1', 'p2']), order('w3', 'd@example.test', ['p1', 'p2', 'p3'])],
    customers: [customer('a@example.test', ['w0']), customer('b@example.test', ['w1']), customer('c@example.test', ['w2']), customer('d@example.test', ['w3'])],
  });
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin, { reviewRequest: { googleReviewUrl: GOOGLE } });
    for (const id of ['w0', 'w1', 'w2', 'w3']) cms.events.emit('review.request_due', { orderId: id });
    await tick(cms);
    const sent = sendsOf(email, 'review-request');
    assert.equal(sent.length, 4, 'an order with no reviewable product still gets the Google button');
    for (const mail of sent) assert.ok(mail.html.includes('placeid=TESTPLACE123'), mail.to.email);
    assert.deepEqual(sent.map((m) => (m.html.match(/rating=1"/g) || []).length).sort(), [0, 1, 2, 3]);
  }, { mode: 'engine', siteSeed: SEED, seedData });
  // No code path reads a rating to decide the Google button.
  const source = readFileSync(new URL('../server/email/automations.js', import.meta.url), 'utf8');
  for (const line of source.split('\n').filter((l) => /googleReviewUrl/.test(l))) assert.equal(/rating|stars?\b/i.test(line), false, line.trim());
  const templates = readFileSync(new URL('../server/email/brand-templates.js', import.meta.url), 'utf8');
  for (const line of templates.split('\n').filter((l) => /googleReviewUrl/.test(l))) assert.equal(/rating|stars?\b/i.test(line), false, line.trim());
});

test('(f) win-back: a customer whose last order is 91 days old gets one, and none the next day; unverified, no consent or an open cart reminder get none', async () => {
  const seedData = seedShop({
    products: [product('p1')],
    orders: [order('w1', 'tapt@example.test', ['p1'], { days: 91 }), order('w2', 'uverifisert@example.test', ['p1'], { days: 91 }), order('w3', 'nei@example.test', ['p1'], { days: 91 }), order('w4', 'kurv@example.test', ['p1'], { days: 91 }), order('w5', 'ny@example.test', ['p1'], { days: 30 })],
    customers: [
      customer('tapt@example.test', ['w1'], { lastOrderDays: 91 }),
      customer('uverifisert@example.test', ['w2'], { lastOrderDays: 91, consent: 'unverified' }),
      customer('nei@example.test', ['w3'], { lastOrderDays: 91, consent: 'none' }),
      customer('kurv@example.test', ['w4'], { lastOrderDays: 91 }),
      customer('ny@example.test', ['w5'], { lastOrderDays: 30 }),
    ],
    intents: [{ id: 'int_000000000001', kind: 'cart-recovery', email: 'kurv@example.test', status: 'in_sequence', createdAt: old(1), steps: [{ i: 0, dueAt: new Date(Date.now() + DAY).toISOString(), result: 'pending' }] }],
  });
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin, { winback: { enabled: true } });
    // Day 1 is yesterday and day 2 today, so both ticks fall inside the engine's 24 hours of a good hub answer.
    const now = Date.now() - DAY;
    assert.deepEqual(await cms.emailEngine.runDaily('10:00', { now }), { ran: true, handlers: 1 });
    await tick(cms, now + 60_000);
    const sent = sendsOf(email, 'winback');
    assert.deepEqual(sent.map((s) => s.to.email), ['tapt@example.test']);
    assert.match(sent[0].html, /Vare p1/, 'the last product');
    assert.match(sent[0].text, /\d{2}\.\d{2}\.\d{4}/, 'the last order date');
    assert.ok(row(cms, 'tapt@example.test').emailState.automations.winbackSentAt);
    await cms.emailEngine.runDaily('10:00', { now: now + DAY });
    await tick(cms, now + DAY + 60_000);
    assert.equal(sendsOf(email, 'winback').length, 1, 'none the next day');
    assert.equal(readIntents(dataPath).items.filter((r) => r.kind === 'winback').length, 1);
  }, { mode: 'engine', siteSeed: SEED, seedData });
});

test('(f) win-back sends at most maxPerDay a day, oldest last order first', async () => {
  const seedData = seedShop({
    products: [product('p1')],
    orders: [order('w1', 'en@example.test', ['p1'], { days: 120 }), order('w2', 'to@example.test', ['p1'], { days: 100 })],
    customers: [customer('en@example.test', ['w1'], { lastOrderDays: 120 }), customer('to@example.test', ['w2'], { lastOrderDays: 100 })],
  });
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await setup(base, admin, { winback: { enabled: true, maxPerDay: 1 } });
    const now = Date.now() - DAY;
    await cms.emailEngine.runDaily('10:00', { now });
    await tick(cms, now + 60_000);
    assert.deepEqual(sendsOf(email, 'winback').map((s) => s.to.email), ['en@example.test']);
    await cms.emailEngine.runDaily('10:00', { now: now + DAY });
    await tick(cms, now + DAY + 60_000);
    assert.deepEqual(sendsOf(email, 'winback').map((s) => s.to.email), ['en@example.test', 'to@example.test']);
  }, { mode: 'engine', siteSeed: SEED, seedData });
});

test('(g) every automation stops on an opt-out (on the contact or in the hub\'s record)', async () => {
  const suppressed = { suppression: { scope: 'marketing', source: 'unsubscribe-link', at: old(1) } };
  const seedData = seedShop({
    products: [product('p1')],
    orders: [order('w1', 'av@example.test', ['p1'], { days: 91 }), order('w2', 'hub@example.test', ['p1'])],
    customers: [customer('av@example.test', ['w1'], { lastOrderDays: 91, state: suppressed }), customer('hub@example.test', ['w2'])],
  });
  await withEmailSite(async ({ base, cms, admin, email, dataPath, hub }) => {
    await setup(base, admin, { welcome: { enabled: true }, winback: { enabled: true } });
    // Welcome: a confirmed sign-up that opts out before its welcome goes.
    await post(base, '/forms/frm_footer/submit', { email: 'velkommen@example.com' });
    await tick(cms);
    const token = confirmToken(sendsOf(email, 'double-opt-in')[0].html);
    await post(base, '/email/confirm', { token });
    await cms.emailState.settled();
    cms.shop.customers.patchEmail('velkommen@example.com', suppressed);
    // Review request and win-back for the suppressed contact; a review request for an address in the hub's record.
    cms.events.emit('review.request_due', { orderId: 'w1' });
    hub.email.suppressions.push({ email: 'hub@example.test', scope: 'marketing', source: 'unsubscribe-link', at: new Date().toISOString(), updatedAt: new Date().toISOString() });
    cms.events.emit('review.request_due', { orderId: 'w2' });
    await cms.emailEngine.runDaily('10:00', { now: Date.now() });
    await tick(cms);
    for (const kind of ['welcome', 'review-request', 'winback']) assert.equal(sendsOf(email, kind).length, 0, kind);
    const rows = readIntents(dataPath).items.filter((r) => r.kind !== 'cart-recovery');
    assert.ok(rows.length >= 3, JSON.stringify(rows.map((r) => r.kind)));
    for (const r of rows) assert.deepEqual([r.kind, r.status, r.closeReason], [r.kind, 'stopped', 'unsubscribed'], JSON.stringify(r));
  }, { mode: 'engine', siteSeed: SEED, seedData });
});

test('owner routes: GET/PUT /email/automations/:key validate their fields and are owner-only', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    const view = await api(base, admin, 'GET', '/email/automations/winback');
    assert.equal(view.status, 200);
    assert.deepEqual(view.data.settings, { enabled: false, afterDays: 90, maxPerDay: 20, repeatAfterDays: 180, discount: null });
    assert.deepEqual(view.data.counts, { open: 0, sent: 0, stopped: 0, paused: 0 });
    assert.equal((await api(base, admin, 'GET', '/email/automations/campaign')).status, 404);
    assert.equal((await api(base, admin, 'PUT', '/email/automations/welcome', { afterDays: 3 })).data.code, 'unknown_fields');
    assert.equal((await api(base, admin, 'PUT', '/email/automations/winback', { enabled: 'yes' })).data.code, 'bad_value');
    assert.equal((await api(base, admin, 'PUT', '/email/automations/reviewRequest', { googleReviewUrl: 'https://evil.example/review' })).data.code, 'bad_google_review_url');
    const put = await api(base, admin, 'PUT', '/email/automations/reviewRequest', { googleReviewUrl: GOOGLE });
    assert.equal(put.status, 200);
    assert.equal(put.data.settings.googleReviewUrl, GOOGLE);
    assert.ok(cms.settingsSpec.readState().editedAt['email.reviewRequest'], 'a later spec leaves the owner\'s change alone');
    const cleared = await api(base, admin, 'PUT', '/email/automations/reviewRequest', { googleReviewUrl: '' });
    assert.equal(cleared.data.settings.googleReviewUrl, '');
    assert.equal('googleReviewUrl' in (await api(base, admin, 'GET', '/email/settings')).data.reviewRequest, false);
    const staff = await employee(base, admin);
    assert.equal((await api(base, staff, 'GET', '/email/automations/welcome')).status, 403);
  }, { mode: 'engine', siteSeed: SEED });
});

for (const mode of ['legacy', 'unknown']) {
  test(`dark in ${mode} mode: no automation runs, no e-mail file, the routes answer 404 disabled and the forms runtime has no privacy line`, async () => {
    await withEmailSite(async ({ base, admin, cms, dataPath }) => {
      await post(base, '/forms/frm_footer/submit', { email: 'kari@example.com' });
      cms.events.emit('review.request_due', { orderId: 'w1' });
      await cms.emailState.settled();
      // The engine keeps its own mode file in legacy mode; nothing of the automations or sign-ups is written.
      for (const name of ['intents.json', 'signups.json', 'state-meta.json']) assert.equal(existsSync(path.join(dataPath, 'cms', 'email', name)), false, name);
      if (mode === 'unknown') assert.equal(existsSync(path.join(dataPath, 'cms', 'email')), false);
      for (const url of ['/email/automations/welcome', '/email/privacy-notice']) {
        const res = await api(base, admin, 'GET', url);
        assert.deepEqual([res.status, res.data.code], [404, 'disabled'], url);
      }
      const script = await (await fetch(`${base}/forms-runtime.js`)).text();
      assert.equal(script.includes('data-cms-privacy-line'), false);
      assert.equal(cms.emailEngine.hasDaily('10:00'), false, 'no daily win-back slot');
    }, { mode, siteSeed: SEED });
  });
}
