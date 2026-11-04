// The personal-data registry (server/privacy/): a person who signed up, wrote through a form,
// bought, reviewed, booked, asked for a sign-in link and opted out is exported with a section per
// store and erased everywhere: afterwards no JSON or JSON-lines file in the data folder (backups
// aside, which expire) holds the address, the order stays for bookkeeping without it, the hub is
// asked to erase its copy, and the audit row holds only a hash. An unregistered store with the
// address is caught by the same scan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { SITE_KEY, api, browser, createProduct, emailBlock, employee, fakeHub, hubSignedHeaders, listen, login, payStripe } from './_shop-harness.js';
import createCmsRoutes from '../server/routes.js';
import { createTokenSigner } from '../server/admin-token.js';
import { emailIntentsPath } from '../server/email/jobs.js';
import { emailKeyPath } from '../server/email/key.js';
import { hubTarget } from '../server/hub-credential.js';
import { privacyAuditPath } from '../server/privacy/registry.js';
import { cmsSecretsDir } from '../server/secret.js';

const ERASE = 'erase-me@example.no';
const KEY = 'P'.repeat(43);
const SEED = {
  version: 1,
  site: { name: 'Eksempelbutikk', language: 'nb', domain: 'butikk.example.no' },
  lists: [{ id: 'seed-list-1', name: 'Nyhetsbrev', slug: 'nyhetsbrev' }],
  forms: [
    {
      id: 'f_contact',
      label: 'Kontakt oss',
      purpose: 'contact',
      destination: { type: 'inbox' },
      fieldMap: { navn: 'name', epost: 'email', melding: 'message' },
      fields: [
        { key: 'navn', name: 'navn', type: 'text' },
        { key: 'epost', name: 'epost', type: 'email' },
        { key: 'melding', name: 'melding', type: 'textarea' },
      ],
      pages: ['/kontakt'],
      reviewed: true,
    },
  ],
  pages: [{ route: '/', title: 'Hjem', kind: 'home', inNav: true }],
};

/** Every JSON and JSON-lines file under `root` (backups left out: an erase reaches them when they expire) that holds `needle`. */
function filesHolding(root, needle) {
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (rel === 'cms/backups') continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(json|jsonl)$/.test(name) && readFileSync(full, 'utf8').toLowerCase().includes(needle)) hits.push(rel);
    }
  };
  walk(root);
  return hits.sort();
}

async function withSeededShop(fn) {
  process.env.CMS_DEV_ECOMMERCE = '1';
  const hub = fakeHub();
  hub.state.siteConfig = { name: 'Eksempelbutikk', features: { ecommerce: true, emailMarketing: true }, email: emailBlock() };
  hub.state.email.key = KEY;
  hub.state.email.keyId = 'ek_1';
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-privacy-'));
  mkdirSync(cmsSecretsDir(root), { recursive: true });
  writeFileSync(emailKeyPath(root), JSON.stringify({ version: 1, hubOrigin: hubTarget(hubUrl).origin, committed: { keyId: 'ek_1', key: KEY, committedAt: new Date().toISOString() }, previous: null, pending: null, lastRequestAt: '' }));
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath: root, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret', siteSeed: SEED, hubEnroll: false });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    const admin = await login(base);
    await fn({ base, root, hub: hub.state, admin, cms: router.cms });
  } finally {
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    await new Promise((r) => hubServer.close(r));
    rmSync(root, { recursive: true, force: true });
  }
}

