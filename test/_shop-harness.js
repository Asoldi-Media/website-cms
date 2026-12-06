/** Shared setup for the shop HTTP tests: a fake asoldi.com hub + a cookie-keeping browser. */
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import createCmsRoutes from '../server/routes.js';

export const SITE_KEY = 'site-key-1';

export function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
}

function sessionAmount(s) {
  const lines = (s.lineItems || []).reduce((sum, l) => sum + l.unitAmount * l.quantity, 0);
  const recurring = s.trialDays ? 0 : (s.recurringLines || []).reduce((sum, l) => sum + l.unitAmount * l.quantity, 0);
  return lines + (s.shipping?.amountMinor || 0) + recurring + (s.tamper || 0);
}

/** Answers like the real hub routes in asoldi-website lib/shop-payments*.js and records every call. */
export function fakeHub() {
  const state = { calls: [], stripeReady: true, paypalReady: true, sessions: new Map(), orders: new Map(), documents: [], refunds: [], formPosts: [], invoices: new Map(), subscriptions: new Map(), failDocuments: false, siteConfig: null, heartbeats: [] };
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/client-forms/')) {
      state.formPosts.push(req.body);
      return res.json({ ok: true });
    }
    // The heartbeat names its site in the body.
    if (req.path === '/api/hub/heartbeat' && req.body?.site_key === SITE_KEY) {
      state.heartbeats.push(req.body);
      (state.heartbeatEmailKeys ||= []).push(req.get('x-email-key') || '');
      return res.json({ ok: true });
    }
    if (req.get('x-site-key') !== SITE_KEY) return res.status(401).json({ message: 'Unknown site.' });
    state.calls.push(`${req.method} ${req.path}`);
    next();
  });
  // site-config answers only when a test sets one (else 404, so the CMS uses its built-in fallback).
  app.get('/api/hub/site-config', (_req, res) => (state.siteConfig ? res.json(state.siteConfig) : res.status(404).json({ message: 'Site not found' })));
  state.email = mountFakeEmailHub(app);
  app.get('/api/hub/shop/status', (_req, res) => {
    res.json({
      stripe: { available: true, connected: state.stripeReady, ready: state.stripeReady },
      paypal: { available: true, connected: state.paypalReady, ready: state.paypalReady, method: 'email' },
    });
  });
  app.post('/api/hub/shop/stripe/connect', (req, res) => res.json({ url: `https://connect.stripe.test/?back=${encodeURIComponent(req.body.returnUrl)}` }));
  app.post('/api/hub/shop/paypal/connect', (_req, res) => res.json({ url: 'https://paypal.test/onboard' }));
  app.post('/api/hub/shop/disconnect', (_req, res) => res.json({ ok: true }));
  app.post('/api/hub/shop/stripe/checkout', (req, res) => {
    const id = `cs_test_${state.sessions.size + 1}`;
    state.sessions.set(id, { ...req.body, paid: false, status: 'open' });
    res.json({ id, url: `https://checkout.stripe.test/${id}` });
  });
  app.get('/api/hub/shop/stripe/session/:id', (req, res) => {
    const s = state.sessions.get(req.params.id);
    if (!s) return res.status(404).json({ message: 'nope' });
    const sub = s.mode === 'subscription';
    res.json({
      provider: 'stripe',
      id: req.params.id,
      ref: s.ref,
      paid: s.paid,
      status: s.status,
      amountMinor: sessionAmount(s),
      currency: s.currency,
      customerName: 'Ola Nordmann',
      customerEmail: s.customerEmail || 'ola@example.com',
      reminderConsent: s.reminderConsent === true,
      customerPhone: '+4790000000',
      shippingAddress: 'Ola, Gate 1, 7014 Trondheim, NO',
      shippingAddressParts: { line: 'Ola, Gate 1, 7014 Trondheim, NO', city: 'Trondheim', postal: '7014', country: 'NO' },
      paymentRef: `pi_${req.params.id}`,
      customerId: 'cus_test_1',
      subscriptionId: sub ? `sub_${req.params.id}` : '',
      subscriptionStatus: sub ? (s.trialDays ? 'trialing' : 'active') : '',
      currentPeriodEnd: sub ? new Date(Date.now() + 30 * 86_400_000).toISOString() : '',
    });
  });
  app.post('/api/hub/shop/paypal/order', (req, res) => {
    const id = `PPORDER${state.orders.size + 1}XX`;
    state.orders.set(id, { ...req.body, approved: false });
    res.json({ id, url: `https://paypal.test/checkoutnow?token=${id}` });
  });
  app.post('/api/hub/shop/paypal/capture', (req, res) => {
    const o = state.orders.get(req.body.orderId);
    if (!o) return res.status(404).json({ message: 'nope' });
    res.json({ provider: 'paypal', id: req.body.orderId, ref: o.ref, paid: o.approved, amountMinor: sessionAmount(o), currency: o.currency, customerName: 'Kari', customerEmail: 'kari@example.com', paymentRef: 'CAPTURE1' });
  });
  app.post('/api/hub/shop/document', (req, res) => {
    if (state.failDocuments) return res.status(502).json({ message: 'mail down' });
    state.documents.push(req.body);
    res.json({ ok: true });
  });
  app.post('/api/hub/shop/refund', (req, res) => {
    state.refunds.push(req.body);
    res.json({ id: `re_${state.refunds.length}`, status: 'succeeded' });
  });
  app.get('/api/hub/shop/stripe/invoice/:id', (req, res) => {
    const inv = state.invoices.get(req.params.id);
    if (!inv) return res.status(404).json({ message: 'nope' });
    res.json(inv);
  });
  app.get('/api/hub/shop/stripe/subscription/:id', (req, res) => {
    res.json(state.subscriptions.get(req.params.id) || { id: req.params.id, status: 'active', cancelAtPeriodEnd: false });
  });
  app.post('/api/hub/shop/stripe/subscription/:id/cancel', (req, res) => {
    const row = { id: req.params.id, status: req.body.atPeriodEnd ? 'active' : 'canceled', cancelAtPeriodEnd: Boolean(req.body.atPeriodEnd), currentPeriodEnd: new Date(Date.now() + 10 * 86_400_000).toISOString() };
    state.subscriptions.set(req.params.id, row);
    res.json(row);
  });
  return { app, state };
}

