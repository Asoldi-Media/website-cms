// Campaign codes, a draft from a post and the delivery estimate. A code is made per recipient when that
// mail renders, is single use and per address, and the row is found again on a retry. Nothing is made at queue time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateSystemTemplate } from '../server/email/brand-templates.js';
import { codeFieldsUsed, codeFieldsWithoutValue, codeSpec, discountIndex, draftFromPost, ensureRecipientCode, estimateDelivery, freshCode, HTML_CAP, mergeValuesForCode, sampleCodeValues, sweepExpiredCampaignCodes, SAMPLE_CODE } from '../server/email/campaign-codes.js';
import { createEmailCampaigns, emailCampaignsPath } from '../server/email/campaigns.js';
import { appendIntentRows, campaignIntentRow, createStepExecutor, emailIntentsPath, readIntents } from '../server/email/jobs.js';
import { renderEmail } from '../server/email/render.js';
import { createShopDb } from '../server/shop/db.js';
import { codeBlocker, normalizeDiscount } from '../server/shop/discounts.js';
import { toMinor } from '../server/shop/money.js';

const AT = '2026-06-01T12:00:00.000Z';
const NOW = Date.parse('2026-08-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ORIGIN = 'https://eksempel.example.invalid';
const IDENTITY = { legalName: 'Eksempel Handel AS', orgNumber: '999888777', address: 'Testveien 2, 0150 Oslo', email: 'post@example.invalid' };
const FILLER = 'Vi har samlet nyheter fra butikken denne uken, og her er en kort oversikt over det vi jobber med. ';

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-campaign-codes-'));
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

/** Campaign html that passes the quality gate in local mode: a body, the sender block and the unsubscribe link. */
function body(inner) {
  return `<h1>Nyheter</h1><p>${inner}</p><p>${FILLER.repeat(3)}</p><!--cms:footer-sender--><p>{{senderLegalName}} · {{senderOrgNumber}}<br>{{senderAddress}}</p><!--/cms:footer-sender--><p><a href="{{unsubscribeUrl}}">Meld deg av</a></p>`;
}

const CODES = { type: 'percent', value: 10, validDays: 14 };
const CODE_CAMPAIGN = { name: 'Høstkampanje', subject: 'Din kode {{discountCode}}', preheader: 'Gyldig til {{discountEnds}}', html: body('Koden din er {{discountCode}} og gjelder til {{discountEnds}}.'), listIds: ['list-news'], codes: CODES };

function contact(email, name = 'Kari Kunde') {
  const granted = { status: 'granted', at: AT, source: 'checkout', text: 'Ja takk, send meg nyheter', textHash: 'sha256:abc' };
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
    consent: { marketing: granted },
    emailState: { evidence: { grade: 'checkout', at: AT, textHash: 'sha256:abc' }, doubleOptIn: { required: false, confirmedAt: AT } },
    createdAt: AT,
    updatedAt: AT,
  };
}

function lead(email) {
  return { id: `lead_${email.split('@')[0].replace(/[^a-z0-9]/gi, 'x')}`, listId: 'list-news', email, name: 'Kari Kunde', marketingAccept: false, createdAt: AT, updatedAt: AT };
}

/** An in-memory shop: discount rows and the settings the code helpers read. `writes` counts the saves of the discount rows. */
function fakeShop({ currency = 'nok', seed = [] } = {}) {
  const rows = [...seed];
  const shop = {
    rows,
    writes: 0,
    origin: () => ORIGIN,
    db: {
      list: () => rows.map((row) => normalizeDiscount(row)),
      find: (_name, predicate) => rows.find(predicate) || null,
      upsert: (_name, row) => {
        const at = rows.findIndex((item) => item.id === row.id);
        if (at === -1)
          rows.push(row);
        else
          rows[at] = row;
        return row;
      },
      save: (_name, next) => {
        shop.writes += 1;
        rows.splice(0, rows.length, ...next);
      },
      getSettings: () => ({ currency }),
    },
  };
  return shop;
}

/** A discount row as the shop keeps it. An empty endsAt is a row with no end date. */
function discountRow(id, code, endsAt, extra = {}) {
  return normalizeDiscount({ id, method: 'code', code, title: 'Kampanjekode', type: 'percent', value: 10, usageLimit: 1, usageLimitPerEmail: 1, startsAt: AT, endsAt, ...extra });
}

/** An ISO time from epoch milliseconds. */
function iso(ms) {
  return new Date(ms).toISOString();
}

function fakeEngine({ suppressed = () => false } = {}) {
  const renderers = new Map();
  return {
    renderers,
    mode: () => ({ mode: 'local', reason: '' }),
    status: () => ({ emailConfig: { campaigns: { allowed: true, reason: '' } } }),
    registerRenderer(kind, spec) {
      renderers.set(kind, spec);
    },
    lease: { unfenced: (fn) => fn(), fenced: (_held, fn) => fn() },
    isSuppressed: (email) => suppressed(email) === true,
    secrets: { deriveKey: (purpose) => `key-${purpose}` },
    hub: {
      linked: false,
      async lint() {
        return { status: 200, body: { ok: true, claimsChecked: true } };
      },
    },
    async sendRendered() {
      return { status: 200, body: { ok: true } };
    },
  };
}

const emailState = {
  active: () => true,
  async renderContext() {
    return { name: 'Eksempel Handel', design: null, emailSettings: { language: 'nb' }, identity: IDENTITY };
  },
  async templateFor(key, ctx) {
    return generateSystemTemplate(key, { language: 'nb', siteName: ctx?.name || 'Eksempel Handel' });
  },
};

function makeCampaigns(dir, { customers = [], leads = [], shop = fakeShop(), engine = fakeEngine(), store = {} } = {}) {
  const campaigns = createEmailCampaigns({
    dataPath: dir,
    clock: () => NOW,
    engine,
    emailState,
    customers: { all: () => customers, get: (email) => customers.find((row) => row.email === email) || null },
    store: { getAllLeads: () => leads, ...store },
    shop,
    getSeed: () => ({ site: { domain: 'eksempel.example.invalid' } }),
  });
  return { campaigns, engine, shop };
}

/** Create and queue a campaign for the given recipients. */
async function queued(dir, { customers, leads, shop, campaign = CODE_CAMPAIGN }) {
  const made = makeCampaigns(dir, { customers, leads, shop });
  const created = await made.campaigns.create(campaign);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const sent = await made.campaigns.send(created.body.campaign.id, { now: NOW });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  return { ...made, id: created.body.campaign.id };
}

/**
 * A campaign with codes, its recipients queued and the campaign sending, as send() leaves them. send() renders the
 * mail for its check (that needs the HTML parser dependency), so this writes the same rows and status without the
 * check. The tick tests stub the render of the recipients (runTick).
 */
async function sendingWithoutCheck(dir, emails, shop) {
  const made = makeCampaigns(dir, { shop });
  const created = await made.campaigns.create(CODE_CAMPAIGN);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.campaign.id;
  appendIntentRows(dir, emails.map((email) => campaignIntentRow({ id: `c_${id}_${email.split('@')[0]}`, email, campaignId: id, dueAt: NOW, now: NOW })));
  const file = emailCampaignsPath(dir);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(data.items.find((item) => item.id === id), { status: 'sending', startedAt: iso(NOW), audienceCount: emails.length });
  writeFileSync(file, JSON.stringify(data));
  return { ...made, id };
}

