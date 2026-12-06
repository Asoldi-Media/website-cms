// The email state of a contact (server/email/email-state.js): eligibility, double opt-in, lead
// hardening, the migration of legacy consents, suppression sync and erase.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { api } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { eligibility, resolveIdentity } from '../server/email/email-state.js';
import { emailIntentsPath } from '../server/email/jobs.js';
import { formsRuntimeScript } from '../server/forms.js';

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };

function post(base, url, body, headers = {}) {
  return fetch(`${base}${url}`, { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });
}

function row(cms, email) {
  return cms.shop.customers.get(email);
}

/** Newest mail in the local outbox with its HTML. */
function newestMail(cms) {
  const [meta] = cms.emailEngine.outbox.list(1);
  if (!meta) return null;
  const html = readdirSync(cms.emailEngine.outbox.dir).filter((n) => n.endsWith('.html')).sort().at(-1);
  return { ...meta, html: html ? readFileSync(path.join(cms.emailEngine.outbox.dir, html), 'utf8') : '' };
}

function confirmToken(mail) {
  const m = /token=([A-Za-z0-9_.%-]+)/.exec(mail.html);
  return m ? decodeURIComponent(m[1]) : '';
}

test('eligibility: the five states, and a lead without a confirmation is never eligible', () => {
  const granted = { status: 'granted' };
  const base = (emailState, marketing = granted) => ({ consent: { marketing }, emailState });
  assert.equal(eligibility({ consent: { marketing: null } }), 'none');
  assert.equal(eligibility(base({}, { status: 'withdrawn' })), 'none');
  assert.equal(eligibility(base({})), 'unverified', 'consent without evidence');
  assert.equal(eligibility(base({ evidence: { grade: 'legacy' } })), 'unverified');
  assert.equal(eligibility(base({ evidence: { grade: 'checkout' }, doubleOptIn: { required: false } })), 'eligible');
  assert.equal(eligibility(base({ evidence: { grade: 'form-label' }, doubleOptIn: { required: true } })), 'pending_doi');
  assert.equal(eligibility(base({ evidence: { grade: 'form-label' }, doubleOptIn: { required: true, confirmedAt: 'x' } })), 'eligible');
  assert.equal(eligibility(base({ evidence: { grade: 'form-label' }, doubleOptIn: { required: false } })), 'eligible');
  assert.equal(eligibility(base({ evidence: { grade: 'lead-api' }, doubleOptIn: { required: true } })), 'pending_doi');
  assert.equal(eligibility(base({ evidence: { grade: 'lead-api' }, doubleOptIn: { required: false } })), 'unverified');
  assert.equal(eligibility(base({ evidence: { grade: 'lead-api' }, doubleOptIn: { required: true, confirmedAt: 'x' } })), 'eligible');
  assert.equal(eligibility(base({ evidence: { grade: 'checkout' }, suppression: { scope: 'marketing' } })), 'suppressed');
  assert.equal(eligibility(base({ evidence: { grade: 'mystery' } })), 'unverified');
});

test('identity: the shop seller block first, then the email identity, field by field', () => {
  const identity = resolveIdentity({ shopSettings: { seller: { legalName: 'Nordlys Handel AS', orgNumber: '123 456 780', address: 'Storgata 1', postal: '0001', city: 'Test', email: '' } }, emailSettings: { identity: { legalName: 'Annet AS', address: 'Annen vei 2', email: 'post@example.com' } } });
  assert.deepEqual(identity, { legalName: 'Nordlys Handel AS', orgNumber: '123 456 780', address: 'Storgata 1, 0001 Test', email: 'post@example.com', personalName: '' });
  assert.deepEqual(resolveIdentity({}), { legalName: '', orgNumber: '', address: '', email: '', personalName: '' });
});

