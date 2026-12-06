// The template engine (server/email/render.js) and its routes: merge and escaping, the text part,
// link rewriting, the quality gate, preview, reset, test send and the saves of system templates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { api, shopSettings } from './_shop-harness.js';
import { withEmailSite } from './_email-site.js';
import { generateSystemTemplate, resolveDesign } from '../server/email/brand-templates.js';
import { CHECK_CODES, HTML_FIELDS, MAX_HTML_BYTES, MIN_TEXT_CHARS, checkEmail, htmlToText, relayFooterStrip, renderEmail, renderMerge, rewriteLinks } from '../server/email/render.js';

const IDENTITY = { legalName: 'Eksempel Handel AS', orgNumber: '123 456 780', address: 'Eksempelgata 1, 0000 Testby', email: 'post@example.com' };
const GOOD = '<p>Hei <a href="https://shop.example.com/x">se her</a> og <a href="{{unsubscribeUrl}}">meld deg av</a>. Eksempel Handel AS, org. 123 456 780, Eksempelgata 1, 0000 Testby.</p>';
const codes = (result) => result.errors.map((e) => e.code);

test('merge: values are escaped, only the two blocks the CMS builds are HTML, conditionals and unknown names', () => {
  assert.deepEqual(HTML_FIELDS, ['cartLines', 'reviewButtons']);
  const attack = '<script>alert(1)</script>';
  assert.equal(renderMerge('Hei {{firstName}}', { firstName: attack }), 'Hei &#60;script&#62;alert(1)&#60;/script&#62;');
  assert.equal(renderMerge('Hei {{firstName}}', { firstName: '"x" & <b>' }), 'Hei &#34;x&#34; &#38; &#60;b&#62;');
  assert.equal(renderMerge('{{cartLines}}|{{reviewButtons}}|{{productName}}', { cartLines: '<table></table>', reviewButtons: '<a>5</a>', productName: '<b>' }), '<table></table>|<a>5</a>|&#60;b&#62;');
  assert.equal(renderMerge('{{ firstName }}!', { firstName: 'Kari' }), 'Kari!', 'spaces inside the braces');
  assert.equal(renderMerge('a{{#if discountCode}}[{{discountCode}}]{{/if}}b', { discountCode: 'HEI' }), 'a[HEI]b');
  assert.equal(renderMerge('a{{#if discountCode}}[{{discountCode}}]{{/if}}b', { discountCode: '' }), 'ab');
  assert.equal(renderMerge('a{{#if discountCode}}x{{/if}}b', {}), 'ab');
  assert.equal(renderMerge('x{{nobody}}y', {}), 'xy', 'an unknown name is empty');
  assert.equal(renderMerge('{{unsubscribeUrl}} {{preferencesUrl}}', {}), '{{unsubscribeUrl}} {{preferencesUrl}}', 'the hub fills its own names');
  assert.equal(renderMerge('{{unsubscribeUrl}}', { unsubscribeUrl: 'https://x.example.com/u' }), 'https://x.example.com/u');
  assert.equal(renderMerge('Re: {{shopName}} & co', { shopName: 'A & B' }, { escape: false }), 'Re: A & B & co', 'subjects are plain text');
  assert.equal(renderMerge('{{firstName}}', { firstName: '{{shopName}}', shopName: 'X' }), '{{shopName}}', 'a value is never merged again');
});

test('a merge value <script> is escaped in the finished mail, the subject and the text part', () => {
  const design = resolveDesign({});
  const template = generateSystemTemplate('welcome', { design });
  const mail = renderEmail({ ...template, subject: 'Hei {{firstName}}' }, { identity: IDENTITY, design, values: { firstName: '<script>alert(1)</script>', shopName: '<img src=x onerror=alert(1)>', shopUrl: 'https://shop.example.com' } });
  assert.equal(/<script/i.test(mail.html), false);
  assert.equal(/<img src=x/i.test(mail.html), false);
  assert.ok(mail.html.includes('&#60;script&#62;'));
  assert.equal(mail.subject, 'Hei <script>alert(1)</script>', 'the subject is text; the hub sends it as a header');
  assert.equal(/<script/i.test(mail.text), true, 'the text part is plain text and holds the characters, not markup');
  assert.equal(mail.html.includes('onerror=alert') && /<img src=x/i.test(mail.html), false);
});

