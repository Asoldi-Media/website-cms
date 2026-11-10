// Checkout consent with the email engine on: unticked boxes, the e-mail first rule for every
// provider, consent recorded even when the hub collects the address, the JSON capture on
// /cart/options, the marketing box and the soft opt-in notice. The engine off keeps the old cart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { api, browser, createProduct, docs, payStripe, shopSettings } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { consentBlock, consentTexts } from '../server/email/consent-block.js';
import { eligibility } from '../server/email/email-state.js';
import { CART_COOKIE, emptyCart, encodeCart, readCart } from '../server/shop/cart.js';

const SELLER = { legalName: 'Nordlys Handel AS', orgNumber: '123 456 780', address: 'Storgata 1', postal: '0001', city: 'Teststed', email: 'post@example.com' };

async function cartWith(base, admin, patch = {}) {
  await shopSettings(base, admin, { checkout: { reminderConsent: true, ...(patch.checkout || {}) }, seller: SELLER });
  const product = await createProduct(base, admin, { name: 'Lue', price: 300, stockQty: 50 });
  const v = browser(base);
  assert.equal((await v.post('/cart/add', { product: product.id })).status, 303);
  return { v, product };
}

const checkboxes = (html) => [...html.matchAll(/<input type="checkbox"([^>]*)>/g)].map((m) => m[1]);

test('all boxes are unticked by default, also when the cookie holds an earlier ticked choice', async () => {
  await withEmailSite(async ({ base, admin }) => {
    const { v } = await cartWith(base, admin, { checkout: { marketingConsent: { enabled: true, text: 'Ja, send meg tilbud' } } });
    // A cookie from an earlier visit with the reminder ticked.
    await v.postJson('/cart/options', { email: 'kari@example.com', consent: true });
    const html = (await v.get('/cart')).text;
    const consentBoxes = checkboxes(html).filter((a) => /name="(consent|marketing|softOptOut)"/.test(a));
    assert.deepEqual(consentBoxes.map((a) => /name="(\w+)"/.exec(a)[1]), ['consent', 'marketing']);
    for (const attrs of consentBoxes) assert.equal(/checked/.test(attrs), false, attrs);
    assert.match(html, /Ja, send meg tilbud/);
    assert.match(html, /Les mer i personvernerklæringen/);
    assert.ok(html.includes('krevd for p') && html.includes('name=consent'), 'the page carries the script that makes the address required');
  }, { mode: 'local', siteSeed: SEED });
});

test('soft opt-in off renders no notice; on renders the notice with a "Nei takk" box', async () => {
  await withEmailSite(async ({ base, admin }) => {
    const { v } = await cartWith(base, admin);
    let html = (await v.get('/cart')).text;
    assert.equal(/name="softOptOut"/.test(html), false);
    assert.equal(/Du kan reservere deg her/.test(html), false);
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { mode: 'softOptIn' } })).status, 200);
    html = (await v.get('/cart')).text;
    assert.match(html, /name="softOptOut"/);
    assert.match(html, /Nei takk/);
    assert.match(html, /Du kan reservere deg her eller i hver e-post/);
    assert.equal(/name="softOptOut"[^>]*checked/.test(html), false);
  }, { mode: 'local' });
});

