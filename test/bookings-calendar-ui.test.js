// Bookings calendar: row mapping, the week and day page, and a clash shown as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { ROUTES } from '../client/app/routes.js';
import { eventsOnDay } from '../client/ui/calendar-model.js';
import { hasJargon } from '../scripts/jargon-check.mjs';
import {
  UNASSIGNED,
  bookingEvents,
  bookingResources,
  bookingZone,
  bookingsInRange,
  bookingsOnDays,
  bookingsPath,
  eventTitle,
  firstName,
  visibleBounds,
  wallTime,
} from '../client/panels/bookings/bookings-model.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => JSON.parse(readFileSync(path.join(ROOT, '..', file), 'utf8'));
const nb = read('client/panels/bookings/nb.json');
const en = read('client/panels/bookings/en.json');
const shopNb = read('client/panels/shop/nb.json');
const shopEn = read('client/panels/shop/en.json');

const STATUSES = ['confirmed', 'pending', 'completed', 'no_show', 'cancelled'];

test('bookings model maps rows to events and staff resources', () => {
  const row = {
    id: 'bk1',
    productName: 'Klipptime',
    customerName: 'Kari Nord',
    staffId: 'st1',
    staffName: 'Sara Sol',
    status: 'confirmed',
    start: '2026-06-02T08:00:00.000Z',
    end: '2026-06-02T08:45:00.000Z',
    customerEmail: 'kari@example.invalid',
  };
  const [event] = bookingEvents([row]);
  assert.equal(event.id, 'bk1');
  assert.equal(event.title, 'Klipptime · Kari');
  assert.equal(event.resourceId, 'st1');
  assert.equal(event.resourceLabel, 'Sara Sol');
  assert.equal(event.tone, 'success');
  assert.equal(event.start, row.start);
  assert.equal(event.end, row.end);
  assert.equal(firstName('  Kari Nord '), 'Kari');
  assert.equal(eventTitle({ productName: 'Klipptime' }), 'Klipptime');
  assert.equal(bookingEvents([{ id: '', start: row.start }]).length, 0);
  assert.equal(bookingEvents([null]).length, 0);

  const staff = [
    { id: 'st1', name: 'Sara Sol', active: true },
    { id: 'st2', name: 'Bo Vik', active: false },
  ];
  assert.deepEqual(bookingResources(staff, [row]), [{ id: 'st1', label: 'Sara Sol' }]);
  assert.deepEqual(bookingResources(staff, [{ staffId: 'st2', staffName: 'Bo Vik' }]), [
    { id: 'st1', label: 'Sara Sol' },
    { id: 'st2', label: 'Bo Vik' },
  ]);
  assert.deepEqual(bookingResources([], [{ staffId: '' }], 'Ikke tildelt'), [{ id: UNASSIGNED, label: 'Ikke tildelt' }]);
  assert.match(bookingsPath('week', new Date(2026, 5, 2)), /^\/shop\/admin\/bookings\?from=.+&to=.+$/);
});

test('bookings model keeps a booking that crosses midnight on both days', () => {
  const start = new Date(2026, 5, 1, 23, 15, 0, 0);
  const end = new Date(2026, 5, 2, 0, 45, 0, 0);
  const row = {
    id: 'bk-night',
    productName: 'Kveldsklipp',
    customerName: 'Kari Nord',
    staffId: 'st1',
    staffName: 'Sara Sol',
    status: 'pending',
    start: start.toISOString(),
    end: end.toISOString(),
  };
  const events = bookingEvents([row]);
  assert.equal(events.length, 1);
  assert.equal(events[0].end, row.end);
  const day1 = new Date(2026, 5, 1);
  const day2 = new Date(2026, 5, 2);
  const day3 = new Date(2026, 5, 3);
  assert.equal(eventsOnDay(events, day1).some((item) => item.id === 'bk-night'), true);
  assert.equal(eventsOnDay(events, day2).some((item) => item.id === 'bk-night'), true);
  assert.equal(bookingsInRange([row], day1, day2).length, 1);
  assert.equal(bookingsInRange([row], day2, day3).length, 1);
  const morning = {
    ...row,
    id: 'bk-day',
    start: new Date(2026, 5, 1, 10, 0, 0, 0).toISOString(),
    end: new Date(2026, 5, 1, 11, 0, 0, 0).toISOString(),
  };
  assert.equal(bookingsInRange([morning], day2, day3).length, 0);
  assert.equal(eventsOnDay(bookingEvents([morning]), day2).length, 0);
});

