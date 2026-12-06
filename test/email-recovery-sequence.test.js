// The recovery sequence: two steps, a discount, a retry, and a send for every provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, browser, createProduct, payStripe, shopSettings } from './_shop-harness.js';
import { withEmailSite } from './_email-site.js';
import { quietScheduler, tickAt } from './_email-recovery.js';
import { createEmailEngine } from '../server/email/index.js';
import { emailIntentsPath, readIntents } from '../server/email/jobs.js';
import { hashToken } from '../server/shop/index.js';
import { CART_COOKIE, readCart } from '../server/shop/cart.js';

const SELLER = { legalName: 'Nordlys Handel AS', orgNumber: '123 456 780', address: 'Storgata 1', postal: '0001', city: 'Teststed', email: 'post@example.com' };
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

function rows(dataPath) {
  return readIntents(dataPath).items.filter((row) => row?.kind === 'cart-recovery');
}

function sends(email) {
  return email.sends.filter((send) => send.kind === 'cart-recovery');
}

function cartOf(visitor) {
  const raw = visitor.jar.get(CART_COOKIE);
  return readCart({ headers: { cookie: raw ? `${CART_COOKIE}=${raw}` : '' } }, 'test-secret');
}

async function prepare(base, admin, recovery) {
  await shopSettings(base, admin, { checkout: { reminderConsent: true }, seller: SELLER });
  const saved = await api(base, admin, 'PUT', '/email/settings', { recovery });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  return createProduct(base, admin, { name: 'Lue', price: 300, stockQty: 50 });
}

async function capture(base, product, email) {
  const v = browser(base);
  await v.post('/cart/add', { product: product.id });
  await v.get('/cart');
  await v.postJson('/cart/options', { email, consent: true });
  return v;
}

test('(a) (j) steps at 60 minutes and 14 days: two sends, then done, then exhausted', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }, { delayMinutes: 20160 }] });
    await capture(base, product, 'sekvens@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    assert.equal(rows(dataPath)[0].status, 'abandoned');
    assert.equal(sends(email).length, 0);
    await tickAt(cms, T + 59 * MIN);
    assert.equal(sends(email).length, 0);
    await tickAt(cms, T + 61 * MIN);
    assert.equal(sends(email).length, 1);
    assert.equal(sends(email)[0].step, 0);
    await tickAt(cms, T + 14 * DAY - MIN);
    assert.equal(sends(email).length, 1);
    await tickAt(cms, T + 14 * DAY + MIN);
    assert.equal(sends(email).length, 2);
    assert.deepEqual(sends(email).map((send) => send.step), [0, 1]);
    assert.equal(sends(email)[0].ref, sends(email)[1].ref);
    assert.equal(sends(email)[0].ref, rows(dataPath)[0].id);
    for (const send of sends(email)) {
      assert.equal(send.kind, 'cart-recovery');
      assert.doesNotMatch(send.html, /\{\{\s*unsubscribeUrl\s*\}\}/);
      assert.doesNotMatch(send.html, /\{\{\s*preferencesUrl\s*\}\}/);
      assert.doesNotMatch(send.html, /Nordlys Handel AS/);
      assert.match(send.html, /Lue/);
      assert.match(send.html, /© \d{4}/);
    }
    assert.equal(rows(dataPath)[0].status, 'done');
    await tickAt(cms, T + 14 * DAY + 2 * MIN);
    assert.equal(sends(email).length, 2);
    const sentAt = Date.parse(rows(dataPath)[0].steps[1].sentAt);
    await tickAt(cms, sentAt + 7 * DAY);
    assert.equal(rows(dataPath)[0].status, 'exhausted');
  });
});

test('a local recovery mail keeps the CMS footer', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }] });
    await capture(base, product, 'lokal@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 61 * MIN);
    const row = cms.emailEngine.outbox.list(5).find((item) => item.kind === 'cart-recovery');
    assert.ok(row);
    const html = readFileSync(path.join(cms.emailEngine.outbox.dir, `${row.messageId.replace(/^local_/, '')}.html`), 'utf8');
    assert.match(html, /\{\{\s*unsubscribeUrl\s*\}\}/);
    assert.match(html, /Nordlys Handel AS/);
    assert.match(html, /123 456 780/);
  }, { mode: 'local' });
});

