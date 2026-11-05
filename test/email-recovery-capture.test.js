// Cart-recovery capture: one open intent per address, abandonment per provider, and no new file
// when the email engine is off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { api, browser, createProduct, docs, payStripe, shopSettings } from './_shop-harness.js';
import { withEmailSite } from './_email-site.js';
import { tickAt } from './_email-recovery.js';
import { emailIntentsPath, readIntents } from '../server/email/jobs.js';
import { eventsPath, parseEvents } from '../server/events.js';
import { CART_COOKIE, emptyCart, encodeCart, readCart } from '../server/shop/cart.js';

const SELLER = { legalName: 'Nordlys Handel AS', orgNumber: '123 456 780', address: 'Storgata 1', postal: '0001', city: 'Teststed', email: 'post@example.com' };
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

function cartOf(visitor) {
  const raw = visitor.jar.get(CART_COOKIE);
  return readCart({ headers: { cookie: raw ? `${CART_COOKIE}=${raw}` : '' } }, 'test-secret');
}

function rows(dataPath) {
  return readIntents(dataPath).items.filter((row) => row?.kind === 'cart-recovery');
}

async function ready(base, admin) {
  await shopSettings(base, admin, { checkout: { reminderConsent: true }, seller: SELLER });
  return createProduct(base, admin, { name: 'Lue', price: 300, stockQty: 50 });
}

test('a cart without ri or rs encodes as it did before those keys; a bad ri is dropped', () => {
  const secret = 'cookie-secret';
  const cart = {
    ...emptyCart(),
    items: [{ productId: 'p1', variantId: 'default', quantity: 2 }],
    codes: ['SUMMER'],
    country: 'NO',
    methodId: 'std',
    email: 'ada@example.com',
    consent: true,
  };
  assert.equal(
    encodeCart(cart, secret),
    'eyJpIjpbeyJwIjoicDEiLCJxIjoyfV0sImMiOlsiU1VNTUVSIl0sImNvIjoiTk8iLCJtIjoic3RkIiwiZSI6ImFkYUBleGFtcGxlLmNvbSIsImsiOjF9.mcC8ClS3KqHdZc13Wfm82wv84-BOfOHF',
  );
  const round = { ...cart, ri: 'int_abcdef01', rs: 1 };
  const back = readCart({ headers: { cookie: `${CART_COOKIE}=${encodeCart(round, secret)}` } }, secret);
  assert.equal(back.ri, 'int_abcdef01');
  assert.equal(back.rs, 1);
  const body = Buffer.from(JSON.stringify({ i: [{ p: 'p1', q: 1 }], ri: 'nope', rs: 9 })).toString('base64url');
  const sig = createHmac('sha256', `cart:${secret}`).update(body).digest('base64url').slice(0, 32);
  const dropped = readCart({ headers: { cookie: `${CART_COOKIE}=${body}.${sig}` } }, secret);
  assert.equal(dropped.ri, undefined);
  assert.equal(dropped.rs, undefined);
  assert.equal(encodeCart({ ...cart, ri: 'nope', rs: 9 }, secret), encodeCart(cart, secret));
});

test('(a) an address on /cart/options stays open at 59 idle minutes and is abandoned at 61, with ri on the cookie', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath }) => {
    const product = await ready(base, admin);
    const v = browser(base);
    assert.equal((await v.post('/cart/add', { product: product.id })).status, 303);
    await v.postJson('/cart/options', { email: 'idle@example.com', consent: true });
    const cart = cartOf(v);
    assert.match(cart.ri, /^int_[a-f0-9]{12}$/);
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    let tick = await tickAt(cms, last + 59 * MIN);
    assert.equal(tick.ran, true, JSON.stringify(tick));
    assert.equal(rows(dataPath)[0].status, 'open');
    assert.equal(rows(dataPath)[0].steps.length, 0);
    await tickAt(cms, last + 61 * MIN);
    const row = rows(dataPath)[0];
    assert.equal(row.status, 'abandoned');
    assert.equal(row.steps.length, 2);
    assert.ok(row.steps.every((step) => step.result === 'pending'));
    assert.equal(row.consent.ticked, true);
  });
});

test('(b) a PayPal checkout stays open until the hold plus 10 minutes, then abandoned with consent', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath }) => {
    const product = await ready(base, admin);
    const v = browser(base);
    await v.post('/cart/add', { product: product.id });
    const start = await v.post('/checkout', { provider: 'paypal', terms: '1', consent: '1', email: 'paypal@example.com' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const checkout = cms.shop.readCheckouts().find((row) => row.provider === 'paypal');
    const hold = Date.parse(checkout.holdExpiresAt);
    await tickAt(cms, hold + 10 * MIN);
    assert.equal(rows(dataPath)[0].status, 'open', 'not yet past the hold');
    await tickAt(cms, hold + 10 * MIN + 1000);
    const row = rows(dataPath)[0];
    assert.equal(row.status, 'abandoned');
    assert.equal(row.consent.ticked, true);
    assert.equal(row.provider, 'paypal');
    assert.equal(row.email, 'paypal@example.com');
  });
});

