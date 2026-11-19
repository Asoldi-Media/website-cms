// The retention job ships in report mode: it counts what each store would remove and reports it (also in the
// heartbeat), removing nothing. A site switched to delete mode (privacy.retention.mode through the settings spec)
// gets one backup set before its first deletion, then exactly the expired rows go, with an audit row per store that
// holds hashes of the addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SEED, withEmailSite } from './_email-site.js';
import { listBackups } from '../server/backup.js';
import { createPrivacyRegistry, emailTombstone, privacyAuditPath, privacyRetentionPath } from '../server/privacy/registry.js';
import { readPrivacySettings } from '../server/privacy/settings.js';

const DAY = 24 * 60 * 60_000;
const NOW = Date.now();
const at = (days) => new Date(NOW - days * DAY).toISOString();

function granted(days, grade = 'form-label') {
  return { status: 'granted', at: at(days), source: grade, text: 'Ja takk', textHash: 'sha256:abc' };
}

const LEADS = [
  { id: 'lead-old', listId: 'list-news', email: 'gammel@example.test', createdAt: at(800), signupAt: at(800), updatedAt: at(731) },
  { id: 'lead-new', listId: 'list-news', email: 'fersk@example.test', createdAt: at(729), signupAt: at(729), updatedAt: at(729) },
  { id: 'lead-live', listId: 'list-news', email: 'abonnent@example.test', createdAt: at(900), signupAt: at(900), updatedAt: at(800) },
  // The newsletter leads of the two unconfirmed sign-ups below: the 31-day one goes with its contact, the 29-day one stays.
  { id: 'lead-glemt', listId: 'list-news', email: 'glemt@example.test', createdAt: at(40), signupAt: at(40), updatedAt: at(31) },
  { id: 'lead-nylig', listId: 'list-news', email: 'nylig@example.test', createdAt: at(29), signupAt: at(29), updatedAt: at(29) },
];
const SUBMISSIONS = [
  { id: 'sub-old', formId: 'frm_contact', email: 'skjema-gammel@example.test', message: 'Hei', createdAt: at(731) },
  { id: 'sub-new', formId: 'frm_contact', email: 'skjema-ny@example.test', message: 'Hei', createdAt: at(729) },
];
const CUSTOMERS = [
  // Never confirmed: 31 days after the last confirmation mail goes, 29 days stays.
  { id: 'cus_glemt', email: 'glemt@example.test', orderIds: [], consent: { marketing: granted(40) }, emailState: { evidence: { grade: 'form-label', at: at(40) }, doubleOptIn: { required: true, sends: 1, sentAt: at(31), confirmedAt: '' } }, createdAt: at(40), updatedAt: at(31) },
  { id: 'cus_nylig', email: 'nylig@example.test', orderIds: [], consent: { marketing: granted(29) }, emailState: { evidence: { grade: 'form-label', at: at(29) }, doubleOptIn: { required: true, sends: 1, sentAt: at(29), confirmedAt: '' } }, createdAt: at(29), updatedAt: at(29) },
  // No order, no consent, untouched for over two years: goes.
  { id: 'cus_inaktiv', email: 'inaktiv@example.test', orderIds: [], consent: { marketing: null }, createdAt: at(800), updatedAt: at(760) },
  // A buyer whose order is kept, a live subscriber and an opt-out stay, however old.
  { id: 'cus_kunde', email: 'kunde@example.test', orderIds: ['w1'], lastOrderAt: at(900), consent: { marketing: null }, createdAt: at(900), updatedAt: at(900) },
  { id: 'cus_abonnent', email: 'abonnent@example.test', orderIds: [], consent: { marketing: granted(900) }, emailState: { evidence: { grade: 'form-label', at: at(900) }, doubleOptIn: { required: true, confirmedAt: at(899) } }, createdAt: at(900), updatedAt: at(800) },
  { id: 'cus_avmeldt', email: 'avmeldt@example.test', orderIds: [], consent: { marketing: null }, emailState: { suppression: { scope: 'marketing', source: 'unsubscribe-link', at: at(800) } }, createdAt: at(900), updatedAt: at(800) },
];
const ORDERS = [{ id: 'w1', number: '1001', lines: [], totalMinor: 10000, customerEmail: 'kunde@example.test', paymentStatus: 'paid', status: 'new', createdAt: at(900), purchasedAt: at(900) }];
const INTENTS = [
  { id: 'int_a91', kind: 'cart-recovery', email: 'steg-gammel@example.test', status: 'done', closeReason: 'sent', createdAt: at(95), closedAt: at(91), steps: [] },
  { id: 'int_a89', kind: 'cart-recovery', email: 'steg-ny@example.test', status: 'done', closeReason: 'sent', createdAt: at(95), closedAt: at(89), steps: [] },
  { id: 'int_h31', kind: 'follow-up', email: '', emailHash: 'hmac:0123456789abcdef0123456789abcdef', status: 'stopped', closeReason: 'no_consent', createdAt: at(31), closedAt: at(31), steps: [] },
  { id: 'int_n31', kind: 'cart-recovery', email: '', emailHash: '', status: 'stopped', closeReason: 'replaced', createdAt: at(40), closedAt: at(31), steps: [] },
  { id: 'int_n29', kind: 'cart-recovery', email: '', emailHash: '', status: 'stopped', closeReason: 'replaced', createdAt: at(40), closedAt: at(29), steps: [] },
  { id: 'int_h29', kind: 'follow-up', email: '', emailHash: 'hmac:fedcba9876543210fedcba9876543210', status: 'stopped', closeReason: 'no_consent', createdAt: at(29), closedAt: at(29), steps: [] },
];
const CHECKOUTS = [
  { ref: 'chk_old', status: 'paid', createdAt: at(91), email: 'kasse-gammel@example.test' },
  { ref: 'chk_new', status: 'paid', createdAt: at(10), email: 'kasse-ny@example.test' },
];
const ACCESS = [
  { at: at(401), via: 'api', actor: '', keyId: 'key_1', count: 1, customerIds: ['cus_kunde'], emailHashes: [emailTombstone('kunde@example.test')], ipHash: '' },
  { at: at(1), via: 'api', actor: '', keyId: 'key_1', count: 1, customerIds: ['cus_kunde'], emailHashes: [emailTombstone('kunde@example.test')], ipHash: '' },
];

