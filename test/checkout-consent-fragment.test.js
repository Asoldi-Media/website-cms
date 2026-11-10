// The version 2 checkout uses the shared consent block, leaves every box unticked,
// and the cart and checkout posts reject a filled honeypot and a flood of email addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { api, browser, createProduct } from './_shop-harness.js';
import { readCart } from '../server/shop/cart.js';
import { withStorefrontSite } from './_storefront-site.js';

const boxes = (html) => [...html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((hit) => hit[0]);

/** Every input, select and textarea a visitor fills in, with no label: `for` = its id, a wrapping label, or aria-label. */
function unlabelled(html) {
  const labelFor = new Set([...html.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)].map((hit) => hit[1]));
  const missing = [];
  for (const hit of html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
    const attrs = hit[2];
    const type = (/\btype="([^"]+)"/.exec(attrs) || [])[1] || '';
    if (hit[1] === 'input' && ['hidden', 'submit', 'button'].includes(type)) continue;
    const id = (/\bid="([^"]+)"/.exec(attrs) || [])[1];
    if (id && labelFor.has(id)) continue;
    if (/\baria-label="[^"]+"/.test(attrs)) continue;
    const before = html.slice(0, hit.index);
    const open = before.lastIndexOf('<label');
    if (open > before.lastIndexOf('</label>')) continue;
    missing.push(hit[0]);
  }
  return missing;
}

/** checkout.email_captured lines in the event outbox. */
function capturedEvents(root) {
  const file = path.join(root, 'cms', 'private', 'state', 'events.jsonl');
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.type === 'checkout.email_captured');
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) walk(file, out);
    else out.push(file);
  }
  return out;
}

async function cartReady(base, origin, admin) {
  const product = await createProduct(base, admin, { name: 'Lampe', price: 300, stockQty: 20, kind: 'physical' });
  const v = browser(origin);
  assert.equal((await v.post('/api/cms/cart/add', { product: product.id })).status, 303);
  return v;
}

test('consent boxes on the checkout page stay unticked', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    await api(base, admin, 'PUT', '/shop/admin/settings', { checkout: { reminderConsent: true, marketingConsent: { enabled: true, text: 'Yes, send offers' } } });
    const v = await cartReady(base, origin, admin);
    const before = (await v.get('/kasse')).text;
    assert.equal(/name="softOptOut"/.test(before), false, 'soft opt-in off: no box');
    assert.equal(before.includes('Du kan reservere deg her'), false, 'soft opt-in off: no notice');
    await v.postJson('/api/cms/cart/options', { email: 'kari@example.com', consent: true });
    const html = (await v.get('/kasse')).text;
    const consent = boxes(html).filter((tag) => /name="(consent|marketing|softOptOut)"/.test(tag));
    assert.ok(consent.length >= 1);
    for (const tag of consent) assert.equal(/checked/.test(tag), false, tag);
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { mode: 'softOptIn' } })).status, 200);
    const soft = (await v.get('/kasse')).text;
    assert.match(soft, /name="softOptOut"/);
    assert.match(soft, /Nei takk/);
  }, { email: 'local' });
});

test('a ticked reminder with no address is rejected and a real address is stored on the checkout', async () => {
  await withStorefrontSite(async ({ base, origin, hub, admin }) => {
    await api(base, admin, 'PUT', '/shop/admin/settings', { checkout: { reminderConsent: true } });
    const v = await cartReady(base, origin, admin);
    const missing = await v.post('/api/cms/checkout', { provider: 'paypal', terms: '1', consent: '1' });
    assert.equal(missing.status, 400);
    assert.equal(missing.location, '');
    assert.match(missing.text, /Skriv inn e-post for å få påminnelse/);
    const ok = await v.post('/api/cms/checkout', { provider: 'paypal', terms: '1', consent: '1', email: 'kari@example.com' });
    assert.equal(ok.status, 303);
    const rows = (await api(base, admin, 'GET', '/shop/admin/checkouts')).data;
    assert.equal(rows[0].consent, true);
    assert.equal(hub.orders.size, 1);
  }, { email: 'local' });
});