/** A site-config `email` block as the hub sends it for a site whose email is on. */
export function emailBlock(over = {}) {
  return {
    api: 1,
    enabled: true,
    provisioned: true,
    kinds: ['cart-recovery', 'welcome', 'double-opt-in', 'back-in-stock', 'review-request', 'winback', 'test'],
    campaigns: { allowed: false, reason: 'free_plan' },
    sender: { mode: 'asoldi', fromName: 'Testbutikk', fromAddress: 'kunder@asoldi.com' },
    suspended: false,
    paused: false,
    ...over,
  };
}

/**
 * x-asoldi-signature for a hub call to the CMS, signed with `key` the way the hub signs: over
 * t + "." + METHOD + " " + path (with its query) + "\n" + body. `path` is the CMS path the call
 * goes to (for example /api/cms/email/hub-event).
 */
export function hubSignature(key, body = '', now = Date.now(), { method = 'POST', path = '' } = {}) {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${createHmac('sha256', String(key)).update(`${t}.${method.toUpperCase()} ${path}\n${body}`).digest('hex')}`;
}

/** The headers of a signed hub call to `url` (method, body and the URL's path with its query). */
export function hubSignedHeaders(key, url, { method = 'POST', body = '', now = Date.now() } = {}) {
  const target = new URL(url);
  return { 'x-asoldi-signature': hubSignature(key, body, now, { method, path: `${target.pathname}${target.search}` }) };
}

/**
 * The hub's /api/hub/email/* routes as the CMS sees them (the real ones are in asoldi-website
 * lib/routes/email-hub-routes.js and email-site-routes.js):
 *  - provision-request gives the pending key only to a call with the site credential when
 *    `requireCredential` is set (state.credential), and only while `offerKey` is on (the site is in
 *    the rollout). Like the real hub it issues a new pending key when there is none, also for a site
 *    that already has a key (a rotation), and counts at most `dailyLimit` requests (then { ok: true });
 *    `requestsToday = 0` starts a new day;
 *  - provision/confirm commits the pending key (a repeat with the committed key answers ok, like the
 *    real hub); anything else gets 401. While `dropConfirmAnswers` is above 0, a confirm that
 *    committed a key closes the connection instead of answering (the answer is lost) and counts down;
 *  - every other route needs x-email-key = the committed key (else 401) and is recorded;
 *  - send dedupes kind:ref:step like the relay (409 duplicate) and answers `sendStatus` when set;
 *  - POST /lint answers `lint` ({ status, body }, or a function of the body) or 200 { ok, terms: [] } and keeps the body on lastLint;
 *  - GET /stats answers campaignStats[campaignId] when that entry exists, otherwise 404;
 *  - `quota` (null by default: no limit) set to { s, p1, p2 } caps accepted sends per class like the
 *    relay's daily quota (double-opt-in and welcome are s; cart-recovery, back-in-stock and test are p1;
 *    the rest p2) with 429 { code: 'quota', class }; `used` counts the accepted sends per class.
 * The returned state is the fake's memory: keys, sends, calls, suppressions, erased.
 */
export function mountFakeEmailHub(app) {
  const email = { requireCredential: false, credential: '', offerKey: true, dailyLimit: 3, requestsToday: 0, seq: 0, pendingKey: '', pendingKeyId: '', key: '', keyId: '', previousKey: '', sends: [], calls: [], suppressions: [], erased: [], sendStatus: null, eraseStatus: null, provisionRequests: 0, confirms: 0, dropConfirmAnswers: 0, seen: new Set(), quota: null, used: { p1: 0, s: 0, p2: 0 }, lint: null, lastLint: null, campaignStats: null };
  const newKey = () => randomBytes(32).toString('base64url');
  app.post('/api/hub/email/provision-request', (req, res) => {
    email.provisionRequests += 1;
    if (email.requireCredential && (!email.credential || req.get('x-site-credential') !== email.credential)) return res.json({ ok: true });
    email.requestsToday += 1;
    if (email.requestsToday > email.dailyLimit) return res.json({ ok: true });
    if (!email.offerKey) return res.json({ ok: true });
    if (!email.pendingKey) {
      email.seq += 1;
      email.pendingKey = newKey();
      email.pendingKeyId = `ek_${email.seq}`;
    }
    return res.json({ ok: true, keyId: email.pendingKeyId, emailKey: email.pendingKey });
  });
  app.post('/api/hub/email/provision/confirm', (req, res) => {
    email.confirms += 1;
    const given = req.get('x-email-key') || '';
    if (given && given === email.pendingKey) {
      email.previousKey = email.key;
      email.key = email.pendingKey;
      email.keyId = email.pendingKeyId;
      email.pendingKey = '';
      if (email.dropConfirmAnswers > 0) {
        email.dropConfirmAnswers -= 1;
        req.socket.destroy();
        return undefined;
      }
      return res.json({ ok: true, keyId: email.keyId });
    }
    if (given && given === email.key) return res.json({ ok: true, keyId: email.keyId });
    return res.status(401).json({ ok: false, code: 'unauthorized' });
  });
  app.use('/api/hub/email', (req, res, next) => {
    const given = req.get('x-email-key') || '';
    if (!given || (given !== email.key && given !== email.previousKey)) return res.status(401).json({ ok: false, code: 'unauthorized' });
    email.calls.push(`${req.method} ${req.path}`);
    return next();
  });
  app.post('/api/hub/email/send', (req, res) => {
    const body = req.body || {};
    email.sends.push(body);
    if (typeof email.sendStatus === 'function') {
      const answer = email.sendStatus(body);
      if (answer) return res.status(answer.status).json(answer.body);
    }
    else if (email.sendStatus) return res.status(email.sendStatus.status).json(email.sendStatus.body);
    const dedupe = `${body.kind}:${body.ref || ''}:${body.step ?? ''}`;
    if (body.kind !== 'test' && email.seen.has(dedupe)) return res.status(409).json({ ok: false, code: 'duplicate' });
    if (email.quota) {
      const cls = ['double-opt-in', 'welcome'].includes(body.kind) ? 's' : ['cart-recovery', 'back-in-stock', 'test'].includes(body.kind) ? 'p1' : 'p2';
      if (Number.isFinite(email.quota[cls]) && email.used[cls] >= email.quota[cls]) return res.status(429).json({ ok: false, code: 'quota', class: cls });
      email.used[cls] += 1;
    }
    email.seen.add(dedupe);
    return res.json({ ok: true, messageId: `em_${email.sends.length}`, quota: { siteRemaining: { p1: 39, s: 10, p23: 30 }, pool: 'ok' } });
  });
  app.get('/api/hub/email/suppressions', (req, res) => {
    const since = String(req.query.since || '');
    res.json({ items: email.suppressions.filter((row) => !since || (row.updatedAt || row.at) > since), next: null });
  });
  app.get('/api/hub/email/quota', (_req, res) => res.json({ day: '2026-11-04', mode: 'daily', site: { used: { p1: 0, s: 0, p2: 0, p3: 0 } }, pool: 'ok', campaigns: { allowed: false, reason: 'free_plan' }, paused: false, suspended: false }));
  app.post('/api/hub/email/lint', (req, res) => {
    email.lastLint = req.body || null;
    const lint = email.lint;
    if (typeof lint === 'function') {
      const answer = lint(req.body) || {};
      return res.status(answer.status || 200).json(answer.body || { ok: true });
    }
    if (lint && typeof lint === 'object') return res.status(lint.status || 200).json(lint.body || { ok: false });
    return res.json({ ok: true, terms: [] });
  });
  app.get('/api/hub/email/stats', (req, res) => {
    const id = String(req.query.campaignId || '');
    if (email.campaignStats && id && email.campaignStats[id]) return res.json(email.campaignStats[id]);
    return res.status(404).json({ ok: false, code: 'not_found' });
  });
  app.delete('/api/hub/email/contacts', (req, res) => {
    if (email.eraseStatus) return res.status(email.eraseStatus.status).json(email.eraseStatus.body);
    email.erased.push(String(req.body?.email || ''));
    res.json({ ok: true, erased: true });
  });
  return email;
}

/** A shop on a temp data folder. `siteConfig` makes the fake hub answer site-config with it. */
export async function withShop(fn, { seed, siteConfig = null } = {}) {
  process.env.CMS_DEV_ECOMMERCE = '1';
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-shop-'));
  seed?.(root);
  const hub = fakeHub();
  hub.state.siteConfig = siteConfig;
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath: root, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret' });
  app.use('/api/cms', router);
  const server = await listen(app);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/api/cms`;
  try {
    const admin = await login(base);
    await fn({ base, origin, root, hub: hub.state, admin, cms: router.cms });
  } finally {
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    await new Promise((r) => hubServer.close(r));
    rmSync(root, { recursive: true, force: true });
  }
}

