// Campaigns panel: the list, the wizard and the route gate. The screen stays hidden while
// email.campaigns is not in effect, and a send that the hub refuses shows the reason and the words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { navGroups, routeAccess } from '../client/app/access.js';
import { ROUTES } from '../client/app/routes.js';

function routeById(id) {
  return ROUTES.find((route) => route.id === id);
}

test('marketing.campaigns is a separate route, hidden unless email.campaigns is in effect', () => {
  const route = routeById('marketing.campaigns');
  assert.ok(route, 'the campaigns route is registered');
  assert.equal(route.path, '/marketing/campaigns');
  assert.equal(route.feature, 'email.campaigns');
  assert.equal(route.owner, true);
  assert.equal(route.nav, true);
  assert.equal(route.screen, 'CampaignsScreen');
  assert.equal(route.label, 'nav.campaigns');
  assert.equal(route.group, 'marketing');
  const on = { rank: 'admin', effective: new Set(['email.campaigns']) };
  const newsletterOnly = { rank: 'admin', effective: new Set(['email.newsletter', 'email']) };
  assert.equal(routeAccess(route, on), 'ok');
  assert.equal(routeAccess(route, newsletterOnly), 'off');
  assert.equal(routeAccess(route, { rank: 'employee', effective: on.effective }), 'forbidden');
  const ids = (ctx) => navGroups(ctx).flatMap((group) => group.items.map((item) => item.id));
  assert.ok(ids(on).includes('marketing.campaigns'));
  assert.ok(!ids(newsletterOnly).includes('marketing.campaigns'));
  assert.ok(!ids({ rank: 'employee', effective: on.effective }).includes('marketing.campaigns'));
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
globalThis.alert = () => {};
dom.window.HTMLElement.prototype.focus = function focus() {
  if (this.ownerDocument) this.ownerDocument.activeElement = this;
};

const ui = await importJsx(`
  export { CampaignsPanel } from './client/panels/marketing/CampaignsPanel.jsx';
  export { EmailMarketingPanel } from './client/panels/marketing/EmailMarketingPanel.jsx';
  export { configureApi } from './client/api.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

function field(label) {
  const node = [...document.querySelectorAll('label')].find((el) => el.textContent.replace(/\s*\*$/, '').trim() === label);
  const id = node?.getAttribute('for');
  return id ? document.getElementById(id) : null;
}

function typeInto(el, value) {
  const view = el.ownerDocument.defaultView;
  const box = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? view.HTMLSelectElement.prototype : view.HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(box, 'value')?.set;
  if (set) set.call(el, value);
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onChange = propsKey && el[propsKey].onChange;
  const target = set ? el : { value };
  if (onChange) onChange({ target, currentTarget: target });
  else el.dispatchEvent(new view.Event('input', { bubbles: true }));
}

function click(el) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onClick = propsKey && el[propsKey].onClick;
  if (onClick) return onClick({ preventDefault() {}, target: el, currentTarget: el });
  el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
  return undefined;
}

function button(name) {
  return [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === name) || null;
}

async function confirmChoice() {
  const ok = [...document.querySelectorAll('[role="alertdialog"] button')].find((el) => el.textContent.trim() === 'Bekreft');
  assert.ok(ok, `missing confirm: ${pageText()}`);
  await click(ok);
  await later();
}

/** Click a button that asks first, then confirm. The click stays pending until Bekreft. */
async function clickConfirmed(name) {
  const pending = click(button(name));
  await later();
  await confirmChoice();
  await pending;
  await later();
}

function later() {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

/** Waits until `ready()` is true (a slow render can need more than one `later()`), at most two seconds. */
async function until(ready, what = 'the condition') {
  for (let i = 0; i < 66; i += 1) {
    if (ready()) return;
    await later();
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function waitUntilReady() {
  for (let i = 0; i < 30; i += 1) {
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

/** Same mounted screen, new props (a rank change must not remount). */
async function rerender(Component, props) {
  root.render(ui.h(Component, props));
  await waitUntilReady();
}

function stub(handler) {
  const calls = [];
  ui.configureApi({
    fetch: async (url, init) => {
      const entry = { url: String(url), method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null };
      calls.push(entry);
      return handler(entry.url, entry.method, entry.body);
    },
    toast: () => {},
    onUnauthorized: () => {},
    onFeatureOff: () => {},
  });
  return calls;
}

function summary(row) {
  const copy = { ...row };
  delete copy.html;
  delete copy.text;
  delete copy.preheader;
  return copy;
}

/** A small in-memory campaigns API. `state.allowed` can change between clicks. */
function memoryApi(state) {
  return (url, method, body) => {
    if (state.forbidden && url.includes('/email/campaigns')) return response(403, { message: 'Forbidden' });
    // Cancel is the one campaign route that still answers when the feature is off.
    if (state.gate && url.includes('/email/campaigns') && !(state.gate === 'feature_off' && method === 'POST' && url.endsWith('/cancel'))) {
      return response(404, { ok: false, code: state.gate, message: 'Not found' });
    }
    if (url.endsWith('/lists')) return response(200, [{ id: 'list-nyheter', name: 'Nyheter' }, { id: 'list-tom', name: 'Tom liste' }]);
    if (url.endsWith('/email-templates')) {
      return response(200, { templates: [{ id: 'tpl1', name: 'Grunnmal', subject: 'Hei fra butikken', preheader: 'Kort', html: '<p>Hei</p>' }] });
    }
    if (url.endsWith('/email/test-send') && method === 'POST') {
      if (state.testError === 'network') throw new TypeError('offline');
      if (state.testError) return response(state.testError.status, state.testError.body);
      return response(200, { ok: true });
    }
    const items = state.items;
    if (url.endsWith('/email/campaigns') && method === 'GET') {
      return response(200, { ok: true, allowed: state.allowed, reason: state.reason, items: items.map(summary) });
    }
    if (url.endsWith('/email/campaigns') && method === 'POST') {
      state.n += 1;
      const row = {
        id: `cmp_${state.n}`,
        name: body.name,
        subject: body.subject || '',
        preheader: body.preheader || '',
        html: body.html || '',
        listIds: body.listIds || [],
        failReasons: [],
        paused: null,
        status: 'draft',
        scheduledAt: '',
        sentAt: '',
        cancelledAt: '',
        audienceCount: 0,
        sentCount: 0,
        skippedCount: 0,
        refusedCount: 0,
        createdAt: '2026-12-03T08:00:00.000Z',
        updatedAt: '2026-12-03T08:00:00.000Z',
      };
      items.push(row);
      return response(201, { ok: true, campaign: row, allowed: state.allowed, reason: state.reason });
    }
    const id = url.split('/email/campaigns/')[1]?.split('/')[0];
    const row = items.find((item) => item.id === id);
    if (!row) return response(404, { ok: false, code: 'not_found' });
    if (url.endsWith('/preview') && method === 'POST') {
      const count = row.listIds.includes('list-nyheter') ? 1 : 0;
      const answer = { ok: true, count, samples: count ? ['å***@example.invalid', 'ase.fjord@example.invalid'] : [] };
      if (state.delayPreview) return new Promise((resolve) => { (state.delayedPreviews ||= []).push({ id, resolve }); });
      return response(200, answer);
    }
    if (url.endsWith('/copy') && method === 'POST') {
      if (state.copyCode === 'busy') return response(409, { ok: false, code: 'busy' });
      if (state.copyCode === 'not_found') return response(404, { ok: false, code: 'not_found' });
      state.n += 1;
      const copy = {
        ...row,
        id: `cmp_${state.n}`,
        name: `${row.name} (kopi)`,
        status: 'draft',
        scheduledAt: '',
        sentAt: '',
        cancelledAt: '',
        audienceCount: 0,
        sentCount: 0,
        skippedCount: 0,
        refusedCount: 0,
        failReasons: [],
        paused: null,
        updatedAt: '2026-12-04T10:00:00.000Z',
      };
      items.push(copy);
      return response(201, { ok: true, campaign: copy, allowed: state.allowed, reason: state.reason });
    }
    if (url.endsWith('/send') && method === 'POST') {
      if (state.sendError) return response(state.sendError.status, state.sendError.body);
      if (row.status === 'sent' || row.status === 'failed' || row.status === 'cancelled') return response(409, { ok: false, code: 'not_draft' });
      if (row.status !== 'draft' && row.status !== 'expired') return response(409, { ok: false, code: 'campaign_running' });
      if (!state.allowed) return response(409, { ok: false, code: 'campaigns_not_allowed', reason: state.reason });
      if (String(row.subject).includes('kurerer')) return response(422, { ok: false, code: 'regulated', terms: ['kurerer', 'eier@example.invalid'] });
      if (row.listIds.length > 1) return response(409, { ok: false, code: 'too_many', count: 2001, limit: 2000 });
      if (!row.listIds.length) return response(400, { ok: false, code: 'missing_lists' });
      const future = Boolean(body?.at);
      row.status = future ? 'scheduled' : 'sending';
      row.scheduledAt = future ? '2026-12-20T08:30:00.000Z' : '';
      row.audienceCount = 1;
      row.updatedAt = '2026-12-03T09:00:00.000Z';
      state.lastSentSubject = row.subject;
      return response(200, { ok: true, id: row.id, status: row.status, count: 1, scheduledAt: row.scheduledAt });
    }
    if (url.endsWith('/cancel') && method === 'POST') {
      row.status = 'cancelled';
      row.cancelledAt = '2026-12-03T09:05:00.000Z';
      return response(200, { ok: true, id: row.id, status: 'cancelled', already: false, stopped: 1 });
    }
    if (url.endsWith('/results') && method === 'GET') {
      const bodyOut = { ok: true, id: row.id, status: state.resultsStatus || row.status, stats: state.stats || { sent: 1, opened: 0, secret: 'ase.fjord@example.invalid' } };
      if (state.delayResults) return new Promise((resolve) => { (state.delayedResults ||= []).push({ id, resolve, body: bodyOut }); });
      return response(200, bodyOut);
    }
    if (method === 'PUT') {
      if (state.failSave) return response(409, { ok: false, code: 'stale' });
      Object.assign(row, body, { updatedAt: '2026-12-03T08:30:00.000Z' });
      return response(200, { ok: true, campaign: row, allowed: state.allowed, reason: state.reason });
    }
    if (method === 'GET' && state.delayCampaignGet) {
      return new Promise((resolve) => { (state.delayedGets ||= []).push({ id, resolve, row }); });
    }
    if (method === 'GET') return response(200, { ok: true, campaign: row, allowed: state.allowed, reason: state.reason });
    return response(404, { ok: false, code: 'not_found' });
  };
}

function pageText() {
  return (document.body.textContent || '').replace(/\s+/g, ' ');
}

function campaignRow(over = {}) {
  return {
    id: 'cmp_row',
    name: 'Nyhet',
    subject: 'Hei',
    preheader: '',
    html: '<p>Hei</p>',
    listIds: ['list-nyheter'],
    status: 'draft',
    scheduledAt: '',
    sentAt: '',
    cancelledAt: '',
    audienceCount: 4,
    sentCount: 0,
    skippedCount: 0,
    refusedCount: 0,
    failReasons: [],
    paused: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
    ...over,
  };
}

async function reachSend() {
  await click(button('Ny kampanje'));
  await later();
  typeInto(field('Navn'), 'Nyhet');
  typeInto(field('Emne'), 'Tilbud');
  await later();
  await click(button('Neste'));
  await later();
  await later();
  await checkList('Nyheter');
  await click(button('Neste'));
  await later();
  await click(button('Neste'));
  await later();
}

async function checkList(name) {
  const box = [...document.querySelectorAll('input[type="checkbox"]')].find((el) => (el.labels && [...el.labels].some((label) => label.textContent.includes(name))) || el.closest('div')?.textContent?.includes(name));
  assert.ok(box, `missing checkbox ${name}: ${pageText()}`);
  box.checked = true;
  const propsKey = Object.keys(box).find((key) => key.startsWith('__reactProps'));
  await box[propsKey].onChange({ target: box, currentTarget: box });
  await later();
  await later();
}

test('the email screen grows a campaigns tab only while the feature is in effect', async () => {
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith('/lists')) return response(200, []);
    if (path.includes('/leads')) return response(200, []);
    if (path.includes('/email-templates')) return response(200, { templates: [] });
    return response(404, {});
  };
  await render(ui.EmailMarketingPanel, { authHeaders: () => ({}), loading: false, setLoading: () => {}, view: 'lists', onView: () => {}, showCampaigns: false });
  assert.equal(button('Kampanjer'), null);
  let next = '';
  await render(ui.EmailMarketingPanel, { authHeaders: () => ({}), loading: false, setLoading: () => {}, view: 'lists', onView: (view) => { next = view; }, showCampaigns: true });
  assert.ok(button('Kampanjer'));
  await click(button('Kampanjer'));
  assert.equal(next, 'campaigns');
});

test('a staff session never calls the campaigns API', async () => {
  const calls = stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: null }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: false });
  assert.match(pageText(), /Bare eier eller admin/);
  assert.equal(calls.length, 0);
});

test('the panel says the engine is off and offers no campaign', async () => {
  stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: 'disabled' }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /E-postmotoren er av/);
  assert.equal(button('Ny kampanje'), null);
});

function shown(name) {
  return button(name) != null;
}

test('a refused send shows the reason in words, never the code', async () => {
  const calls = stub(memoryApi({
    allowed: false,
    reason: 'free_plan',
    items: [campaignRow({ id: 'cmp_run', name: 'I gang', status: 'scheduled', scheduledAt: '2026-12-20T08:30:00.000Z' })],
    n: 1,
    gate: null,
  }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /Utsending er ikke tillatt/);
  assert.match(pageText(), /Kampanjer er ikke med i planen/);
  assert.equal(pageText().includes('free_plan'), false);
  assert.equal(document.querySelector('[data-reason]')?.getAttribute('data-reason'), 'free_plan');
  assert.equal(shown('Ny kampanje'), false);
  assert.equal(shown('Send nå'), false);
  assert.equal(shown('Planlegg'), false);
  await click(button('Åpne'));
  await later();
  await later();
  await click(button('Send nå/Planlegg'));
  await later();
  assert.equal(shown('Send nå'), false);
  assert.equal(shown('Planlegg'), false);
  assert.equal(shown('Send test'), false);
  await click(button('Resultater'));
  await later();
  assert.equal(shown('Avbryt utsending'), true);
  await clickConfirmed('Avbryt utsending');
  assert.ok(calls.some((call) => call.method === 'POST' && call.url.endsWith('/cancel')));
  assert.match(pageText(), /Avbrutt/);
  assert.equal(calls.some((call) => call.url.endsWith('/send')), false);
});

test('create, preview, test send, schedule and cancel, and a wording hit is shown without the address', async () => {
  const state = { allowed: true, reason: '', items: [], n: 0, gate: null };
  const calls = stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /Ingen kampanjer ennå/);
  assert.ok(document.querySelector('[data-campaigns-panel]'));

  await click(button('Ny kampanje'));
  await later();
  typeInto(field('Navn'), 'Nyhet Æøå');
  typeInto(field('Emne'), 'Utkast');
  typeInto(field('Start fra en mal'), 'tpl1');
  await later();
  assert.equal(field('Emne').value, 'Hei fra butikken');
  typeInto(field('Emne'), 'Tilbud til deg Æøå');
  typeInto(field('Forhåndstekst'), 'Kort Æøå');
  await later();
  await click(button('Neste'));
  await later();
  await later();
  const created = calls.find((call) => call.method === 'POST' && call.url.endsWith('/email/campaigns'));
  assert.equal(created.body.name, 'Nyhet Æøå');
  assert.equal(created.body.subject, 'Tilbud til deg Æøå');
  assert.equal(created.body.preheader, 'Kort Æøå');
  assert.deepEqual(created.body.listIds, []);
  assert.equal(Object.hasOwn(created.body, 'emails'), false);

  await checkList('Nyheter');
  assert.match(pageText(), /1 mottaker/);
  assert.equal(document.querySelector('[data-audience-count]')?.getAttribute('data-audience-count'), '1');
  assert.match(pageText(), /å\*\*\*@example\.invalid/);
  assert.equal(pageText().includes('ase.fjord@example.invalid'), false);
  assert.deepEqual(calls.filter((call) => call.method === 'PUT').at(-1).body.listIds, ['list-nyheter']);

  await click(button('Neste'));
  await later();
  typeInto(field('Testmottaker'), 'eier@example.invalid');
  await click(button('Send test'));
  await later();
  await later();
  const testSend = calls.find((call) => call.url.endsWith('/email/test-send'));
  assert.equal(testSend.body.campaignId, 'cmp_1');
  assert.equal(testSend.body.to, 'eier@example.invalid');
  assert.match(pageText(), /Testen er sendt/);

  await click(button('Neste'));
  await later();
  const planDate = futureOsloDate();
  typeInto(field('Dato'), planDate);
  typeInto(field('Klokkeslett'), '09:30');
  await later();
  await click(button('Planlegg'));
  await later();
  await later();
  const scheduled = calls.find((call) => call.method === 'POST' && call.url.endsWith('/send'));
  assert.equal(scheduled.body.at, `${planDate}T09:30`);
  assert.equal(/Z|[+-]\d{2}:?\d{2}$/.test(scheduled.body.at), false);
  assert.match(pageText(), /Planlagt/);
  assert.equal(pageText().includes('ase.fjord@example.invalid'), false);
  assert.match(pageText(), /Sendt/);

  await clickConfirmed('Avbryt utsending');
  assert.ok(calls.some((call) => call.method === 'POST' && call.url.endsWith('/cancel')));
  assert.match(pageText(), /Avbrutt/);

  await click(button('Tilbake til listen'));
  await later();
  await later();
  assert.match(pageText(), /Nyhet Æøå/);
  assert.match(pageText(), /Avbrutt/);

  await click(button('Ny kampanje'));
  await later();
  typeInto(field('Navn'), 'Stoppet');
  typeInto(field('Emne'), 'Dette kurerer alt');
  await later();
  await click(button('Neste'));
  await later();
  await later();
  await checkList('Nyheter');
  await click(button('Neste'));
  await later();
  await click(button('Neste'));
  await later();
  await clickConfirmed('Send nå');
  assert.match(pageText(), /kurerer/);
  assert.equal(pageText().includes('eier@example.invalid'), false);
  assert.equal(state.items.find((row) => row.id === 'cmp_2').status, 'draft');
});

test('a failed campaign shows a readable reason and never the relay code alone', async () => {
  stub(memoryApi({
    allowed: true,
    reason: '',
    items: [campaignRow({
      id: 'cmp_fail',
      name: 'Stoppet av relay',
      status: 'failed',
      sentCount: 0,
      refusedCount: 4,
      failReasons: ['link_not_allowed', 'no_such_code'],
    })],
    n: 1,
    gate: null,
  }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /Feilet/);
  assert.match(pageText(), /En lenke er ikke tillatt/);
  assert.match(pageText(), /Utsendingen ble avvist/);
  assert.equal(pageText().includes('link_not_allowed'), false);
  assert.equal(pageText().includes('no_such_code'), false);
  assert.equal(document.querySelector('[data-fail-reason="link_not_allowed"]')?.textContent.includes('link_not_allowed'), false);
});

test('a paused campaign shows Venter with the reason and the count', async () => {
  stub(memoryApi({
    allowed: true,
    reason: '',
    items: [campaignRow({
      id: 'cmp_hold',
      name: 'Holdt',
      status: 'sending',
      paused: { count: 4, reason: 'render_failed' },
    })],
    n: 1,
    gate: null,
  }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /Venter/);
  assert.match(pageText(), /4 e-poster/);
  assert.match(pageText(), /E-posten kunne ikke lages/);
  assert.equal(pageText().includes('render_failed'), false);
  assert.equal(document.querySelector('[data-paused]')?.getAttribute('data-paused'), 'render_failed');
});

test('an expired campaign is shown and can be scheduled again', async () => {
  const calls = stub(memoryApi({
    allowed: true,
    reason: '',
    items: [campaignRow({ id: 'cmp_late', name: 'For sent', status: 'expired', scheduledAt: '2026-11-01T08:00:00.000Z' })],
    n: 1,
    gate: null,
  }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /Utløpt/);
  assert.equal(shown('Planlegg på nytt'), true);
  await click(button('Planlegg på nytt'));
  await later();
  await later();
  const planDate = futureOsloDate();
  typeInto(field('Dato'), planDate);
  typeInto(field('Klokkeslett'), '09:30');
  await later();
  await click(button('Planlegg på nytt'));
  await later();
  await later();
  const scheduled = calls.find((call) => call.method === 'POST' && call.url.endsWith('/send'));
  assert.equal(scheduled.body.at, `${planDate}T09:30`);
  assert.match(pageText(), /Planlagt/);
});

test('cancel still works after the feature is switched off, and every other action is hidden', async () => {
  const state = {
    allowed: true,
    reason: '',
    items: [campaignRow({ id: 'cmp_run', name: 'I gang', status: 'sending' })],
    n: 1,
    gate: null,
  };
  const calls = stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  state.gate = 'feature_off';
  await click(button('Åpne'));
  await later();
  await later();
  assert.match(pageText(), /Kampanjer er slått av for dette nettstedet/);
  await click(button('Send nå/Planlegg'));
  await later();
  assert.equal(shown('Send nå'), false);
  assert.equal(shown('Planlegg'), false);
  assert.equal(shown('Ny kampanje'), false);
  await click(button('Resultater'));
  await later();
  assert.equal(shown('Avbryt utsending'), true);
  await clickConfirmed('Avbryt utsending');
  assert.ok(calls.some((call) => call.method === 'POST' && call.url.endsWith('/cancel')));
  assert.match(pageText(), /Avbrutt/);
});

test('a double-click on Send nå sends one campaign', async () => {
  const calls = stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: null }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  const send = button('Send nå');
  const first = click(send);
  const second = click(send);
  await later();
  assert.equal(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/send')).length, 0);
  await confirmChoice();
  await first;
  await second;
  await later();
  assert.equal(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/send')).length, 1);
});

test('a rank change hides the send buttons', async () => {
  stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: null }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  assert.equal(shown('Send nå'), true);
  await rerender(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: false });
  assert.equal(shown('Send nå'), false);
  assert.equal(shown('Planlegg'), false);
  assert.match(pageText(), /Bare eier eller admin/);
});

test('staff who are refused with 403 see Bare eier eller admin instead of an error', async () => {
  stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: null, forbidden: true }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /Bare eier eller admin/);
  assert.equal(pageText().includes('Forbidden'), false);
  assert.equal(shown('Ny kampanje'), false);
  assert.equal(shown('Send nå'), false);
});

function osloParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Oslo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}` };
}

function futureOsloDate(days = 30) {
  return osloParts(new Date(Date.now() + days * 86400000)).date;
}

function labelled(label) {
  return [...document.querySelectorAll('button')].find((el) => el.getAttribute('aria-label') === label) || null;
}

test('Planlegg refuses a time that is not later than now in Oslo, including on an expired campaign', async () => {
  const calls = stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: null }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  assert.equal(field('Dato').getAttribute('min'), osloParts().date);
  typeInto(field('Dato'), '2020-01-02');
  typeInto(field('Klokkeslett'), '08:15');
  await later();
  assert.equal(button('Planlegg').disabled, true);
  assert.match(pageText(), /Velg et tidspunkt fram i tid/);
  await click(button('Planlegg'));
  await later();
  assert.equal(calls.some((call) => call.url.endsWith('/send')), false);
  const now = osloParts();
  typeInto(field('Dato'), now.date);
  typeInto(field('Klokkeslett'), now.time);
  await later();
  assert.equal(button('Planlegg').disabled, true);
  typeInto(field('Dato'), futureOsloDate());
  typeInto(field('Klokkeslett'), '10:00');
  await later();
  assert.equal(button('Planlegg').disabled, false);
  assert.equal(pageText().includes('Velg et tidspunkt fram i tid'), false);

  const late = { allowed: true, reason: '', items: [campaignRow({ id: 'cmp_late', name: 'For sent', status: 'expired', scheduledAt: '2026-11-01T08:00:00.000Z' })], n: 1, gate: null };
  stub(memoryApi(late));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await click(button('Planlegg på nytt'));
  await later();
  await later();
  assert.equal(field('Dato').value, '');
  assert.equal(field('Klokkeslett').value, '');
  assert.equal(field('Dato').getAttribute('min'), osloParts().date);
  assert.equal(shown('Send nå'), true);
  assert.equal(button('Planlegg på nytt').disabled, true);
  typeInto(field('Dato'), '2020-01-02');
  typeInto(field('Klokkeslett'), '08:15');
  await later();
  assert.match(pageText(), /Velg et tidspunkt fram i tid/);
  assert.equal(button('Planlegg på nytt').disabled, true);
  await click(button('Planlegg på nytt'));
  await later();
  assert.equal(late.lastSentSubject, undefined);
});

