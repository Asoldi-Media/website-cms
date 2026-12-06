// Campaigns: the audience is the lists' eligible contacts, each address once. A send is refused
// while the hub does not allow campaigns, when the wording check fails, or past 2,000 recipients.
// One step row per recipient; the hub's ref dedupe makes a retry one delivery. Cancel stops the next tick.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { api, emailBlock, employee } from './_shop-harness.js';
import { SEED, withEmailSite } from './_email-site.js';
import { eligibility } from '../server/email/email-state.js';
import { selectAudience, emailCampaignsPath, createEmailCampaigns } from '../server/email/campaigns.js';
import { appendIntentRows, campaignIntentRow, emailIntentsPath, readIntents, retimeOpenCampaignRows } from '../server/email/jobs.js';
import { maskEmail } from '../server/email/recovery.js';

const DAY = 24 * 60 * 60_000;
const AT = '2026-06-01T12:00:00.000Z';
const IDENTITY = { legalName: 'Fjordlys Handel AS', orgNumber: '999888777', address: 'Testveien 2, 0150 Oslo', email: 'post@example.invalid' };
const FILE = (dataPath) => path.join(dataPath, 'cms', 'email', 'campaigns.json');

function customer(email, consent, name = 'Kari Kunde') {
  const granted = { status: 'granted', at: AT, source: 'checkout', text: 'Ja takk, send meg nyheter', textHash: 'sha256:abc' };
  const evidence = consent === 'none' ? null : { grade: consent === 'unverified' ? 'legacy' : 'checkout', at: AT, textHash: 'sha256:abc' };
  return {
    id: `cus_${email.split('@')[0].replace(/[^a-z0-9]/gi, 'x')}`,
    email,
    name,
    orderIds: [],
    totalSpentMinor: 0,
    firstOrderAt: '',
    lastOrderAt: '',
    tags: [],
    note: '',
    sources: ['checkout'],
    consent: { marketing: consent === 'none' ? null : granted },
    emailState: {
      ...(evidence ? { evidence, ...(consent === 'eligible' ? { doubleOptIn: { required: false, confirmedAt: AT } } : {}) } : {}),
      ...(consent === 'suppressed' ? { suppression: { at: AT, scope: 'marketing' } } : {}),
    },
    createdAt: AT,
    updatedAt: AT,
  };
}

function lead(email, listId, name = 'Kari Kunde') {
  return { id: `lead_${listId}_${email.split('@')[0].replace(/[^a-z0-9]/gi, 'x')}`, listId, email, name, marketingAccept: false, createdAt: AT, updatedAt: AT };
}

/** The acceptance list: 10 contacts, 6 consented, of which 1 is unverified and 1 is suppressed. */
function acceptancePeople() {
  const specs = [
    ['a1@example.invalid', 'eligible'],
    ['a2@example.invalid', 'eligible'],
    ['a3@example.invalid', 'eligible'],
    ['åse@example.invalid', 'eligible', 'Åse Fjord'],
    ['u1@example.invalid', 'unverified'],
    ['s1@example.invalid', 'suppressed'],
    ['n1@example.invalid', 'none'],
    ['n2@example.invalid', 'none'],
    ['n3@example.invalid', 'none'],
    ['n4@example.invalid', 'none'],
  ];
  const customers = specs.map(([email, consent, name]) => customer(email, consent, name));
  const leads = specs.map(([email, , name]) => lead(email, 'list-news', name));
  // The same eligible address on a second list, and an eligible contact on no list.
  leads.push(lead('a1@example.invalid', 'list-contact'));
  customers.push(customer('x1@example.invalid', 'eligible', 'Ekstra Kunde'));
  const extra = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map((id) => `${id}@example.invalid`);
  for (const email of extra) {
    customers.push(customer(email, 'eligible'));
    leads.push(lead(email, 'list-sample'));
  }
  return { customers, leads, extra };
}

function seedLists(dataPath) {
  const { customers, leads } = acceptancePeople();
  mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
  writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify(customers));
  writeFileSync(path.join(dataPath, 'cms', 'leads.json'), JSON.stringify(leads));
}

function oneRecipient(dataPath) {
  mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
  writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify([customer('kari@example.invalid', 'eligible')]));
  writeFileSync(path.join(dataPath, 'cms', 'leads.json'), JSON.stringify([lead('kari@example.invalid', 'list-news')]));
}