test('text version: block ends become lines, a link keeps its address, the hidden preheader and comments are dropped', () => {
  const text = htmlToText('<!doctype html><html><head><title>t</title></head><body><span data-preheader="1" style="display:none">SKJULT</span><!--[if mso]><v:roundrect href="https://no.example.com"></v:roundrect><![endif]--><h1>Tittel</h1><p>Hei <a href="https://x.example.com/a">knappen</a> &amp; <a href="https://y.example.com">https://y.example.com</a></p><table><tr><td>A</td></tr><tr><td>B</td></tr></table></body></html>');
  assert.equal(text.includes('SKJULT'), false);
  assert.equal(text.includes('no.example.com'), false);
  assert.ok(text.includes('Tittel\nHei knappen (https://x.example.com/a) & https://y.example.com'));
  assert.ok(text.endsWith('A\nB'));
});

test('link rewriting: absolute http(s) links go through the rewriter; placeholders, mailto and the hub links stay', () => {
  const html = '<a href="https://shop.example.com/p?a=1&amp;b=2">x</a><a href="{{unsubscribeUrl}}">u</a><a href="mailto:post@example.com">m</a><a href="#top">t</a><a href="http://shop.example.com/y">y</a>';
  const seen = [];
  const out = rewriteLinks(html, (url) => { seen.push(url); return `https://shop.example.com/api/cms/email/c/${seen.length}`; });
  assert.deepEqual(seen, ['https://shop.example.com/p?a=1&b=2', 'http://shop.example.com/y']);
  assert.ok(out.includes('href="https://shop.example.com/api/cms/email/c/1"'));
  assert.ok(out.includes('href="{{unsubscribeUrl}}"') && out.includes('href="mailto:post@example.com"') && out.includes('href="#top"'));
  assert.equal(rewriteLinks(html, null), html, 'no rewriter, no change');
  assert.equal(rewriteLinks(html, () => ''), html, 'a rewriter that declines changes nothing');
});

test('checkEmail: every code fires on its own failure and a good mail passes', () => {
  assert.deepEqual(CHECK_CODES.length, 11);
  const ok = checkEmail(GOOD, { kind: 'campaign', identity: IDENTITY, subject: 'Hei', text: 'x'.repeat(200) });
  assert.deepEqual(ok, { ok: true, errors: [], warnings: [] });
  const big = checkEmail(`<p>${'x'.repeat(MAX_HTML_BYTES)}</p>`, { kind: 'test' });
  assert.deepEqual(codes(big), ['too_large']);
  assert.deepEqual(codes(checkEmail('<img src="/p.png" alt="x">', { kind: 'test' })), ['image_not_absolute']);
  assert.deepEqual(codes(checkEmail('<img src="http://i.example.com/p.png" alt="x">', { kind: 'test' })), ['image_not_absolute'], 'https only');
  assert.deepEqual(codes(checkEmail('<img src="https://i.example.com/p.png">', { kind: 'test' })), ['image_alt_missing']);
  assert.deepEqual(codes(checkEmail('<img src="https://i.example.com/p.png" alt="  ">', { kind: 'test' })), ['image_alt_missing']);
  assert.deepEqual(codes(checkEmail('<img src="https://evil.example.org/p.png" alt="x">', { kind: 'test', imageHosts: ['images.example.com'] })), ['image_host_not_allowed']);
  assert.deepEqual(codes(checkEmail('<img src="https://cdn.images.example.com/p.png" alt="x">', { kind: 'test', imageHosts: ['images.example.com'] })), [], 'a subdomain of an allowed host');
  assert.deepEqual(codes(checkEmail('<a href="/kontakt">k</a>', { kind: 'test' })), ['link_not_absolute']);
  assert.deepEqual(codes(checkEmail('<a href="">k</a>', { kind: 'test' })), ['link_not_absolute']);
  assert.deepEqual(codes(checkEmail('<p>Eksempel Handel AS 123 456 780 Eksempelgata 1, 0000 Testby</p>', { kind: 'campaign', identity: IDENTITY })), ['unsubscribe_missing']);
  assert.deepEqual(codes(checkEmail('<p>ingen lenke</p>', { kind: 'campaign', identity: IDENTITY, hubFooter: true })), [], 'the hub footer is acknowledged');
  assert.deepEqual(codes(checkEmail('<p>x</p>', { kind: 'campaign', identity: IDENTITY, hubFooter: true, text: 'x' })), [], 'the text floor waits for the hub footer');
  assert.deepEqual(codes(checkEmail(GOOD, { kind: 'campaign', identity: { ...IDENTITY, address: '' } })), ['sender_identity_missing']);
  assert.deepEqual(codes(checkEmail(GOOD, { kind: 'winback', identity: null })), ['sender_identity_missing']);
  assert.deepEqual(codes(checkEmail('<a href="{{unsubscribeUrl}}">u</a>', { kind: 'campaign', identity: IDENTITY })), ['sender_block_missing']);
  assert.deepEqual(codes(checkEmail('<a href="{{unsubscribeUrl}}">u</a>', { kind: 'double-opt-in', identity: null })), [], 'the confirmation mail is not marketing');
  assert.deepEqual(codes(checkEmail(GOOD, { kind: 'campaign', identity: IDENTITY, subject: '' })), ['subject_length']);
  assert.deepEqual(codes(checkEmail(GOOD, { kind: 'campaign', identity: IDENTITY, subject: 'x'.repeat(151) })), ['subject_length']);
  assert.deepEqual(codes(checkEmail(GOOD, { kind: 'campaign', identity: IDENTITY, text: 'kort' })), ['text_too_short']);
  assert.deepEqual(codes(checkEmail('<a href="https://x.example.com" style="color:#999999;background-color:#AAAAAA;">k</a>', { kind: 'test' })), ['button_contrast']);
  assert.deepEqual(codes(checkEmail('<a href="https://x.example.com" style="color:#000000;background-color:#FFFFFF;">k</a>', { kind: 'test' })), []);
  assert.equal(checkEmail(null, { kind: 'test' }).ok, true, 'an empty mail has no markup errors');
});