test('a failed test send stays on the panel and 403 with a code is not the staff view', async () => {
  const state = { allowed: true, reason: '', items: [], n: 0, gate: null, testError: { status: 403, body: { code: 'test_recipient', message: 'Only the owner or an approved test address' } } };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  await click(button('Test'));
  await later();
  await click(button('Send test'));
  await later();
  await later();
  assert.match(pageText(), /Testen kan bare sendes til eieren eller en godkjent testadresse/);
  assert.equal(pageText().includes('Bare eier eller admin'), false);
  assert.equal(pageText().includes('Only the owner'), false);
  assert.ok(field('Testmottaker'));
  state.testError = { status: 403, body: { message: 'Forbidden' } };
  await click(button('Send test'));
  await later();
  await later();
  assert.equal(pageText().includes('Bare eier eller admin'), false);
  assert.equal(pageText().includes('Forbidden'), false);
  assert.match(pageText(), /Noe gikk galt/);
});

test('send and test send save the subject on screen first and stop when the save fails', async () => {
  const state = { allowed: true, reason: '', items: [], n: 0, gate: null };
  const calls = stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  await click(button('Mal'));
  await later();
  typeInto(field('Emne'), 'Nytt emne fra skjermen');
  await click(button('Test'));
  await later();
  await click(button('Send test'));
  await later();
  await later();
  const testPut = calls.filter((call) => call.method === 'PUT').at(-1);
  const testSend = calls.filter((call) => call.url.endsWith('/email/test-send')).at(-1);
  assert.equal(testPut.body.subject, 'Nytt emne fra skjermen');
  assert.ok(calls.indexOf(testPut) < calls.indexOf(testSend));

  await click(button('Mal'));
  await later();
  typeInto(field('Emne'), 'Enda nyere emne');
  await click(button('Send nå/Planlegg'));
  await later();
  await clickConfirmed('Send nå');
  const put = calls.filter((call) => call.method === 'PUT').at(-1);
  const send = calls.filter((call) => call.method === 'POST' && call.url.endsWith('/send')).at(-1);
  assert.equal(put.body.subject, 'Enda nyere emne');
  assert.ok(calls.indexOf(put) < calls.indexOf(send));
  assert.equal(state.lastSentSubject, 'Enda nyere emne');

  await click(button('Tilbake til listen'));
  await later();
  await click(button('Ny kampanje'));
  await later();
  typeInto(field('Navn'), 'Stoppes');
  typeInto(field('Emne'), 'Første');
  await click(button('Neste'));
  await later();
  await later();
  await checkList('Nyheter');
  await click(button('Neste'));
  await later();
  await click(button('Neste'));
  await later();
  await click(button('Mal'));
  await later();
  typeInto(field('Emne'), 'Skal ikke sendes');
  state.failSave = true;
  await click(button('Send nå/Planlegg'));
  await later();
  const sentBefore = calls.filter((call) => call.method === 'POST' && call.url.endsWith('/send')).length;
  await clickConfirmed('Send nå');
  assert.equal(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/send')).length, sentBefore);
  assert.match(pageText(), /Kampanjen ble endret/);
});

test('a quality refusal shows the Norwegian sentence for each code and never the English message', async () => {
  const state = {
    allowed: true,
    reason: '',
    items: [],
    n: 0,
    gate: null,
    sendError: {
      status: 422,
      body: {
        code: 'quality',
        errors: [
          { code: 'unsubscribe_missing', message: 'Marketing email needs the unsubscribe link ({{unsubscribeUrl}}).' },
          { code: 'sender_block_missing', message: 'Marketing email must name the seller (legal name, organisation number and address) in its footer.' },
          { code: 'too_large', message: 'The email is 120 KB; it must stay under 100 KB or Gmail clips it.' },
          { code: 'image_not_absolute', message: 'Image address must be an absolute https address: /a.png' },
          { code: 'image_host_not_allowed', message: 'Image host is not allowed: cdn.example' },
          { code: 'image_alt_missing', message: 'Image without alt text: https://cdn.example/a.png' },
          { code: 'link_not_absolute', message: 'Link must be an absolute address: /x' },
          { code: 'button_contrast', message: 'Button text #fff on #eee has contrast 1.2; it must be at least 4.5.' },
          { code: 'sender_identity_missing', message: 'Missing sender information (legal name, org number or personal name, address and email).' },
          { code: 'subject_length', message: 'The subject must be 1 to 150 characters.' },
          { code: 'text_too_short', message: 'The text version must have at least 200 characters.' },
        ],
      },
    },
  };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  await clickConfirmed('Send nå');
  const text = pageText();
  for (const sentence of [
    'Start fra en mal, eller la feltet stå tomt',
    'E-posten er for stor',
    'Et bilde må ha en full https-adresse',
    'Et bilde ligger på en adresse som ikke er tillatt',
    'Et bilde mangler en beskrivelse',
    'En lenke må være en full adresse',
    'Teksten på en knapp har for svak kontrast',
    'Avsenderen mangler',
    'Emnet må være fra 1 til 150 tegn',
    'Tekstversjonen er for kort',
  ]) assert.match(text, new RegExp(sentence));
  assert.equal(text.includes('unsubscribe'), false);
  assert.equal(text.includes('Marketing email'), false);
  assert.equal(text.includes('Gmail'), false);
  assert.equal(text.includes('cdn.example'), false);
  assert.equal((text.match(/Start fra en mal/g) || []).length, 1);
  assert.ok(document.querySelector('[role="alert"]').className.includes('break-words'));
});

test('paused, legacy and not_draft on send each have their own sentence', async () => {
  const state = { allowed: true, reason: '', items: [], n: 0, gate: null, sendError: { status: 409, body: { code: 'paused', reason: 'hub_paused', message: 'Sending is paused by the hub' } } };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  await clickConfirmed('Send nå');
  assert.match(pageText(), /Utsending er satt på pause/);
  assert.equal(pageText().includes('hub_paused'), false);
  assert.equal(pageText().includes('Sending is paused by the hub'), false);
  state.sendError = { status: 409, body: { code: 'legacy', message: 'legacy mode' } };
  await clickConfirmed('Send nå');
  assert.match(pageText(), /den gamle e-posten/);
  assert.equal(pageText().includes('legacy mode'), false);
  state.sendError = { status: 403, body: { code: 'not_enabled', message: 'Forbidden' } };
  await clickConfirmed('Send nå');
  assert.match(pageText(), /E-post er slått av/);
  state.sendError = { status: 403, body: { code: 'suspended', message: 'Forbidden' } };
  await clickConfirmed('Send nå');
  assert.match(pageText(), /Utsending er stanset/);
  state.sendError = { status: 403, body: { code: 'not_entitled', message: 'Forbidden' } };
  await clickConfirmed('Send nå');
  assert.match(pageText(), /Kampanjer er ikke med i planen/);
  assert.equal(pageText().includes('Bare eier eller admin'), false);
  assert.equal(pageText().includes('Forbidden'), false);
  state.sendError = { status: 409, body: { code: 'not_draft', message: 'already sent' } };
  await clickConfirmed('Send nå');
  assert.match(pageText(), /Kampanjen er ferdig\. Lag en kopi for å sende den på nytt/);
  assert.equal(pageText().includes('already sent'), false);
  assert.equal(pageText().includes('not_draft'), false);
});

test('opening a row clears stats and preview and ignores a response for a campaign that is no longer open', async () => {
  const state = {
    allowed: true,
    reason: '',
    n: 2,
    gate: null,
    stats: { sent: 8 },
    delayPreview: true,
    items: [
      campaignRow({ id: 'cmp_a', name: 'Første', status: 'draft' }),
      campaignRow({ id: 'cmp_b', name: 'Andre', status: 'draft', updatedAt: '2026-12-02T08:00:00.000Z' }),
      campaignRow({ id: 'cmp_c', name: 'Tredje', status: 'sent', updatedAt: '2026-12-01T08:00:00.000Z' }),
    ],
  };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await click(labelled('Åpne Tredje'));
  await later();
  await later();
  const sentStat = () => [...document.querySelectorAll('dt')].find((el) => el.textContent.trim() === 'Sendt')?.nextElementSibling?.textContent.trim();
  assert.equal(sentStat(), '8');
  await click(button('Tilbake til listen'));
  await later();
  state.delayResults = true;
  await click(labelled('Åpne Tredje'));
  await later();
  assert.match(pageText(), /Ingen tall ennå/);
  assert.equal(pageText().includes('8'), false);
  const staleResults = state.delayedResults.at(-1);
  await click(button('Tilbake til listen'));
  await later();
  assert.equal(sentStat(), undefined);
  state.delayResults = false;
  state.stats = { sent: 3 };
  await click(labelled('Åpne Første'));
  await later();
  await later();
  await click(button('Mottakere'));
  await until(() => state.delayedPreviews?.length >= 1, 'the first recipient preview');
  const stalePreview = state.delayedPreviews.at(-1);
  const previewsBefore = state.delayedPreviews.length;
  await click(button('Tilbake til listen'));
  await later();
  await click(labelled('Åpne Andre'));
  await later();
  await later();
  await click(button('Mottakere'));
  await later();
  staleResults.resolve(response(200, { ok: true, id: 'cmp_c', status: 'failed', stats: { sent: 9 } }));
  stalePreview.resolve(response(200, { ok: true, count: 7, samples: ['z***@example.invalid'] }));
  await later();
  await later();
  assert.equal(pageText().includes('Feilet'), false);
  assert.equal(pageText().includes('9'), false);
  assert.equal(pageText().includes('z***@example.invalid'), false);
  await until(() => state.delayedPreviews.length > previewsBefore, 'the second recipient preview');
  state.delayedPreviews.at(-1).resolve(response(200, { ok: true, count: 1, samples: ['å***@example.invalid'] }));
  await later();
  await later();
  assert.match(pageText(), /å\*\*\*@example\.invalid/);
  assert.equal(pageText().includes('z***@example.invalid'), false);
  assert.equal(pageText().includes('Feilet'), false);
});

test('a non-draft moves on with Neste and send stays hidden, and a scheduled campaign cannot be cancelled once campaigns are off', async () => {
  const state = {
    allowed: true,
    reason: '',
    n: 1,
    gate: null,
    items: [campaignRow({ id: 'cmp_sent', name: 'Ferdig', status: 'sent', subject: 'Gammel' })],
  };
  const calls = stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.equal(shown('Send nå'), false);
  assert.equal(shown('Lag kopi'), true);
  await click(button('Åpne'));
  await later();
  await later();
  assert.equal(shown('Send nå'), false);
  assert.equal(shown('Lag kopi'), true);
  const puts = () => calls.filter((call) => call.method === 'PUT').length;
  const before = puts();
  await click(button('Mal'));
  await later();
  await click(button('Neste'));
  await later();
  assert.equal(puts(), before);
  assert.equal(document.querySelector('[aria-current="step"]')?.textContent.trim(), 'Mottakere');

  state.items = [campaignRow({ id: 'cmp_plan', name: 'Senere', status: 'scheduled', scheduledAt: '2026-12-20T08:30:00.000Z' })];
  state.gate = null;
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  state.gate = 'feature_off';
  await click(button('Åpne'));
  await later();
  await later();
  assert.match(pageText(), /Kampanjer er slått av for dette nettstedet/);
  assert.equal(shown('Avbryt utsending'), false);
  assert.equal(shown('Send nå'), false);
});

test('Lag kopi opens a new draft at Mal and reports not_found and busy', async () => {
  const state = {
    allowed: true,
    reason: '',
    n: 4,
    gate: null,
    items: [
      campaignRow({ id: 'cmp_sent', name: 'Sendt en', status: 'sent', updatedAt: '2026-12-04T08:00:00.000Z' }),
      campaignRow({ id: 'cmp_fail', name: 'Feilet en', status: 'failed', updatedAt: '2026-12-03T08:00:00.000Z', failReasons: ['link_not_allowed'] }),
      campaignRow({ id: 'cmp_stop', name: 'Avbrutt en', status: 'cancelled', updatedAt: '2026-12-02T08:00:00.000Z' }),
      campaignRow({ id: 'cmp_old', name: 'Utløpt en', status: 'expired', updatedAt: '2026-12-01T08:00:00.000Z' }),
    ],
  };
  const calls = stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  for (const name of ['Sendt en', 'Feilet en', 'Avbrutt en', 'Utløpt en']) {
    assert.ok(pageText().includes(name));
  }
  assert.equal([...document.querySelectorAll('button')].filter((el) => el.textContent.trim() === 'Lag kopi').length, 4);
  state.copyCode = 'not_found';
  await click(button('Lag kopi'));
  await later();
  await later();
  assert.match(pageText(), /Kampanjen finnes ikke/);
  assert.equal(calls.some((call) => call.url.endsWith('/copy')), true);
  state.copyCode = 'busy';
  await click(button('Lag kopi'));
  await later();
  await later();
  assert.match(pageText(), /Vent litt og prøv igjen/);
  state.copyCode = '';
  await click(button('Åpne'));
  await later();
  await later();
  await click(button('Lag kopi'));
  await later();
  await later();
  assert.equal(document.querySelector('[aria-current="step"]')?.textContent.trim(), 'Mal');
  assert.equal(field('Navn').value, 'Sendt en (kopi)');
  const copied = calls.filter((call) => call.method === 'POST' && call.url.endsWith('/copy')).at(-1);
  assert.equal(copied.url.endsWith('/email/campaigns/cmp_sent/copy'), true);
});

test('waiting_hub is a sentence, complaints are Klager, and the step heading takes focus', async () => {
  const state = {
    allowed: true,
    reason: '',
    n: 1,
    gate: null,
    stats: { complained: 2 },
    items: [campaignRow({
      id: 'cmp_wait',
      name: 'Holdt av nav',
      status: 'sending',
      paused: { count: 2, reason: 'waiting_hub' },
    })],
  };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /E-posttjenesten ba oss vente/);
  assert.equal(pageText().includes('waiting_hub'), false);
  assert.equal(labelled('Åpne Holdt av nav')?.getAttribute('aria-label'), 'Åpne Holdt av nav');
  await click(button('Åpne'));
  await later();
  await later();
  const complained = [...document.querySelectorAll('dt')].find((el) => el.textContent.includes('Klag'));
  assert.equal(complained?.textContent, 'Klager');
  await click(button('Tilbake til listen'));
  await later();
  await click(button('Ny kampanje'));
  await later();
  assert.equal(document.activeElement?.tagName, 'H2');
  assert.match(document.activeElement.textContent, /Mal/);
  typeInto(field('Navn'), 'Fokus');
  await click(button('Neste'));
  await later();
  await later();
  assert.equal(document.activeElement?.tagName, 'H2');
  assert.match(document.activeElement.textContent, /Mottakere/);
});

