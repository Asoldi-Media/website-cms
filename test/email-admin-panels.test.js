import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { featuresFromLegacy, navGroups, routeAccess, settingsSections } from '../client/app/access.js';
import { ROUTES } from '../client/app/routes.js';
import { hasJargon } from '../scripts/jargon-check.mjs';
import { contrastRatio, lowContrast } from '../client/panels/email/contrast.js';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const nb = read('client/panels/email/nb.json');
const en = read('client/panels/email/en.json');

const EMAIL_FEATURE = ['email.newsletter', 'email.campaigns'];
const WITH_EMAIL = { rank: 'admin', effective: new Set(['email', ...EMAIL_FEATURE]) };

function routeById(id) {
  return ROUTES.find((route) => route.id === id);
}

test('marketing.overview and settings.email are the two email routes', () => {
  const overview = routeById('marketing.overview');
  const settings = routeById('settings.email');
  assert.ok(overview);
  assert.equal(overview.path, '/marketing/overview');
  assert.equal(overview.group, 'marketing');
  assert.deepEqual(overview.feature, EMAIL_FEATURE);
  assert.equal(overview.owner, false);
  assert.equal(overview.label, 'nav.emailOverview');
  assert.equal(overview.screen, 'EmailOverviewScreen');
  assert.equal(overview.nav, true);
  assert.equal(overview.tab, 'marketing');

  assert.ok(settings);
  assert.equal(settings.path, '/settings/email');
  assert.equal(settings.group, 'settings');
  assert.equal(settings.feature, 'email');
  assert.equal(settings.owner, true);
  assert.equal(settings.label, 'settings.email');
  assert.equal(settings.screen, 'EmailSettingsScreen');
  assert.equal(settings.nav, true);
  assert.equal(overview.load, settings.load);

  assert.equal(routeAccess(settings, WITH_EMAIL), 'ok');
  assert.equal(routeAccess(settings, { ...WITH_EMAIL, rank: 'employee' }), 'forbidden');
  assert.equal(routeAccess(settings, { ...WITH_EMAIL, rank: 'writer' }), 'forbidden');

  const noEmail = { rank: 'admin', effective: featuresFromLegacy({ features: { users: true, ecommerce: true } }, {}).effective };
  assert.equal(noEmail.effective.has('email'), false);
  assert.equal(routeAccess(overview, noEmail), 'off');
  assert.equal(routeAccess(settings, noEmail), 'off');
  const ids = navGroups(noEmail).flatMap((group) => group.items.map((item) => item.id));
  assert.ok(!ids.includes('marketing.overview'));
  assert.ok(!settingsSections(noEmail).some((item) => item.id === 'settings.email'));
});

test('the email screens module exports both screens', async () => {
  const mod = await importJsx(`
    export { EmailSettingsScreen, EmailOverviewScreen } from './client/panels/email/screens.jsx';
  `);
  assert.equal(typeof mod.EmailSettingsScreen, 'function');
  assert.equal(typeof mod.EmailOverviewScreen, 'function');
});

test('contrast: black on white is 21, white on white is 1, a pale accent with white text is low', () => {
  assert.equal(contrastRatio('#000000', '#ffffff'), 21);
  assert.equal(contrastRatio('#000', '#fff'), 21);
  assert.equal(contrastRatio('#ffffff', '#ffffff'), 1);
  assert.equal(contrastRatio('nope', '#ffffff'), null);
  assert.equal(contrastRatio('#ffd60a', '#xyz'), null);
  const pale = ['#ffffff', '#ffd60a'];
  assert.equal(lowContrast(...pale), true, 'pale accent with white text is low contrast');
  const alwaysFalse = () => false;
  assert.equal(alwaysFalse(...pale), false);
  assert.notEqual(lowContrast(...pale), alwaysFalse(...pale), 'a function that always returns false fails the pale-accent case');
  assert.equal(lowContrast('#000000', '#ffffff'), false);
});

const SETTINGS = {
  sender: { name: 'Nordlys Butikk', replyTo: 'post@example.no' },
  identity: { legalName: 'Nordlys Butikk AS', orgNumber: '999888777', address: 'Eksempelveien 1', email: 'hei@example.no' },
  consent: { mode: 'explicit', doubleOptIn: true },
  ownerNotifications: { checkoutStarted: 'off', dailyDigest: false },
  evidence: { checkout: 'Samtykke lagret 2026-01-02' },
  design: { accent: '#111827', accentText: '#ffffff', background: '#ffffff', text: '#111827', font: 'Georgia', radius: 8, footerText: 'Nordlys' },
  signup: { cooldownDays: 7, maxUnconfirmedSends: 2, alertPerDay: 30, pauseAbovePerDay: 100, minFillSeconds: 3 },
  meta: { rev: 3 },
};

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
  export { EmailSettingsPanel } from './client/panels/email/EmailSettingsPanel.jsx';
  export { EmailOverviewPanel } from './client/panels/email/EmailOverviewPanel.jsx';
  export { configureApi } from './client/api.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

function field(label) {
  const node = [...document.querySelectorAll('label')].find((el) => el.textContent.trim() === label);
  const id = node?.getAttribute('for');
  return id ? document.getElementById(id) : null;
}