test('a footer newsletter form with only an e-mail makes a pending_doi contact; the double opt-in POST makes it eligible with evidence', async () => {
  await withEmailSite(async ({ base, cms }) => {
    const res = await post(base, '/forms/frm_footer/submit', { email: 'Kari@Example.com', _cms_page: '/' });
    assert.equal(res.status, 201);
    await cms.emailState.settled();
    const pending = row(cms, 'kari@example.com');
    assert.equal(eligibility(pending), 'pending_doi');
    assert.equal(pending.emailState.eligibility, 'pending_doi');
    assert.equal(pending.consent.marketing.status, 'granted');
    assert.equal(pending.emailState.doubleOptIn.required, true);
    assert.equal(pending.emailState.doubleOptIn.sends, 1);
    const mail = newestMail(cms);
    assert.equal(mail.kind, 'double-opt-in');
    assert.equal(mail.to, 'kari@example.com');
    const token = confirmToken(mail);
    assert.ok(token, 'the mail carries the confirmation link');
    assert.match(mail.html, /Avsender:/);
    assert.match(mail.html, /\{\{\s*preferencesUrl\s*\}\}/);

    // A page view of the link changes nothing (mail scanners follow links); the POST confirms.
    const page = await fetch(`${base}/email/confirm?token=${encodeURIComponent(token)}`);
    assert.equal(page.status, 200);
    assert.equal(eligibility(row(cms, 'kari@example.com')), 'pending_doi');
    const done = await post(base, '/email/confirm', { token });
    assert.equal(done.status, 200);
    const eligible = row(cms, 'kari@example.com');
    assert.equal(eligibility(eligible), 'eligible');
    assert.equal(eligible.emailState.evidence.grade, 'form-label');
    assert.equal(eligible.emailState.evidence.formId, 'frm_footer');
    assert.equal(eligible.emailState.evidence.page, '/');
    assert.equal(eligible.emailState.evidence.formHeading, 'Bli med i klubben');
    assert.equal(eligible.emailState.evidence.button, 'Meld meg på');
    assert.match(eligible.emailState.evidence.textHash, /^sha256:[0-9a-f]{64}$/);
    assert.match(eligible.emailState.evidence.ipHash, /^h:/);
    assert.ok(eligible.emailState.doubleOptIn.confirmedAt);
    assert.equal(JSON.stringify(eligible).includes('127.0.0.1'), false, 'the address of the visitor is kept only as a salted hash');
    assert.equal((await post(base, '/email/confirm', { token })).status, 200, 'a second click is harmless');
    assert.equal((await post(base, '/email/confirm', { token: `${token}x` })).status, 400, 'a made-up token is refused');
  }, { mode: 'local', siteSeed: SEED });
});

test('a bound form with a marketing box needs the box ticked; terms are never consent', async () => {
  await withEmailSite(async ({ base, cms }) => {
    // The box is in the form but not ticked (the runtime leaves it out): no consent.
    assert.equal((await post(base, '/forms/frm_box/submit', { email: 'ikke@example.com' })).status, 201);
    // Ticked: pending until confirmed.
    assert.equal((await post(base, '/forms/frm_box/submit', { email: 'ja@example.com', samtykke: 'on' })).status, 201);
    // A contact form whose privacy box is bound as termsAccept.
    assert.equal((await post(base, '/forms/frm_contact/submit', { navn: 'Ola', epost: 'ola@example.com', personvern: 'on' })).status, 201);
    await cms.emailState.settled();
    assert.equal(row(cms, 'ikke@example.com'), null);
    assert.equal(eligibility(row(cms, 'ja@example.com')), 'pending_doi');
    assert.equal(row(cms, 'ja@example.com').emailState.evidence.label, 'Ja, send meg nyhetsbrev');
    assert.equal(row(cms, 'ola@example.com'), null, 'a terms box yields no marketing consent');
    const consents = cms.shop.customers.all().filter((c) => c.consent.marketing);
    assert.equal(consents.length, 1);
    assert.equal(cms.emailEngine.outbox.list(10).length, 1, 'only the one signup gets a mail');
  }, { mode: 'local', siteSeed: SEED });
});