async function tick(cms, at = null) {
  await cms.emailState.settled();
  const now = at ?? Date.now();
  for (let i = 0; i < 50; i += 1) {
    const result = await cms.emailEngine.tick({ now });
    if (result.ran)
      return result;
    assert.equal(result.reason, 'busy', JSON.stringify(result));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the e-mail lease stayed busy');
}

async function identify(base, admin) {
  assert.equal((await api(base, admin, 'PUT', '/email/settings', { identity: IDENTITY })).status, 200);
}

function campaignSends(email) {
  return email.sends.filter((row) => row.kind === 'campaign');
}

function outboxHtml(cms, kind) {
  const row = cms.emailEngine.outbox.list(20).find((item) => item.kind === kind);
  assert.ok(row, kind);
  return readFileSync(path.join(cms.emailEngine.outbox.dir, `${row.messageId.replace(/^local_/, '')}.html`), 'utf8');
}

test('audience: 10 list contacts, 6 consented, 1 unverified and 1 suppressed, leaves 4', () => {
  const { customers, leads } = acceptancePeople();
  const byEmail = new Map(customers.map((row) => [row.email, row]));
  assert.equal(eligibility(byEmail.get('a1@example.invalid')), 'eligible');
  assert.equal(eligibility(byEmail.get('åse@example.invalid')), 'eligible');
  assert.equal(eligibility(byEmail.get('u1@example.invalid')), 'unverified');
  assert.equal(eligibility(byEmail.get('s1@example.invalid')), 'suppressed');
  assert.equal(eligibility(byEmail.get('n1@example.invalid')), 'none');
  const audience = selectAudience({ leads, customers, listIds: ['list-news', 'list-contact'] });
  assert.deepEqual(audience.map((row) => row.email), ['a1@example.invalid', 'a2@example.invalid', 'a3@example.invalid', 'åse@example.invalid'].sort((a, b) => a.localeCompare(b, 'nb')));
  assert.equal(selectAudience({ leads, customers, listIds: ['list-news'] }).length, 4, 'a second list that repeats an address does not add it');
  assert.equal(audience.some((row) => row.email === 'x1@example.invalid'), false, 'a contact on no list is not in the audience');
  assert.equal(selectAudience({ leads, customers, listIds: ['list-sample'] }).length, 6);
  assert.equal(selectAudience({ leads, customers, listIds: ['missing'] }).length, 0);
  assert.equal(selectAudience({ leads, customers, listIds: [] }).length, 0);
  const dropped = selectAudience({ leads, customers, listIds: ['list-news'], suppressed: (email) => email === 'a1@example.invalid' });
  assert.equal(dropped.some((row) => row.email === 'a1@example.invalid'), false);
});

test('queueing 2,000 campaign rows is one write and stays under 200 ms', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'asoldi-campaign-rows-'));
  try {
    const now = Date.now();
    const rows = Array.from({ length: 2000 }, (_, i) => campaignIntentRow({
      id: `c_${String(i).padStart(6, '0')}`,
      email: `mottaker${i}@example.invalid`,
      campaignId: 'cmp_bulk',
      dueAt: now,
      now,
    }));
    const started = performance.now();
    assert.equal(appendIntentRows(dir, rows), 2000);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 200, `the write took ${elapsed.toFixed(1)} ms`);
    assert.equal(readIntents(dir).items.length, 2000);
    assert.equal(appendIntentRows(dir, rows), 0, 'the same ids are not queued again');
    assert.equal(readIntents(dir).items.length, 2000);
  }
  finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the list, the preview and a refused send while campaigns are not allowed', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email, cms }) => {
    assert.equal(existsSync(FILE(dataPath)), false, 'opening the site writes no campaign file');
    const locked = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', listIds: ['list-news'], emails: ['ny@example.invalid'] });
    assert.equal(locked.status, 400);
    assert.equal(locked.data.code, 'audience_locked');
    assert.equal(existsSync(FILE(dataPath)), false, 'a refused body stores nothing');

    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const id = made.data.campaign.id;
    assert.equal(made.data.allowed, false);
    assert.equal(made.data.reason, 'free_plan');
    assert.equal(JSON.stringify(made.data.campaign).includes('@'), false, 'the campaign row holds no address');

    const listed = await api(base, admin, 'GET', '/email/campaigns');
    assert.equal(listed.status, 200);
    assert.equal(listed.data.allowed, false);
    assert.equal(listed.data.reason, 'free_plan');
    assert.equal(listed.data.items.length, 1);

    const preview = await api(base, admin, 'POST', `/email/campaigns/${id}/preview`, {});
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(preview.data.count, 4);
    const four = ['a1@example.invalid', 'a2@example.invalid', 'a3@example.invalid', 'åse@example.invalid']
      .sort((a, b) => a.localeCompare(b, 'nb')).map((address) => maskEmail(address));
    assert.deepEqual(preview.data.samples, four);
    assert.equal(JSON.stringify(preview.data).includes('åse@'), false);
    assert.equal(JSON.stringify(preview.data).includes('a1@'), false);
    assert.ok(preview.data.samples.includes('å***@example.invalid'));

    const both = await api(base, admin, 'POST', '/email/campaigns', { name: 'Begge', subject: 'Begge', listIds: ['list-news', 'list-contact'] });
    const bothPreview = await api(base, admin, 'POST', `/email/campaigns/${both.data.campaign.id}/preview`, {});
    assert.equal(bothPreview.data.count, 4, 'the repeated address is still one recipient');

    const wide = await api(base, admin, 'POST', '/email/campaigns', { name: 'Bred', subject: 'Bred', listIds: ['list-sample'] });
    const widePreview = await api(base, admin, 'POST', `/email/campaigns/${wide.data.campaign.id}/preview`, {});
    assert.equal(widePreview.data.count, 6);
    assert.equal(widePreview.data.samples.length, 5);
    assert.equal(JSON.stringify(widePreview.data).includes('b1@'), false);

    const renamed = await api(base, admin, 'PUT', `/email/campaigns/${id}`, { subject: 'Tilbud til deg Æøå' });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
    assert.equal(renamed.data.campaign.subject, 'Tilbud til deg Æøå');
    const putLocked = await api(base, admin, 'PUT', `/email/campaigns/${id}`, { recipients: ['ny@example.invalid'] });
    assert.equal(putLocked.status, 400);
    assert.equal(putLocked.data.code, 'audience_locked');
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.subject, 'Tilbud til deg Æøå');

    const before = email.calls.length;
    const refused = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(refused.status, 409);
    assert.equal(refused.data.code, 'campaigns_not_allowed');
    assert.equal(refused.data.reason, 'free_plan');
    assert.equal(email.calls.slice(before).includes('POST /lint'), false, 'a refused send does not ask the hub to check the wording');
    assert.equal(readIntents(dataPath).items.filter((row) => row.kind === 'campaign').length, 0);

    const missing = await api(base, admin, 'POST', '/email/test-send', { campaignId: 'cmp_missing', to: 'eier@example.invalid' });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.code, 'campaign_unavailable');
    const testSent = await api(base, admin, 'POST', '/email/test-send', { campaignId: id, to: 'eier@example.invalid' });
    assert.equal(testSent.status, 200, JSON.stringify(testSent.data));
    const testMail = email.sends.find((row) => row.kind === 'test');
    assert.ok(testMail, 'the test mail went out');
    assert.equal(testMail.to.email, 'eier@example.invalid');
    assert.ok(testMail.subject.startsWith('[TEST] '));
    assert.equal(readIntents(dataPath).items.filter((row) => row.kind === 'campaign').length, 0, 'a test send adds no recipient');
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/preview`, {})).data.count, 4);

    assert.equal((await api(base, {}, 'GET', '/email/campaigns')).status, 401);
    const staff = await employee(base, admin);
    assert.equal((await api(base, staff, 'GET', '/email/campaigns')).status, 403);

    const features = await api(base, admin, 'GET', '/features');
    const off = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'email.campaigns': false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    const hidden = await api(base, admin, 'GET', '/email/campaigns');
    assert.equal(hidden.status, 404);
    assert.equal(hidden.data.code, 'feature_off');
    assert.equal(cms.emailEngine.status().mode, 'engine');
  }, { mode: 'engine', siteSeed: SEED, seedData: seedLists });
});

test('a wording hit and a failed check refuse the send and leave the draft', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    email.lint = { status: 422, body: { ok: false, code: 'regulated', terms: ['ord-en', 'ord-to'] } };
    const hit = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(hit.status, 422, JSON.stringify(hit.data));
    assert.equal(hit.data.code, 'regulated');
    assert.deepEqual(hit.data.terms, ['ord-en', 'ord-to']);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'draft');
    assert.equal(readIntents(dataPath).items.length, 0);
    email.lint = { status: 503, body: { ok: false } };
    const down = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(down.status, 502);
    assert.equal(down.data.code, 'lint_failed');
    assert.equal(readIntents(dataPath).items.length, 0);
  }, { mode: 'engine', siteSeed: SEED, seedData: seedLists, emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('a send queues the four eligible contacts, the tick delivers them, and results are the hub stats', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const sent = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(sent.data.status, 'sending');
    assert.equal(sent.data.count, 4);
    const queued = readIntents(dataPath).items.filter((row) => row.kind === 'campaign');
    assert.deepEqual(queued.map((row) => row.email).sort(), ['a1@example.invalid', 'a2@example.invalid', 'a3@example.invalid', 'åse@example.invalid'].sort());
    await tick(cms);
    assert.equal(campaignSends(email).length, 4);
    const relayed = campaignSends(email)[0].html;
    assert.equal(relayed.includes('{{unsubscribeUrl}}'), false);
    assert.equal(relayed.includes('{{preferencesUrl}}'), false);
    assert.equal(relayed.includes('Avsender:'), false);
    assert.equal(relayed.includes('Du får denne e-posten'), false);
    assert.match(relayed, /© \d{4}/);
    assert.equal(new Set(campaignSends(email).map((row) => row.ref)).size, 4);
    assert.ok(campaignSends(email).every((row) => row.consent?.basis === 'consent'));
    const stats = { ok: true, sent: 4, opened: 1 };
    email.campaignStats = { [id]: stats };
    const results = await api(base, admin, 'GET', `/email/campaigns/${id}/results`);
    assert.equal(results.status, 200, JSON.stringify(results.data));
    assert.deepEqual(results.data.stats, stats);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'sent');

    const second = await api(base, admin, 'POST', '/email/campaigns', { name: 'Neste', subject: 'Neste', listIds: ['list-news'] });
    const blocked = await api(base, admin, 'POST', `/email/campaigns/${second.data.campaign.id}/send`, {});
    assert.equal(blocked.status, 200, JSON.stringify(blocked.data));
  }, { mode: 'engine', siteSeed: SEED, seedData: seedLists, emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('a second campaign is refused while one is still sending', async () => {
  await withEmailSite(async ({ base, admin, dataPath }) => {
    await identify(base, admin);
    const first = await api(base, admin, 'POST', '/email/campaigns', { name: 'Første', subject: 'Første', listIds: ['list-news'] });
    const later = new Date(Date.now() + 60 * 60_000).toISOString();
    const queued = await api(base, admin, 'POST', `/email/campaigns/${first.data.campaign.id}/send`, { at: later });
    assert.equal(queued.status, 200, JSON.stringify(queued.data));
    assert.equal(queued.data.status, 'scheduled');
    const second = await api(base, admin, 'POST', '/email/campaigns', { name: 'Andre', subject: 'Andre', listIds: ['list-news'] });
    const refused = await api(base, admin, 'POST', `/email/campaigns/${second.data.campaign.id}/send`, {});
    assert.equal(refused.status, 409);
    assert.equal(refused.data.code, 'campaign_running');
    const rows = readIntents(dataPath).items.filter((row) => row.campaignId === second.data.campaign.id);
    assert.equal(rows.length, 0);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${second.data.campaign.id}`)).data.campaign.status, 'draft');
  }, { mode: 'engine', siteSeed: SEED, seedData: seedLists, emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('a hub 429 keeps the retry time and a tick before it sends nothing more', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const due = Date.now() + 60 * 60_000;
    const retryAt = new Date(due + 2 * 60 * 60_000).toISOString();
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, { at: new Date(due).toISOString() })).status, 200);
    email.sendStatus = { status: 429, body: { ok: false, code: 'quota', retryAt } };
    await tick(cms, due + 1000);
    const steps = readIntents(dataPath).items.filter((row) => row.kind === 'campaign').map((row) => row.steps[0]);
    assert.equal(steps.length, 4);
    assert.ok(steps.every((step) => step.result === 'pending' && step.retryAt === retryAt));
    assert.deepEqual((await api(base, admin, 'GET', `/email/campaigns/${made.data.campaign.id}`)).data.campaign.paused, { count: 4, reason: 'waiting_hub' });
    const sent = email.sends.length;
    await tick(cms, due + 30 * 60_000);
    assert.equal(email.sends.length, sent, 'the retry time has not arrived');
  }, { mode: 'engine', siteSeed: SEED, seedData: seedLists, emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('cancel stops the send, and a cancelled campaign sends nothing on the next tick', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email, cms }) => {
    await identify(base, admin);
    const later = new Date(Date.now() + 60 * 60_000).toISOString();
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Senere', subject: 'Senere', listIds: ['list-news'] });
    const scheduled = await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, { at: later });
    assert.equal(scheduled.status, 200, JSON.stringify(scheduled.data));
    assert.equal(scheduled.data.status, 'scheduled');
    const cancelled = await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/cancel`, {});
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
    assert.equal(cancelled.data.stopped, 4);
    const again = await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/cancel`, {});
    assert.equal(again.status, 200);
    assert.equal(again.data.already, true);
    await tick(cms, Date.parse(later) + 60_000);
    assert.equal(campaignSends(email).length, 0);
    assert.ok(readIntents(dataPath).items.every((row) => row.status === 'stopped'));

    const due = Date.now() + 2 * 60 * 60_000;
    const live = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nå', subject: 'Nå', listIds: ['list-news'] });
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${live.data.campaign.id}/send`, { at: new Date(due).toISOString() })).status, 200);
    const file = emailCampaignsPath(dataPath);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    const row = stored.items.find((item) => item.id === live.data.campaign.id);
    row.status = 'cancelled';
    row.cancelledAt = new Date().toISOString();
    writeFileSync(file, JSON.stringify(stored));
    await tick(cms, due + 1000);
    assert.equal(campaignSends(email).length, 0, 'one tick sends nothing once the campaign is cancelled');
    assert.ok(readIntents(dataPath).items.filter((item) => item.campaignId === live.data.campaign.id).every((item) => item.status === 'stopped'));
  }, { mode: 'engine', siteSeed: SEED, seedData: seedLists, emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('a crash after the hub accepted the mail does not deliver it twice', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, {})).status, 200);
    await tick(cms);
    assert.equal(email.seen.size, 4);
    const refs = [...email.seen];
    // The process died after the hub accepted the mail and before these rows were marked sent.
    const intents = readIntents(dataPath);
    for (const row of intents.items) {
      row.status = 'open';
      row.closedAt = '';
      row.closeReason = '';
      row.steps[0].result = 'pending';
      row.steps[0].sentAt = '';
      row.steps[0].messageId = '';
    }
    writeFileSync(path.join(dataPath, 'cms', 'email', 'intents.json'), JSON.stringify({ version: 1, items: intents.items }));
    const stored = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    stored.items.find((item) => item.id === made.data.campaign.id).status = 'sending';
    writeFileSync(FILE(dataPath), JSON.stringify(stored));
    await tick(cms, Date.now() + 1000);
    assert.equal(email.seen.size, 4);
    assert.deepEqual([...email.seen].sort(), refs.sort());
    const rows = readIntents(dataPath).items;
    assert.ok(rows.every((row) => row.steps[0].result === 'sent'));
    assert.equal(new Set(campaignSends(email).map((row) => row.ref)).size, 4);
  }, { mode: 'engine', siteSeed: SEED, seedData: seedLists, emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('2,001 eligible contacts are refused before any check or any row is written', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'For mange', subject: 'For mange', listIds: ['list-bulk'] });
    const before = email.calls.length;
    const refused = await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, {});
    assert.equal(refused.status, 409, JSON.stringify(refused.data));
    assert.equal(refused.data.code, 'too_many');
    assert.equal(refused.data.count, 2001);
    assert.equal(refused.data.limit, 2000);
    assert.equal(email.calls.slice(before).includes('POST /lint'), false);
    assert.equal(existsSync(path.join(dataPath, 'cms', 'email', 'intents.json')), false);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${made.data.campaign.id}`)).data.campaign.status, 'draft');
  }, {
    mode: 'engine',
    siteSeed: SEED,
    emailBlockOver: { campaigns: { allowed: true, reason: '' } },
    seedData: (dataPath) => {
      const customers = [];
      const leads = [];
      for (let i = 0; i < 2001; i += 1) {
        const address = `bulk${i}@example.invalid`;
        customers.push(customer(address, 'eligible'));
        leads.push(lead(address, 'list-bulk'));
      }
      mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
      writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify(customers));
      writeFileSync(path.join(dataPath, 'cms', 'leads.json'), JSON.stringify(leads));
    },
  });
});