/** Render the one queued step of a recipient, as the step runner does. */
async function renderOne(engine, dir, email, now = NOW) {
  const intent = readIntents(dir).items.find((row) => row.kind === 'campaign' && row.email === email);
  assert.ok(intent, `a queued row for ${email}`);
  const ctx = { now, mode: 'local', update: (mutate) => mutate(intent) };
  return engine.renderers.get('campaign').render(intent, intent.steps[0], ctx);
}

/**
 * One tick of the step executor, as the engine runs it: the due steps, then the campaign sweep. The hub send answers 200.
 * The render of a recipient is replaced by a stub that records the discount write count at each render (the real render
 * needs the HTML parser dependency, which this check does not load); the sweep, the finish and the executor are the real ones.
 * Returns { result, writesAtRender }.
 */
async function runTick(engine, dir, shop, now = NOW) {
  const writesAtRender = [];
  const campaign = engine.renderers.get('campaign');
  engine.renderers.set('campaign', {
    ...campaign,
    render: async (intent) => {
      writesAtRender.push(shop.writes);
      return { payload: { to: { email: intent.email }, subject: 'Din kode', html: '<p>Kode</p>', text: 'Kode', consent: {}, sender: {}, campaignId: intent.campaignId } };
    },
  });
  const executor = createStepExecutor({
    dataPath: dir,
    lease: { fenced: (_held, fn) => fn(), unfenced: (fn) => fn() },
    renderers: engine.renderers,
    featureCheck: async () => ({ effective: true }),
    send: async () => ({ status: 200, body: { ok: true, messageId: 'msg-test' } }),
  });
  const result = await executor.run({}, { now, mode: 'local' });
  return { result, writesAtRender };
}

/** A test id for a row: a hash of the campaign and the address, like the engine's keyed one. */
function rowIdFor(campaignId, email) {
  return `dc_${createHash('sha256').update(`${campaignId}\n${email}`).digest('hex').slice(0, 24)}`;
}

/** A fake code source: the codes in order, and the list of the ones asked for. */
function counted(codes) {
  const asked = [];
  return {
    asked,
    next: () => {
      asked.push(codes[asked.length]);
      return codes[asked.length - 1];
    },
  };
}

/** dd.mm.yyyy in Oslo time, as the mail shows the end date. */
function osloLabel(iso) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(iso));
  const pick = (type) => parts.find((part) => part.type === type).value;
  return `${pick('day')}.${pick('month')}.${pick('year')}`;
}

