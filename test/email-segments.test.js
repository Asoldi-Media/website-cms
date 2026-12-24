// Saved segments narrow a campaign's list audience. They store filters only. Consent stays with
// the list selection: a segment cannot add a contact or turn eligibility off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFileLock } from '../server/file-lock.js';
import { generateSystemTemplate } from '../server/email/brand-templates.js';
import { selectAudience, createEmailCampaigns, emailCampaignsPath } from '../server/email/campaigns.js';
import { eligibility } from '../server/email/email-state.js';
import { readIntents } from '../server/email/jobs.js';
import { maskEmail } from '../server/email/recovery.js';
import { applySegment, createSegmentStore, emailSegmentsPath, normalizeFilters, previewSegment } from '../server/email/segments.js';

const AT = '2026-06-01T12:00:00.000Z';
const NOW = Date.parse('2026-08-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const IDENTITY = { legalName: 'Nordlys Handel AS', orgNumber: '999888777', address: 'Testveien 2, 0150 Oslo', email: 'post@example.invalid' };

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-segments-'));
}

async function withDir(fn) {
  const dir = tempDir();
  try {
    return await fn(dir);
  }
  finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function contact(email, kind, extra = {}) {
  const granted = { status: 'granted', at: AT, source: 'checkout', text: 'Ja takk, send meg nyheter', textHash: 'sha256:abc' };
  let marketing = granted;
  let evidence = null;
  let doubleOptIn = null;
  let suppression = null;
  if (kind === 'eligible' || kind === 'suppressed')
    evidence = { grade: 'checkout', at: AT, textHash: 'sha256:abc' };
  else if (kind === 'unverified')
    evidence = { grade: 'legacy', at: AT, textHash: 'sha256:abc' };
  else if (kind === 'pending_doi') {
    evidence = { grade: 'form-label', at: AT, textHash: 'sha256:abc' };
    doubleOptIn = { required: true, confirmedAt: '' };
  }
  else if (kind === 'none')
    marketing = null;
  if (kind === 'suppressed')
    suppression = { at: AT, scope: 'marketing' };
  return {
    id: `cus_${email.split('@')[0].replace(/[^a-z0-9]/gi, 'x')}`,
    email,
    name: extra.name || 'Test Kund',
    orderIds: [],
    orderCount: extra.orderCount ?? 0,
    lastOrderAt: extra.lastOrderAt || '',
    tags: extra.tags || [],
    note: '',
    sources: ['checkout'],
    consent: { marketing },
    emailState: {
      ...(evidence ? { evidence } : {}),
      ...(doubleOptIn ? { doubleOptIn } : {}),
      ...(suppression ? { suppression } : {}),
    },
    createdAt: AT,
    updatedAt: AT,
  };
}

function lead(email, listId) {
  return { id: `lead_${listId}_${email.split('@')[0].replace(/[^a-z0-9]/gi, 'x')}`, listId, email, name: 'Test Kund', createdAt: AT, updatedAt: AT };
}

function emailsOf(people) {
  return people.map((person) => person.email);
}

function campaignEngine(dir, { customers = [], leads = [], segments = null, suppressed } = {}) {
  const relay = [];
  const engine = {
    mode: () => ({ mode: 'local', reason: '' }),
    status: () => ({ emailConfig: { campaigns: { allowed: true, reason: '' } } }),
    registerRenderer() {},
    lease: { unfenced: (fn) => fn() },
    isSuppressed: (email) => suppressed?.(email) === true,
    secrets: { deriveKey: () => 'campaign-segment-test' },
    hub: {
      linked: false,
      async lint() {
        relay.push('lint');
        return { status: 200, body: { ok: true, claimsChecked: true } };
      },
    },
  };
  const emailState = {
    active: () => true,
    async renderContext() {
      return { name: 'Nordlys Handel', design: null, emailSettings: { language: 'nb' }, identity: IDENTITY };
    },
    async templateFor(key, ctx) {
      return generateSystemTemplate(key, { language: 'nb', siteName: ctx?.name || 'Nordlys Handel' });
    },
  };
  const campaigns = createEmailCampaigns({
    dataPath: dir,
    clock: () => NOW,
    engine,
    emailState,
    customers: { all: () => customers },
    store: { getAllLeads: () => leads },
    segments,
    shop: { origin: () => 'https://nordlys.example' },
  });
  return { campaigns, relay };
}

test('normalizeFilters refuses a bad value instead of widening', () => {
  const cases = [
    [{ orders: { min: -1 } }, 'orders.min'],
    [{ orders: { min: 1.5 } }, 'orders.min'],
    [{ orders: { max: 1001 } }, 'orders.max'],
    [{ orders: { min: 4, max: 2 } }, 'orders'],
    [{ lastOrder: { withinDays: 10, olderThanDays: 30 } }, 'lastOrder'],
    [{ lastOrder: { withinDays: 0 } }, 'lastOrder.withinDays'],
    [{ lastOrder: { olderThanDays: 3651 } }, 'lastOrder.olderThanDays'],
    [{ tags: { all: Array.from({ length: 21 }, (_, i) => `t${i}`) } }, 'tags.all'],
    [{ tags: { any: ['x'.repeat(41)] } }, 'tags.any'],
  ];
  for (const [raw, field] of cases) {
    const result = normalizeFilters(raw);
    assert.equal(result.ok, false, JSON.stringify(raw));
    assert.equal(result.code, 'bad_value');
    assert.equal(result.field, field);
    assert.equal(result.filters, undefined);
  }
  const kept = normalizeFilters({
    orders: { min: 0, max: 1000 },
    lastOrder: { withinDays: 1 },
    tags: { any: Array.from({ length: 20 }, (_, i) => `t${i}`), all: ['x'.repeat(40)] },
    consent: 'eligible',
    email: 'someone@example.invalid',
  });
  assert.equal(kept.ok, true);
  assert.deepEqual(kept.filters.orders, { min: 0, max: 1000 });
  assert.deepEqual(kept.filters.lastOrder, { withinDays: 1 });
  assert.equal(kept.filters.tags.any.length, 20);
  assert.deepEqual(kept.filters.tags.all, ['x'.repeat(40)]);
  assert.equal(Object.hasOwn(kept.filters, 'consent'), false);
  assert.equal(Object.hasOwn(kept.filters, 'email'), false);
  assert.equal(normalizeFilters({ lastOrder: { olderThanDays: 3650 } }).filters.lastOrder.olderThanDays, 3650);

  const dir = tempDir();
  try {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const refused = store.create({ name: 'For vid', filters: { orders: { min: -1 } } });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'bad_value');
    assert.equal(existsSync(emailSegmentsPath(dir)), false, 'a refused filter is not stored as a wider one');
  }
  finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prototype-named keys and tags never match', () => {
  const raw = JSON.parse('{"orders":{"min":2,"__proto__":{"max":0}},"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"toString":"nope"}');
  const parsed = normalizeFilters(raw);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.filters, { orders: { min: 2 } });
  assert.equal(Object.prototype.polluted, undefined);
  const inherited = Object.create({ max: 1 });
  inherited.min = 2;
  assert.deepEqual(normalizeFilters({ orders: inherited }).filters, { orders: { min: 2 } });
  const tags = JSON.parse('{"any":["vip"],"constructor":["nope"],"__proto__":{"all":["x"]},"toString":["y"]}');
  assert.deepEqual(normalizeFilters({ tags }).filters, { tags: { any: ['vip'] } });

  const dangerous = ['__proto__', 'constructor', 'toString'];
  const onlyDanger = normalizeFilters({ tags: { any: dangerous } });
  assert.equal(onlyDanger.ok, true);
  const customers = [
    contact('proto@example.invalid', 'eligible', { tags: dangerous }),
    contact('vip@example.invalid', 'eligible', { tags: ['VIP'] }),
  ];
  const people = customers.map((row) => ({ email: row.email, name: row.name }));
  const none = applySegment({ people, customers, leads: [], segment: { filters: onlyDanger.filters }, now: NOW });
  assert.deepEqual(none, []);
  const withVip = applySegment({
    people,
    customers,
    leads: [],
    segment: { filters: normalizeFilters({ tags: { any: ['__proto__', 'constructor', 'toString', 'vip'] } }).filters },
    now: NOW,
  });
  assert.deepEqual(emailsOf(withVip), ['vip@example.invalid']);
});

