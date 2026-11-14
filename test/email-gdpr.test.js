// What the site tells people about their e-mail address and how long it keeps it: the privacy notice (seller and
// every subprocessor of the docs), the privacy line under bound sign-up forms (once, or in the template's slot),
// and the export of a contact's whole e-mail state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { api } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { PROCESSORS, formPrivacyLine, formsPrivacyConfig, privacyNoticeHtml } from '../server/email/privacy.js';
import { formsRuntimeScript } from '../server/forms.js';

const DAY = 24 * 60 * 60_000;
const IDENTITY = { legalName: 'Nordlys Handel AS', orgNumber: '123456789', address: 'Testveien 1, 0150 Oslo', email: 'post@example.com' };

/** The subprocessor names of the "Subprocessors" table in docs/email-gdpr.md. */
function docProcessors() {
  const doc = readFileSync(new URL('../docs/email-gdpr.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const section = doc.slice(doc.indexOf('## Subprocessors'));
  const rows = section.split('\n').filter((line) => /^\| [A-Z]/.test(line) && !/^\| Subprocessor/.test(line));
  return rows.flatMap((line) => line.split('|')[1].replace(/\(.*$/, '').split(/ and /)).map((name) => name.trim()).filter(Boolean);
}

test('(a) the notice names the seller and every subprocessor listed in docs/email-gdpr.md, in nb and en', () => {
  const names = docProcessors();
  assert.ok(names.length >= 5, names.join(', '));
  assert.deepEqual(PROCESSORS.map((p) => p.name).sort(), [...names].sort(), 'the code lists exactly the processors of the doc');
  for (const lang of ['nb', 'en']) {
    const html = privacyNoticeHtml({ lang, identity: IDENTITY, siteName: 'Nordlys', privacyUrl: '/personvern', parts: { newsletter: true, cartReminders: true, reviewRequests: true } });
    assert.match(html, new RegExp(`lang="${lang}"`));
    assert.ok(html.includes('Nordlys Handel AS'), 'the seller');
    assert.ok(html.includes('123456789'), 'the org number');
    for (const name of names) assert.ok(html.includes(name), `${lang}: ${name}`);
    assert.ok(html.includes('href="/personvern"'));
    assert.ok(html.includes('Datatilsynet'));
  }
  const plain = privacyNoticeHtml({ lang: 'nb', identity: { legalName: '<b>Butikk</b>' }, privacyUrl: 'javascript:alert(1)' });
  assert.ok(plain.includes('&lt;b&gt;Butikk&lt;/b&gt;'), 'values are escaped');
  assert.equal(plain.includes('javascript:'), false, 'only a site path or https link');
});

test('(a) GET /email/privacy-notice serves the notice for the site while the engine is on', async () => {
  await withEmailSite(async ({ base, admin }) => {
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { identity: IDENTITY })).status, 200);
    const nb = await fetch(`${base}/email/privacy-notice?lang=nb`);
    assert.equal(nb.status, 200);
    assert.match(nb.headers.get('content-type'), /text\/html/);
    const html = await nb.text();
    assert.ok(html.includes('Nordlys Handel AS'));
    for (const p of PROCESSORS) assert.ok(html.includes(p.name), p.name);
    assert.ok(html.includes('href="/personvern"'), 'the seed\'s privacy page');
    assert.match(await (await fetch(`${base}/email/privacy-notice?lang=en`)).text(), /How we use your e-mail address/);
    assert.match(await (await fetch(`${base}/email/privacy-notice?lang=xx`)).text(), /lang="nb"/, 'the site language for an unknown one');
  }, { mode: 'local', siteSeed: SEED });
});

/** Run the forms runtime in linkedom on `html`; resolves the document. */
async function runForms(html, script) {
  delete globalThis.__cmsFormsRuntime;
  const { window, document } = parseHTML(html);
  const fetchStub = async () => ({ ok: false, json: async () => ({}) });
  new Function('window', 'document', 'location', 'fetch', 'URLSearchParams', script)(window, document, { pathname: '/', search: '' }, fetchStub, URLSearchParams);
  await new Promise((resolve) => setTimeout(resolve, 10));
  return document;
}