test('ticking the reminder with an empty e-mail gives 400 and no redirect for every provider; with the address the checkout row holds the consent', async () => {
  await withEmailSite(async ({ base, hub, admin }) => {
    const { v } = await cartWith(base, admin);
    for (const provider of ['stripe', 'paypal']) {
      const res = await v.post('/checkout', { provider, terms: '1', consent: '1' });
      assert.equal(res.status, 400, provider);
      assert.equal(res.location, '', 'no redirect');
      assert.match(res.text, /Skriv inn e-post for å få påminnelse/);
    }
    assert.equal(hub.sessions.size + hub.orders.size, 0, 'nothing was sent to a payment provider');
    assert.equal((await v.post('/checkout', { provider: 'paypal', terms: '1', consent: '1', email: 'ikke-en-adresse' })).status, 400, 'an invalid address is no address');
    const ok = await v.post('/checkout', { provider: 'paypal', terms: '1', consent: '1', email: 'kari@example.com' });
    assert.equal(ok.status, 303);
    const rows = (await api(base, admin, 'GET', '/shop/admin/checkouts')).data;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].consent, true, 'the PayPal row has consent:true');
    assert.equal(hub.orders.size, 1);
    assert.equal([...hub.orders.values()][0].reminderConsent, true);
    // Without the box the address stays optional, as before.
    const w = browser(base);
    const product = (await api(base, admin, 'GET', '/products')).data[0];
    await w.post('/cart/add', { product: product.id });
    assert.equal((await w.post('/checkout', { provider: 'stripe', terms: '1' })).status, 303);
  }, { mode: 'local' });
});

test('a ticked box with no CMS e-mail sends reminderConsent to the hub; the session address is used when it expires', async () => {
  await withEmailSite(async ({ base, hub, admin, cms }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { reminderRequiresEmail: false } })).status, 200);
    const { v } = await cartWith(base, admin);
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', consent: '1' });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const id = start.location.split('/').pop();
    const session = hub.sessions.get(id);
    assert.equal(session.reminderConsent, true, 'reminder_consent reaches the hub even without a CMS e-mail');
    assert.equal(session.customerEmail, undefined, 'the CMS e-mail stays empty');
    assert.match(session.reminderTextHash, /^sha256:[0-9a-f]{64}$/);
    const row = (await api(base, admin, 'GET', '/shop/admin/checkouts')).data[0];
    assert.equal(row.consent, true);
    assert.equal(row.email, '');
    // The buyer typed the address on the payment page; the session read returns it with the consent.
    session.status = 'expired';
    session.customerEmail = 'betaler@example.com';
    const notify = await fetch(`${base}/checkout/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkout.expired', id }) }).then((r) => r.json());
    assert.equal(notify.engine, true, JSON.stringify(notify));
    assert.equal(docs(hub, 'cart-reminder').length, 0);
    const listed = await api(base, admin, 'GET', '/email/recovery/intents');
    assert.equal(listed.data.items.length, 1);
    assert.equal(listed.data.items[0].email, 'betaler@example.com');
    assert.equal(listed.data.items[0].contactable, true);
    const after = (await api(base, admin, 'GET', '/shop/admin/checkouts')).data[0];
    assert.equal(after.email, 'betaler@example.com');
    await cms.emailState.settled();
    assert.equal(cms.shop.customers.get('betaler@example.com').emailState.cartReminder.status, 'granted');
  }, { mode: 'local' });
});

test('a hub that returns no customerEmail or reminderConsent leaves the CMS own values in charge', async () => {
  await withEmailSite(async ({ base, hub, admin }) => {
    const { v } = await cartWith(base, admin);
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', consent: '1', email: 'egen@example.com' });
    const id = start.location.split('/').pop();
    hub.sessions.get(id).status = 'expired';
    hub.sessions.get(id).customerEmail = '';
    const real = hub.sessions.get;
    hub.sessions.get = (key) => { const s = real.call(hub.sessions, key); return s ? { ...s, customerEmail: undefined, reminderConsent: undefined } : s; };
    const notify = await fetch(`${base}/checkout/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkout.expired', id }) }).then((r) => r.json());
    assert.equal(notify.engine, true, JSON.stringify(notify));
    assert.equal(docs(hub, 'cart-reminder').length, 0);
    const listed = await api(base, admin, 'GET', '/email/recovery/intents');
    assert.equal(listed.data.items[0].email, 'egen@example.com');
    assert.equal(listed.data.items[0].contactable, true);
  }, { mode: 'local' });
});