test('renderEmail: sender values, the year, the subject merge and the check come from one call', () => {
  const design = resolveDesign({ design: { footerText: 'Eksempel · Testby' } });
  const template = { subject: 'Hei {{firstName}} fra {{shopName}}', preheader: 'Se {{shopName}}', kind: 'campaign', html: '<title>{{subject}}</title><p>{{preheader}} {{footerText}} {{senderLegalName}} {{senderOrgNumber}} {{senderAddress}} {{senderEmail}} {{year}}</p><a href="{{unsubscribeUrl}}">u</a>' };
  const mail = renderEmail(template, { identity: IDENTITY, design, values: { firstName: 'Kari', shopName: 'Butikken' }, now: Date.UTC(2027, 0, 5) });
  assert.equal(mail.subject, 'Hei Kari fra Butikken');
  assert.ok(mail.html.includes('<title>Hei Kari fra Butikken</title>'));
  assert.ok(mail.html.includes('Se Butikken Eksempel · Testby Eksempel Handel AS 123 456 780 Eksempelgata 1, 0000 Testby post@example.com 2027'));
  assert.deepEqual(mail.check.errors.map((e) => e.code), ['text_too_short']);
});

test('preview renders with sample data and the check; a template with a failing identity shows sender_identity_missing', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    await cms.emailState.settled();
    const list = (await api(base, admin, 'GET', '/email-templates')).data;
    assert.equal(list.templates.filter((t) => t.system).length, 9, 'the migration seeded the nine system templates');
    assert.ok(list.mergeFields.some((f) => f.token === '{{cartLines}}'), 'the engine merge fields are offered');
    const welcome = list.templates.find((t) => t.key === 'welcome');
    const empty = (await api(base, admin, 'POST', `/email/templates/${welcome.id}/preview`, {})).data;
    assert.equal(empty.kind, 'welcome');
    assert.deepEqual(empty.check.errors.map((e) => e.code), ['sender_identity_missing'], 'the shop has no seller block and the email settings no identity');
    await shopSettings(base, admin, { seller: { legalName: 'Eksempel Handel AS', orgNumber: '123 456 780', address: 'Eksempelgata 1', postal: '0000', city: 'Testby', email: 'post@example.com' } });
    const full = (await api(base, admin, 'POST', `/email/templates/${welcome.id}/preview`, { sample: { firstName: 'Ola' } })).data;
    assert.deepEqual(full.check.errors, []);
    assert.ok(full.html.includes('Eksempel Handel AS') && full.html.includes('123 456 780') && full.html.includes('Eksempelgata 1, 0000 Testby'));
    assert.ok(full.html.includes('{{unsubscribeUrl}}'), 'local preview keeps the CMS unsubscribe link');
    assert.ok(full.text.includes('Hei Ola'));
    assert.ok(full.subject.startsWith('Velkommen til'));
    const cart = list.templates.find((t) => t.key === 'cart-recovery-1');
    const preview = (await api(base, admin, 'POST', `/email/templates/${cart.id}/preview`, {})).data;
    assert.deepEqual(preview.check.errors, []);
    assert.ok(preview.html.includes('Eksempelprodukt') || preview.html.includes('Antall: 1'), 'sample cart lines');
    assert.equal((await api(base, admin, 'POST', '/email/templates/nope/preview', {})).status, 404);
  }, { mode: 'local' });
});

