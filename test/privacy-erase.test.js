// The personal-data registry (server/privacy/): a person who signed up, wrote through a form,
// bought, reviewed, booked, asked for a sign-in link, used the withdrawal form and opted out is
// exported with a section per store and erased everywhere: afterwards no JSON or JSON-lines file in
// the data folder (backups aside, which expire) holds the address or the client address of the
// withdrawal, the order stays for bookkeeping without it, the hub is asked to erase its copy, and
// the audit row holds only a hash. Other people whose addresses contain the erased one (jan@ next
// to an@) keep every row byte for byte. An unregistered store with the address is caught by the
// same scan, and a hub that does not confirm its erase makes the erase answer 207.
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
import { createLocalOutbox } from '../server/email/hub.js';
import { emailIntentsPath } from '../server/email/jobs.js';
import { emailKeyPath } from '../server/email/key.js';
import { hubTarget } from '../server/hub-credential.js';
import { normalizePrivacyEmail, privacyAuditPath, reasonWithoutAddress } from '../server/privacy/registry.js';
import { mentions, scrub } from '../server/privacy/stores.js';
import { cmsSecretsDir } from '../server/secret.js';

const ERASE = 'an@example.no';
/** Other people whose addresses contain the erased one: none of their data may change. */
const OTHER = 'jan@example.no';
const SUFFIX = 'an@example.no.example';
const WITHDRAW_IP = '198.51.100.23';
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

/**
 * Every JSON and JSON-lines file under `root` (backups left out: an erase reaches them when they
 * expire) that holds `needle`, once the other people's addresses (which contain it) are taken out
 * of the text.
 */
function filesHolding(root, needle) {
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (rel === 'cms/backups') continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(json|jsonl)$/.test(name) && readFileSync(full, 'utf8').toLowerCase().split(OTHER).join('').split(SUFFIX).join('').includes(needle)) hits.push(rel);
    }
  };
  walk(root);
  return hits.sort();
}

/** The rows of a store file that hold `needle` (array items, `items`, mirror rows by key, or JSON lines), as JSON text. */
function rowsHolding(root, rel, needle) {
  const full = path.join(root, ...rel.split('/'));
  let text;
  try {
    text = readFileSync(full, 'utf8');
  } catch {
    return [];
  }
  if (rel.endsWith('.jsonl')) return text.split('\n').filter((line) => line.toLowerCase().includes(needle));
  const data = JSON.parse(text);
  const rows = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : data?.rows && typeof data.rows === 'object' ? Object.entries(data.rows) : [data];
  return rows.map((row) => JSON.stringify(row)).filter((row) => row.toLowerCase().includes(needle));
}

const STORE_FILES = ['cms/leads.json', 'cms/submissions.json', 'cms/orders.json', 'cms/checkouts.json', 'cms/shop/customers.json', 'cms/shop/reviews.json', 'cms/shop/loginTokens.json', 'cms/shop/bookings.json', 'cms/shop/discounts.json', 'cms/shop/audit.json', 'cms/private/state/events.jsonl', 'cms/email/suppressions.json', 'cms/email/intents.json'];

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