test('a site whose email is off answers 404 and writes nothing', async () => {
  await withEmailSite(async ({ base, admin, dataPath, email }) => {
    const res = await api(base, admin, 'GET', '/email/campaigns');
    assert.equal(res.status, 404);
    assert.equal(res.data.code, 'disabled');
    assert.equal(existsSync(FILE(dataPath)), false);
    assert.equal(email.calls.includes('POST /lint'), false);
  }, { mode: 'legacy' });
});

test('erasure replaces an address in a campaign instead of deleting it, and a finished campaign past 90 days is deleted', async () => {
  await withEmailSite(async ({ base, admin, dataPath, cms }) => {
    const kept = await api(base, admin, 'POST', '/email/campaigns', { name: 'Ola', subject: 'Ola', html: '<p>Hei ola@example.invalid</p>', listIds: ['list-news'] });
    const gone = await api(base, admin, 'POST', '/email/campaigns', { name: 'Kari', subject: 'Kari', html: '<p>Hei kari@example.invalid</p>', listIds: ['list-news'] });
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    assert.equal(gone.status, 201, JSON.stringify(gone.data));
    const erased = await cms.emailEngine.eraseEmail('kari@example.invalid');
    assert.equal(erased.ok, true, JSON.stringify(erased));
    const after = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    assert.deepEqual(after.items.map((row) => row.id).sort(), [kept.data.campaign.id, gone.data.campaign.id].sort());
    const redacted = after.items.find((row) => row.id === gone.data.campaign.id);
    assert.equal(JSON.stringify(redacted).includes('kari@example.invalid'), false);
    assert.match(redacted.html, /\[e-post\]/);
    const exported = cms.emailEngine.exportEmail('ola@example.invalid');
    assert.equal(exported.campaigns.length, 1);
    assert.equal(exported.campaigns[0].id, kept.data.campaign.id);
    assert.equal(cms.emailEngine.exportEmail('kari@example.invalid').campaigns.length, 0);

    const now = Date.now();
    const oldId = 'cmp_old';
    const draftId = 'cmp_fresh';
    const items = after.items.concat([
      { id: oldId, name: 'Gammel', subject: 'Gammel', html: '', text: '', listIds: [], status: 'sent', scheduledAt: '', sentAt: new Date(now - 100 * DAY).toISOString(), cancelledAt: '', audienceCount: 0, createdAt: AT, updatedAt: new Date(now - 100 * DAY).toISOString() },
      { id: draftId, name: 'Utkast', subject: 'Utkast', html: '', text: '', listIds: [], status: 'draft', scheduledAt: '', sentAt: '', cancelledAt: '', audienceCount: 0, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() },
    ]);
    writeFileSync(FILE(dataPath), JSON.stringify({ version: 1, items }));
    const candidates = cms.emailEngine.retentionCandidates(now);
    assert.ok(candidates.some((row) => row.ref === oldId));
    assert.equal(candidates.some((row) => row.ref === draftId), false);
    cms.emailEngine.applyRetention(now);
    const left = JSON.parse(readFileSync(FILE(dataPath), 'utf8')).items.map((row) => row.id);
    assert.equal(left.includes(oldId), false);
    assert.equal(left.includes(draftId), true);
    assert.equal(left.includes(kept.data.campaign.id), true);
    assert.equal(left.includes(gone.data.campaign.id), true);
  }, { mode: 'engine', siteSeed: SEED });
});