test('reset restores the generator output; delete of a system template is refused; a client cannot make one', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    await cms.emailState.settled();
    await shopSettings(base, admin, { seller: { legalName: 'Eksempel Handel AS', orgNumber: '123 456 780', address: 'Eksempelgata 1', postal: '0000', city: 'Testby', email: 'post@example.com' } });
    const campaign = (await api(base, admin, 'GET', '/email-templates')).data.templates.find((t) => t.key === 'campaign-base');
    const original = campaign.html;
    const saved = await api(base, admin, 'PUT', `/email-templates/${campaign.id}`, { html: original.replace('Overskrift', 'Min overskrift') });
    assert.equal(saved.status, 200, JSON.stringify(saved.data).slice(0, 300));
    assert.equal(saved.data.template.edited, true);
    assert.ok(saved.data.template.html.includes('Min overskrift'));
    assert.equal((await api(base, admin, 'DELETE', `/email-templates/${campaign.id}`)).status, 409);
    const reset = await api(base, admin, 'POST', '/email/templates/reset/campaign-base', {});
    assert.equal(reset.status, 200);
    assert.equal(reset.data.template.html, original);
    assert.equal('edited' in reset.data.template, false);
    assert.equal((await api(base, admin, 'POST', '/email/templates/reset/nope', {})).status, 404);
    const shadowed = await api(base, admin, 'POST', '/email-templates', { name: 'Forfalsket', html: '<p>x</p>', system: true, kind: 'welcome', version: 9 });
    assert.equal(shadowed.status, 201);
    assert.equal('system' in shadowed.data.template, false);
    assert.ok(shadowed.data.check, 'an ordinary template gets the check as a hint');
  }, { mode: 'local' });
});

test('saving a system template that fails the gate is refused with the reasons; the stored template is unchanged', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    await cms.emailState.settled();
    const welcome = (await api(base, admin, 'GET', '/email-templates')).data.templates.find((t) => t.key === 'welcome');
    // The shop has no seller block: a marketing template cannot be saved yet.
    const refused = await api(base, admin, 'PUT', `/email-templates/${welcome.id}`, { html: `${welcome.html}<p>mer</p>` });
    assert.equal(refused.status, 422);
    assert.equal(refused.data.errors[0].code, 'sender_identity_missing');
    assert.equal((await api(base, admin, 'GET', '/email-templates')).data.templates.find((t) => t.key === 'welcome').html, welcome.html);
    await shopSettings(base, admin, { seller: { legalName: 'Eksempel Handel AS', orgNumber: '123 456 780', address: 'Eksempelgata 1', email: 'post@example.com' } });
    const broken = await api(base, admin, 'PUT', `/email-templates/${welcome.id}`, { html: welcome.html.replace('{{unsubscribeUrl}}', '/avmeld') });
    assert.equal(broken.status, 422);
    assert.deepEqual(broken.data.errors.map((e) => e.code).sort(), ['link_not_absolute', 'unsubscribe_missing']);
    assert.equal((await api(base, admin, 'PUT', `/email-templates/${welcome.id}`, { html: `${welcome.html}<p>mer</p>` })).status, 200);
  }, { mode: 'local' });
});