/** ISO instant whose clock in `timeZone` is hour:minute on this local calendar day. */
function shopInstant(day, hour, minute, timeZone) {
  const y = day.getFullYear();
  const m = day.getMonth();
  const d = day.getDate();
  let utc = Date.UTC(y, m, d, hour, minute);
  for (let i = 0; i < 4; i += 1) {
    const wall = wallTime(new Date(utc), timeZone);
    const want = new Date(y, m, d, hour, minute).getTime();
    const delta = (wall ? wall.getTime() : NaN) - want;
    if (!Number.isFinite(delta) || delta === 0) break;
    utc -= delta;
  }
  return new Date(utc).toISOString();
}

function assertShopClock(iso, day, hour, minute, timeZone) {
  const wall = wallTime(iso, timeZone);
  assert.ok(wall);
  assert.equal(wall.getFullYear(), day.getFullYear());
  assert.equal(wall.getMonth(), day.getMonth());
  assert.equal(wall.getDate(), day.getDate());
  assert.equal(wall.getHours(), hour);
  assert.equal(wall.getMinutes(), minute);
}

test('a booking at 00:30 shop time on the first visible day is kept when the browser zone is behind the shop zone', () => {
  const date = new Date(2026, 5, 2);
  const zone = bookingZone('Europe/Oslo');
  const bounds = visibleBounds('week', date);
  const first = bounds.from;
  assert.equal(first.getFullYear(), 2026);
  assert.equal(first.getMonth(), 5);
  assert.equal(first.getDate(), 1);
  const early = {
    id: 'bk-early',
    productName: 'Morgenklipp',
    customerName: 'Ada Berg',
    start: shopInstant(first, 0, 30, zone),
    end: shopInstant(first, 1, 0, zone),
  };
  assertShopClock(early.start, first, 0, 30, zone);
  assertShopClock(early.end, first, 1, 0, zone);
  const shown = bookingsOnDays([early], 'week', date, zone);
  assert.deepEqual(shown, [early]);
  const drawn = eventsOnDay(bookingEvents(shown, zone), first);
  assert.equal(drawn.some((event) => event.id === early.id), true);
});

test('a booking at 23:30 shop time on the last visible day is kept; one at 00:10 on the day after is not', () => {
  const date = new Date(2026, 5, 2);
  const zone = bookingZone('Europe/Oslo');
  const bounds = visibleBounds('week', date);
  const last = new Date(bounds.to.getTime());
  last.setDate(last.getDate() - 1);
  const late = {
    id: 'bk-late',
    productName: 'Senkveld',
    customerName: 'Nils Holm',
    start: shopInstant(last, 23, 30, zone),
    end: shopInstant(last, 23, 50, zone),
  };
  const after = {
    id: 'bk-after',
    productName: 'Neste dag',
    customerName: 'Nils Holm',
    start: shopInstant(bounds.to, 0, 10, zone),
    end: shopInstant(bounds.to, 0, 40, zone),
  };
  assertShopClock(late.start, last, 23, 30, zone);
  assertShopClock(after.start, bounds.to, 0, 10, zone);
  assert.deepEqual(bookingsOnDays([late, after], 'week', date, zone).map((row) => row.id), ['bk-late']);
  assert.equal(eventsOnDay(bookingEvents([late], zone), last).some((event) => event.id === late.id), true);
  assert.equal(eventsOnDay(bookingEvents([after], zone), last).length, 0);
});