function seedCount(n, listId = 'list-many') {
  return (dataPath) => {
    const customers = [];
    const leads = [];
    for (let i = 0; i < n; i += 1) {
      const email = `m${i}@example.invalid`;
      customers.push(customer(email, 'eligible', 'Mottaker'));
      leads.push(lead(email, listId, 'Mottaker'));
    }
    mkdirSync(path.join(dataPath, 'cms', 'shop'), { recursive: true });
    writeFileSync(path.join(dataPath, 'cms', 'shop', 'customers.json'), JSON.stringify(customers));
    writeFileSync(path.join(dataPath, 'cms', 'leads.json'), JSON.stringify(leads));
  };
}

const ALLOWED = { mode: 'engine', siteSeed: SEED, seedData: seedLists, emailBlockOver: { campaigns: { allowed: true, reason: '' } } };

test('results are empty when the hub has no stats for that campaign', async () => {
  await withEmailSite(async ({ base, admin, email }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    assert.equal(email.campaignStats, null);
    const results = await api(base, admin, 'GET', `/email/campaigns/${id}/results`);
    assert.equal(results.status, 200, JSON.stringify(results.data));
    assert.equal(results.data.stats, null);
  }, ALLOWED);
});

test('a skipped last recipient finishes as sent, and a relay that refuses every send finishes as failed', async () => {
  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60 * 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    const at = new Date().toISOString();
    email.suppressions.push({ email: 'åse@example.invalid', scope: 'marketing', source: 'unsubscribe', at, updatedAt: at });
    await tick(cms, due + 1000);
    const done = await api(base, admin, 'GET', `/email/campaigns/${id}`);
    assert.equal(done.data.campaign.status, 'sent');
    assert.equal(done.data.campaign.sentCount, 3);
    assert.equal(done.data.campaign.skippedCount, 1);
    assert.equal(done.data.campaign.refusedCount, 0);
    assert.equal(campaignSends(email).length, 3);
    const next = await api(base, admin, 'POST', '/email/campaigns', { name: 'Neste', subject: 'Neste', listIds: ['list-news'] });
    const second = await api(base, admin, 'POST', `/email/campaigns/${next.data.campaign.id}/send`, {});
    assert.equal(second.status, 200, JSON.stringify(second.data));
  }, ALLOWED);

  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    email.sendStatus = { status: 422, body: { ok: false, code: 'link_not_allowed' } };
    await tick(cms, Date.now() + 1000);
    const done = await api(base, admin, 'GET', `/email/campaigns/${id}`);
    assert.equal(done.data.campaign.status, 'failed', JSON.stringify(done.data.campaign));
    assert.equal(done.data.campaign.refusedCount, 4);
    assert.equal(done.data.campaign.sentCount, 0);
    assert.deepEqual(done.data.campaign.failReasons, ['link_not_allowed']);
    assert.equal('reason' in done.data.campaign, false);
    const next = await api(base, admin, 'POST', '/email/campaigns', { name: 'Neste', subject: 'Neste', listIds: ['list-news'] });
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${next.data.campaign.id}/send`, {})).status, 200);
  }, ALLOWED);
});

test('a revoked campaign pauses without calling the hub, and other mail still goes', async () => {
  await withEmailSite(async ({ base, admin, email, hub, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60 * 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    hub.siteConfig.email = emailBlock({ campaigns: { allowed: false, reason: 'not_entitled' } });
    cms.emailEngine.registerRenderer('probe', { render: (row) => ({ payload: { to: { email: row.email }, subject: 'Probe', html: '<p>x <a href="{{unsubscribeUrl}}">x</a></p>', text: 'x {{unsubscribeUrl}}' } }) });
    const data = readIntents(dataPath);
    data.items.push({ id: 'probe_1', kind: 'probe', email: 'b1@example.invalid', status: 'open', pausedReason: '', createdAt: new Date().toISOString(), closedAt: '', closeReason: '', steps: [{ i: 0, dueAt: new Date(due + 60_000).toISOString(), result: 'pending', attempts: 0, retryAt: '', sentAt: '', messageId: '', lastError: '' }] });
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify(data));
    const before = email.sends.length;
    await tick(cms, due + 6 * 60_000);
    assert.equal(email.sends.filter((row) => row.kind === 'probe').length, 1);
    assert.equal(email.sends.slice(before).filter((row) => row.kind === 'campaign').length, 0);
    const paused = readIntents(dataPath).items.filter((row) => row.campaignId === id);
    assert.ok(paused.every((row) => row.status === 'paused' && row.pausedReason === 'not_allowed'), JSON.stringify(paused.map((row) => [row.status, row.pausedReason])));
  }, ALLOWED);
});

test('a link the hub marks ok false refuses the send, and an unchecked claim falls back locally', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    email.lint = { status: 200, body: { claims: [], claimsChecked: true, links: [{ href: 'http://tracker.example.invalid/x', kind: 'a', ok: false, host: 'tracker.example.invalid', reason: 'host_not_allowed' }] } };
    const refused = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(refused.status, 422, JSON.stringify(refused.data));
    assert.equal(refused.data.code, 'link_not_allowed');
    assert.equal(readIntents(dataPath).items.length, 0);
    email.lint = { status: 200, body: { claims: [], claimsChecked: false, links: [] } };
    const claim = await api(base, admin, 'POST', '/email/campaigns', { name: 'Påstand', subject: 'Melatonin kurerer søvnløshet', listIds: ['list-news'] });
    const blocked = await api(base, admin, 'POST', `/email/campaigns/${claim.data.campaign.id}/send`, {});
    assert.equal(blocked.status, 422, JSON.stringify(blocked.data));
    assert.equal(blocked.data.code, 'regulated');
    assert.ok(blocked.data.terms?.length > 0);
  }, ALLOWED);
});

test('a schedule time without a zone is Oslo time, and the repeated hour is the first one', async () => {
  await withEmailSite(async ({ base, admin }) => {
    await identify(base, admin);
    const cases = [
      ['2027-01-15T09:00', '2027-01-15T08:00:00.000Z'],
      ['2027-06-15T09:00', '2027-06-15T07:00:00.000Z'],
      ['2027-10-31T02:30', '2027-10-31T00:30:00.000Z'],
      ['2027-01-15T09:00:00+01:00', '2027-01-15T08:00:00.000Z'],
    ];
    for (const [at, expected] of cases) {
      const made = await api(base, admin, 'POST', '/email/campaigns', { name: `Tid ${at}`, subject: 'Tid', listIds: ['list-news'] });
      const res = await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, { at });
      assert.equal(res.status, 200, JSON.stringify(res.data));
      assert.equal(res.data.scheduledAt, expected);
      assert.equal((await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/cancel`, {})).status, 200);
    }
  }, ALLOWED);
});