test('Send nå and Avbryt utsending ask before they run', async () => {
  const calls = stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: null }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  const pending = click(button('Send nå'));
  await later();
  assert.match(pageText(), /Sende kampanjen nå/);
  assert.equal(calls.some((call) => call.url.endsWith('/send')), false);
  await confirmChoice();
  await pending;
  await later();
  assert.equal(calls.filter((call) => call.url.endsWith('/send')).length, 1);
  const cancel = click(button('Avbryt utsending'));
  await later();
  assert.match(pageText(), /Avbryte utsendingen/);
  assert.equal(calls.some((call) => call.url.endsWith('/cancel')), false);
  await confirmChoice();
  await cancel;
  await later();
  assert.equal(calls.filter((call) => call.url.endsWith('/cancel')).length, 1);
});

function wrapApi(state, over) {
  const base = memoryApi(state);
  return (url, method, body) => over(url, method, body) || base(url, method, body);
}

test('H1 campaigns_unreadable on save and on send is a Norwegian sentence, never the code', async () => {
  const state = { allowed: true, reason: '', items: [], n: 0, gate: null };
  stub(wrapApi(state, (url, method) => (state.unreadable && (method === 'PUT' || (method === 'POST' && url.endsWith('/email/campaigns'))) ? response(500, { ok: false, code: 'campaigns_unreadable' }) : null)));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  state.unreadable = true;
  await click(button('Ny kampanje'));
  await later();
  typeInto(field('Navn'), 'Nyhet');
  await click(button('Neste'));
  await later();
  await later();
  const alert = document.querySelector('[role="alert"]')?.textContent || '';
  assert.match(alert, /Noe gikk galt/, pageText());
  assert.equal(pageText().includes('campaigns_unreadable'), false);
  assert.equal(/could not be read|unreadable/i.test(pageText()), false);

  const s2 = { allowed: true, reason: '', items: [], n: 0, gate: null };
  stub(memoryApi(s2));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  s2.sendError = { status: 500, body: { ok: false, code: 'campaigns_unreadable' } };
  await clickConfirmed('Send nå');
  assert.match(document.querySelector('[role="alert"]')?.textContent || '', /Noe gikk galt/);
  assert.equal(pageText().includes('campaigns_unreadable'), false);
  s2.sendError = { status: 500, body: { ok: false, code: 'no_such_thing', message: 'The hub exploded' } };
  await clickConfirmed('Send nå');
  assert.match(document.querySelector('[role="alert"]')?.textContent || '', /Noe gikk galt/);
  assert.equal(pageText().includes('exploded'), false);
  assert.equal(pageText().includes('no_such_thing'), false);
});

