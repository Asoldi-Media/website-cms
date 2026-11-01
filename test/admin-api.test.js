import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import createCmsRoutes from '../server/routes.js';
import { ApiError, api, configureApi, errorMessage, getToken, setToken } from '../client/api.js';
import { readInitialAdminFile } from '../server/secret.js';
import { fakeHub, postJson, waitFor } from './_cms-boot.js';

for (const name of ['CMS_ADMIN_PASSWORD', 'ADMIN_PASSWORD', 'CMS_ADMIN_SECRET', 'ADMIN_SECRET']) delete process.env[name];

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

function response(status, body, type = 'application/json') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) }, json: async () => JSON.parse(text), text: async () => text };
}

/** Configure api.js with a recorded fetch, in-memory storage and recorded hooks. */
function harness(reply) {
  const storage = memoryStorage();
  const calls = { fetch: [], toasts: [], unauthorized: [], featureOff: [] };
  configureApi({
    base: '/api/cms',
    storage: () => storage,
    fetch: async (url, init) => {
      calls.fetch.push({ url, init });
      return typeof reply === 'function' ? reply(url, init) : reply;
    },
    toast: (t) => calls.toasts.push(t),
    onUnauthorized: (info) => calls.unauthorized.push(info),
    onFeatureOff: (info) => calls.featureOff.push(info),
  });
  return { storage, calls };
}

test('api.js sends the session token and JSON, and returns parsed JSON', async () => {
  const { calls } = harness(response(200, { ok: true, id: 'p1' }));
  setToken('tok-123');
  assert.equal(getToken(), 'tok-123');
  const data = await api.post('/products', { name: 'Genser' });
  assert.deepEqual(data, { ok: true, id: 'p1' });
  const { url, init } = calls.fetch[0];
  assert.equal(url, '/api/cms/products');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer tok-123');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.body, '{"name":"Genser"}');
  await api.get('/config');
  assert.equal(calls.fetch[1].init.body, undefined);
  assert.equal(calls.fetch[1].init.headers['Content-Type'], undefined, 'no body, no content type');
  const form = new FormData();
  form.append('file', 'x');
  await api.post('/media', form);
  assert.equal(calls.fetch[2].init.body, form, 'uploads pass FormData through');
  assert.equal(calls.fetch[2].init.headers['Content-Type'], undefined, 'the browser sets the multipart boundary');
  assert.equal(calls.toasts.length, 0);
});

test('api.js: 401 clears the session and sends the person to sign-in', async () => {
  const { calls } = harness(response(401, { message: 'Unauthorized' }));
  setToken('old');
  await assert.rejects(api.get('/admin/users'), (e) => e instanceof ApiError && e.status === 401 && e.code === 'unauthorized');
  assert.equal(getToken(), '');
  assert.deepEqual(calls.unauthorized, [{ path: '/admin/users' }]);
  assert.equal(calls.toasts.length, 0, 'no error toast for a sign-out');
});

test('api.js: 403 feature_off shows "not activated" and refreshes the features', async () => {
  const { calls } = harness(response(403, { code: 'feature_off', key: 'shop.discounts' }));
  await assert.rejects(api.get('/shop/admin/discounts'), (e) => e.status === 403 && e.code === 'feature_off');
  assert.deepEqual(calls.featureOff, [{ key: 'shop.discounts', path: '/shop/admin/discounts' }]);
  assert.equal(calls.toasts[0].tone, 'warning');
  assert.match(calls.toasts[0].message, /ikke aktivert/);
});