test('a campaign whose html is only <p>Hei</p> is refused in engine mode', async () => {
  await withEmailSite(async ({ base, admin, dataPath }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Kort', subject: 'Kort', html: '<p>Hei</p>', listIds: ['list-news'] });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const refused = await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, {});
    assert.equal(refused.status, 422, JSON.stringify(refused.data));
    assert.equal(refused.data.code, 'quality');
    assert.deepEqual(refused.data.errors.map((e) => e.code), ['text_too_short']);
    assert.equal(readIntents(dataPath).items.length, 0);
  }, ALLOWED);
});

test('local dev mode allows a campaign and writes it only to the outbox', async () => {
  await withEmailSite(async ({ base, admin, cms, email }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const listed = await api(base, admin, 'GET', '/email/campaigns');
    assert.equal(listed.data.allowed, true);
    assert.equal(listed.data.reason, 'local');
    const sent = await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, {});
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    await tick(cms, Date.now() + 1000);
    assert.equal(cms.emailEngine.outbox.list(50).filter((row) => row.kind === 'campaign').length, 4);
    assert.equal(email.sends.filter((row) => row.kind === 'campaign').length, 0);
    const localHtml = outboxHtml(cms, 'campaign');
    assert.match(localHtml, /\{\{\s*unsubscribeUrl\s*\}\}/);
    assert.match(localHtml, /\{\{\s*preferencesUrl\s*\}\}/);
    assert.match(localHtml, /Avsender:/);
    assert.match(localHtml, /Du får denne e-posten/);
  }, { mode: 'local', siteSeed: SEED, seedData: seedLists });
});

test('other mail goes out before a large campaign in the same tick', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Mange', subject: 'Mange', listIds: ['list-many'] });
    const t0 = Date.now();
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${made.data.campaign.id}/send`, {})).status, 200);
    cms.emailEngine.registerRenderer('probe', { render: (row) => ({ payload: { to: { email: row.email }, subject: 'Probe', html: '<p>x <a href="{{unsubscribeUrl}}">x</a></p>', text: 'x {{unsubscribeUrl}}' } }) });
    const data = readIntents(dataPath);
    data.items.push({ id: 'probe_2', kind: 'probe', email: 'probe@example.invalid', status: 'open', pausedReason: '', createdAt: new Date().toISOString(), closedAt: '', closeReason: '', steps: [{ i: 0, dueAt: new Date(t0 + 60_000).toISOString(), result: 'pending', attempts: 0, retryAt: '', sentAt: '', messageId: '', lastError: '' }] });
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify(data));
    await tick(cms, t0 + 5 * 60_000);
    assert.equal(email.sends.filter((row) => row.kind === 'probe').length, 1);
  }, { mode: 'engine', siteSeed: SEED, seedData: seedCount(101), emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('a 429 backs off every open row of the campaign and stops that campaign for the tick', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Kvote', subject: 'Kvote', listIds: ['list-many'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    email.sendStatus = { status: 429, body: { ok: false, code: 'quota' } };
    const t0 = Date.now() + 1000;
    await tick(cms, t0);
    assert.equal(email.sends.filter((row) => row.kind === 'campaign').length, 1);
    const rows = readIntents(dataPath).items.filter((row) => row.campaignId === id);
    assert.equal(rows.length, 8);
    assert.ok(rows.every((row) => row.steps[0].result === 'pending' && Date.parse(row.steps[0].retryAt) === t0 + 15 * 60_000), JSON.stringify(rows.map((row) => row.steps[0].retryAt)));
  }, { mode: 'engine', siteSeed: SEED, seedData: seedCount(8), emailBlockOver: { campaigns: { allowed: true, reason: '' } } });
});

test('a send after a list change closes rows that are no longer in the audience', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    const stored = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    stored.items.find((row) => row.id === id).status = 'draft';
    writeFileSync(FILE(dataPath), JSON.stringify(stored));
    assert.equal((await api(base, admin, 'PUT', `/email/campaigns/${id}`, { listIds: ['list-sample'] })).status, 200);
    const again = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(again.status, 200, JSON.stringify(again.data));
    await tick(cms, Date.now() + 1000);
    assert.deepEqual(campaignSends(email).map((row) => row.to.email).sort(), ['b1@example.invalid', 'b2@example.invalid', 'b3@example.invalid', 'b4@example.invalid', 'b5@example.invalid', 'b6@example.invalid']);
  }, ALLOWED);
});

test('erasing an address that is only in the campaign text does not stop the send', async () => {
  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Med kontakt', subject: 'Nyhet', preheader: 'Skriv til kontakt@example.invalid', listIds: ['list-news'] });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const id = made.data.campaign.id;
    const due = Date.now() + 60 * 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    await cms.emailEngine.eraseEmail('kontakt@example.invalid');
    const after = await api(base, admin, 'GET', `/email/campaigns/${id}`);
    assert.equal(after.status, 200, JSON.stringify(after.data));
    assert.equal(JSON.stringify(after.data.campaign).includes('kontakt@example.invalid'), false);
    await tick(cms, due + 1000);
    assert.equal(campaignSends(email).length, 4);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'sent');
  }, ALLOWED);
});

async function setCampaignsFeature(base, admin, on) {
  const features = await api(base, admin, 'GET', '/features');
  const res = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'email.campaigns': on } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
}

test('allowance is local only while CMS_LOCAL_OPEN is set', () => {
  const previous = process.env.CMS_LOCAL_OPEN;
  const dir = mkdtempSync(path.join(tmpdir(), 'asoldi-campaign-allow-'));
  try {
    const engine = {
      mode: () => ({ mode: 'local', reason: 'not_linked' }),
      status: () => ({ emailConfig: null }),
      registerRenderer() {},
      lease: { unfenced: (fn) => fn() },
    };
    delete process.env.CMS_LOCAL_OPEN;
    const campaigns = createEmailCampaigns({ dataPath: dir, engine, emailState: { active: () => true } });
    assert.deepEqual(campaigns.allowance(), { allowed: false, reason: '' });
    process.env.CMS_LOCAL_OPEN = '1';
    assert.deepEqual(campaigns.allowance(), { allowed: true, reason: 'local' });
    process.env.CMS_LOCAL_OPEN = '0';
    assert.deepEqual(campaigns.allowance(), { allowed: false, reason: '' });
  }
  finally {
    if (previous === undefined) delete process.env.CMS_LOCAL_OPEN;
    else process.env.CMS_LOCAL_OPEN = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a per-recipient 429 holds only that recipient', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    const later = new Date(Date.now() + 2 * DAY).toISOString();
    email.sendStatus = (body) => (body?.to?.email === 'a1@example.invalid'
      ? { status: 429, body: { ok: false, code: 'recipient_rate', retryAt: later } }
      : null);
    await tick(cms, Date.now() + 1000);
    const rows = readIntents(dataPath).items.filter((row) => row.campaignId === id);
    const held = rows.find((row) => row.email === 'a1@example.invalid');
    assert.equal(held.steps[0].result, 'pending');
    assert.equal(Date.parse(held.steps[0].retryAt), Date.parse(later));
    assert.equal(held.steps[0].lastError, 'recipient_rate');
    assert.deepEqual((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.paused, { count: 1, reason: 'waiting_hub' });
    const sent = rows.filter((row) => row.steps[0].result === 'sent').map((row) => row.email).sort();
    assert.deepEqual(sent, ['a2@example.invalid', 'a3@example.invalid', 'åse@example.invalid'].sort());
    assert.ok(rows.filter((row) => row.email !== 'a1@example.invalid').every((row) => !row.steps[0].retryAt));
  }, ALLOWED);
});

test('a damaged intent file does not mark a scheduled campaign as sent', async () => {
  await withEmailSite(async ({ base, admin, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60 * 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    const file = emailIntentsPath(dataPath);
    const good = readFileSync(file, 'utf8');
    writeFileSync(file, good.slice(0, Math.floor(good.length / 2)));
    await tick(cms, Date.now() + 1000);
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(row.status, 'scheduled', JSON.stringify(row));
  }, ALLOWED);
});

test('a retried schedule moves the open rows to the new time, sooner or later', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Senere', subject: 'Senere', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    const stored = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    stored.items.find((row) => row.id === id).status = 'draft';
    writeFileSync(FILE(dataPath), JSON.stringify(stored));
    const intents = JSON.parse(readFileSync(emailIntentsPath(dataPath), 'utf8'));
    for (const row of intents.items) {
      if (row.campaignId === id)
        row.steps[0].retryAt = new Date(Date.now() + 3 * DAY).toISOString();
    }
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify(intents));
    const tomorrow = new Date(Date.now() + DAY).toISOString();
    const later = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: tomorrow });
    assert.equal(later.status, 200, JSON.stringify(later.data));
    assert.equal(later.data.status, 'scheduled');
    await tick(cms, Date.now() + 1000);
    assert.equal(campaignSends(email).length, 0);
    const kept = readIntents(dataPath).items.filter((row) => row.campaignId === id);
    assert.ok(kept.every((row) => row.steps[0].dueAt === tomorrow && row.steps[0].retryAt === ''), JSON.stringify(kept.map((row) => row.steps[0])));
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/cancel`, {})).status, 200);

    const early = await api(base, admin, 'POST', '/email/campaigns', { name: 'Tidligere', subject: 'Tidligere', listIds: ['list-news'] });
    const earlyId = early.data.campaign.id;
    const future = new Date(Date.now() + 2 * DAY).toISOString();
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${earlyId}/send`, { at: future })).status, 200);
    const again = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    again.items.find((row) => row.id === earlyId).status = 'draft';
    writeFileSync(FILE(dataPath), JSON.stringify(again));
    const queued = JSON.parse(readFileSync(emailIntentsPath(dataPath), 'utf8'));
    for (const row of queued.items) {
      if (row.campaignId === earlyId && row.status !== 'stopped')
        row.steps[0].retryAt = new Date(Date.now() + 3 * DAY).toISOString();
    }
    writeFileSync(emailIntentsPath(dataPath), JSON.stringify(queued));
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${earlyId}/send`, {})).status, 200);
    await tick(cms, Date.now() + 2000);
    assert.equal(campaignSends(email).length, 4);
    const moved = readIntents(dataPath).items.filter((row) => row.campaignId === earlyId);
    assert.ok(moved.every((row) => Date.parse(row.steps[0].dueAt) < Date.parse(future) && !row.steps[0].retryAt));
  }, ALLOWED);
});