/** Every flow that stores an address, for one person. `hours` keeps the bookings apart. */
async function personFlows({ base, hub, admin }, { email, name, hours }) {
  assert.equal((await fetch(`${base}/leads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, name, listSlug: 'nyhetsbrev', marketingAccept: true }) })).status, 201);
  const form = await browser(base).post('/forms/f_contact/submit', { navn: name, epost: email, melding: `Svar meg på ${email}` });
  assert.ok([200, 303].includes(form.status), `form ${form.status}`);
  const cup = await createProduct(base, admin, { name: `Kopp ${name}`, price: 150, reviewsEnabled: true });
  const v = browser(base);
  assert.equal((await v.post('/cart/add', { product: cup.id })).status, 303);
  const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email });
  assert.equal(start.status, 303, start.text.slice(0, 300));
  const id = start.location.split('/').pop();
  hub.sessions.get(id).customerEmail = email;
  assert.equal((await payStripe(hub, v, id)).status, 200);
  assert.equal((await v.post('/reviews', { product: cup.id, rating: '5', name, email, text: 'Fin kopp' })).status, 201);
  assert.equal((await browser(base).post('/account/login', { email })).status, 200);
  const service = await createProduct(base, admin, { name: `Time ${name}`, price: 500, kind: 'booking', booking: { durationMinutes: 30 } });
  const booking = await api(base, admin, 'POST', '/shop/admin/bookings', { productId: service.id, start: new Date(Date.now() + hours * 3_600_000).toISOString(), customerName: name, customerEmail: email, force: true });
  assert.equal(booking.status, 201, JSON.stringify(booking.data));
  const order = (await api(base, admin, 'GET', '/orders')).data.find((o) => o.customerEmail === email);
  assert.ok(order?.number, 'the order is there');
  return { order };
}

/** Every flow that stores the address, for the erased person and the two whose addresses contain it. */
async function everyFlow(ctx) {
  const { base, hub, admin, root, cms } = ctx;
  await personFlows(ctx, { email: OTHER, name: 'Jan', hours: 30 });
  await personFlows(ctx, { email: SUFFIX, name: 'Anne', hours: 40 });
  const { order } = await personFlows(ctx, { email: ERASE, name: 'Erik', hours: 24 });
  // The withdrawal form (angreskjema) from the erased person, through the site's proxy.
  const withdrawal = await browser(base).post('/angreskjema', { order: order.number, email: ERASE, name: 'Erik', text: 'Koppen' }, { headers: { 'x-forwarded-for': WITHDRAW_IP } });
  assert.equal(withdrawal.status, 200);
  const audit = (await api(base, admin, 'GET', '/shop/admin/audit')).data.filter((row) => row.action === 'withdrawal');
  assert.equal(audit.length, 1);
  assert.equal('ip' in audit[0], false, 'the withdrawal row keeps no client address');
  assert.match(audit[0].ipHash, /^h:[0-9a-f]{32}$/, 'only its salted hash');
  // A discount used by all three: its use count per address.
  writeFileSync(path.join(root, 'cms', 'shop', 'discounts.json'), JSON.stringify([{ id: 'd_1', method: 'code', code: 'VELKOMMEN', usedCount: 3, usedBy: { [ERASE]: 1, [OTHER]: 1, [SUFFIX]: 1 } }]));
  // The email engine: the hub's opt-out rows and step rows.
  await cms.hubConfig.get({ fresh: true });
  for (const email of [ERASE, OTHER, SUFFIX]) hub.email.suppressions.push({ email, scope: 'marketing', source: 'unsubscribe-link', at: '2026-11-04T08:00:00.000Z', updatedAt: '2026-11-04T08:00:00.000Z' });
  const hint = JSON.stringify({ type: 'suppression', siteId: 'site_1', at: new Date().toISOString() });
  assert.equal((await fetch(`${base}/email/hub-event`, { method: 'POST', headers: { 'content-type': 'application/json', ...hubSignedHeaders(KEY, `${base}/email/hub-event`, { body: hint }) }, body: hint })).status, 200);
  mkdirSync(path.dirname(emailIntentsPath(root)), { recursive: true });
  writeFileSync(emailIntentsPath(root), JSON.stringify({ version: 1, items: [{ id: 'int_1', kind: 'cart-recovery', email: ERASE, status: 'open', steps: [] }, { id: 'int_2', kind: 'cart-recovery', email: OTHER, status: 'open', steps: [] }, { id: 'int_3', kind: 'cart-recovery', email: SUFFIX, status: 'open', steps: [] }] }));
}

test('(c, d) export has a section per store; erase leaves the address in no file, keeps the order for bookkeeping and asks the hub to erase', async () => {
  await withSeededShop(async (ctx) => {
    const { base, root, hub, admin, cms } = ctx;
    await everyFlow(ctx);
    const before = filesHolding(root, ERASE);
    for (const file of STORE_FILES) {
      assert.ok(before.includes(file), `the flows wrote the address to ${file} (${before.join(', ')})`);
    }
    const othersBefore = Object.fromEntries([OTHER, SUFFIX].map((who) => [who, Object.fromEntries(STORE_FILES.map((file) => [file, rowsHolding(root, file, who)]))]));
    for (const file of STORE_FILES.filter((f) => f !== 'cms/shop/audit.json')) assert.ok(othersBefore[OTHER][file].length > 0, `${OTHER} has rows in ${file}`);
    assert.deepEqual(filesHolding(root, WITHDRAW_IP), [], 'the client address of the withdrawal is in no file, before the erase too');

    const exported = await api(base, admin, 'POST', '/admin/privacy/export', { email: ERASE.toUpperCase() });
    assert.equal(exported.status, 200);
    assert.deepEqual(Object.keys(exported.data.stores).sort(), cms.privacy.list().map((s) => s.id).sort(), 'a section per registered store');
    assert.equal(exported.data.stores.leads.length, 1, 'only the erased person\'s lead, not the others\'');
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
    assert.deepEqual(filesHolding(root, WITHDRAW_IP), [], 'nor the client address of the withdrawal');
    // The discount row is shared by all three: only the erased person's use count moves to a hashed key.
    const discount = JSON.parse(readFileSync(path.join(root, 'cms', 'shop', 'discounts.json'), 'utf8'))[0];
    assert.deepEqual(discount.usedBy, { [`sha256:${createHash('sha256').update(ERASE).digest('hex')}`]: 1, [OTHER]: 1, [SUFFIX]: 1 });
    for (const who of [OTHER, SUFFIX]) {
      for (const file of STORE_FILES.filter((f) => f !== 'cms/shop/discounts.json')) {
        assert.deepEqual(rowsHolding(root, file, who), othersBefore[who][file], `${who}'s rows in ${file} are unchanged`);
      }
      assert.equal(cms.emailEngine.isSuppressed(who, 'campaign'), true, `${who}'s opt-out is untouched`);
    }
    const withdrawalRow = JSON.parse(readFileSync(path.join(root, 'cms', 'shop', 'audit.json'), 'utf8')).find((row) => row.action === 'withdrawal');
    assert.equal(withdrawalRow.ipHash, '', 'the hash of the client address goes with the erase');
    assert.equal(withdrawalRow.email, '');
    const order = JSON.parse(readFileSync(path.join(root, 'cms', 'orders.json'), 'utf8'))[0];
    assert.ok(order.gdprErasedAt, 'the order is kept and marked');
    assert.equal(order.customerName, 'Ola Nordmann', 'with what bookkeeping needs');
    assert.deepEqual(hub.email.erased, [ERASE], 'the hub was asked to erase its copy');
    assert.equal(cms.emailEngine.isSuppressed(ERASE, 'campaign'), true, 'the opt-out still holds, as a hash');
    const intents = JSON.parse(readFileSync(emailIntentsPath(root), 'utf8')).items;
    assert.deepEqual(intents.map((r) => r.id), ['int_2', 'int_3'], 'other people\'s rows stay');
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

test('(c, f) a reason that names the address is stored without it: both audit logs hold [e-post] in its place', async () => {
  await withSeededShop(async ({ base, root, admin }) => {
    const sso = { Authorization: `Bearer ${createTokenSigner('test-secret').sign({ role: 'admin', username: 'asoldi-support', rank: 'admin', sso: true, by: 'support@example.com' }, 60 * 60_000)}` };
    const exported = await api(base, sso, 'POST', '/admin/privacy/export', { email: ERASE, reason: 'Innsyn for AN@example.no (e-post=an@example.no), ikke jan@example.no' });
    assert.equal(exported.status, 200);
    const erased = await api(base, sso, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: ERASE, reason: `Kunden ${ERASE} ba om sletting på telefon` });
    assert.equal(erased.status, 200, JSON.stringify(erased.data));
    const owner = await api(base, admin, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: ERASE, reason: `Gjentatt for <${ERASE}>` });
    assert.equal(owner.status, 200);
    const rows = readFileSync(privacyAuditPath(root), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(rows.map((r) => [r.action, r.reason]), [
      ['export', 'Innsyn for [e-post] (e-post=[e-post]), ikke jan@example.no'],
      ['erase', 'Kunden [e-post] ba om sletting på telefon'],
      ['erase', 'Gjentatt for <[e-post]>'],
    ]);
    const signIn = JSON.parse(readFileSync(path.join(root, 'cms', 'audit.json'), 'utf8')).filter((row) => String(row.action).startsWith('privacy-'));
    assert.deepEqual(signIn.map((r) => [r.action, r.reason]), [
      ['privacy-export', 'Innsyn for [e-post] (e-post=[e-post]), ikke jan@example.no'],
      ['privacy-erase', 'Kunden [e-post] ba om sletting på telefon'],
    ]);
    for (const file of ['cms/private/state/privacy-audit.jsonl', 'cms/audit.json']) {
      // jan@example.no (another person, named in the export reason) contains the address as text.
      assert.equal(readFileSync(path.join(root, ...file.split('/')), 'utf8').toLowerCase().split(OTHER).join('').split(ERASE).length - 1, 0, `${file} holds the address 0 times`);
    }
    assert.deepEqual(filesHolding(root, ERASE), [], 'the address is in no file');
  });
});

test('an apostrophe in the local part is an address: export, erase and the reason work for it', async () => {
  const APOS = "o'neil@example.no";
  assert.equal(normalizePrivacyEmail(" O'Neil@Example.no "), APOS);
  assert.equal(normalizePrivacyEmail("o'neil@exam'ple.no"), '', 'never in the domain');
  assert.equal(reasonWithoutAddress(APOS, "Kunden O'Neil@example.no ringte; neil@example.no er en annen"), 'Kunden [e-post] ringte; neil@example.no er en annen');
  assert.equal(reasonWithoutAddress('neil@example.no', "o'neil@example.no og 'neil@example.no'"), "o'neil@example.no og '[e-post]'");
  await withSeededShop(async ({ base, root, admin }) => {
    assert.equal((await fetch(`${base}/leads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: APOS, name: 'Neil', listSlug: 'nyhetsbrev', marketingAccept: true }) })).status, 201);
    const exported = await api(base, admin, 'POST', '/admin/privacy/export', { email: APOS });
    assert.equal(exported.status, 200, JSON.stringify(exported.data));
    assert.equal(exported.data.stores.leads.length, 1);
    const erased = await api(base, admin, 'POST', '/admin/privacy/erase', { email: APOS, confirm: APOS });
    assert.equal(erased.status, 200, JSON.stringify(erased.data));
    assert.equal(readFileSync(path.join(root, 'cms', 'leads.json'), 'utf8').includes(APOS), false);
  });
});

test('the registry lists every store with its retention; old finished checkouts are counted in report mode and removed in delete mode', async () => {
  await withSeededShop(async ({ base, admin, root, cms }) => {
    const stores = (await api(base, admin, 'GET', '/admin/privacy/stores')).data.stores;
    assert.deepEqual(stores.map((s) => s.id).sort(), ['analytics-events', 'api-access-log', 'backups', 'blog-queue-tombstones', 'capi-log', 'capi-pending', 'change-requests-outbox', 'checkouts', 'customer-access', 'customers', 'email', 'events', 'leads', 'orders', 'shop', 'submissions', 'test-archive', 'waitlist', 'webhook-deliveries']);
    assert.ok(stores.every((s) => s.retention && s.retention.action));
    assert.equal(JSON.stringify(stores).match(/\bWS\d/), null, 'plain owner names');
    const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
    writeFileSync(path.join(root, 'cms', 'checkouts.json'), JSON.stringify([
      { ref: 'old', status: 'paid', createdAt: old, email: 'a@example.no' },
      { ref: 'new', status: 'paid', createdAt: new Date().toISOString(), email: 'b@example.no' },
    ]));
    const report = await cms.privacy.applyRetention(Date.now());
    assert.equal(report.mode, 'report');
    assert.deepEqual(report.stores.checkouts, { action: 'delete', candidates: 1, removed: 0 });
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'checkouts.json'), 'utf8')).map((c) => c.ref), ['old', 'new'], 'report mode removes nothing');
    const result = await cms.privacy.applyRetention(Date.now(), { mode: 'delete' });
    assert.deepEqual(result.stores.checkouts, { action: 'delete', candidates: 1, removed: 1 });
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'cms', 'checkouts.json'), 'utf8')).map((c) => c.ref), ['new']);
  });
});

test('whole addresses only: mentions and scrub never touch an address that merely contains the erased one', () => {
  const rows = [
    { email: 'jan@example.no', note: 'skriv til jan@example.no' },
    { email: 'j.an@example.no' },
    { email: 'an@example.no.example' },
    { email: 'an@example.noshop.example' },
    { email: 'x+an@example.no', note: "skriv til o'an@example.no eller x_an@example.no" },
    { usedBy: { 'jan@example.no': 2 } },
  ];
  for (const row of rows) {
    assert.equal(mentions(row, 'an@example.no'), false, JSON.stringify(row));
    assert.deepEqual(scrub(row, 'an@example.no'), [row, false]);
  }
  for (const text of ['an@example.no', 'AN@Example.NO', '<an@example.no>', 'mailto:an@example.no', 'Skriv til an@example.no.', '"an@example.no"', 'til an@example.no, takk',
    'e-post=an@example.no', 'https://butikk.example.no/?email=an@example.no&x=1', 'kunde/an@example.no', '{an@example.no}', '#an@example.no', "'an@example.no'", "an@example.no's ordre"]) {
    assert.equal(mentions({ text }, 'an@example.no'), true, text);
  }
  assert.deepEqual(scrub({ a: 'an@example.no', b: 'til an@example.no og jan@example.no.', c: { 'an@example.no': 1, 'jan@example.no': 2 } }, 'an@example.no')[0], {
    a: '',
    b: 'til [slettet] og jan@example.no.',
    c: { [`sha256:${createHash('sha256').update('an@example.no').digest('hex')}`]: 1, 'jan@example.no': 2 },
  });
  assert.deepEqual(scrub({ note: 'Bestilt via ?email=an@example.no, e-post=an@example.no, kunde/an@example.no og {an@example.no}' }, 'an@example.no')[0], {
    note: 'Bestilt via ?email=[slettet], e-post=[slettet], kunde/[slettet] og {[slettet]}',
  });
});

test('the local outbox erase deletes mail to the erased address only, never mail to an address that contains it', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-outbox-'));
  try {
    let t = Date.parse('2026-11-04T09:00:00Z');
    const outbox = createLocalOutbox({ dataPath: root, clock: () => (t += 1000) });
    outbox.write({ kind: 'test', to: { email: ERASE }, subject: 'Hei', html: '<p>Hei</p>', text: 'Hei' });
    outbox.write({ kind: 'test', to: { email: OTHER }, subject: 'Hei', html: `<p>Kopi til ${OTHER}</p>`, text: 'Hei' });
    outbox.write({ kind: 'test', to: { email: SUFFIX }, subject: 'Hei', html: '<p>Hei</p>', text: 'Hei' });
    outbox.write({ kind: 'test', to: { email: 'eier@example.no' }, subject: 'Ny ordre', html: `<p>Fra ${ERASE}.</p>`, text: '' });
    assert.equal(outbox.erase(ERASE), 2, 'the mail to the address and the mail that names it');
    assert.deepEqual(outbox.list().map((m) => m.to).sort(), [OTHER, SUFFIX].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an erase the hub does not confirm (an error, or no key here) answers 207 with the email store failed; a repeat completes it', async () => {
  await withSeededShop(async ({ base, root, hub, admin, cms }) => {
    await cms.hubConfig.get({ fresh: true });
    assert.equal((await fetch(`${base}/leads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ERASE, name: 'Erik', listSlug: 'nyhetsbrev', marketingAccept: true }) })).status, 201);
    const erase = () => api(base, admin, 'POST', '/admin/privacy/erase', { email: ERASE, confirm: ERASE });
    hub.email.eraseStatus = { status: 503, body: { ok: false, code: 'unavailable' } };
    const failed = await erase();
    assert.equal(failed.status, 207, JSON.stringify(failed.data));
    assert.equal(failed.data.ok, false);
    assert.deepEqual(failed.data.failed, ['email']);
    assert.equal(failed.data.results.email.error, 'hub_unavailable');
    assert.equal(failed.data.results.leads.removed, 1, 'the local stores are erased all the same');
    assert.deepEqual(hub.email.erased, []);

    // Without a key here the hub cannot be asked, though it may hold the address: also 207.
    const keyFile = readFileSync(emailKeyPath(root), 'utf8');
    rmSync(emailKeyPath(root));
    const noKey = await erase();
    assert.equal(noKey.status, 207);
    assert.equal(noKey.data.results.email.error, 'hub_not_provisioned');

    writeFileSync(emailKeyPath(root), keyFile);
    hub.email.eraseStatus = null;
    const done = await erase();
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.deepEqual(done.data.failed, []);
    assert.deepEqual(hub.email.erased, [ERASE]);
    const audit = readFileSync(privacyAuditPath(root), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(audit.map((row) => row.failed), [['email'], ['email'], []], 'each attempt is in the audit log');
  });
});
