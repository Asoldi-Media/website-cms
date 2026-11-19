// Visit statistics are one JSON-lines file per UTC day. The daily retention job counts day files
// past 26 months and, in report mode, removes nothing. Delete mode removes those files only after
// the before-retention backup has copied them. The cutoff day itself stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SEED, withEmailSite } from './_email-site.js';
import { listBackups } from '../server/backup.js';
import { createAnalyticsEventStore, analyticsCutoffDay, ANALYTICS_KEEP_MONTHS } from '../server/analytics-events.js';
import { createPrivacyRegistry, privacyAuditPath, privacyRetentionPath } from '../server/privacy/registry.js';
import { mentions, registerBuiltInStores } from '../server/privacy/stores.js';

const NOW = Date.parse('2026-11-12T12:00:00Z');
const EXPIRED = ['2023-01-05', '2024-09-11'];
const CUTOFF = '2024-09-12';
const RECENT = '2026-11-01';
const KEPT_DAYS = [CUTOFF, RECENT];
const OTHER_FILES = ['notes.txt', '2020-01-01.jsonl.bak'];
const PAST = new Date('2020-06-01T00:00:00Z');

function row(day, extra = {}) {
  return { type: 'pageview', path: `/${day}`, at: `${day}T12:00:00.000Z`, ...extra };
}

const ROWS = Object.fromEntries([...EXPIRED, ...KEPT_DAYS].map((day) => [day, row(day)]));

function seedData(dataPath) {
  const dir = path.join(dataPath, 'cms', 'analytics-events');
  mkdirSync(dir, { recursive: true });
  const files = {
    ...Object.fromEntries(Object.entries(ROWS).map(([day, event]) => [`${day}.jsonl`, `${JSON.stringify(event)}\n`])),
    'notes.txt': 'not a day file\n',
    '2020-01-01.jsonl.bak': 'kept aside\n',
  };
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(dir, name);
    writeFileSync(full, text);
    utimesSync(full, PAST, PAST);
  }
}

function snapshot(dir) {
  const out = {};
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    out[name] = { text: readFileSync(full), mtimeMs: statSync(full).mtimeMs };
  }
  return out;
}

const eventsDir = (dataPath) => path.join(dataPath, 'cms', 'analytics-events');
const retentionBackups = (dataPath) => listBackups(dataPath).filter((set) => set.label === 'before-retention');

function standIns(dataPath) {
  const none = () => [];
  return {
    store: {
      getAllOrders: none,
      getAllLeads: none,
      getAllSubmissions: none,
      deleteLead: () => ({ ok: true }),
      deleteSubmission: () => ({ ok: true }),
    },
    shop: {
      db: { dir: path.join(dataPath, 'missing-shop') },
      customers: { all: none, erase: () => 0 },
      readCheckouts: none,
      writeCheckouts() {},
    },
    events: { eraseEmail: async () => ({ changed: 0 }) },
    emailEngine: {
      exportEmail: () => null,
      retentionCandidates: none,
      applyRetention: () => ({ action: 'delete', removed: 0 }),
      eraseEmail: async () => ({ ok: true, hubErased: true, report: {} }),
    },
  };
}

