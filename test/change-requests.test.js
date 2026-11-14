/** Change requests against a stub hub, plus the live-hub gate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import createCmsRoutes from '../server/routes.js';
import { changeRequestOutboxPath } from '../server/change-requests.js';
import { navGroups, resolvePath, screenLock } from '../client/app/access.js';
import { listen, postJson } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/contracts/change-requests.json', import.meta.url), 'utf8'));
const CREDENTIAL = 'a'.repeat(43);

function outbox(dataPath) {
  try {
    return JSON.parse(readFileSync(changeRequestOutboxPath(dataPath), 'utf8')).items;
  }
  catch {
    return [];
  }
}

async function stubHub(siteKey) {
  const state = { posts: [], lists: 0, mode: 'up', list: 'items' };
  const app = express();
  app.use(express.json());
  app.get('/api/hub/site-config', (req, res) => {
    if ((req.get('x-site-key') || '') !== siteKey) return res.status(404).json({ message: 'Site not found' });
    const websitePlan = state.mode === 'off' ? 'custom' : 'tier-1-standard';
    res.json({ name: 'Synthetic', websitePlan, features: {} });
  });
  app.post('/api/hub/site-credential/enroll', (_req, res) => res.json({ ok: true }));
  app.post('/api/hub/heartbeat', (_req, res) => res.json({ ok: true }));
  app.post('/api/hub/change-requests', (req, res) => {
    state.posts.push({ body: req.body, key: req.get('x-site-key') || '', credential: req.get('x-site-credential') || '' });
    if (state.mode === 'down') return res.status(503).json({ ok: false });
    if (state.mode === 'limited') return res.status(429).json({ ok: false });
    if (state.mode === 'reject') return res.status(400).json({ ok: false, code: 'bad' });
    res.status(201).json({ ok: true, id: 'cr_syn_test_01', status: 'received', sourceVerified: true, quota: fixture.intake.expect.body.quota });
  });
  app.get('/api/hub/change-requests', (_req, res) => {
    state.lists += 1;
    const body = state.list === 'hidden' ? fixture.listKeyOnly.expect.body : fixture.listCredential.expect.body;
    res.json(body);
  });
  const server = await listen(app);
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function boot({ websitePlan = 'tier-1-standard', credential = true } = {}) {
  const siteKey = 'sk_syn_test';
  const hub = await stubHub(siteKey);
  if (websitePlan === 'custom') hub.state.mode = 'off';
  const dataPath = mkdtempSync(path.join(tmpdir(), 'changes-'));
  if (credential) {
    const dir = path.join(dataPath, 'cms', 'private', 'secrets');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const origin = new URL(hub.url).origin;
    writeFileSync(path.join(dir, 'hub-credential.json'), `${JSON.stringify({ version: 1, credential: CREDENTIAL, createdAt: new Date().toISOString(), hubOrigin: origin, enrolledAt: new Date().toISOString(), enrolledHub: origin }, null, 2)}\n`, { mode: 0o600 });
  }
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath, hubUrl: hub.url, siteKey });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  const login = await postJson(`${base}/admin/login`, { username: 'admin', password: TEST_ADMIN_PASSWORD });
  return {
    base,
    dataPath,
    hub,
    auth: { Authorization: `Bearer ${login.data.token}` },
    async tick(now) {
      for (let i = 0; i < 6; i += 1) {
        const res = await postJson(`${base}/_test/tick`, now ? { now } : {});
        if (res.data?.skipped !== 'locked') return res;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return postJson(`${base}/_test/tick`, now ? { now } : {});
    },
    close: async () => {
      router.cms.scheduler.stop();
      await new Promise((resolve) => server.close(resolve));
      await hub.close();
      rmSync(dataPath, { recursive: true, force: true });
    },
  };
}

test('a request returns the hub id and the stored elementRef, and an unknown type does not', async () => {
  process.env.NODE_ENV = 'test';
  assert.equal(fixture.provenance.kind, 'contract-rule');
  const cms = await boot();
  try {
    const excerpt = 'x'.repeat(300);
    const body = { ...fixture.intake.body, elementRef: { ...fixture.intake.body.elementRef, textExcerpt: excerpt } };
    const res = await postJson(`${cms.base}/change-requests`, body, cms.auth);
    assert.equal(res.status, 201);
    assert.equal(res.data.id, 'cr_syn_test_01');
    assert.equal(res.data.elementRef.textExcerpt.length, 200);
    assert.notEqual(res.data.elementRef.textExcerpt.length, 300);
    assert.equal(res.data.elementRef.textExcerpt, 'x'.repeat(200));
    const forwarded = cms.hub.state.posts.at(-1);
    assert.equal(forwarded.key, 'sk_syn_test');
    assert.equal(forwarded.credential, CREDENTIAL);
    assert.equal(forwarded.body.elementRef.textExcerpt.length, 200);
    assert.equal(outbox(cms.dataPath).length, 0);
    const unknown = await postJson(`${cms.base}/change-requests`, { ...body, type: 'nope' }, cms.auth);
    assert.equal(unknown.status, 400);
    assert.equal(outbox(cms.dataPath).length, 0);
  }
  finally {
    await cms.close();
  }
});

test('a down hub queues the request, a later tick empties it, and 429 stays queued', async () => {
  process.env.NODE_ENV = 'test';
  const cms = await boot();
  try {
    cms.hub.state.mode = 'down';
    const queued = await postJson(`${cms.base}/change-requests`, fixture.intake.body, cms.auth);
    assert.equal(queued.status, 202);
    assert.equal(queued.data.queued, true);
    assert.equal(outbox(cms.dataPath).length, 1);
    cms.hub.state.mode = 'up';
    await cms.tick();
    assert.equal(outbox(cms.dataPath).length, 0);

    cms.hub.state.mode = 'down';
    const again = await postJson(`${cms.base}/change-requests`, fixture.intake.body, cms.auth);
    assert.equal(again.status, 202);
    const beforeLimit = cms.hub.state.posts.length;
    cms.hub.state.mode = 'limited';
    const later = Date.now() + 2 * 60 * 60 * 1000;
    await cms.tick(new Date(later).toISOString());
    assert.ok(cms.hub.state.posts.length > beforeLimit);
    assert.equal(outbox(cms.dataPath).length, 1);
    cms.hub.state.mode = 'reject';
    await cms.tick(new Date(later + 2 * 60 * 60 * 1000).toISOString());
    assert.equal(outbox(cms.dataPath).length, 0);
  }
  finally {
    await cms.close();
  }
});

test('a key-only answer returns the quota and an empty list; a credential answer lists the item', async () => {
  process.env.NODE_ENV = 'test';
  const cms = await boot();
  try {
    const listed = await fetch(`${cms.base}/change-requests`, { headers: cms.auth });
    const items = await listed.json();
    assert.equal(listed.status, 200);
    assert.equal(items.items.length, 1);
    assert.equal(items.items[0].id, fixture.listCredential.expect.body.items[0].id);
    assert.equal(cms.hub.state.lists, 1);
    const cached = await fetch(`${cms.base}/change-requests`, { headers: cms.auth });
    assert.equal((await cached.json()).items.length, 1);
    assert.equal(cms.hub.state.lists, 1);
    await cms.tick(new Date(Date.now() + 61 * 1000).toISOString());
    cms.hub.state.list = 'hidden';
    const hidden = await fetch(`${cms.base}/change-requests`, { headers: cms.auth });
    const meter = await hidden.json();
    assert.equal(hidden.status, 200);
    assert.equal(meter.itemsHidden, true);
    assert.deepEqual(meter.items, []);
    assert.deepEqual(meter.quota, fixture.listKeyOnly.expect.body.quota);
    assert.equal(cms.hub.state.lists, 2);
  }
  finally {
    await cms.close();
  }
});

test('change requests off hides the nav and both routes answer 404', async () => {
  process.env.NODE_ENV = 'test';
  const on = { rank: 'admin', effective: new Set(['changeRequests']) };
  const offCtx = { rank: 'admin', effective: new Set() };
  assert.ok(navGroups(on).some((group) => group.items.some((item) => item.id === 'requests')));
  assert.ok(!navGroups(offCtx).some((group) => group.items.some((item) => item.id === 'requests')));
  const locked = resolvePath('/requests', offCtx);
  assert.equal(locked.access, 'off');
  assert.equal(screenLock(locked, { nodes: new Map() }).key, 'locked.off');
  const cms = await boot({ websitePlan: 'custom', credential: false });
  try {
    const posted = await postJson(`${cms.base}/change-requests`, fixture.intake.body, cms.auth);
    const listed = await fetch(`${cms.base}/change-requests`, { headers: cms.auth });
    assert.equal(posted.status, 404);
    assert.equal(listed.status, 404);
    assert.equal(posted.data.code, 'disabled');
    assert.equal((await listed.json()).code, 'disabled');
  }
  finally {
    await cms.close();
  }
});

test('the meter still renders for a hidden list, and a listed item renders its title', async () => {
  const { RequestsPage, h, renderToStaticMarkup } = await import('./_jsx.js').then((mod) => mod.importJsx(`
    export { RequestsPage } from './client/panels/requests/RequestsPage.jsx';
    export { createElement as h } from 'react';
    export { renderToStaticMarkup } from 'react-dom/server.node';
  `));
  const hidden = renderToStaticMarkup(h(RequestsPage, {
    initial: { ok: true, items: [], itemsHidden: true, quota: fixture.listKeyOnly.expect.body.quota },
    query: { ref: JSON.stringify({ route: '/om', selectorKey: 'hero', textExcerpt: 'Hei' }) },
  }));
  assert.match(hidden, /4 av 4 endringer brukt denne måneden/);
  assert.doesNotMatch(hidden, /Bytt bilde på forsiden/);
  assert.match(hidden, /data-request-ref="hero"/);
  assert.match(hidden, /data-request-page="\/om"/);
  const listed = renderToStaticMarkup(h(RequestsPage, { initial: fixture.listCredential.expect.body, query: {} }));
  assert.match(listed, /Bytt bilde på forsiden/);
  assert.match(listed, /4 av 4 endringer brukt denne måneden/);
});

test('live hub: skip unless CHANGE_REQUEST_HUB_URL is set, and fail when it is set but unreachable', async (t) => {
  const url = process.env.CHANGE_REQUEST_HUB_URL;
  if (!url) {
    t.skip('CHANGE_REQUEST_HUB_URL is not set');
    return;
  }
  let response;
  try {
    response = await fetch(new URL('/api/hub/site-config', url), { signal: AbortSignal.timeout(5000) });
  }
  catch (error) {
    assert.fail(`CHANGE_REQUEST_HUB_URL is set but the hub cannot be reached: ${error.message}`);
  }
  assert.ok(response.status < 500);
});