/** Every flow that stores the address. */
async function everyFlow({ base, hub, admin, root, cms }) {
  assert.equal((await fetch(`${base}/leads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ERASE, name: 'Erik', listSlug: 'nyhetsbrev', marketingAccept: true }) })).status, 201);
  const form = await browser(base).post('/forms/f_contact/submit', { navn: 'Erik', epost: ERASE, melding: `Svar meg på ${ERASE}` });
  assert.ok([200, 303].includes(form.status), `form ${form.status}`);
  const cup = await createProduct(base, admin, { name: 'Kopp', price: 150, reviewsEnabled: true });
  const v = browser(base);
  assert.equal((await v.post('/cart/add', { product: cup.id })).status, 303);
  const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email: ERASE });
  assert.equal(start.status, 303, start.text.slice(0, 300));
  const id = start.location.split('/').pop();
  hub.sessions.get(id).customerEmail = ERASE;
  assert.equal((await payStripe(hub, v, id)).status, 200);
  assert.equal((await v.post('/reviews', { product: cup.id, rating: '5', name: 'Erik', email: ERASE, text: 'Fin kopp' })).status, 201);
  assert.equal((await browser(base).post('/account/login', { email: ERASE })).status, 200);
  const service = await createProduct(base, admin, { name: 'Time', price: 500, kind: 'booking', booking: { durationMinutes: 30 } });
  const booking = await api(base, admin, 'POST', '/shop/admin/bookings', { productId: service.id, start: new Date(Date.now() + 86_400_000).toISOString(), customerName: 'Erik', customerEmail: ERASE, force: true });
  assert.equal(booking.status, 201, JSON.stringify(booking.data));
  // The email engine: the hub's opt-out row for the address and a step row.
  await cms.hubConfig.get({ fresh: true });
  hub.email.suppressions.push({ email: ERASE, scope: 'marketing', source: 'unsubscribe-link', at: '2026-11-04T08:00:00.000Z', updatedAt: '2026-11-04T08:00:00.000Z' });
  const hint = JSON.stringify({ type: 'suppression', siteId: 'site_1', at: new Date().toISOString() });
  assert.equal((await fetch(`${base}/email/hub-event`, { method: 'POST', headers: { 'content-type': 'application/json', ...hubSignedHeaders(KEY, `${base}/email/hub-event`, { body: hint }) }, body: hint })).status, 200);
  mkdirSync(path.dirname(emailIntentsPath(root)), { recursive: true });
  writeFileSync(emailIntentsPath(root), JSON.stringify({ version: 1, items: [{ id: 'int_1', kind: 'cart-recovery', email: ERASE, status: 'open', steps: [] }, { id: 'int_2', kind: 'cart-recovery', email: 'other@example.no', status: 'open', steps: [] }] }));
}

test('(c, d) export has a section per store; erase leaves the address in no file, keeps the order for bookkeeping and asks the hub to erase', async () => {
  await withSeededShop(async (ctx) => {
    const { base, root, hub, admin, cms } = ctx;
    await everyFlow(ctx);
    const before = filesHolding(root, ERASE);
    for (const file of ['cms/leads.json', 'cms/submissions.json', 'cms/orders.json', 'cms/checkouts.json', 'cms/shop/customers.json', 'cms/shop/reviews.json', 'cms/shop/loginTokens.json', 'cms/shop/bookings.json', 'cms/private/state/events.jsonl', 'cms/email/suppressions.json', 'cms/email/intents.json']) {
      assert.ok(before.includes(file), `the flows wrote the address to ${file} (${before.join(', ')})`);
    }

    const exported = await api(base, admin, 'POST', '/admin/privacy/export', { email: ERASE.toUpperCase() });
    assert.equal(exported.status, 200);
    assert.deepEqual(Object.keys(exported.data.stores).sort(), cms.privacy.list().map((s) => s.id).sort(), 'a section per registered store');
    assert.equal(exported.data.stores.leads.length, 1);
    assert.equal(exported.data.stores.orders.length, 1);
    assert.equal(exported.data.stores.customers.email, ERASE);
    assert.equal(exported.data.stores.email.optOut.scope, 'marketing');
    assert.equal(exported.data.stores.email.steps.length, 1);
    assert.ok(exported.data.stores.shop.reviews.length === 1 && exported.data.stores.shop.bookings.length === 1);

    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: ERASE })).status, 403);
    assert.equal((await api(base, admin, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: 'someone@example.no' })).status, 400, 'the address must be typed again');
    const erased = await api(base, admin, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: ERASE });
    assert.equal(erased.status, 200, JSON.stringify(erased.data));
    assert.deepEqual(erased.data.failed, []);
    assert.equal(erased.data.results.backups.action, 'expire');

    assert.deepEqual(filesHolding(root, ERASE), [], 'the address is in no file');
    const order = JSON.parse(readFileSync(path.join(root, 'cms', 'orders.json'), 'utf8'))[0];
    assert.ok(order.gdprErasedAt, 'the order is kept and marked');
    assert.equal(order.customerName, 'Ola Nordmann', 'with what bookkeeping needs');
    assert.deepEqual(hub.email.erased, [ERASE], 'the hub was asked to erase its copy');
    assert.equal(cms.emailEngine.isSuppressed(ERASE, 'campaign'), true, 'the opt-out still holds, as a hash');
    const intents = JSON.parse(readFileSync(emailIntentsPath(root), 'utf8')).items;
    assert.deepEqual(intents.map((r) => r.id), ['int_2'], 'other people\'s rows stay');
    const audit = readFileSync(privacyAuditPath(root), 'utf8');
    assert.match(audit, new RegExp(createHash('sha256').update(ERASE).digest('hex')));
    assert.equal(audit.includes(ERASE), false);

    // The scan is what catches a store nobody registered.
    writeFileSync(path.join(root, 'cms', 'unregistered-store.json'), JSON.stringify([{ email: ERASE }]));
    assert.deepEqual(filesHolding(root, ERASE), ['cms/unregistered-store.json']);
  });
});

test('(f) an Asoldi support session must give a reason to export or erase; the reason is audited', async () => {
  await withSeededShop(async ({ base, root }) => {
    const sso = { Authorization: `Bearer ${createTokenSigner('test-secret').sign({ role: 'admin', username: 'asoldi-support', rank: 'admin', sso: true, by: 'support@example.com' }, 60 * 60_000)}` };
    assert.equal((await api(base, sso, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: ERASE })).status, 400);
    assert.equal((await api(base, sso, 'POST', '/admin/privacy/export', { email: ERASE })).status, 400);
    const ok = await api(base, sso, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: ERASE, reason: 'The customer asked by e-mail' });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const row = JSON.parse(readFileSync(privacyAuditPath(root), 'utf8').trim().split('\n').at(-1));
    assert.equal(row.reason, 'The customer asked by e-mail');
    assert.match(row.actor, /^asoldi:/);
  });
});

test('the registry lists every store with its retention; old finished checkouts are removed by the retention job', async () => {
  await withSeededShop(async ({ base, admin, root, cms }) => {
    const stores = (await api(base, admin, 'GET', '/admin/privacy/stores')).data.stores;
    assert.deepEqual(stores.map((s) => s.id).sort(), ['backups', 'checkouts', 'customers', 'email', 'events', 'leads', 'orders', 'shop', 'submissions']);
    assert.ok(stores.every((s) => s.retention && s.retention.action));
    assert.equal(JSON.stringify(stores).match(/\bWS\d/), null, 'plain owner names');
    const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
    writeFileSync(path.join(root, 'cms', 'checkouts.json'), JSON.stringify([
      { ref: 'old', status: 'paid', createdAt: old, email: 'a@example.no' },
      { ref: 'new', status: 'paid', createdAt: new Date().toISOString(), email: 'b@example.no' },
    ]));
    const result = await cms.privacy.applyRetention(Date.now());
    assert.deepEqual(result.checkouts, { action: 'delete', removed: 1 });
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'checkouts.json'), 'utf8')).map((c) => c.ref), ['new']);
  });
});