test('H2 a cancelled campaign offers copy, never send, on any step; a send refused not_draft says finished', async () => {
  const state = { allowed: true, reason: '', n: 1, gate: null, items: [campaignRow({ id: 'cmp_x', name: 'Stoppet', status: 'cancelled' })] };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.equal(shown('Lag kopi'), true);
  assert.equal(shown('Planlegg på nytt'), false);
  await click(button('Åpne'));
  await later();
  await later();
  for (const step of ['Mal', 'Mottakere', 'Test', 'Send nå/Planlegg', 'Resultater']) {
    await click(button(step));
    await later();
    assert.equal(shown('Send nå'), false, step);
    assert.equal(shown('Planlegg'), false, step);
    assert.equal(shown('Avbryt utsending'), false, step);
  }
  const s2 = { allowed: true, reason: '', items: [], n: 0, gate: null };
  stub(memoryApi(s2));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  s2.sendError = { status: 409, body: { ok: false, code: 'not_draft' } };
  await clickConfirmed('Send nå');
  assert.match(pageText(), /Kampanjen er ferdig/);
  assert.equal(pageText().includes('not_draft'), false);
  const made = s2.items.find((item) => item.name === 'Nyhet');
  made.status = 'cancelled';
  s2.sendError = null;
  await clickConfirmed('Send nå');
  assert.match(pageText(), /Kampanjen er ferdig/);
  assert.equal(shown('Lag kopi'), true);
  assert.equal(shown('Send nå'), false);
});