test('codeSpec accepts percent and fixed and refuses zero, over 100 percent, a non-integer fixed value and validDays outside 1 to 365', () => {
  assert.deepEqual(codeSpec({ type: 'percent', value: 10 }), { ok: true, spec: { type: 'percent', value: 10, validDays: 14 } });
  assert.deepEqual(codeSpec({ type: 'fixed', value: 5000, validDays: 30 }), { ok: true, spec: { type: 'fixed', value: 5000, validDays: 30 } });
  assert.equal(codeSpec({ type: 'percent', value: 100, validDays: 365 }).ok, true);
  assert.equal(codeSpec({ type: 'percent', value: 1, validDays: 1 }).ok, true);
  const refused = [
    [{ type: 'percent', value: 0 }, 'bad_value'],
    [{ type: 'percent', value: 101 }, 'bad_value'],
    [{ type: 'fixed', value: 0 }, 'bad_value'],
    [{ type: 'fixed', value: 50.5 }, 'bad_value'],
    [{ type: 'percent', value: 10, validDays: 0 }, 'bad_days'],
    [{ type: 'percent', value: 10, validDays: 366 }, 'bad_days'],
    [{ type: 'percent', value: 10, validDays: 2.5 }, 'bad_days'],
    [{ type: 'amount', value: 100 }, 'bad_type'],
    [null, 'bad_codes'],
    [Object.create(null), 'bad_type'],
  ];
  for (const [input, error] of refused) {
    const result = codeSpec(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.equal(result.error, error, JSON.stringify(input));
  }
});

test('a recipient code is single use, per email, valid for the set days, and combines with nothing', () => {
  const spec = codeSpec({ type: 'percent', value: 15, validDays: 21 }).spec;
  const shop = fakeShop();
  const made = ensureRecipientCode({ shop, campaignId: 'cmp_a', email: 'Kari@Example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: counted(['CAAAAAAA']).next });
  assert.equal(made.ok, true);
  const discount = made.discount;
  assert.equal(discount.id, rowIdFor('cmp_a', 'kari@example.invalid'));
  assert.equal(discount.id.includes('kari'), false, 'the row id holds no address');
  assert.equal(discount.method, 'code');
  assert.equal(discount.code, 'CAAAAAAA');
  assert.equal(discount.type, 'percent');
  assert.equal(discount.value, 15);
  assert.equal(discount.usageLimit, 1);
  assert.equal(discount.usageLimitPerEmail, 1);
  assert.equal(discount.usedCount, 0);
  assert.deepEqual(discount.usedBy, {});
  assert.deepEqual(discount.combinesWith, { product: false, order: false, shipping: false });
  assert.equal(discount.title, 'Kampanjekode', 'the title is the same for every campaign and names none');
  assert.equal(Date.parse(discount.startsAt), NOW);
  assert.equal(Date.parse(discount.endsAt), NOW + 21 * DAY);
  assert.equal(codeBlocker(discount, { email: 'kari@example.invalid', now: NOW }), '');
  assert.equal(codeBlocker(discount, { email: 'ola@example.invalid', now: NOW }), '', 'another address is not blocked by it');
  assert.match(codeBlocker(discount, { email: 'kari@example.invalid', now: NOW + 22 * DAY }), /utløpt/);
  assert.match(codeBlocker({ ...discount, usedBy: { 'kari@example.invalid': 1 } }, { email: 'kari@example.invalid', now: NOW }), /allerede brukt/);
  assert.match(codeBlocker({ ...discount, usedCount: 1 }, { email: 'ola@example.invalid', now: NOW }), /brukt opp/);
});

test('the same campaign and email always gives the same discount row and a second call makes no second row', () => {
  const spec = codeSpec(CODES).spec;
  const shop = fakeShop();
  const asked = counted(['CAAAAAAA', 'CBBBBBBB', 'CCCCCCCC']);
  const first = ensureRecipientCode({ shop, campaignId: 'cmp_b', email: 'kari@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: asked.next });
  const again = ensureRecipientCode({ shop, campaignId: 'cmp_b', email: 'Kari@example.invalid ', spec, now: NOW + DAY, rowId: rowIdFor, freshCode: asked.next });
  assert.equal(first.ok, true);
  assert.equal(again.discount.id, first.discount.id);
  assert.equal(again.discount.code, first.discount.code);
  assert.equal(shop.rows.length, 1, 'one row for the pair');
  assert.equal(asked.asked.length, 1, 'the second call draws no code');
  const other = ensureRecipientCode({ shop, campaignId: 'cmp_c', email: 'kari@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: asked.next });
  assert.notEqual(other.discount.id, first.discount.id, 'another campaign has its own row');
  assert.equal(shop.rows.length, 2);
});

test('a lapsed code nobody has used gets a new window on a later send, and a used one is kept', () => {
  const spec = codeSpec(CODES).spec;
  const shop = fakeShop();
  const first = ensureRecipientCode({ shop, campaignId: 'cmp_e', email: 'kari@example.invalid', spec, now: NOW - 30 * DAY, rowId: rowIdFor, freshCode: counted(['CEEEEEEE']).next });
  assert.equal(first.ok, true);
  const later = ensureRecipientCode({ shop, campaignId: 'cmp_e', email: 'kari@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: counted([]).next });
  assert.equal(later.ok, true);
  assert.equal(later.discount.code, 'CEEEEEEE', 'the same code');
  assert.equal(Date.parse(later.discount.endsAt), NOW + 14 * DAY, 'a new window of the set days');
  assert.equal(shop.rows.length, 1);
  shop.rows[0] = { ...shop.rows[0], usedCount: 1 };
  const spent = ensureRecipientCode({ shop, campaignId: 'cmp_e', email: 'kari@example.invalid', spec, now: NOW + 40 * DAY, rowId: rowIdFor, freshCode: counted([]).next });
  assert.equal(spent.ok, true);
  assert.equal(spent.discount.endsAt, later.discount.endsAt, 'a used code keeps its window');
});

test('two recipients of one campaign get different codes', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop();
    const customers = [contact('kari@example.invalid'), contact('ola@example.invalid', 'Ola Testesen')];
    const { engine } = await queued(dir, { customers, leads: customers.map((row) => lead(row.email)), shop });
    const first = await renderOne(engine, dir, 'kari@example.invalid');
    const second = await renderOne(engine, dir, 'ola@example.invalid');
    const codeOf = (result) => result.payload.subject.replace('Din kode ', '');
    assert.notEqual(codeOf(first), codeOf(second));
    assert.equal(shop.rows.length, 2);
  });
});

test('a taken code is retried and five collisions fail with code_taken', () => {
  const spec = codeSpec(CODES).spec;
  const retryShop = fakeShop({ seed: [normalizeDiscount({ id: 'dc_seed0', code: 'TAKEN001' })] });
  const retried = counted(['TAKEN001', 'FREE0001']);
  const once = ensureRecipientCode({ shop: retryShop, campaignId: 'cmp_d', email: 'kari@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: retried.next });
  assert.equal(once.ok, true);
  assert.equal(once.discount.code, 'FREE0001');
  assert.equal(retried.asked.length, 2);

  const taken = ['TAKEN001', 'TAKEN002', 'TAKEN003', 'TAKEN004', 'TAKEN005'];
  const shop = fakeShop({ seed: taken.map((code, i) => normalizeDiscount({ id: `dc_seed${i}`, code })) });
  const asked = counted([...taken, 'FREE0002']);
  const result = ensureRecipientCode({ shop, campaignId: 'cmp_d', email: 'kari@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: asked.next });
  assert.deepEqual(result, { ok: false, error: 'code_taken' });
  assert.equal(asked.asked.length, 5, 'five codes were asked for, then the helper stopped');
  assert.equal(shop.rows.length, taken.length, 'no row is made for a recipient who got no code');
});

test('codes are eight characters from the cart-recovery alphabet with a C prefix', () => {
  for (let i = 0; i < 50; i += 1)
    assert.match(freshCode(), /^C[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
});

test('a fixed code is stored in the major units the cart reads, so it comes back as the same minor amount', () => {
  const spec = codeSpec({ type: 'fixed', value: 5000 }).spec;
  const made = ensureRecipientCode({ shop: fakeShop(), campaignId: 'cmp_f', email: 'kari@example.invalid', spec, now: NOW, currency: 'nok', rowId: rowIdFor, freshCode: counted(['FIXED001']).next });
  assert.equal(made.ok, true);
  assert.equal(made.discount.type, 'amount');
  assert.equal(made.discount.value, 50);
  assert.equal(toMinor(made.discount.value, 'nok'), 5000);
  assert.deepEqual(mergeValuesForCode(made.discount), { discountCode: 'FIXED001', discountEnds: osloLabel(made.discount.endsAt) });
});

test('render fills discountCode and discountEnds for the recipient and creates the row only at render time', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop();
    const { engine, id } = await queued(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')], shop });
    assert.equal(shop.rows.length, 0, 'no discount row at queue time');
    const first = await renderOne(engine, dir, 'kari@example.invalid');
    assert.equal(shop.rows.length, 1, 'the row is made by render');
    const [row] = shop.rows;
    assert.match(first.payload.subject, new RegExp(`Din kode ${row.code}$`));
    assert.ok(first.payload.html.includes(`Koden din er ${row.code} og gjelder til ${osloLabel(row.endsAt)}.`));
    assert.equal(first.payload.html.includes('{{discountCode}}'), false);
    assert.equal(first.payload.html.includes('{{discountEnds}}'), false);
    // A retry of the same step finds the same row.
    const again = await renderOne(engine, dir, 'kari@example.invalid');
    assert.equal(again.payload.subject, first.payload.subject);
    assert.equal(shop.rows.length, 1);
    const campaign = await makeCampaigns(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')], shop }).campaigns.get(id);
    assert.equal(campaign.status, 200);
    assert.deepEqual(campaign.body.campaign.codes, CODES, 'the row shows the setting');
    assert.equal(JSON.stringify(campaign.body).includes(row.code), false, 'no code value is shown on the campaign');
  });
});

test('preview shows a sample code and creates no discount row', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop();
    const made = makeCampaigns(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')], shop });
    const coded = await made.campaigns.create(CODE_CAMPAIGN);
    const preview = await made.campaigns.preview(coded.body.campaign.id);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.sampleCode, SAMPLE_CODE);
    assert.equal(preview.body.count, 1);
    assert.equal(shop.rows.length, 0, 'a preview makes no row');
    assert.equal(sampleCodeValues(CODES, NOW).discountCode, SAMPLE_CODE);

    const plain = await made.campaigns.create({ name: 'Uten kode', subject: 'Nyhet', html: body('Hei'), listIds: ['list-news'] });
    const plainPreview = await made.campaigns.preview(plain.body.campaign.id);
    assert.equal(Object.hasOwn(plainPreview.body, 'sampleCode'), false);
  });
});

test('a campaign without codes renders exactly as before', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop();
    const html = body('Ingen kode i denne.');
    const { engine, id } = await queued(dir, {
      customers: [contact('kari@example.invalid')],
      leads: [lead('kari@example.invalid')],
      shop,
      campaign: { name: 'Vanlig', subject: 'Nyhet fra butikken', preheader: 'Kort forhåndsvisning', html, listIds: ['list-news'] },
    });
    const { payload } = await renderOne(engine, dir, 'kari@example.invalid');
    // The mail as the campaign builds it before codes existed: the same template, the same values, no code values.
    const expected = renderEmail({ subject: 'Nyhet fra butikken', preheader: 'Kort forhåndsvisning', html, kind: 'campaign' }, {
      kind: 'campaign',
      now: NOW,
      identity: IDENTITY,
      design: null,
      imageHosts: null,
      hubFooter: false,
      values: { firstName: 'Kari', fullName: 'Kari Kunde', shopName: 'Eksempel Handel', shopUrl: ORIGIN, email: 'kari@example.invalid', preheader: 'Kort forhåndsvisning' },
    });
    assert.equal(payload.subject, expected.subject);
    assert.equal(payload.html, expected.html);
    assert.equal(payload.text, expected.text);
    assert.equal(shop.rows.length, 0, 'no discount row for a campaign without codes');
    const stored = JSON.parse(readFileSync(emailCampaignsPath(dir), 'utf8')).items.find((row) => row.id === id);
    assert.equal(Object.hasOwn(stored, 'codes'), false, 'the stored row has no codes key');
  });
});

test('discountCode in a campaign without codes fails the lint', async () => {
  await withDir(async (dir) => {
    const made = makeCampaigns(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')] });
    const created = await made.campaigns.create({ name: 'Feil', subject: 'Kode {{discountCode}}', html: body('Din kode: {{discountCode}}'), listIds: ['list-news'] });
    const id = created.body.campaign.id;
    const sent = await made.campaigns.send(id, { now: NOW });
    assert.equal(sent.status, 422);
    assert.equal(sent.body.code, 'codes_missing');
    assert.deepEqual(sent.body.fields, ['discountCode']);
    assert.equal((await made.campaigns.get(id)).body.campaign.status, 'draft', 'the campaign stays a draft');
    assert.equal(existsSync(emailIntentsPath(dir)), false, 'nothing is queued');
    const testMail = await made.campaigns.testSend(id, { to: 'kari@example.invalid', now: NOW });
    assert.equal(testMail.status, 422);
    assert.equal(testMail.body.code, 'codes_missing');
    assert.deepEqual(codeFieldsWithoutValue({ html: '{{discountCode}} {{ discountEnds }}' }), ['discountCode', 'discountEnds']);
    assert.deepEqual(codeFieldsWithoutValue({ ...CODE_CAMPAIGN }), [], 'a campaign with codes has every value');
  });
});

test('a render failure on the code leaves the step unsent with the error recorded, never an empty code', async () => {
  await withDir(async (dir) => {
    // No shop at all: the code cannot be made.
    const noShop = await queued(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')], shop: null });
    const intent = readIntents(dir).items[0];
    const ctx = { now: NOW, mode: 'local', update: (mutate) => mutate(intent) };
    await assert.rejects(noShop.engine.renderers.get('campaign').render(intent, intent.steps[0], ctx), (error) => error?.code === 'no_shop');
    assert.equal(intent.steps[0].lastError, 'no_shop');
    assert.equal(intent.steps[0].result, 'pending', 'the step is not sent');
  });

  await withDir(async (dir) => {
    // A row that answers for every code but has no code of its own: the mail must not go out with an empty code.
    const blank = { rows: [], origin: () => ORIGIN, db: { find: () => ({ id: 'dc_blank', code: '' }), upsert: () => null, getSettings: () => ({ currency: 'nok' }) } };
    const made = await queued(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')], shop: blank });
    const intent = readIntents(dir).items[0];
    const ctx = { now: NOW, mode: 'local', update: (mutate) => mutate(intent) };
    await assert.rejects(made.engine.renderers.get('campaign').render(intent, intent.steps[0], ctx), (error) => error?.code === 'code_failed');
    assert.equal(intent.steps[0].lastError, 'code_failed');
  });
});

test('draftFromPost refuses draft, pending and scheduled posts and a missing title', () => {
  const post = { id: 'p1', title: 'Hjemmelaget suppe', slug: 'hjemmelaget-suppe', status: 'published', excerpt: 'En enkel oppskrift.', blocks: [{ type: 'text', text: '<p>Lag suppen.</p>' }] };
  for (const status of ['draft', 'pending', 'scheduled'])
    assert.deepEqual(draftFromPost({ ...post, status }, { origin: ORIGIN }), { ok: false, error: 'not_published' }, status);
  assert.deepEqual(draftFromPost(null, { origin: ORIGIN }), { ok: false, error: 'not_published' });
  assert.deepEqual(draftFromPost({ ...post, title: '   ' }, { origin: ORIGIN }), { ok: false, error: 'no_title' });
  const made = draftFromPost(post, { origin: ORIGIN });
  assert.equal(made.ok, true);
  assert.deepEqual(Object.keys(made.draft).sort(), ['html', 'name', 'preheader', 'subject']);
  assert.equal(made.draft.subject, 'Hjemmelaget suppe');
  assert.equal(made.draft.preheader, 'En enkel oppskrift.');
  assert.equal(made.draft.name, 'Hjemmelaget suppe');
});

test('draftFromPost escapes post text, builds an absolute link and stays under the html cap', () => {
  const hostile = { id: 'p2', title: 'Suppe <script>alert(1)</script> "fest" {{discountCode}}', slug: 'suppe-fest', status: 'published', excerpt: 'Hei <img src=x onerror="alert(2)"> & venner', blocks: [] };
  const made = draftFromPost(hostile, { origin: ORIGIN });
  assert.equal(made.ok, true);
  const { html, subject } = made.draft;
  assert.equal(/<script|<img|<style|<table/i.test(html), false, 'no script, style, image or table');
  assert.equal(/<[^>]*\son[a-z]+\s*=/i.test(html), false, 'no tag has an event attribute');
  assert.ok(html.includes('&#60;script&#62;'), 'the title is escaped');
  assert.ok(html.includes('&#34;fest&#34;'), 'quotes are escaped');
  assert.ok(html.includes('&#38; venner'), 'an ampersand is escaped');
  assert.equal(html.includes('{{discountCode}}'), false, 'a merge token in post text is not a merge field');
  assert.equal(subject.includes('{'), false, 'braces are taken out of the subject');
  assert.equal((html.match(/<a\s/g) || []).length, 1, 'one link, to the post');
  assert.ok(html.includes(`href="${ORIGIN}/blog/suppe-fest"`), 'the link is absolute and uses the blog page path');
  assert.ok(html.length < HTML_CAP);

  const long = draftFromPost({ ...hostile, title: 'x'.repeat(5000), excerpt: '<b>'.repeat(4000) }, { origin: ORIGIN });
  assert.equal(long.ok, true);
  assert.ok(long.draft.subject.length <= 150);
  assert.ok(long.draft.html.length <= HTML_CAP);

  const plainHttp = draftFromPost(hostile, { origin: 'http://eksempel.example.invalid' });
  assert.ok(plainHttp.draft.html.includes('href="http://eksempel.example.invalid/blog/suppe-fest"'), 'the same origin over http is allowed');
  for (const origin of ['javascript:alert(1)', 'ftp://eksempel.example.invalid', 'not a url', '', 'https://user:pw@eksempel.example.invalid']) {
    assert.deepEqual(draftFromPost(hostile, { origin }), { ok: false, error: 'bad_origin' }, origin);
  }
});

test('createFromPost makes a draft campaign through the normal create and returns post_not_found for an unknown post', async () => {
  await withDir(async (dir) => {
    const post = { id: 'p1', title: 'Hjemmelaget suppe', slug: 'hjemmelaget-suppe', status: 'published', excerpt: 'En enkel oppskrift.', blocks: [{ type: 'text', text: '<p>Lag suppen.</p>' }] };
    const draft = { ...post, id: 'p3', slug: 'utkast', status: 'draft' };
    const store = { getPostById: (id) => ({ p1: post, p3: draft })[id] || null, getPostBySlug: (slug) => (slug === 'hjemmelaget-suppe' ? post : null) };
    const { campaigns } = makeCampaigns(dir, { store });

    const byId = await campaigns.createFromPost({ postId: 'p1' });
    assert.equal(byId.status, 201, JSON.stringify(byId.body));
    assert.equal(byId.body.campaign.status, 'draft');
    assert.equal(byId.body.campaign.name, 'Hjemmelaget suppe');
    assert.equal(byId.body.campaign.subject, 'Hjemmelaget suppe');
    assert.deepEqual(byId.body.campaign.listIds, []);
    assert.equal(byId.body.campaign.segmentId, '');
    assert.match(byId.body.campaign.html, /href="https:\/\/eksempel\.example\.invalid\/blog\/hjemmelaget-suppe"/);

    const bySlug = await campaigns.createFromPost({ slug: 'hjemmelaget-suppe' });
    assert.equal(bySlug.status, 201);
    assert.equal(bySlug.body.campaign.name, 'Hjemmelaget suppe');

    assert.deepEqual(await campaigns.createFromPost({ postId: 'unknown' }), { ok: false, error: 'post_not_found' });
    assert.deepEqual(await campaigns.createFromPost({}), { ok: false, error: 'post_not_found' });
    assert.deepEqual(await campaigns.createFromPost({ postId: 'p3' }), { ok: false, error: 'not_published' });
    assert.equal((await campaigns.list()).body.items.length, 2, 'only the two drafts from published posts were made');
  });
});

test('estimateDelivery gives ceil(count/100) ticks of 5 minutes, flags a send that cannot finish within the hold, and says best case', () => {
  for (const [count, ticks] of [[0, 0], [1, 1], [100, 1], [101, 2], [2000, 20]]) {
    const timing = estimateDelivery({ count, now: NOW, holdMs: DAY });
    assert.equal(timing.ok, true);
    assert.equal(timing.ticks, ticks, `count ${count}`);
    assert.equal(timing.minutes, ticks * 5, `count ${count}`);
    assert.equal(timing.finishAt, new Date(NOW + ticks * 5 * 60_000).toISOString(), `count ${count}`);
    assert.equal(timing.withinHold, true);
    assert.equal(timing.bestCase, true, 'the estimate is best case, not a promise');
  }
  const zero = estimateDelivery({ count: 0, now: NOW, holdMs: DAY });
  assert.equal(zero.finishAt, new Date(NOW).toISOString());
  assert.equal(estimateDelivery({ count: 2000, now: NOW, holdMs: DAY }).minutes, 100);
  assert.equal(estimateDelivery({ count: 2000, now: NOW, holdMs: 60_000 }).withinHold, false, 'a send that cannot finish inside the hold is flagged');
  for (const count of [-1, 1.5, NaN, '5', undefined])
    assert.deepEqual(estimateDelivery({ count, now: NOW, holdMs: DAY }), { ok: false, error: 'bad_count' }, String(count));
  assert.equal(estimateDelivery({ count: 5, now: NOW }).ok, false, 'the hold is required');
});

test('estimate on the engine uses the audience of the campaign and writes nothing', async () => {
  await withDir(async (dir) => {
    const customers = [contact('a1@example.invalid'), contact('a2@example.invalid'), contact('a3@example.invalid')];
    const made = makeCampaigns(dir, { customers, leads: customers.map((row) => lead(row.email)) });
    const created = await made.campaigns.create({ name: 'Liste', subject: 'Nyhet', html: body('Hei'), listIds: ['list-news'] });
    const before = readFileSync(emailCampaignsPath(dir), 'utf8');
    const answer = await made.campaigns.estimate(created.body.campaign.id);
    assert.equal(answer.status, 200);
    assert.equal(answer.body.count, 3);
    assert.equal(answer.body.ticks, 1);
    assert.equal(answer.body.minutes, 5);
    assert.equal(answer.body.bestCase, true);
    assert.equal(readFileSync(emailCampaignsPath(dir), 'utf8'), before, 'the campaign file is unchanged');
    assert.equal(existsSync(emailIntentsPath(dir)), false, 'nothing is queued');
    assert.equal((await made.campaigns.estimate('missing')).status, 404);
  });
});

test('codes can be set and taken off on a draft only', async () => {
  await withDir(async (dir) => {
    const made = makeCampaigns(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')] });
    const created = await made.campaigns.create({ name: 'Oppdatering', subject: 'Nyhet', html: body('Hei'), listIds: ['list-news'] });
    const id = created.body.campaign.id;
    const set = await made.campaigns.update(id, { codes: { type: 'percent', value: 10 } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual(set.body.campaign.codes, { type: 'percent', value: 10, validDays: 14 });
    const refused = await made.campaigns.update(id, { codes: { type: 'percent', value: 0 } });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, 'bad_value');
    assert.equal(refused.body.field, 'codes');
    const off = await made.campaigns.update(id, { codes: null });
    assert.equal(off.status, 200);
    assert.equal(Object.hasOwn(off.body.campaign, 'codes'), false);
    await made.campaigns.update(id, { codes: CODES });
    assert.equal((await made.campaigns.send(id, { now: NOW })).status, 200);
    const late = await made.campaigns.update(id, { codes: null });
    assert.equal(late.status, 409);
    assert.equal(late.body.code, 'not_draft');
  });
});

test('codeSpec caps a fixed value at 100000000, needs a safe integer and takes only plain digit strings', () => {
  assert.equal(codeSpec({ type: 'fixed', value: 100_000_000 }).ok, true);
  for (const value of [100_000_001, 1e21, 1e300, Number.MAX_SAFE_INTEGER + 1, Infinity]) {
    const result = codeSpec({ type: 'fixed', value });
    assert.equal(result.ok, false, String(value));
    assert.equal(result.error, 'bad_value', String(value));
  }
  assert.equal(codeSpec({ type: 'fixed', value: '5000' }).spec.value, 5000, 'a plain digit string is read as a number');
  assert.equal(codeSpec({ type: 'percent', value: ' 10 ', validDays: '30' }).spec.validDays, 30);
  for (const value of ['1e2', '0x10', '+10', '-10', '1_0', '10abc', '', '  ']) {
    assert.equal(codeSpec({ type: 'percent', value }).ok, false, `value ${JSON.stringify(value)}`);
  }
  for (const validDays of ['1e1', '0x0A', '1e2']) {
    const result = codeSpec({ type: 'percent', value: 10, validDays });
    assert.equal(result.ok, false, `validDays ${JSON.stringify(validDays)}`);
    assert.equal(result.error, 'bad_days');
  }
});

test('a code never starts later than the wall clock, even when the send time is ahead of it', () => {
  const spec = codeSpec({ type: 'percent', value: 10, validDays: 14 }).spec;
  const ahead = Date.now() + 10 * DAY;
  const shop = fakeShop();
  const before = Date.now();
  const made = ensureRecipientCode({ shop, campaignId: 'cmp_future', email: 'kari@example.invalid', spec, now: ahead, rowId: rowIdFor, freshCode: counted(['CAAAAAAA']).next });
  assert.equal(made.ok, true);
  assert.ok(Date.parse(made.discount.startsAt) <= Date.now(), 'the window has opened');
  assert.ok(Date.parse(made.discount.startsAt) >= before - 1000);
  assert.equal(Date.parse(made.discount.endsAt), ahead + 14 * DAY, 'the end follows the send time');
  assert.equal(codeBlocker(made.discount, { email: 'kari@example.invalid', now: Date.now() }), '', 'the code works now');
});

test('send checks the mail with the sample code, so a mail made of code fields passes and one that is too short still fails', async () => {
  await withDir(async (dir) => {
    // Without a value the subject is empty and the text is far under the floor; with the sample code both pass.
    const fields = '{{discountCode}} '.repeat(30);
    const made = makeCampaigns(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')] });
    const html = `<p>${fields}</p><!--cms:footer-sender--><p>{{senderLegalName}} · {{senderOrgNumber}}<br>{{senderAddress}}</p><!--/cms:footer-sender--><p><a href="{{unsubscribeUrl}}">Meld deg av</a></p>`;
    const created = await made.campaigns.create({ name: 'Bare kode', subject: '{{discountCode}}', html, listIds: ['list-news'], codes: CODES });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const sent = await made.campaigns.send(created.body.campaign.id, { now: NOW });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
  });

  await withDir(async (dir) => {
    // A short mail with codes but no code field is still refused by the check.
    const made = makeCampaigns(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')] });
    const short = await made.campaigns.create({ name: 'Kort', subject: 'Nyhet', html: '<p>Hei</p>', listIds: ['list-news'], codes: CODES });
    const refused = await made.campaigns.send(short.body.campaign.id, { now: NOW });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'quality');
  });
});

test('a mail that fails the check at render time leaves no discount row', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop();
    const { engine, id } = await queued(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')], shop });
    // The campaign is edited after it was queued, to a mail that no longer passes the check.
    const file = emailCampaignsPath(dir);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.items.find((row) => row.id === id).html = '<p>{{discountCode}}</p>';
    writeFileSync(file, JSON.stringify(data));
    await assert.rejects(renderOne(engine, dir, 'kari@example.invalid'), (error) => error?.code === 'quality');
    assert.equal(shop.rows.length, 0, 'no row is left behind');
  });
});

test('a campaign with codes but no code field in the mail makes no discount row', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop();
    const { engine } = await queued(dir, {
      customers: [contact('kari@example.invalid')],
      leads: [lead('kari@example.invalid')],
      shop,
      campaign: { name: 'Uten felt', subject: 'Nyhet fra butikken', html: body('Ingen kode i denne.'), listIds: ['list-news'], codes: CODES },
    });
    const { payload } = await renderOne(engine, dir, 'kari@example.invalid');
    assert.equal(payload.subject, 'Nyhet fra butikken');
    assert.equal(shop.rows.length, 0, 'no row without a code field');
  });
});

test('a campaign row that lost its codes setting fails at render with codes_missing and makes no row', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop();
    const { engine, id } = await queued(dir, { customers: [contact('kari@example.invalid')], leads: [lead('kari@example.invalid')], shop });
    const file = emailCampaignsPath(dir);
    for (const damage of [(row) => { delete row.codes; }, (row) => { row.codes = { type: 'percent', value: 500 }; }]) {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      const row = data.items.find((item) => item.id === id);
      row.codes = CODES;
      damage(row);
      writeFileSync(file, JSON.stringify(data));
      const intent = readIntents(dir).items.find((item) => item.kind === 'campaign');
      const ctx = { now: NOW, mode: 'local', update: (mutate) => mutate(intent) };
      await assert.rejects(engine.renderers.get('campaign').render(intent, intent.steps[0], ctx), (error) => error?.code === 'codes_missing');
      assert.equal(intent.steps[0].lastError, 'codes_missing');
      assert.equal(intent.steps[0].result, 'pending', 'the step is not sent');
    }
    assert.equal(shop.rows.length, 0, 'no discount row');
  });
});

test('a {{#if discountCode}} block counts as a use of the code field', () => {
  assert.deepEqual(codeFieldsUsed({ html: '<p>{{#if discountCode}}Hei{{/if}}</p>' }), ['discountCode']);
  assert.deepEqual(codeFieldsUsed({ html: '{{ #if  discountEnds }}x{{/if}}' }), ['discountEnds']);
  assert.deepEqual(codeFieldsWithoutValue({ html: '{{#if discountCode}}Hei{{/if}}' }), ['discountCode']);
  assert.deepEqual(codeFieldsUsed({ html: '{{#if firstName}}Hei{{/if}}' }), []);
});

test('discountIndex needs db.list and keeps a row it is told of, so ensureRecipientCode reads nothing twice', () => {
  assert.equal(discountIndex({ find: () => null, upsert: () => null }), null);
  const reads = { list: 0, find: 0, upsert: 0 };
  const rows = [];
  const db = {
    list: () => { reads.list += 1; return rows.map((row) => normalizeDiscount(row)); },
    find: (_name, predicate) => { reads.find += 1; return rows.find(predicate) || null; },
    upsert: (_name, row) => { reads.upsert += 1; rows.push(row); return row; },
  };
  const shop = { db };
  const index = discountIndex(db);
  const spec = codeSpec({ type: 'percent', value: 10 }).spec;
  const codes = counted(['CINDEX01', 'CINDEX02']);
  const first = ensureRecipientCode({ shop, campaignId: 'cmp_i', email: 'a@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: codes.next, index });
  const second = ensureRecipientCode({ shop, campaignId: 'cmp_i', email: 'b@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: codes.next, index });
  const again = ensureRecipientCode({ shop, campaignId: 'cmp_i', email: 'a@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: codes.next, index });
  assert.deepEqual([first.ok, second.ok, again.ok], [true, true, true]);
  assert.equal(again.discount.code, first.discount.code, 'the same row is found again');
  assert.deepEqual(reads, { list: 1, find: 0, upsert: 2 });
  // A code the index knows is taken, so the next draw is used.
  const clash = ensureRecipientCode({ shop, campaignId: 'cmp_i', email: 'c@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: counted(['CINDEX01', 'CINDEX03']).next, index });
  assert.equal(clash.discount.code, 'CINDEX03');
  // An index of another db is ignored.
  const other = fakeShop();
  const viaOther = ensureRecipientCode({ shop: other, campaignId: 'cmp_i', email: 'a@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: counted(['COTHER01']).next, index });
  assert.equal(viaOther.discount.code, 'COTHER01');
  assert.equal(other.rows.length, 1);
});

test('300 recipients on the real shop db: one row each, read once, idempotent on a second render, amounts stored in major units', async () => {
  await withDir(async (dir) => {
    const db = createShopDb(dir);
    const calls = { list: 0, find: 0, upsert: 0 };
    const spied = {
      ...db,
      list: (name) => { calls.list += 1; return db.list(name); },
      find: (name, predicate) => { calls.find += 1; return db.find(name, predicate); },
      upsert: (name, row) => { calls.upsert += 1; return db.upsert(name, row); },
    };
    const shop = { origin: () => ORIGIN, db: spied };
    const count = 300;
    const people = Array.from({ length: count }, (_value, i) => contact(`kunde${i}@example.invalid`, `Kunde ${i}`));
    const campaign = { ...CODE_CAMPAIGN, codes: { type: 'fixed', value: 5001, validDays: 10 } };
    const { engine, id } = await queued(dir, { customers: people, leads: people.map((row) => lead(row.email)), shop, campaign });
    assert.equal(db.list('discounts').length, 0, 'no row at queue time');

    const subjects = new Map();
    for (const person of people)
      subjects.set(person.email, (await renderOne(engine, dir, person.email)).payload.subject);
    const rows = db.list('discounts');
    assert.equal(rows.length, count, 'one row for each recipient');
    assert.equal(new Set(rows.map((row) => row.code)).size, count, 'every code is different');
    for (const row of rows) {
      assert.equal(row.type, 'amount');
      assert.equal(row.value, 50.01);
      assert.equal(toMinor(row.value, 'nok'), 5001);
      assert.equal(row.title, 'Kampanjekode');
      assert.equal(row.title.includes('Høstkampanje'), false, 'the row names no campaign');
      assert.equal(row.usageLimit, 1);
    }
    for (const person of people)
      assert.equal(subjects.get(person.email), `Din kode ${rows.find((row) => row.id === rowIdOf(id, person.email)).code}`);
    // The rows were read about once, not twice for each recipient, and each new row cost one write.
    assert.equal(calls.upsert, count);
    assert.equal(calls.find, 0, 'no find of the discount rows per recipient');
    assert.ok(calls.list <= 20, `discount rows read ${calls.list} times`);

    // A second render of every step, here with a new engine so the rows are read fresh, finds the same rows.
    const before = new Map(rows.map((row) => [row.id, row.code]));
    const second = makeCampaigns(dir, { customers: people, leads: people.map((row) => lead(row.email)), shop });
    calls.list = 0;
    calls.find = 0;
    calls.upsert = 0;
    for (const person of people)
      assert.equal((await renderOne(second.engine, dir, person.email)).payload.subject, subjects.get(person.email));
    assert.equal(calls.upsert, 0, 'no write on a second render');
    assert.equal(db.list('discounts').length, count);
    for (const row of db.list('discounts'))
      assert.equal(row.code, before.get(row.id));
  });

  /** The row id the engine's keyed hash gives (the fake engine's key for the 'campaign-code' purpose). */
  function rowIdOf(campaignId, email) {
    return `dc_${createHmac('sha256', 'key-campaign-code').update(`${campaignId}\n${email}`).digest('hex').slice(0, 24)}`;
  }
});

test('the sweep removes a campaign code row that ended more than 30 days ago and keeps every row that does not qualify', () => {
  const ids = {
    old: rowIdFor('cmp_old', 'kari@example.invalid'),
    oldUsed: rowIdFor('cmp_old', 'ola@example.invalid'),
    recentUsed: rowIdFor('cmp_recent', 'kari@example.invalid'),
    exactlyGrace: rowIdFor('cmp_edge', 'kari@example.invalid'),
    undated: rowIdFor('cmp_undated', 'kari@example.invalid'),
    valid: rowIdFor('cmp_valid', 'kari@example.invalid'),
    shopMade: 'sh_0123456789abcdef01234567',
    cartRecoveryShaped: 'dc_0123456789abcdef',
  };
  const shop = fakeShop({
    seed: [
      discountRow(ids.old, 'CAAAAAAAA', iso(NOW - 31 * DAY)),
      discountRow(ids.oldUsed, 'CBBBBBBBB', iso(NOW - 45 * DAY), { usedCount: 1, usedBy: { 'ola@example.invalid': 1 } }),
      discountRow(ids.recentUsed, 'CCCCCCCCC', iso(NOW - 10 * DAY), { usedCount: 1 }),
      discountRow(ids.exactlyGrace, 'CDDDDDDDD', iso(NOW - 30 * DAY)),
      discountRow(ids.undated, 'CEEEEEEEE', ''),
      discountRow(ids.valid, 'CFFFFFFFF', iso(NOW + 5 * DAY)),
      // The same code shape with another id prefix, and the cart-recovery id shape (the prefix and 16 characters): neither is a campaign row.
      discountRow(ids.shopMade, 'CGGGGGGGG', iso(NOW - 60 * DAY)),
      discountRow(ids.cartRecoveryShaped, 'CHHHHHHHH', iso(NOW - 60 * DAY)),
    ],
  });
  assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW }), { removed: 2 });
  assert.equal(shop.writes, 1, 'the file is written once');
  assert.deepEqual(
    shop.rows.map((row) => row.id).sort(),
    [ids.recentUsed, ids.exactlyGrace, ids.undated, ids.valid, ids.shopMade, ids.cartRecoveryShaped].sort(),
  );
});

test('a sweep with no row old enough removes nothing and writes nothing, and an invalid now or grace removes nothing', () => {
  const young = rowIdFor('cmp_young', 'kari@example.invalid');
  const shop = fakeShop({ seed: [discountRow(young, 'CAAAAAAAA', iso(NOW - 3 * DAY))] });
  assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW }), { removed: 0 });
  assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW, index: discountIndex(shop.db) }), { removed: 0 });
  assert.equal(shop.writes, 0, 'no row goes, so the file is not written');

  const old = fakeShop({ seed: [discountRow(rowIdFor('cmp_old', 'kari@example.invalid'), 'CBBBBBBBB', iso(NOW - 400 * DAY))] });
  for (const now of [undefined, NaN, Infinity, '2026-08-15', new Date(NOW)])
    assert.deepEqual(sweepExpiredCampaignCodes({ shop: old, now }), { removed: 0 }, `now ${String(now)}`);
  assert.deepEqual(sweepExpiredCampaignCodes({ shop: old, now: NOW, graceDays: -1 }), { removed: 0 });
  assert.equal(old.rows.length, 1, 'the old row is still there');
  assert.equal(old.writes, 0);
});

test('on the real shop db the sweep removes the rows a campaign made past the grace and writes the file once', async () => {
  await withDir(async (dir) => {
    const db = createShopDb(dir);
    let saves = 0;
    const shop = { db: { ...db, save: (name, rows) => { saves += 1; return db.save(name, rows); } } };
    const spec = codeSpec(CODES).spec;
    // Rows made by the code helper itself: one made 50 days ago (ended 36 days ago), one made today (valid).
    const oldMade = ensureRecipientCode({ shop, campaignId: 'cmp_a', email: 'kari@example.invalid', spec, now: NOW - 50 * DAY, rowId: rowIdFor, freshCode: counted(['CAAAAAAAA']).next });
    const newMade = ensureRecipientCode({ shop, campaignId: 'cmp_b', email: 'kari@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: counted(['CBBBBBBBB']).next });
    assert.deepEqual([oldMade.ok, newMade.ok], [true, true]);
    assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW }), { removed: 1 });
    assert.equal(saves, 1);
    assert.deepEqual(db.list('discounts').map((row) => row.code), ['CBBBBBBBB']);
    assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW }), { removed: 0 });
    assert.equal(saves, 1, 'nothing left to remove, so no second write');
  });
});