test('erasure and export find an address after a newline or a tab', async () => {
  await withEmailSite(async ({ base, admin, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nyhet', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const stored = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    const row = stored.items.find((item) => item.id === id);
    row.name = 'Til\nkari.vinner@example.invalid';
    row.subject = 'Hei\tkari.vinner@example.invalid';
    row.preheader = '\nkari.vinner@example.invalid';
    row.html = '<p>Takk til\nkari.vinner@example.invalid</p>';
    row.text = 'Skriv:\tkari.vinner@example.invalid';
    writeFileSync(FILE(dataPath), JSON.stringify(stored));
    const before = cms.emailEngine.exportEmail('kari.vinner@example.invalid');
    assert.equal((before.campaigns || []).some((item) => item.id === id), true);
    await cms.emailEngine.eraseEmail('KARI.vinner@example.invalid');
    const raw = readFileSync(FILE(dataPath), 'utf8');
    assert.equal(raw.toLowerCase().includes('kari.vinner@example.invalid'), false);
  }, ALLOWED);
});

test('a text field on the request is not stored or returned', async () => {
  await withEmailSite(async ({ base, admin, dataPath }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nyhet', listIds: ['list-news'], text: 'Bare denne teksten ola@example.invalid' });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal('text' in made.data.campaign, false);
    assert.equal('reason' in made.data.campaign, false);
    assert.deepEqual(made.data.campaign.failReasons, []);
    assert.equal(made.data.campaign.paused, null);
    const raw = readFileSync(FILE(dataPath), 'utf8');
    assert.equal(raw.toLowerCase().includes('ola@example.invalid'), false);
    assert.equal(raw.includes('"text"'), false);
  }, ALLOWED);
});

test('a zoned time with an impossible date is refused', async () => {
  await withEmailSite(async ({ base, admin }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Tid', subject: 'Tid', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const bad = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: '2027-02-30T09:00:00Z' });
    assert.equal(bad.status, 400, JSON.stringify(bad.data));
    assert.equal(bad.data.code, 'bad_time');
    const offset = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: '2027-02-30T09:00:00+01:00' });
    assert.equal(offset.status, 400);
    const notLeap = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: '2027-02-29T09:00:00Z' });
    assert.equal(notLeap.status, 400, JSON.stringify(notLeap.data));
    const real = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: '2027-02-28T09:00:00Z' });
    assert.equal(real.status, 200, JSON.stringify(real.data));
    assert.equal(real.data.scheduledAt, '2027-02-28T09:00:00.000Z');
  }, ALLOWED);
});