const FILES = ['cms/leads.json', 'cms/submissions.json', 'cms/shop/customers.json', 'cms/email/intents.json', 'cms/checkouts.json', 'cms/private/state/customer-access.jsonl'];

function seedData(dataPath) {
  const write = (rel, text) => {
    mkdirSync(path.dirname(path.join(dataPath, rel)), { recursive: true });
    writeFileSync(path.join(dataPath, rel), text);
  };
  write('cms/leads.json', JSON.stringify(LEADS));
  write('cms/submissions.json', JSON.stringify(SUBMISSIONS));
  write('cms/shop/customers.json', JSON.stringify(CUSTOMERS));
  write('cms/orders.json', JSON.stringify(ORDERS));
  write('cms/email/intents.json', JSON.stringify({ version: 1, items: INTENTS }));
  write('cms/checkouts.json', JSON.stringify(CHECKOUTS));
  write('cms/private/state/customer-access.jsonl', ACCESS.map((row) => `${JSON.stringify(row)}\n`).join(''));
}

const read = (dataPath) => FILES.map((rel) => (existsSync(path.join(dataPath, rel)) ? readFileSync(path.join(dataPath, rel), 'utf8') : null));
const ids = (dataPath, rel, key = 'id') => {
  const raw = JSON.parse(readFileSync(path.join(dataPath, rel), 'utf8'));
  return (Array.isArray(raw) ? raw : raw.items).map((row) => row[key]).sort();
};
const retentionBackups = (dataPath) => listBackups(dataPath).filter((set) => set.label === 'before-retention');

const EXPECTED = { leads: 2, submissions: 1, customers: 2, email: 3, checkouts: 1, 'customer-access': 1, 'test-archive': 0 };

test('report mode (the default): exact counts per store, nothing removed, no backup, the counts in the heartbeat', async () => {
  await withEmailSite(async ({ cms, dataPath, hub }) => {
    assert.equal(readPrivacySettings(dataPath).retention.mode, 'report');
    const before = read(dataPath);
    const report = await cms.privacy.applyRetention(NOW);
    assert.equal(report.mode, 'report');
    for (const [id, n] of Object.entries(EXPECTED)) assert.equal(report.stores[id].candidates, n, id);
    for (const row of Object.values(report.stores)) assert.equal(row.removed, 0);
    assert.equal(report.totals.removed, 0);
    assert.deepEqual(read(dataPath), before, 'every data file is unchanged');
    assert.equal(retentionBackups(dataPath).length, 0);
    assert.equal(report.firstDeletion, null);
    assert.deepEqual(JSON.parse(readFileSync(privacyRetentionPath(dataPath), 'utf8')).totals, report.totals);
    await cms.sendHeartbeat();
    const beat = hub.heartbeats.at(-1);
    assert.equal(beat.privacyRetention.mode, 'report');
    assert.equal(beat.privacyRetention.candidates.customers, 2);
    assert.equal(JSON.stringify(beat.privacyRetention).includes('@'), false, 'no address in the heartbeat');
  }, { mode: 'local', siteSeed: SEED, seedData });
});

