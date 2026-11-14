/** Wizard normalisation, validation, submit and the public view. */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import createCmsRoutes from '../server/routes.js';
import { normalizeWizard } from '../server/cms-spec-schema.js';
import { validateWizard } from '../server/wizards.js';
import { ALL_CMS_SLOTS, CMS_ATTRIBUTES } from '../server/capabilities.js';
import { listen, postJson } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/contracts/wizard.json', import.meta.url), 'utf8'));

function enable(dataPath) {
  const dir = path.join(dataPath, 'cms');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'features.json'), JSON.stringify({ rev: 1, enabled: { 'forms.wizard': true } }));
  writeFileSync(path.join(dir, 'wizards.json'), JSON.stringify([fixture.canonical.wizard]));
}

async function boot(dataPath) {
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath, siteKey: 'wizard-site' });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  const login = await postJson(`${base}/admin/login`, { username: 'admin', password: TEST_ADMIN_PASSWORD });
  return {
    base,
    token: login.data.token,
    router,
    close: () => { router.cms.scheduler.stop(); return new Promise((resolve) => server.close(resolve)); },
  };
}

test('a field-list wizard normalises to the fixture, and doing it twice changes nothing', () => {
  assert.equal(fixture.provenance.kind, 'contract-rule');
  const once = normalizeWizard(fixture.fieldList.wizard);
  assert.deepEqual(once, fixture.fieldList.expectNormalized);
  assert.deepEqual(normalizeWizard(once), once);
  assert.deepEqual(normalizeWizard(fixture.canonical.wizard), fixture.canonical.wizard);
  // Control: a normaliser that turns a contact key into a question does not match the fixture.
  const planted = { ...once, steps: [...once.steps, { id: 'details-message', question: 'message', type: 'text' }] };
  assert.notDeepEqual(planted, fixture.fieldList.expectNormalized);
  assert.ok(!once.steps.some((step) => /(^|-)(name|email|phone|message)$/.test(step.id)));
});

test('every invalid wizard reports its code, and an unreachable step is only a warning', () => {
  assert.ok(fixture.invalidWizards.length > 0);
  let ran = 0;
  for (const row of fixture.invalidWizards) {
    ran += 1;
    const result = validateWizard(row.wizard);
    assert.equal(result.ok, false, row.id);
    assert.ok(result.errors.includes(row.expect.code), `${row.id}: ${result.errors.join(',')}`);
  }
  assert.equal(ran, fixture.invalidWizards.length);
  const valid = validateWizard(fixture.canonical.wizard);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.warnings, []);
  const unreachable = validateWizard({
    id: 'wz_u',
    title: 'Unreachable',
    steps: [
      { id: 's1', question: 'One', type: 'single', options: [{ id: 'o1', label: 'A', next: 'final' }] },
      { id: 's2', question: 'Two', type: 'text', next: 'final' },
    ],
    final: { fields: ['email'], destination: { type: 'inbox', listId: '' }, submitText: 'Send' },
  });
  assert.equal(unreachable.ok, true);
  assert.ok(unreachable.warnings.includes('wizard-unreachable-step'));
});