test('a held campaign says why, and one that cannot be built does not stay scheduled', async () => {
  await withEmailSite(async ({ base, admin, hub, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60 * 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    hub.siteConfig.email = emailBlock({ campaigns: { allowed: false, reason: 'not_entitled' } });
    await tick(cms, due + 1000);
    const held = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.deepEqual(held.paused, { count: 4, reason: 'not_allowed' });
    assert.equal(campaignSends(email).length, 0);
  }, ALLOWED);

  await withEmailSite(async ({ base, admin, hub, email, cms }) => {
    await identify(base, admin);
    const html = `<!doctype html><html><body><p>Hei {{firstName}}. ${'Dette er en lang nok tekst i kampanjen fra butikken vår. '.repeat(5)}</p><img src="https://img.example.invalid/x.png" alt="Bilde"><p><a href="{{unsubscribeUrl}}">Meld deg av</a></p><p>{{senderLegalName}} {{senderOrgNumber}} {{senderAddress}}</p></body></html>`;
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Bilde', subject: 'Bilde', listIds: ['list-news'], html });
    const id = made.data.campaign.id;
    const due = Date.now() + 60 * 60_000;
    const sent = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    hub.siteConfig.email = emailBlock({ campaigns: { allowed: true, reason: '' }, imageHosts: ['cdn.example.invalid'] });
    await tick(cms, due + 1000);
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(row.status, 'sending', JSON.stringify(row));
    assert.deepEqual(row.paused, { count: 4, reason: 'render_failed' });
    assert.equal(campaignSends(email).length, 0);
  }, ALLOWED);
});

test('cancel stops a campaign while the feature is off, and the other routes stay hidden', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    await setCampaignsFeature(base, admin, false);
    assert.equal((await api(base, admin, 'GET', '/email/campaigns')).status, 404);
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/copy`, {})).status, 404);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).status, 404);
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 404);
    const cancelled = await api(base, admin, 'POST', `/email/campaigns/${id}/cancel`, {});
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
    const rows = readIntents(dataPath).items.filter((row) => row.campaignId === id);
    assert.ok(rows.every((row) => row.status === 'stopped' && row.closeReason === 'cancelled'), JSON.stringify(rows.map((row) => [row.status, row.closeReason])));
    await setCampaignsFeature(base, admin, true);
    await tick(cms, Date.now() + 1000);
    assert.equal(campaignSends(email).length, 0);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'cancelled');
    const staff = await employee(base, admin);
    assert.equal((await api(base, staff, 'GET', '/email/campaigns')).status, 403);
    assert.equal((await api(base, staff, 'GET', `/email/campaigns/${id}`)).status, 403);
  }, ALLOWED);
});

test('a campaign held because the feature was off is not sent more than a day late', async () => {
  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const soon = await api(base, admin, 'POST', '/email/campaigns', { name: 'Snart', subject: 'Snart', listIds: ['list-news'] });
    const due = Date.now() + 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${soon.data.campaign.id}/send`, { at: new Date(due).toISOString() })).status, 200);
    await setCampaignsFeature(base, admin, false);
    await tick(cms, due + 1000);
    assert.equal(campaignSends(email).length, 0);
    await setCampaignsFeature(base, admin, true);
    await tick(cms, due + 60 * 60_000);
    assert.equal(campaignSends(email).length, 4);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${soon.data.campaign.id}`)).data.campaign.status, 'sent');

    const late = await api(base, admin, 'POST', '/email/campaigns', { name: 'For sent', subject: 'For sent', listIds: ['list-news'] });
    const due2 = Date.now() + 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${late.data.campaign.id}/send`, { at: new Date(due2).toISOString() })).status, 200);
    await setCampaignsFeature(base, admin, false);
    await tick(cms, due2 + 1000);
    await setCampaignsFeature(base, admin, true);
    const waiting = (await api(base, admin, 'GET', `/email/campaigns/${late.data.campaign.id}`)).data.campaign;
    assert.deepEqual(waiting.paused, { count: 4, reason: 'feature_off' });
    await tick(cms, due2 + DAY + 60_000);
    assert.equal(campaignSends(email).length, 4, 'a day late is not delivered');
    const row = (await api(base, admin, 'GET', `/email/campaigns/${late.data.campaign.id}`)).data.campaign;
    assert.equal(row.status, 'expired', JSON.stringify(row));
    assert.deepEqual(row.failReasons, []);
    const again = await api(base, admin, 'POST', `/email/campaigns/${late.data.campaign.id}/send`, { at: new Date(Date.now() + 2 * DAY).toISOString() });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.status, 'scheduled');
  }, ALLOWED);
});

test('retime opens a paused row and clears its reason, even when the due time already matches', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'asoldi-retime-'));
  try {
    const dueMs = Date.now() + 60_000;
    const due = new Date(dueMs).toISOString();
    const row = campaignIntentRow({ id: 'c_1', email: 'a1@example.invalid', campaignId: 'cmp_1', dueAt: dueMs, now: Date.now() });
    row.status = 'paused';
    row.pausedReason = 'not_started';
    row.steps[0].retryAt = new Date(dueMs + DAY).toISOString();
    appendIntentRows(dir, [row]);
    assert.equal(retimeOpenCampaignRows(dir, 'cmp_1', dueMs), 1);
    const stored = readIntents(dir).items[0];
    assert.equal(stored.status, 'open');
    assert.equal(stored.pausedReason, '');
    assert.equal(stored.steps[0].dueAt, due);
    assert.equal(stored.steps[0].retryAt, '');
    assert.equal(retimeOpenCampaignRows(dir, 'cmp_1', dueMs), 0);
  }
  finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a freshly rescheduled campaign is not still reported as held', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    const stored = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    stored.items.find((row) => row.id === id).status = 'draft';
    writeFileSync(FILE(dataPath), JSON.stringify(stored));
    await tick(cms, Date.now() + 1000);
    assert.ok(readIntents(dataPath).items.filter((row) => row.campaignId === id).every((row) => row.pausedReason === 'not_started'));
    const tomorrow = new Date(Date.now() + DAY).toISOString();
    const again = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: tomorrow });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(row.status, 'scheduled');
    assert.equal(row.paused, null, JSON.stringify(row.paused));
    assert.equal(campaignSends(email).length, 0);
  }, ALLOWED);
});

test('a sent or failed campaign is kept, send answers not_draft, and copy starts a new draft', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', preheader: 'Kort', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).status, 200);
    email.sendStatus = { status: 422, body: { ok: false, code: 'link_not_allowed' } };
    await tick(cms, Date.now() + 1000);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'failed');
    const resend = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(resend.status, 409);
    assert.equal(resend.data.code, 'not_draft');
    const del = await api(base, admin, 'DELETE', `/email/campaigns/${id}`);
    assert.equal(del.status, 409);
    assert.equal(del.data.code, 'not_draft');
    const stored = JSON.parse(readFileSync(FILE(dataPath), 'utf8'));
    stored.items.find((row) => row.id === id).html = '<p>Tilbud {{unsubscribeUrl}}</p>';
    writeFileSync(FILE(dataPath), JSON.stringify(stored));
    const copied = await api(base, admin, 'POST', `/email/campaigns/${id}/copy`, {});
    assert.equal(copied.status, 201, JSON.stringify(copied.data));
    assert.equal(copied.data.campaign.name, 'Nyhet (kopi)');
    assert.equal(copied.data.campaign.subject, 'Nytt fra butikken');
    assert.equal(copied.data.campaign.preheader, 'Kort');
    assert.equal(copied.data.campaign.html, '<p>Tilbud {{unsubscribeUrl}}</p>');
    assert.deepEqual(copied.data.campaign.listIds, ['list-news']);
    assert.equal(copied.data.campaign.status, 'draft');
    assert.notEqual(copied.data.campaign.id, id);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'failed');
    const staff = await employee(base, admin);
    assert.equal((await api(base, staff, 'POST', `/email/campaigns/${id}/copy`, {})).status, 403);

    email.sendStatus = null;
    const next = await api(base, admin, 'POST', '/email/campaigns', { name: 'Neste', subject: 'Neste', listIds: ['list-news'] });
    const nextId = next.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${nextId}/send`, {})).status, 200);
    await tick(cms, Date.now() + 2000);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${nextId}`)).data.campaign.status, 'sent');
    const again = await api(base, admin, 'POST', `/email/campaigns/${nextId}/send`, {});
    assert.equal(again.status, 409);
    assert.equal(again.data.code, 'not_draft');
    assert.equal((await api(base, admin, 'DELETE', `/email/campaigns/${nextId}`)).status, 409);
  }, ALLOWED);
});

test('a scheduled campaign held past a day expires for every row, and an opt-out does not turn that into a failure', async () => {
  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Mange', subject: 'Mange', listIds: ['list-many'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60_000;
    const queued = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() });
    assert.equal(queued.status, 200, JSON.stringify(queued.data));
    assert.equal(queued.data.count, 101);
    await setCampaignsFeature(base, admin, false);
    await tick(cms, due + 1000);
    await setCampaignsFeature(base, admin, true);
    for (let i = 0; i < 3; i += 1)
      await tick(cms, due + DAY + 60_000 + i * 60_000);
    assert.equal(campaignSends(email).length, 0);
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'expired');
  }, { ...ALLOWED, seedData: seedCount(101) });

  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'For sent', subject: 'For sent', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    await setCampaignsFeature(base, admin, false);
    await tick(cms, due + 1000);
    const at = new Date().toISOString();
    email.suppressions.push({ email: 'åse@example.invalid', scope: 'marketing', source: 'unsubscribe', at, updatedAt: at });
    await setCampaignsFeature(base, admin, true);
    await tick(cms, due + DAY + 60_000);
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(campaignSends(email).length, 0);
    assert.equal(row.status, 'expired', JSON.stringify(row));
    assert.equal((await api(base, admin, 'DELETE', `/email/campaigns/${id}`)).status, 409);
    const again = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(Date.now() + 2 * DAY).toISOString() });
    assert.equal(again.status, 200, JSON.stringify(again.data));
  }, ALLOWED);
});