test('POST /leads with marketingAccept and an old marketingAcceptAt stores the server time and stays pending_doi', async () => {
  await withEmailSite(async ({ base, cms, admin }) => {
    const before = Date.now();
    const res = await post(base, '/leads', { email: 'lead@example.com', name: 'Lars', marketingAccept: true, marketingAcceptAt: '2020-01-01T00:00:00.000Z', createdAt: '2020-01-01T00:00:00.000Z', signupAt: '2020-01-01T00:00:00.000Z', id: 'lead-made-up', source: 'api' });
    assert.equal(res.status, 201);
    await cms.emailState.settled();
    const leads = await api(base, admin, 'GET', '/leads?email=lead@');
    assert.equal(leads.data.length, 1);
    assert.notEqual(leads.data[0].id, 'lead-made-up');
    assert.ok(Date.parse(leads.data[0].marketingAcceptAt) >= before - 1000, `server time, not ${leads.data[0].marketingAcceptAt}`);
    assert.ok(Date.parse(leads.data[0].signupAt) >= before - 1000);
    const contact = row(cms, 'lead@example.com');
    assert.equal(eligibility(contact), 'pending_doi');
    assert.equal(contact.emailState.evidence.grade, 'lead-api');
    // Without the confirmation it is never eligible; after it, it is.
    const token = confirmToken(newestMail(cms));
    assert.equal((await post(base, '/email/confirm', { token })).status, 200);
    assert.equal(eligibility(row(cms, 'lead@example.com')), 'eligible');
    // A lead without marketingAccept makes no contact and sends no mail.
    assert.equal((await post(base, '/leads', { email: 'bare@example.com' })).status, 201);
    await cms.emailState.settled();
    assert.equal(row(cms, 'bare@example.com'), null);
  }, { mode: 'local', siteSeed: SEED });
});

test('the 11th POST /leads from one address in 15 minutes gets 429', async () => {
  await withEmailSite(async ({ base }) => {
    for (let i = 1; i <= 10; i += 1) assert.equal((await post(base, '/leads', { email: `n${i}@example.com` })).status, 201, `post ${i}`);
    assert.equal((await post(base, '/leads', { email: 'n11@example.com' })).status, 429);
  }, { mode: 'local', siteSeed: SEED });
});

test('time trap: a submission one second after render sends no mail; a slow one does; an altered render time is treated as fast', async () => {
  await withEmailSite(async ({ base, cms, admin }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { signup: { minFillSeconds: 1 } })).status, 200);
    const script = await fetch(`${base}/forms-runtime.js`).then((r) => r.text());
    assert.match(script, /forms\/ts/, 'the runtime asks for a render time while the engine is on');
    const ts = (await fetch(`${base}/forms/ts`).then((r) => r.json())).ts;
    assert.match(ts, /^\d+\.[A-Za-z0-9_-]+$/);
    assert.equal((await post(base, '/forms/frm_footer/submit', { email: 'rask@example.com', _ts: ts })).status, 201);
    assert.equal((await post(base, '/forms/frm_footer/submit', { email: 'falsk@example.com', _ts: `${Date.now() - 60_000}.AAAA` })).status, 201);
    await cms.emailState.settled();
    assert.equal(cms.emailEngine.outbox.list(10).length, 0, 'no mail for a fast or altered submission');
    assert.equal(row(cms, 'rask@example.com'), null);
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await post(base, '/forms/frm_footer/submit', { email: 'rolig@example.com', _ts: ts })).status, 201);
    await cms.emailState.settled();
    assert.equal(cms.emailEngine.outbox.list(10).length, 1);
    assert.equal(eligibility(row(cms, 'rolig@example.com')), 'pending_doi');
    assert.equal(JSON.stringify(row(cms, 'rolig@example.com')).includes(ts), false, 'the render time is not kept as a form field');
  }, { mode: 'local', siteSeed: SEED });
});