test('test send: local and legacy modes write the outbox with a [TEST] subject; engine mode calls the hub with kind test', async () => {
  for (const mode of ['local', 'legacy']) {
    await withEmailSite(async ({ base, admin, cms, email }) => {
      await cms.emailState.settled();
      const welcome = (await api(base, admin, 'GET', '/email-templates')).data;
      const key = welcome.templates.find((t) => t.key === 'welcome')?.id || 'welcome';
      const sent = await api(base, admin, 'POST', '/email/test-send', { templateId: key, to: 'eier@example.com' });
      assert.equal(sent.status, 200, `${mode}: ${JSON.stringify(sent.data)}`);
      const [mail] = cms.emailEngine.outbox.list(1);
      assert.equal(mail.kind, 'test');
      assert.equal(mail.to, 'eier@example.com');
      assert.ok(mail.subject.startsWith('[TEST] Velkommen til'), mail.subject);
      assert.equal(email.sends.length, 0, 'nothing reached the hub');
      const html = readFileSync(path.join(cms.emailEngine.outbox.dir, `${mail.messageId.replace(/^local_/, '')}.html`), 'utf8');
      assert.ok(html.includes('<table'), 'the rendered template');
      assert.match(html, /\{\{\s*unsubscribeUrl\s*\}\}/, `${mode}: the test mail keeps the CMS footer`);
    }, { mode });
  }
  await withEmailSite(async ({ base, admin, cms, email }) => {
    await cms.emailState.settled();
    const sent = await api(base, admin, 'POST', '/email/test-send', { automation: 'welcome', to: 'eier@example.com' });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const call = email.sends.find((s) => s.kind === 'test');
    assert.ok(call, 'the hub got kind test');
    assert.ok(call.subject.startsWith('[TEST] '));
    assert.equal(call.to.email, 'eier@example.com');
    assert.ok(call.html.includes('<table') && call.text.length > 100);
    assert.match(call.html, /Avsender:/, 'a test mail keeps the sender block');
    assert.doesNotMatch(call.html, /\{\{\s*unsubscribeUrl\s*\}\}/);
    assert.doesNotMatch(call.html, /\{\{\s*preferencesUrl\s*\}\}/);
    assert.equal(cms.emailEngine.outbox.list(5).length, 0, 'the local outbox stays empty in engine mode');
  }, { mode: 'engine' });
});

test('test send errors: no recipient, an unknown template, a campaign that does not exist yet, and a mail that fails the gate', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    await cms.emailState.settled();
    const post = (body) => api(base, admin, 'POST', '/email/test-send', body);
    assert.equal((await post({ templateId: 'welcome', to: 'not-an-address' })).status, 400);
    assert.equal((await post({ templateId: 'finnes-ikke', to: 'eier@example.com' })).status, 404);
    assert.equal((await post({ campaignId: 'c1', to: 'eier@example.com' })).status, 400);
    const bad = await api(base, admin, 'POST', '/email-templates', { name: 'Ødelagt', html: '<img src="/p.png"><a href="/x">k</a>', subject: 'Test' });
    const res = await post({ templateId: bad.data.template.id, to: 'eier@example.com' });
    assert.equal(res.status, 422);
    assert.deepEqual(res.data.errors.map((e) => e.code).sort(), ['image_alt_missing', 'image_not_absolute', 'link_not_absolute', 'text_too_short']);
    assert.equal(cms.emailEngine.outbox.list(5).length, 0);
  }, { mode: 'local' });
});

test('negative control: with the engine off the template routes answer as before (no system rows, no gate, four merge fields)', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    const list = (await api(base, admin, 'GET', '/email-templates')).data;
    assert.equal(list.templates.length, 0);
    assert.equal(list.mergeFields.length, 4);
    const bad = await api(base, admin, 'POST', '/email-templates', { name: 'Uten lenke', html: '<img src="/p.png"><a href="/x">k</a>' });
    assert.equal(bad.status, 201);
    assert.equal('check' in bad.data, false, 'no hint is added');
    assert.deepEqual(Object.keys(bad.data), ['template']);
    assert.equal(cms.emailState.active(), false);
    assert.equal((await cms.emailState.ensureMigrated()).ran, false);
  }, { mode: 'unknown' });
});

const RELAY_NOW = Date.UTC(2026, 5, 15);
const LOCAL_FOOTER = new URL('./fixtures/email/campaign-local-footer.html', import.meta.url);
const STORED_CAMPAIGN = new URL('./fixtures/email/campaign-stored-unmarked.html', import.meta.url);
const RELAYED_CAMPAIGN = new URL('./fixtures/email/relayed-campaign.html', import.meta.url);