test('applySegment matches orders, last order, tags and lists, and drops contacts with no customer row', () => {
  const recent = new Date(NOW - 10 * DAY).toISOString();
  const old = new Date(NOW - 400 * DAY).toISOString();
  const customers = [
    contact('quiet@example.invalid', 'eligible', { orderCount: 0, tags: ['News'] }),
    contact('buyer@example.invalid', 'eligible', { orderCount: 3, lastOrderAt: recent, tags: ['Vip', 'News'] }),
    contact('lapsed@example.invalid', 'eligible', { orderCount: 2, lastOrderAt: old, tags: ['vip'] }),
    contact('dated@example.invalid', 'eligible', { orderCount: 0, lastOrderAt: recent, tags: ['News'] }),
    contact('nodate@example.invalid', 'eligible', { orderCount: 4, lastOrderAt: '', tags: ['News'] }),
    contact('outsider@example.invalid', 'eligible', { orderCount: 4, lastOrderAt: recent, tags: ['Vip', 'News'] }),
  ];
  const leads = [
    lead('quiet@example.invalid', 'list-news'),
    lead('buyer@example.invalid', 'list-news'),
    lead('buyer@example.invalid', 'list-vip'),
    lead('lapsed@example.invalid', 'list-news'),
    lead('dated@example.invalid', 'list-news'),
    lead('nodate@example.invalid', 'list-news'),
    lead('outsider@example.invalid', 'list-other'),
    lead('ghost@example.invalid', 'list-vip'),
  ];
  const people = [
    { email: 'quiet@example.invalid', name: 'Quiet' },
    { email: 'Buyer@Example.invalid', name: 'Buyer' },
    { email: 'lapsed@example.invalid', name: 'Lapsed' },
    { email: 'dated@example.invalid', name: 'Dated' },
    { email: 'nodate@example.invalid', name: 'Nodate' },
    { email: 'ghost@example.invalid', name: 'Ghost' },
    { email: 'stranger@example.invalid', name: 'Stranger' },
  ];
  const run = (filters) => applySegment({ people, customers, leads, segment: { filters }, now: NOW });
  const open = run({});
  assert.deepEqual(emailsOf(open), [
    'quiet@example.invalid',
    'Buyer@Example.invalid',
    'lapsed@example.invalid',
    'dated@example.invalid',
    'nodate@example.invalid',
  ]);
  assert.equal(open.includes(people[1]), true, 'the original person row is kept');
  assert.deepEqual(emailsOf(run({ orders: { min: 1, max: 10 } })), ['Buyer@Example.invalid', 'lapsed@example.invalid', 'nodate@example.invalid']);
  assert.deepEqual(emailsOf(run({ orders: { min: 3, max: 3 } })), ['Buyer@Example.invalid']);
  assert.deepEqual(emailsOf(run({ lastOrder: { withinDays: 30 } })), ['Buyer@Example.invalid']);
  assert.deepEqual(emailsOf(run({ lastOrder: { olderThanDays: 100 } })), ['lapsed@example.invalid']);
  assert.deepEqual(emailsOf(run({ tags: { any: ['VIP'] } })), ['Buyer@Example.invalid', 'lapsed@example.invalid']);
  assert.deepEqual(emailsOf(run({ tags: { all: ['VIP', 'NEWS'] } })), ['Buyer@Example.invalid']);
  assert.deepEqual(emailsOf(run({ listIds: ['list-vip'] })), ['Buyer@Example.invalid']);
  assert.deepEqual(emailsOf(run({ orders: { min: 1 }, tags: { all: ['news'] }, lastOrder: { withinDays: 30 } })), ['Buyer@Example.invalid']);
  const wide = run({ orders: { min: 0, max: 1000 } });
  assert.equal(wide.some((person) => person.email.toLowerCase() === 'outsider@example.invalid'), false);
  assert.equal(wide.some((person) => person.email === 'ghost@example.invalid'), false);
  const allowed = new Set(people.map((person) => person.email));
  assert.equal(wide.every((person) => allowed.has(person.email)), true);
});