export async function login(base, username = 'admin', password = TEST_ADMIN_PASSWORD) {
  for (let i = 0; i < 10; i += 1) {
    const res = await fetch(`${base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    if (res.ok) return { Authorization: `Bearer ${(await res.json()).token}` };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('login failed');
}

export async function employee(base, admin) {
  await fetch(`${base}/admin/users`, { method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'emp', password: 'emppass1', rank: 'employee' }) });
  return login(base, 'emp', 'emppass1');
}

export async function api(base, headers, method, url, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* csv / html */
  }
  return { status: res.status, data, headers: res.headers };
}

export async function createProduct(base, admin, body) {
  const res = await api(base, admin, 'POST', '/products', { productType: 'normal', ...body });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data;
}

export async function shopSettings(base, admin, patch) {
  const res = await api(base, admin, 'PUT', '/shop/admin/settings', patch);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

/** A visitor with a cookie jar; never follows redirects so tests can assert them. */
export function browser(base) {
  const jar = new Map();
  async function request(url, { method = 'GET', form, json, headers = {} } = {}) {
    const h = { ...headers };
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(form)) for (const v of Array.isArray(value) ? value : [value]) params.append(key, v);
      body = params;
      h['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (json) {
      body = JSON.stringify(json);
      h['Content-Type'] = 'application/json';
    }
    const res = await fetch(url.startsWith('http') ? url : `${base}${url}`, { method, headers: h, body, redirect: 'manual' });
    for (const raw of res.headers.getSetCookie()) {
      const [pair, ...attrs] = raw.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || attrs.some((a) => /max-age=0/i.test(a.trim()))) jar.delete(name);
      else jar.set(name, value);
    }
    const text = await res.text();
    let data = text;
    if ((res.headers.get('content-type') || '').includes('json')) data = JSON.parse(text);
    return { status: res.status, location: res.headers.get('location') || '', text, data, headers: res.headers };
  }
  return {
    jar,
    get: (url, opts) => request(url, opts),
    post: (url, form, opts = {}) => request(url, { method: 'POST', form, ...opts }),
    postJson: (url, json, opts = {}) => request(url, { method: 'POST', json, ...opts }),
  };
}

/** Pay a pending Stripe session the way the hub would after Checkout succeeds, then follow the return URL. */
export async function payStripe(hub, visitor, sessionId) {
  const s = hub.sessions.get(sessionId);
  s.paid = true;
  s.status = 'complete';
  const url = new URL(s.successUrl);
  return visitor.get(`${url.pathname}${url.search}&session_id=${sessionId}`.replace(/^\/api\/cms/, ''));
}

export function docs(hub, kind) {
  return hub.documents.filter((d) => d.document?.kind === kind);
}