function campaignFixture() {
  const design = resolveDesign({
    design: {
      logoText: 'EKSEMPEL',
      accent: '#1E2A5A',
      background: '#F4F4F2',
      surface: '#FFFFFF',
      text: '#151515',
      muted: '#6B6B6B',
      font: 'Arial, Helvetica, sans-serif',
      radius: 8,
      footerText: 'Eksempelhandel · Testby',
    },
    siteName: 'Eksempelhandel',
  });
  const identity = { legalName: 'Eksempelhandel AS', orgNumber: '123 456 780', address: 'Eksempelgata 1, 0001 Testby', email: 'post@example.invalid' };
  const values = { firstName: 'Kari', shopName: 'Eksempelhandel', shopUrl: 'https://shop.example.invalid', email: 'kari@example.invalid' };
  const template = generateSystemTemplate('campaign-base', { design, language: 'nb', siteName: 'Eksempelhandel' });
  return { design, identity, values, template };
}

function renderCampaign({ html = null, kind = 'campaign', hubFooter = false, values = {} } = {}) {
  const fixture = campaignFixture();
  const template = html ? { ...fixture.template, html } : fixture.template;
  return renderEmail(template, { identity: fixture.identity, design: fixture.design, kind, now: RELAY_NOW, hubFooter, values: { ...fixture.values, ...values } });
}

function withoutFooterMarkers(html) {
  return html.replace(/<!--\/?cms:footer-(?:tail|sender|links)-->/g, '');
}

test('a relayed campaign drops the CMS footer the hub replaces and still passes the gate', () => {
  const mail = renderCampaign({ hubFooter: true });
  assert.equal(mail.html.includes('{{unsubscribeUrl}}'), false);
  assert.equal(mail.html.includes('{{preferencesUrl}}'), false);
  assert.equal(mail.html.includes('Eksempelhandel AS'), false);
  assert.equal(mail.html.includes('Du får denne e-posten fordi du har gitt Eksempelhandel din e-postadresse.'), false);
  assert.ok(mail.html.includes('Eksempelhandel · Testby'));
  assert.ok(mail.html.includes('© 2026'));
  assert.equal(mail.text.includes('{{unsubscribeUrl}}'), false);
  assert.equal(mail.text.includes('Eksempelhandel AS'), false);
  assert.deepEqual(mail.check.errors, []);
});

test('a local campaign footer matches the mail from before the markers, apart from the markers', () => {
  const mail = renderCampaign({ hubFooter: false });
  assert.equal(withoutFooterMarkers(mail.html), readFileSync(LOCAL_FOOTER, 'utf8'));
  assert.ok(mail.html.includes('<!--cms:footer-tail-->'));
  assert.ok(mail.html.includes('{{unsubscribeUrl}}'));
});

test('relayed test and double opt-in keep the sender block and drop the links', () => {
  for (const kind of ['test', 'double-opt-in']) {
    const mail = renderCampaign({ kind, hubFooter: true, values: kind === 'double-opt-in' ? { confirmUrl: 'https://shop.example.invalid/bekreft' } : {} });
    assert.ok(mail.html.includes('Eksempelhandel AS'), kind);
    assert.ok(mail.html.includes('123 456 780'), kind);
    assert.equal(mail.html.includes('{{unsubscribeUrl}}'), false, kind);
    assert.equal(mail.html.includes('{{preferencesUrl}}'), false, kind);
    assert.equal(mail.html.includes('Du får denne e-posten'), false, kind);
    assert.ok(mail.html.includes('© 2026'), kind);
    assert.deepEqual(mail.check.errors, [], kind);
  }
});

test('a template stored before the markers strips to the same relayed mail', () => {
  const stored = readFileSync(STORED_CAMPAIGN, 'utf8');
  assert.equal(stored.includes('<!--cms:footer'), false);
  const fromStored = renderCampaign({ html: stored, hubFooter: true });
  const fromMarked = renderCampaign({ hubFooter: true });
  assert.equal(fromStored.html, fromMarked.html);
  const kept = renderCampaign({ html: stored, kind: 'double-opt-in', hubFooter: true });
  assert.ok(kept.html.includes('Eksempelhandel AS'));
  assert.equal(kept.html.includes('{{preferencesUrl}}'), false);
});

test('a last-cell paragraph with the reader name beside the preferences link is kept', () => {
  const html = '<table><tr><td><p>Hei {{firstName}} fra butikken. <a href="{{preferencesUrl}}">Innstillinger</a></p></td></tr></table>';
  const out = relayFooterStrip(html, { kind: 'campaign' });
  assert.ok(out.includes('Hei {{firstName}} fra butikken.'));
  assert.ok(out.includes('href="{{preferencesUrl}}"'));
});

