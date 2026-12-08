// Marketing panels: discounts, gift cards and subscriptions render from fixture data and keep the old calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { discountPayload, discountShareLink, emptyDiscount } from '../client/panels/marketing/discount-form.js';
import { adjustmentPayload, adjustmentProblem, canIssue, emptyIssue, issuePayload } from '../client/panels/marketing/giftcard-form.js';
import { cancelPayload } from '../client/panels/marketing/subscription-form.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const json = (file) => JSON.parse(read(file));

const NEW_FILES = [
  'client/panels/marketing/DiscountsPage.jsx',
  'client/panels/marketing/GiftcardsPage.jsx',
  'client/panels/marketing/SubscriptionsPage.jsx',
  'client/panels/marketing/discount-form.js',
  'client/panels/marketing/giftcard-form.js',
  'client/panels/marketing/subscription-form.js',
];

test('discount link, save body and gift card adjustment keep the old shapes', () => {
  assert.equal(discountShareLink('HOST10', 'http://shop.example.invalid'), 'http://shop.example.invalid/api/cms/discount/HOST10');
  assert.equal(discountShareLink('SOMMER 10', 'http://shop.example.invalid/'), 'http://shop.example.invalid/api/cms/discount/SOMMER%2010');
  const created = discountPayload(emptyDiscount());
  assert.equal(created.method, 'code');
  assert.equal(created.startsAt, '');
  assert.equal(created.endsAt, '');
  assert.equal(created.value, 10);
  const dated = discountPayload({ ...emptyDiscount(), startsAt: '2026-06-01T09:00', endsAt: '' });
  assert.equal(dated.startsAt, new Date('2026-06-01T09:00').toISOString());
  assert.equal(dated.endsAt, '');

  assert.equal(canIssue(emptyIssue()), false);
  assert.equal(canIssue({ amount: '250' }), true);
  assert.deepEqual(issuePayload({ amount: '250', recipientName: 'Kari', recipientEmail: 'kari@example.invalid', message: 'Hei' }), {
    amount: '250', recipientName: 'Kari', recipientEmail: 'kari@example.invalid', message: 'Hei',
  });
  assert.equal(adjustmentProblem('', '').reason, true);
  assert.equal(adjustmentProblem('0', 'feil').amount, true);
  assert.equal(adjustmentProblem('-20', '').reason, true);
  assert.equal(adjustmentProblem('-20', 'Feil beløp').amount, false);
  assert.equal(adjustmentProblem('-20', 'Feil beløp').reason, false);
  assert.deepEqual(adjustmentPayload(' -20 ', ' Feil beløp '), { adjust: '-20', reason: 'Feil beløp' });
  assert.deepEqual(cancelPayload(true), { atPeriodEnd: true });
  assert.deepEqual(cancelPayload(false), { atPeriodEnd: false });
});