test('H3 an expired campaign with expiredCount renders, says the time passed, and clears the old time', async () => {
  const state = { allowed: true, reason: '', n: 1, gate: null, items: [campaignRow({ id: 'cmp_e', name: 'Holdt', status: 'expired', scheduledAt: '', skippedCount: 0, expiredCount: 37 })] };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  assert.match(pageText(), /Utløpt/);
  assert.equal(pageText().includes('expired'), false);
  assert.equal(pageText().includes('expiredCount'), false);
  await click(button('Åpne'));
  await later();
  await later();
  assert.match(pageText(), /Tidspunktet er passert/);
  assert.match(pageText(), /Utsendingen ventet for lenge og ble stoppet/);
  assert.match(pageText(), /Utløpt: 37/);
  assert.equal(field('Dato').value, '');
  assert.equal(shown('Send nå'), true);
  assert.equal(shown('Lag kopi'), true);
});

test('H4 cancel while the engine is off says so in Norwegian, never Not found', async () => {
  const state = { allowed: true, reason: '', n: 1, gate: null, items: [campaignRow({ id: 'cmp_s', name: 'Går', status: 'sending' })] };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await click(button('Åpne'));
  await later();
  await later();
  state.gate = 'disabled';
  await clickConfirmed('Avbryt utsending');
  assert.match(document.querySelector('[role="alert"]')?.textContent || '', /ingenting sendes før e-post er slått på/);
  assert.equal(pageText().includes('Not found'), false);
});