test('sending a cancelled campaign answers not_draft', async () => {
  await withEmailSite(async ({ base, admin }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Senere', subject: 'Senere', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const later = new Date(Date.now() + 60 * 60_000).toISOString();
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: later })).status, 200);
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/cancel`, {})).status, 200);
    const resend = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(resend.status, 409);
    assert.equal(resend.data.code, 'not_draft');
  }, ALLOWED);
});

test('a write does not replace an unreadable campaigns file', async () => {
  await withEmailSite(async ({ base, admin, dataPath }) => {
    await identify(base, admin);
    assert.equal((await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nyhet', listIds: ['list-news'] })).status, 201);
    const broken = '{';
    writeFileSync(FILE(dataPath), broken);
    const again = await api(base, admin, 'POST', '/email/campaigns', { name: 'Neste', subject: 'Neste', listIds: ['list-news'] });
    assert.equal(again.status, 500, JSON.stringify(again.data));
    assert.equal(again.data.code, 'campaigns_unreadable');
    assert.equal(readFileSync(FILE(dataPath), 'utf8'), broken);
  }, ALLOWED);
});

test('250 recipients with 100 sent are not mailed after the feature was off for 3 days', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Mange', subject: 'Mange', listIds: ['list-many'] });
    const id = made.data.campaign.id;
    const queued = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(queued.status, 200, JSON.stringify(queued.data));
    assert.equal(queued.data.count, 250);
    const t0 = Date.now();
    await tick(cms, t0 + 1000);
    assert.equal(campaignSends(email).length, 100);
    await setCampaignsFeature(base, admin, false);
    await tick(cms, t0 + 2000);
    await setCampaignsFeature(base, admin, true);
    await tick(cms, t0 + 3 * DAY);
    assert.equal(campaignSends(email).length, 100, 'mails went out 3 days late');
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(row.status, 'sent', JSON.stringify(row));
    assert.equal(row.sentCount, 100);
    assert.equal(row.expiredCount, 150);
    assert.equal(row.skippedCount, 0);
    const open = readIntents(dataPath).items.filter((item) => item.campaignId === id && ['open', 'paused', 'in_sequence', 'abandoned'].includes(item.status));
    assert.equal(open.length, 0, 'open rows were left for a later tick');
    await tick(cms, t0 + 3 * DAY + 5 * 60_000);
    assert.equal(campaignSends(email).length, 100);
  }, { ...ALLOWED, seedData: seedCount(250) });
});

test('a send the hub disallows for 3 days does not go out when campaigns are allowed again', async () => {
  await withEmailSite(async ({ base, admin, email, hub, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Mange', subject: 'Mange', listIds: ['list-many'] });
    const id = made.data.campaign.id;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {})).data.count, 101);
    const t0 = Date.now();
    await tick(cms, t0 + 1000);
    assert.equal(campaignSends(email).length, 100);
    hub.siteConfig.email = emailBlock({ campaigns: { allowed: false, reason: 'not_entitled' } });
    await tick(cms, t0 + 5 * 60_000);
    assert.equal(campaignSends(email).length, 100);
    const held = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(held.status, 'sending');
    assert.equal(held.paused?.reason, 'not_allowed');
    hub.siteConfig.email = emailBlock({ campaigns: { allowed: true, reason: '' } });
    await tick(cms, t0 + 3 * DAY);
    assert.equal(campaignSends(email).length, 100, 'the held recipient was mailed 3 days late');
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(row.status, 'sent', JSON.stringify(row));
    assert.equal(row.sentCount, 100);
    assert.equal(row.expiredCount, 1);
  }, { ...ALLOWED, seedData: seedCount(101) });
});

test('a scheduled campaign that meets a hub 503 is not sent two days later', async () => {
  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Planlagt', subject: 'Planlagt', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60_000;
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    email.sendStatus = { status: 503, body: { ok: false } };
    await tick(cms, due + 1000);
    assert.equal(campaignSends(email).length, 1, 'the 503 was not the send attempt');
    email.sendStatus = null;
    await tick(cms, due + 2 * DAY);
    assert.equal(campaignSends(email).length, 1, 'mails went out 2 days after the hub came back');
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(row.status, 'expired', JSON.stringify(row));
    assert.equal(row.sentCount, 0);
    assert.equal(row.expiredCount, 4);
    assert.equal(row.skippedCount, 0);
  }, ALLOWED);
});

test('a hub 429 with a retry three days out still sends at that time', async () => {
  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Kvote', subject: 'Kvote', listIds: ['list-news'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60_000;
    const retryAt = new Date(due + 3 * DAY).toISOString();
    assert.equal((await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() })).status, 200);
    email.sendStatus = { status: 429, body: { ok: false, code: 'quota', retryAt } };
    await tick(cms, due + 1000);
    assert.equal(campaignSends(email).length, 1);
    email.sendStatus = null;
    await tick(cms, Date.parse(retryAt) + 1000);
    assert.equal(campaignSends(email).length, 5, 'the hub retry was dropped');
    const row = (await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign;
    assert.equal(row.status, 'sent', JSON.stringify(row));
    assert.equal(row.sentCount, 4);
    assert.equal(row.expiredCount, 0);
  }, ALLOWED);
});

test('a campaign that starts within the day still sends the rest after the original due time', async () => {
  await withEmailSite(async ({ base, admin, email, dataPath, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Mange', subject: 'Mange', listIds: ['list-many'] });
    const id = made.data.campaign.id;
    const due = Date.now() + 60_000;
    const queued = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, { at: new Date(due).toISOString() });
    assert.equal(queued.status, 200, JSON.stringify(queued.data));
    assert.equal(queued.data.count, 101);
    const started = due + 20 * 60 * 60_000;
    await tick(cms, started);
    assert.equal(campaignSends(email).length, 100);
    const stored = JSON.parse(readFileSync(FILE(dataPath), 'utf8')).items.find((row) => row.id === id);
    assert.equal(stored.startedAt, new Date(started).toISOString());
    await tick(cms, due + 30 * 60 * 60_000);
    assert.equal(campaignSends(email).length, 101, 'the tail was expired from the original due time');
    assert.equal((await api(base, admin, 'GET', `/email/campaigns/${id}`)).data.campaign.status, 'sent');
  }, { ...ALLOWED, seedData: seedCount(101) });
});

test('the campaign scheduler sends nothing while campaigns are off, and one mail when they are on', async () => {
  await withEmailSite(async ({ base, admin, email, cms }) => {
    await identify(base, admin);
    const made = await api(base, admin, 'POST', '/email/campaigns', { name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'] });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const id = made.data.campaign.id;
    const queued = await api(base, admin, 'POST', `/email/campaigns/${id}/send`, {});
    assert.equal(queued.status, 200, JSON.stringify(queued.data));
    assert.equal(queued.data.count, 1);
    await setCampaignsFeature(base, admin, false);
    // email.tick on the scheduler runs this same tick, which checks email.campaigns before it sends.
    const held = await tick(cms, Date.now() + 1000);
    assert.equal(held.sent, 0);
    assert.equal(campaignSends(email).length, 0);
    await setCampaignsFeature(base, admin, true);
    const sent = await tick(cms, Date.now() + 2000);
    assert.equal(sent.sent, 1);
    assert.equal(campaignSends(email).length, 1);
  }, { ...ALLOWED, seedData: oneRecipient });
});
