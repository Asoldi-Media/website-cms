import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { ROUTES } from '../client/app/routes.js';
import { hasJargon } from '../scripts/jargon-check.mjs';
import { eraseConfirmed } from '../client/panels/customers/erase.js';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const nb = read('client/panels/customers/nb.json');
const en = read('client/panels/customers/en.json');

const EMAIL = 'nora@example.no';

function routeById(id) {
  return ROUTES.find((route) => route.id === id);
}

function dictValues(dict) {
  const out = [];
  for (const value of Object.values(dict || {})) {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object') out.push(...dictValues(value));
  }
  return out;
}

test('eraseConfirmed is false for an empty or wrong address, and true for the same address in any case', () => {
  assert.equal(eraseConfirmed('', EMAIL), false);
  assert.equal(eraseConfirmed('   ', EMAIL), false);
  assert.equal(eraseConfirmed('kari@example.no', EMAIL), false);
  assert.equal(eraseConfirmed('  NORA@EXAMPLE.NO  ', EMAIL), true);
  assert.equal(eraseConfirmed(EMAIL, `  ${EMAIL.toUpperCase()}  `), true);
});

test('customer texts: same keys in both languages, no jargon, no plan word or client name', () => {
  assert.deepEqual(Object.keys(nb).sort(), Object.keys(en).sort());
  assert.ok(Object.keys(nb).length > 0);
  const banned = /wave|asoldi|damian|website maker|website creator|\bplan\b|ws\d/i;
  for (const [file, dict] of [['nb', nb], ['en', en]]) {
    for (const key of Object.keys(dict)) assert.doesNotMatch(key, banned, `${file} key ${key}`);
    for (const value of dictValues(dict)) {
      assert.equal(hasJargon(value), false, value);
      assert.doesNotMatch(value, banned, `${file}: ${value}`);
    }
  }
});

test('customer routes keep their ids, paths and feature', () => {
  const list = routeById('customers');
  const item = routeById('customers.item');
  assert.ok(list);
  assert.equal(list.id, 'customers');
  assert.equal(list.path, '/customers');
  assert.equal(list.feature, 'shop');
  assert.equal(list.screen, 'CustomersScreen');
  assert.ok(item);
  assert.equal(item.id, 'customers.item');
  assert.equal(item.path, '/customers/:id');
  assert.equal(item.feature, 'shop');
  assert.equal(item.screen, 'CustomersScreen');
  assert.match(String(list.load), /panels\/customers\/screens\.jsx/);
  assert.equal(String(list.load), String(item.load));
});

function response(status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const all = { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => all[String(name).toLowerCase()] ?? null },
    json: async () => (typeof body === 'string' ? JSON.parse(text) : JSON.parse(text)),
    text: async () => text,
    blob: async () => ({ text }),
  };
}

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
  export { CustomersScreen } from './client/panels/customers/screens.jsx';
  export { CustomersList } from './client/panels/customers/CustomersList.jsx';
  export { CustomerDrawer } from './client/panels/customers/CustomerDrawer.jsx';
  export { EraseDialog } from './client/panels/customers/EraseDialog.jsx';
  export { ImportDialog } from './client/panels/customers/ImportDialog.jsx';
  export { configureApi } from './client/api.js';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
  export { renderToStaticMarkup } from 'react-dom/server.node';