test('a JSON POST of an e-mail to /cart/options stores it in the cookie and emits checkout.email_captured once', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    const { v } = await cartWith(base, admin);
    const seen = [];
    cms.events.subscribe('probe', { types: ['checkout.email_captured'], handle: (event) => seen.push(event.data) });
    const first = await v.postJson('/cart/options', { email: 'Kari@Example.com', consent: true });
    assert.equal(first.status, 200);
    assert.equal(first.data.count, 1, 'a JSON answer');
    await v.postJson('/cart/options', { email: 'Kari@Example.com', consent: true });
    await v.postJson('/cart/options', { email: 'Kari@Example.com', consent: true });
    assert.equal(seen.length, 1, 'repeats of the same address and choice are captured once');
    assert.equal(seen[0].email, 'kari@example.com');
    assert.equal(seen[0].consent.cartReminder, true);
    assert.match(seen[0].reminderTextHash, /^sha256:/);
    const form = await v.get('/cart');
    assert.match(form.text, /value="Kari@Example.com"/, 'the cookie holds the address');
    await v.postJson('/cart/options', { email: 'Kari@Example.com', consent: false });
    assert.equal(seen.length, 2, 'a changed choice is captured again');
    await cms.emailState.settled();
    assert.equal(cms.shop.customers.get('kari@example.com').emailState.cartReminder.status, 'withdrawn');
  }, { mode: 'local' });
});

test('the marketing box: ticked and paid gives eligible with checkout evidence; unticked gives none; soft opt-in is recorded unless declined', async () => {
  await withEmailSite(async ({ base, hub, admin, cms }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { mode: 'softOptIn' } })).status, 200);
    const buyer = async (email, form) => {
      const { v } = await cartWith(base, admin, { checkout: { marketingConsent: { enabled: true, text: 'Ja, send meg tilbud' } } });
      const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email, ...form });
      assert.equal(start.status, 303, start.text.slice(0, 200));
      const id = start.location.split('/').pop();
      hub.sessions.get(id).customerEmail = email;
      assert.equal((await payStripe(hub, v, id)).status, 200);
      await cms.emailState.settled();
      return cms.shop.customers.get(email);
    };
    const yes = await buyer('ja@example.com', { marketing: '1' });
    assert.equal(eligibility(yes), 'eligible');
    assert.equal(yes.emailState.evidence.grade, 'checkout');
    assert.equal(yes.emailState.evidence.label, 'Ja, send meg tilbud');
    assert.match(yes.emailState.evidence.textHash, /^sha256:/);
    assert.match(yes.emailState.evidence.ipHash, /^h:/);
    assert.equal(yes.emailState.doubleOptIn.required, false, 'a paid order needs no double opt-in');
    assert.ok(yes.emailState.softOptIn, 'the soft opt-in notice was shown and not declined');
    const no = await buyer('nei@example.com', { softOptOut: '1' });
    assert.equal(eligibility(no), 'none', 'a checkout without the marketing box gives none');
    assert.equal(no.emailState?.softOptIn ?? null, null, 'declined');
    assert.equal(cms.emailEngine.outbox.list(5).length, 0, 'no confirmation mail for a paid order');
  }, { mode: 'local' });
});

test('a checkout without the marketing box gives eligibility none', async () => {
  await withEmailSite(async ({ base, hub, admin, cms }) => {
    const { v } = await cartWith(base, admin);
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'kunde@example.com', consent: '1' });
    const id = start.location.split('/').pop();
    assert.equal((await payStripe(hub, v, id)).status, 200);
    await cms.emailState.settled();
    const row = cms.shop.customers.get('kunde@example.com');
    assert.equal(eligibility(row), 'none');
    assert.equal(row.consent.marketing, null);
    assert.equal(row.emailState.cartReminder.status, 'granted', 'the reminder choice is kept apart from marketing consent');
  }, { mode: 'local' });
});