test('after a sweep the tick index holds neither a removed row nor its code, so a recipient gets a new row', () => {
  const spec = codeSpec(CODES).spec;
  const id = rowIdFor('cmp_x', 'kari@example.invalid');
  const shop = fakeShop({ seed: [discountRow(id, 'CAAAAAAAA', iso(NOW - 40 * DAY))] });
  const index = discountIndex(shop.db);
  assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW, index }), { removed: 1 });
  assert.equal(index.byId.has(id), false, 'the row is gone from the index');
  assert.equal(index.codes.has('CAAAAAAAA'), false, 'its code is gone from the index');
  const made = ensureRecipientCode({ shop, campaignId: 'cmp_x', email: 'kari@example.invalid', spec, now: NOW, rowId: rowIdFor, freshCode: counted(['CBBBBBBBB']).next, index });
  assert.equal(made.ok, true);
  assert.equal(made.discount.code, 'CBBBBBBBB', 'a new code, not the removed row');
  assert.equal(shop.rows.length, 1);
});

test('a tick sends its recipients, then removes the old campaign code rows once, and a later tick with none old writes nothing', async () => {
  await withDir(async (dir) => {
    const goneId = rowIdFor('cmp_gone', 'gone@example.invalid');
    const keptId = rowIdFor('cmp_live', 'live@example.invalid');
    const shop = fakeShop({ seed: [discountRow(goneId, 'CGHNQRTVW', iso(NOW - 90 * DAY)), discountRow(keptId, 'CKKKKKKKK', iso(NOW + 14 * DAY))] });
    const { engine } = await sendingWithoutCheck(dir, ['kari@example.invalid', 'ola@example.invalid', 'per@example.invalid'], shop);
    const first = await runTick(engine, dir, shop);
    assert.equal(first.result.sent, 3, 'every recipient of the tick went out');
    assert.equal(first.result.failed, 0);
    assert.deepEqual(first.writesAtRender, [0, 0, 0], 'the sweep wrote nothing while the recipients were sent');
    assert.equal(shop.writes, 1, 'the sweep wrote the discount rows once, after the recipients');
    assert.deepEqual(shop.rows.map((row) => row.id), [keptId], 'the old row is gone and the valid one is kept');
    const second = await runTick(engine, dir, shop, NOW + 5 * 60_000);
    assert.equal(second.result.sent, 0);
    assert.equal(shop.writes, 1, 'nothing was old enough, so no second write');
  });
});