test('double opt-in limits: one mail per cooldown, a cap on unconfirmed sends, a surge alert and a pause that the owner lifts', async () => {
  await withEmailSite(async ({ base, origin, cms, admin, hub }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { signup: { cooldownDays: 7, maxUnconfirmedSends: 2, alertPerDay: 3, pauseAbovePerDay: 5 } })).status, 200);
    for (let i = 0; i < 2; i += 1) await post(base, '/forms/frm_footer/submit', { email: 'samme@example.com' });
    await cms.emailState.settled();
    assert.equal(cms.emailEngine.outbox.list(10).length, 1, 'the second signup inside the cooldown sends nothing');
    assert.equal(row(cms, 'samme@example.com').emailState.doubleOptIn.sends, 1);
    // Past the cooldown the second mail goes; the third is over the cap.
    const day = 8 * 24 * 60 * 60_000;
    const second = await cms.emailState.requestDoi("samme@example.com", { now: Date.now() + day, origin });
    assert.equal(second.sent, true, JSON.stringify(second));
    assert.deepEqual(await cms.emailState.requestDoi('samme@example.com', { now: Date.now() + 2 * day, origin }), { sent: false, reason: 'max_unconfirmed' });
    // Signups 4 and 5 alert the owner (once); the 6th pauses the mail.
    for (const n of ['a', 'b']) await post(base, '/forms/frm_footer/submit', { email: `${n}@example.com` });
    await cms.emailState.settled();
    assert.equal(hub.formPosts.filter((p) => p._cms_form === 'Mange påmeldinger').length, 1, 'one owner notice for the surge');
    const mailsBefore = cms.emailEngine.outbox.list(50).length;
    await post(base, '/forms/frm_footer/submit', { email: 'c@example.com' });
    await post(base, '/forms/frm_footer/submit', { email: 'd@example.com' });
    await cms.emailState.settled();
    assert.equal(cms.emailState.doiPaused(), true);
    assert.equal(eligibility(row(cms, 'd@example.com')), 'pending_doi', 'the signup is kept');
    assert.equal(cms.emailEngine.outbox.list(50).length, mailsBefore + 1, 'only the signup before the pause got its mail');
    assert.deepEqual((await api(base, admin, 'POST', '/email/signups/resume', {})).data, { resumed: true });
    assert.equal(cms.emailState.doiPaused(), false);
    assert.equal((await cms.emailState.requestDoi('d@example.com', { origin })).sent, true);
  }, { mode: 'local', siteSeed: SEED });
});

