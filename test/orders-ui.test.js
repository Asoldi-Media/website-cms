import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { ROUTES } from '../client/app/routes.js';
import { hasJargon } from '../scripts/jargon-check.mjs';
import { SEARCH_DELAY_MS, debounceValue } from '../client/panels/orders/debounce.js';
import { cancelRequest, noteRequest, orderErrorText, refundRequest, resendRequest, shipRequest } from '../client/panels/orders/order-requests.js';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const nb = read('client/panels/orders/nb.json');
const en = read('client/panels/orders/en.json');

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

test('order routes keep their paths and screens', () => {
  const orders = routeById('orders');
  const abandoned = routeById('orders.abandoned');
  const item = routeById('orders.item');
  assert.ok(orders);
  assert.equal(orders.path, '/orders');
  assert.equal(orders.screen, 'OrdersScreen');
  assert.ok(abandoned);
  assert.equal(abandoned.path, '/orders/abandoned');
  assert.equal(abandoned.screen, 'AbandonedScreen');
  assert.ok(item);
  assert.equal(item.path, '/orders/:id');
  assert.equal(item.screen, 'OrdersScreen');
});

test('order texts: same keys in both languages, no jargon, no plan word or client name', () => {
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

test('order requests match the drawer payloads, and a high refund amount is still sent', () => {
  const order = { id: 'o9', totalMinor: 10000 };
  const requests = [
    shipRequest(order, { carrier: 'Posten', trackingNumber: 'SPOR1', trackingUrl: 'https://example.no/spor', notify: true }),
    shipRequest(order, { carrier: '', trackingNumber: '', trackingUrl: '', notify: false }),
    refundRequest(order, { lines: { a: '1', b: '0', c: '' }, shipping: true, restock: true, reason: 'Knust', amount: '99999' }),
    refundRequest(order, { lines: { a: '2' }, shipping: false, restock: false, reason: '', amount: '' }),
    resendRequest(order, 'order'),
    resendRequest(order, 'shipped'),
    resendRequest(order, 'credit-note'),
    noteRequest(order, 'Ring i morgen'),
    cancelRequest(order),
  ];
  assert.ok(requests.length > 0);
  assert.deepEqual(requests[0], {
    method: 'POST', path: '/orders/o9/ship',
    body: { carrier: 'Posten', trackingNumber: 'SPOR1', trackingUrl: 'https://example.no/spor', notify: true },
  });
  assert.deepEqual(requests[1], {
    method: 'POST', path: '/orders/o9/ship',
    body: { carrier: '', trackingNumber: '', trackingUrl: '', notify: false },
  });
  assert.deepEqual(requests[2], {
    method: 'POST', path: '/orders/o9/refund',
    body: { lines: [{ key: 'a', quantity: 1 }], shipping: true, restock: true, reason: 'Knust', amount: '99999' },
  });
  assert.ok(Number(requests[2].body.amount) > order.totalMinor / 100, 'an amount above the paid total is sent');
  assert.deepEqual(requests[3], {
    method: 'POST', path: '/orders/o9/refund',
    body: { lines: [{ key: 'a', quantity: 2 }], shipping: false, restock: false, reason: '' },
  });
  assert.equal('amount' in requests[3].body, false);
  assert.deepEqual(requests[4], { method: 'POST', path: '/orders/o9/resend', body: { kind: 'order' } });
  assert.deepEqual(requests[5], { method: 'POST', path: '/orders/o9/resend', body: { kind: 'shipped' } });
  assert.deepEqual(requests[6], { method: 'POST', path: '/orders/o9/resend', body: { kind: 'credit-note' } });
  assert.deepEqual(requests[7], { method: 'POST', path: '/orders/o9/note', body: { text: 'Ring i morgen' } });
  assert.deepEqual(requests[8], { method: 'POST', path: '/orders/o9/cancel', body: {} });
  assert.equal(orderErrorText({ status: 400, message: 'Beløpet er over det som er betalt.' }), 'Beløpet er over det som er betalt.');
});

test('delay 0 keeps every keystroke; 350 ms keeps one', async (t) => {
  assert.equal(SEARCH_DELAY_MS, 350);
  const immediate = [];
  const pushNow = debounceValue((value) => immediate.push(value), 0);
  for (const ch of 'abcdef') pushNow(ch);
  assert.equal(immediate.length, 6, 'without debounce, six characters are six calls');

  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const waited = [];
    const push = debounceValue((value) => waited.push(value), SEARCH_DELAY_MS);
    for (const ch of 'abcdef') push(ch);
    assert.equal(waited.length, 0);
    t.mock.timers.tick(100);
    assert.equal(waited.length, 0);
    t.mock.timers.tick(250);
    assert.deepEqual(waited, ['f']);
  } finally {
    t.mock.timers.reset();
  }
});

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
  export { OrdersScreen, AbandonedScreen } from './client/panels/orders/screens.jsx';
  export { OrdersList, orderColumns } from './client/panels/orders/OrdersList.jsx';
  export { OrderDrawer } from './client/panels/orders/OrderDrawer.jsx';
  export { configureApi } from './client/api.js';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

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

function field(label) {
  const node = [...document.querySelectorAll('label')].find((el) => el.textContent.trim() === label);
  const id = node?.getAttribute('for');
  return id ? document.getElementById(id) : null;
}

async function until(fn, times = 30) {
  for (let i = 0; i < times; i += 1) {
    if (fn()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
}

const LINE = {
  key: 'p1|default', name: 'Bordlampe', variantLabel: '', kind: 'physical', quantity: 1, rate: 25,
  lineTotalMinor: 10000, fulfilledQty: 0, refundedQty: 0, sku: 'BL-1',
};

function orderFixture(over = {}) {
  return {
    id: 'o1',
    number: '1042',
    purchasedAt: '2026-03-02T11:00:00Z',
    paymentStatus: 'paid',
    paymentProvider: 'stripe',
    status: 'new',
    currency: 'NOK',
    totalMinor: 10000,
    refundedMinor: 0,
    shippingMinor: 0,
    discountMinor: 0,
    customerName: 'Kari Eksempel',
    customerEmail: 'kari@example.no',
    customerPhone: '',
    shippingAddress: { line: 'Eksempelveien 1', postal: '0150', city: 'Oslo', country: 'NO' },
    lines: [LINE],
    fulfillment: { status: 'unfulfilled', shipments: [] },
    taxLines: [{ rate: 25, taxMinor: 2000 }],
    events: [],
    refunds: [],
    documents: [],
    ...over,
  };
}

const LIST_ROW = {
  id: 'o1', number: '1042', customerName: 'Kari Eksempel', customerEmail: 'kari@example.no',
  purchasedAt: '2026-03-02T11:00:00Z', totalMinor: 10000, currency: 'NOK', paymentStatus: 'paid',
  fulfillment: { status: 'unfulfilled' }, status: 'new',
};

function listBody(row = LIST_ROW) {
  return { rows: [row], total: 1, counts: { all: 1, unfulfilled: 1, unpaid: 0 } };
}

let root = null;
const calls = [];

function stub(handler) {
  calls.length = 0;
  ui.configureApi({
    fetch: async (url, init) => {
      const hit = { url: String(url), method: init?.method || 'GET', body: init?.body };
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
  await until(() => !document.querySelector('[aria-busy="true"]') && (document.body.textContent || '').trim());
  return root;
}

function searchBox() {
  return document.querySelector('input[type="search"]');
}

test('six fast characters send one search after the first load', async (t) => {
  stub((hit) => {
    if (hit.url.includes('/shop/admin/orders')) return response(200, listBody());
    return response(404, { message: 'Fant ikke ordren.' });
  });
  await render(ui.OrdersList, { onOpen() {} });
  assert.equal(calls.length, 1, calls.map((c) => c.url).join(' | '));
  assert.equal(new URL(calls[0].url, 'http://cms.local').searchParams.get('limit'), '50');
  assert.equal(new URL(calls[0].url, 'http://cms.local').searchParams.get('q'), null);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const input = searchBox();
    assert.ok(input);
    let value = '';
    for (const ch of 'abcdef') {
      value += ch;
      typeInto(input, value);
    }
    t.mock.timers.tick(100);
    await until(() => false, 5);
    assert.equal(calls.length, 1, 'typing inside the quiet period must not search');
    t.mock.timers.tick(SEARCH_DELAY_MS - 100);
    assert.equal(await until(() => calls.length >= 2), true, calls.map((c) => c.url).join(' | '));
    assert.equal(calls.length, 2);
    const search = calls.filter((c) => new URL(c.url, 'http://cms.local').searchParams.get('q') === 'abcdef');
    assert.equal(search.length, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test('the list renders cards, a primary order number and no wide min-width', async () => {
  stub((hit) => (hit.url.includes('/shop/admin/orders') ? response(200, listBody()) : response(404, { message: 'nei' })));
  await render(ui.OrdersList, { onOpen() {} });
  const cols = ui.orderColumns((key) => key);
  assert.equal(cols.find((col) => col.primary)?.key, 'number');
  assert.ok(cols.some((col) => col.hideOnMobile));
  assert.equal(cols.find((col) => col.key === 'email')?.hideOnMobile, true);
  const card = [...document.querySelectorAll('ul')].find((ul) => (ul.getAttribute('class') || '').includes('md:hidden'));
  assert.ok(card, 'card container');
  assert.match(card.textContent, /1042/);
  assert.match(card.textContent, /Kari Eksempel/);
  assert.equal(card.textContent.includes('kari@example.no'), false, 'hideOnMobile column stays off the card');
  const wrap = document.querySelector('[data-orders-list]');
  assert.ok(wrap);
  const markup = `${wrap.getAttribute('class') || ''} ${wrap.innerHTML}`;
  const wide = markup.match(/min-w-\[(\d+)px\]/g) || [];
  for (const cls of wide) assert.ok(Number(cls.match(/\d+/)[0]) <= 390, cls);
});

test('a deep link opens the drawer on the order, with the list behind it', async () => {
  stub((hit) => {
    if (hit.url.includes('/shop/admin/orders')) return response(200, listBody());
    if (hit.url.includes('/orders/o1')) return response(200, orderFixture());
    return response(404, { message: 'Fant ikke ordren.' });
  });
  await render(ui.OrdersScreen, { ctx: { isOwner: true }, title: 'Ordrer', params: { id: 'o1' } });
  assert.equal(await until(() => document.querySelector('[role="dialog"]')), true);
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.match(dialog.textContent, /1042/);
  assert.match(document.body.textContent, /1042/);
  assert.ok(document.querySelector('a[href="#/orders/abandoned"]'));
});

test('a missing order shows a calm not-found banner and the list', async () => {
  const row = { ...LIST_ROW, id: 'o2', number: '2001' };
  stub((hit) => {
    if (hit.url.includes('/shop/admin/orders')) return response(200, listBody(row));
    return response(404, { message: 'Fant ikke ordren.' });
  });
  await render(ui.OrdersScreen, { ctx: { isOwner: true }, title: 'Ordrer', params: { id: 'gone' } });
  assert.match(document.body.textContent, /Fant ikke ordren/);
  assert.match(document.body.textContent, /2001/);
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

test('a refused refund is shown from the server message and the amount is still sent', async () => {
  const order = orderFixture();
  const message = 'Beløpet er over det som er betalt.';
  stub((hit) => {
    if (hit.method === 'POST' && hit.url.includes('/refund')) return response(400, { status: 400, message });
    return response(200, order);
  });
  await render(ui.OrderDrawer, { order, open: true, isOwner: true, onClose() {}, onChanged() {} });
  const refundButton = () => [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Refunder');
  assert.equal(refundButton().disabled, true);
  typeInto(field('Fritt beløp'), '99999');
  await until(() => refundButton() && !refundButton().disabled);
  assert.equal(refundButton().disabled, false);
  click(refundButton());
  assert.equal(await until(() => document.querySelector('[role="alertdialog"]')), true);
  const dialog = document.querySelector('[role="alertdialog"]');
  click([...dialog.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Refunder'));
  assert.equal(await until(() => calls.some((c) => c.method === 'POST' && c.url.includes('/refund'))), true);
  const hit = calls.find((c) => c.method === 'POST' && c.url.includes('/refund'));
  const body = JSON.parse(hit.body);
  assert.equal(body.amount, '99999');
  assert.deepEqual(body, refundRequest(order, { lines: {}, shipping: false, restock: true, reason: '', amount: '99999' }).body);
  assert.equal(await until(() => (document.body.textContent || '').includes(message)), true);
  const banner = document.querySelector('[role="alert"]');
  assert.ok(banner);
  assert.match(banner.textContent, /Beløpet er over det som er betalt/);
});