test('a sweep that fails at the end of a tick does not stop the tick sending its recipients, and logs one line with no address or code', async () => {
  await withDir(async (dir) => {
    const goneCode = 'CHNQRTWXY';
    const shop = fakeShop({ seed: [discountRow(rowIdFor('cmp_gone', 'gone@example.invalid'), goneCode, iso(NOW - 90 * DAY))] });
    shop.db.save = () => {
      throw Object.assign(new Error('the discount rows cannot be written'), { code: 'EROFS' });
    };
    const { campaigns, engine, id } = await sendingWithoutCheck(dir, ['kari@example.invalid', 'ola@example.invalid', 'per@example.invalid'], shop);
    const warned = [];
    const warn = console.warn;
    console.warn = (...parts) => {
      warned.push(parts.join(' '));
    };
    let result;
    try {
      ({ result } = await runTick(engine, dir, shop));
    }
    finally {
      console.warn = warn;
    }
    assert.equal(result.sent, 3, 'every recipient of the tick went out');
    assert.equal(result.failed, 0);
    assert.equal((await campaigns.get(id)).body.campaign.status, 'sent', 'the campaign still closes after the failed sweep');
    const lines = warned.filter((line) => line.includes('campaign code sweep'));
    assert.deepEqual(lines, ['[cms] The campaign code sweep failed (EROFS).']);
    const text = lines.join('\n');
    for (const secret of ['@', goneCode, 'cannot be written', 'kari', 'ola'])
      assert.equal(text.includes(secret), false, `the log line has no ${secret}`);
  });
});