test('(b) paying between the steps sends no step 1 and closes the intent (recovered: the same address after a send)', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }, { delayMinutes: 1440 }] });
    const v = await capture(base, product, 'mellom@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 61 * MIN);
    assert.equal(sends(email).length, 1);
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'mellom@example.com', consent: '1' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    await payStripe(hub, v, start.location.split('/').pop());
    // The order matches the address of a step sent within 7 days, so the intent closes as recovered (by e-mail match).
    assert.equal(rows(dataPath)[0].status, 'recovered');
    const order = (await api(base, admin, 'GET', '/orders')).data.find((row) => row.customerEmail === 'mellom@example.com');
    assert.deepEqual([order.attribution.email.method, order.attribution.email.ref], ['email-match', rows(dataPath)[0].id]);
    await tickAt(cms, T + 1440 * MIN + MIN);
    assert.equal(sends(email).length, 1);
    assert.equal(rows(dataPath).some((row) => row.steps.some((step) => step.i === 1 && step.result === 'sent')), false);
  });
});

test('(c) a hub suppression between the steps stops the intent and sends no step 1', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }, { delayMinutes: 1440 }] });
    await capture(base, product, 'avmeldt@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 61 * MIN);
    assert.equal(sends(email).length, 1);
    const at = new Date().toISOString();
    email.suppressions.push({ email: 'avmeldt@example.com', scope: 'marketing', source: 'unsubscribe', at, updatedAt: at });
    await tickAt(cms, T + 1440 * MIN + MIN);
    assert.equal(sends(email).length, 1);
    assert.equal(rows(dataPath)[0].status, 'stopped');
    assert.equal(rows(dataPath)[0].closeReason, 'unsubscribed');
  });
});

test('(d) a discount step creates one code, and the recover link applies it', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 30, discount: { type: 'percent', value: 10, validDays: 7 } }] });
    const v = await capture(base, product, 'rabatt@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    const sendAt = T + 31 * MIN;
    await tickAt(cms, sendAt);
    assert.equal(sends(email).length, 1);
    const discounts = cms.shop.db.list('discounts');
    assert.equal(discounts.length, 1);
    assert.equal(discounts[0].usageLimit, 1);
    assert.equal(discounts[0].usageLimitPerEmail, 1);
    assert.ok(Math.abs(Date.parse(discounts[0].endsAt) - (sendAt + 7 * DAY)) < MIN, discounts[0].endsAt);
    assert.match(sends(email)[0].html, new RegExp(discounts[0].code));
    const token = decodeURIComponent(sends(email)[0].html.match(/cart\/recover\?token=([^"&]+)/)[1]);
    const opened = await v.get(`/cart/recover?token=${encodeURIComponent(token)}`);
    assert.equal(opened.status, 303);
    const cart = cartOf(v);
    assert.ok(cart.codes.includes(discounts[0].code));
    assert.equal(cart.ri, rows(dataPath)[0].id);
    assert.equal(cart.rs, 0);
    const json = await v.get('/cart.json');
    assert.ok(json.data.discountMinor > 0, JSON.stringify(json.data));
    assert.ok(json.data.codes.includes(discounts[0].code));
  });
});

test('(e) a 429 keeps the step pending and the retry sends once, still with one discount', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 30, discount: { type: 'percent', value: 10, validDays: 7 } }] });
    await capture(base, product, 'kvote@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    email.sendStatus = { status: 429, body: { ok: false, code: 'quota' } };
    await tickAt(cms, T + 31 * MIN);
    let step = rows(dataPath)[0].steps[0];
    assert.equal(step.result, 'pending');
    assert.ok(step.retryAt);
    email.sendStatus = null;
    await tickAt(cms, Date.parse(step.retryAt) + 1000);
    step = rows(dataPath)[0].steps[0];
    assert.equal(step.result, 'sent');
    assert.equal(cms.shop.db.list('discounts').length, 1);
    assert.equal(sends(email).filter((send) => send.ref === rows(dataPath)[0].id).length, 2);
  });
});

test('(f) deleting the product before step 0 stops the intent as unavailable', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 30 }] });
    await capture(base, product, 'borte@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    assert.equal((await api(base, admin, 'DELETE', `/products/${product.id}`)).status, 200);
    await tickAt(cms, T + 31 * MIN);
    assert.equal(sends(email).length, 0);
    assert.equal(rows(dataPath)[0].status, 'stopped');
    assert.equal(rows(dataPath)[0].closeReason, 'unavailable');
  });
});