test('old cookies parse; the soft opt-out key round-trips', () => {
  const secret = 'cookie-secret';
  const sign = (body) => createHmac('sha256', `cart:${secret}`).update(body).digest('base64url').slice(0, 32);
  const old = Buffer.from(JSON.stringify({ i: [{ p: 'prod_1', q: 2 }], e: 'gammel@example.com', k: 1 })).toString('base64url');
  const parsed = readCart({ headers: { cookie: `${CART_COOKIE}=${old}.${sign(old)}` } }, secret);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.email, 'gammel@example.com');
  assert.equal(parsed.consent, true);
  assert.equal('softOptOut' in parsed, false);
  const cart = { ...emptyCart(), items: parsed.items, softOptOut: true };
  const value = encodeCart(cart, secret);
  assert.equal(JSON.parse(Buffer.from(value.split('.')[0], 'base64url').toString()).so, 1);
  assert.equal(readCart({ headers: { cookie: `${CART_COOKIE}=${value}` } }, secret).softOptOut, true);
  assert.equal('so' in JSON.parse(Buffer.from(encodeCart(parsed, secret).split('.')[0], 'base64url').toString()), false, 'no key when not declined');
});

test('consentBlock: unticked boxes, no marketing box until set, privacy line with or without a page', () => {
  const checkout = { reminderConsent: true, reminderText: 'Send meg en påminnelse', marketingConsent: { enabled: false, text: '' } };
  const settings = { consent: { mode: 'explicit' } };
  const html = consentBlock({ checkout, emailSettings: settings, privacyUrl: '/personvern' });
  assert.match(html, /name="consent"/);
  assert.equal(/name="marketing"/.test(html), false, 'the marketing box renders nothing until it is set');
  assert.equal(/<input[^>]*checked/.test(html), false);
  assert.match(html, /href="\/personvern"/);
  assert.equal(/href=/.test(consentBlock({ checkout, emailSettings: settings })), false, 'no link without a privacy page');
  assert.equal(consentBlock({ checkout: { reminderConsent: false }, emailSettings: settings }), '');
  assert.equal(consentTexts({ checkout, emailSettings: settings }).marketing, null);
  assert.match(consentTexts({ checkout: { ...checkout, marketingConsent: { enabled: true, text: '' } }, emailSettings: settings }).marketing.text, /nyheter og tilbud/);
});

test('negative control: with the engine off the cart page, the empty-address checkout and /cart/options are as before', async () => {
  for (const mode of ['legacy', 'unknown']) {
    await withEmailSite(async ({ base, hub, admin, cms }) => {
      assert.equal(cms.emailState.active(), false);
      const { v } = await cartWith(base, admin, { checkout: { marketingConsent: { enabled: true, text: 'Ja takk' } } });
      const html = (await v.get('/cart')).text;
      assert.match(html, /<input type="checkbox" name="consent" value="1"> <span class="small">Send meg en påminnelse/);
      assert.equal(/data-cms-consent|name="marketing"|Les mer i personvernerklæringen/.test(html), false, 'no new consent markup');
      // A ticked box with an empty address passes, and the old rule keeps the consent off the checkout row.
      const start = await v.post('/checkout', { provider: 'stripe', terms: '1', consent: '1' });
      assert.equal(start.status, 303, mode);
      const session = hub.sessions.get(start.location.split('/').pop());
      assert.equal(session.reminderConsent, false);
      assert.equal('reminderTextHash' in session, false);
      const row = (await api(base, admin, 'GET', '/shop/admin/checkouts')).data[0];
      assert.equal('consentEvidence' in row, false);
      // A JSON body is not read, and the same address twice emits twice, as before.
      const seen = [];
      cms.events.subscribe('probe', { types: ['checkout.email_captured'], handle: (event) => seen.push(event.data) });
      await v.post('/cart/options', { email: 'a@example.com' });
      await v.post('/cart/options', { email: 'a@example.com' });
      assert.equal(seen.length, 2);
      assert.equal('reminderTextHash' in seen[0], false);
    }, { mode });
  }
});
