/* global clearTimeout, document, setTimeout, URL */
// The analytics screen: fixture totals match the summary, and the same requests as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { hasJargon } from '../scripts/jargon-check.mjs';
import { summarizeTrafficEvents } from '../server/analytics-tracker.js';
import { summarizeCta, summarizeEcommerceFunnel, summarizeShopifyCommerce } from '../server/analytics-insights.js';
import { number } from '../client/i18n/fmt.js';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const nb = read('client/panels/analytics/nb.json');
const en = read('client/panels/analytics/en.json');
const shellNb = read('client/i18n/nb.json');
const shellEn = read('client/i18n/en.json');
const supportNb = read('client/i18n/support.nb.json');
const supportEn = read('client/i18n/support.en.json');
const pageSource = readFileSync(new URL('../client/panels/analytics/AnalyticsPage.jsx', import.meta.url), 'utf8');
const screenSource = readFileSync(new URL('../client/panels/analytics/screens.jsx', import.meta.url), 'utf8');

const HEX = /\[#[0-9a-fA-F]{3,8}\]|(?:color|background|border|fill|stroke)[a-zA-Z]*:\s*['"]#[0-9a-fA-F]{3,8}/;

function usedKeys(source) {
  return [...source.matchAll(/\bt\(\s*'([^']+)'/g)].map((match) => match[1]);
}

test('the new files keep the shared rules and every text key', () => {
  for (const source of [pageSource, screenSource]) {
    assert.equal(source.includes('alert('), false);
    assert.equal(source.includes('confirm('), false);
    assert.equal(source.includes('fetch('), false);
    assert.equal(HEX.test(source), false);
  }
  assert.match(screenSource, /AnalyticsPage/);
  assert.equal(screenSource.includes('AnalyticsPanel'), false);
  assert.equal(screenSource.includes('LegacyPanel'), false);
  assert.match(pageSource, /seo-view\.jsx/);
  assert.match(pageSource, /SeoGoogleAi/);
  assert.match(pageSource, /SeoReports/);
  const legacy = readFileSync(new URL('../client/panels/analytics/AnalyticsPanel.jsx', import.meta.url), 'utf8');
  assert.match(legacy, /export function AnalyticsPanel/);

  assert.deepEqual(Object.keys(nb).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(supportNb).sort(), Object.keys(supportEn).sort());
  const known = new Set([...Object.keys(nb), ...Object.keys(shellNb)]);
  const knownEn = new Set([...Object.keys(en), ...Object.keys(shellEn)]);
  const keys = [...new Set(usedKeys(pageSource))];
  assert.ok(keys.length > 10);
  for (const key of keys) {
    assert.equal(known.has(key), true, key);
    assert.equal(knownEn.has(key), true, key);
  }
  for (const key of ['analyticsMaps', 'analyticsSetup']) {
    assert.equal(typeof supportNb[key], 'string');
    assert.equal(typeof supportEn[key], 'string');
  }
  assert.match(nb['analyticsPage.baseline'], /unike besøkende per dag/i);
  assert.match(en['analyticsPage.baseline'], /unique visitors per day/i);
  for (const value of Object.values(nb).concat(Object.values(en))) {
    if (typeof value === 'string') assert.equal(hasJargon(value), false, value);
  }
});

function response(status, body) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

const FROM = new Date('2026-09-01T00:00:00.000Z');
const TO = new Date('2026-09-03T00:00:00.000Z');
const EVENTS = [
  { type: 'pageview', visitorId: 'a', sessionId: '1', path: '/start', referrer: '', device: 'mobile', at: '2026-09-01T12:00:00.000Z' },
  { type: 'pageview', visitorId: 'a', sessionId: '1', path: '/om', referrer: '', device: 'mobile', at: '2026-09-01T12:00:30.000Z' },
  { type: 'cta', visitorId: 'a', sessionId: '1', path: '/start', href: '/bestill', referrer: '', at: '2026-09-01T12:00:40.000Z' },
  { type: 'pageview', visitorId: 'a', sessionId: '1', path: '/bestill', referrer: '', device: 'mobile', at: '2026-09-01T12:00:41.000Z' },
  { type: 'pageview', visitorId: 'b', sessionId: '2', path: '/start', referrer: 'https://example.invalid/in', device: 'desktop', at: '2026-09-02T08:00:00.000Z' },
  { type: 'ping', visitorId: 'b', sessionId: '2', path: '/start', referrer: '', at: '2026-09-02T08:00:20.000Z' },
  { type: 'add_to_cart', visitorId: 'b', sessionId: '2', path: '/produkt/genser', referrer: '', at: '2026-09-02T08:00:40.000Z' },
  { type: 'pageview', visitorId: 'b', sessionId: '2', path: '/cart', referrer: '', device: 'desktop', at: '2026-09-02T08:01:00.000Z' },
  { type: 'pageview', visitorId: 'c', sessionId: '3', path: '/kontakt', referrer: '', device: 'tablet', at: '2026-09-02T09:00:00.000Z' },
  { type: 'pageview', visitorId: 'd', sessionId: '4', path: '/checkout', referrer: '', device: 'desktop', at: '2026-09-02T10:00:00.000Z' },
];
const ORDERS = [
  { status: 'paid', amount: 200, quantity: 1, productName: 'Genser', customerEmail: 'a@example.invalid', purchasedAt: '2026-09-01T13:00:00.000Z' },
  { status: 'paid', amount: 100, quantity: 2, productName: 'Lue', customerEmail: 'a@example.invalid', purchasedAt: '2026-09-02T13:00:00.000Z' },
  { status: 'cancelled', amount: 50, quantity: 1, productName: 'Sjal', customerEmail: 'b@example.invalid', purchasedAt: '2026-09-02T14:00:00.000Z' },
];
const TRAFFIC = summarizeTrafficEvents(EVENTS, { from: FROM, to: TO });
const CTA = summarizeCta(EVENTS, '/bestill', { from: FROM, to: TO, visits: TRAFFIC.visits });
const SHOP = summarizeShopifyCommerce(ORDERS, TRAFFIC.visits);
const FUNNEL = summarizeEcommerceFunnel(EVENTS, ORDERS, { from: FROM, to: TO });
const SETTINGS = {
  domain: 'example.invalid',
  measurementId: 'G-EXAMPLE',
  propertyId: 'P-1',
  verified: false,
  dnsRecord: '_asoldi-analytics.example.invalid TXT asoldi-site=example',
};

function overviewBody({ advanced = false, empty = false, seo = null } = {}) {
  if (empty) {
    return {
      access: { level: 'basic', ecommerce: false },
      traffic: { visits: 0, uniqueVisitors: 0, pageviews: 0, bounceRate: 0, avgDurationSec: 0, viewRate: 0, topPages: [], referrers: [], devices: { mobile: 0, desktop: 0, tablet: 0 }, series: [] },
      cta: { configured: false },
      goals: {},
      maps: { queries: [] },
      gbp: null,
      subject: null,
      seo: null,
      ecommerce: null,
    };
  }
  const ecommerce = advanced ? { ...SHOP, funnel: FUNNEL.stages, abandonment: FUNNEL.abandonment } : null;
  return {
    access: { level: advanced ? 'advanced' : 'basic', ecommerce: Boolean(ecommerce) },
    traffic: TRAFFIC,
    cta: CTA,
    goals: { label: 'Bestill time', ctaPath: '/bestill' },
    maps: {
      summary: { bestPosition: 3, avgPosition: 4.5, rating: 4.2, reviews: 12 },
      queries: [{
        keyword: 'genser',
        found: true,
        position: 3,
        listing: { category: 'Butikk' },
        pack: [
          { position: 1, title: 'Annen butikk', address: 'Eksempelveien 2', rating: 4.1, reviews: 8, isSelf: false },
          { position: 3, title: 'Eksempelbutikk', address: 'Eksempelveien 1', rating: 4.2, reviews: 12, isSelf: true },
        ],
      }],
      lastRunAt: '2026-09-01T10:00:00.000Z',
      nextRunAt: '2026-09-15T10:00:00.000Z',
      history: [
        { ranAt: '2026-08-18T10:00:00.000Z', bestPosition: 5, rating: 4 },
        { ranAt: '2026-09-01T10:00:00.000Z', bestPosition: 3, rating: 4.2 },
      ],
    },
    gbp: { insights: { mapsViews: 10, searchViews: 7, websiteClicks: 2, directionRequests: 1 } },
    subject: { name: 'Eksempelbutikk', address: 'Eksempelveien 1' },
    seo,
    ecommerce,
  };
}

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.location = { hash: '#/analytics', pathname: '/admin', search: '', href: 'http://localhost/admin#/analytics' };
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
if (typeof URL.createObjectURL !== 'function') URL.createObjectURL = () => 'blob:pages';
if (typeof URL.revokeObjectURL !== 'function') URL.revokeObjectURL = () => {};

const ui = await importJsx(`
  export { AnalyticsPage, pagesCsv, overviewPath, settingsBody } from './client/panels/analytics/AnalyticsPage.jsx';
  export { AnalyticsScreen } from './client/panels/analytics/screens.jsx';
  export { configureApi } from './client/api.js';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

function typeInto(el, value) {
  const view = el.ownerDocument.defaultView;
  const proto = view.HTMLInputElement.prototype;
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

function buttonByText(text) {
  return [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === text && !el.classList.contains('cms-sr-only'));
}

async function until(fn, times = 40) {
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
      const hit = { url: String(url), method: init?.method || 'GET', body: init?.body };
      calls.push(hit);
      return handler(hit);
    },
    toast: () => {},
    onUnauthorized: () => {},
    onFeatureOff: () => {},
    storage: { getItem: () => '', setItem() {}, removeItem() {} },
  });
}

async function render(props) {
  if (root) {
    root.unmount();
    root = null;
  }
  const app = document.getElementById('app');
  app.replaceChildren();
  root = ui.createRoot(app);
  root.render(ui.h(ui.AnalyticsPage, props));
  await until(() => (document.body.textContent || '').trim());
  return root;
}

function pathOf(url) {
  return new URL(url, 'http://cms.local');
}

function byPath(pathname, method) {
  return calls.filter((hit) => pathOf(hit.url).pathname === pathname && (!method || hit.method === method));
}

function total(name) {
  const node = document.querySelector(`[data-total="${name}"]`);
  assert.ok(node, name);
  return node;
}

function percent(n) {
  return `${number(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 }, 'nb')}%`;
}

test('pages csv and the overview query keep the previous shape', () => {
  assert.equal(ui.pagesCsv([{ path: '/start', count: 2 }, { path: '/om', count: 1 }]), 'path,count\n/start,2\n/om,1');
  assert.equal(ui.overviewPath('30d'), '/analytics/overview?range=30d');
  assert.equal(ui.overviewPath('custom', '2026-09-01', '2026-09-02'), '/analytics/overview?range=custom&from=2026-09-01&to=2026-09-02');
  assert.equal(ui.overviewPath('custom', '2026-09-01', ''), '/analytics/overview?range=custom');
  assert.deepEqual(ui.settingsBody({ measurementId: 'G-EXAMPLE', propertyId: 'P-1', domain: 'example.invalid' }), {
    measurementId: 'G-EXAMPLE',
    propertyId: 'P-1',
    domain: 'example.invalid',
  });
});

test('an empty summary renders the empty state', async () => {
  stub((hit) => response(200, pathOf(hit.url).pathname.endsWith('/overview') ? overviewBody({ empty: true }) : SETTINGS));
  await render({});
  assert.equal(await until(() => document.querySelector('[data-analytics-state]')?.getAttribute('data-analytics-state') === 'empty'), true, document.body.textContent.slice(0, 300));
  assert.equal(Number(total('visits').getAttribute('data-value')), 0);
  assert.equal(Number(total('pageviews').getAttribute('data-value')), 0);
  assert.equal(Number(total('uniqueVisitors').getAttribute('data-value')), 0);
  assert.match(document.body.textContent, new RegExp(nb['analyticsPage.noPages']));
  assert.match(document.body.textContent, new RegExp(nb['analyticsPage.noSources']));
  assert.match(document.body.textContent, /unike besøkende per dag/i);
  assert.equal(buttonByText(nb['analyticsPage.tab.shop']), undefined);
  assert.equal(document.querySelector('[data-analytics-level]').getAttribute('data-analytics-level'), 'basic');
});

test('a failed overview shows the error and does not invent totals', async () => {
  stub((hit) => {
    if (pathOf(hit.url).pathname.endsWith('/overview')) return response(500, { message: 'Analyse er utilgjengelig.' });
    return response(200, SETTINGS);
  });
  await render({});
  assert.equal(await until(() => document.querySelector('[data-analytics-state]')?.getAttribute('data-analytics-state') === 'error'), true, document.body.textContent.slice(0, 400));
  assert.match(document.body.textContent, /Analyse er utilgjengelig\./);
  assert.equal(document.querySelector('[data-total="visits"]'), null);
});

test('fixture totals on screen match the summary, and the same requests run', async () => {
  assert.ok(TRAFFIC.visits > 0);
  assert.ok(TRAFFIC.topPages.length > 0);
  assert.ok(TRAFFIC.referrers.length > 0);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let open = false;
  stub(async (hit) => {
    if (!open) await gate;
    const path = pathOf(hit.url);
    if (path.pathname.endsWith('/overview')) return response(200, overviewBody({ seo: { keywords: [] } }));
    if (hit.method === 'PUT') return response(200, { ...SETTINGS, ...JSON.parse(hit.body || '{}'), verified: false });
    if (hit.method === 'POST') return response(200, { ...SETTINGS, verified: true });
    return response(200, SETTINGS);
  });
  await render({ ctx: { setLoading() {} } });
  assert.equal(document.querySelector('[data-analytics-state]').getAttribute('data-analytics-state'), 'loading');
  open = true;
  release();
  assert.equal(await until(() => document.querySelector('[data-analytics-state]')?.getAttribute('data-analytics-state') === 'list'), true, document.body.textContent.slice(0, 400));

  const firstOverview = byPath('/api/cms/analytics/overview', 'GET')[0];
  assert.equal(pathOf(firstOverview.url).searchParams.get('range'), '30d');
  assert.equal(byPath('/api/cms/analytics', 'GET').length > 0, true);

  for (const key of ['visits', 'uniqueVisitors', 'pageviews', 'bounceRate']) {
    assert.equal(Number(total(key).getAttribute('data-value')), TRAFFIC[key], key);
  }
  assert.match(total('visits').textContent, new RegExp(number(TRAFFIC.visits, {}, 'nb')));
  assert.match(total('bounceRate').textContent, new RegExp(percent(TRAFFIC.bounceRate).replace('.', '\\.')));
  assert.equal(document.querySelector('[data-points]').getAttribute('data-points'), TRAFFIC.series.map((row) => row.visits || 0).join(','));
  assert.equal(document.querySelector('[data-unique]').getAttribute('data-unique'), TRAFFIC.series.map((row) => row.uniqueVisitors || 0).join(','));
  for (const row of TRAFFIC.topPages) {
    assert.equal(Number(total(`page:${row.path}`).getAttribute('data-value')), row.count, row.path);
  }
  for (const row of TRAFFIC.referrers) {
    assert.equal(Number(total(`source:${row.source}`).getAttribute('data-value')), row.count, row.source);
  }
  assert.equal(Number(total('device-mobile').getAttribute('data-value')), TRAFFIC.devices.mobile);
  assert.equal(Number(total('device-desktop').getAttribute('data-value')), TRAFFIC.devices.desktop);
  assert.equal(Number(total('device-tablet').getAttribute('data-value')), TRAFFIC.devices.tablet);
  assert.equal(Number(total('cta-clicks').getAttribute('data-value')), CTA.clicks);
  assert.equal(Number(total('cta-pageviews').getAttribute('data-value')), CTA.pageviews);
  assert.equal(Number(total('gbp-maps').getAttribute('data-value')), 10);
  assert.match(document.body.textContent, /Eksempelbutikk/);
  assert.match(document.body.textContent, /unike besøkende per dag/i);

  ui.setLang('en', { remember: false });
  assert.equal(await until(() => document.body.textContent.includes('Unique visitors per day')), true);
  ui.setLang('nb', { remember: false });
  assert.equal(await until(() => document.body.textContent.includes('Unike besøkende per dag')), true);

  click(buttonByText(nb['analyticsPage.tab.maps']));
  assert.equal(await until(() => document.body.textContent.includes('genser')), true);
  assert.equal(Number(total('maps-best').getAttribute('data-value')), 3);
  assert.match(document.body.textContent, /Eksempelbutikk/);

  click(buttonByText(nb['analyticsSeo.tabGoogle']));
  assert.equal(await until(() => document.body.textContent.includes(nb['analyticsSeo.noKeywords'])), true);
  click(buttonByText(nb['analyticsSeo.tabReports']));
  assert.equal(await until(() => document.body.textContent.includes(nb['analyticsSeo.reportsEmpty'])), true);

  const beforeRange = byPath('/api/cms/analytics/overview').length;
  click(buttonByText(nb['analyticsPage.range.7d']));
  assert.equal(await until(() => byPath('/api/cms/analytics/overview').length > beforeRange), true);
  const week = byPath('/api/cms/analytics/overview').at(-1);
  assert.equal(week.method, 'GET');
  assert.equal(pathOf(week.url).searchParams.get('range'), '7d');

  click(buttonByText(nb['analyticsPage.range.custom']));
  assert.equal(await until(() => field(shellNb['ui.from'])), true);
  typeInto(field(shellNb['ui.from']), '2026-09-01');
  await new Promise((resolve) => setImmediate(resolve));
  typeInto(field(shellNb['ui.to']), '2026-09-02');
  await new Promise((resolve) => setImmediate(resolve));
  const beforeCustom = byPath('/api/cms/analytics/overview').length;
  click(buttonByText(nb['analyticsPage.showRange']));
  assert.equal(await until(() => byPath('/api/cms/analytics/overview').length > beforeCustom), true);
  const custom = pathOf(byPath('/api/cms/analytics/overview').at(-1).url);
  assert.equal(custom.searchParams.get('range'), 'custom');
  assert.equal(custom.searchParams.get('from'), '2026-09-01');
  assert.equal(custom.searchParams.get('to'), '2026-09-02');

  click(buttonByText(nb['analyticsPage.tab.overview']));
  assert.equal(await until(() => buttonByText(nb['analyticsPage.export'])), true);
  click(buttonByText(nb['analyticsPage.export']));
  click(buttonByText(nb['analyticsPage.setupShow']));
  assert.equal(await until(() => field(nb['analyticsPage.domain'])), true);
  assert.equal(field(nb['analyticsPage.domain']).value, 'example.invalid');
  assert.equal(field(nb['analyticsPage.measurement']).value, 'G-EXAMPLE');
  click(buttonByText(nb['analyticsPage.verify']));
  assert.equal(await until(() => byPath('/api/cms/analytics/verify', 'POST').length === 1), true);
  assert.equal(byPath('/api/cms/analytics/verify', 'POST')[0].body, undefined);
  assert.equal(await until(() => document.body.textContent.includes(nb['analyticsPage.verified'])), true);

  typeInto(field(nb['analyticsPage.domain']), 'shop.example.invalid');
  assert.equal(await until(() => buttonByText(shellNb['common.save'])), true);
  click(buttonByText(shellNb['common.save']));
  assert.equal(await until(() => byPath('/api/cms/analytics', 'PUT').length === 1), true);
  const saved = byPath('/api/cms/analytics', 'PUT')[0];
  assert.deepEqual(JSON.parse(saved.body), {
    measurementId: 'G-EXAMPLE',
    propertyId: 'P-1',
    domain: 'shop.example.invalid',
  });
});

test('advanced shop totals match the commerce summary', async () => {
  stub((hit) => response(200, pathOf(hit.url).pathname.endsWith('/overview') ? overviewBody({ advanced: true }) : SETTINGS));
  await render({});
  assert.equal(await until(() => buttonByText(nb['analyticsPage.tab.shop'])), true, document.body.textContent.slice(0, 300));
  assert.equal(document.querySelector('[data-analytics-level]').getAttribute('data-analytics-level'), 'advanced');
  click(buttonByText(nb['analyticsPage.tab.shop']));
  assert.equal(await until(() => document.querySelector('[data-total="conversionRate"]')), true);
  assert.equal(Number(total('revenue').getAttribute('data-value')), SHOP.revenue);
  assert.equal(Number(total('orders').getAttribute('data-value')), SHOP.orders);
  assert.equal(Number(total('aov').getAttribute('data-value')), SHOP.aov);
  assert.equal(Number(total('conversionRate').getAttribute('data-value')), SHOP.conversionRate);
  assert.equal(Number(total('unitsSold').getAttribute('data-value')), SHOP.unitsSold);
  assert.equal(Number(total('cancelled').getAttribute('data-value')), SHOP.cancelled);
  assert.equal(Number(total('abandon-cart').getAttribute('data-value')), FUNNEL.abandonment.cart);
  assert.equal(Number(total('abandon-checkout').getAttribute('data-value')), FUNNEL.abandonment.checkout);
  for (const stage of FUNNEL.stages) {
    assert.equal(Number(total(`funnel-${stage.id}`).getAttribute('data-value')), stage.count, stage.id);
  }
  for (const row of SHOP.topProducts) {
    assert.equal(Number(total(`product:${row.name}`).getAttribute('data-value')), row.count, row.name);
  }
  assert.match(total('conversionRate').textContent, new RegExp(percent(SHOP.conversionRate).replace('.', '\\.')));
});