test('analyticsCutoffDay: a plain shift, a year boundary, both shorter months, and one cutoff for a whole UTC day', () => {
  assert.equal(ANALYTICS_KEEP_MONTHS, 26);
  assert.equal(analyticsCutoffDay(NOW), CUTOFF);
  assert.equal(analyticsCutoffDay(Date.parse('2026-01-15T08:00:00Z')), '2023-11-15');
  assert.equal(analyticsCutoffDay(Date.parse('2026-04-30T12:00:00Z')), '2024-02-29');
  assert.equal(analyticsCutoffDay(Date.parse('2025-04-30T12:00:00Z')), '2023-02-28');
  const start = Date.parse('2026-11-12T00:00:00.000Z');
  const end = Date.parse('2026-11-12T23:59:59.999Z');
  assert.equal(analyticsCutoffDay(start), analyticsCutoffDay(end));
  assert.equal(analyticsCutoffDay(start), CUTOFF);
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-days-'));
  try {
    const store = createAnalyticsEventStore(root);
    assert.deepEqual(store.days(), []);
    assert.equal(existsSync(store.dir), false, 'listing days does not create the folder');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('report mode (the default) counts the two expired day files and leaves every file byte for byte', async () => {
  await withEmailSite(async ({ cms, dataPath }) => {
    const listed = cms.privacy.list().find((s) => s.id === 'analytics-events');
    assert.equal(listed.retention.months, 26);
    const before = snapshot(eventsDir(dataPath));
    const report = await cms.privacy.applyRetention(NOW);
    assert.deepEqual(report.stores['analytics-events'], { action: 'delete', candidates: 2, removed: 0 });
    assert.equal(report.firstDeletion, null);
    assert.deepEqual(snapshot(eventsDir(dataPath)), before, 'every file in the folder is unchanged');
    assert.equal(retentionBackups(dataPath).length, 0);
    const beat = cms.privacy.retentionHeartbeat();
    assert.equal(beat.candidates['analytics-events'], 2);
    assert.equal(beat.firstDeletion, null);
  }, { mode: 'local', siteSeed: SEED, seedData });
});

test('delete mode removes the two expired day files after a backup of only those files', async () => {
  await withEmailSite(async ({ cms, dataPath }) => {
    const applied = cms.settingsSpec.applySpec({ rev: 7, sections: { privacy: { retention: { mode: 'delete' } } } }, { source: 'hub' });
    assert.deepEqual(applied.applied, ['privacy']);
    const before = snapshot(eventsDir(dataPath));
    const report = await cms.privacy.applyRetention(NOW);
    assert.deepEqual(report.stores['analytics-events'], { action: 'delete', candidates: 2, removed: 2 });
    const dir = eventsDir(dataPath);
    for (const day of EXPIRED) assert.equal(existsSync(path.join(dir, `${day}.jsonl`)), false, day);
    for (const name of [...KEPT_DAYS.map((day) => `${day}.jsonl`), ...OTHER_FILES]) {
      assert.deepEqual(snapshot(dir)[name], before[name], name);
    }
    const sets = retentionBackups(dataPath);
    assert.equal(sets.length, 1);
    const extra = path.join(sets[0].dir, 'extra', 'cms', 'analytics-events');
    assert.deepEqual(readdirSync(extra).sort(), EXPIRED.map((day) => `${day}.jsonl`));
    for (const day of EXPIRED) assert.deepEqual(readFileSync(path.join(extra, `${day}.jsonl`)), before[`${day}.jsonl`].text);
    const audit = readFileSync(privacyAuditPath(dataPath), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => entry.action === 'retention');
    assert.deepEqual(audit.map((entry) => ({ action: entry.action, store: entry.store, removed: entry.removed, emails: entry.emails, backupId: entry.backupId })), [
      { action: 'retention', store: 'analytics-events', removed: 2, emails: [], backupId: sets[0].id },
    ]);
    const kept = createAnalyticsEventStore(dataPath).read(Date.parse('2000-01-01T00:00:00.000Z'), Date.parse('2100-01-01T00:00:00.000Z'));
    assert.deepEqual(kept, KEPT_DAYS.map((day) => ROWS[day]));
    const again = await cms.privacy.applyRetention(NOW);
    assert.deepEqual(again.stores['analytics-events'], { action: 'delete', candidates: 0, removed: 0 });
    assert.equal(retentionBackups(dataPath).length, 1);
    assert.equal(again.firstDeletion.backupId, sets[0].id);
    assert.equal(report.storeFirstDeletion['analytics-events'].backupId, report.firstDeletion.backupId);
    assert.equal(again.storeFirstDeletion['analytics-events'].backupId, sets[0].id);
  }, { mode: 'local', siteSeed: SEED, seedData });
});

test('delete mode with a failing backup removes no day file', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-backup-'));
  try {
    seedData(dataPath);
    const before = snapshot(eventsDir(dataPath));
    const analyticsEvents = createAnalyticsEventStore(dataPath);
    const registry = createPrivacyRegistry({
      dataPath,
      retentionMode: () => 'delete',
      backup: () => { throw new Error('disk full'); },
      log: { warn() {} },
    });
    registerBuiltInStores(registry, { ...standIns(dataPath), analyticsEvents });
    const report = await registry.applyRetention(NOW);
    assert.equal(report.error, 'backup_failed');
    assert.equal(report.stores['analytics-events'].removed, 0);
    assert.deepEqual(snapshot(eventsDir(dataPath)), before);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('without the analytics store passed, the registry has no analytics-events entry', () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-omit-'));
  try {
    const registry = createPrivacyRegistry({ dataPath, log: { warn() {} } });
    registerBuiltInStores(registry, standIns(dataPath));
    assert.equal(registry.has('analytics-events'), false);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('export lists the visit row whose page holds the address; erase redacts that row only', async () => {
  await withEmailSite(async ({ cms, dataPath }) => {
    const dir = path.join(dataPath, 'cms', 'analytics-events');
    mkdirSync(dir, { recursive: true });
    const hit = { type: 'pageview', path: '/takk?email=an@example.no', at: '2026-11-01T12:00:00.000Z' };
    const other = { type: 'pageview', referrer: 'https://example.test/?e=jan@example.no', at: '2026-11-01T12:01:00.000Z' };
    const plain = { type: 'pageview', path: '/om', at: '2026-11-01T12:02:00.000Z' };
    // A browser encodes the address in a form's page address; the neighbour jan%40 is another person.
    const encoded = { type: 'pageview', path: '/takk?email=an%40example.no', at: '2026-11-01T12:03:00.000Z' };
    const encodedOther = { type: 'pageview', path: '/takk?email=jan%40example.no', at: '2026-11-01T12:04:00.000Z' };
    const lines = [JSON.stringify(hit), JSON.stringify(other), JSON.stringify(plain), 'this line is not json', JSON.stringify(encodedOther), JSON.stringify(encoded)];
    const text = `${lines.join('\n')}\n`;
    writeFileSync(path.join(dir, '2026-11-01.jsonl'), text);
    const quiet = path.join(dir, '2026-10-02.jsonl');
    const quietText = `${JSON.stringify({ type: 'pageview', path: '/stille', at: '2026-10-02T12:00:00.000Z' })}\n`;
    writeFileSync(quiet, quietText);
    utimesSync(quiet, PAST, PAST);
    const quietBefore = { text: readFileSync(quiet), mtimeMs: statSync(quiet).mtimeMs };

    const exported = await cms.privacy.exportFor('an@example.no');
    assert.deepEqual(exported.stores['analytics-events'], [hit, encoded]);

    const erased = await cms.privacy.erase('an@example.no', { actor: 'test', reason: 'test' });
    assert.deepEqual(erased.results['analytics-events'], { action: 'redact', changed: 2 });
    const after = readFileSync(path.join(dir, '2026-11-01.jsonl'), 'utf8').split('\n');
    const before = text.split('\n');
    assert.equal(after.length, before.length);
    assert.deepEqual(after.slice(1, 5), before.slice(1, 5), 'the other rows and the line that is not JSON are untouched');
    assert.equal(JSON.parse(after[5]).path, '/takk?email=[slettet]');
    assert.equal(after[6], '');
    const first = JSON.parse(after[0]);
    assert.ok(first.path.includes('[slettet]'));
    assert.equal(mentions(after[0], 'an@example.no'), false);
    assert.deepEqual({ text: readFileSync(quiet), mtimeMs: statSync(quiet).mtimeMs }, quietBefore);
  }, { mode: 'local', siteSeed: SEED });
});

function writePriorReport(dataPath) {
  const file = privacyRetentionPath(dataPath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({
    version: 1,
    mode: 'delete',
    at: '2026-10-01T00:00:00.000Z',
    stores: {},
    totals: { candidates: 0, removed: 0 },
    firstDeletion: { backupId: 'earlier-set', at: '2026-10-01T00:00:00.000Z' },
  })}\n`);
}

function openRegistry(dataPath, { mode = 'delete', backup } = {}) {
  const analyticsEvents = createAnalyticsEventStore(dataPath);
  const registry = createPrivacyRegistry({
    dataPath,
    retentionMode: () => mode,
    log: { warn() {} },
    ...(backup ? { backup } : {}),
  });
  registerBuiltInStores(registry, { ...standIns(dataPath), analyticsEvents });
  return { registry, analyticsEvents };
}

test('delete mode copies expired day files before removing them, also when the site has deleted before', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-again-'));
  try {
    seedData(dataPath);
    writePriorReport(dataPath);
    const before = snapshot(eventsDir(dataPath));
    const { registry } = openRegistry(dataPath);
    const report = await registry.applyRetention(NOW);
    const dir = eventsDir(dataPath);
    for (const day of EXPIRED) assert.equal(existsSync(path.join(dir, `${day}.jsonl`)), false, day);
    const sets = retentionBackups(dataPath);
    assert.equal(sets.length, 1);
    const extra = path.join(sets[0].dir, 'extra', 'cms', 'analytics-events');
    assert.deepEqual(readdirSync(extra).sort(), EXPIRED.map((day) => `${day}.jsonl`));
    for (const day of EXPIRED) assert.deepEqual(readFileSync(path.join(extra, `${day}.jsonl`)), before[`${day}.jsonl`].text);
    assert.equal(report.firstDeletion.backupId, 'earlier-set');
    assert.equal(report.storeFirstDeletion['analytics-events'].backupId, sets[0].id);
    const audit = readFileSync(privacyAuditPath(dataPath), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => entry.action === 'retention' && entry.store === 'analytics-events');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].backupId, sets[0].id);
    const marker = report.storeFirstDeletion['analytics-events'];
    writeFileSync(path.join(dir, '2024-01-01.jsonl'), `${JSON.stringify(row('2024-01-01'))}\n`);
    const again = await registry.applyRetention(NOW);
    assert.equal(existsSync(path.join(dir, '2024-01-01.jsonl')), false);
    assert.equal(retentionBackups(dataPath).length, 1);
    assert.deepEqual(again.storeFirstDeletion['analytics-events'], marker);
    assert.equal(again.firstDeletion.backupId, 'earlier-set');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('a failing backup before the first removal of day files removes nothing and writes no marker', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-again-fail-'));
  try {
    seedData(dataPath);
    writePriorReport(dataPath);
    const before = snapshot(eventsDir(dataPath));
    const { registry } = openRegistry(dataPath, { backup: () => { throw new Error('disk full'); } });
    const report = await registry.applyRetention(NOW);
    assert.equal(report.error, 'backup_failed');
    assert.deepEqual(snapshot(eventsDir(dataPath)), before);
    assert.equal(Object.hasOwn(report.storeFirstDeletion, 'analytics-events'), false);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('report mode with an earlier deletion removes nothing and records no day-file marker', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-report-prior-'));
  try {
    seedData(dataPath);
    writePriorReport(dataPath);
    const before = snapshot(eventsDir(dataPath));
    const { registry } = openRegistry(dataPath, { mode: 'report' });
    const report = await registry.applyRetention(NOW);
    assert.deepEqual(snapshot(eventsDir(dataPath)), before);
    assert.equal(retentionBackups(dataPath).length, 0);
    assert.deepEqual(report.storeFirstDeletion, {});
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('a directory named like a day file is not listed and does not block deletion', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-dir-'));
  try {
    seedData(dataPath);
    const dir = eventsDir(dataPath);
    const nested = path.join(dir, '2022-01-01.jsonl');
    mkdirSync(nested);
    writeFileSync(path.join(nested, 'inside.txt'), 'keep\n');
    const { registry, analyticsEvents } = openRegistry(dataPath);
    assert.ok(!analyticsEvents.days().includes('2022-01-01'));
    assert.ok(!analyticsEvents.expiredDays(NOW).includes('2022-01-01'));
    assert.equal(analyticsEvents.removeDays(['2022-01-01']), 0);
    const report = await registry.applyRetention(NOW);
    assert.equal(report.error, undefined);
    assert.equal(report.stores['analytics-events'].removed, 2);
    for (const day of EXPIRED) assert.equal(existsSync(path.join(dir, `${day}.jsonl`)), false, day);
    assert.equal(readFileSync(path.join(nested, 'inside.txt'), 'utf8'), 'keep\n');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('export and erase find a percent-encoded address in a page address, and leave the other rows', async () => {
  await withEmailSite(async ({ cms, dataPath }) => {
    const dir = path.join(dataPath, 'cms', 'analytics-events');
    mkdirSync(dir, { recursive: true });
    const matching = [
      { type: 'pageview', path: '/s?q=%20an%40example.no', at: '2026-11-01T12:00:00.000Z', expect: { path: '/s?q=%20[slettet]' } },
      { type: 'pageview', path: '/s?q=ola+an%40example.no', at: '2026-11-01T12:01:00.000Z', expect: { path: '/s?q=ola+[slettet]' } },
      { type: 'pageview', path: '/r?to=mailto%3Aan%40example.no', at: '2026-11-01T12:02:00.000Z', expect: { path: '/r?to=mailto%3A[slettet]' } },
      { type: 'pageview', path: '/r?next=%2Fk%3Femail%3Dan%2540example.no', at: '2026-11-01T12:03:00.000Z', expect: { path: '/r?next=%2Fk%3Femail%3D[slettet]' } },
      { type: 'pageview', path: '/takk?email=an%40example.no%20takk', at: '2026-11-01T12:04:00.000Z', expect: { path: '/takk?email=[slettet]%20takk' } },
      { type: 'pageview', path: '/takk?email=AN%40Example.NO', at: '2026-11-01T12:05:00.000Z', expect: { path: '/takk?email=[slettet]' } },
      { type: 'pageview', referrer: 'https://example.test/s?q=ola+an%40example.no', at: '2026-11-01T12:06:00.000Z', expect: { referrer: 'https://example.test/s?q=ola+[slettet]' } },
    ];
    const kept = [
      { type: 'pageview', path: 'jan%40example.no', at: '2026-11-01T12:07:00.000Z' },
      { type: 'pageview', path: 'j%2Ean%40example.no', at: '2026-11-01T12:08:00.000Z' },
      { type: 'pageview', path: '%C3%A5an%40example.no', at: '2026-11-01T12:09:00.000Z' },
      { type: 'pageview', path: 'an%40example.no%2Eshop.example', at: '2026-11-01T12:10:00.000Z' },
      { type: 'pageview', path: 'an%40example.noshop', at: '2026-11-01T12:11:00.000Z' },
      { type: 'pageview', path: '/s?q=ola+an@example.no', at: '2026-11-01T12:12:00.000Z' },
      { type: 'pageview', path: '/ola+an%40example.no', at: '2026-11-01T12:13:00.000Z' },
    ];
    const ordered = [
      matching[0], kept[0], matching[1], kept[1], matching[2], kept[2], matching[3], kept[3],
      matching[4], kept[4], matching[5], kept[5], matching[6], kept[6],
    ];
    const lines = ordered.map((entry) => JSON.stringify({ type: entry.type, ...(entry.path ? { path: entry.path } : {}), ...(entry.referrer ? { referrer: entry.referrer } : {}), at: entry.at }));
    writeFileSync(path.join(dir, '2026-11-01.jsonl'), `${lines.join('\n')}\n`);

    const exported = await cms.privacy.exportFor('an@example.no');
    assert.deepEqual(exported.stores['analytics-events'], matching.map((entry) => JSON.parse(lines[ordered.indexOf(entry)])));

    const erased = await cms.privacy.erase('an@example.no', { actor: 'test', reason: 'test' });
    assert.deepEqual(erased.results['analytics-events'], { action: 'redact', changed: matching.length });
    const after = readFileSync(path.join(dir, '2026-11-01.jsonl'), 'utf8').split('\n');
    assert.equal(after.length, lines.length + 1);
    assert.equal(after.at(-1), '');
    ordered.forEach((entry, index) => {
      if (!entry.expect) {
        assert.equal(after[index], lines[index]);
        return;
      }
      const row = JSON.parse(after[index]);
      const before = JSON.parse(lines[index]);
      assert.deepEqual(row, { ...before, ...entry.expect });
    });
  }, { mode: 'local', siteSeed: SEED });
});

test('day files that cannot be listed are still copied before a first removal on a site that has deleted before', async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-unlisted-'));
  try {
    seedData(dataPath);
    writePriorReport(dataPath);
    const real = createAnalyticsEventStore(dataPath);
    let listings = 0;
    // The first listing (the count for the report) fails; the removal itself then works.
    const analyticsEvents = { ...real, expiredDays: (now) => { listings += 1; if (listings === 1) throw new Error('busy'); return real.expiredDays(now); } };
    const registry = createPrivacyRegistry({ dataPath, retentionMode: () => 'delete', log: { warn() {} } });
    registerBuiltInStores(registry, { ...standIns(dataPath), analyticsEvents });
    const before = snapshot(eventsDir(dataPath));
    const report = await registry.applyRetention(NOW);
    assert.equal(report.stores['analytics-events'].removed, 2);
    const sets = retentionBackups(dataPath);
    assert.equal(sets.length, 1);
    const extra = path.join(sets[0].dir, 'extra', 'cms', 'analytics-events');
    for (const day of EXPIRED) assert.deepEqual(readFileSync(path.join(extra, `${day}.jsonl`)), before[`${day}.jsonl`].text);
    assert.equal(report.storeFirstDeletion['analytics-events'].backupId, sets[0].id);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('append cuts the stored event type to 40 characters', () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-type-'));
  try {
    const store = createAnalyticsEventStore(dataPath);
    const at = '2026-11-01T12:00:00.000Z';
    store.append([
      { type: 'x'.repeat(5000), at },
      { type: 'cta', at },
      { path: '/om', at },
    ]);
    const rows = store.read(Date.parse(at), Date.parse(at));
    assert.equal(rows.length, 3);
    assert.equal(rows[0].type.length, 40);
    assert.equal(rows[0].type, 'x'.repeat(40));
    assert.equal(rows[1].type, 'cta');
    assert.equal(rows[2].type, 'pageview');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('export and erase redact an address repeated through a long page address', { timeout: 20000 }, async () => {
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-analytics-long-'));
  try {
    const dir = eventsDir(dataPath);
    mkdirSync(dir, { recursive: true });
    const page = `/s?q=${'an%40example.no '.repeat(20000)}`;
    const row = { type: 'pageview', path: page, at: '2026-11-01T12:00:00.000Z' };
    writeFileSync(path.join(dir, '2026-11-01.jsonl'), `${JSON.stringify(row)}\n`);
    const { registry } = openRegistry(dataPath);
    const started = performance.now();
    const exported = await registry.exportFor('an@example.no');
    const erased = await registry.erase('an@example.no', { actor: 'test', reason: 'test' });
    const elapsed = performance.now() - started;
    assert.deepEqual(exported.stores['analytics-events'], [row]);
    assert.deepEqual(erased.results['analytics-events'], { action: 'redact', changed: 1 });
    const stored = JSON.parse(readFileSync(path.join(dir, '2026-11-01.jsonl'), 'utf8'));
    assert.equal(stored.path, `/s?q=${'[slettet] '.repeat(20000)}`);
    assert.ok(elapsed < 3000, elapsed);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});
