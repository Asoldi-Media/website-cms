/** Privacy by default: storage-free tracker, consent-gated cookies, click-to-load embeds and the third-party scan. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { parseHTML } from 'linkedom';
import { bootCms } from './_cms-boot.js';
import { analyticsTrackerScript, summarizeTrafficEvents } from '../server/analytics-tracker.js';
import { createAnalyticsEventStore, createVisitorKeys, deviceClassOf } from '../server/analytics-events.js';
import { CONSENT_COOKIE, NECESSARY_COOKIES, consentGranted, readConsent, saveConsent, setVisitorCookie } from '../server/consent/cookies.js';
import { EMBED_RUNTIME_PATH, embedRuntimeScript, rewriteEmbeds } from '../server/consent/embeds.js';
import { TRACKER_HOST } from '../server/consent/hosts.js';
import { maskInert } from '../server/consent/html-scan.js';
import { scanThirdParty } from '../server/consent/scan.js';
import { injectSiteRuntimes } from '../server/site-hydrator.js';
import { mountPublicHtmlTracker } from '../server/html-tracker.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'consent');
const thirdParty = readFileSync(path.join(FIXTURES, 'third-party.html'), 'utf8');
const clean = readFileSync(path.join(FIXTURES, 'clean.html'), 'utf8');
const oldTracker = readFileSync(path.join(FIXTURES, 'old-tracker.js'), 'utf8');

function tmp(label) {
  return mkdtempSync(path.join(os.tmpdir(), `cms-consent-${label}-`));
}

/** Run a tracker script in a fake browser and report what it stored and sent. */
function runTracker(script, { stored = {} } = {}) {
  const calls = { setItem: [], removeItem: [], cookieWrites: [], fetches: [] };
  const localStorage = {
    getItem: (k) => (k in stored ? stored[k] : null),
    setItem: (k, v) => { calls.setItem.push(k); stored[k] = String(v); },
    removeItem: (k) => { calls.removeItem.push(k); delete stored[k]; },
  };
  const document = {
    referrer: '',
    visibilityState: 'visible',
    addEventListener() {},
    get cookie() { return ''; },
    set cookie(v) { calls.cookieWrites.push(v); },
  };
  const sandbox = {
    window: {},
    document,
    localStorage,
    navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120 Safari/537.36' },
    location: { origin: 'https://www.example.com', pathname: '/', search: '', host: 'www.example.com', href: 'https://www.example.com/' },
    crypto: { getRandomValues: (a) => a },
    fetch: (url, init) => { calls.fetches.push({ url, body: JSON.parse(init.body) }); return Promise.resolve(); },
    setInterval() {},
    URL,
    Date,
    JSON,
    Object,
    Array,
    Uint8Array,
    Number,
    String,
    Promise,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(script, sandbox);
  return { calls, stored };
}

// ---- Storage-free tracker ----

test('tracker: a fresh visit writes no localStorage key and no cookie, and sends no id or user agent', () => {
  const { calls, stored } = runTracker(analyticsTrackerScript({}));
  assert.deepEqual(calls.setItem, []);
  assert.deepEqual(calls.cookieWrites, []);
  assert.deepEqual(Object.keys(stored), []);
  assert.equal(calls.fetches.length, 1);
  const event = calls.fetches[0].body.events[0];
  assert.equal(event.type, 'pageview');
  for (const key of ['visitorId', 'sessionId', 'ua']) assert.equal(key in event, false, `${key} must not be sent`);
});

test('tracker: keys an older version left in the browser are removed', () => {
  const { calls, stored } = runTracker(analyticsTrackerScript({}), { stored: { asoldi_vid: 'v1', asoldi_sid: 's1', asoldi_sid_at: '1', other: 'keep' } });
  assert.deepEqual(calls.removeItem.sort(), ['asoldi_sid', 'asoldi_sid_at', 'asoldi_vid']);
  assert.deepEqual(stored, { other: 'keep' });
});

test('negative control: the previous tracker script stores keys and sends ids and the user agent', () => {
  const { calls } = runTracker(oldTracker);
  assert.ok(calls.setItem.includes('asoldi_vid'));
  const event = calls.fetches[0].body.events[0];
  assert.ok(event.visitorId && event.sessionId && event.ua);
});

// ---- Server-side keys ----

test('visitor keys: stable within a day, apart for another address or browser, new the next day, no raw address stored', () => {
  const dir = tmp('keys');
  try {
    let now = Date.parse('2026-11-02T10:00:00Z');
    const keys = createVisitorKeys({ dataPath: dir, siteKey: 'site-a', ipHash: (ip) => `h:${ip}`, now: () => now });
    const chrome = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36';
    const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile Safari/604.1';
    const a1 = keys.keysFor({ ip: '203.0.113.7', ua: chrome });
    const a2 = keys.keysFor({ ip: '203.0.113.7', ua: chrome });
    assert.equal(a1.visitorId, a2.visitorId);
    assert.equal(a1.sessionId, a2.sessionId);
    assert.notEqual(keys.keysFor({ ip: '203.0.113.8', ua: chrome }).visitorId, a1.visitorId);
    assert.notEqual(keys.keysFor({ ip: '203.0.113.7', ua: phone }).visitorId, a1.visitorId);
    assert.equal(keys.keysFor({ ip: '203.0.113.7', ua: phone }).device, 'mobile');
    const other = createVisitorKeys({ dataPath: dir, siteKey: 'site-b', ipHash: (ip) => `h:${ip}`, now: () => now });
    assert.notEqual(other.keysFor({ ip: '203.0.113.7', ua: chrome }).visitorId, a1.visitorId);
    const saltFile = path.join(dir, 'cms', 'private', 'analytics-day-salt.json');
    const first = JSON.parse(readFileSync(saltFile, 'utf8'));
    assert.equal(first.day, '2026-11-02');
    assert.ok(!readFileSync(saltFile, 'utf8').includes('203.0.113'));
    // A second process on the same day reads the same salt.
    const peer = createVisitorKeys({ dataPath: dir, siteKey: 'site-a', ipHash: (ip) => `h:${ip}`, now: () => now });
    assert.equal(peer.keysFor({ ip: '203.0.113.7', ua: chrome }).visitorId, a1.visitorId);
    // The next Oslo day: new key, and the old salt is gone from disk.
    now = Date.parse('2026-11-03T10:00:00Z');
    const next = keys.keysFor({ ip: '203.0.113.7', ua: chrome });
    assert.notEqual(next.visitorId, a1.visitorId);
    const second = JSON.parse(readFileSync(saltFile, 'utf8'));
    assert.equal(second.day, '2026-11-03');
    assert.notEqual(second.value, first.value);
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test('visitor keys: the day turns at midnight in Oslo, not in UTC', () => {
  const dir = tmp('midnight');
  try {
    let now = Date.parse('2026-11-02T22:30:00Z'); // 23:30 in Oslo
    const keys = createVisitorKeys({ dataPath: dir, siteKey: 's', now: () => now });
    const ua = 'Mozilla/5.0 Chrome/120';
    const before = keys.keysFor({ ip: '198.51.100.1', ua }).visitorId;
    now = Date.parse('2026-11-02T23:30:00Z'); // 00:30 in Oslo, still 2 Nov in UTC
    assert.notEqual(keys.keysFor({ ip: '198.51.100.1', ua }).visitorId, before);
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test('visitor keys: a session ends after 30 minutes without an event', () => {
  const dir = tmp('session');
  try {
    let now = Date.parse('2026-11-02T08:00:00Z');
    const keys = createVisitorKeys({ dataPath: dir, siteKey: 's', now: () => now });
    const who = { ip: '198.51.100.9', ua: 'Mozilla/5.0 Firefox/120' };
    const s1 = keys.keysFor(who).sessionId;
    now += 29 * 60 * 1000;
    assert.equal(keys.keysFor(who).sessionId, s1);
    now += 29 * 60 * 1000; // 29 minutes after the last event: the same visit
    assert.equal(keys.keysFor(who).sessionId, s1);
    now += 31 * 60 * 1000;
    const s2 = keys.keysFor(who).sessionId;
    assert.notEqual(s2, s1);
    assert.equal(keys.keysFor(who).visitorId, keys.keysFor(who).visitorId);
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test('counts: pageviews and visits on a fixture day match the old tracker within 5 percent', () => {
  const dir = tmp('counts');
  try {
    let now = Date.parse('2026-11-02T06:00:00Z');
    const keys = createVisitorKeys({ dataPath: dir, siteKey: 's', now: () => now });
    const agents = ['Mozilla/5.0 (Windows NT 10.0) Chrome/120', 'Mozilla/5.0 (iPhone) Mobile Safari/604', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/120', 'Mozilla/5.0 (Linux; Android 14) Mobile Chrome/120'];
    const oldRows = [];
    const newRows = [];
    let seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    // Each fixture visitor has its own address and browser, 1 to 3 visits (2 hours apart), 1 to 5 pages per visit.
    const start = now;
    for (let v = 0; v < 80; v += 1) {
      const who = { ip: `192.0.2.${v + 1}`, ua: agents[v % agents.length] };
      const visits = 1 + rnd(3);
      for (let k = 0; k < visits; k += 1) {
        const pages = 1 + rnd(5);
        for (let p = 0; p < pages; p += 1) {
          now = start + (v * 60 + k * 120 + p) * 1000 + k * 120 * 60 * 1000;
          oldRows.push({ type: 'pageview', visitorId: `v${v}`, sessionId: `v${v}-s${k}`, path: `/p${p}`, ua: who.ua, at: new Date(now).toISOString() });
          const made = keys.keysFor(who);
          newRows.push({ type: 'pageview', visitorId: made.visitorId, sessionId: made.sessionId, path: `/p${p}`, device: made.device, at: new Date(now).toISOString() });
        }
      }
    }
    const window = { from: new Date(start - 1000), to: new Date(now + 1000) };
    const before = summarizeTrafficEvents(oldRows, window);
    const after = summarizeTrafficEvents(newRows, window);
    assert.ok(before.pageviews > 100 && before.visits > 80);
    const within = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.05);
    assert.ok(within(after.pageviews, before.pageviews), `pageviews ${after.pageviews} vs ${before.pageviews}`);
    assert.ok(within(after.visits, before.visits), `visits ${after.visits} vs ${before.visits}`);
    assert.deepEqual(after.devices, before.devices);
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test('device class: a stored class wins, an older row with only a user agent still counts', () => {
  const at = '2026-11-02T10:00:00.000Z';
  const rows = [
    { type: 'pageview', sessionId: 'a', device: 'tablet', path: '/', at },
    { type: 'pageview', sessionId: 'b', ua: 'Mozilla/5.0 (iPhone) Mobile', path: '/', at },
  ];
  assert.deepEqual(summarizeTrafficEvents(rows).devices, { desktop: 0, mobile: 1, tablet: 1 });
  assert.equal(deviceClassOf('Mozilla/5.0 (iPad)'), 'tablet');
});

test('event store: keeps the device class and drops the user agent', () => {
  const dir = tmp('store');
  try {
    const store = createAnalyticsEventStore(dir);
    store.append([{ type: 'pageview', visitorId: 'v', sessionId: 's', ua: 'Mozilla/5.0 (iPhone) Mobile', path: '/', at: '2026-11-02T10:00:00Z' }]);
    const day = readdirSync(path.join(dir, 'cms', 'analytics-events'))[0];
    const row = JSON.parse(readFileSync(path.join(dir, 'cms', 'analytics-events', day), 'utf8').trim());
    assert.equal(row.device, 'mobile');
    assert.equal('ua' in row, false);
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- Collect route and the hub ----

async function fakeHubCollect() {
  const received = [];
  const app = express();
  app.use(express.json());
  app.post('/api/hub/analytics/collect', (req, res) => { received.push(req.body); res.json({ ok: true }); });
  app.all('/api/hub/*', (_req, res) => res.status(404).json({}));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { received, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test('collect route: the server makes the keys, ignores ids and user agent from the browser, and forwards a device class to the hub', async () => {
  const dir = tmp('collect');
  const hub = await fakeHubCollect();
  const cms = await bootCms({ dataPath: dir, hubUrl: hub.url, siteKey: 'collect-site' });
  try {
    const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile Safari/604.1';
    const res = await fetch(`${cms.base}/analytics/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': phone },
      body: JSON.stringify({ events: [
        { type: 'pageview', path: '/', host: 'www.example.com' },
        { type: 'pageview', path: '/', visitorId: 'old-visitor', sessionId: 'old-session', ua: 'old agent', at: '2001-01-01T00:00:00Z' },
      ] }),
    });
    assert.equal((await res.json()).accepted, 2);
    const dayDir = path.join(dir, 'cms', 'analytics-events');
    const rows = readdirSync(dayDir).flatMap((f) => readFileSync(path.join(dayDir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.match(row.visitorId, /^[0-9a-f]{32}$/);
      assert.match(row.sessionId, /^[0-9a-f]{32}$/);
      assert.equal(row.device, 'mobile');
      assert.equal('ua' in row, false);
      assert.ok(Date.now() - Date.parse(row.at) < 60_000, 'the server stamps the time');
    }
    assert.equal(rows[0].visitorId, rows[1].visitorId);
    assert.equal(readFileSync(path.join(dayDir, readdirSync(dayDir)[0]), 'utf8').includes('old-'), false);
    for (let i = 0; i < 50 && !hub.received.length; i += 1) await new Promise((r) => setTimeout(r, 20));
    const sent = hub.received[0].events;
    assert.equal(sent.length, 2);
    assert.equal(sent[0].visitorId, rows[0].visitorId);
    assert.equal(sent[0].sessionId, rows[0].sessionId);
    assert.equal(sent[0].ua, 'mobile', 'the class travels in the field the hub already reads');
    assert.equal(JSON.stringify(hub.received).includes('iPhone'), false, 'no user agent leaves the site');
    assert.equal(JSON.stringify(hub.received).includes('old-'), false);
  }
  finally {
    await cms.close();
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub ingest (when a hub checkout is at hand): the forwarded payload and an old payload both normalize unchanged', async (t) => {
  const hubDir = process.env.CMS_TEST_HUB_DIR || '';
  const guards = path.join(hubDir, 'lib', 'site-public-guards.js');
  if (!hubDir || !existsSync(guards)) return t.skip('no hub checkout');
  const { normalizeTrafficEvents } = await import(pathToFileURL(guards).href);
  const { summarizeTrafficEvents: hubSummary } = await import(pathToFileURL(path.join(hubDir, 'lib', 'analytics-traffic.js')).href);
  const at = new Date().toISOString();
  const fresh = normalizeTrafficEvents([{ type: 'pageview', visitorId: 'a'.repeat(32), sessionId: 'b'.repeat(32), device: 'tablet', ua: 'tablet', path: '/x', host: 'www.example.com', referrer: '', ms: 0, at }]);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].visitorId, 'a'.repeat(32));
  assert.equal(fresh[0].sessionId, 'b'.repeat(32));
  assert.equal(hubSummary(fresh).devices.tablet, 1);
  const old = normalizeTrafficEvents([{ type: 'pageview', visitorId: 'v1', sessionId: 's1', ua: 'Mozilla/5.0 (iPhone) Mobile', path: '/', host: 'www.example.com', at }]);
  assert.equal(old.length, 1);
  assert.equal(hubSummary(old).devices.mobile, 1);
});

// ---- Cookies ----

test('cookies: a consent-requiring cookie is written only after the visitor granted its category', () => {
  const res = { headers: [], append(name, value) { this.headers.push([name, value]); } };
  const without = { headers: {} };
  assert.equal(setVisitorCookie(res, without, 'cms_attr', 'x', { category: 'analytics' }), false);
  assert.equal(setVisitorCookie(res, without, 'cms_xp', 'x', { category: 'marketing' }), false);
  assert.equal(setVisitorCookie(res, without, 'cms_attr', 'x', { category: 'unknown' }), false);
  assert.equal(res.headers.length, 0);
  const analyticsOnly = { headers: { cookie: `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify({ v: 1, analytics: true, marketing: false, embeds: [] }))}` } };
  assert.equal(setVisitorCookie(res, analyticsOnly, 'cms_attr', 'a b', { category: 'analytics', maxAgeSec: 60 }), true);
  assert.equal(setVisitorCookie(res, analyticsOnly, 'cms_xp', 'x', { category: 'marketing' }), false);
  assert.equal(res.headers.length, 1);
  assert.match(res.headers[0][1], /^cms_attr=a%20b; Path=\/; Max-Age=60; SameSite=Lax; HttpOnly$/);
  assert.equal(setVisitorCookie(res, without, 'cms_consent', '{}', { category: 'necessary' }), true);
  assert.equal(consentGranted(without, 'necessary'), true);
  assert.equal(consentGranted(without, 'analytics'), false);
  assert.equal(consentGranted(analyticsOnly, 'analytics'), true);
  assert.equal(setVisitorCookie(res, without, 'bad name;', 'x', { category: 'necessary' }), false);
});

test('cookies: a damaged consent cookie grants nothing', () => {
  for (const value of ['%7Bnot-json', 'null', '"x"', '[]', encodeURIComponent('{"analytics":"true"}')]) {
    const consent = readConsent({ headers: { cookie: `${CONSENT_COOKIE}=${value}` } });
    assert.equal(consent.analytics, false);
    assert.equal(consent.marketing, false);
  }
});

test('cookies: saving an embed choice keeps what was granted before', () => {
  const res = { headers: [], append(name, value) { this.headers.push(value); } };
  const req = { headers: { cookie: `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify({ v: 1, analytics: true, marketing: false, embeds: ['vimeo.com'] }))}` } };
  const saved = saveConsent(res, req, { embedsAdd: ['www.youtube.com', 'Bad Host!'] });
  assert.deepEqual(saved, { v: 1, analytics: true, marketing: false, embeds: ['vimeo.com', 'www.youtube.com'] });
  assert.match(res.headers[0], new RegExp(`^${CONSENT_COOKIE}=`));
  assert.match(res.headers[0], /Max-Age=15552000/);
  assert.doesNotMatch(res.headers[0], /HttpOnly/, 'the embed runtime reads it');
});

/** Direct cookie writes in a source file: the places a cookie other than the necessary ones could be set. */
export function findCookieWrites(source) {
  const hits = [];
  const lines = String(source).split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/set-cookie/i.test(line) || /\bres\.cookie\s*\(/.test(line) || /\.cookie\s*\(\s*['"`]/.test(line) || /document\.cookie\s*=(?!=)/.test(line)) hits.push(i + 1);
  });
  return hits;
}

function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(js|mjs|cjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('cookie writes: only the helper and the shop write cookies, and the shop only its necessary ones', async () => {
  const allowed = new Set(['server/consent/cookies.js', 'server/shop/cart.js', 'server/shop/account.js']);
  const found = [];
  for (const file of sourceFiles(path.join(ROOT, 'server'))) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    const hits = findCookieWrites(readFileSync(file, 'utf8'));
    if (hits.length && !allowed.has(rel)) found.push(`${rel}:${hits.join(',')}`);
  }
  assert.deepEqual(found, [], 'a cookie written outside the helper must go through setVisitorCookie');
  const cart = await import('../server/shop/cart.js');
  assert.ok(NECESSARY_COOKIES.includes(cart.CART_COOKIE) && NECESSARY_COOKIES.includes(cart.COUNT_COOKIE));
  assert.match(readFileSync(path.join(ROOT, 'server/shop/account.js'), 'utf8'), /SESSION_COOKIE = 'asoldi_account'/);
  assert.ok(NECESSARY_COOKIES.includes('asoldi_account'));
});

test('negative control: the cookie grep finds a direct write of another name', () => {
  assert.deepEqual(findCookieWrites("res.append('Set-Cookie', `cms_attr=${v}; Path=/`);"), [1]);
  assert.deepEqual(findCookieWrites('a\nres.cookie("cms_xp", "b")'), [2]);
  assert.deepEqual(findCookieWrites('document.cookie = "cms_attr=1"'), [1]);
  assert.deepEqual(findCookieWrites('var m = document.cookie.match(/x/); if (document.cookie == "") {}'), []);
});

// ---- Click-to-load embeds ----

const frames = (html) => [...maskInert(String(html)).matchAll(/<iframe\b[^>]*>/gi)].map((m) => m[0]);
const externalFrames = (html) => frames(html).filter((tag) => /\bsrc\s*=\s*["']?(https?:)?\/\/(?!www\.example\.com)/i.test(tag) && !/stripe\.com/.test(tag));

test('embeds: cross-origin frames become placeholders that make no request, payment and own frames stay', () => {
  const out = rewriteEmbeds(thirdParty, { siteHost: 'www.example.com', cookiesUrl: '/informasjonskapsler' });
  assert.equal(out.count, 2);
  assert.deepEqual(out.hosts.sort(), ['google.com', 'youtube-nocookie.com']);
  // Only the payment frame, the own frame, and the ones inside a comment and a script remain as frames.
  const left = frames(out.html);
  assert.equal(left.length, 2);
  assert.ok(left.some((tag) => tag.includes('stripe.com')));
  assert.ok(left.some((tag) => tag.includes('/skjema')));
  assert.ok(out.html.includes('<!-- <iframe src="https://www.youtube.com/embed/commented"></iframe> -->'));
  assert.ok(out.html.includes("var note = '<iframe src=\"https://www.youtube.com/embed/inline\"></iframe>';"));
  const { document } = parseHTML(out.html);
  const boxes = [...document.querySelectorAll('span[data-cms-embed]')];
  assert.equal(boxes.length, 2);
  const maps = boxes.find((b) => b.getAttribute('data-cms-embed-host') === 'google.com');
  assert.equal(maps.getAttribute('data-src'), 'https://www.google.com/maps/embed?pb=example');
  assert.ok(maps.textContent.includes('Google Maps'));
  assert.ok(maps.textContent.includes('Vis innhold fra google.com'));
  assert.ok(maps.textContent.includes('Husk valget for google.com'));
  assert.equal(maps.querySelector('a').getAttribute('href'), '/informasjonskapsler');
  assert.ok(maps.querySelector('button[data-cms-embed-load]'));
  const film = boxes.find((b) => b.getAttribute('data-cms-embed-host') === 'youtube-nocookie.com');
  assert.ok(film.textContent.includes('YouTube'));
  assert.ok(film.className.includes('film'), 'the class is kept for the template layout');
  // No attribute of a placeholder can start a request.
  assert.equal(/\ssrc=/.test(out.html.match(/<span data-cms-embed[^>]*>/g).join('')), false);
});

test('negative control: without the rewrite the fixture page requests YouTube and Google Maps at once', () => {
  assert.equal(externalFrames(thirdParty).length, 2);
  assert.equal(externalFrames(rewriteEmbeds(thirdParty, { siteHost: 'www.example.com' }).html).length, 0);
});

test('embeds: a page without a cross-origin frame comes back byte for byte', () => {
  assert.equal(rewriteEmbeds(clean).html, clean);
  const own = '<p>x</p><iframe src="/kart"></iframe><iframe src="https://example.com/a"></iframe>';
  assert.equal(rewriteEmbeds(own, { siteHost: 'example.com' }).html, own);
  assert.equal(rewriteEmbeds(own, { siteHost: 'www.example.com' }).html, own, 'www and the bare name are the same site');
  assert.equal(rewriteEmbeds('<iframe srcdoc="<p>x</p>"></iframe>').count, 0);
});

test('embeds: protocol-relative, lazy data-src and unclosed frames are found by origin', () => {
  const html = '<iframe src="//player.vimeo.com/video/1"></iframe><iframe data-src="https://example.org/w" class="lazy"></iframe><iframe src="https://example.net/x">';
  const out = rewriteEmbeds(html, { siteHost: 'example.com' });
  assert.equal(out.count, 3);
  assert.equal(frames(out.html).length, 0);
});

test('embeds: the page language picks the placeholder text', () => {
  const out = rewriteEmbeds('<html lang="en"><body><iframe src="https://www.youtube.com/embed/x"></iframe></body></html>');
  assert.ok(out.html.includes('Show content from youtube.com'));
});

test('injectSiteRuntimes: embeds are rewritten with their runtime added once, never in the editor', () => {
  const served = injectSiteRuntimes(thirdParty, { siteHost: 'www.example.com' });
  assert.equal(externalFrames(served).length, 0);
  assert.equal(served.split(EMBED_RUNTIME_PATH).length - 1, 1);
  const again = injectSiteRuntimes(served, { siteHost: 'www.example.com' });
  assert.equal(again.split(EMBED_RUNTIME_PATH).length - 1, 1);
  const editor = injectSiteRuntimes(thirdParty, { editor: true, siteHost: 'www.example.com' });
  assert.equal(externalFrames(editor).length, 2);
  assert.equal(editor.includes(EMBED_RUNTIME_PATH), false);
  const plain = injectSiteRuntimes(clean, {});
  assert.equal(plain.includes(EMBED_RUNTIME_PATH), false);
});

function runEmbedRuntime(html, { cookie = '' } = {}) {
  const { window, document } = parseHTML(html);
  const posts = [];
  Object.defineProperty(document, 'cookie', { get: () => cookie, set() {} });
  const context = vm.createContext({ window, document, fetch: (url, init) => { posts.push({ url, body: JSON.parse(init.body) }); return Promise.resolve(); }, JSON, Object, Array, decodeURIComponent });
  window.window = window;
  vm.runInContext(embedRuntimeScript(), Object.assign(context, { window: Object.assign(window, { __cmsEmbeds: undefined }) }));
  return { document, posts, click: (el) => { const ev = new window.Event('click', { bubbles: true }); el.dispatchEvent(ev); } };
}

test('embed runtime: a click puts the frame back with its attributes; the remember box posts the host', () => {
  const page = rewriteEmbeds(thirdParty, { siteHost: 'www.example.com' }).html;
  const { document, posts, click } = runEmbedRuntime(page);
  assert.equal(frames(document.toString()).filter((t) => /youtube|google/.test(t)).length, 0);
  const maps = document.querySelector('span[data-cms-embed][data-cms-embed-host="google.com"]');
  maps.querySelector('input[data-cms-embed-remember]').checked = true;
  click(maps.querySelector('button[data-cms-embed-load]'));
  const frame = document.querySelector('iframe[src^="https://www.google.com/maps"]');
  assert.ok(frame, 'the frame is back');
  assert.equal(frame.getAttribute('title'), 'Kart');
  assert.equal(frame.getAttribute('loading'), 'lazy');
  assert.equal(document.querySelector('span[data-cms-embed][data-cms-embed-host="google.com"]'), null);
  assert.ok(document.querySelector('span[data-cms-embed][data-cms-embed-host="youtube-nocookie.com"]'), 'the other embed still waits');
  assert.deepEqual(posts, [{ url: '/api/cms/consent/embeds', body: { host: 'google.com' } }]);
});

test('embed runtime: a remembered host loads at once, and only that host', () => {
  const page = rewriteEmbeds(thirdParty, { siteHost: 'www.example.com' }).html;
  const cookie = `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify({ v: 1, embeds: ['youtube-nocookie.com'] }))}`;
  const { document } = runEmbedRuntime(page, { cookie });
  assert.ok(document.querySelector('iframe[src^="https://www.youtube-nocookie.com"]'));
  assert.ok(document.querySelector('span[data-cms-embed][data-cms-embed-host="google.com"]'));
});

test('embed runtime: a placeholder with a script address is never loaded', () => {
  const page = '<span data-cms-embed data-cms-embed-host="x" data-src="javascript:alert(1)" data-cms-embed-attrs="{&quot;onload&quot;:&quot;x()&quot;}"><button data-cms-embed-load>go</button></span>';
  const { document, click } = runEmbedRuntime(page);
  click(document.querySelector('button'));
  assert.equal(document.querySelector('iframe'), null);
});

// ---- Third-party scan ----

test('scanThirdParty: lists the frames, the remote font and the pixel of a page, and nothing on a clean one', () => {
  const found = scanThirdParty(thirdParty, { siteHost: 'www.example.com' });
  const kinds = found.map((f) => `${f.kind}:${f.host}`).sort();
  assert.deepEqual(kinds, [
    'font:fonts.googleapis.com',
    'font:fonts.googleapis.com',
    'iframe:google.com',
    'iframe:youtube-nocookie.com',
    'pixel:facebook.com',
    'script:cdn.example.net',
  ].sort());
  assert.equal(found.some((f) => f.url.includes('commented') || f.url.includes('/inline')), false);
  assert.equal(found.some((f) => f.host === 'js.stripe.com'), false, 'a payment frame is not a finding');
  assert.deepEqual(scanThirdParty(clean, { siteHost: 'www.example.com' }), []);
});

test('scanThirdParty: remote fonts and imports inside inline styles, tiny pixels, and the site\'s own host', () => {
  const html = '<style>@import url("https://fonts.googleapis.com/css?family=A"); @font-face{src:url(https://cdn.example.net/a.woff2)}</style>'
    + '<img src="https://stats.example.org/p.gif" width="1" height="1" alt="">'
    + '<img src="https://www.example.com/own.png" width="1" height="1" alt="">'
    + '<script src="https://connect.facebook.net/en_US/fbevents.js"></script>';
  const found = scanThirdParty(html, { siteHost: 'example.com' });
  assert.deepEqual(found.map((f) => f.kind).sort(), ['font', 'font', 'pixel', 'script']);
  assert.equal(found.find((f) => f.kind === 'script').tracker, true);
  assert.equal(TRACKER_HOST.test('connect.facebook.net'), true);
});

test('negative control: the scan is empty only because the page is clean (the fixture page is not)', () => {
  assert.ok(scanThirdParty(thirdParty, { siteHost: 'www.example.com' }).length >= 5);
});

// ---- Served pages and routes ----

test('served page: embeds wait for a click and the runtime and the remember route work end to end', async () => {
  const dir = tmp('serve');
  const pub = path.join(dir, 'public');
  mkdirSync(pub, { recursive: true });
  writeFileSync(path.join(pub, 'index.html'), thirdParty);
  const cms = await bootCms({ dataPath: path.join(dir, 'data') });
  const site = express();
  mountPublicHtmlTracker(site, pub, { siteSeed: null });
  const server = await new Promise((resolve) => { const s = site.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
    assert.equal(externalFrames(html).length, 0);
    assert.ok(html.includes(EMBED_RUNTIME_PATH));
    const runtime = await fetch(`${cms.base}/consent-embeds.js`);
    assert.equal(runtime.status, 200);
    assert.match(runtime.headers.get('content-type'), /javascript/);
    assert.match(await runtime.text(), /data-cms-embed-load/);
    const bad = await fetch(`${cms.base}/consent/embeds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host: 'x y;' }) });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${cms.base}/consent/embeds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host: 'www.youtube.com' }) });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie');
    assert.match(cookie, /^cms_consent=/);
    assert.deepEqual(readConsent({ headers: { cookie: cookie.split(';')[0] } }).embeds, ['www.youtube.com']);
    assert.doesNotMatch(cookie, /analytics":true|marketing":true/);
  }
  finally {
    await new Promise((r) => server.close(r));
    await cms.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the host list is a copy of the import step\'s tracker pattern', () => {
  const source = TRACKER_HOST.source;
  for (const host of ['googletagmanager.com', 'google-analytics.com', 'doubleclick.net', 'connect.facebook.net', 'hotjar.com', 'clarity.ms', 'hs-scripts.com']) assert.ok(source.includes(host.replace(/\./g, '\\.')), host);
  assert.equal(TRACKER_HOST.flags, 'i');
});

// ---- Review fixes: lazy-load patterns, ratio boxes, cookie names, salt lifetime ----

test('embeds: a placeholder src with the address in a data attribute, and numeric entities, are replaced', () => {
  const html = [
    '<iframe class="lazyload" src="about:blank" data-lazy-src="https://www.youtube.com/embed/abc"></iframe>',
    '<iframe src="data:text/html," data-src="https://player.vimeo.com/video/1"></iframe>',
    '<iframe src="https&#58;//www.google.com/maps/embed?pb=x"></iframe>',
    '<iframe src="https&#x3a;&#x2f;&#x2f;www.openstreetmap.org/export/embed.html"></iframe>',
    '<iframe src="/skjema"></iframe>',
  ].join('\n');
  const out = rewriteEmbeds(html, { siteHost: 'www.example.com' });
  assert.equal(out.count, 4);
  assert.deepEqual(out.hosts.sort(), ['google.com', 'openstreetmap.org', 'player.vimeo.com', 'youtube.com']);
  assert.deepEqual(frames(out.html), ['<iframe src="/skjema">']);
  const found = scanThirdParty(html, { siteHost: 'www.example.com' }).filter((f) => f.kind === 'iframe').map((f) => f.host).sort();
  assert.deepEqual(found, ['google.com', 'openstreetmap.org', 'player.vimeo.com', 'youtube.com']);
});

test('embeds: the placeholder is sized by aspect ratio (no fixed min-height) and is phrasing content', () => {
  const out = rewriteEmbeds('<p><iframe width="560" height="315" src="https://www.youtube.com/embed/abc"></iframe></p><iframe src="https://www.youtube.com/embed/b"></iframe>');
  assert.ok(out.html.includes('aspect-ratio:560/315'));
  assert.ok(out.html.includes('aspect-ratio:16/9'));
  assert.ok(!/min-height/.test(out.html));
  assert.ok(!/<div data-cms-embed/.test(out.html));
  const { document } = parseHTML(out.html);
  assert.equal(document.querySelector('p > [data-cms-embed]').tagName, 'SPAN');
});

test('cookies: the necessary category refuses a name outside the list, and the shop files write only listed names', () => {
  const res = { out: [], append(k, v) { this.out.push(v); } };
  assert.equal(setVisitorCookie(res, { headers: {} }, 'cms_attr', 'x', { category: 'necessary' }), false);
  assert.deepEqual(res.out, []);
  assert.equal(setVisitorCookie(res, { headers: {} }, 'cms_order_ref', 'x', { category: 'necessary' }), true);
  for (const rel of ['server/shop/cart.js', 'server/shop/account.js']) {
    const source = readFileSync(path.join(ROOT, rel), 'utf8');
    const names = new Set();
    for (const line of source.split(/\r?\n/)) {
      if (!/set-cookie/i.test(line)) continue;
      const m = /`\$\{(\w+)\}=|`([A-Za-z0-9_-]+)=/.exec(line.split(/set-cookie['"`],\s*/i)[1] || '');
      assert.ok(m, `cannot read the cookie name in ${rel}: ${line.trim()}`);
      const name = m[2] || new RegExp(`const ${m[1]}\\s*=\\s*'([^']+)'`).exec(source)?.[1];
      assert.ok(name, `${rel}: ${m[1]}`);
      names.add(name);
    }
    assert.ok(names.size >= 1, rel);
    for (const name of names) assert.ok(NECESSARY_COOKIES.includes(name), `${rel} writes ${name}`);
  }
});

test('visitor keys: a stale salt file is removed when the keys are set up, without a visit', () => {
  const dir = tmp('salt-stale');
  try {
    let now = Date.parse('2026-11-06T20:00:00Z');
    const a = createVisitorKeys({ dataPath: dir, siteKey: 's', ipHash: (ip) => `h:${ip}`, now: () => now });
    a.keysFor({ ip: '198.51.100.4', ua: 'Mozilla/5.0 Chrome/120' });
    const file = path.join(dir, 'cms', 'private', 'analytics-day-salt.json');
    assert.ok(existsSync(file));
    now = Date.parse('2026-11-09T09:00:00Z');
    createVisitorKeys({ dataPath: dir, siteKey: 's', ipHash: (ip) => `h:${ip}`, now: () => now });
    assert.equal(existsSync(file), false, 'yesterday\'s salt is not kept after a restart on a later day');
    a.keysFor({ ip: '198.51.100.4', ua: 'Mozilla/5.0 Chrome/120' });
    now = Date.parse('2026-11-10T09:00:00Z');
    a.purgeStale();
    assert.equal(existsSync(file), false, 'purgeStale removes the file once the day has passed');
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
