// Click attribution, the order fields, and the recovery report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { SITE_KEY, api, browser, createProduct, emailBlock, fakeHub, listen, login, payStripe, shopSettings } from './_shop-harness.js';
import { KEY, withEmailSite } from './_email-site.js';
import { quietScheduler, tickAt } from './_email-recovery.js';
import { clickToken } from '../server/email/attribution.js';
import { emailSecretPath } from '../server/email/secrets.js';
import { emailIntentsPath, readIntents } from '../server/email/jobs.js';
import { emailKeyPath } from '../server/email/key.js';
import { hubTarget } from '../server/hub-credential.js';
import { cmsSecretsDir } from '../server/secret.js';
import createCmsRoutes from '../server/routes.js';
import { normalizeOrder } from '../server/orders.js';
import { CART_COOKIE, readCart } from '../server/shop/cart.js';

const MARKETING_OK = encodeURIComponent(JSON.stringify({ v: 1, analytics: false, marketing: true, embeds: [] }));
const SELLER = { legalName: 'Nordlys Handel AS', orgNumber: '123 456 780', address: 'Storgata 1', postal: '0001', city: 'Teststed', email: 'post@example.com' };
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ORDER_BEFORE = '{"number":"1001","test":false,"lines":[],"subtotalMinor":0,"discountMinor":0,"shippingMinor":0,"taxMinor":0,"totalMinor":10000,"amountPaidMinor":0,"refundedMinor":0,"discounts":[],"taxLines":[],"shippingMethod":null,"giftcardPayments":[],"fulfillment":{"status":"unfulfilled","shipments":[]},"refunds":[],"documents":[],"events":[],"country":"","consent":false,"bookingIds":[],"subscriptionId":"","downloadIds":[],"id":"ord_1","customerName":"Ada","customerEmail":"ada@example.com","customerPhone":"","productId":"","productName":"Lue","quantity":1,"amount":100,"currency":"NOK","purchasedAt":"2026-11-01T00:00:00.000Z","customNote":"","additions":[],"additionalServices":[],"status":"new","preset":"normal","bookingFrom":"","bookingTo":"","shippingAddress":{"line":"","postal":"","city":"","country":""},"paymentProvider":"stripe","paymentStatus":"paid","paymentRef":"","checkoutRef":"","providerCheckoutId":"","stripeCustomerId":"","createdAt":"2026-11-01T00:00:00.000Z","updatedAt":"2026-11-01T00:00:00.000Z","touch":{"first":{"source":"ad"},"last":{"source":"ad"}}}';

function cartOf(visitor) {
  const raw = visitor.jar.get(CART_COOKIE);
  return readCart({ headers: { cookie: raw ? `${CART_COOKIE}=${raw}` : '' } }, 'test-secret');
}

function rows(dataPath) {
  return readIntents(dataPath).items.filter((row) => row?.kind === 'cart-recovery');
}

test('an order without attribution normalizes as before, and attribution keeps touch', () => {
  const raw = {
    id: 'ord_1',
    number: '1001',
    customerName: 'Ada',
    customerEmail: 'ada@example.com',
    productName: 'Lue',
    amount: 100,
    currency: 'NOK',
    createdAt: '2026-11-01T00:00:00.000Z',
    totalMinor: 10000,
    paymentStatus: 'paid',
    paymentProvider: 'stripe',
    touch: { first: { source: 'ad' }, last: { source: 'ad' } },
  };
  assert.equal(JSON.stringify(normalizeOrder(raw)), ORDER_BEFORE);
  const both = normalizeOrder({
    ...raw,
    attribution: { email: { src: 'cart-recovery', ref: 'int_abcdef012345', step: 0, method: 'click', at: '2026-11-01T00:00:00.000Z' } },
  });
  assert.deepEqual(both.touch, { first: { source: 'ad' }, last: { source: 'ad' } });
  assert.deepEqual(both.attribution.email, { src: 'cart-recovery', ref: 'int_abcdef012345', step: 0, method: 'click', at: '2026-11-01T00:00:00.000Z' });
});