test('H5 a slow save of campaign A does not take over campaign B opened meanwhile', async () => {
  const state = {
    allowed: true,
    reason: '',
    n: 2,
    gate: null,
    items: [
      campaignRow({ id: 'cmp_a', name: 'Alfa', status: 'draft', updatedAt: '2026-12-03T08:00:00.000Z' }),
      campaignRow({ id: 'cmp_b', name: 'Beta', status: 'draft', updatedAt: '2026-12-02T08:00:00.000Z' }),
    ],
  };
  const held = [];
  stub(wrapApi(state, (url, method) => {
    if (state.delayPut && method === 'PUT') return new Promise((resolve) => { held.push({ url, resolve }); });
    return null;
  }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await click(labelled('Åpne Alfa'));
  await later();
  await later();
  typeInto(field('Navn'), 'Alfa endret');
  state.delayPut = true;
  const pending = click(button('Neste'));
  await later();
  await click(button('Tilbake til listen'));
  await later();
  await later();
  await click(labelled('Åpne Beta'));
  await later();
  await later();
  assert.equal(field('Navn')?.value, 'Beta');
  const row = state.items.find((item) => item.id === 'cmp_a');
  held[0].resolve(response(200, { ok: true, campaign: { ...row, name: 'Alfa endret' }, allowed: true, reason: '' }));
  await pending;
  await later();
  await later();
  const stepNow = document.querySelector('[aria-current="step"]')?.textContent.trim();
  assert.equal(stepNow, 'Mal', `step moved to ${stepNow}`);
  assert.equal(field('Navn')?.value, 'Beta', `the screen now shows ${field('Navn')?.value}`);
});

test('H5b a slow save during Send does not post campaign A after campaign B was opened', async () => {
  const state = {
    allowed: true,
    reason: '',
    n: 2,
    gate: null,
    items: [
      campaignRow({ id: 'cmp_a', name: 'Alfa', status: 'draft', subject: 'Emne A', listIds: ['list-nyheter'], updatedAt: '2026-12-03T08:00:00.000Z' }),
      campaignRow({ id: 'cmp_b', name: 'Beta', status: 'draft', subject: 'Emne B', listIds: ['list-nyheter'], updatedAt: '2026-12-02T08:00:00.000Z' }),
    ],
  };
  const held = [];
  const calls = stub(wrapApi(state, (url, method) => {
    if (state.delayPut && method === 'PUT') return new Promise((resolve) => { held.push({ url, resolve }); });
    return null;
  }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await click(labelled('Åpne Alfa'));
  await later();
  await later();
  typeInto(field('Emne'), 'Alfa nytt emne');
  await click(button('Send nå/Planlegg'));
  await later();
  state.delayPut = true;
  const pending = click(button('Send nå'));
  await later();
  await confirmChoice();
  await later();
  assert.equal(held.length, 1);
  await click(button('Tilbake til listen'));
  await later();
  await later();
  await click(labelled('Åpne Beta'));
  await later();
  await later();
  const row = state.items.find((item) => item.id === 'cmp_a');
  held[0].resolve(response(200, { ok: true, campaign: { ...row, subject: 'Alfa nytt emne' }, allowed: true, reason: '' }));
  await pending;
  await later();
  await later();
  assert.equal(field('Navn')?.value, 'Beta');
  assert.equal(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/send')).length, 0);
  await click(button('Send nå/Planlegg'));
  await later();
  await clickConfirmed('Send nå');
  const sends = calls.filter((call) => call.method === 'POST' && call.url.endsWith('/send'));
  assert.equal(sends.length, 1);
  assert.equal(sends[0].url.includes('/email/campaigns/cmp_b/send'), true);
});

test('H10 a hub code the panel does not know on test send is still Norwegian (no English, no code)', async () => {
  const state = { allowed: true, reason: '', items: [], n: 0, gate: null, testError: { status: 409, body: { ok: false, code: 'suppressed' } } };
  stub(memoryApi(state));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  await click(button('Test'));
  await later();
  await click(button('Send test'));
  await later();
  await later();
  let alert = document.querySelector('[role="alert"]')?.textContent || '';
  assert.match(alert, /Adressen er blokkert/);
  assert.equal(alert.includes('suppressed'), false);
  state.testError = { status: 400, body: { ok: false, code: 'empty_body' } };
  await click(button('Send test'));
  await later();
  await later();
  alert = document.querySelector('[role="alert"]')?.textContent || '';
  assert.match(alert, /ikke noe innhold/);
  assert.equal(alert.includes('empty_body'), false);
  state.testError = { status: 422, body: { ok: false, code: 'image_not_allowed' } };
  await click(button('Send test'));
  await later();
  await later();
  alert = document.querySelector('[role="alert"]')?.textContent || '';
  assert.match(alert, /Et bilde er ikke tillatt/);
  assert.equal(alert.includes('image_not_allowed'), false);
  state.testError = 'network';
  await click(button('Send test'));
  await later();
  await later();
  alert = document.querySelector('[role="alert"]')?.textContent || '';
  assert.match(alert, /Fikk ikke kontakt med serveren/);
  assert.equal(alert.includes('offline'), false);
});

test('H12 a time that passes while the screen is open shows the future error and does not send', async () => {
  const calls = stub(memoryApi({ allowed: true, reason: '', items: [], n: 0, gate: null }));
  await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
  await reachSend();
  const soon = osloParts(new Date(Date.now() + 2 * 60_000));
  typeInto(field('Dato'), soon.date);
  typeInto(field('Klokkeslett'), soon.time);
  await later();
  assert.equal(button('Planlegg').disabled, false);
  const RealDate = Date;
  const shift = 10 * 60_000;
  globalThis.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + shift); }
    static now() { return RealDate.now() + shift; }
  };
  try {
    await click(button('Planlegg'));
    await later();
    await later();
    assert.equal(calls.filter((call) => call.url.endsWith('/send')).length, 0);
    assert.match(document.querySelector('[role="alert"]')?.textContent || '', /Velg et tidspunkt fram i tid/);
  }
  finally {
    globalThis.Date = RealDate;
  }
});

test('the send step of a closed campaign shows a sentence, and a copy where one can be made', async () => {
  const specs = [
    ['sent', 'Kampanjen er sendt', true],
    ['failed', 'Kampanjen feilet', true],
    ['cancelled', 'Kampanjen er avbrutt', true],
    ['scheduled', 'Kampanjen er planlagt', false],
    ['sending', 'Kampanjen sendes nå', false],
    ['expired', 'Utsendingen ventet for lenge', true],
  ];
  for (const [status, sentence, copy] of specs) {
    stub(memoryApi({
      allowed: true,
      reason: '',
      n: 1,
      gate: null,
      items: [campaignRow({ id: `cmp_${status}`, name: 'Rad', status, scheduledAt: status === 'scheduled' ? '2026-12-20T08:30:00.000Z' : '' })],
    }));
    await render(ui.CampaignsPanel, { title: 'Kampanjer', isOwner: true });
    await click(button('Åpne'));
    await later();
    await later();
    await click(button('Send nå/Planlegg'));
    await later();
    assert.match(pageText(), new RegExp(sentence), status);
    assert.equal(shown('Lag kopi'), copy, status);
    assert.equal(shown('Send nå'), status === 'expired', status);
  }
});