test('a segment never includes a contact that is not eligible', () => {
  const specs = [
    ['keep@example.invalid', 'eligible'],
    ['none@example.invalid', 'none'],
    ['old@example.invalid', 'unverified'],
    ['doi@example.invalid', 'pending_doi'],
    ['stop@example.invalid', 'suppressed'],
    ['block@example.invalid', 'eligible'],
  ];
  const customers = specs.map(([email, kind]) => contact(email, kind, { orderCount: 1, tags: ['vip'], lastOrderAt: new Date(NOW - DAY).toISOString() }));
  const leads = specs.map(([email]) => lead(email, 'list-news'));
  const suppressed = (email) => email === 'block@example.invalid';
  const expectedKind = Object.fromEntries(specs);
  for (const row of customers)
    assert.equal(eligibility(row), expectedKind[row.email]);
  const audience = selectAudience({ leads, customers, listIds: ['list-news'], suppressed });
  assert.deepEqual(emailsOf(audience), ['keep@example.invalid']);
  const filters = [{}, { orders: { min: 0, max: 1000 } }, { tags: { any: ['vip'] } }];
  for (const one of filters) {
    const preview = previewSegment({ leads, customers, listIds: ['list-news'], segment: { filters: one }, now: NOW, suppressed });
    assert.equal(preview.count, 1, JSON.stringify(one));
    assert.deepEqual(preview.samples, [maskEmail('keep@example.invalid')]);
    const text = JSON.stringify(preview);
    for (const [email] of specs)
      assert.equal(text.includes(email), false, email);
  }
});

test('a segment can only narrow the list audience', () => {
  const recent = new Date(NOW - 5 * DAY).toISOString();
  const customers = [
    contact('buyer@example.invalid', 'eligible', { orderCount: 3, lastOrderAt: recent, tags: ['vip'] }),
    contact('quiet@example.invalid', 'eligible', { orderCount: 0, tags: ['vip'] }),
    contact('outsider@example.invalid', 'eligible', { orderCount: 5, lastOrderAt: recent, tags: ['vip'] }),
  ];
  const leads = [
    lead('buyer@example.invalid', 'list-news'),
    lead('quiet@example.invalid', 'list-news'),
    lead('outsider@example.invalid', 'list-other'),
  ];
  const segment = { filters: { orders: { min: 1 } } };
  const people = selectAudience({ leads, customers, listIds: ['list-news'] });
  const matched = applySegment({ people, customers, leads, segment, now: NOW });
  const preview = previewSegment({ leads, customers, listIds: ['list-news'], segment, now: NOW, suppressed: () => false });
  assert.deepEqual(emailsOf(people), ['buyer@example.invalid', 'quiet@example.invalid']);
  assert.deepEqual(emailsOf(matched), ['buyer@example.invalid']);
  assert.equal(preview.count, 1);
  assert.deepEqual(preview.samples, [maskEmail('buyer@example.invalid')]);
  assert.equal(JSON.stringify(preview).includes('outsider@'), false);
  assert.equal(JSON.stringify(preview).includes('quiet@'), false);
  assert.equal(JSON.stringify(preview).includes('buyer@'), false);

  const manyCustomers = [];
  const manyLeads = [];
  for (let i = 0; i < 6; i += 1) {
    const email = `m${i}@example.invalid`;
    manyCustomers.push(contact(email, 'eligible', { orderCount: 1 }));
    manyLeads.push(lead(email, 'list-news'));
  }
  const wide = previewSegment({ leads: manyLeads, customers: manyCustomers, listIds: ['list-news'], segment: { filters: {} }, now: NOW, suppressed: () => false });
  assert.equal(wide.count, 6);
  assert.equal(wide.samples.length, 5);
  assert.equal(wide.samples[0], maskEmail('m0@example.invalid'));
  assert.equal(JSON.stringify(wide).includes('m0@'), false);
});