test('a row that was extended or lost its end date in the file after the tick index was read is kept', () => {
  const id = rowIdFor('cmp_a', 'kari@example.invalid');
  for (const later of [iso(NOW + 10 * DAY), '']) {
    const shop = fakeShop({ seed: [discountRow(id, 'CAAAAAAAA', iso(NOW - 40 * DAY))] });
    const index = discountIndex(shop.db);
    // Another writer changes the row after the index was read: the sweep must read the file again before it writes.
    shop.rows[0] = discountRow(id, 'CAAAAAAAA', later);
    assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW, index }), { removed: 0 }, `end date ${later || 'cleared'}`);
    assert.equal(shop.rows.length, 1);
    assert.equal(shop.writes, 0);
  }
});

test('the sweep removes only a row with the exact id shape: 24 lower-case hex characters after the prefix', () => {
  const base = rowIdFor('cmp_c', 'kari@example.invalid');
  const shop = fakeShop({
    seed: [
      discountRow(`${base}a`, 'CAAAAAAAA', iso(NOW - 60 * DAY)),
      discountRow(`dc_${base.slice(3).toUpperCase().replace(/[0-9]/g, 'A')}`, 'CBBBBBBBB', iso(NOW - 60 * DAY)),
      discountRow(`dc_${'z'.repeat(24)}`, 'CCCCCCCCC', iso(NOW - 60 * DAY)),
    ],
  });
  assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW }), { removed: 0 });
  assert.equal(shop.rows.length, 3);
});