test('migration: legacy consents become unverified and none is eligible; it runs once and adds the system templates', async () => {
  const seedData = (dataPath) => {
    mkdirSync(path.join(dataPath, 'cms'), { recursive: true });
    const lead = (id, email, accepted) => ({ id, listId: 'l1', name: id, email, sms: '', whatsapp: '', language: 'nb', signupAt: '2025-01-01T00:00:00.000Z', marketingAccept: accepted, marketingAcceptAt: accepted ? '2025-01-02T00:00:00.000Z' : '', termsAccept: false, termsAcceptedAt: '', source: 'old-form', formId: '', extra: {}, createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' });
    writeFileSync(path.join(dataPath, 'cms', 'leads.json'), JSON.stringify([lead('a', 'a@example.com', true), lead('b', 'b@example.com', true), lead('c', 'c@example.com', false)]));
    mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
    const customer = (id, email) => ({ id, email, name: id, orderIds: ['o1'], totalSpentMinor: 100, sources: ['checkout'], consent: { marketing: null }, createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' });
    writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify([customer('cus_1', 'k1@example.com'), customer('cus_2', 'k2@example.com')]));
  };
  await withEmailSite(async ({ cms, dataPath }) => {
    await cms.emailState.settled();
    const first = JSON.parse(readFileSync(path.join(dataPath, 'cms', 'email', 'state-meta.json'), 'utf8'));
    assert.equal(first.version, 2, 'the migration ran at start');


    assert.equal(first.marked, 2);
    const all = cms.shop.customers.all();
    const states = all.map((c) => eligibility(c));
    assert.equal(states.filter((s) => s === 'unverified').length, 2);
    assert.equal(states.filter((s) => s === 'eligible').length, 0);
    assert.equal(all.length, 4, '3 leads (2 accepted) and 2 customers: the accepted leads become contacts');
    assert.equal(row(cms, 'a@example.com').emailState.evidence.grade, 'legacy');
    assert.equal(row(cms, 'a@example.com').emailState.evidence.at, '2025-01-02T00:00:00.000Z');
    assert.equal(row(cms, 'c@example.com'), null);
    assert.equal(row(cms, 'k1@example.com').emailState, undefined);
    assert.equal(eligibility(row(cms, 'k1@example.com')), 'none');
    assert.equal(first.seeded, 9, 'the nine system templates are added');
    assert.equal((await cms.emailState.ensureMigrated()).ran, false, 'once');
  }, { mode: 'local', seedData });
});

test('a newsletter form on a site without the newsletter feature makes an inbox message and an owner notice, not a list lead', async () => {
  await withEmailSite(async ({ base, cms, admin, hub }) => {
    const features = await api(base, admin, 'GET', '/features');
    const off = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'email.newsletter': false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    const res = await post(base, '/forms/frm_footer/submit', { email: 'tier1@example.com' });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).kind, 'submission');
    await cms.emailState.settled();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await api(base, admin, 'GET', '/leads')).data.length, 0, '0 list leads');
    assert.equal((await api(base, admin, 'GET', '/submissions')).data.length, 1);
    assert.equal(hub.formPosts.length, 1, '1 owner notice');
    assert.equal(row(cms, 'tier1@example.com'), null, 'no implied newsletter data accrues');
    assert.equal(cms.emailEngine.outbox.list(5).length, 0);
  }, { mode: 'local', siteSeed: SEED });
});

test('an erase removes the e-mail state, the intents and the hub copy; orders stay', async () => {
  await withEmailSite(async ({ base, cms, admin, email, dataPath }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'slett@example.com' });
    await cms.emailState.settled();
    assert.ok(row(cms, 'slett@example.com').emailState);
    mkdirSync(path.dirname(emailIntentsPath(dataPath)), { recursive: true });
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify({ version: 1, items: [{ id: 'i1', kind: 'cart-recovery', email: 'slett@example.com', status: 'open', steps: [] }, { id: 'i2', kind: 'cart-recovery', email: 'annen@example.com', status: 'open', steps: [] }] }));
    cms.shop.store.createOrder({ number: '1', productName: 'Lue', lines: [], customerEmail: 'slett@example.com', totalMinor: 100, currency: 'NOK', amount: 1, status: 'new' });
    const res = await api(base, admin, 'POST', '/admin/privacy/erase', { email: 'slett@example.com', confirm: 'slett@example.com' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(row(cms, 'slett@example.com'), null, 'the contact and its email state are gone');
    const intents = JSON.parse(readFileSync(emailIntentsPath(dataPath), 'utf8')).items;
    assert.deepEqual(intents.map((i) => i.id), ['i2'], 'only the other address keeps its steps');
    assert.deepEqual(email.erased, ['slett@example.com'], 'the hub DELETE was called');
    const orders = cms.shop.store.getAllOrders();
    assert.equal(orders.length, 1, 'the order stays for bookkeeping');
    assert.equal(orders[0].customerEmail === 'slett@example.com', false, 'without the address');
  }, { mode: 'engine', siteSeed: SEED });
});