test('the segment file holds no address', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const made = store.create({
      name: 'Stamkunder',
      email: 'hidden@example.invalid',
      contactId: 'cus_hidden',
      filters: { orders: { min: 2 }, tags: { any: ['vip'] }, listIds: ['list-news'], email: 'also@example.invalid' },
    });
    assert.equal(made.ok, true, JSON.stringify(made));
    const text = readFileSync(emailSegmentsPath(dir), 'utf8');
    assert.equal(text.includes('@'), false);
    const row = JSON.parse(text).items[0];
    assert.deepEqual(Object.keys(row).sort(), ['createdAt', 'filters', 'id', 'name', 'updatedAt']);
    assert.deepEqual(row.filters, { orders: { min: 2 }, tags: { any: ['vip'] }, listIds: ['list-news'] });
    assert.equal(row.name, 'Stamkunder');
    assert.equal(row.id.startsWith('seg_'), true);
  });
});

test('creates, updates and removes under the lock and answers busy when the lock is held', async () => {
  await withDir((dir) => {
    let now = NOW;
    const store = createSegmentStore({ dataPath: dir, clock: () => now });
    const lockPath = `${emailSegmentsPath(dir)}.lock`;
    const held = createFileLock(lockPath);
    assert.equal(held.tryAcquire(), true);
    try {
      assert.deepEqual(store.create({ name: 'Opptatt', filters: {} }), { ok: false, code: 'busy' });
      assert.deepEqual(store.update('seg_x', { name: 'Opptatt' }), { ok: false, code: 'busy' });
      assert.deepEqual(store.remove('seg_x'), { ok: false, code: 'busy' });
      assert.equal(existsSync(emailSegmentsPath(dir)), false);
      assert.equal(held.holder().token, held.token);
    }
    finally {
      held.release();
    }

    const made = store.create({ name: 'Kjopere', filters: { orders: { min: 1 } } });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(made.segment.createdAt, new Date(now).toISOString());
    now += 60_000;
    const updated = store.update(made.segment.id, { name: 'Stamkjopere' });
    assert.equal(updated.ok, true, JSON.stringify(updated));
    assert.equal(updated.segment.name, 'Stamkjopere');
    assert.deepEqual(updated.segment.filters, { orders: { min: 1 } });
    assert.equal(updated.segment.createdAt, made.segment.createdAt);
    assert.equal(updated.segment.updatedAt, new Date(now).toISOString());
    now += 60_000;
    const renamed = store.update(made.segment.id, { filters: { orders: { min: 2, max: 9 } } });
    assert.deepEqual(renamed.segment.filters, { orders: { min: 2, max: 9 } });
    assert.equal(renamed.segment.name, 'Stamkjopere');
    assert.equal(store.get(made.segment.id).segment.updatedAt, new Date(now).toISOString());
    assert.deepEqual(store.remove(made.segment.id), { ok: true, id: made.segment.id });
    assert.equal(store.get(made.segment.id).ok, false);
    assert.deepEqual(store.list().items, []);

    const again = createFileLock(lockPath);
    assert.equal(again.tryAcquire(), true);
    const before = readFileSync(emailSegmentsPath(dir), 'utf8');
    try {
      assert.equal(store.create({ name: 'Senere', filters: {} }).code, 'busy');
      assert.equal(store.update(made.segment.id, { name: 'Senere' }).code, 'busy');
      assert.equal(store.remove(made.segment.id).code, 'busy');
      assert.equal(readFileSync(emailSegmentsPath(dir), 'utf8'), before);
      assert.equal(again.holder().token, again.token);
    }
    finally {
      again.release();
    }
  });
});

test('a corrupt segment file reads as empty and is not overwritten by a write', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    mkdirSync(path.dirname(emailSegmentsPath(dir)), { recursive: true });
    for (const text of ['{', '[]', '{"version":1}']) {
      writeFileSync(emailSegmentsPath(dir), text);
      assert.deepEqual(store.list(), { ok: true, items: [] });
      assert.equal(store.get('seg_missing').ok, false);
      const created = store.create({ name: 'Skal ikke skrives', filters: {} });
      assert.equal(created.ok, false);
      assert.equal(created.code, 'unreadable');
      assert.equal(readFileSync(emailSegmentsPath(dir), 'utf8'), text);
    }
  });
});

test('at most 50 segments and an 80 character name', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const eighty = 'N'.repeat(80);
    const made = store.create({ name: eighty, filters: {} });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(made.segment.name, eighty);
    const tooLong = store.create({ name: 'N'.repeat(81), filters: {} });
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.code, 'bad_value');
    assert.equal(tooLong.field, 'name');
    const controls = store.create({ name: `${'A'.repeat(80)}\n`, filters: {} });
    assert.equal(controls.ok, true, JSON.stringify(controls));
    assert.equal(controls.segment.name, 'A'.repeat(80));
    assert.equal(store.create({ name: '\n\t', filters: {} }).code, 'missing_name');
    assert.equal(store.create({ name: 12, filters: {} }).code, 'bad_value');
    while (store.list().items.length < 50) {
      const result = store.create({ name: `Segment ${store.list().items.length}`, filters: {} });
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    assert.equal(store.list().items.length, 50);
    const blocked = store.create({ name: 'En for mye', filters: {} });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'limit');
    assert.equal(store.list().items.length, 50);
    const file = readFileSync(emailSegmentsPath(dir), 'utf8');
    assert.equal(store.update(made.segment.id, { name: 'N'.repeat(81) }).ok, false);
    assert.equal(readFileSync(emailSegmentsPath(dir), 'utf8'), file);
    assert.equal(store.update(made.segment.id, { name: 'Endret' }).segment.name, 'Endret');
    assert.equal(store.remove(made.segment.id).ok, true);
    assert.equal(store.create({ name: 'Etterpaa', filters: {} }).ok, true);
    assert.equal(store.list().items.length, 50);
  });
});