test('(a) a click token rejects an outside host, redirects a relative path, and 404s without a secret', async () => {
  await withEmailSite(async ({ base, cms }) => {
    const secrets = cms.emailEngine.secrets;
    const evil = await fetch(`${base}/email/c/${clickToken(secrets, { src: 'cart-recovery', ref: 'int_x', step: 0, u: 'https://evil.example/x' })}`);
    assert.equal(evil.status, 400);
    assert.equal((await evil.json()).code, 'bad_target');

    const token = clickToken(secrets, { src: 'cart-recovery', ref: 'int_x', step: 0, u: '/handlekurv' });
    const go = await fetch(`${base}/email/c/${token}`, { redirect: 'manual' });
    assert.equal(go.status, 303);
    assert.match(go.headers.get('location') || '', /\/handlekurv$/);
    assert.doesNotMatch(go.headers.get('set-cookie') || '', /asoldi_em=/, 'no attribution cookie without a marketing choice');
    const consent = encodeURIComponent(JSON.stringify({ v: 1, analytics: false, marketing: true, embeds: [] }));
    const granted = await fetch(`${base}/email/c/${token}`, { redirect: 'manual', headers: { cookie: `cms_consent=${consent}` } });
    assert.equal(granted.status, 303);
    assert.match(granted.headers.get('set-cookie') || '', /asoldi_em=/);
    assert.match(go.headers.get('cache-control') || '', /no-store/);

    const altered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;
    const bad = await fetch(`${base}/email/c/${altered}`);
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, 'bad_token');
  });

  await withEmailSite(async ({ base, dataPath }) => {
    const missing = await fetch(`${base}/email/c/not-a-token`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'disabled');
    assert.equal(existsSync(emailSecretPath(dataPath)), false);
  }, { mode: 'legacy' });
});

test('add puts the product in the cart cookie', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    await shopSettings(base, admin, { seller: SELLER });
    const product = await createProduct(base, admin, { name: 'Lue', price: 300, stockQty: 20 });
    const token = clickToken(cms.emailEngine.secrets, { src: 'cart-recovery', ref: 'int_add', step: 0, u: '/handlekurv', add: product.id });
    const v = browser(base);
    const go = await v.get(`/email/c/${token}`);
    assert.equal(go.status, 303);
    const cart = cartOf(v);
    assert.equal(cart.items.length, 1);
    assert.equal(cart.items[0].productId, product.id);
    assert.equal(cart.items[0].variantId, 'default');
    assert.equal(cart.items[0].quantity, 1);
  });
});

test('(c) a click is method click, a recent send is email-match, and 8 days is none', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath }) => {
    await shopSettings(base, admin, { checkout: { reminderConsent: true }, seller: SELLER });
    const product = await createProduct(base, admin, { name: 'Lue', price: 300, stockQty: 50 });
    const token = clickToken(cms.emailEngine.secrets, { src: 'cart-recovery', ref: 'int_click', step: 0, u: '/handlekurv' });
    const v = browser(base);
    v.jar.set('cms_consent', MARKETING_OK);
    assert.equal((await v.get(`/email/c/${token}`)).status, 303);
    await v.post('/cart/add', { product: product.id });
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'klikk@example.com', consent: '1' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    await payStripe(hub, v, start.location.split('/').pop());
    const clicked = (await api(base, admin, 'GET', '/orders')).data.find((order) => order.customerEmail === 'klikk@example.com');
    assert.equal(clicked.attribution.email.method, 'click');
    assert.equal(clicked.attribution.email.src, 'cart-recovery');
    assert.equal(clicked.attribution.email.step, 0);

    assert.equal((await api(base, admin, 'PUT', '/email/settings', { recovery: { steps: [{ delayMinutes: 30 }] } })).status, 200);
    const mailed = browser(base);
    await mailed.post('/cart/add', { product: product.id });
    await mailed.get('/cart');
    await mailed.postJson('/cart/options', { email: 'match@example.com', consent: true });
    const last = Date.parse(rows(dataPath).find((row) => row.email === 'match@example.com').lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 31 * MIN);
    const other = browser(base);
    await other.post('/cart/add', { product: product.id });
    const again = await other.post('/checkout', { provider: 'stripe', terms: '1', email: 'match@example.com', consent: '1' });
    await payStripe(hub, other, again.location.split('/').pop());
    const matched = (await api(base, admin, 'GET', '/orders')).data.find((order) => order.customerEmail === 'match@example.com');
    assert.equal(matched.attribution.email.method, 'email-match');
    assert.equal(matched.attribution.email.src, 'cart-recovery');
    const matchedIntent = rows(dataPath).find((row) => row.email === 'match@example.com');
    assert.equal(matched.attribution.email.ref, matchedIntent.id);
    assert.equal(matchedIntent.status, 'recovered', 'an order matched by address after a send closes the intent as recovered');

    await quietScheduler(cms);
    const week = new Date(Date.now() - 7 * DAY + MIN).toISOString();
    const eight = new Date(Date.now() - 8 * DAY).toISOString();
    const data = readIntents(dataPath);
    for (const [id, email, sentAt] of [['int_week', 'uke@example.com', week], ['int_eight', 'atte@example.com', eight]]) {
      data.items.push({
        id,
        kind: 'cart-recovery',
        email,
        status: 'done',
        createdAt: sentAt,
        consent: { ticked: true },
        steps: [{ i: 0, result: 'sent', sentAt, dueAt: sentAt }],
      });
    }
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify(data));
    for (const email of ['uke@example.com', 'atte@example.com']) {
      const buyer = browser(base);
      await buyer.post('/cart/add', { product: product.id });
      const pay = await buyer.post('/checkout', { provider: 'stripe', terms: '1', email, consent: '1' });
      await payStripe(hub, buyer, pay.location.split('/').pop());
    }
    const orders = (await api(base, admin, 'GET', '/orders')).data;
    assert.equal(orders.find((order) => order.customerEmail === 'uke@example.com').attribution.email.method, 'email-match');
    assert.equal(orders.find((order) => order.customerEmail === 'atte@example.com').attribution, undefined);
  });
});