test('the new pages have no alert, confirm, fetch or hex colour, and every text key exists in both languages', () => {
  const marketingNb = json('client/panels/marketing/nb.json');
  const marketingEn = json('client/panels/marketing/en.json');
  const shellNb = json('client/i18n/nb.json');
  const shellEn = json('client/i18n/en.json');
  const used = new Set();
  for (const file of NEW_FILES) {
    const src = read(file);
    assert.equal(src.includes('alert('), false, file);
    assert.equal(src.includes('confirm('), false, file);
    assert.equal(src.includes('fetch('), false, file);
    assert.equal(/\[#[0-9a-fA-F]{3,8}\]/.test(src), false, file);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false, file);
    for (const match of src.matchAll(/\bt\(\s*'([^']+)'/g)) used.add(match[1]);
  }
  assert.ok(used.size > 20);
  for (const key of used) {
    const nb = Object.hasOwn(marketingNb, key) || Object.hasOwn(shellNb, key);
    const en = Object.hasOwn(marketingEn, key) || Object.hasOwn(shellEn, key);
    assert.equal(nb, true, `nb ${key}`);
    assert.equal(en, true, `en ${key}`);
  }
  for (const prefix of ['discountPage.', 'giftcardPage.', 'subscriptionPage.']) {
    const nbKeys = Object.keys(marketingNb).filter((key) => key.startsWith(prefix)).sort();
    const enKeys = Object.keys(marketingEn).filter((key) => key.startsWith(prefix)).sort();
    assert.deepEqual(nbKeys, enKeys, prefix);
    assert.ok(nbKeys.length > 0, prefix);
  }
});

test('the shop screens use the new pages and leave bookings and reviews on the old panels', () => {
  const screens = read('client/panels/shop/screens.jsx');
  assert.equal(screens.includes('ShopDiscountsPanel'), false);
  assert.equal(screens.includes('ShopGiftcardsPanel'), false);
  assert.equal(screens.includes('ShopSubscriptionsPanel'), false);
  assert.equal(screens.includes('ShopBookingsPanel'), true);
  assert.equal(screens.includes('ShopReviewsPanel'), true);
  assert.match(screens, /export function DiscountsScreen/);
  assert.match(screens, /export function GiftcardsScreen/);
  assert.match(screens, /export function SubscriptionsScreen/);
  assert.match(read('client/panels/shop/ShopMarketingPanels.jsx'), /export function ShopDiscountsPanel/);
  assert.match(read('client/panels/shop/ShopMarketingPanels.jsx'), /export function ShopGiftcardsPanel/);
  assert.match(read('client/panels/shop/ShopOpsPanels.jsx'), /export function ShopSubscriptionsPanel/);
  assert.match(read('client/panels/shop/ShopOpsPanels.jsx'), /export function ShopBookingsPanel/);
  assert.match(read('client/panels/shop/ShopOpsPanels.jsx'), /export function ShopReviewsPanel/);
});

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.location = {
  hash: '#/marketing/discounts',
  pathname: '/admin',
  search: '',
  href: 'http://shop.example.invalid/admin',
  origin: 'http://shop.example.invalid',
};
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
  export { DiscountsPage } from './client/panels/marketing/DiscountsPage.jsx';
  export { GiftcardsPage } from './client/panels/marketing/GiftcardsPage.jsx';
  export { SubscriptionsPage } from './client/panels/marketing/SubscriptionsPage.jsx';
  export { DiscountsScreen } from './client/panels/shop/screens.jsx';
  export { configureApi } from './client/api.js';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

const writes = [];
function installClipboard() {
  writes.length = 0;
  const clipboard = { writeText: async (text) => { writes.push(text); } };
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, writable: true, value: clipboard });
}
installClipboard();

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

let root = null;
async function until(fn, times = 40) {
  for (let i = 0; i < times; i += 1) {
    if (fn()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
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
  assert.equal(await until(() => document.querySelector('[data-marketing]')), true);
}

function state() {
  return document.querySelector('[data-marketing]')?.getAttribute('data-state') || '';
}

function click(el) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onClick = propsKey && el[propsKey].onClick;
  if (onClick) onClick({ preventDefault() {}, target: el, currentTarget: el });
  else el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
}

async function typeInto(el, value) {
  const view = el.ownerDocument.defaultView;
  const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onChange = propsKey && el[propsKey].onChange;
  if (onChange) onChange({ target: el, currentTarget: el });
  else el.dispatchEvent(new view.Event('input', { bubbles: true }));
  await new Promise((resolve) => setImmediate(resolve));
}

function labeled(text) {
  const node = [...document.querySelectorAll('label')].find((el) => el.textContent.trim().replace(/\s*\*$/, '') === text);
  const id = node?.getAttribute('for');
  return id ? document.getElementById(id) : null;
}

function action(name, id) {
  const rootNode = id ? document.querySelector(`[data-id="${id}"]`) : document;
  return rootNode?.querySelector(`[data-action="${name}"]`) || null;
}

function dialogButton(label) {
  const node = document.querySelector('[role="alertdialog"]');
  if (!node) return null;
  return [...node.querySelectorAll('button')].find((el) => el.textContent.trim() === label) || null;
}

const DISCOUNT = {
  id: 'dc_1',
  method: 'code',
  code: 'HOST10',
  title: 'Høst',
  active: true,
  type: 'percent',
  value: 10,
  appliesTo: { productIds: [], categoryIds: [], excludeProductIds: [], excludeSale: false },
  minSubtotal: 0,
  tiers: [],
  bxgy: { buyQty: 2, buyProductIds: [], buyCategoryIds: [], getQty: 1, getProductIds: [], getCategoryIds: [], getPercent: 100, maxUses: 0 },
  startsAt: '',
  endsAt: '2026-12-01T00:00:00.000Z',
  usageLimit: 5,
  usageLimitPerEmail: 1,
  usedCount: 2,
  usedBy: {},
  combinesWith: { product: false, order: false, shipping: true },
};

const CARD = {
  id: 'gc_1',
  code: 'ABCD-EFGH-IJKL',
  currency: 'nok',
  initialMinor: 50000,
  balanceMinor: 20000,
  expiresAt: '2027-01-01T00:00:00.000Z',
  active: true,
  recipientName: 'Kari',
  recipientEmail: 'kari@example.invalid',
  message: 'Hei',
  orderId: 'ord_1',
  orderNumber: '1042',
  createdAt: '2026-01-01T00:00:00.000Z',
  ledger: [],
};

const SUB = {
  id: 'sub_1',
  status: 'active',
  cancelAtPeriodEnd: false,
  name: 'Kari',
  email: 'kari@example.invalid',
  lines: [{ quantity: 1, name: 'Kaffe' }],
  interval: 'month',
  intervalCount: 1,
  currentPeriodEnd: '2026-12-01T00:00:00.000Z',
  renewals: [],
  orderNumber: '1042',
};

function shopGet(hit, rows) {
  if (hit.url.includes('/products') || hit.url.includes('/categories')) return response(200, []);
  return response(200, rows);
}

test('discounts render empty, a list and an error, and the actions call the same routes', async () => {
  stub(() => new Promise(() => {}));
  await render(ui.DiscountsPage, { title: 'Rabatter', isOwner: true });
  assert.equal(state(), 'loading');

  stub((hit) => {
    if (hit.url.includes('/shop/admin/discounts') && hit.method === 'GET') return response(500, { message: 'Nede' });
    return shopGet(hit, []);
  });
  await render(ui.DiscountsPage, { title: 'Rabatter', isOwner: true });
  assert.equal(await until(() => state() === 'error'), true);
  assert.match(document.body.textContent, /Nede/);
  assert.equal(document.body.textContent.includes('Ingen rabatter'), false);

  stub((hit) => shopGet(hit, []));
  await render(ui.DiscountsScreen, { ctx: { isOwner: true }, title: 'Rabatter' });
  assert.equal(await until(() => state() === 'empty'), true);
  assert.match(document.body.textContent, /Ingen rabatter/);
  assert.ok(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/shop/admin/discounts')));
  assert.ok(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/products')));
  assert.ok(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/categories')));

  stub((hit) => {
    if (hit.method === 'POST' && hit.url.endsWith('/shop/admin/discounts')) return response(201, { id: 'dc_2' });
    if (hit.method === 'PUT') return response(200, { ...DISCOUNT, active: false });
    if (hit.method === 'DELETE') return response(200, { ok: true });
    return shopGet(hit, [DISCOUNT]);
  });
  await render(ui.DiscountsPage, { title: 'Rabatter', isOwner: true });
  assert.equal(await until(() => state() === 'list'), true);
  assert.match(document.body.textContent, /HOST10/);
  assert.match(document.body.textContent, /Brukt 2 av 5/);

  installClipboard();
  click(action('copy-link', 'dc_1'));
  assert.equal(await until(() => writes.length === 1), true);
  assert.equal(writes[0], 'http://shop.example.invalid/api/cms/discount/HOST10');

  click(action('new'));
  assert.equal(await until(() => labeled('Kode')), true);
  await typeInto(labeled('Kode'), 'host10');
  click(document.querySelector('[data-action="save"]'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'POST')), true);
  const posted = calls.find((hit) => hit.method === 'POST');
  assert.equal(posted.url.endsWith('/shop/admin/discounts'), true);
  const body = JSON.parse(posted.body);
  assert.equal(body.code, 'HOST10');
  assert.equal(body.method, 'code');
  assert.equal(body.type, 'percent');

  click(action('toggle', 'dc_1'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'PUT')), true);
  const toggled = calls.find((hit) => hit.method === 'PUT');
  assert.equal(toggled.url.includes('/shop/admin/discounts/dc_1'), true);
  assert.deepEqual(JSON.parse(toggled.body), { active: false });

  const beforeDelete = calls.filter((hit) => hit.method === 'DELETE').length;
  click(action('delete', 'dc_1'));
  assert.equal(await until(() => dialogButton('Avbryt')), true);
  click(dialogButton('Avbryt'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((hit) => hit.method === 'DELETE').length, beforeDelete);
  click(action('delete', 'dc_1'));
  assert.equal(await until(() => dialogButton('Slett')), true);
  click(dialogButton('Slett'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'DELETE' && hit.url.includes('/shop/admin/discounts/dc_1'))), true);

  stub((hit) => shopGet(hit, [DISCOUNT]));
  await render(ui.DiscountsPage, { title: 'Rabatter', isOwner: false });
  assert.equal(await until(() => state() === 'list'), true);
  assert.equal(action('delete', 'dc_1'), null);
  assert.equal(action('new'), null);
  assert.ok(action('copy-link', 'dc_1'));
  assert.match(document.body.textContent, /Bare eieren kan endre dette/);
});

test('gift cards render empty, a list and an error, and issue, adjust and resend keep their calls', async () => {
  stub(() => new Promise(() => {}));
  await render(ui.GiftcardsPage, { title: 'Gavekort', isOwner: true });
  assert.equal(state(), 'loading');

  stub((hit) => (hit.url.includes('/shop/admin/giftcards') ? response(500, { message: 'Nede' }) : response(404, { message: 'nei' })));
  await render(ui.GiftcardsPage, { title: 'Gavekort', isOwner: true });
  assert.equal(await until(() => state() === 'error'), true);
  assert.match(document.body.textContent, /Nede/);

  stub(() => response(200, []));
  await render(ui.GiftcardsPage, { title: 'Gavekort', isOwner: true });
  assert.equal(await until(() => state() === 'empty'), true);
  assert.match(document.body.textContent, /Ingen gavekort/);
  assert.ok(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/shop/admin/giftcards')));

  stub((hit) => {
    if (hit.method === 'POST' && hit.url.endsWith('/shop/admin/giftcards')) return response(201, { ...CARD, id: 'gc_2', code: 'NEW1-CODE-0000' });
    if (hit.method === 'POST' && hit.url.endsWith('/resend')) return response(200, { ok: true });
    if (hit.method === 'PUT') return response(200, CARD);
    return response(200, [CARD]);
  });
  await render(ui.GiftcardsPage, { title: 'Gavekort', isOwner: true });
  assert.equal(await until(() => state() === 'list'), true);
  assert.match(document.body.textContent, /ABCD-EFGH-IJKL/);
  assert.match(document.body.textContent, /kari@example\.invalid/);

  await typeInto(labeled('Beløp (kr)'), '250');
  await typeInto(labeled('Til (navn)'), 'Kari');
  await typeInto(labeled('Til (e-post, valgfri)'), 'kari@example.invalid');
  await typeInto(labeled('Hilsen'), 'Hei');
  assert.equal(await until(() => action('issue') && !action('issue').disabled), true);
  click(action('issue'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'POST' && hit.url.endsWith('/shop/admin/giftcards'))), true);
  assert.deepEqual(JSON.parse(calls.find((hit) => hit.method === 'POST').body), {
    amount: '250', recipientName: 'Kari', recipientEmail: 'kari@example.invalid', message: 'Hei',
  });
  assert.equal(await until(() => document.body.textContent.includes('NEW1-CODE-0000')), true);

  click(action('adjust', 'gc_1'));
  assert.equal(await until(() => labeled('Endring i kroner')), true);
  await typeInto(labeled('Endring i kroner'), '-20');
  click(document.querySelector('[data-action="save-adjust"]'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.some((hit) => hit.method === 'PUT'), false);
  assert.match(document.body.textContent, /Skriv en årsak/);
  await typeInto(labeled('Årsak'), 'Feil beløp');
  click(document.querySelector('[data-action="save-adjust"]'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'PUT')), true);
  const adjusted = calls.find((hit) => hit.method === 'PUT');
  assert.equal(adjusted.url.includes('/shop/admin/giftcards/gc_1'), true);
  assert.deepEqual(JSON.parse(adjusted.body), { adjust: '-20', reason: 'Feil beløp' });

  click(action('toggle', 'gc_1'));
  assert.equal(await until(() => calls.filter((hit) => hit.method === 'PUT').length > 1), true);
  const blocked = calls.filter((hit) => hit.method === 'PUT').at(-1);
  assert.deepEqual(JSON.parse(blocked.body), { active: false });

  click(action('resend', 'gc_1'));
  assert.equal(await until(() => dialogButton('Send på nytt')), true);
  click(dialogButton('Send på nytt'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'POST' && hit.url.includes('/shop/admin/giftcards/gc_1/resend'))), true);
  assert.equal(calls.find((hit) => hit.url.includes('/resend')).body, '{}');
});

test('subscriptions render empty, a list and an error, and pause and cancel use the cancel route', async () => {
  stub(() => new Promise(() => {}));
  await render(ui.SubscriptionsPage, { title: 'Abonnement', isOwner: true });
  assert.equal(state(), 'loading');

  stub(() => response(500, { message: 'Nede' }));
  await render(ui.SubscriptionsPage, { title: 'Abonnement', isOwner: true });
  assert.equal(await until(() => state() === 'error'), true);
  assert.match(document.body.textContent, /Nede/);

  stub(() => response(200, []));
  await render(ui.SubscriptionsPage, { title: 'Abonnement', isOwner: true });
  assert.equal(await until(() => state() === 'empty'), true);
  assert.match(document.body.textContent, /Ingen abonnement/);
  assert.ok(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/shop/admin/subscriptions')));

  stub((hit) => (hit.method === 'POST' ? response(200, { ...SUB, status: 'active' }) : response(200, [SUB])));
  await render(ui.SubscriptionsPage, { title: 'Abonnement', isOwner: true });
  assert.equal(await until(() => state() === 'list'), true);
  assert.match(document.body.textContent, /Kaffe/);
  assert.match(document.body.textContent, /kari@example\.invalid/);
  assert.ok(action('pause', 'sub_1'));
  assert.ok(action('end-period', 'sub_1'));
  assert.ok(action('end-now', 'sub_1'));

  click(action('pause', 'sub_1'));
  assert.equal(await until(() => dialogButton('Pause')), true);
  click(dialogButton('Avbryt'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.some((hit) => hit.method === 'POST'), false);
  click(action('pause', 'sub_1'));
  assert.equal(await until(() => dialogButton('Pause')), true);
  click(dialogButton('Pause'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'POST')), true);
  const paused = calls.find((hit) => hit.method === 'POST');
  assert.equal(paused.url.includes('/shop/admin/subscriptions/sub_1/cancel'), true);
  assert.deepEqual(JSON.parse(paused.body), { atPeriodEnd: true });

  click(action('end-now', 'sub_1'));
  assert.equal(await until(() => dialogButton('Avslutt nå')), true);
  click(dialogButton('Avslutt nå'));
  assert.equal(await until(() => calls.filter((hit) => hit.method === 'POST').length > 1), true);
  const ended = calls.filter((hit) => hit.method === 'POST').at(-1);
  assert.equal(ended.url.includes('/shop/admin/subscriptions/sub_1/cancel'), true);
  assert.deepEqual(JSON.parse(ended.body), { atPeriodEnd: false });

  stub(() => response(200, [SUB]));
  await render(ui.SubscriptionsPage, { title: 'Abonnement', isOwner: false });
  assert.equal(await until(() => state() === 'list'), true);
  assert.equal(action('pause', 'sub_1'), null);
  assert.equal(action('end-now', 'sub_1'), null);
  assert.match(document.body.textContent, /Bare eieren kan endre dette/);
});