test('a campaign with a segmentId previews and sends to the narrowed audience, and with a missing segment to nobody', async () => {
  await withDir(async (dir) => {
    const customers = [
      contact('buyer@example.invalid', 'eligible', { orderCount: 2, tags: ['vip'] }),
      contact('quiet@example.invalid', 'eligible', { orderCount: 0, tags: ['vip'] }),
      contact('outsider@example.invalid', 'eligible', { orderCount: 5, tags: ['vip'] }),
    ];
    const leads = [
      lead('buyer@example.invalid', 'list-news'),
      lead('quiet@example.invalid', 'list-news'),
      lead('outsider@example.invalid', 'list-other'),
    ];
    const segments = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const segment = segments.create({ name: 'Har kjopt', filters: { orders: { min: 1 } } });
    assert.equal(segment.ok, true, JSON.stringify(segment));
    const { campaigns, relay } = campaignEngine(dir, { customers, leads, segments });
    const made = await campaigns.create({ name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'], segmentId: segment.segment.id });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.campaign.id;
    assert.equal(made.body.campaign.segmentId, segment.segment.id);
    const preview = await campaigns.preview(id);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.count, 1);
    assert.deepEqual(preview.body.samples, [maskEmail('buyer@example.invalid')]);
    assert.equal(JSON.stringify(preview.body).includes('buyer@'), false);
    assert.equal(JSON.stringify(preview.body).includes('quiet@'), false);
    assert.equal(JSON.stringify(preview.body).includes('outsider@'), false);
    const sent = await campaigns.send(id);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.count, 1);
    assert.equal(relay.length, 0, 'the relay is not called');
    const queued = readIntents(dir).items.filter((row) => row.kind === 'campaign');
    assert.equal(queued.length, 1);
    assert.equal(queued[0].campaignId, id);
    assert.equal(queued[0].email, 'buyer@example.invalid');
    assert.equal(queued[0].steps[0].result, 'pending');
    const copied = await campaigns.copy(id);
    assert.equal(copied.status, 201, JSON.stringify(copied.body));
    assert.equal(copied.body.campaign.segmentId, segment.segment.id);
    assert.equal((await campaigns.preview(copied.body.campaign.id)).body.count, 1);

    const none = segments.create({ name: 'Ingen', filters: { orders: { min: 1000 } } });
    const noneCampaign = await campaigns.create({ name: 'Tom', subject: 'Tom', listIds: ['list-news'], segmentId: none.segment.id });
    const nonePreview = await campaigns.preview(noneCampaign.body.campaign.id);
    assert.equal(nonePreview.body.count, 0);
    assert.equal(nonePreview.body.reason, undefined);
    assert.equal((await campaigns.send(noneCampaign.body.campaign.id)).body.code, 'empty_audience');

    const missing = await campaigns.create({ name: 'Borte', subject: 'Borte', listIds: ['list-news'], segmentId: 'seg_missing' });
    assert.equal(missing.status, 201, JSON.stringify(missing.body));
    const missingPreview = await campaigns.preview(missing.body.campaign.id);
    assert.equal(missingPreview.body.count, 0);
    assert.equal(missingPreview.body.reason, 'segment_unavailable');
    assert.deepEqual(missingPreview.body.samples, []);
    const refused = await campaigns.send(missing.body.campaign.id);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'segment_unavailable');
    assert.equal(readIntents(dir).items.filter((row) => row.campaignId === missing.body.campaign.id).length, 0);

    const bare = createEmailCampaigns({
      dataPath: dir,
      clock: () => NOW,
      engine: {
        mode: () => ({ mode: 'local', reason: '' }),
        status: () => ({ emailConfig: { campaigns: { allowed: true, reason: '' } } }),
        registerRenderer() {},
        lease: { unfenced: (fn) => fn() },
        isSuppressed: () => false,
        secrets: { deriveKey: () => 'campaign-segment-test' },
      },
      emailState: { active: () => true },
      customers: { all: () => customers },
      store: { getAllLeads: () => leads },
    });
    const unnamed = await bare.create({ name: 'Uten lager', subject: 'Uten', listIds: ['list-news'], segmentId: 'seg_anything' });
    const unnamedPreview = await bare.preview(unnamed.body.campaign.id);
    assert.equal(unnamedPreview.body.count, 0);
    assert.equal(unnamedPreview.body.reason, 'segment_unavailable');
    const unnamedSend = await bare.send(unnamed.body.campaign.id);
    assert.equal(unnamedSend.status, 409);
    assert.equal(unnamedSend.body.code, 'segment_unavailable');
    const plain = await bare.create({ name: 'Vanlig', subject: 'Vanlig', listIds: ['list-news'] });
    assert.equal(plain.body.campaign.segmentId, '');
    assert.equal((await bare.preview(plain.body.campaign.id)).body.count, 2);
  });
});

