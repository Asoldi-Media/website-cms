import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import createCmsRoutes from '../server/routes.js';
import { applyFieldMap, consentFlagsToExtra } from '../server/forms.js';
import { normalizeLead, publicLead } from '../server/leads.js';
import { normalizeSeedForm, normalizeSiteSeed } from '../server/site-seed.js';
import { createStore } from '../server/store.js';
import { INBOX_SCHEMA, LEAD_SCHEMA, checkCmsSeedCompatibility, cmsCapabilities, schemaKeys } from '../server/capabilities.js';

const CAPABILITIES_221 = JSON.parse(readFileSync(new URL('./fixtures/capabilities-2.2.1.json', import.meta.url), 'utf8'));

const EVIDENCE = {
  label: 'Ja, send meg nyhetsbrev og tilbud på e-post',
  termsLabel: '',
  formHeading: 'Få nyhetsbrevet vårt',
  buttonText: 'Meld meg på',
  route: '/',
  source: 'page',
};

// A Step 3 seed as Website Creator writes it once the lead schema has termsAccept.
const SEED = {
  version: 1,
  site: { name: 'Example Kafé', language: 'nb', domain: 'example.com' },
  lists: [
    { id: 'list-news', name: 'Nyhetsbrev', slug: 'nyhetsbrev' },
    { id: 'list-contact', name: 'Henvendelser', slug: 'henvendelser' },
  ],
  forms: [
    {
      id: 'f_contact',
      label: 'Kontakt oss',
      purpose: 'contact',
      destination: { type: 'list', listId: 'list-contact' },
      fieldMap: { navn: 'name', epost: 'email', melding: 'message', personvern: 'termsAccept' },
      fields: [
        { key: 'navn', name: 'navn', type: 'text' },
        { key: 'epost', name: 'epost', type: 'email', required: true },
        { key: 'melding', name: 'melding', type: 'textarea' },
        { key: 'personvern', name: 'personvern', type: 'checkbox', label: 'Jeg godtar personvernerklæringen', required: true },
      ],
      pages: ['/kontakt'],
      reviewed: true,
      consentEvidence: { label: '', termsLabel: 'Jeg godtar personvernerklæringen', formHeading: 'Kontakt oss', buttonText: 'Send', route: '/kontakt', source: 'page' },
    },
    {
      id: 'f_newsletter',
      label: 'Nyhetsbrev',
      purpose: 'newsletter',
      destination: { type: 'list', listId: 'list-news' },
      fieldMap: { email: 'email', nyhetsbrev: 'marketingAccept', vilkar: 'termsAccept' },
      fields: [
        { key: 'email', name: 'email', type: 'email', required: true },
        { key: 'nyhetsbrev', name: 'nyhetsbrev', type: 'checkbox' },
        { key: 'vilkar', name: 'vilkar', type: 'checkbox' },
      ],
      pages: ['/'],
      reviewed: true,
      consentEvidence: EVIDENCE,
    },
    {
      // A 2.2 seed form: no termsAccept, no consentEvidence.
      id: 'f_legacy',
      label: 'Footer signup',
      purpose: 'newsletter',
      destination: { type: 'list', listId: 'list-news' },
      fieldMap: { email: 'email', consent: 'marketingAccept' },
      fields: [
        { key: 'email', name: 'email', type: 'email', required: true },
        { key: 'consent', name: 'consent', type: 'checkbox' },
      ],
      pages: ['/'],
      reviewed: true,
    },
  ],
  pages: [{ route: '/', title: 'Hjem', kind: 'home', inNav: true }],
};

async function withServer(seed, fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-leads-terms-'));
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath: root, hubUrl: '', siteKey: 'terms-site', adminSecret: 'test-secret', siteSeed: seed }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    await fn(base, root);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    rmSync(root, { recursive: true, force: true });
  }
}