test('a booking that crosses midnight appears on both days of the day view', () => {
  const zone = bookingZone('Europe/Oslo');
  const day = new Date(2026, 5, 2);
  const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const row = {
    id: 'bk-cross',
    productName: 'Nattpass',
    customerName: 'Ada Berg',
    start: shopInstant(day, 23, 15, zone),
    end: shopInstant(next, 0, 45, zone),
  };
  assertShopClock(row.start, day, 23, 15, zone);
  assertShopClock(row.end, next, 0, 45, zone);
  assert.deepEqual(bookingsOnDays([row], 'day', day, zone).map((item) => item.id), [row.id]);
  assert.deepEqual(bookingsOnDays([row], 'day', next, zone).map((item) => item.id), [row.id]);
  const events = bookingEvents([row], zone);
  assert.equal(eventsOnDay(events, day).some((event) => event.id === row.id), true);
  assert.equal(eventsOnDay(events, next).some((event) => event.id === row.id), true);
});

test('a missing end and non-array input are handled', () => {
  const zone = bookingZone('Europe/Oslo');
  const day = new Date(2026, 5, 2);
  const start = shopInstant(day, 12, 0, zone);
  const missing = { id: 'bk-open', productName: 'Åpen time', customerName: 'Ada Berg', start };
  const backward = { id: 'bk-back', start, end: shopInstant(day, 11, 0, zone) };
  const same = { id: 'bk-same', start, end: start };
  const rows = [missing, backward, same];
  const before = JSON.stringify(rows);
  assert.deepEqual(bookingsOnDays(rows, 'day', day, zone).map((row) => row.id), ['bk-open', 'bk-back', 'bk-same']);
  assert.equal(JSON.stringify(rows), before);
  assert.notEqual(bookingsOnDays(rows, 'day', day, zone), rows);
  assert.deepEqual(bookingsOnDays([{ id: 'bk-bad', start: 'not-a-date' }], 'day', day, zone), []);
  assert.deepEqual(bookingsOnDays(null, 'day', day, zone), []);
  assert.deepEqual(bookingsOnDays(undefined, 'week', day, zone), []);
  assert.deepEqual(bookingsOnDays('rows', 'day', day, zone), []);
});