test('the sweep removes only a code of the campaign shape: a C prefix, eight characters of the alphabet, nothing else', () => {
  const shop = fakeShop({
    seed: [
      // A cart-recovery code (R prefix), a code one character too long, and a code with a character outside the alphabet.
      discountRow(rowIdFor('cmp_d', 'kari@example.invalid'), 'RAAAAAAAA', iso(NOW - 60 * DAY)),
      discountRow(rowIdFor('cmp_e', 'kari@example.invalid'), 'CAAAAAAAAA', iso(NOW - 60 * DAY)),
      discountRow(rowIdFor('cmp_f', 'kari@example.invalid'), 'CAAAAAAA1', iso(NOW - 60 * DAY)),
    ],
  });
  assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW }), { removed: 0 });
  assert.equal(shop.rows.length, 3);
});

test('a sweep with a grace that is not a finite number of days removes nothing', () => {
  const shop = fakeShop({ seed: [discountRow(rowIdFor('cmp_g', 'kari@example.invalid'), 'CAAAAAAAA', iso(NOW - 400 * DAY))] });
  for (const graceDays of [NaN, Infinity, -Infinity, '30', null])
    assert.deepEqual(sweepExpiredCampaignCodes({ shop, now: NOW, graceDays }), { removed: 0 }, `grace ${String(graceDays)}`);
  assert.equal(shop.rows.length, 1);
  assert.equal(shop.writes, 0);
});

test('the end-of-tick sweep is capped at the clock: a tick time ahead of it, or one that is not a number, removes nothing', async () => {
  await withDir(async (dir) => {
    const shop = fakeShop({ seed: [discountRow(rowIdFor('cmp_h', 'kari@example.invalid'), 'CAAAAAAAA', iso(NOW - 10 * DAY))] });
    const { engine } = makeCampaigns(dir, { shop });
    const sweep = engine.renderers.get('campaign').sweep;
    assert.equal(typeof sweep, 'function');
    sweep({ now: NOW + 60 * DAY, at: iso(NOW + 60 * DAY) });
    assert.equal(shop.rows.length, 1, 'a later time in the tick does not make a row that ended 10 days ago 30 days old');
    sweep({ now: Number.NaN });
    assert.equal(shop.rows.length, 1);
    assert.equal(shop.writes, 0);
  });
});