test('(d) paying through the step-0 recover link closes the intent as recovered', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath }) => {
    await shopSettings(base, admin, { checkout: { reminderConsent: true }, seller: SELLER });
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { recovery: { steps: [{ delayMinutes: 30 }] } })).status, 200);
    const product = await createProduct(base, admin, { name: 'Lue', price: 300, stockQty: 50 });
    const v = browser(base);
    v.jar.set('cms_consent', MARKETING_OK);
    await v.post('/cart/add', { product: product.id });
    await v.get('/cart');
    await v.postJson('/cart/options', { email: 'tilbake@example.com', consent: true });
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 31 * MIN);
    const html = hub.email.sends.filter((send) => send.kind === 'cart-recovery').at(-1).html;
    const token = decodeURIComponent(html.match(/cart\/recover\?token=([^"&]+)/)[1]);
    assert.equal((await v.get(`/cart/recover?token=${encodeURIComponent(token)}`)).status, 303);
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'tilbake@example.com', consent: '1' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    await payStripe(hub, v, start.location.split('/').pop());
    const intent = rows(dataPath)[0];
    assert.equal(intent.status, 'recovered');
    const order = (await api(base, admin, 'GET', '/orders')).data.find((row) => row.customerEmail === 'tilbake@example.com');
    assert.equal(order.attribution.email.src, 'cart-recovery');
    assert.equal(order.attribution.email.ref, intent.id);
    assert.equal(order.attribution.email.step, 0);
    assert.equal(order.attribution.email.method, 'click');
  });
});