async function login(base) {
  for (let i = 0; i < 10; i += 1) {
    const res = await fetch(`${base}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
    });
    if (res.ok) return { Authorization: `Bearer ${(await res.json()).token}` };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('login failed');
}

function postForm(base, id, fields, { json = false } = {}) {
  return fetch(`${base}/forms/${id}/submit`, {
    method: 'POST',
    redirect: 'manual',
    headers: json
      ? { 'Content-Type': 'application/json', Accept: 'application/json' }
      : { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: json ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
  });
}

function prefixOf(before, after, label) {
  assert.ok(after.length >= before.length, `${label} lost entries`);
  assert.deepEqual(after.slice(0, before.length), before, `${label} changed an existing entry`);
  return after.slice(before.length);
}

test('capabilities against 2.2.1: the lead schema gains termsAccept at the end and everything else only grows', () => {
  const now = cmsCapabilities();
  delete now.packageVersion;
  assert.deepEqual(prefixOf(CAPABILITIES_221.leadSchema, now.leadSchema, 'leadSchema'), [{ key: 'termsAccept', label: 'Terms/privacy accepted' }]);
  assert.deepEqual(prefixOf(CAPABILITIES_221.schemaKeys, now.schemaKeys, 'schemaKeys'), ['termsAccept']);
  assert.deepEqual(now.inboxSchema, CAPABILITIES_221.inboxSchema, 'inbox forms never take consent keys');
  // Contract v2 (2.3.0) is the one number that moves; test/contract-v2.test.js checks it against the frozen v1 exports.
  assert.equal(now.contractVersion, CAPABILITIES_221.contractVersion + 1);
  // Everything else stays append-only (later 2.3 additions are allowed, edits are not).
  const appendOnly = (before, after, at) => {
    if (Array.isArray(before)) prefixOf(before, after, at);
    else if (before && typeof before === 'object') {
      for (const key of Object.keys(before)) appendOnly(before[key], after?.[key], `${at}.${key}`);
    }
    else assert.deepEqual(after, before, at);
  };
  for (const key of Object.keys(CAPABILITIES_221)) {
    if (['leadSchema', 'schemaKeys', 'inboxSchema', 'contractVersion'].includes(key)) continue;
    appendOnly(CAPABILITIES_221[key], now[key], key);
  }
  // Exactly the termsAccept addition while nothing else has been added to the contract since 2.2.1.
  // Once a later 2.3 change appends endpoints or slots, the append-only walk above still holds.
  const expected = structuredClone(CAPABILITIES_221);
  expected.leadSchema.push({ key: 'termsAccept', label: 'Terms/privacy accepted' });
  expected.schemaKeys.push('termsAccept');
  const others = Object.keys(now).filter((key) => !['leadSchema', 'schemaKeys'].includes(key));
  const nothingElseAdded = others.every((key) => JSON.stringify(now[key]) === JSON.stringify(CAPABILITIES_221[key]));
  if (nothingElseAdded) assert.deepEqual(now, expected, 'the only change against 2.2.1 is termsAccept');
  else assert.notDeepEqual(now, expected);
  assert.ok(schemaKeys('list').includes('termsAccept'));
  assert.ok(!schemaKeys('inbox').includes('termsAccept'));
  assert.equal(LEAD_SCHEMA.filter((row) => row.key === 'termsAccept').length, 1);
  assert.equal(INBOX_SCHEMA.some((row) => row.key === 'termsAccept'), false);
});

test('a seed that binds termsAccept passes the seed compatibility check', () => {
  const result = checkCmsSeedCompatibility(SEED);
  assert.deepEqual(result, { ok: true, errors: [] });
});

test('applyFieldMap: a ticked terms box sets termsAccept only; marketing consent needs its own box', () => {
  const form = SEED.forms[0];
  const { mapped, extra } = applyFieldMap({ navn: 'Kari', epost: 'kari@example.com', melding: 'Hei', personvern: 'on' }, form);
  assert.equal(mapped.termsAccept, true);
  assert.equal('marketingAccept' in mapped, false);
  assert.deepEqual(extra, {});
  const unticked = applyFieldMap({ epost: 'kari@example.com' }, form);
  assert.equal('termsAccept' in unticked.mapped, false, 'an unticked box is not submitted');
  assert.equal(applyFieldMap({ epost: 'a@example.com', personvern: 'false' }, form).mapped.termsAccept, false);
  assert.equal(applyFieldMap({ epost: 'a@example.com', personvern: '0' }, form).mapped.termsAccept, false);
  const both = applyFieldMap({ email: 'a@example.com', nyhetsbrev: 'yes', vilkar: 'on' }, SEED.forms[1]);
  assert.equal(both.mapped.marketingAccept, true);
  assert.equal(both.mapped.termsAccept, true);
});

test('normalizeLead keeps old leads as they were and never turns termsAccept into marketing consent', () => {
  const old = normalizeLead({ id: 'l1', listId: 'x', email: 'Old@Example.com', marketingAccept: true, marketingAcceptAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(old.marketingAccept, true);
  assert.equal(old.marketingAcceptAt, '2026-01-01T00:00:00.000Z');
  assert.equal(old.termsAccept, false);
  assert.equal(old.termsAcceptedAt, '');
  const terms = normalizeLead({ id: 'l2', listId: 'x', email: 'a@example.com', termsAccept: true, createdAt: '2026-02-02T00:00:00.000Z' });
  assert.equal(terms.marketingAccept, false);
  assert.equal(terms.marketingAcceptAt, '');
  assert.equal(terms.termsAccept, true);
  assert.equal(terms.termsAcceptedAt, '2026-02-02T00:00:00.000Z');
  assert.equal(normalizeLead({ id: 'l3', email: 'a@example.com', termsAccept: 'on' }).termsAccept, false, 'only true, "true" or "1" count');
  assert.equal(publicLead(terms).termsAccept, true);
  assert.equal(publicLead(terms).marketingAccept, '');
  assert.equal(publicLead(old).termsAccept, '');
});

test('store merge: a later terms box keeps an earlier marketing consent and a later signup keeps the terms time', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-leads-terms-store-'));
  try {
    const store = createStore(root);
    const list = store.ensureDefaultList();
    const first = store.upsertLead({ listId: list.id, email: 'kari@example.com', marketingAccept: true });
    assert.equal(first.lead.termsAccept, false);
    const second = store.upsertLead({ listId: list.id, email: 'kari@example.com', termsAccept: true });
    assert.equal(second.lead.marketingAccept, true, 'marketing consent given earlier stays');
    assert.equal(second.lead.termsAccept, true);
    assert.ok(second.lead.termsAcceptedAt);
    const third = store.upsertLead({ listId: list.id, email: 'kari@example.com', name: 'Kari' });
    assert.equal(third.lead.termsAccept, true);
    assert.equal(third.lead.termsAcceptedAt, second.lead.termsAcceptedAt);
    const other = store.upsertLead({ listId: list.id, email: 'ola@example.com', termsAccept: true });
    assert.equal(other.lead.marketingAccept, false, 'terms alone never become marketing consent');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('seed forms keep consentEvidence as text; seeds without it are unchanged', () => {
  const withEvidence = normalizeSeedForm({ ...SEED.forms[1], consentEvidence: { ...EVIDENCE, extraKey: 'dropped', buttonText: ['Meld', 'meg'] } });
  assert.deepEqual(Object.keys(withEvidence.consentEvidence), ['label', 'termsLabel', 'formHeading', 'buttonText', 'route', 'source']);
  assert.equal(withEvidence.consentEvidence.label, EVIDENCE.label);
  assert.equal(withEvidence.consentEvidence.formHeading, EVIDENCE.formHeading);
  assert.equal(withEvidence.consentEvidence.buttonText, 'Meld,meg');
  assert.equal(normalizeSeedForm({ ...SEED.forms[1], consentEvidence: { label: 'x'.repeat(5000) } }).consentEvidence.label.length, 1000);
  const legacy = normalizeSeedForm(SEED.forms[2]);
  assert.equal('consentEvidence' in legacy, false);
  assert.equal('consentEvidence' in normalizeSeedForm({ ...SEED.forms[2], consentEvidence: 'text' }), false);
  assert.deepEqual(normalizeSiteSeed(SEED).forms[0].fieldMap.personvern, 'termsAccept');
});

test('end to end: a contact form with a privacy box stores 0 marketing consents; old and newsletter forms keep working', async () => {
  process.env.CMS_DEV_EMAIL = '1';
  await withServer(SEED, async (base, root) => {
    const before = Date.now();
    // No-JS contact submit with the privacy box ticked.
    const contact = await postForm(base, 'f_contact', { navn: 'Kari', epost: 'kari@example.com', melding: 'Hei', personvern: 'on', _cms_return: '/kontakt' });
    assert.equal(contact.status, 303);
    assert.match(contact.headers.get('location') || '', /cms-form=ok&form=f_contact/);
    // The same person again (JSON runtime path): still no marketing consent.
    assert.equal((await postForm(base, 'f_contact', { epost: 'kari@example.com', melding: 'Igjen', personvern: 'on' }, { json: true })).status, 201);
    // Newsletter form with both boxes, then the 2.2-style form.
    assert.equal((await postForm(base, 'f_newsletter', { email: 'ola@example.com', nyhetsbrev: 'on', vilkar: 'on' }, { json: true })).status, 201);
    assert.equal((await postForm(base, 'f_newsletter', { email: 'per@example.com', vilkar: 'on' }, { json: true })).status, 201);
    assert.equal((await postForm(base, 'f_legacy', { email: 'liv@example.com', consent: 'on' }, { json: true })).status, 201);

    const leads = createStore(root).getAllLeads();
    const byEmail = Object.fromEntries(leads.map((lead) => [lead.email, lead]));
    const contactLeads = leads.filter((lead) => lead.formId === 'f_contact');
    assert.equal(contactLeads.length, 1);
    assert.equal(contactLeads.filter((lead) => lead.marketingAccept).length, 0, 'the privacy box gave no marketing consent');
    assert.equal(byEmail['kari@example.com'].termsAccept, true);
    const termsAt = Date.parse(byEmail['kari@example.com'].termsAcceptedAt);
    assert.ok(termsAt >= before - 1000 && termsAt <= Date.now() + 1000, 'server time');
    assert.equal(byEmail['kari@example.com'].marketingAcceptAt, '');
    assert.deepEqual(byEmail['kari@example.com'].extra, {});
    assert.equal(byEmail['ola@example.com'].marketingAccept, true);
    assert.equal(byEmail['ola@example.com'].termsAccept, true);
    assert.equal(byEmail['per@example.com'].marketingAccept, false, 'only the terms box ticked');
    assert.equal(byEmail['per@example.com'].termsAccept, true);
    assert.equal(byEmail['liv@example.com'].marketingAccept, true, 'a 2.2 seed form still records marketing consent');
    assert.equal(byEmail['liv@example.com'].termsAccept, false);

    const headers = await login(base);
    const adminLeads = await fetch(`${base}/leads?formId=f_contact`, { headers }).then((r) => r.json());
    assert.equal(adminLeads.length, 1);
    assert.equal(adminLeads[0].termsAccept, true);
    assert.equal(adminLeads[0].marketingAccept, '');
    const forms = await fetch(`${base}/forms`, { headers }).then((r) => r.json());
    assert.deepEqual(forms.find((f) => f.id === 'f_newsletter').consentEvidence, EVIDENCE);
    assert.equal('consentEvidence' in forms.find((f) => f.id === 'f_legacy'), false);
  });
});

test('control: the same privacy box bound to marketingAccept (the binding before the split) does record marketing consent', async () => {
  const oldBinding = structuredClone(SEED);
  oldBinding.forms[0].fieldMap.personvern = 'marketingAccept';
  await withServer(oldBinding, async (base, root) => {
    assert.equal((await postForm(base, 'f_contact', { epost: 'kari@example.com', personvern: 'on' }, { json: true })).status, 201);
    const lead = createStore(root).getAllLeads().find((row) => row.formId === 'f_contact');
    // The outcome the cue split prevents; it holds on servers with and without termsAccept.
    assert.equal(lead.marketingAccept, true);
    assert.ok(!lead.termsAccept, 'no terms flag from a box mapped to marketing');
  });
});

test('consentFlagsToExtra: consent and terms flags become extra values; other fields are untouched', () => {
  assert.deepEqual(
    consentFlagsToExtra({ email: 'a@example.com', termsAccept: true, marketingAccept: false }, { size: 'L' }),
    { mapped: { email: 'a@example.com' }, extra: { size: 'L', marketingAccept: 'no', termsAccept: 'yes' } },
  );
  assert.deepEqual(consentFlagsToExtra({ email: 'a@example.com' }, {}), { mapped: { email: 'a@example.com' }, extra: {} });
  assert.deepEqual(consentFlagsToExtra({ termsAccept: true }, { termsAccept: 'sent as extra' }).extra, { termsAccept: 'sent as extra' }, 'an existing extra value is kept');
});

test('an inbox form that maps a terms or consent box keeps the answer in extra instead of dropping it', async () => {
  const seed = structuredClone(SEED);
  // An older or hand-edited seed: inbox destination with consent targets (the seed check accepts lead keys here).
  seed.forms.push({
    id: 'f_inbox',
    label: 'Spørsmål',
    purpose: 'contact',
    destination: { type: 'inbox' },
    fieldMap: { epost: 'email', melding: 'message', personvern: 'termsAccept', nyheter: 'marketingAccept' },
    fields: [
      { key: 'epost', name: 'epost', type: 'email', required: true },
      { key: 'melding', name: 'melding', type: 'textarea' },
      { key: 'personvern', name: 'personvern', type: 'checkbox' },
      { key: 'nyheter', name: 'nyheter', type: 'checkbox' },
    ],
    pages: ['/kontakt'],
    reviewed: true,
  });
  assert.equal(normalizeSiteSeed(seed).forms.find((f) => f.id === 'f_inbox').fieldMap.personvern, 'termsAccept');
  await withServer(seed, async (base, root) => {
    assert.equal((await postForm(base, 'f_inbox', { epost: 'kari@example.com', melding: 'Hei', personvern: 'on', nyheter: 'on' }, { json: true })).status, 201);
    assert.equal((await postForm(base, 'f_inbox', { epost: 'ola@example.com', melding: 'Hei', personvern: 'on' })).status, 303);
    const rows = createStore(root).querySubmissions({ formId: 'f_inbox' });
    const byEmail = Object.fromEntries(rows.map((row) => [row.email, row]));
    assert.deepEqual(byEmail['kari@example.com'].extra, { termsAccept: 'yes', marketingAccept: 'yes' });
    assert.deepEqual(byEmail['ola@example.com'].extra, { termsAccept: 'yes' });
    assert.equal(byEmail['kari@example.com'].message, 'Hei');
    assert.equal('termsAccept' in byEmail['kari@example.com'], false);
    assert.equal(createStore(root).getAllLeads().length, 0, 'an inbox form never creates leads');
  });
});

test('POST /leads accepts termsAccept with the server time and ignores a sent termsAcceptedAt', async () => {
  await withServer(SEED, async (base, root) => {
    const before = Date.now();
    const res = await fetch(`${base}/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'eva@example.com', listSlug: 'nyhetsbrev', termsAccept: true, termsAcceptedAt: '2001-01-01T00:00:00.000Z', createdAt: '2001-01-01T00:00:00.000Z' }),
    });
    assert.equal(res.status, 201);
    const plain = await fetch(`${base}/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'tor@example.com', listSlug: 'nyhetsbrev', termsAcceptedAt: '2001-01-01T00:00:00.000Z' }),
    });
    assert.equal(plain.status, 201);
    const leads = createStore(root).getAllLeads();
    const eva = leads.find((lead) => lead.email === 'eva@example.com');
    assert.equal(eva.termsAccept, true);
    assert.equal(eva.marketingAccept, false);
    assert.ok(Date.parse(eva.termsAcceptedAt) >= before - 1000, 'not the sent time');
    const tor = leads.find((lead) => lead.email === 'tor@example.com');
    assert.equal(tor.termsAccept, false);
    assert.equal(tor.termsAcceptedAt, '');
  });
});