test('an address posted from the checkout update is only in the event log when both boxes are unticked', async () => {
  await withStorefrontSite(async ({ base, origin, admin, root, cms }) => {
    await api(base, admin, 'PUT', '/shop/admin/settings', { checkout: { reminderConsent: true } });
    const v = await cartReady(base, origin, admin);
    const updated = await v.post('/api/cms/cart/options', { email: 'stille@example.com', next: 'checkout' });
    assert.equal(updated.status, 303);
    assert.equal(updated.location, '/kasse');
    await cms.emailState.settled();
    const files = walk(root);
    const hits = files.filter((file) => readFileSync(file, 'utf8').includes('stille@example.com'));
    // Cart recovery may hold the address as an unticked intent until it closes as no_consent and keeps only a hash.
    const intents = hits.filter((file) => path.basename(file) === 'intents.json');
    for (const file of intents) {
      const rows = JSON.parse(readFileSync(file, 'utf8')).items.filter((row) => row?.email === 'stille@example.com');
      assert.ok(rows.length > 0 && rows.every((row) => row.consent?.ticked === false));
    }
    assert.deepEqual(hits.filter((file) => !intents.includes(file)).map((file) => path.basename(file)), ['events.jsonl']);
  }, { email: 'local' });
});

test('the 21st email write from one address is refused and the cart keeps the 20th', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms }) => {
    const v = await cartReady(base, origin, admin);
    for (let i = 1; i <= 20; i += 1) {
      const res = await v.postJson('/api/cms/cart/options', { email: `buyer${i}@example.com` });
      assert.equal(res.status, 200, String(i));
    }
    const blocked = await v.postJson('/api/cms/cart/options', { email: 'buyer21@example.com' });
    assert.equal(blocked.status, 429);
    assert.equal(typeof blocked.data.message, 'string');
    const cookie = [...v.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const cart = readCart({ headers: { cookie } }, cms.shop.adminSecret);
    assert.equal(cart.email, 'buyer20@example.com');
  }, { email: 'local' });
});

test('a JSON post of an address stores it in the cookie and is captured once', async () => {
  await withStorefrontSite(async ({ base, origin, admin, root, cms }) => {
    await api(base, admin, 'PUT', '/shop/admin/settings', { checkout: { reminderConsent: true } });
    const v = await cartReady(base, origin, admin);
    for (let i = 0; i < 2; i += 1) assert.equal((await v.postJson('/api/cms/cart/options', { email: 'ola@example.com', consent: true })).status, 200);
    const cookie = [...v.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    assert.equal(readCart({ headers: { cookie } }, cms.shop.adminSecret).email, 'ola@example.com');
    await cms.emailState.settled();
    assert.equal(capturedEvents(root).filter((row) => row.data.email === 'ola@example.com').length, 1);
  }, { email: 'local' });
});

test('the 21st address from the checkout update button shows the checkout page with the limit message', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const v = await cartReady(base, origin, admin);
    for (let i = 1; i <= 20; i += 1) assert.equal((await v.post('/api/cms/cart/options', { email: `kjoper${i}@example.com`, next: 'checkout' })).location, '/kasse', String(i));
    const blocked = await v.post('/api/cms/cart/options', { email: 'kjoper21@example.com', next: 'checkout' });
    assert.equal(blocked.status, 429);
    assert.match(blocked.text, /data-cms-page-kind="checkout"/);
    assert.match(blocked.text, /For mange forsøk/);
    const bot = await v.post('/api/cms/cart/options', { website: 'x', next: 'checkout' });
    assert.equal(bot.status, 400);
    assert.match(bot.text, /data-cms-page-kind="checkout"/);
  });
});