test('BookingsPage uses bookingsOnDays', () => {
  const source = readFileSync(path.join(ROOT, '..', 'client/panels/bookings/BookingsPage.jsx'), 'utf8');
  assert.match(source, /bookingsOnDays\(\s*rows\s*,\s*view\s*,\s*date\s*,\s*zone\s*\)/);
  assert.equal(/bookingsInRange\s*\(/.test(source), false);
  const zoneAt = source.indexOf('const zone = bookingZone(zoneName)');
  const shownAt = source.indexOf('bookingsOnDays(');
  assert.ok(zoneAt !== -1 && shownAt !== -1 && zoneAt < shownAt);
});

test('bookings route points at the new page', () => {
  const route = ROUTES.find((item) => item.id === 'bookings');
  assert.ok(route);
  assert.equal(route.path, '/bookings');
  assert.equal(route.screen, 'BookingsScreen');
  assert.equal(route.group, 'bookings');
  assert.equal(route.feature, 'shop.bookings');
  assert.equal(route.tab, 'bookings');
  assert.equal(route.nav, true);
  assert.match(String(route.load), /import\(['"]\.\.\/panels\/bookings\/screens\.jsx['"]\)/);
  const source = readFileSync(path.join(ROOT, '..', 'client/panels/bookings/screens.jsx'), 'utf8');
  assert.match(source, /export function BookingsScreen\b/);
  const shop = readFileSync(path.join(ROOT, '..', 'client/panels/shop/screens.jsx'), 'utf8');
  assert.match(shop, /export const BookingsScreen\b/);
});

test('legacy bookings route is reachable with the same access as bookings', async () => {
  const { findRoute, resolvePath, routeAccess } = await import('../client/app/access.js');
  const legacy = ROUTES.find((item) => item.id === 'bookings-legacy');
  const bookings = ROUTES.find((item) => item.id === 'bookings');
  assert.ok(legacy);
  assert.equal(legacy.path, '/bookings/legacy');
  assert.equal(legacy.feature, bookings.feature);
  assert.equal(legacy.tab, bookings.tab);
  assert.equal(legacy.owner, bookings.owner);
  assert.equal(legacy.nav, false);
  assert.equal(legacy.screen, 'BookingsScreen');
  assert.match(String(legacy.load), /import\(['"]\.\.\/panels\/shop\/screens\.jsx['"]\)/);
  const shop = readFileSync(path.join(ROOT, '..', 'client/panels/shop/screens.jsx'), 'utf8');
  assert.match(shop, /export const BookingsScreen = screen\(ShopBookingsPanel\)/);
  assert.match(shop, /<LegacyPanel/);
  assert.equal(findRoute('/bookings/legacy')?.route.id, 'bookings-legacy');
  assert.equal(findRoute('/bookings')?.route.id, 'bookings');
  const on = { rank: 'admin', effective: new Set(['shop.bookings']) };
  assert.equal(resolvePath('/bookings/legacy', on).kind, 'screen');
  assert.equal(resolvePath('/bookings/legacy', on).access, 'ok');
  assert.equal(resolvePath('/bookings', on).route.id, 'bookings');
  for (const rank of ['admin', 'employee', 'writer', 'member']) {
    const sample = { rank, effective: new Set(['shop.bookings']) };
    assert.equal(routeAccess(legacy, sample), routeAccess(bookings, sample), rank);
  }
  const off = { rank: 'admin', effective: new Set() };
  assert.equal(routeAccess(legacy, off), 'off');
  assert.equal(routeAccess(bookings, off), 'off');
});

test('grid hours include a 07:30 and a 19:00 booking and clip a midnight crossing', async () => {
  const model = await import('../client/panels/bookings/bookings-model.js');
  const day = new Date(2026, 5, 2);
  const hours = model.gridHours([
    { start: new Date(2026, 5, 2, 7, 30).toISOString(), end: new Date(2026, 5, 2, 8, 15).toISOString() },
    { start: new Date(2026, 5, 2, 19, 0).toISOString(), end: new Date(2026, 5, 2, 19, 45).toISOString() },
  ], 'day', day);
  assert.equal(hours.startHour, 7);
  assert.equal(hours.endHour, 20);
  const inside = model.gridHours([
    { start: new Date(2026, 5, 2, 10, 0).toISOString(), end: new Date(2026, 5, 2, 11, 0).toISOString() },
  ], 'day', day);
  assert.deepEqual(inside, { startHour: 8, endHour: 18 });
  const night = {
    start: new Date(2026, 5, 2, 23, 15).toISOString(),
    end: new Date(2026, 5, 3, 0, 30).toISOString(),
  };
  assert.deepEqual(model.gridHours([night], 'day', day), { startHour: 8, endHour: 24 });
  assert.deepEqual(model.gridHours([night], 'day', new Date(2026, 5, 3)), { startHour: 0, endHour: 18 });
  assert.deepEqual(model.gridHours([night], 'week', day), { startHour: 0, endHour: 24 });
  assert.deepEqual(model.nextStatuses('pending'), ['confirmed', 'cancelled']);
  assert.deepEqual(model.nextStatuses('confirmed'), ['cancelled']);
  for (const status of ['cancelled', 'completed', 'no_show']) assert.deepEqual(model.nextStatuses(status), []);
});

test('new files use no raw fetch, alert, confirm or hex colour class; nb and en keys match', () => {
  assert.deepEqual(Object.keys(nb).sort(), Object.keys(en).sort());
  assert.ok(Object.keys(nb).length > 0);
  for (const status of STATUSES) {
    assert.equal(nb[`bookings.status.${status}`], shopNb[`shopOps.bookingStatus.${status}`]);
    assert.equal(en[`bookings.status.${status}`], shopEn[`shopOps.bookingStatus.${status}`]);
  }
  const banned = /wave|asoldi|damian|website maker|website creator|\bplan\b|ws\d/i;
  const hex = /\[#[0-9a-fA-F]{3,8}\]|(?:color|background|border|fill|stroke)[a-zA-Z]*:\s*['"]#[0-9a-fA-F]{3,8}/;
  const call = /\b(?:fetch|alert|confirm)\s*\(/;
  const dir = path.join(ROOT, '..', 'client/panels/bookings');
  const files = readdirSync(dir).filter((name) => /\.(jsx?|json)$/.test(name));
  assert.ok(files.includes('BookingsPage.jsx'));
  assert.ok(files.includes('bookings-model.js'));
  for (const name of files) {
    const text = readFileSync(path.join(dir, name), 'utf8');
    assert.equal(call.test(text), false, name);
    assert.equal(hex.test(text), false, name);
    assert.equal(banned.test(text), false, name);
  }
  for (const [file, dict] of [['nb', nb], ['en', en]]) {
    for (const value of Object.values(dict)) {
      assert.equal(hasJargon(value), false, `${file}: ${value}`);
      assert.equal(banned.test(value), false, `${file}: ${value}`);
    }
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

const START = new Date(2026, 5, 2, 10, 0, 0, 0);
const END = new Date(2026, 5, 2, 10, 45, 0, 0);
const ROW = {
  id: 'bk1',
  productName: 'Klipptime',
  customerName: 'Kari Nord',
  customerEmail: 'kari@example.invalid',
  customerPhone: '40000000',
  staffId: 'st1',
  staffName: 'Sara Sol',
  status: 'pending',
  paid: false,
  note: 'Vindu mot gaten',
  start: START.toISOString(),
  end: END.toISOString(),
};
const QUERY = { view: 'week', date: '2026-06-02' };
const STAFF = { bookings: { staff: [{ id: 'st1', name: 'Sara Sol', active: true }] } };

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.history = { replaceState() {}, pushState() {}, back() {}, forward() {} };
dom.window.location = { hash: '#/bookings', pathname: '/admin', search: '', href: 'http://localhost/admin#/bookings', origin: 'http://localhost' };
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.Event = dom.window.Event;
globalThis.MouseEvent = dom.window.MouseEvent;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'test' };

const ui = await importJsx(`
  export { BookingsScreen } from './client/panels/bookings/screens.jsx';
  export { subscribeToasts } from './client/ui/toast-bus.js';
  export { configureApi } from './client/api.js';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

function click(el) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onClick = propsKey && el[propsKey].onClick;
  if (onClick) onClick({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  else el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function buttonNamed(name, root = document) {
  return [...root.querySelectorAll('button')].find((el) => el.textContent.trim() === name);
}

async function until(fn, times = 40) {
  for (let i = 0; i < times; i += 1) {
    if (fn()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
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

function answer(rows) {
  return (hit) => {
    if (hit.method === 'PUT') return response(200, rows[0] || {});
    if (hit.url.includes('/shop/admin/bookings')) return response(200, rows);
    if (hit.url.includes('/shop/admin/settings')) return response(200, STAFF);
    return response(404, { message: 'Fant ikke.' });
  };
}

let root = null;

function hourMarks() {
  return [...document.querySelectorAll('div')]
    .filter((el) => el.childNodes.length === 1 && el.childNodes[0].nodeType === 3)
    .map((el) => el.textContent.trim())
    .filter((text) => /^\d{2}:00$/.test(text));
}

async function render(query = QUERY) {
  if (root) {
    root.unmount();
    root = null;
  }
  document.defaultView.location.hash = '#/bookings';
  const app = document.getElementById('app');
  app.replaceChildren();
  document.body.querySelectorAll('[role="dialog"],[role="alertdialog"]').forEach((node) => node.remove());
  root = ui.createRoot(app);
  root.render(ui.h(ui.BookingsScreen, { title: 'Timebestillinger', query }));
  assert.equal(await until(() => !document.querySelector('[aria-busy="true"]') && (document.body.textContent || '').trim()), true);
}

function watchToasts() {
  const seen = [];
  const stop = ui.subscribeToasts((toast) => seen.push(toast));
  seen.length = 0;
  return { seen, stop };
}

let turn = Promise.resolve();
function alone(name, fn) {
  test(name, async () => {
    const wait = turn;
    let release;
    turn = new Promise((resolve) => { release = resolve; });
    await wait;
    try {
      await fn();
    } finally {
      release();
    }
  });
}

alone('bookings page renders empty, list and error states', async () => {
  stub(answer([]));
  await render();
  assert.match(document.body.textContent, /Ingen timer/);
  assert.equal(document.body.textContent.includes('Kari Nord'), false);
  assert.ok(buttonNamed('Kalender'));
  assert.ok(buttonNamed('Liste'));
  assert.ok(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/shop/admin/bookings?')));
  assert.ok(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/shop/admin/settings')));
  const dayList = document.querySelector('ol');
  assert.ok(dayList, 'the day list renders as a list');
  assert.ok(dayList.querySelector('li'));
  const pageSource = readFileSync(path.join(ROOT, '..', 'client/panels/bookings/BookingsPage.jsx'), 'utf8');
  assert.equal(/-\[\d+px\]/.test(pageSource), false);

  stub(answer([ROW]));
  await render();
  assert.equal(await until(() => document.body.textContent.includes('Klipptime')), true);
  assert.match(document.body.textContent, /Klipptime · Kari/);
  click(buttonNamed('Liste'));
  assert.equal(await until(() => document.body.textContent.includes('Kari Nord') && document.body.textContent.includes('venter')), true);
  assert.equal(document.body.textContent.includes('Ingen timer'), false);
  assert.ok(document.querySelector('[data-status="pending"]'));

  stub((hit) => {
    if (hit.url.includes('/shop/admin/bookings')) return response(500, { message: 'Tjenesten svarte ikke.' });
    return response(200, STAFF);
  });
  await render();
  assert.match(document.body.textContent, /Tjenesten svarte ikke/);
  assert.equal(document.body.textContent.includes('Ingen timer'), false);
  assert.equal(document.querySelector('[role="alert"]') != null, true);
});

alone('bookings page shows a clash message on a 409 answer', async () => {
  stub((hit) => {
    if (hit.method === 'PUT') return response(409, { message: 'Den tiden er opptatt.' });
    if (hit.url.includes('/shop/admin/bookings')) return response(200, [ROW]);
    if (hit.url.includes('/shop/admin/settings')) return response(200, STAFF);
    return response(404, { message: 'Fant ikke.' });
  });
  await render();
  const event = [...document.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || '').includes('Klipptime'));
  assert.ok(event);
  click(event);
  assert.equal(await until(() => document.querySelector('[role="dialog"]')), true);
  const dialog = () => document.querySelector('[role="dialog"]');
  assert.match(dialog().textContent, /venter/);
  assert.ok(buttonNamed('Bekreft', dialog()));
  const puts = () => calls.filter((hit) => hit.method === 'PUT');
  click(buttonNamed('Avlys', dialog()));
  assert.equal(await until(() => document.querySelector('[role="alertdialog"]')), true);
  assert.equal(puts().length, 0);
  click(buttonNamed('Avbryt', document.querySelector('[role="alertdialog"]')));
  assert.equal(await until(() => !document.querySelector('[role="alertdialog"]')), true);
  assert.equal(puts().length, 0);
  assert.match(dialog().textContent, /venter/);
  click(buttonNamed('Avlys', dialog()));
  assert.equal(await until(() => document.querySelector('[role="alertdialog"]')), true);
  click(buttonNamed('Avlys', document.querySelector('[role="alertdialog"]')));
  assert.equal(await until(() => (dialog()?.textContent || '').includes('Den tiden er opptatt.')), true);
  const put = puts()[0];
  assert.ok(put);
  assert.equal(put.url.includes('/shop/admin/bookings/bk1'), true);
  assert.deepEqual(JSON.parse(put.body), { status: 'cancelled' });
  assert.match(dialog().textContent, /venter/);
  assert.equal(dialog().textContent.includes('avlyst'), false);
});

alone('the calendar links to the older booking tool', async () => {
  stub(answer([]));
  await render();
  const link = document.querySelector('a[href="#/bookings/legacy"]');
  assert.ok(link);
  assert.equal(en['bookings.openLegacy'], 'Open the full booking tool');
  assert.match(String(nb['bookings.openLegacy'] || ''), /\p{L}/u);
  assert.equal(link.textContent.trim(), nb['bookings.openLegacy']);
});

alone('a 07:30 and a 19:00 booking widen the grid', async () => {
  const early = { ...ROW, id: 'early', start: '2026-06-02T05:30:00.000Z', end: '2026-06-02T06:15:00.000Z' };
  const late = { ...ROW, id: 'late', productName: 'Kveldstime', start: '2026-06-02T17:00:00.000Z', end: '2026-06-02T17:45:00.000Z' };
  stub(answer([early, late]));
  await render();
  const marks = hourMarks();
  assert.ok(marks.includes('07:00'), marks.join(' '));
  assert.ok(marks.includes('19:00'), marks.join(' '));
});

alone('the calendar stays mounted while a new range loads', async () => {
  stub(answer([ROW]));
  await render();
  const calendar = document.querySelector('section[aria-label="Kalender"]');
  assert.ok(calendar);
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    stub((hit) => {
      if (hit.url.includes('/shop/admin/bookings')) return gate.then(() => response(200, [ROW]));
      if (hit.url.includes('/shop/admin/settings')) return response(200, STAFF);
      return response(404, { message: 'Fant ikke.' });
    });
    click(document.querySelector('[aria-label="Neste uke"]'));
    assert.equal(await until(() => document.querySelector('[aria-busy="true"]')), true);
    assert.equal(document.querySelector('section[aria-label="Kalender"]'), calendar);
    release();
    assert.equal(await until(() => !document.querySelector('[aria-busy="true"]')), true);
    assert.equal(document.querySelector('section[aria-label="Kalender"]'), calendar);
  } finally {
    release();
  }
});

alone('finished and cancelled bookings cannot be confirmed again', async () => {
  for (const status of ['cancelled', 'completed', 'no_show']) {
    stub(answer([{ ...ROW, status }]));
    await render();
    const event = [...document.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || '').includes('Klipptime'));
    assert.ok(event, status);
    click(event);
    assert.equal(await until(() => document.querySelector('[role="dialog"]')), true);
    const dialog = document.querySelector('[role="dialog"]');
    assert.equal(buttonNamed('Bekreft', dialog), undefined, status);
    assert.match(dialog.textContent, /Denne statusen kan ikke endres/);
  }
  stub(answer([{ ...ROW, status: 'confirmed' }]));
  await render();
  const event = [...document.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || '').includes('Klipptime'));
  click(event);
  assert.equal(await until(() => document.querySelector('[role="dialog"]')), true);
  const dialog = document.querySelector('[role="dialog"]');
  assert.equal(buttonNamed('Bekreft', dialog), undefined);
  assert.ok(buttonNamed('Avlys', dialog));
  assert.equal(dialog.textContent.includes('Denne statusen kan ikke endres'), false);
});

alone('confirming a booking saves the status and shows Saved', async () => {
  stub((hit) => {
    if (hit.method === 'PUT') return response(200, { ...ROW, status: 'confirmed' });
    if (hit.url.includes('/shop/admin/bookings')) return response(200, [ROW]);
    if (hit.url.includes('/shop/admin/settings')) return response(200, STAFF);
    return response(404, { message: 'Fant ikke.' });
  });
  await render();
  const { seen, stop } = watchToasts();
  try {
    const event = [...document.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || '').includes('Klipptime'));
    click(event);
    assert.equal(await until(() => document.querySelector('[role="dialog"]')), true);
    const dialog = () => document.querySelector('[role="dialog"]');
    click(buttonNamed('Bekreft', dialog()));
    assert.equal(await until(() => (dialog()?.textContent || '').includes('bekreftet')), true);
    const put = calls.find((hit) => hit.method === 'PUT');
    assert.ok(put);
    assert.deepEqual(JSON.parse(put.body), { status: 'confirmed' });
    assert.equal(document.querySelector('[data-status="confirmed"]') != null, true);
    assert.ok(seen.some((toast) => toast.tone === 'success' && toast.message === 'Lagret.'));
  } finally {
    stop();
  }
});

alone('a failed status save shows the error', async () => {
  stub((hit) => {
    if (hit.method === 'PUT') return response(500, { message: 'Lagringen feilet.' });
    if (hit.url.includes('/shop/admin/bookings')) return response(200, [ROW]);
    if (hit.url.includes('/shop/admin/settings')) return response(200, STAFF);
    return response(404, { message: 'Fant ikke.' });
  });
  await render();
  const { seen, stop } = watchToasts();
  try {
    const event = [...document.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || '').includes('Klipptime'));
    click(event);
    assert.equal(await until(() => document.querySelector('[role="dialog"]')), true);
    const dialog = () => document.querySelector('[role="dialog"]');
    click(buttonNamed('Bekreft', dialog()));
    assert.equal(await until(() => (dialog()?.textContent || '').includes('Lagringen feilet.')), true);
    assert.match(dialog().textContent, /venter/);
    assert.equal(dialog().textContent.includes('bekreftet'), false);
    assert.ok(seen.some((toast) => toast.tone === 'danger' && toast.message === 'Lagringen feilet.'));
  } finally {
    stop();
  }
});

alone('week and day switch, and a day deep link opens that day', async () => {
  stub(answer([ROW]));
  await render();
  click(buttonNamed('Dag'));
  assert.equal(await until(() => !document.querySelector('[aria-busy="true"]') && buttonNamed('Dag')?.getAttribute('aria-pressed') === 'true'), true);
  assert.equal(buttonNamed('Uke').getAttribute('aria-pressed'), 'false');
  assert.match(document.defaultView.location.hash, /view=day/);
  assert.match(document.defaultView.location.hash, /date=2026-06-02/);
  click(buttonNamed('Uke'));
  assert.equal(await until(() => !document.querySelector('[aria-busy="true"]') && buttonNamed('Uke')?.getAttribute('aria-pressed') === 'true'), true);
  assert.equal(document.defaultView.location.hash.includes('view=day'), false);
  assert.match(document.defaultView.location.hash, /date=2026-06-02/);

  await render({ view: 'day', date: '2026-06-03' });
  assert.equal(buttonNamed('Dag').getAttribute('aria-pressed'), 'true');
  assert.match(document.body.textContent, /3\. juni 2026/);
});

alone('the dialog and the grid use the shop time zone near midnight', async () => {
  const row = {
    ...ROW,
    id: 'bk-night',
    productName: 'Nattklipp',
    start: '2026-06-02T10:30:00.000Z',
    end: '2026-06-02T11:15:00.000Z',
  };
  stub((hit) => {
    if (hit.url.includes('/shop/admin/bookings')) return response(200, [row]);
    if (hit.url.includes('/shop/admin/settings')) return response(200, { bookings: { timezone: 'Pacific/Kiritimati', staff: STAFF.bookings.staff } });
    return response(404, { message: 'Fant ikke.' });
  });
  await render();
  assert.equal(await until(() => document.querySelector('[data-day="2026-06-03"] button[aria-label*="00:30"]')), true);
  const event = document.querySelector('[data-day="2026-06-03"] button[aria-label*="00:30"]');
  click(event);
  assert.equal(await until(() => document.querySelector('[role="dialog"]')), true);
  const dialog = document.querySelector('[role="dialog"]');
  assert.match(dialog.textContent, /3\. juni 2026, 00:30/);
  assert.equal(dialog.textContent.includes('12:30'), false);
});

alone('a settings load failure still shows the bookings', async () => {
  stub((hit) => {
    if (hit.url.includes('/shop/admin/bookings')) return response(200, [ROW]);
    if (hit.url.includes('/shop/admin/settings')) return response(500, { message: 'Innstillingene svarte ikke.' });
    return response(404, { message: 'Fant ikke.' });
  });
  await render();
  assert.match(document.body.textContent, /Klipptime · Kari/);
  assert.equal(document.body.textContent.includes('Kunne ikke hente timene'), false);
  assert.equal(document.body.textContent.includes('Innstillingene svarte ikke'), false);
});

test.after(() => {
  if (root) root.unmount();
});