test('an unsubscribe link in the body survives the footer strip', () => {
  const { template } = campaignFixture();
  const needle = '</td></tr>\n<tr><td style="padding:16px';
  const html = template.html.replace(needle, `<p><a href="{{unsubscribeUrl}}">Egen avmelding</a></p>\n${needle}`);
  const mail = renderCampaign({ html, hubFooter: true });
  assert.ok(mail.html.includes('Egen avmelding'));
  assert.ok(mail.html.includes('href="{{unsubscribeUrl}}"'));
  assert.equal(mail.html.includes('{{preferencesUrl}}'), false);
  assert.equal(mail.html.includes('Eksempelhandel AS'), false);
});

test('a relayed campaign whose only text is <p>Hei</p> fails the text floor', () => {
  const mail = renderEmail({ subject: 'Hei', html: '<p>Hei</p>', kind: 'campaign' }, { identity: IDENTITY, kind: 'campaign', hubFooter: true });
  assert.deepEqual(mail.check.errors.map((e) => e.code), ['text_too_short']);
});

test('a relayed system mail under 200 characters of text still passes the gate', () => {
  const design = resolveDesign({ siteName: 'X' });
  const template = generateSystemTemplate('review-request', { design, language: 'en', siteName: 'X' });
  const mail = renderEmail(template, { identity: IDENTITY, design, kind: 'review-request', hubFooter: true, values: { firstName: 'K', shopName: 'X', shopUrl: 'https://shop.example.invalid', productName: 'P', orderNumber: '1' } });
  assert.ok(mail.text.length < MIN_TEXT_CHARS, `text is ${mail.text.length}`);
  assert.deepEqual(mail.check.errors, []);
});

test('relayed campaign fixture matches byte for byte; hubFooter false does not', () => {
  const fixture = readFileSync(RELAYED_CAMPAIGN, 'utf8');
  assert.equal(renderCampaign({ hubFooter: true }).html, fixture);
  assert.notEqual(renderCampaign({ hubFooter: false }).html, fixture);
});

test('relayFooterStrip stays under 200 ms on a 200 KB mail', () => {
  const piece = '<p>En lang brødtekst. <a href="{{unsubscribeUrl}}">i brødteksten</a></p>';
  const parts = [];
  let bytes = 0;
  while (bytes < 200 * 1024) {
    parts.push(piece);
    bytes += piece.length;
  }
  const html = `${parts.join('')}<table><tr><td><p>Avsender: {{senderLegalName}}</p><p><a href="{{waitlistUnsubscribeUrl}}">x</a> <a href="{{preferencesUrl}}">y</a> © {{year}}</p><p>Du får denne e-posten fordi du har gitt {{shopName}} din e-postadresse.</p></td></tr></table>`;
  const started = performance.now();
  const out = relayFooterStrip(html, { kind: 'campaign' });
  assert.ok(performance.now() - started < 200, 'strip took too long');
  assert.ok(out.includes('i brødteksten'));
  assert.ok(out.includes('href="{{unsubscribeUrl}}"'));
  const cell = out.slice(out.lastIndexOf('<td'));
  assert.equal(cell.includes('{{preferencesUrl}}'), false);
  assert.equal(cell.includes('{{senderLegalName}}'), false);
  assert.equal(cell.includes('Du får denne e-posten'), false);
  assert.ok(cell.includes('© {{year}}'));
});

test('preview in engine mode shows the relayed footer', async () => {
  await withEmailSite(async ({ base, admin, cms }) => {
    await cms.emailState.settled();
    await cms.emailState.ensureMigrated();
    await shopSettings(base, admin, { seller: { legalName: 'Eksempel Handel AS', orgNumber: '123 456 780', address: 'Eksempelgata 1', postal: '0000', city: 'Testby', email: 'post@example.com' } });
    const welcome = (await api(base, admin, 'GET', '/email-templates')).data.templates.find((t) => t.key === 'welcome');
    assert.ok(welcome, 'the welcome template is stored');
    const preview = (await api(base, admin, 'POST', `/email/templates/${welcome.id}/preview`, {})).data;
    assert.deepEqual(preview.check.errors, []);
    assert.equal(preview.html.includes('{{unsubscribeUrl}}'), false);
    assert.equal(preview.html.includes('{{preferencesUrl}}'), false);
    assert.equal(preview.html.includes('Eksempel Handel AS'), false);
    assert.match(preview.html, /© \d{4}/);
  }, { mode: 'engine' });
});