test('a campaign without a segment is unchanged', async () => {
  await withDir(async (dir) => {
    const customers = [
      contact('a1@example.invalid', 'eligible', { name: 'Kari Kunde' }),
      contact('a2@example.invalid', 'eligible'),
      contact('n1@example.invalid', 'none'),
    ];
    const leads = customers.map((row) => lead(row.email, 'list-news'));
    const { campaigns } = campaignEngine(dir, { customers, leads });
    const made = await campaigns.create({ name: 'Nyhet', subject: 'Nytt fra butikken', preheader: 'Kort', html: '<p>Hei der</p>', listIds: ['list-news'] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.campaign.segmentId, '');
    assert.deepEqual(Object.keys(made.body.campaign), [
      'id', 'name', 'subject', 'preheader', 'html', 'listIds', 'segmentId', 'status', 'scheduledAt', 'sentAt', 'cancelledAt',
      'audienceCount', 'sentCount', 'skippedCount', 'expiredCount', 'refusedCount', 'failReasons', 'paused', 'createdAt', 'updatedAt',
    ]);
    const people = selectAudience({ leads, customers, listIds: ['list-news'] });
    assert.deepEqual(emailsOf(people), ['a1@example.invalid', 'a2@example.invalid']);
    const preview = await campaigns.preview(made.body.campaign.id);
    assert.equal(preview.body.count, people.length);
    assert.deepEqual(preview.body.samples, people.map((person) => maskEmail(person.email)));

    const old = {
      id: 'cmp_old',
      name: 'Nyhet',
      subject: 'Nytt fra butikken',
      preheader: 'Kort',
      html: '<p>Hei der</p>',
      listIds: ['list-news'],
      status: 'draft',
      scheduledAt: '',
      sentAt: '',
      cancelledAt: '',
      audienceCount: 0,
      createdAt: AT,
      updatedAt: AT,
    };
    const stored = JSON.parse(readFileSync(emailCampaignsPath(dir), 'utf8'));
    stored.items.push(old);
    writeFileSync(emailCampaignsPath(dir), JSON.stringify(stored));
    const got = await campaigns.get(old.id);
    assert.equal(got.status, 200, JSON.stringify(got.body));
    const expected = {
      id: 'cmp_old',
      name: 'Nyhet',
      subject: 'Nytt fra butikken',
      preheader: 'Kort',
      html: '<p>Hei der</p>',
      listIds: ['list-news'],
      segmentId: '',
      status: 'draft',
      scheduledAt: '',
      sentAt: '',
      cancelledAt: '',
      audienceCount: 0,
      sentCount: 0,
      skippedCount: 0,
      expiredCount: 0,
      refusedCount: 0,
      failReasons: [],
      paused: null,
      createdAt: AT,
      updatedAt: AT,
    };
    assert.equal(JSON.stringify(got.body.campaign), JSON.stringify(expected));
    assert.equal((await campaigns.preview(old.id)).body.count, people.length);
  });
});

test('a stored segment with unreadable filters matches nobody and a write is refused', async () => {
  await withDir(async (dir) => {
    const customers = [contact('buyer@example.invalid', 'eligible', { orderCount: 2, tags: ['vip'] })];
    const leads = [lead('buyer@example.invalid', 'list-news')];
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const { campaigns } = campaignEngine(dir, { customers, leads, segments: store });
    const made = await campaigns.create({ name: 'Nyhet', subject: 'Nytt fra butikken', listIds: ['list-news'], segmentId: 'seg_bad' });
    const open = await campaigns.create({ name: 'Alle', subject: 'Alle', listIds: ['list-news'] });
    assert.equal((await campaigns.preview(open.body.campaign.id)).body.count, 1);
    const file = emailSegmentsPath(dir);
    mkdirSync(path.dirname(file), { recursive: true });
    const shapes = {
      missing: { id: 'seg_bad', name: 'Bad' },
      string: { id: 'seg_bad', name: 'Bad', filters: 'x' },
      null: { id: 'seg_bad', name: 'Bad', filters: null },
      array: { id: 'seg_bad', name: 'Bad', filters: [] },
      unknown: { id: 'seg_bad', name: 'Bad', filters: { region: 'oslo' } },
      'bad value': { id: 'seg_bad', name: 'Bad', filters: { orders: { min: -1 } } },
    };
    for (const [label, row] of Object.entries(shapes)) {
      const text = JSON.stringify({ version: 1, items: [row] });
      writeFileSync(file, text);
      assert.equal(store.get('seg_bad'), null, label);
      assert.equal(store.get('seg_other').ok, false, label);
      const listed = store.list();
      assert.deepEqual(listed.items, [], label);
      assert.equal(listed.damaged, true, label);
      const preview = await campaigns.preview(made.body.campaign.id);
      assert.equal(preview.body.count, 0, label);
      assert.equal(preview.body.reason, undefined, label);
      assert.deepEqual(preview.body.samples, [], label);
      const sent = await campaigns.send(made.body.campaign.id);
      assert.equal(sent.status, 409, label);
      assert.equal(sent.body.code, 'empty_audience', label);
      assert.equal(store.create({ name: 'Ny', filters: { orders: { min: 1 } } }).code, 'unreadable', label);
      assert.equal(store.update('seg_bad', { name: 'Endret' }).code, 'unreadable', label);
      assert.equal(store.update('seg_bad', { filters: { orders: { min: 1 } } }).code, 'unreadable', label);
      assert.equal(store.remove('seg_bad').code, 'unreadable', label);
      assert.equal(readFileSync(file, 'utf8'), text, label);
    }

    const mixed = JSON.stringify({
      version: 1,
      items: [
        { id: 'seg_good', name: 'God', filters: { orders: { min: 1 } }, createdAt: AT, updatedAt: AT },
        { id: 'seg_bad', name: 'Bad', filters: { status: 'suppressed' }, createdAt: AT, updatedAt: AT },
      ],
    });
    writeFileSync(file, mixed);
    const listed = store.list();
    assert.equal(listed.damaged, true);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].id, 'seg_good');
    assert.deepEqual(listed.items[0].filters, { orders: { min: 1 } });
    assert.equal(store.get('seg_bad'), null);
    assert.equal(store.get('seg_good').ok, true);
    const narrowed = await campaigns.create({ name: 'God', subject: 'God', listIds: ['list-news'], segmentId: 'seg_good' });
    assert.equal((await campaigns.preview(narrowed.body.campaign.id)).body.count, 1);
    assert.equal(store.remove('seg_good').code, 'unreadable');
    assert.equal(store.create({ name: 'Ny', filters: { orders: { min: 1 } } }).code, 'unreadable');
    assert.equal(readFileSync(file, 'utf8'), mixed);
  });
});