test('(c) a Stripe expiry with the address only on the session abandons an intent and sends no legacy reminder', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { reminderRequiresEmail: false } })).status, 200);
    const product = await ready(base, admin);
    const v = browser(base);
    await v.post('/cart/add', { product: product.id });
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', consent: '1' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const id = start.location.split('/').pop();
    const session = hub.sessions.get(id);
    session.status = 'expired';
    session.customerEmail = 'betaler@example.com';
    const notify = await fetch(`${base}/checkout/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkout.expired', id }) }).then((r) => r.json());
    assert.equal(notify.engine, true, JSON.stringify(notify));
    assert.equal(docs(hub, 'cart-reminder').length, 0);
    const row = rows(dataPath)[0];
    assert.equal(row.email, 'betaler@example.com');
    assert.equal(row.consent.ticked, true);
    assert.equal(row.status, 'abandoned');
    const abandoned = parseEvents(readFileSync(eventsPath(dataPath), 'utf8')).filter((event) => event.type === 'checkout.abandoned');
    assert.equal(abandoned.length, 1);
    assert.equal(abandoned[0].data.intentId, row.id);
    assert.equal(JSON.stringify(abandoned[0].data).includes('betaler@example.com'), false);
    await cms.emailState.settled();
  });
});

test('(d) a paid Stripe order closes the intent as converted and later ticks send nothing', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath, email }) => {
    const product = await ready(base, admin);
    const v = browser(base);
    await v.post('/cart/add', { product: product.id });
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', consent: '1', email: 'betalt@example.com' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    await payStripe(hub, v, start.location.split('/').pop());
    assert.equal(rows(dataPath)[0].status, 'converted');
    assert.equal(rows(dataPath)[0].closeReason, 'converted');
    const before = email.sends.filter((send) => send.kind === 'cart-recovery').length;
    await tickAt(cms, Date.now() + 10 * DAY);
    assert.equal(email.sends.filter((send) => send.kind === 'cart-recovery').length, before);
  });
});

test('(e) two browsers posting the same address leave one open intent', async () => {
  await withEmailSite(async ({ base, admin, dataPath }) => {
    const product = await ready(base, admin);
    const a = browser(base);
    const b = browser(base);
    await a.post('/cart/add', { product: product.id });
    await b.post('/cart/add', { product: product.id });
    await a.postJson('/cart/options', { email: 'samme@example.com', consent: true });
    await b.postJson('/cart/options', { email: 'samme@example.com', consent: true });
    const open = rows(dataPath).filter((row) => row.status === 'open');
    assert.equal(open.length, 1);
    assert.equal(open[0].email, 'samme@example.com');
  });
});

test('(f) an unticked box is stopped with a hash only, and the row is gone 31 days later', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath }) => {
    const product = await ready(base, admin);
    const v = browser(base);
    await v.post('/cart/add', { product: product.id });
    await v.postJson('/cart/options', { email: 'uten@example.com', consent: false });
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    await tickAt(cms, last + 61 * MIN);
    const row = rows(dataPath)[0];
    assert.equal(row.status, 'stopped');
    assert.equal(row.closeReason, 'no_consent');
    assert.match(row.emailHash, /^hmac:[0-9a-f]{32}$/);
    assert.equal(readFileSync(emailIntentsPath(dataPath), 'utf8').includes('uten@example.com'), false);
    const closed = Date.parse(row.closedAt);
    await tickAt(cms, closed + 30 * DAY);
    assert.equal(rows(dataPath).length, 1, '30 days is not yet past');
    await tickAt(cms, closed + 31 * DAY);
    assert.equal(rows(dataPath).length, 0);
  });
});

test('(g) legacy and unknown keep the old reminder and write no intent or ri', async () => {
  for (const mode of ['legacy', 'unknown']) {
    await withEmailSite(async ({ base, hub, admin, dataPath }) => {
      const product = await ready(base, admin);
      const v = browser(base);
      await v.post('/cart/add', { product: product.id });
      await v.post('/cart/options', { email: 'gammal@example.com', consent: '1' });
      assert.equal(cartOf(v).ri, undefined);
      assert.equal(cartOf(v).email, 'gammal@example.com');
      assert.equal(existsSync(emailIntentsPath(dataPath)), false);
      const start = await v.post('/checkout', { provider: 'stripe', terms: '1', consent: '1', email: 'gammal@example.com' });
      assert.equal(start.status, 303, `${mode} ${start.text.slice(0, 200)}`);
      const id = start.location.split('/').pop();
      hub.sessions.get(id).status = 'expired';
      const notify = await fetch(`${base}/checkout/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkout.expired', id }) }).then((r) => r.json());
      assert.equal(notify.reminded, true, `${mode} ${JSON.stringify(notify)}`);
      assert.equal(docs(hub, 'cart-reminder').length, 1);
      assert.equal(existsSync(emailIntentsPath(dataPath)), false);
      const listed = await api(base, admin, 'GET', '/email/recovery/intents');
      assert.equal(listed.status, 404);
      assert.equal(listed.data.code, 'disabled');
    }, { mode });
  }
});

test('the intents list shows a contactable address and masks one that is not', async () => {
  await withEmailSite(async ({ base, admin }) => {
    const product = await ready(base, admin);
    const yes = browser(base);
    const no = browser(base);
    await yes.post('/cart/add', { product: product.id });
    await no.post('/cart/add', { product: product.id });
    await yes.postJson('/cart/options', { email: 'ola@example.com', consent: true });
    await no.postJson('/cart/options', { email: 'kari@example.com', consent: false });
    const listed = await api(base, admin, 'GET', '/email/recovery/intents');
    assert.equal(listed.status, 200, JSON.stringify(listed.data));
    const byEmail = Object.fromEntries(listed.data.items.map((item) => [item.email, item]));
    assert.equal(byEmail['ola@example.com'].contactable, true);
    assert.equal(byEmail['k***@example.com'].contactable, false);
    assert.equal(listed.data.total, 2);
  });
});
