// Follow-up checks on the email state: hub-safe confirmation refs, no contact deletion, a surge pause
// that stays lifted, sign-ups after an opt-out, the template and sign-up gates, the legacy routes, the
// sender identity and the first consent event.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { api } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { eligibility } from '../server/email/email-state.js';
import { checkEmail } from '../server/email/render.js';

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
const post = (base, url, body) => fetch(`${base}${url}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
const tokenOf = (html) => decodeURIComponent(/token=([A-Za-z0-9_.%-]+)/.exec(html)?.[1] || '');
const DAY = 86_400_000;

/** Tick until the contact shows the hub's opt-out (a tick that finds the lease busy does nothing; a loaded machine may need more than one). */
async function tickUntilSuppressed(cms, address) {
  for (let i = 0; i < 10; i += 1) {
    await cms.emailEngine.tick({});
    if (eligibility(cms.shop.customers.get(address)) === 'suppressed') return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

test('the confirmation mail goes to the hub with a ref without the address and a step that grows per send', async () => {
  await withEmailSite(async ({ base, origin, cms, email }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'kari@example.com' });
    await cms.emailState.settled();
    const second = await cms.emailState.requestDoi('kari@example.com', { now: Date.now() + 8 * DAY, origin });
    assert.equal(second.sent, true, JSON.stringify(second));
    const sends = email.sends.filter((s) => s.kind === 'double-opt-in');
    assert.equal(sends.length, 2);
    for (const s of sends) {
      assert.ok(!s.ref.includes('@') && !s.ref.includes('kari'), `ref holds the address: ${s.ref}`);
      assert.match(s.ref, /^doi:[A-Za-z0-9_-]{10,}$/);
    }
    assert.equal(sends[0].ref, sends[1].ref, 'the same address keeps one ref');
    assert.deepEqual(sends.map((s) => s.step), [1, 2], 'the hub dedupes on ref and step, so each send needs its own step');
  }, { mode: 'engine', siteSeed: SEED });
});

test('retention counts contacts that never confirmed and removes none', async () => {
  await withEmailSite(async ({ base, cms }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'glemt@example.com' });
    await cms.emailState.settled();
    const result = cms.emailEngine.applyRetention(Date.now() + 31 * DAY);
    assert.equal(result.removed, 0);
    assert.ok(cms.shop.customers.get('glemt@example.com'));
  }, { mode: 'local', siteSeed: SEED });
});

test('after the owner lifts a surge pause the next sign-up the same day gets its mail', async () => {
  await withEmailSite(async ({ base, cms, admin }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { signup: { alertPerDay: 2, pauseAbovePerDay: 3 } })).status, 200);
    for (const n of ['a', 'b', 'c', 'd']) await post(base, '/forms/frm_footer/submit', { email: `${n}@example.com` });
    await cms.emailState.settled();
    assert.equal(cms.emailState.doiPaused(), true);
    assert.deepEqual((await api(base, admin, 'POST', '/email/signups/resume', {})).data, { resumed: true });
    const before = cms.emailEngine.outbox.list(50).length;
    await post(base, '/forms/frm_footer/submit', { email: 'e@example.com' });
    await cms.emailState.settled();
    assert.equal(cms.emailState.doiPaused(), false);
    assert.equal(cms.emailEngine.outbox.list(50).length, before + 1);
  }, { mode: 'local', siteSeed: SEED });
});

test('a contact that opted out and signs up again gets a new confirmation mail', async () => {
  await withEmailSite(async ({ base, cms, email }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'ut@example.com' });
    await cms.emailState.settled();
    const token = tokenOf(email.sends.find((s) => s.kind === 'double-opt-in').html);
    assert.equal((await post(base, '/email/confirm', { token })).status, 200);
    const at = new Date().toISOString();
    email.suppressions.push({ email: 'ut@example.com', scope: 'marketing', source: 'unsubscribe', at, updatedAt: at });
    await tickUntilSuppressed(cms, 'ut@example.com');
    assert.equal(eligibility(cms.shop.customers.get('ut@example.com')), 'suppressed');
    await post(base, '/forms/frm_footer/submit', { email: 'ut@example.com' });
    await cms.emailState.settled();
    assert.equal(email.sends.filter((s) => s.kind === 'double-opt-in').length, 2);
    const doi = cms.shop.customers.get('ut@example.com').emailState.doubleOptIn;
    assert.equal(doi.sends, 1);
    assert.equal(doi.confirmedAt, '');
  }, { mode: 'engine', siteSeed: SEED });
});

test('a bounce or complaint (scope all) that signs up again gets no mail', async () => {
  await withEmailSite(async ({ base, cms, email }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'ut@example.com' });
    await cms.emailState.settled();
    const at = new Date().toISOString();
    email.suppressions.push({ email: 'ut@example.com', scope: 'all', source: 'bounce', at, updatedAt: at });
    await tickUntilSuppressed(cms, 'ut@example.com');
    assert.equal(eligibility(cms.shop.customers.get('ut@example.com')), 'suppressed');
    await post(base, '/forms/frm_footer/submit', { email: 'ut@example.com' });
    await cms.emailState.settled();
    assert.equal(email.sends.filter((s) => s.kind === 'double-opt-in').length, 1);
  }, { mode: 'engine', siteSeed: SEED });
});

test('POST /email-templates over a system template is held to the same quality gate as PUT', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    await cms.emailState.settled();
    const welcome = (await api(base, admin, 'GET', '/email-templates')).data.templates.find((t) => t.key === 'welcome');
    const posted = await api(base, admin, 'POST', '/email-templates', { id: welcome.id, name: welcome.name, html: '<p>broken <a href="/x">x</a></p>' });
    assert.equal(posted.status, 422);
    assert.equal((await api(base, admin, 'GET', '/email-templates')).data.templates.find((t) => t.key === 'welcome').html, welcome.html);
  }, { mode: 'local' });
});

test('POST /leads with a filled honeypot stores nothing and sends no mail', async () => {
  await withEmailSite(async ({ base, cms }) => {
    const res = await post(base, '/leads', { email: 'hp@example.com', marketingAccept: true, _gotcha: 'spam', website_url_hp: 'x' });
    assert.equal(res.status, 201);
    await cms.emailState.settled();
    assert.equal(cms.emailEngine.outbox.list(10).length, 0);
    assert.equal(cms.shop.customers.get('hp@example.com'), null);
    const ok = await post(base, '/leads', { email: 'ok@example.com', marketingAccept: true });
    assert.equal(ok.status, 201);
    await cms.emailState.settled();
    assert.equal(cms.emailEngine.outbox.list(10).length, 1);
  }, { mode: 'local', siteSeed: SEED });
});

test('legacy and unknown sites: the confirmation page and template reset answer as before the engine', async () => {
  for (const mode of ['legacy', 'unknown']) {
    await withEmailSite(async ({ base, admin }) => {
      assert.equal((await fetch(`${base}/email/confirm?token=abc.def`)).status, 404, mode);
      assert.equal((await post(base, '/email/confirm', { token: 'abc.def' })).status, 404, mode);
      assert.equal((await api(base, admin, 'POST', '/email/templates/reset/welcome', {})).status, 404, mode);
      assert.equal((await api(base, admin, 'GET', '/email-templates')).data.templates.filter((t) => t.system).length, 0, mode);
    }, { mode, siteSeed: SEED });
  }
});

test('the sender identity needs an org number or a personal name, like the hub relay', () => {
  const base = { legalName: 'Eksempel AS', orgNumber: '', address: 'Gate 1', email: 'post@example.com' };
  const html = '<p>Hei <a href="{{unsubscribeUrl}}">meld av</a> Eksempel AS, Gate 1</p>';
  const codes = (identity) => checkEmail(html, { kind: 'welcome', identity }).errors.map((e) => e.code);
  assert.ok(codes(base).includes('sender_identity_missing'));
  assert.ok(!codes({ ...base, orgNumber: '123 456 780' }).includes('sender_identity_missing'));
  assert.ok(!codes({ ...base, personalName: 'Kari Nordmann' }).includes('sender_identity_missing'));
});

test('the first consent event says it came from none', async () => {
  await withEmailSite(async ({ base, cms, dataPath }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'ny@example.com' });
    await cms.emailState.settled();
    const file = path.join(dataPath, 'cms', 'private', 'state', 'events.jsonl');
    const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'customer.consent_changed');
    assert.ok(events.length >= 1);
    const data = (e) => e.data || e.payload || e;
    const first = events.find((e) => data(e).email === 'ny@example.com');
    assert.equal(data(first).from, 'none');
    assert.equal(data(first).to, 'pending_doi');
  }, { mode: 'local', siteSeed: SEED });
});