test('delete mode: a backup set first, then exactly the expired rows go, with audit rows that hold hashes only', async () => {
  await withEmailSite(async ({ cms, dataPath }) => {
    const applied = cms.settingsSpec.applySpec({ rev: 7, sections: { privacy: { retention: { mode: 'delete' } } } }, { source: 'hub' });
    assert.deepEqual(applied.applied, ['privacy']);
    assert.equal(readPrivacySettings(dataPath).retention.mode, 'delete');
    const report = await cms.privacy.applyRetention(NOW);
    assert.equal(report.mode, 'delete');
    for (const [id, n] of Object.entries(EXPECTED)) assert.deepEqual([id, report.stores[id].candidates, report.stores[id].removed], [id, n, n]);
    const sets = retentionBackups(dataPath);
    assert.equal(sets.length, 1, 'one backup before the first deletion');
    assert.equal(report.firstDeletion.backupId, sets[0].id);
    assert.ok(JSON.parse(readFileSync(path.join(sets[0].dir, 'leads.json'), 'utf8')).some((l) => l.id === 'lead-old'), 'the backup holds the rows from before');

    for (const rel of ['cms/email/intents.json', 'cms/private/state/customer-access.jsonl'])
      assert.ok(existsSync(path.join(sets[0].dir, 'extra', rel)), `the backup also holds ${rel}`);
    assert.ok(JSON.parse(readFileSync(path.join(sets[0].dir, 'extra', 'cms/email/intents.json'), 'utf8')).items.some((r) => r.id === 'int_a91'));
    assert.ok(existsSync(path.join(sets[0].dir, 'pin.json')), 'the set is pinned');
    assert.deepEqual(ids(dataPath, 'cms/leads.json'), ['lead-live', 'lead-new', 'lead-nylig']);
    assert.deepEqual(ids(dataPath, 'cms/submissions.json'), ['sub-new']);
    assert.deepEqual(ids(dataPath, 'cms/shop/customers.json'), ['cus_abonnent', 'cus_avmeldt', 'cus_kunde', 'cus_nylig']);
    assert.deepEqual(ids(dataPath, 'cms/email/intents.json'), ['int_a89', 'int_h29', 'int_n29']);
    assert.deepEqual(ids(dataPath, 'cms/checkouts.json', 'ref'), ['chk_new']);
    assert.equal(readFileSync(path.join(dataPath, 'cms/private/state/customer-access.jsonl'), 'utf8').trim().split('\n').length, 1);

    const audit = readFileSync(privacyAuditPath(dataPath), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.action === 'retention');
    assert.deepEqual(audit.map((r) => r.store).sort(), ['checkouts', 'customer-access', 'customers', 'email', 'leads', 'submissions']);
    const customersRow = audit.find((r) => r.store === 'customers');
    assert.deepEqual(customersRow.emails.sort(), [emailTombstone('glemt@example.test'), emailTombstone('inaktiv@example.test')].sort());
    assert.equal(customersRow.backupId, sets[0].id);
    assert.equal(readFileSync(privacyAuditPath(dataPath), 'utf8').includes('@'), false, 'no address in the audit log');

    // Nothing is left to remove, and no second backup is made.
    const again = await cms.privacy.applyRetention(NOW);
    assert.equal(again.totals.removed, 0);
    assert.equal(retentionBackups(dataPath).length, 1);
    assert.equal(again.firstDeletion.backupId, sets[0].id);
  }, { mode: 'local', siteSeed: SEED, seedData });
});

test('delete mode with a failing backup removes nothing', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-retention-'));
  try {
    let removed = 0;
    const registry = createPrivacyRegistry({ dataPath, retentionMode: () => 'delete', backup: () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); }, log: { warn() {} } });
    registry.register({ id: 'demo', retention: { days: 1, action: 'delete' }, export: () => null, erase: () => null, retentionCandidates: () => [{ ref: 'a', email: 'a@example.test' }], applyRetention: () => { removed += 1; return { action: 'delete', removed: 1 }; } });
    const report = await registry.applyRetention(NOW);
    assert.equal(report.error, 'backup_failed');
    assert.equal(removed, 0);
    assert.equal(report.stores.demo.removed, 0);
    assert.equal(report.firstDeletion, null);
    assert.equal(existsSync(privacyAuditPath(dataPath)), false, 'no retention audit row');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('the owner sees the mode and the last report', async () => {
  await withEmailSite(async ({ base, cms, admin }) => {
    await cms.privacy.applyRetention(NOW);
    const res = await fetch(`${base}/admin/privacy/retention`, { headers: admin });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 'report');
    assert.equal(body.report.stores.leads.candidates, 2);
  }, { mode: 'local', siteSeed: SEED, seedData });
});

test('a closed step row with neither address nor hash expires after 30 days', async () => {
  const { intentRetentionExpired } = await import('../server/email/jobs.js');
  const row = (days) => ({ status: 'stopped', closeReason: 'replaced', email: '', emailHash: '', closedAt: new Date(NOW - days * DAY).toISOString() });
  assert.equal(intentRetentionExpired(row(31), NOW), true);
  assert.equal(intentRetentionExpired(row(29), NOW), false);
});
