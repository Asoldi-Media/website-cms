import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { hasJargon } from '../scripts/jargon-check.mjs';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const nb = read('client/panels/email/nb.json');
const en = read('client/panels/email/en.json');

function response(status, body) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

const SETTINGS = {
  sender: { name: 'Nordlys Butikk', replyTo: 'post@example.no' },
  identity: { legalName: 'Nordlys Butikk AS', orgNumber: '999888777', address: 'Eksempelveien 1', email: 'hei@example.no' },
  consent: { mode: 'explicit', doubleOptIn: true },
  ownerNotifications: { checkoutStarted: 'off', dailyDigest: false },
  evidence: {},
  design: { accent: '#111827', accentText: '#ffffff', background: '#ffffff', text: '#111827', font: 'Georgia', radius: 8, footerText: '' },
  signup: {},
};

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.location = { hash: '#/', pathname: '/admin', search: '', href: 'http://localhost/admin#/' };
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const ui = await importJsx(`
  export { EmailSettingsPanel } from './client/panels/email/EmailSettingsPanel.jsx';
  export { CustomerEmailSection } from './client/panels/email/CustomerEmailSection.jsx';
  export { configureApi } from './client/api.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

function field(label) {
  const node = [...document.querySelectorAll('label')].find((el) => el.textContent.trim() === label);
  const id = node?.getAttribute('for');
  return id ? document.getElementById(id) : null;
}

function typeInto(el, value) {
  const proto = el.ownerDocument.defaultView.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onChange = propsKey && el[propsKey].onChange;
  if (onChange) onChange({ target: el, currentTarget: el });
  else el.dispatchEvent(new el.ownerDocument.defaultView.Event('input', { bubbles: true }));
}

function click(el) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onClick = propsKey && el[propsKey].onClick;
  if (onClick) onClick({ preventDefault() {}, target: el, currentTarget: el });
  else el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function later() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

async function until(pred, note = '') {
  for (let i = 0; i < 25; i += 1) {
    if (pred()) return true;
    await later();
  }
  assert.fail(note || (document.body.textContent || '').replace(/\s+/g, ' ').slice(0, 400));
}

function buttonByText(text) {
  return [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === text) || null;
}

let root = null;
async function render(Component, props) {
  if (root) {
    root.unmount();
    root = null;
  }
  const app = document.getElementById('app');
  app.replaceChildren();
  root = ui.createRoot(app);
  root.render(ui.h(Component, props));
  for (let i = 0; i < 20; i += 1) {
    await later();
    const text = document.body.textContent || '';
    if (!document.querySelector('[aria-busy="true"]') && text.trim()) return;
  }
}

function stub(handler) {
  const calls = [];
  ui.configureApi({
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return handler(String(url), init, calls);
    },
    toast: () => {},
    onUnauthorized: () => {},
    onFeatureOff: () => {},
  });
  return calls;
}

const ONE = [{ email: 'eier@example.no', status: 'confirmed' }];
const THREE = [
  { email: 'a@example.no', status: 'confirmed' },
  { email: 'b@example.no', status: 'confirmed' },
  { email: 'c@example.no', status: 'pending' },
];

describe('owner recipients and the customer email section', { concurrency: false }, () => {
  test('adding an owner recipient sends the old addresses plus the new one, and a fourth is refused before any request', async () => {
    let saved = null;
    const calls = stub((url, init) => {
      if (url.includes('/email/owner-recipients') && init?.method === 'PUT') {
        saved = JSON.parse(init.body);
        return response(200, [
          { email: 'eier@example.no', status: 'confirmed' },
          { email: 'ny@example.no', status: 'pending' },
        ]);
      }
      if (url.includes('/email/owner-recipients')) return response(200, { mode: 'engine', recipients: ONE });
      return response(200, SETTINGS);
    });
    await render(ui.EmailSettingsPanel, { ctx: { isOwner: true } });
    assert.equal(await until(() => (document.body.textContent || '').includes('eier@example.no')), true);
    assert.match(document.body.textContent, new RegExp(nb['email.recipientsConfirmed']));
    typeInto(field(nb['email.recipientsAddress']), 'ny@example.no');
    await later();
    click(buttonByText(nb['email.recipientsAdd']));
    assert.equal(await until(() => (document.body.textContent || '').includes('ny@example.no')), true);
    assert.deepEqual(saved, { emails: ['eier@example.no', 'ny@example.no'] });
    const row = [...document.querySelectorAll('li')].find((el) => el.textContent.includes('ny@example.no'));
    assert.ok(row);
    assert.match(row.textContent, new RegExp(nb['email.recipientsWaiting']));
    assert.equal(row.textContent.includes(nb['email.recipientsConfirmed']), false);

    const full = stub((url, init) => {
      if (url.includes('/email/owner-recipients') && init?.method === 'PUT') return response(500, { message: 'should not be called' });
      if (url.includes('/email/owner-recipients')) return response(200, { mode: 'engine', recipients: THREE });
      return response(200, SETTINGS);
    });
    await render(ui.EmailSettingsPanel, { ctx: { isOwner: true } });
    assert.equal(await until(() => (document.body.textContent || '').includes('c@example.no')), true);
    const before = full.length;
    typeInto(field(nb['email.recipientsAddress']), 'd@example.no');
    await later();
    click(buttonByText(nb['email.recipientsAdd']));
    await later();
    await later();
    const requests = full.length - before;
    assert.equal(requests, 0);
    assert.equal(full.some((hit) => hit.init?.method === 'PUT'), false);
  });

  test('the recipients card shows the engine-off text and a non-owner never calls the route', async () => {
    const calls = stub((url) => {
      if (url.includes('/email/owner-recipients')) return response(200, { mode: 'legacy', reason: 'no_email_block', recipients: [] });
      return response(200, SETTINGS);
    });
    await render(ui.EmailSettingsPanel, { ctx: { isOwner: true } });
    assert.equal(await until(() => (document.body.textContent || '').includes(nb['email.engineOff'])), true);
    assert.equal(buttonByText(nb['email.recipientsAdd']), null);

    calls.length = 0;
    await render(ui.EmailSettingsPanel, { ctx: { isOwner: false } });
    await later();
    assert.equal(calls.filter((hit) => hit.url.includes('/email/owner-recipients')).length, 0);
    assert.equal(calls.filter((hit) => hit.url.includes('/email/settings')).length, 0);
  });

  test('an employee sees the customer email evidence and no controls; no consent hides the evidence', async () => {
    const privacy = {
      eligibility: 'eligible',
      marketing: { status: 'granted', at: '2026-03-01T10:00:00.000Z', source: 'kasse', text: 'Ja, send meg nyheter' },
      evidence: { grade: 'form-label', formHeading: 'Bli med i klubben', button: 'Meld meg på', page: '/nyheter' },
      doubleOptIn: { required: true, sentAt: '2026-03-01T10:05:00.000Z', confirmedAt: '2026-03-01T11:00:00.000Z' },
      suppression: { scope: 'marketing', source: 'avmeldt', at: '2026-04-01T12:00:00.000Z' },
      automations: { welcomeSentAt: '2026-03-02T09:00:00.000Z', winbackSentAt: '2026-06-01T09:00:00.000Z' },
    };
    stub((url) => (url.includes('/privacy') ? response(200, privacy) : response(404, { message: 'nei' })));
    await render(ui.CustomerEmailSection, { ctx: { rank: 'employee', isOwner: false }, customerId: 'c1' });
    assert.equal(await until(() => (document.body.textContent || '').includes('Bli med i klubben')), true);
    const text = document.body.textContent || '';
    assert.match(text, /form-label/);
    assert.match(text, /Bli med i klubben/);
    assert.match(text, /Meld meg på/);
    assert.match(text, /\/nyheter/);
    assert.match(text, /kasse/);
    assert.match(text, new RegExp(nb['email.customerConfirmed']));
    assert.match(text, /avmeldt/);
    assert.match(text, new RegExp(nb['email.customerWelcome']));
    assert.match(text, new RegExp(nb['email.customerWinback']));
    assert.equal(document.querySelector('button, input, textarea, select'), null);
    assert.ok(document.querySelectorAll('[data-evidence-row]').length > 0);

    stub((url) => (url.includes('/privacy')
      ? response(200, { marketing: null, evidence: { grade: 'form-label', formHeading: 'Nyhetsbrev', button: 'Meld meg på', page: '/nyheter' }, doubleOptIn: { confirmedAt: '2026-02-01' } })
      : response(404, { message: 'nei' })));
    await render(ui.CustomerEmailSection, { ctx: { rank: 'employee', isOwner: false }, customerId: 'c1' });
    assert.equal(await until(() => (document.body.textContent || '').includes(nb['email.customerNoConsent'])), true);
    assert.equal(document.querySelectorAll('[data-evidence-row]').length, 0);
    assert.equal(document.querySelectorAll('[data-consent-row]').length, 0);
    assert.equal((document.body.textContent || '').includes('Nyhetsbrev'), false);
    assert.equal((document.body.textContent || '').includes('form-label'), false);
    assert.equal(document.querySelector('button, input, textarea, select'), null);
  });
});

test('new email texts share one key set and use plain words', () => {
  assert.deepEqual(Object.keys(nb).sort(), Object.keys(en).sort());
  const added = Object.keys(nb).filter((key) => key.startsWith('email.recipients') || key.startsWith('email.customer'));
  assert.ok(added.length > 0);
  for (const key of added) {
    assert.equal(typeof nb[key], 'string', key);
    assert.equal(typeof en[key], 'string', key);
    assert.equal(hasJargon(nb[key]), false, `nb ${key}`);
    assert.equal(hasJargon(en[key]), false, `en ${key}`);
    assert.equal(nb[key].includes('asoldi') || en[key].includes('asoldi'), false, key);
  }
});