test('a hub suppression sets email.suppression within one tick; a resubscribe row clears it', async () => {
  await withEmailSite(async ({ base, cms, email }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'ut@example.com' });
    await cms.emailState.settled();
    const token = confirmToken(email.sends.find((s) => s.kind === 'double-opt-in') || { html: '' });
    assert.ok(token, 'the double opt-in mail went through the hub with kind double-opt-in');
    assert.equal(email.sends.find((s) => s.kind === 'double-opt-in').to.email, 'ut@example.com');
    assert.equal((await post(base, '/email/confirm', { token })).status, 200);
    assert.equal(eligibility(row(cms, 'ut@example.com')), 'eligible');
    const at = new Date().toISOString();
    email.suppressions.push({ email: 'ut@example.com', scope: 'marketing', source: 'unsubscribe', at, updatedAt: at });
    const tick = await cms.emailEngine.tick({});
    assert.equal(tick.ran, true);
    const suppressed = row(cms, 'ut@example.com');
    assert.equal(suppressed.emailState.suppression.scope, 'marketing');
    assert.equal(suppressed.emailState.suppression.source, 'unsubscribe');
    assert.equal(eligibility(suppressed), 'suppressed');
    const later = new Date(Date.now() + 5000).toISOString();
    email.suppressions.push({ email: 'ut@example.com', scope: 'none', source: 'resubscribe', at: later, updatedAt: later });
    await cms.emailEngine.tick({});
    assert.equal(eligibility(row(cms, 'ut@example.com')), 'eligible');
    assert.equal(email.sends.filter((s) => s.kind === 'double-opt-in').length, 1);
  }, { mode: 'engine', siteSeed: SEED });
});

test('a hub that is down or a contact sync switch off changes nothing; sync happens only when the hub asks', async () => {
  await withEmailSite(async ({ base, cms, email }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'sync@example.com' });
    await cms.emailState.settled();
    const token = confirmToken(email.sends.find((s) => s.kind === 'double-opt-in'));
    await post(base, '/email/confirm', { token });
    await cms.emailState.settled();
    assert.equal(email.calls.includes('POST /contacts'), false, 'no contact sync unless config.email.syncContacts is true');
  }, { mode: 'engine', siteSeed: SEED });
  await withEmailSite(async ({ base, cms, email }) => {
    await cms.hubConfig.get({ fresh: true });
    await post(base, '/forms/frm_footer/submit', { email: 'sync@example.com' });
    await cms.emailState.settled();
    const token = confirmToken(email.sends.find((s) => s.kind === 'double-opt-in'));
    await post(base, '/email/confirm', { token });
    await cms.emailState.settled();
    assert.equal(email.calls.includes('POST /contacts'), true, 'the contact is synced when the hub asks for it');
  }, { mode: 'engine', siteSeed: SEED, emailBlockOver: { syncContacts: true } });
});

test('negative control: with the engine off nothing changes (client time kept, no rate limit, no contact, old runtime, no extra files)', async () => {
  for (const mode of ['legacy', 'unknown']) {
    await withEmailSite(async ({ base, cms, admin, dataPath }) => {
      assert.equal(cms.emailState.active(), false, mode);
      for (let i = 1; i <= 12; i += 1) {
        const res = await post(base, '/leads', { email: `old${i}@example.com`, marketingAccept: true, marketingAcceptAt: '2020-01-01T00:00:00.000Z' });
        assert.equal(res.status, 201, `${mode} post ${i}: no 429 without the engine`);
      }
      const leads = (await api(base, admin, 'GET', '/leads')).data;
      assert.equal(leads.length, 12);
      assert.equal(leads[0].marketingAcceptAt, '2020-01-01T00:00:00.000Z', 'the old behaviour keeps the visitor time');
      assert.equal((await post(base, '/forms/frm_footer/submit', { email: 'foot@example.com' })).status, 201);
      await cms.emailState.settled();
      assert.equal(cms.shop.customers.all().length, 0, 'no contact is made');
      for (const name of ['signups.json', 'state-meta.json', 'outbox']) assert.equal(existsSync(path.join(dataPath, 'cms', 'email', name)), false, `${name} is not written`);
      assert.equal((await fetch(`${base}/forms/ts`)).status, 404);
      const script = await fetch(`${base}/forms-runtime.js`).then((r) => r.text());
      assert.equal(script.includes('forms/ts'), false);
      assert.equal((await cms.emailState.ensureMigrated()).ran, false);
      assert.equal(cms.emailEngine.outbox.list(5).length, 0);
    }, { mode, siteSeed: SEED });
  }
});