test('(e) the recovery report matches the 41 / 21 / 5 fixture', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath }) => {
    await quietScheduler(cms);
    await shopSettings(base, admin, { seller: SELLER });
    const at = '2026-06-15T12:00:00.000Z';
    const from = '2026-06-01T00:00:00.000Z';
    const to = '2026-06-30T23:59:59.000Z';
    const minor = 32900;
    async function order(step, method) {
      const made = await api(base, admin, 'POST', '/orders', {
        customerName: 'Kari',
        customerEmail: `rapport-${step}-${method}@example.com`,
        productName: 'Lue',
        totalMinor: minor,
        paymentStatus: 'paid',
        paymentProvider: 'stripe',
        attribution: { email: { src: 'cart-recovery', ref: '', step, method, at } },
      });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      return made.data.id;
    }
    const clickIds = [];
    for (let i = 0; i < 4; i += 1) clickIds.push(await order(0, 'click'));
    const matchId = await order(1, 'email-match');
    const step = (i, extra = {}) => ({ i, delayMinutes: 30, template: 'cart-recovery-1', discount: null, dueAt: at, result: 'pending', attempts: 0, retryAt: '', sentAt: '', messageId: '', tokenHash: '', discountId: '', clickedAt: '', lastError: '', ...extra });
    const sent = (i, extra = {}) => step(i, { result: 'sent', sentAt: at, ...extra });
    const baseRow = (id, extra) => ({
      id,
      kind: 'cart-recovery',
      email: `${id}@example.com`,
      emailHash: '',
      name: '',
      language: 'nb',
      consent: { ticked: true, at, source: 'checkout-checkbox', textHash: '' },
      origin: 'cart',
      provider: '',
      checkoutRef: '',
      cart: { items: [], codes: [], giftcards: [], country: 'NO', methodId: '' },
      priced: { currency: 'nok', totalMinor: minor, lines: [] },
      status: 'done',
      pausedReason: '',
      createdAt: at,
      updatedAt: at,
      lastActivityAt: at,
      abandonedAt: at,
      steps: [],
      closedAt: '',
      closeReason: '',
      orderId: '',
      test: false,
      ...extra,
    });
    const items = [];
    for (let i = 0; i < 18; i += 1) {
      items.push(baseRow(`int_hash${i}`, {
        email: '',
        emailHash: `hmac:${'ab'.repeat(16)}`,
        status: 'stopped',
        closeReason: 'no_consent',
        closedAt: new Date().toISOString(),
        consent: { ticked: false, at, source: 'checkout-checkbox', textHash: '' },
      }));
    }
    for (let i = 0; i < 2; i += 1) items.push(baseRow(`int_wait${i}`, { status: 'abandoned', steps: [step(0)] }));
    for (let i = 0; i < 7; i += 1) {
      const recovered = i < 4;
      items.push(baseRow(`int_one${i}`, {
        status: recovered ? 'recovered' : 'done',
        closeReason: recovered ? 'recovered' : 'sent',
        orderId: recovered ? clickIds[i] : '',
        steps: [sent(0, { clickedAt: at })],
      }));
    }
    for (let i = 0; i < 14; i += 1) {
      const recovered = i === 0;
      items.push(baseRow(`int_two${i}`, {
        status: recovered ? 'recovered' : 'done',
        closeReason: recovered ? 'recovered' : 'sent',
        orderId: recovered ? matchId : '',
        steps: [sent(0), sent(1, i < 2 ? { clickedAt: at } : {})],
      }));
    }
    items.push(baseRow('int_testrow', { test: true, status: 'abandoned' }));
    items.push(baseRow('int_outside', { status: 'abandoned', abandonedAt: '2026-05-01T00:00:00.000Z' }));
    const stored = readIntents(dataPath);
    stored.items = items;
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify(stored));
    const report = await api(base, admin, 'GET', `/email/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    assert.equal(report.status, 200, JSON.stringify(report.data));
    const recovery = report.data.recovery;
    assert.equal(recovery.abandoned, 41);
    assert.equal(recovery.emailable, 23);
    assert.equal(recovery.contacted, 21);
    assert.equal(recovery.recovered, 5);
    assert.equal(recovery.recoveryRate, 0.238);
    assert.equal(recovery.recoveredRevenueMinor, 5 * minor);
    assert.deepEqual(recovery.byStep, [
      { step: 0, sent: 21, clicked: 7, recovered: 4, revenueMinor: 4 * minor },
      { step: 1, sent: 14, clicked: 2, recovered: 1, revenueMinor: minor },
    ]);
    assert.deepEqual(recovery.byMethod, { click: 4, 'email-match': 1 });
    assert.equal(report.data.hub, null);
    assert.equal(report.data.from, from);
    assert.equal(report.data.to, to);
  });
});

test('(f) a click token still redirects after a restart with another admin secret', async () => {
  process.env.CMS_DEV_ECOMMERCE = '1';
  const hub = fakeHub();
  hub.state.siteConfig = { name: 'Testbutikk', features: { ecommerce: true, emailMarketing: true }, email: emailBlock() };
  hub.state.email.key = KEY;
  hub.state.email.keyId = 'ek_1';
  hub.state.email.seq = 1;
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-click-restart-'));
  mkdirSync(cmsSecretsDir(dataPath), { recursive: true });
  writeFileSync(emailKeyPath(dataPath), JSON.stringify({ version: 1, hubOrigin: hubTarget(hubUrl).origin, committed: { keyId: 'ek_1', key: KEY, committedAt: new Date().toISOString() }, previous: null, pending: null, lastRequestAt: '' }));
  const servers = [];
  const routers = [];
  async function boot(adminSecret) {
    const app = express();
    app.use(express.json());
    const router = createCmsRoutes({ dataPath, hubUrl, siteKey: SITE_KEY, adminSecret, hubEnroll: false });
    app.use('/api/cms', router);
    const server = await listen(app);
    servers.push(server);
    routers.push(router);
    const base = `http://127.0.0.1:${server.address().port}/api/cms`;
    await router.cms.hubConfig.get({ fresh: true });
    return { base, router };
  }
  try {
    const first = await boot('test-secret');
    const token = clickToken(first.router.cms.emailEngine.secrets, { src: 'cart-recovery', ref: 'int_keep', step: 0, u: '/handlekurv' });
    first.router.cms.scheduler.stop();
    const second = await boot('other-secret');
    const go = await fetch(`${second.base}/email/c/${token}`, { redirect: 'manual' });
    assert.equal(go.status, 303);
    assert.match(go.headers.get('location') || '', /\/handlekurv$/);
    assert.equal(existsSync(emailSecretPath(dataPath)), true);
  }
  finally {
    for (const router of routers) router.cms.scheduler.stop();
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    await new Promise((resolve) => hubServer.close(resolve));
    rmSync(dataPath, { recursive: true, force: true });
  }
});