`);

ui.setLang('nb', { remember: false });

function typeInto(el, value) {
  const view = el.ownerDocument.defaultView;
  const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onChange = propsKey && el[propsKey].onChange;
  if (onChange) onChange({ target: el, currentTarget: el });
  else el.dispatchEvent(new view.Event('input', { bubbles: true }));
}

function click(el) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onClick = propsKey && el[propsKey].onClick;
  if (onClick) onClick({ preventDefault() {}, target: el, currentTarget: el });
  else el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function field(label) {
  const node = [...document.querySelectorAll('label')].find((el) => el.textContent.trim() === label);
  const id = node?.getAttribute('for');
  return id ? document.getElementById(id) : null;
}

function buttonByText(text, root = document) {
  return [...root.querySelectorAll('button')].find((el) => el.textContent.trim() === text);
}

async function until(fn, times = 30) {
  for (let i = 0; i < times; i += 1) {
    if (fn()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
}

let root = null;
const calls = [];

function stub(handler) {
  calls.length = 0;
  ui.configureApi({
    fetch: async (url, init) => {
      const hit = { url: String(url), method: init?.method || 'GET', body: init?.body, headers: init?.headers };
      calls.push(hit);
      return handler(hit);
    },
    toast: () => {},
    onUnauthorized: () => {},
    onFeatureOff: () => {},
  });
}

async function render(Component, props) {
  if (root) {
    root.unmount();
    root = null;
  }
  const app = document.getElementById('app');
  app.replaceChildren();
  document.body.querySelectorAll('[role="dialog"],[role="alertdialog"]').forEach((node) => node.remove());
  root = ui.createRoot(app);
  root.render(ui.h(Component, props));
  await until(() => (document.body.textContent || '').trim());
  return root;
}

function importCalls() {
  return calls.filter((hit) => hit.url.includes('/shop/admin/orders/import'));
}

const IMPORT_ANSWER = { dryRun: true, imported: 3, duplicates: 1, invalid: [{ row: 5, message: 'x' }] };

test('import posts one dry run only after the owner presses the button', async () => {
  stub(() => response(200, IMPORT_ANSWER));
  await render(ui.ImportDialog, { open: true, onClose() {}, onDone() {} });
  assert.equal(importCalls().length, 0, 'nothing is posted before the button');
  const csv = 'e-post\nnora@example.no';
  typeInto(field(nb['customers.importPaste']), csv);
  assert.equal(importCalls().length, 0, 'pasting is the choose step and still posts nothing');
  assert.equal(await until(() => {
    const button = buttonByText(nb['customers.importCheck']);
    return Boolean(button && !button.disabled);
  }), true);
  click(buttonByText(nb['customers.importCheck']));
  assert.equal(await until(() => importCalls().length === 1 && (document.body.textContent || '').includes(nb['customers.added'])), true, calls.map((hit) => hit.url).join(' | '));
  assert.equal(importCalls().length, 1);
  assert.match(importCalls()[0].url, /dryRun=1/);
  assert.equal(importCalls()[0].method, 'POST');
  assert.equal(importCalls()[0].body, csv);
  const text = document.body.textContent;
  assert.match(text, new RegExp(`${nb['customers.added']}\\s*3`));
  assert.match(text, new RegExp(`${nb['customers.skipped']}\\s*1`));
  assert.match(text, new RegExp(`${nb['customers.invalid']}\\s*1`));
  assert.match(text, /Rad 5: x/);
});

test('erase stays disabled until the address matches, then sends that typed value and shows a refused confirm', async () => {
  const message = 'Skriv e-postadressen en gang til for å bekrefte slettingen.';
  const erased = [];
  stub((hit) => {
    if (hit.method === 'POST' && hit.url.includes('/erase')) return response(400, { code: 'confirm_required', message });
    return response(200, {});
  });
  await render(ui.EraseDialog, { open: true, email: EMAIL, customerId: 'c1', onClose() {}, onErased() { erased.push(true); } });
  const confirm = () => buttonByText(nb['customers.eraseConfirm']);
  assert.equal(confirm().disabled, true);
  assert.match(confirm().outerHTML, /disabled/);
  typeInto(field(nb['customers.eraseAddress']), 'kari@example.no');
  assert.equal(await until(() => field(nb['customers.eraseAddress'])?.value === 'kari@example.no'), true);
  assert.equal(confirm().disabled, true, 'a different address keeps the button disabled');
  const typed = '  NORA@EXAMPLE.NO  ';
  typeInto(field(nb['customers.eraseAddress']), typed);
  assert.equal(await until(() => confirm() && !confirm().disabled), true);
  click(confirm());
  assert.equal(await until(() => calls.some((hit) => hit.method === 'POST' && hit.url.includes('/erase'))), true);
  const hit = calls.find((call) => call.method === 'POST' && call.url.includes('/erase'));
  assert.deepEqual(JSON.parse(hit.body), { confirm: typed });
  assert.equal(await until(() => (document.body.textContent || '').includes(message)), true);
  const banner = document.querySelector('[role="alert"]');
  assert.ok(banner);
  assert.match(banner.textContent, /Skriv e-postadressen en gang til/);
  assert.equal(erased.length, 0);
});

const CUSTOMER = {
  id: 'c1',
  name: 'Nora Eksempel',
  email: EMAIL,
  phone: '00000000',
  note: '',
  tags: [],
  orders: [],
  bookings: [],
  subscriptions: [],
};

function privacyWithEvidence() {
  return {
    eligibility: 'ok',
    marketing: { status: 'granted', at: '2026-02-01T10:00:00Z', source: 'kasse', text: 'Ja, send meg nyheter' },
    evidence: { label: 'Nyhetsbrev' },
    doubleOptIn: { required: true, sentAt: '2026-02-01T10:00:00Z', confirmedAt: '2026-02-01T11:00:00Z' },
  };
}

test('the consent section shows source and double confirmation, and no evidence rows without consent', async () => {
  stub((hit) => (hit.url.includes('/privacy') ? response(200, privacyWithEvidence()) : response(404, { message: 'nei' })));
  await render(ui.CustomerDrawer, { customer: CUSTOMER, open: true, isOwner: false, onClose() {}, onChanged() {} });
  assert.equal(await until(() => (document.body.textContent || '').includes('kasse')), true, document.body.textContent.slice(0, 400));
  assert.match(document.body.textContent, /kasse/);
  assert.match(document.body.textContent, new RegExp(nb['customers.optInConfirmed']));
  assert.match(document.body.textContent, /Ja, send meg nyheter/);
  assert.ok(document.querySelectorAll('[data-consent-row]').length > 0);

  stub((hit) => (hit.url.includes('/privacy') ? response(200, { marketing: null, evidence: { label: 'Nyhetsbrev' }, doubleOptIn: { confirmedAt: '2026-02-01' } }) : response(404, { message: 'nei' })));
  await render(ui.CustomerDrawer, { customer: CUSTOMER, open: true, isOwner: false, onClose() {}, onChanged() {} });
  assert.equal(await until(() => (document.body.textContent || '').includes(nb['customers.noConsent'])), true);
  assert.match(document.body.textContent, new RegExp(nb['customers.noConsent']));
  assert.equal(document.querySelectorAll('[data-consent-row]').length, 0);
  assert.equal(document.body.textContent.includes('Nyhetsbrev'), false);
});

const LIST_ROW = {
  id: 'c1',
  name: 'Nora Eksempel',
  email: EMAIL,
  orderCount: 2,
  totalSpentMinor: 15000,
  consent: { marketing: { status: 'granted' } },
};

test('the list static markup has the card layout and the filter chips; only the owner can import and export', () => {
  const props = { rows: [LIST_ROW], onOpen() {} };
  const owner = ui.renderToStaticMarkup(ui.h(ui.CustomersList, { ...props, isOwner: true }));
  assert.match(owner, /md:hidden/);
  assert.match(owner, /Nora Eksempel/);
  for (const key of ['customers.filterAll', 'customers.filterBuyers', 'customers.filterRepeat', 'customers.filterLapsed']) {
    assert.ok(owner.includes(nb[key]), key);
  }
  assert.ok(owner.includes(nb['customers.import']));
  assert.ok(owner.includes(nb['customers.export']));
  const staff = ui.renderToStaticMarkup(ui.h(ui.CustomersList, { ...props, isOwner: false }));
  assert.equal(staff.includes(nb['customers.import']), false);
  assert.equal(staff.includes(nb['customers.export']), false);
  assert.match(staff, /md:hidden/);
});

test('the list asks the server for one page and shows the rows', async () => {
  stub((hit) => (hit.url.includes('/shop/admin/customers') ? response(200, [LIST_ROW], { 'x-total-count': '4' }) : response(404, { message: 'nei' })));
  await render(ui.CustomersList, { isOwner: false, onOpen() {} });
  assert.equal(await until(() => (document.body.textContent || '').includes('Nora Eksempel')), true, document.body.textContent.slice(0, 300));
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url, 'http://cms.local');
  assert.equal(url.pathname, '/api/cms/shop/admin/customers');
  assert.equal(url.searchParams.get('page'), '1');
  assert.equal(url.searchParams.get('pageSize'), '50');
  assert.equal(url.searchParams.get('filter'), 'all');
  assert.equal(calls[0].method, 'GET');
});