test('a filter set of only unknown keys is refused and names the dropped keys', async () => {
  const only = normalizeFilters({ status: 'suppressed' });
  assert.equal(only.ok, false);
  assert.equal(only.code, 'unknown_keys');
  assert.equal(only.field, 'filters');
  assert.deepEqual(only.dropped, ['status']);
  const typo = normalizeFilters({ order: { min: 1 }, region: 'oslo' });
  assert.equal(typo.ok, false);
  assert.deepEqual(typo.dropped, ['order', 'region']);
  const mixed = normalizeFilters({ orders: { min: 1 }, status: 'suppressed' });
  assert.equal(mixed.ok, true);
  assert.deepEqual(mixed.filters, { orders: { min: 1 } });
  assert.deepEqual(normalizeFilters({}).filters, {});

  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const refused = store.create({ name: 'Skjult', filters: { status: 'suppressed' } });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'unknown_keys');
    assert.deepEqual(refused.dropped, ['status']);
    assert.equal(existsSync(emailSegmentsPath(dir)), false);
    const made = store.create({ name: 'Kjopere', filters: { orders: { min: 1 } } });
    assert.equal(made.ok, true, JSON.stringify(made));
    const before = readFileSync(emailSegmentsPath(dir), 'utf8');
    const updated = store.update(made.segment.id, { filters: { status: 'suppressed', region: 'oslo' } });
    assert.equal(updated.ok, false);
    assert.equal(updated.code, 'unknown_keys');
    assert.deepEqual(updated.dropped, ['status', 'region']);
    assert.equal(readFileSync(emailSegmentsPath(dir), 'utf8'), before);
    const kept = store.update(made.segment.id, { filters: { orders: { min: 2 }, status: 'suppressed' } });
    assert.equal(kept.ok, true, JSON.stringify(kept));
    assert.deepEqual(kept.segment.filters, { orders: { min: 2 } });
  });
});

test('previewSegment is empty when suppressed is missing', () => {
  const customers = [contact('buyer@example.invalid', 'eligible', { orderCount: 1 })];
  const leads = [lead('buyer@example.invalid', 'list-news')];
  const blocked = previewSegment({ leads, customers, listIds: ['list-news'], segment: { filters: {} }, now: NOW });
  assert.deepEqual(blocked, { count: 0, samples: [] });
  const open = previewSegment({ leads, customers, listIds: ['list-news'], segment: { filters: {} }, now: NOW, suppressed: () => false });
  assert.equal(open.count, 1);
});

test('unknown filter keys are reported at most ten at a time, cut and cleaned', () => {
  const raw = {};
  raw['ha\nsline'] = 1;
  raw['go\u202A\u202E\u2066\u2069od'] = 1;
  raw['k'.repeat(100)] = 1;
  for (let i = 3; i < 30; i += 1)
    raw[`field${i}`] = 1;
  const result = normalizeFilters(raw);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'unknown_keys');
  assert.equal(result.field, 'filters');
  assert.equal(result.dropped.length, 10);
  assert.equal(result.droppedMore, true);
  assert.deepEqual(result.dropped.slice(0, 3), ['hasline', 'good', 'k'.repeat(40)]);
  assert.equal(result.dropped.every((key) => key.length <= 40), true);
  const unsafe = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;
  assert.equal(result.dropped.some((key) => unsafe.test(key)), false);

  const few = normalizeFilters({ coast: 'north', tide: 'low', wind: 'calm' });
  assert.equal(few.ok, false);
  assert.deepEqual(few.dropped, ['coast', 'tide', 'wind']);
  assert.equal(Object.hasOwn(few, 'droppedMore'), false);
});

