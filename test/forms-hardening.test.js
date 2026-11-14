/** Round-1 review fixes: contact checks, unique step ids, wizard feedback, change-request edge cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { normalizeWizard } from '../server/cms-spec-schema.js';
import { checkContactFields, validateWizard, walkWizardPath } from '../server/wizards.js';
import { mountWizard } from '../server/wizard-runtime.js';
import { createChangeRequests, validateChangeRequest } from '../server/change-requests.js';

const base = {
  id: 'wz',
  title: 'T',
  steps: [{ id: 's1', question: 'Q', type: 'multi', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }],
  final: { fields: ['email', 'message'], destination: { type: 'inbox', listId: '' }, submitText: 'Send' },
};

test('contact fields: empty, malformed, oversized and stray keys are handled', () => {
  assert.equal(checkContactFields(base, {}).ok, false, 'no email and no phone');
  assert.equal(checkContactFields(base, { email: 'notanemail' }).ok, false);
  assert.equal(checkContactFields(base, { email: 'a@b.no', message: 'x'.repeat(4001) }).ok, false);
  assert.equal(checkContactFields(base, { email: { a: 1 } }).ok, false);
  const ok = checkContactFields(base, { email: 'a@b.no', message: 'hei', name: 'Ignored', phone: '123' });
  assert.equal(ok.ok, true);
  assert.equal(ok.contact.name, '', 'a key outside final.fields is ignored');
  assert.equal(ok.contact.sms, '');
  const phoneOnly = { ...base, final: { ...base.final, fields: ['phone'] } };
  assert.equal(checkContactFields(phoneOnly, { phone: '+47 123 45 678' }).ok, true);
  assert.equal(checkContactFields(phoneOnly, { phone: 'abc' }).ok, false);
});

test('a repeated option id in a multi answer is refused', () => {
  assert.equal(walkWizardPath(base, [{ stepId: 's1', optionIds: ['a', 'b'] }]).ok, true);
  assert.equal(walkWizardPath(base, [{ stepId: 's1', optionIds: ['a', 'a'] }]).ok, false);
});

test('a field-list wizard never normalises to duplicate, empty or final step ids', () => {
  const dup = normalizeWizard({ id: 'a', title: 't', steps: [{ id: 's1', fields: [{ key: 'svc', type: 'select', options: ['A'] }, { key: 'svc', type: 'select', options: ['B'] }] }] });
  assert.deepEqual(dup.steps.map((s) => s.id), ['s1-svc', 's1-svc-2']);
  const bare = normalizeWizard({ id: 'a', title: 't', steps: [{ fields: [{ key: '', type: 'text' }] }, { fields: [{ key: '', type: 'text' }] }, { id: 'final', fields: [{ key: '', type: 'text' }] }] });
  const ids = bare.steps.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => id && id !== 'final'));
  assert.ok(!validateWizard({ ...bare, final: base.final }).errors.includes('wizard-duplicate-step'));
  assert.deepEqual(normalizeWizard(dup), dup, 'idempotent');
});

function mount(wizard) {
  const { document } = parseHTML('<!doctype html><html><head></head><body><div data-cms-slot="form.wizard" data-cms-wizard="wz"></div></body></html>');
  mountWizard(document, { wizard, theme: { classes: { button: 'b', input: 'i' } } });
  return document;
}

test('the final form shows success, shows an error on 400 and 429, and blocks a double send', async () => {
  const real = globalThis.fetch;
  const calls = [];
  let status = 400;
  globalThis.fetch = (url, init) => { calls.push({ url, init }); return Promise.resolve({ ok: status < 300, status }); };
  try {
    const document = mount(base);
    const click = () => document.querySelector('[data-cms-slot="form.wizard"] button').dispatchEvent(new document.defaultView.Event('click'));
    click();
    assert.ok(document.querySelector('[data-cms-wizard-question]'), 'a multi step with nothing ticked does not advance');
    const box = document.querySelector('input[type="checkbox"]');
    box.setAttribute('checked', '');
    click();
    assert.ok(document.querySelector('form'), 'one option ticked moves on to the contact form');
    const form = document.querySelector('form');
    const send = () => form.dispatchEvent(new document.defaultView.Event('submit', { cancelable: true }));
    send();
    send();
    assert.equal(calls.length, 1, 'the button is disabled while sending');
    await new Promise((r) => setTimeout(r, 5));
    assert.match(document.querySelector('[data-cms-wizard-status]').textContent, /Kunne ikke sende/);
    assert.equal(form.querySelector('button[type="submit"]').disabled, false);
    status = 429;
    send();
    await new Promise((r) => setTimeout(r, 5));
    assert.match(document.querySelector('[data-cms-wizard-status]').textContent, /For mange/);
    status = 200;
    send();
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(document.querySelector('[data-cms-wizard-done]'), 'success line');
    assert.equal(document.querySelector('form'), null);
    assert.equal(calls.length, 3);
  }
  finally { globalThis.fetch = real; }
});

test('change requests: object fields and unsafe page addresses are refused', () => {
  const ok = { type: 'text', title: 'x', priority: 'normal' };
  assert.equal(validateChangeRequest(ok).ok, true);
  assert.equal(validateChangeRequest({ ...ok, title: { a: 1 } }).ok, false);
  assert.equal(validateChangeRequest({ ...ok, description: ['a'] }).ok, false);
  assert.equal(validateChangeRequest({ ...ok, pageUrl: '/a b' }).ok, false);
  assert.equal(validateChangeRequest({ ...ok, pageUrl: '/a\\b' }).ok, false);
  assert.equal(validateChangeRequest({ ...ok, pageUrl: '/ok/page' }).ok, true);
});

test('change requests: the list is fresh after intake, and fixable hub faults keep the queued request', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cr-fix-'));
  try {
    let items = [];
    let postStatus = 201;
    const fetchImpl = async (_url, init) => {
      if (init.method === 'POST') {
        if (postStatus === 201) items.push({ id: 'h1' });
        return { status: postStatus, json: async () => ({ id: 'h1' }) };
      }
      return { status: 200, json: async () => ({ items, quota: { used: items.length } }) };
    };
    const service = createChangeRequests({ dataPath: dir, hubUrl: 'http://hub.test', siteKey: 'k', fetchImpl, enabled: async () => true });
    const first = await service.list();
    assert.equal(first.body.items.length, 0);
    const made = await service.intake({ type: 'text', title: 'a', priority: 'normal' });
    assert.equal(made.status, 201);
    assert.equal((await service.list()).body.items.length, 1, 'the cache was cleared');
    for (const code of [401, 403, 404, 408]) {
      postStatus = code;
      const queued = await service.intake({ type: 'text', title: `q${code}`, priority: 'normal' });
      assert.equal(queued.status, 202, `${code} is queued`);
    }
    postStatus = 401;
    const kept = await service.flush();
    assert.equal(kept.sent, 0);
    assert.equal(kept.kept, 4, 'nothing dropped on a fixable fault');
    postStatus = 400;
    const dropped = await service.flush();
    assert.equal(dropped.kept, 4, 'rows are backed off, not yet due');
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