// The dispatched event's target is gone by the time React reads it here, so the prop is called directly.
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

/** Wait until the panel has painted and left its loading placeholder. */
async function waitUntilReady() {
  for (let i = 0; i < 20; i += 1) {
    await later();
    const text = document.body.textContent || '';
    if (!document.querySelector('[aria-busy="true"]') && text.trim()) return;
  }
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
  await waitUntilReady();
  return root;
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

function settingsHandler(settings) {
  return (url, init) => {
    if (init?.method === 'PUT') return response(200, { ...settings, sender: { ...settings.sender, ...JSON.parse(init.body).sender } });
    return response(200, settings);
  };
}

test('the settings panel shows sender and identity, and warns only when accent text is hard to read', async () => {
  const calls = stub(settingsHandler(SETTINGS));
  await render(ui.EmailSettingsPanel, { ctx: { isOwner: true } });
  assert.ok(field('Navn'), document.body.textContent.replace(/\s+/g, ' ').slice(0, 500));
  assert.equal(field('Navn').value, 'Nordlys Butikk');
  assert.equal(field('Svaradresse').value, 'post@example.no');
  assert.equal(field('Juridisk navn').value, 'Nordlys Butikk AS');
  assert.equal(field('Organisasjonsnummer').value, '999888777');
  assert.equal(field('Adresse').value, 'Eksempelveien 1');
  assert.equal(field('Kontaktadresse').value, 'hei@example.no');
  assert.equal(document.body.textContent.includes(nb['email.contrastWarning']), false);
  assert.ok(calls.some((call) => call.url.includes('/email/settings') && call.init.method === 'GET'));

  const pale = { ...SETTINGS, design: { ...SETTINGS.design, accent: '#ffd60a', accentText: '#ffffff' } };
  stub(settingsHandler(pale));
  await render(ui.EmailSettingsPanel, { ctx: { isOwner: true } });
  assert.ok(document.body.textContent.includes(nb['email.contrastWarning']));
});

test('a non-owner sees the only-owner note and does not call /email/settings', async () => {
  const calls = stub(() => response(500, { message: 'should not be called' }));
  await render(ui.EmailSettingsPanel, { ctx: { isOwner: false } });
  assert.ok(document.body.textContent.includes(nb['email.onlyOwner']));
  assert.equal(calls.filter((call) => call.url.includes('/email/settings')).length, 0);
});

test('saving a new sender name sends only the sender part', async () => {
  const calls = stub(settingsHandler(SETTINGS));
  await render(ui.EmailSettingsPanel, { ctx: { isOwner: true } });
  typeInto(field('Navn'), 'Fjordlys');
  await waitUntilReady();
  let save = null;
  for (let i = 0; i < 10 && !save; i += 1) {
    save = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === nb['email.save']);
    if (!save) await later();
  }
  assert.ok(save, document.body.textContent.slice(0, 400));
  click(save);
  let put = null;
  for (let i = 0; i < 10 && !put; i += 1) {
    put = calls.find((call) => call.init?.method === 'PUT' && call.url.includes('/email/settings'));
    if (!put) await later();
  }
  assert.ok(put);
  assert.deepEqual(Object.keys(JSON.parse(put.init.body)), ['sender']);
  assert.equal(JSON.parse(put.init.body).sender.name, 'Fjordlys');
});

function overviewHandler(mode) {
  return (url) => {
    if (url.includes('/email/reports')) {
      return response(200, { recovery: { abandoned: 4, contacted: 3, recovered: 1, recoveredRevenueMinor: 25000 } });
    }
    if (url.includes('/email/quota')) return response(200, { mode, quota: mode === 'engine' ? { siteRemaining: { p1: 12 } } : null });
    return response(200, { mode, reason: mode === 'legacy' ? 'no_email_block' : '' });
  };
}

test('overview stays quiet when the engine is off and asks for the report when it is on', async () => {
  const off = stub(overviewHandler('legacy'));
  await render(ui.EmailOverviewPanel, { ctx: { isOwner: true } });
  assert.ok(document.body.textContent.includes(nb['email.engineOff']));
  assert.equal(off.filter((call) => call.url.includes('/email/reports')).length, 0);

  const on = stub(overviewHandler('engine'));
  await render(ui.EmailOverviewPanel, { ctx: { isOwner: true } });
  assert.equal(on.filter((call) => call.url.includes('/email/reports')).length, 1);
  assert.equal(document.body.textContent.includes(nb['email.engineOff']), false);
  assert.ok(document.body.textContent.includes(nb['email.abandoned']));
});

test('email copy has the same keys in both languages and no banned wording', () => {
  assert.deepEqual(Object.keys(nb).sort(), Object.keys(en).sort());
  const planWord = /\b(plan|wave|ponytail|endpoint|cursor)\b/i;
  for (const [file, dict] of [['nb', nb], ['en', en]]) {
    for (const [key, value] of Object.entries(dict)) {
      assert.equal(typeof value, 'string', `${file} ${key}`);
      assert.equal(hasJargon(value), false, `${file} ${key}`);
      assert.equal(planWord.test(value), false, `${file} ${key}: ${value}`);
      assert.equal(/asoldi/i.test(value), false, `${file} ${key}`);
    }
  }
});