test('(g) step 0 goes out for stripe, paypal, a cart and a reserve', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { idleMinutes: 15, steps: [{ delayMinutes: 30 }] });
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { reminderRequiresEmail: false } })).status, 200);

    const stripe = browser(base);
    await stripe.post('/cart/add', { product: product.id });
    await stripe.get('/cart');
    const start = await stripe.post('/checkout', { provider: 'stripe', terms: '1', consent: '1' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const sessionId = start.location.split('/').pop();
    hub.sessions.get(sessionId).status = 'expired';
    hub.sessions.get(sessionId).customerEmail = 'stripe@example.com';
    const notify = await fetch(`${base}/checkout/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkout.expired', id: sessionId }) }).then((r) => r.json());
    assert.equal(notify.engine, true, JSON.stringify(notify));
    const stripeDue = Date.parse(rows(dataPath).find((row) => row.email === 'stripe@example.com').steps[0].dueAt);
    await tickAt(cms, stripeDue + 1000);
    assert.equal(sends(email).filter((send) => send.to.email === 'stripe@example.com').length, 1);

    const paypal = browser(base);
    await paypal.post('/cart/add', { product: product.id });
    await paypal.get('/cart');
    const pay = await paypal.post('/checkout', { provider: 'paypal', terms: '1', consent: '1', email: 'paypal@example.com' });
    assert.equal(pay.status, 303, pay.text.slice(0, 300));
    const hold = Date.parse(cms.shop.readCheckouts().find((row) => row.email === 'paypal@example.com').holdExpiresAt);
    await tickAt(cms, hold + 10 * MIN + 1000);
    const paypalDue = Date.parse(rows(dataPath).find((row) => row.email === 'paypal@example.com').steps[0].dueAt);
    await tickAt(cms, paypalDue + 1000);
    assert.equal(sends(email).filter((send) => send.to.email === 'paypal@example.com').length, 1);

    const cart = browser(base);
    await cart.post('/cart/add', { product: product.id });
    await cart.get('/cart');
    await cart.postJson('/cart/options', { email: 'kurv@example.com', consent: true });
    const idle = Date.parse(rows(dataPath).find((row) => row.email === 'kurv@example.com').lastActivityAt);
    await tickAt(cms, idle + 16 * MIN);
    const cartDue = Date.parse(rows(dataPath).find((row) => row.email === 'kurv@example.com').steps[0].dueAt);
    await tickAt(cms, cartDue + 1000);
    assert.equal(sends(email).filter((send) => send.to.email === 'kurv@example.com').length, 1);

    const created = new Date().toISOString();
    cms.shop.addCheckout({
      ref: 'chk_reserve1',
      provider: 'reserve',
      status: 'pending',
      currency: 'nok',
      email: 'reserve@example.com',
      name: 'Res',
      consent: true,
      country: 'NO',
      cart: { items: [{ productId: product.id, variantId: 'default', quantity: 1 }], codes: [], giftcards: [] },
      priced: { currency: 'nok', totalMinor: 30000, lines: [{ productId: product.id, variantId: 'default', name: 'Lue', quantity: 1, lineTotalMinor: 30000 }] },
      createdAt: created,
      holdExpiresAt: new Date(Date.now() + 3 * 60 * MIN).toISOString(),
    });
    cms.events.emit('checkout.started', { ref: 'chk_reserve1', provider: 'reserve', email: 'reserve@example.com', consent: true });
    await tickAt(cms, Date.parse(created) + 30 * MIN + 1000);
    const reserveDue = Date.parse(rows(dataPath).find((row) => row.email === 'reserve@example.com').steps[0].dueAt);
    await tickAt(cms, reserveDue + 1000);
    assert.equal(sends(email).filter((send) => send.to.email === 'reserve@example.com').length, 1);
    assert.equal(sends(email).filter((send) => send.step === 0).length, 4);
  });
});

test('(h) a legacy recover token in checkouts.json still restores the cart', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }] });
    const token = 'legacy-token-abc';
    cms.shop.addCheckout({
      ref: 'chk_legacy',
      status: 'expired',
      provider: 'stripe',
      createdAt: new Date().toISOString(),
      email: 'gammel@example.com',
      country: 'NO',
      recoverTokenHash: hashToken(token),
      cart: { items: [{ productId: product.id, variantId: 'default', quantity: 2 }], codes: ['SUMMER'], giftcards: [] },
      priced: { currency: 'nok', totalMinor: 60000, lines: [], shipping: { method: { id: 'std' } } },
    });
    const v = browser(base);
    const opened = await v.get(`/cart/recover?token=${token}`);
    assert.equal(opened.status, 303);
    const cart = cartOf(v);
    assert.equal(cart.items[0].productId, product.id);
    assert.equal(cart.items[0].quantity, 2);
    assert.deepEqual(cart.codes, ['SUMMER']);
  });
});

test('(i) a failed site-config at the due time reports hub_unavailable and the next tick sends step 0', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 30 }] });
    await capture(base, product, 'hiccup@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    assert.equal(rows(dataPath)[0].status, 'abandoned');
    const config = hub.siteConfig;
    hub.siteConfig = null;
    const failed = await tickAt(cms, T + 31 * MIN);
    assert.equal(failed.ran, false);
    assert.equal(failed.reason, 'hub_unavailable');
    assert.equal(sends(email).length, 0);
    assert.equal(rows(dataPath)[0].status, 'abandoned');
    assert.equal(rows(dataPath)[0].steps[0].result, 'pending');
    hub.siteConfig = config;
    const good = await tickAt(cms, T + 32 * MIN);
    assert.equal(good.ran, true, JSON.stringify(good));
    assert.equal(sends(email).length, 1);
    assert.equal(sends(email)[0].step, 0);
  });
});

test('steps that shrink or start below 30 minutes are refused', async () => {
  await withEmailSite(async ({ base, admin }) => {
    await shopSettings(base, admin, { seller: SELLER });
    const shrinking = await api(base, admin, 'PUT', '/email/settings', { recovery: { steps: [{ delayMinutes: 60 }, { delayMinutes: 30 }] } });
    assert.equal(shrinking.status, 400);
    assert.equal(shrinking.data.code, 'invalid_steps');
    const short = await api(base, admin, 'PUT', '/email/settings', { recovery: { steps: [{ delayMinutes: 10 }] } });
    assert.equal(short.status, 400);
    assert.equal(short.data.code, 'invalid_steps');
    const off = await api(base, admin, 'PUT', '/email/settings', { recovery: { enabled: false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
  });
});

test('a renderer pause and stop are kept, and a row closed before its turn is not sent', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-recovery-jobs-'));
  const payload = (row) => ({ payload: { to: { email: row.email }, subject: 'Hei', html: '<p>Hei</p>', text: 'Hei' } });
  const write = (items) => {
    mkdirSync(path.dirname(emailIntentsPath(dataPath)), { recursive: true });
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify({ version: 1, items }));
  };
  const intent = (id, dueAt) => ({
    id,
    kind: 'cart-recovery',
    email: `${id}@example.com`,
    status: 'open',
    createdAt: new Date(dueAt).toISOString(),
    steps: [{ i: 0, dueAt: new Date(dueAt).toISOString(), result: 'pending', attempts: 0 }],
  });
  try {
    const engine = createEmailEngine({ dataPath, hubUrl: '', siteKey: '', clock: () => Date.now() });
    const now = Date.now();
    write([intent('int_p', now - 1000)]);
    engine.registerRenderer('cart-recovery', { render: async () => ({ pause: 'feature_off' }) });
    await engine.tick({ now });
    assert.deepEqual([readIntents(dataPath).items[0].status, readIntents(dataPath).items[0].pausedReason], ['paused', 'feature_off']);

    write([intent('int_s', now - 1000)]);
    engine.registerRenderer('cart-recovery', { render: async () => ({ stop: 'converted', status: 'converted' }) });
    await engine.tick({ now: now + 1000 });
    assert.equal(readIntents(dataPath).items[0].status, 'converted');
    assert.equal(readIntents(dataPath).items[0].closeReason, 'converted');
    assert.equal(readIntents(dataPath).items[0].steps[0].result, 'pending');

    write([intent('int_a', now - 2000), intent('int_b', now - 1000)]);
    engine.registerRenderer('cart-recovery', {
      render: async (row) => {
        if (row.id === 'int_a') {
          const data = readIntents(dataPath);
          const other = data.items.find((item) => item.id === 'int_b');
          other.status = 'stopped';
          other.closeReason = 'converted';
          writeFileSync(emailIntentsPath(dataPath), JSON.stringify(data));
        }
        return payload(row);
      },
    });
    const tick = await engine.tick({ now: now + 2000 });
    assert.equal(tick.sent, 1);
    const after = readIntents(dataPath).items;
    assert.equal(after.find((row) => row.id === 'int_a').steps[0].result, 'sent');
    assert.equal(after.find((row) => row.id === 'int_b').steps[0].result, 'pending');
    assert.equal(after.find((row) => row.id === 'int_b').status, 'stopped');
  }
  finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('a step more than 24 hours late is skipped and the next step still goes', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }, { delayMinutes: 1440 }] });
    await capture(base, product, 'sent@example.com');
    const T = Date.parse(rows(dataPath)[0].lastActivityAt) + 61 * MIN;
    await tickAt(cms, T);
    const late = T + 26 * 60 * MIN;
    await tickAt(cms, late);
    assert.equal(rows(dataPath)[0].steps[0].result, 'skipped_late');
    assert.equal(sends(email).length, 0);
    await tickAt(cms, late + MIN);
    assert.deepEqual(sends(email).map((send) => send.step), [1], 'the last step, two hours late, still goes');
    assert.equal(rows(dataPath)[0].status, 'done');
  });
});

test('a fourth sequence to one address within 30 days stops as frequency', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }] });
    await quietScheduler(cms);
    const earlier = new Date(Date.now() - 5 * DAY).toISOString();
    const stored = readIntents(dataPath);
    for (const n of [1, 2, 3]) {
      stored.items.push({ id: `int_00000000000${n}`, kind: 'cart-recovery', email: 'ofte@example.com', status: 'exhausted', createdAt: earlier, closedAt: earlier, closeReason: 'exhausted', consent: { ticked: true }, steps: [{ i: 0, result: 'sent', sentAt: earlier, dueAt: earlier }] });
    }
    mkdirSync(path.dirname(emailIntentsPath(dataPath)), { recursive: true });
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify(stored));
    await capture(base, product, 'ofte@example.com');
    const fresh = () => rows(dataPath).find((row) => !row.id.startsWith('int_00000000000'));
    const T = Date.parse(fresh().lastActivityAt) + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 61 * MIN);
    assert.equal(sends(email).length, 0);
    assert.deepEqual([fresh().status, fresh().closeReason], ['stopped', 'frequency']);
  });
});

test('the first tick turns a reminder of the old one-email flow from the last 7 days into an intent with step 0 sent', async () => {
  const now = Date.now();
  const recent = new Date(now - 2 * DAY).toISOString();
  const old = new Date(now - 9 * DAY).toISOString();
  const row = (ref, at, address) => ({
    ref,
    provider: 'stripe',
    status: 'expired',
    currency: 'nok',
    email: address,
    consent: true,
    country: 'NO',
    cart: { items: [{ productId: 'p_lue', variantId: 'default', quantity: 1 }], codes: [], giftcards: [] },
    priced: { currency: 'nok', totalMinor: 30000, lines: [{ productId: 'p_lue', variantId: 'default', name: 'Lue', quantity: 1, lineTotalMinor: 30000 }] },
    createdAt: at,
    expiredAt: at,
    reminderSentAt: at,
  });
  // Written before the site starts, so whichever tick comes first (the scheduler's or the test's) finds them.
  const seedData = (dataPath) => {
    mkdirSync(path.join(dataPath, 'cms', 'email'), { recursive: true });
    writeFileSync(path.join(dataPath, 'cms', 'checkouts.json'), JSON.stringify([row('chk_recent', recent, 'nylig@example.com'), row('chk_old', old, 'eldre@example.com')]));
    writeFileSync(path.join(dataPath, 'cms', 'email', 'settings.json'), JSON.stringify({ recovery: { steps: [{ delayMinutes: 60 }, { delayMinutes: 4320 }] } }));
  };
  await withEmailSite(async ({ cms, dataPath, email }) => {
    await tickAt(cms, now);
    const migrated = rows(dataPath);
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].email, 'nylig@example.com');
    assert.equal(migrated[0].checkoutRef, 'chk_recent');
    assert.equal(migrated[0].status, 'in_sequence');
    assert.deepEqual([migrated[0].steps[0].result, migrated[0].steps[0].messageId, migrated[0].steps[0].sentAt], ['sent', 'legacy', recent]);
    assert.equal(migrated[0].steps[1].result, 'pending');
    assert.equal(sends(email).length, 0, 'step 1 is not due yet');
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify({ version: 1, items: [] }));
    await tickAt(cms, now + MIN);
    assert.equal(rows(dataPath).length, 0, 'the copy runs once');
  }, { seedData });
});

test('checkout onto an address that already has an intent sends that address one step-0 mail', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }] });
    const other = browser(base);
    await other.post('/cart/add', { product: product.id });
    await other.postJson('/cart/options', { email: 'kari@example.com', consent: true });
    const v = browser(base);
    await v.post('/cart/add', { product: product.id });
    await v.postJson('/cart/options', { email: 'ola@example.com', consent: true });
    const start = await v.post('/checkout', { provider: 'paypal', terms: '1', consent: '1', email: 'kari@example.com' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const open = rows(dataPath).filter((row) => row.status === 'open');
    assert.equal(open.length, 1);
    assert.equal(open[0].email, 'kari@example.com');
    const hold = Date.parse(cms.shop.readCheckouts()[0].holdExpiresAt);
    await tickAt(cms, hold + 11 * MIN);
    await tickAt(cms, hold + 11 * MIN + 61 * MIN);
    const toKari = sends(email).filter((send) => send.to.email === 'kari@example.com');
    assert.equal(toKari.length, 1);
    assert.equal(sends(email).some((send) => send.to.email === 'ola@example.com'), false);
  });
});

test('a row paused because recovery is off drops the address after the grace period', async () => {
  await withEmailSite(async ({ base, hub, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { enabled: false, steps: [{ delayMinutes: 60 }] });
    const v = browser(base);
    await v.post('/cart/add', { product: product.id });
    await v.postJson('/cart/options', { email: 'av@example.com', consent: true });
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', consent: '1', email: 'av@example.com' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const id = start.location.split('/').pop();
    hub.sessions.get(id).status = 'expired';
    const notify = await fetch(`${base}/checkout/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkout.expired', id }) }).then((r) => r.json());
    assert.equal(notify.engine, true, JSON.stringify(notify));
    const abandoned = Date.parse(rows(dataPath)[0].abandonedAt);
    await tickAt(cms, abandoned + 61 * MIN);
    assert.equal(rows(dataPath)[0].status, 'paused');
    assert.equal(rows(dataPath)[0].pausedReason, 'feature_off');
    const pausedFile = readFileSync(emailIntentsPath(dataPath), 'utf8');
    await tickAt(cms, abandoned + 62 * MIN);
    assert.equal(readFileSync(emailIntentsPath(dataPath), 'utf8'), pausedFile);
    const updated = Date.parse(rows(dataPath)[0].updatedAt);
    await tickAt(cms, updated + 7 * DAY + 60 * MIN);
    assert.equal(readFileSync(emailIntentsPath(dataPath), 'utf8').includes('av@example.com'), true);
    await tickAt(cms, updated + 7 * DAY + 60 * MIN + 1000);
    assert.equal(readFileSync(emailIntentsPath(dataPath), 'utf8').includes('av@example.com'), false);
    assert.equal(rows(dataPath)[0].status, 'stopped');
    assert.equal(rows(dataPath)[0].closeReason, 'expired');
    assert.equal(sends(email).length, 0);
  });
});

test('an unsubscribed row is listed as not contactable', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    const product = await prepare(base, admin, { steps: [{ delayMinutes: 60 }, { delayMinutes: 1440 }] });
    await capture(base, product, 'nei@example.com');
    const last = Date.parse(rows(dataPath)[0].lastActivityAt);
    const T = last + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 61 * MIN);
    assert.equal(sends(email).length, 1);
    const at = new Date(T).toISOString();
    email.suppressions.push({ email: 'nei@example.com', scope: 'marketing', source: 'unsubscribe', at, updatedAt: at });
    await tickAt(cms, T + 1440 * MIN + MIN);
    assert.equal(rows(dataPath)[0].status, 'stopped');
    assert.equal(rows(dataPath)[0].closeReason, 'unsubscribed');
    const listed = await api(base, admin, 'GET', '/email/recovery/intents');
    assert.equal(listed.data.items[0].contactable, false);
    assert.equal(listed.data.items[0].email, 'n***@example.com');
  });
});