test('negative control: the legacy forms runtime is byte-identical to the one before the time trap', () => {
  const script = formsRuntimeScript({ messages: { success: { a: 'b' }, error: 'e' } }).replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(script).digest('hex'), 'ef868fee6ada2ff7fe75c9d03b846edb62d1290c4f94e56b28250828c62f63a6');
  assert.notEqual(formsRuntimeScript({ messages: { success: { a: 'b' }, error: 'e' }, timeTrap: true }).replace(/\r\n/g, '\n'), script);
});

test('retention: contacts that never confirmed are counted 30 days after the last confirmation mail, and nothing is removed', async () => {
  await withEmailSite(async ({ base, cms }) => {
    for (const n of ['gammel', 'bekreftet', 'kunde', 'ny']) await post(base, '/forms/frm_footer/submit', { email: `${n}@example.com` });
    await cms.emailState.settled();
    const outbox = cms.emailEngine.outbox.list(10);
    const link = (to) => confirmToken({ html: readFileSync(path.join(cms.emailEngine.outbox.dir, readdirSync(cms.emailEngine.outbox.dir).filter((n) => n.endsWith('.html')).sort()[outbox.findIndex((m) => m.to === to) >= 0 ? outbox.length - 1 - outbox.findIndex((m) => m.to === to) : 0]), 'utf8') });
    await post(base, '/email/confirm', { token: link('bekreftet@example.com') });
    cms.shop.customers.upsertFromOrder({ id: 'o1', customerEmail: 'kunde@example.com', totalMinor: 100 });
    assert.equal(eligibility(row(cms, 'bekreftet@example.com')), 'eligible');
    // 29 days on: nothing goes. 31 days on: only the one that never confirmed and has no order.
    assert.equal(cms.emailState.removeUnconfirmed(Date.now() + 29 * 86_400_000), 0);
    assert.equal(cms.emailState.removeUnconfirmed(Date.now() + 31 * 86_400_000), 2, 'gammel and ny are both past 30 days by then');
    const result = cms.emailEngine.applyRetention(Date.now() + 31 * 86_400_000);
    assert.equal(result.removed, 0, 'contact retention is not decided here: no row is removed');
    assert.ok(row(cms, 'gammel@example.com'));
    assert.ok(row(cms, 'ny@example.com'));
    assert.ok(row(cms, 'bekreftet@example.com'));
    assert.ok(row(cms, 'kunde@example.com'), 'a customer with an order is never removed');
  }, { mode: 'local', siteSeed: SEED });
});

test('signing up again when already eligible keeps the first evidence and sends no new mail', async () => {
  await withEmailSite(async ({ base, cms }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'trofast@example.com' });
    await cms.emailState.settled();
    await post(base, '/email/confirm', { token: confirmToken(newestMail(cms)) });
    const first = row(cms, 'trofast@example.com');
    await post(base, '/forms/frm_box/submit', { email: 'trofast@example.com', samtykke: 'on' });
    await cms.emailState.settled();
    const again = row(cms, 'trofast@example.com');
    assert.equal(eligibility(again), 'eligible');
    assert.equal(again.emailState.evidence.formId, 'frm_footer');
    assert.equal(again.consent.marketing.at, first.consent.marketing.at);
    assert.equal(cms.emailEngine.outbox.list(10).length, 1);
  }, { mode: 'local', siteSeed: SEED });
});