test('api.js: other errors toast the server message (or a plain one) and throw ApiError', async () => {
  let { calls } = harness(response(400, { message: 'Navn mangler' }));
  await assert.rejects(api.put('/products/1', {}), (e) => e.message === 'Navn mangler' && e.status === 400 && e.body.message === 'Navn mangler');
  assert.deepEqual(calls.toasts, [{ tone: 'danger', message: 'Navn mangler' }]);
  ({ calls } = harness(response(500, '<html>oops</html>', 'text/html')));
  await assert.rejects(api.del('/products/1'), (e) => e.status === 500);
  assert.match(calls.toasts[0].message, /Noe gikk galt/);
  ({ calls } = harness(response(409, { message: '' })));
  await assert.rejects(api.put('/features', { rev: 1 }, { quiet: true }), (e) => e.status === 409);
  assert.equal(calls.toasts.length, 0, 'quiet requests leave errors to the caller');
  ({ calls } = harness(() => { throw new TypeError('Failed to fetch'); }));
  await assert.rejects(api.get('/config'), (e) => e.code === 'network' && e.status === 0);
  assert.match(calls.toasts[0].message, /Fikk ikke kontakt/);
  ({ calls } = harness(() => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }));
  await assert.rejects(api.get('/config'), (e) => e.name === 'AbortError');
  assert.equal(calls.toasts.length, 0, 'an aborted request is not an error');
  assert.match(errorMessage(429), /For mange/);
  assert.match(errorMessage(413), /for stor/);
});

test('api.js returns text for non-JSON responses and the Response when raw', async () => {
  harness(response(200, 'name;email\n', 'text/csv'));
  assert.equal(await api.get('/customers/export.csv'), 'name;email\n');
  const raw = response(200, 'pdf', 'application/pdf');
  harness(raw);
  assert.equal(await api.get('/orders/1/pdf', { raw: true }), raw);
});

const SITE_KEY = 'site-key-ui';

function getJson(port, urlPath, { host = '127.0.0.1', token } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('/admin/me says support:true only for SSO and local sessions (gates #/__ui)', async () => {
  const prevOpen = process.env.CMS_LOCAL_OPEN;
  process.env.CMS_LOCAL_OPEN = '1';
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-ui-gate-'));
  const hub = await fakeHub({ siteKey: SITE_KEY });
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath: root, siteKey: SITE_KEY, hubUrl: hub.url }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/cms`;
  try {
    // A site owner signing in with a password is not support.
    const initial = await waitFor(() => readInitialAdminFile(root));
    const owner = await waitFor(async () => {
      const r = await postJson(`${base}/admin/login`, { username: initial.username, password: initial.password });
      return r.status === 200 ? r.data.token : null;
    });
    const ownerMe = await getJson(port, '/api/cms/admin/me', { token: owner });
    assert.equal(ownerMe.json.support, false);
    // Asoldi support through the hub's one-time link.
    const sso = await getJson(port, `/api/cms/admin/sso?token=${hub.issueSso()}`);
    assert.equal(sso.status, 200);
    const ssoToken = JSON.parse(sso.text.match(/setItem\('adminToken',("[^"]+")\)/)[1]);
    assert.equal((await getJson(port, '/api/cms/admin/me', { token: ssoToken })).json.support, true);
    // A local session (loopback host, CMS_LOCAL_OPEN=1).
    const local = await getJson(port, '/api/cms/admin/local-session');
    assert.equal(local.status, 200);
    assert.equal((await getJson(port, '/api/cms/admin/me', { token: local.json.token })).json.support, true);
  } finally {
    await new Promise((r) => server.close(r));
    await hub.close();
    rmSync(root, { recursive: true, force: true });
    if (prevOpen === undefined) delete process.env.CMS_LOCAL_OPEN;
    else process.env.CMS_LOCAL_OPEN = prevOpen;
  }
});

test('messages follow the admin language through configureApi({ text }), and fall back to Norwegian', async () => {
  const { calls } = harness(response(404, {}));
  try {
    configureApi({ text: (key, vars) => ({ 'api.notFound': 'Could not find what you asked for.', 'api.failed': `The request failed (${vars.status}).` })[key] || key });
    await assert.rejects(() => api.get('/x'), (e) => e.message === 'Could not find what you asked for.');
    assert.equal(calls.toasts.at(-1).message, 'Could not find what you asked for.');
    assert.equal(errorMessage(418), 'The request failed (418).');
    // The translator does not know the key (it returns the key): the Norwegian text is used.
    assert.match(errorMessage(429), /For mange/);
    configureApi({ text: () => { throw new Error('broken translator'); } });
    assert.match(errorMessage(0), /Fikk ikke kontakt/);
    assert.equal(errorMessage(400), 'Forespørselen feilet (400).');
  }
  finally {
    configureApi({ text: () => '' });
  }
});