const PAGE = `<!doctype html><html><head></head><body>
<form data-cms-form="frm_footer"><h3>Bli med i klubben</h3><input type="email" name="email"><button>Meld meg på</button></form>
<form data-cms-form="frm_contact"><input name="navn"><input type="email" name="epost"><button>Send</button></form>
</body></html>`;

test('(c) the forms runtime puts the privacy line and link once under a bound sign-up form and nowhere else', async () => {
  const privacy = formsPrivacyConfig({ forms: SEED.forms, language: 'nb', privacyUrl: '/personvern' });
  assert.deepEqual(privacy.forms, ['frm_footer', 'frm_box'], 'the newsletter form and the box form, not the contact form');
  const script = formsRuntimeScript({ messages: { success: {}, error: 'Feil' }, privacy });
  const document = await runForms(PAGE, script);
  const lines = document.querySelectorAll('[data-cms-privacy-line]');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].previousElementSibling.getAttribute('data-cms-form'), 'frm_footer', 'the line follows the form, so a flex-row form keeps its layout');
  assert.equal(document.querySelector('[data-cms-form="frm_footer"] [data-cms-privacy-line]'), null);
  assert.ok(lines[0].textContent.includes(formPrivacyLine({ lang: 'nb' }).text));
  const link = lines[0].querySelector('a');
  assert.equal(link.getAttribute('href'), '/personvern');
  assert.equal(link.textContent, 'Les mer i personvernerklæringen.');
  assert.equal(document.querySelector('[data-cms-form="frm_contact"] [data-cms-privacy-line]'), null);

  // The template's own slot takes the line instead (once), and the forms get none.
  const slotted = await runForms(PAGE.replace('</body>', '<p data-cms-slot="legal.privacyNotice"></p></body>'), script);
  assert.equal(slotted.querySelectorAll('[data-cms-privacy-line]').length, 1);
  assert.equal(slotted.querySelector('[data-cms-slot="legal.privacyNotice"]').querySelector('a').getAttribute('href'), '/personvern');
  assert.equal(slotted.querySelector('form [data-cms-privacy-line]'), null);
  // A slot the template filled itself is left as it is.
  const own = await runForms(PAGE.replace('</body>', '<p data-cms-slot="legal.privacyNotice">Egen tekst.</p></body>'), script);
  assert.equal(own.querySelector('[data-cms-slot="legal.privacyNotice"]').textContent, 'Egen tekst.');
  assert.equal(own.querySelectorAll('[data-cms-privacy-line]').length, 0);
});

test('(c) the served forms runtime carries the line only while the engine is on', async () => {
  await withEmailSite(async ({ base }) => {
    const script = await (await fetch(`${base}/forms-runtime.js`)).text();
    assert.ok(script.includes('data-cms-privacy-line'));
    assert.ok(script.includes('"frm_footer"'));
    const document = await runForms(PAGE, script);
    assert.equal(document.querySelectorAll('[data-cms-privacy-line]').length, 1);
  }, { mode: 'local', siteSeed: SEED });
});

test('(d) the personal-data export of a contact holds its whole e-mail state', async () => {
  await withEmailSite(async ({ base, cms, admin }) => {
    await fetch(`${base}/forms/frm_footer/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ email: 'kari@example.com' }) });
    await cms.emailState.settled();
    const stored = cms.shop.customers.get('kari@example.com').emailState;
    assert.ok(stored.evidence && stored.doubleOptIn, 'evidence and the confirmation state are stored');
    const exported = await api(base, admin, 'POST', '/admin/privacy/export', { email: 'kari@example.com' });
    assert.equal(exported.status, 200);
    assert.deepEqual(exported.data.stores.customers.emailState, stored);
  }, { mode: 'local', siteSeed: SEED });
});

test('the privacy line attribute keeps its place, and the wizard attribute is appended after it', async () => {
  const { CMS_ATTRIBUTES } = await import('../server/capabilities.js');
  const keys = Object.keys(CMS_ATTRIBUTES);
  assert.equal(keys.indexOf('data-cms-privacy-line'), keys.length - 2);
  assert.equal(keys.at(-1), 'data-cms-wizard');
});