test('a stored row that is not an object keeps the file untouched on save', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const file = emailSegmentsPath(dir);
    mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify({
      version: 1,
      items: [
        { id: 'seg_ok', name: 'Ok', filters: { orders: { min: 1 } }, createdAt: AT, updatedAt: AT },
        null,
        7,
        ['seg_not_a_row'],
      ],
    });
    writeFileSync(file, text);
    const listed = store.list();
    assert.equal(listed.damaged, true);
    assert.equal(JSON.stringify(listed).includes('seg_not_a_row'), false);
    assert.deepEqual(store.get('seg_ok'), { ok: false, code: 'not_found' });
    const before = readFileSync(file);
    const created = store.create({ name: 'Ny', filters: {} });
    assert.equal(created.ok, false);
    assert.equal(created.code, 'unreadable');
    assert.equal(JSON.stringify(created).includes('seg_not_a_row'), false);
    assert.deepEqual(readFileSync(file), before);

    // A null or a number used to be filtered out, so the next save rewrote the file without it.
    const loose = JSON.stringify({
      version: 1,
      items: [
        { id: 'seg_ok', name: 'Ok', filters: {}, createdAt: AT, updatedAt: AT },
        null,
        7,
      ],
    });
    writeFileSync(file, loose);
    assert.equal(store.list().damaged, true);
    assert.equal(store.create({ name: 'Ny', filters: {} }).code, 'unreadable');
    assert.equal(readFileSync(file, 'utf8'), loose);

    const clean = JSON.stringify({
      version: 1,
      items: [
        { id: 'seg_ok', name: 'Ok', filters: { orders: { min: 1 } }, createdAt: AT, updatedAt: AT },
      ],
    });
    writeFileSync(file, clean);
    const saved = store.create({ name: 'Ny', filters: {} });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(after.items.length, 2);
    assert.equal(after.items[0].id, 'seg_ok');
    assert.equal(after.items[1].name, 'Ny');
    assert.equal(store.list().damaged, undefined);
  });
});

test('a segment name strips bidi overrides and line separators', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const made = store.create({ name: 'Kjop\u202Eere\u202D', filters: { orders: { min: 1 } } });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(made.segment.name, 'Kjopere');
    const lines = store.create({ name: 'A\u2028B\u2029C', filters: { orders: { min: 1 } } });
    assert.equal(lines.segment.name, 'ABC');
    const zero = store.create({ name: 'Vi\u200Bp', filters: { orders: { min: 1 } } });
    assert.equal(zero.segment.name, 'Vip');
    assert.equal(store.create({ name: '\u202E\u2028\u200B', filters: { orders: { min: 1 } } }).code, 'missing_name');
    const text = readFileSync(emailSegmentsPath(dir), 'utf8');
    assert.equal(text.includes('\u202E'), false);
    assert.equal(text.includes('\u2028'), false);
    assert.equal(text.includes('\u200B'), false);
  });
});

const EMOJI = String.fromCodePoint(0x1F600);

test('a segment name cut at the limit never splits an emoji', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const file = emailSegmentsPath(dir);
    mkdirSync(path.dirname(file), { recursive: true });
    const stored = `${'A'.repeat(79)}${EMOJI}bc`;
    writeFileSync(file, JSON.stringify({ version: 1, items: [{ id: 'seg_emoji', name: stored, filters: {}, createdAt: AT, updatedAt: AT }] }));
    const expected = `${'A'.repeat(79)}${EMOJI}`;
    const got = store.get('seg_emoji');
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(got.segment.name.isWellFormed(), true);
    assert.equal(got.segment.name, expected);
    const listed = store.list();
    assert.equal(listed.items[0].name.isWellFormed(), true);
    assert.equal(listed.items[0].name, expected);
  });
});

test('a name of exactly the limit in emoji is kept whole', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const limit = EMOJI.repeat(80);
    const made = store.create({ name: limit, filters: {} });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(made.segment.name, limit);
    assert.equal(store.get(made.segment.id).segment.name, limit);
    const over = store.create({ name: EMOJI.repeat(81), filters: {} });
    assert.equal(over.ok, false);
    assert.equal(over.code, 'bad_value');
    assert.equal(over.field, 'name');
  });
});

test('a dropped filter key is clipped by whole characters', () => {
  const inside = `${'k'.repeat(39)}${EMOJI}tail`;
  const after = `${'k'.repeat(40)}${EMOJI}`;
  const refused = normalizeFilters({ [inside]: 1, [after]: 1 });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'unknown_keys');
  assert.deepEqual(refused.dropped, [`${'k'.repeat(39)}${EMOJI}`, 'k'.repeat(40)]);
  for (const key of refused.dropped) {
    assert.equal(key.isWellFormed(), true, key);
    assert.equal(Array.from(key).length <= 40, true, key);
  }
});

test('plain text keeps its old cut', async () => {
  await withDir((dir) => {
    const store = createSegmentStore({ dataPath: dir, clock: () => NOW });
    const file = emailSegmentsPath(dir);
    mkdirSync(path.dirname(file), { recursive: true });
    const row = (id, name) => ({ id, name, filters: {}, createdAt: AT, updatedAt: AT });
    writeFileSync(file, JSON.stringify({
      version: 1,
      items: [
        row('seg_ascii', 'B'.repeat(90)),
        row('seg_bmp', '\u00F8'.repeat(90)),
        row('seg_padded', `  ${'C'.repeat(80)}  `),
      ],
    }));
    assert.equal(store.get('seg_ascii').segment.name, 'B'.repeat(80));
    assert.equal(store.get('seg_bmp').segment.name, '\u00F8'.repeat(80));
    assert.equal(store.get('seg_padded').segment.name, 'C'.repeat(80));
    assert.deepEqual(store.list().items.map((item) => item.name), ['B'.repeat(80), '\u00F8'.repeat(80), 'C'.repeat(80)]);
  });
});