test('a filled honeypot is refused and saves nothing', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms }) => {
    const v = await cartReady(base, origin, admin);
    const options = await v.post('/api/cms/cart/options', { email: 'bot@example.com', website: 'https://spam.example' });
    assert.equal(options.status, 400);
    assert.match(options.text, /Skjemaet kunne ikke sendes/);
    const json = await v.postJson('/api/cms/checkout', { provider: 'stripe', terms: '1', email: 'bot@example.com', website: 'x' });
    assert.equal(json.status, 400);
    assert.equal(typeof json.data.message, 'string');
    const rows = (await api(base, admin, 'GET', '/shop/admin/checkouts')).data;
    assert.equal(rows.length, 0);
    const cookie = [...v.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const cart = readCart({ headers: { cookie } }, cms.shop.adminSecret);
    assert.equal(cart.email, '');
  }, { email: 'local' });
});

test('checkout fields name their autocomplete tokens', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'physical' });
    const card = await api(base, admin, 'POST', '/shop/admin/giftcards', { amount: 10000 });
    assert.equal(card.status, 201, JSON.stringify(card.data));
    const v = browser(origin);
    await v.post('/api/cms/cart/add', { product: product.id });
    await v.post('/api/cms/cart/giftcard', { code: card.data.code });
    const html = (await v.get('/kasse')).text;
    assert.match(html, /id="email"[^>]*autocomplete="email"/);
    assert.match(html, /id="country"[^>]*autocomplete="country"/);
    assert.match(html, /id="name"[^>]*autocomplete="name"/);
    assert.match(html, /id="line"[^>]*autocomplete="street-address"/);
    assert.match(html, /id="postal"[^>]*autocomplete="postal-code"/);
    assert.match(html, /id="city"[^>]*autocomplete="address-level2"/);
    assert.match(html, /id="note"[^>]*autocomplete="off"/);
    assert.match(html, /id="cms-website"[^>]*autocomplete="off"/);
    assert.match(html, /for="cms-website"/);
  });
});

test('every field on the cart and checkout pages has a label', async () => {
  await withStorefrontSite(async ({ base, origin, admin }) => {
    await api(base, admin, 'PUT', '/shop/admin/settings', { checkout: { reminderConsent: true, marketingConsent: { enabled: true, text: 'Ja, send meg tilbud' } } });
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { mode: 'softOptIn' } })).status, 200);
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5, kind: 'physical', options: [{ name: 'Farge', values: ['Rød', 'Blå'] }], variants: [{ id: 'r', optionValues: { Farge: 'Rød' }, stockQty: 2 }, { id: 'b', optionValues: { Farge: 'Blå' }, stockQty: 2 }] });
    const code = await api(base, admin, 'POST', '/shop/admin/discounts', { method: 'code', code: 'TEST10', type: 'percent', value: 10 });
    assert.equal(code.status, 201, JSON.stringify(code.data));
    const card = await api(base, admin, 'POST', '/shop/admin/giftcards', { amount: 10000 });
    const v = browser(origin);
    await v.post('/api/cms/cart/add', { product: product.id, variant: 'r' });
    await v.post('/api/cms/cart/code', { code: 'TEST10' });
    await v.post('/api/cms/cart/giftcard', { code: card.data.code });
    const cart = (await v.get('/handlekurv')).text;
    const checkout = (await v.get('/kasse')).text;
    const productPage = (await v.get(`/produkter/${product.id}`)).text;
    for (const [name, html] of [['cart', cart], ['checkout', checkout], ['product', productPage]]) {
      assert.ok(/<input\b/.test(html), name);
      assert.deepEqual(unlabelled(html), [], name);
    }
    for (const field of ['email', 'name', 'line', 'postal', 'city', 'country', 'consent', 'marketing', 'softOptOut', 'terms']) {
      assert.match(checkout, new RegExp(`name="${field}"`), field);
    }
    // The checker itself finds a field without a label.
    assert.equal(unlabelled('<form><input id="x" name="x"></form>').length, 1);
  }, { email: 'local' });
});
