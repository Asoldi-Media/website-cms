// More follow-up checks on the email state: sign-ups the double opt-in setting cannot waive, a hub refusal
// that moves the step on, the sole trader footer, and the engine-off answers of the settings and two routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { eligibility } from '../server/email/email-state.js';
import { checkEmail, renderEmail } from '../server/email/render.js';
import { generateSystemTemplate, resolveDesign } from '../server/email/brand-templates.js';

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
const post = (base, url, body) => fetch(`${base}${url}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
const DAY = 86_400_000;

test('with the double opt-in setting off, POST /leads and an e-mail-only form still wait for the confirmation', async () => {
  await withEmailSite(async ({ base, cms, admin }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { consent: { doubleOptIn: false } })).status, 200);
    await post(base, '/forms/frm_footer/submit', { email: 'rett@example.com' });
    assert.equal((await post(base, '/leads', { email: 'api@example.com', marketingAccept: true })).status, 201);
    await cms.emailState.settled();
    for (const address of ['rett@example.com', 'api@example.com']) {
      const row = cms.shop.customers.get(address);
      assert.equal(eligibility(row), 'pending_doi', address);
      assert.equal(row.emailState.doubleOptIn.confirmedAt, '', address);
    }
  }, { mode: 'local', siteSeed: SEED });
});

test('a hub refusal as duplicate moves the step on, so the next attempt after the cooldown is sent', async () => {
  await withEmailSite(async ({ base, origin, cms, email }) => {
    await post(base, '/forms/frm_footer/submit', { email: 'kari@example.com' });
    await cms.emailState.settled();
    const first = email.sends.find((s) => s.kind === 'double-opt-in');
    email.seen.add(`double-opt-in:${first.ref}:2`);
    const refused = await cms.emailState.requestDoi('kari@example.com', { now: Date.now() + 8 * DAY, origin });
    assert.equal(refused.reason, 'duplicate');
    const next = await cms.emailState.requestDoi('kari@example.com', { now: Date.now() + 16 * DAY, origin });
    assert.equal(next.sent, true, JSON.stringify(next));
    assert.equal(email.sends.filter((s) => s.kind === 'double-opt-in').at(-1).step, 3);
  }, { mode: 'engine', siteSeed: SEED });
});

test('the generated footer names the person when there is no organisation number', () => {
  const identity = { legalName: 'Fjellbu Keramikk', orgNumber: '', personalName: 'Ola Fjellbu', address: 'Storgata 1, 0001 Test', email: 'post@example.com' };
  const design = resolveDesign({ siteName: 'Fjellbu' });
  const template = generateSystemTemplate('welcome', { design, language: 'nb', siteName: 'Fjellbu' });
  const mail = renderEmail(template, { kind: 'welcome', identity, design, values: { shopName: 'Fjellbu', shopUrl: 'https://fjellbu.example.com', firstName: 'Kari' } });
  assert.equal(mail.check.ok, true, JSON.stringify(mail.check.errors));
  assert.ok(mail.html.includes('Ola Fjellbu'));
});

test('without the engine the settings answer has no new keys and the resume and preview routes do not exist', async () => {
  for (const mode of ['legacy', 'unknown']) {
    await withEmailSite(async ({ base, admin }) => {
      const settings = (await api(base, admin, 'GET', '/email/settings')).data;
      assert.ok(!('personalName' in (settings.identity || {})), mode);
      assert.ok(!('design' in (settings.meta?.editedAt || {})) && !('signup' in (settings.meta?.editedAt || {})), mode);
      assert.equal((await api(base, admin, 'POST', '/email/signups/resume', {})).status, 404, mode);
      assert.equal((await api(base, admin, 'POST', '/email/templates/anything/preview', {})).status, 404, mode);
    }, { mode, siteSeed: SEED });
  }
});

test('an edited marketing template that keeps only the legal name fails the sender block check', () => {
    const identity = { legalName: 'Fjellbu Keramikk', orgNumber: '', personalName: 'Ola Fjellbu', address: 'Storgata 1', email: 'post@example.com' };
    const only = checkEmail('<p><a href="{{unsubscribeUrl}}">x</a> Fjellbu Keramikk</p>', { kind: 'campaign', identity });
    assert.ok(only.errors.some((e) => e.code === 'sender_block_missing'));
    const full = checkEmail('<p><a href="{{unsubscribeUrl}}">x</a> Fjellbu Keramikk, Ola Fjellbu, Storgata 1</p>', { kind: 'campaign', identity });
    assert.ok(!full.errors.some((e) => e.code === 'sender_block_missing'));
    const tokens = checkEmail('<p><a href="{{unsubscribeUrl}}">x</a> {{senderLegalName}} {{senderPersonalName}} {{senderAddress}}</p>', { kind: 'campaign', identity });
    assert.ok(!tokens.errors.some((e) => e.code === 'sender_block_missing'));
});

test('the sender block check accepts every form the generator and renderEmail produce, and still fails a missing block', () => {
    const identity = { legalName: 'Hansen & Sønn AS', orgNumber: '123 456 780', personalName: '', address: 'Eksempelgata 1 & 2, 0000 Testby', email: 'post@example.com' };
    const link = '<a href="{{unsubscribeUrl}}">x</a>';
    const ok = (html, extra = {}) => !checkEmail(`<p>${link} ${html}</p>`, { kind: 'campaign', identity, ...extra }).errors.some((e) => e.code === 'sender_block_missing');
    // merge fields
    assert.ok(ok('{{senderLegalName}} {{senderOrgNumber}} {{senderAddress}}'));
    // identity values as literal text, raw and with each entity form
    assert.ok(ok('Hansen & Sønn AS 123 456 780 Eksempelgata 1 & 2, 0000 Testby'));
    assert.ok(ok('Hansen &amp; Sønn AS 123 456 780 Eksempelgata 1 &amp; 2, 0000 Testby'));
    assert.ok(ok('Hansen &#38; Sønn AS 123 456 780 Eksempelgata 1 &#38; 2, 0000 Testby'));
    // the design address override, literal and as merge field
    const design = resolveDesign({ design: { addressOverride: 'Postboks 1, 0000 Testby' } });
    assert.ok(ok('{{senderLegalName}} {{senderOrgNumber}} Postboks 1, 0000 Testby', { design }));
    // negative controls
    assert.ok(!ok('{{senderLegalName}} {{senderOrgNumber}} Postboks 1, 0000 Testby'), 'override text without the design is not the address');
    assert.ok(!ok('Hansen &amp; Sønn AS 123 456 780'), 'no address');
    // the generator's own output for every system template passes, raw and rendered, with the override set
    for (const key of ['cart-recovery-1', 'welcome', 'review-request', 'winback', 'back-in-stock', 'campaign-base']) {
        const t = generateSystemTemplate(key, { design });
        assert.equal(checkEmail(t.html, { kind: key, identity, design }).errors.some((e) => e.code === 'sender_block_missing'), false, key);
        const r = renderEmail(t, { identity, design, kind: key });
        assert.equal(r.check.errors.some((e) => e.code === 'sender_block_missing'), false, `${key} rendered`);
    }
});