test('submissions follow the fixture, the public wizard hides its destination, and the sixth submit is limited', async () => {
  process.env.NODE_ENV = 'test';
  const onDir = mkdtempSync(path.join(tmpdir(), 'wizard-on-'));
  const offDir = mkdtempSync(path.join(tmpdir(), 'wizard-off-'));
  const limitDir = mkdtempSync(path.join(tmpdir(), 'wizard-limit-'));
  enable(onDir);
  enable(limitDir);
  const on = await boot(onDir);
  const off = await boot(offDir);
  const limit = await boot(limitDir);
  const auth = { Authorization: `Bearer ${on.token}` };
  const seen = [];
  on.router.cms.events.subscribe('wizard-test', { handle: (event) => { if (event.type === 'form.submitted') seen.push(event); } });
  try {
    let ran = 0;
    for (const row of fixture.submissions) {
      ran += 1;
      if (row.id === 'feature-off') {
        const got = await fetch(`${off.base}/wizards/${row.wizardId}`);
        const posted = await postJson(`${off.base}/wizards/${row.wizardId}/submit`, { answers: [], fields: {}, hp: '' });
        const body = await got.json();
        assert.equal(got.status, row.expect.status);
        assert.equal(posted.status, row.expect.status);
        assert.equal(body.code, row.expect.code);
        assert.equal(posted.data.code, row.expect.code);
        const script = await fetch(`${off.base}/wizard-runtime.js`);
        assert.equal(script.status, 404);
        continue;
      }
      const before = await fetch(`${on.base}/submissions`, { headers: auth });
      const beforeRows = await before.json();
      const posted = await postJson(`${on.base}/wizards/${row.wizardId}/submit`, row.body);
      assert.equal(posted.status, row.expect.status, row.id);
      if (row.expect.code) assert.equal(posted.data.code, row.expect.code, row.id);
      const after = await fetch(`${on.base}/submissions`, { headers: auth });
      const afterRows = await after.json();
      if (row.expect.stored === 0) assert.equal(afterRows.length, beforeRows.length, row.id);
      if (row.expect.summary) {
        assert.deepEqual(afterRows[0].extra.answers, row.expect.summary);
        assert.equal(afterRows[0].sms, row.body.fields.phone);
        assert.equal(seen.at(-1)?.type, 'form.submitted');
      }
    }
    assert.equal(ran, fixture.submissions.length);
    assert.ok(ran > 0);

    const pub = await fetch(`${on.base}/wizards/wz_1`);
    const view = await pub.json();
    assert.equal(pub.status, 200);
    assert.equal(view.final.destination, undefined);
    assert.equal(JSON.stringify(view).includes('"destination"'), false);
    const stored = JSON.parse(readFileSync(path.join(onDir, 'cms', 'wizards.json'), 'utf8'))[0];
    assert.ok(stored.final.destination);
    assert.equal(stored.final.destination.type, 'inbox');

    const missing = await fetch(`${on.base}/wizards/missing`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'not-found');

    const limitAuthBody = fixture.submissions[0].body;
    for (let n = 1; n <= 5; n += 1) {
      const res = await postJson(`${limit.base}/wizards/wz_1/submit`, limitAuthBody);
      assert.equal(res.status, 200, `submit ${n}`);
    }
    const sixth = await postJson(`${limit.base}/wizards/wz_1/submit`, limitAuthBody);
    assert.equal(sixth.status, 429);
  }
  finally {
    await on.close();
    await off.close();
    await limit.close();
    rmSync(onDir, { recursive: true, force: true });
    rmSync(offDir, { recursive: true, force: true });
    rmSync(limitDir, { recursive: true, force: true });
  }
});

test('form.wizard and data-cms-wizard are appended and the previous order stays', () => {
  const slots = [...ALL_CMS_SLOTS];
  const attrs = Object.keys(CMS_ATTRIBUTES);
  assert.equal(slots.at(-1), 'form.wizard');
  assert.equal(slots.at(-2), 'legal.privacyNotice');
  assert.equal(attrs.at(-1), 'data-cms-wizard');
  assert.equal(attrs.at(-2), 'data-cms-privacy-line');
  const slotPrefix = slots.slice(0, -1);
  const attrPrefix = attrs.slice(0, -1);
  assert.deepEqual(ALL_CMS_SLOTS.slice(0, slotPrefix.length), slotPrefix);
  assert.deepEqual(Object.keys(CMS_ATTRIBUTES).slice(0, attrPrefix.length), attrPrefix);
  // Control: moving the new name earlier breaks the prefix.
  assert.notDeepEqual(['form.wizard', ...slotPrefix].slice(0, slotPrefix.length), slotPrefix);
  assert.notDeepEqual(['data-cms-wizard', ...attrPrefix].slice(0, attrPrefix.length), attrPrefix);
});
