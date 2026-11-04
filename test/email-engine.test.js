// The email engine core (server/email/): mode from the hub's email block and its stickiness, the
// local outbox, the emailKey pull, signed hub calls, the step executor, the hub hiccup, the owner's
// settings, the wake throttle and the heartbeat block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { SITE_KEY, api, emailBlock, employee, fakeHub, hubSignature, hubSignedHeaders, listen, login, withShop } from './_shop-harness.js';
import createCmsRoutes from '../server/routes.js';
import { createEmailEngine, decideMode, emailMetaPath } from '../server/email/index.js';
import { emailIntentsPath, readIntents } from '../server/email/jobs.js';
import { createEmailKey, emailKeyPath } from '../server/email/key.js';
import { hubTarget } from '../server/hub-credential.js';
import { cmsSecretsDir } from '../server/secret.js';

const T0 = Date.parse('2026-11-04T09:00:00Z');
const KEY = 'K'.repeat(43);
const OTHER_KEY = 'Q'.repeat(43);
const SHOP_CONFIG = { name: 'Butikk', features: { ecommerce: true, emailMarketing: true } };

function tempDir(prefix = 'asoldi-email-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

/** The committed key file of a provisioned CMS. */
function writeKey(dataPath, hubUrl, key = KEY, keyId = 'ek_1') {
  mkdirSync(cmsSecretsDir(dataPath), { recursive: true });
  writeFileSync(emailKeyPath(dataPath), JSON.stringify({ version: 1, hubOrigin: hubTarget(hubUrl).origin, committed: { keyId, key, committedAt: new Date(T0).toISOString() }, previous: null, pending: null, lastRequestAt: '' }));
}

function readKeyFile(dataPath) {
  return JSON.parse(readFileSync(emailKeyPath(dataPath), 'utf8'));
}

function writeIntents(dataPath, items) {
  mkdirSync(path.dirname(emailIntentsPath(dataPath)), { recursive: true });
  writeFileSync(emailIntentsPath(dataPath), JSON.stringify({ version: 1, items }));
}

function intent(id, dueAt, { kind = 'cart-recovery', email = `${id}@example.com`, steps = 1 } = {}) {
  return { id, kind, email, status: 'open', createdAt: new Date(T0).toISOString(), steps: Array.from({ length: steps }, (_, i) => ({ i, dueAt: new Date(dueAt + i * 60_000).toISOString(), result: 'pending', attempts: 0 })) };
}

const renderer = {
  feature: 'email',
  render: (row) => ({ payload: { to: { email: row.email }, subject: 'Du glemte noe', html: '<p>Hei <a href="{{unsubscribeUrl}}">Meld deg av</a></p>', text: 'Hei {{unsubscribeUrl}}' } }),
};

/** A hub config stand-in: get() answers `raw` (and runs the change hooks) or fails. */
function stubHubConfig(raw) {
  const listeners = [];
  const state = { raw, fail: false, last: null, fetches: 0 };
  return {
    state,
    linked: true,
    onChange: (fn) => listeners.push(fn),
    async get() {
      state.fetches += 1;
      if (state.fail) return state.last || { features: {} };
      const config = { ...state.raw };
      for (const fn of listeners) await fn({ config, raw: state.raw, source: 'hub' });
      state.last = config;
      return config;
    },
    answered: (config) => !state.fail && config === state.last,
  };
}

/**
 * A site on a temp data folder with the fake hub (test/_shop-harness.js) at a known address, so the
 * test can give the CMS a committed key. fn({ base, hubUrl, hub, email, dataPath, cms, admin }).
 */
async function withSite(fn, { siteConfig = { ...SHOP_CONFIG, email: emailBlock() }, provisioned = true, setupHub = null } = {}) {
  const hub = fakeHub();
  hub.state.siteConfig = siteConfig;
  setupHub?.(hub.state.email);
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const dataPath = tempDir();
  if (provisioned) {
    hub.state.email.key = KEY;
    hub.state.email.keyId = 'ek_1';
    hub.state.email.seq = 1;
    writeKey(dataPath, hubUrl);
  }
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret', hubEnroll: false });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    const admin = await login(base);
    await fn({ base, hubUrl, hub: hub.state, email: hub.state.email, dataPath, cms: router.cms, admin });
  } finally {
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    await new Promise((r) => hubServer.close(r));
    rmSync(dataPath, { recursive: true, force: true });
  }
}

function signedPost(url, key, payload, at = Date.now()) {
  const body = JSON.stringify(payload);
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...hubSignedHeaders(key, url, { body, now: at }) }, body });
}

function signedGet(url, key, at = Date.now()) {
  return fetch(url, { headers: hubSignedHeaders(key, url, { method: 'GET', now: at }) });
}

test('decideMode: local, unknown, legacy after two missing blocks, explicit off, paused states and the 24 h limit', () => {
  const at = new Date(T0).toISOString();
  const good = (email) => ({ lastGoodEmailConfig: { at, email: { enabled: true, provisioned: true, paused: false, ...email } }, consecutiveMissing: 0 });
  const base = { linked: true, localOpen: false, hasKey: true, now: T0 };
  assert.deepEqual(decideMode({}, { ...base, linked: false }), { mode: 'local', reason: 'not_linked' });
  assert.deepEqual(decideMode({}, { ...base, localOpen: true }), { mode: 'local', reason: 'local_open' });
  assert.equal(decideMode({}, base).mode, 'unknown');
  assert.equal(decideMode({}, { ...base, missing: 1 }).mode, 'unknown', 'one missing block changes nothing');
  assert.deepEqual(decideMode({}, { ...base, missing: 2 }), { mode: 'legacy', reason: 'no_email_block' });
  assert.equal(decideMode(good({}), base).mode, 'engine');
  assert.equal(decideMode({ ...good({}), consecutiveMissing: 1 }, base).mode, 'engine', 'one missing block keeps the last good block');
  assert.equal(decideMode({ ...good({}), consecutiveMissing: 2 }, base).mode, 'legacy');
  assert.equal(decideMode(good({}), { ...base, missing: 5 }).mode, 'engine', 'once a block is stored, the shared count decides');
  assert.deepEqual(decideMode(good({ enabled: false, reason: 'dpa_missing' }), base), { mode: 'legacy', reason: 'dpa_missing' });
  assert.deepEqual(decideMode(good({ paused: true }), base), { mode: 'paused', reason: 'hub_paused' });
  assert.deepEqual(decideMode(good({ paused: true, reason: 'unavailable' }), base), { mode: 'paused', reason: 'hub_unavailable' });
  assert.deepEqual(decideMode(good({ provisioned: false }), base), { mode: 'paused', reason: 'not_provisioned' });
  assert.deepEqual(decideMode(good({}), { ...base, hasKey: false }), { mode: 'paused', reason: 'not_provisioned' });
  assert.equal(decideMode(good({}), { ...base, now: T0 + 24 * 3_600_000 }).mode, 'engine');
  assert.deepEqual(decideMode(good({}), { ...base, now: T0 + 24 * 3_600_000 + 1 }), { mode: 'paused', reason: 'hub_unavailable' });
});

test('(a) without a hub the engine is local: a test send and a due step land in the outbox', async () => {
  const dataPath = tempDir();
  try {
    const engine = createEmailEngine({ dataPath, hubUrl: '', siteKey: '', clock: () => T0 });
    engine.registerRenderer('cart-recovery', renderer);
    assert.equal(engine.mode().mode, 'local');
    const test1 = await engine.sendTest({ to: 'eier@example.com', subject: 'Hei' });
    assert.equal(test1.status, 200);
    assert.equal(test1.body.mode, 'local');
    writeIntents(dataPath, [intent('int_1', T0 - 60_000)]);
    const tick = await engine.tick({ now: T0 });
    assert.equal(tick.ran, true);
    assert.equal(tick.mode, 'local');
    assert.equal(tick.sent, 1);
    const outbox = engine.outbox.list();
    assert.deepEqual(outbox.map((m) => [m.kind, m.to, m.subject]).sort(), [['cart-recovery', 'int_1@example.com', 'Du glemte noe'], ['test', 'eier@example.com', '[TEST] Hei']]);
    assert.equal(readIntents(dataPath).items[0].steps[0].result, 'sent');
    assert.equal(readIntents(dataPath).items[0].status, 'done');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('(a) over HTTP: a site without a hub reports local; the owner test send goes to the outbox the admin lists', async () => {
  const dataPath = tempDir();
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath, hubUrl: '', siteKey: 'local-only', adminSecret: 'test-secret' });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    const admin = await login(base);
    assert.equal((await api(base, admin, 'GET', '/email/status')).data.mode, 'local');
    const sent = await api(base, admin, 'POST', '/email/test', { to: 'eier@example.com' });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const outbox = await api(base, admin, 'GET', '/email/outbox');
    assert.equal(outbox.data.mode, 'local');
    assert.equal(outbox.data.items[0].to, 'eier@example.com');
    assert.equal(readdirSync(path.join(dataPath, 'cms', 'email', 'outbox')).filter((n) => n.endsWith('.html')).length, 1);
  } finally {
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('mode stickiness: a site that never had a block writes nothing; a stored block survives one missing answer, not two; enabled:false is at once', async () => {
  const dataPath = tempDir();
  try {
    const hubConfig = stubHubConfig({ features: { emailMarketing: true } });
    const engine = createEmailEngine({ dataPath, hubUrl: 'http://127.0.0.1:9', siteKey: SITE_KEY, hubConfig, clock: () => T0 });
    await hubConfig.get();
    assert.equal(engine.mode().mode, 'unknown');
    await hubConfig.get();
    assert.deepEqual(engine.mode(), { mode: 'legacy', reason: 'no_email_block' });
    assert.equal(existsSync(path.join(dataPath, 'cms', 'email')), false, 'nothing written for a site whose email is off');
    assert.equal(engine.healthBlock(), null, 'and nothing in the heartbeat');

    writeKey(dataPath, 'http://127.0.0.1:9');
    hubConfig.state.raw = { features: {}, email: emailBlock() };
    await hubConfig.get();
    assert.equal(engine.mode().mode, 'engine');
    hubConfig.state.raw = { features: {} };
    await hubConfig.get();
    assert.equal(engine.mode().mode, 'engine', 'one missing block keeps the mode');
    hubConfig.state.fail = true;
    for (let i = 0; i < 3; i += 1) await hubConfig.get();
    assert.equal(engine.mode().mode, 'engine', 'failed answers never change the mode');
    hubConfig.state.fail = false;
    await hubConfig.get();
    assert.deepEqual(engine.mode(), { mode: 'legacy', reason: 'no_email_block' }, 'the second missing block in a row switches to legacy');

    hubConfig.state.raw = { features: {}, email: emailBlock() };
    await hubConfig.get();
    assert.equal(engine.mode().mode, 'engine');
    hubConfig.state.raw = { features: {}, email: emailBlock({ enabled: false, reason: 'dpa_missing' }) };
    await hubConfig.get();
    assert.deepEqual(engine.mode(), { mode: 'legacy', reason: 'dpa_missing' }, 'an explicit enabled:false switches at once');
    const meta = JSON.parse(readFileSync(emailMetaPath(dataPath), 'utf8'));
    assert.equal(meta.lastGoodEmailConfig.email.enabled, false);
    assert.equal(JSON.stringify(meta).includes(KEY), false, 'no key in the state file');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('(b) a hub without the email block on two good answers: legacy mode and no email file', async () => {
  await withShop(async ({ root, cms }) => {
    await cms.hubConfig.get({ fresh: true });
    await cms.hubConfig.get({ fresh: true });
    assert.deepEqual(cms.emailEngine.mode(), { mode: 'legacy', reason: 'no_email_block' });
    assert.equal(cms.emailEngine.wantsTick(), false, 'the tick does not run');
    await cms.privacy.applyRetention(Date.now());
    assert.equal(existsSync(path.join(root, 'cms', 'email')), false);
    assert.equal(existsSync(emailKeyPath(root)), false);
    const state = path.join(root, 'cms', 'private', 'state');
    assert.deepEqual(existsSync(state) ? readdirSync(state).filter((name) => name.startsWith('email-')) : [], [], 'no email lease or fence file');
  }, { siteConfig: SHOP_CONFIG });
});

test('(c) hub calls need a signature made with the emailKey: none, another key, the site key, an old time or another body get 401', async () => {
  await withSite(async ({ base, cms }) => {
    await cms.hubConfig.get({ fresh: true });
    const body = JSON.stringify({ type: 'suppression', siteId: 'site_1', at: new Date().toISOString() });
    const path = '/api/cms/email/hub-event';
    const post = (headers) => fetch(`${base}/email/hub-event`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    assert.equal((await post({})).status, 401, 'no signature');
    assert.equal((await post({ 'x-asoldi-signature': hubSignature(OTHER_KEY, body, Date.now(), { path }) })).status, 401, 'another key');
    assert.equal((await post({ 'x-asoldi-signature': hubSignature(SITE_KEY, body, Date.now(), { path }) })).status, 401, 'the site key');
    assert.equal((await post({ 'x-asoldi-signature': hubSignature(KEY, body, Date.now() - 301_000, { path }) })).status, 401, 'older than 300 s');
    assert.equal((await post({ 'x-asoldi-signature': hubSignature(KEY, `${body} `, Date.now(), { path }) })).status, 401, 'another body');
    assert.equal((await post({ 'x-asoldi-signature': hubSignature(KEY, body, Date.now(), { path: '/api/cms/email/tick' }) })).status, 401, 'signed for another path');
    assert.equal((await post({ 'x-asoldi-signature': hubSignature(KEY, body, Date.now(), { method: 'PUT', path }) })).status, 401, 'signed for another method');
    assert.equal((await post({ 'x-asoldi-signature': hubSignature(KEY, body, Date.now(), { path }) })).status, 200, 'the emailKey');
    assert.equal((await signedPost(`${base}/email/tick`, SITE_KEY, {})).status, 401, 'a wake signed with the site key');
    assert.equal((await fetch(`${base}/email/suppressions`)).status, 401, 'the mirror needs a signature');
    assert.equal((await signedGet(`${base}/email/suppressions`, SITE_KEY)).status, 401);
  });
});

test('(c) a signature seen on one hub call opens no other path or query: a replayed GET of the mirror gets 401', async () => {
  await withSite(async ({ base, cms }) => {
    await cms.hubConfig.get({ fresh: true });
    const seen = hubSignedHeaders(KEY, `${base}/email/suppressions?since=2026-11-04T08%3A00%3A00.000Z`, { method: 'GET' });
    assert.equal((await fetch(`${base}/email/suppressions?since=2026-11-04T08%3A00%3A00.000Z`, { headers: seen })).status, 200, 'the call it was made for');
    assert.equal((await fetch(`${base}/email/suppressions`, { headers: seen })).status, 401, 'the same signature without the query');
    assert.equal((await fetch(`${base}/email/suppressions?since=2000-01-01T00%3A00%3A00.000Z`, { headers: seen })).status, 401, 'another since');
    const tick = hubSignedHeaders(KEY, `${base}/email/tick`, { body: '{}' });
    assert.equal((await fetch(`${base}/email/hub-event`, { method: 'POST', headers: { 'content-type': 'application/json', ...tick }, body: '{}' })).status, 401, 'a wake signature on the hint path');
  });
});

test('(c) a hint signed with the emailKey pulls the opt-outs; the hub reads the mirror with a signed GET', async () => {
  await withSite(async ({ base, email, cms }) => {
    email.suppressions.push({ email: 'avmeldt@example.com', scope: 'marketing', source: 'unsubscribe-link', at: '2026-11-04T08:00:00.000Z', updatedAt: '2026-11-04T08:00:00.000Z' });
    await cms.hubConfig.get({ fresh: true });
    const res = await signedPost(`${base}/email/hub-event`, KEY, { type: 'suppression', siteId: 'site_1', at: new Date().toISOString() });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).pulled, 1);
    assert.equal(cms.emailEngine.isSuppressed('avmeldt@example.com', 'campaign'), true);
    assert.equal(cms.emailEngine.isSuppressed('Avmeldt@Example.com', 'cart-recovery'), true);
    assert.equal(cms.emailEngine.isSuppressed('avmeldt@example.com', 'test'), false, 'a marketing opt-out does not stop a test send');
    const mirror = await signedGet(`${base}/email/suppressions`, KEY);
    assert.equal(mirror.status, 200);
    assert.deepEqual((await mirror.json()).items.map((row) => [row.email, row.scope]), [['avmeldt@example.com', 'marketing']]);
    assert.ok(email.calls.includes('GET /suppressions'), 'pulled with the emailKey');
  });
});

test('(d) negative control: without the site credential no key is ever issued', async () => {
  await withSite(async ({ email, cms }) => {
    await cms.hubConfig.get({ fresh: true });
    for (let i = 0; i < 3; i += 1) assert.equal((await cms.emailEngine.key.provision({ force: true })).code, 'no-key');
    assert.equal(cms.emailEngine.key.current(), null);
    assert.equal(email.confirms, 0, 'nothing to confirm');
    assert.deepEqual(cms.emailEngine.mode(), { mode: 'paused', reason: 'not_provisioned' });
  }, {
    siteConfig: { ...SHOP_CONFIG, email: emailBlock({ provisioned: false }) },
    provisioned: false,
    setupHub: (email) => {
      email.requireCredential = true;
      email.credential = 'not-this-sites-credential';
    },
  });
});

test('(d) the key comes by pull with the site credential; a provision message and a refused confirm never change the committed key', async () => {
  await withSite(async ({ base, dataPath, hub, email, cms }) => {
    const engine = cms.emailEngine;
    await cms.hubConfig.get({ fresh: true });
    assert.equal(engine.key.current(), null, 'nothing before the CMS shows its credential');
    email.credential = JSON.parse(readFileSync(path.join(cmsSecretsDir(dataPath), 'hub-credential.json'), 'utf8')).credential;
    const pulled = await engine.key.provision({ force: true });
    assert.equal(pulled.ok, true, JSON.stringify(pulled));
    assert.equal(engine.key.current().key, email.key, 'the key the hub committed');
    hub.siteConfig = { ...SHOP_CONFIG, email: emailBlock({ provisioned: true }) };
    await cms.hubConfig.get({ fresh: true });
    assert.equal(engine.mode().mode, 'engine');
    const committed = engine.key.current();

    const provision = { type: 'provision', keyId: 'ek_9', emailKey: OTHER_KEY };
    assert.equal((await signedPost(`${base}/email/hub-event`, SITE_KEY, provision)).status, 401, 'signed with the site key');
    assert.equal((await signedPost(`${base}/email/hub-event`, committed.key, provision)).status, 400, 'there is no provision message');
    assert.deepEqual(engine.key.current(), committed);

    // A pending key the hub never issued: the confirm gets 401 and the pending key is dropped.
    const file = readKeyFile(dataPath);
    writeFileSync(emailKeyPath(dataPath), JSON.stringify({ ...file, pending: { keyId: 'ek_99', key: OTHER_KEY, receivedAt: new Date().toISOString() } }));
    assert.equal((await engine.key.provision({ force: true })).code, 'refused');
    assert.equal(readKeyFile(dataPath).pending, null);
    assert.deepEqual(engine.key.current(), committed, 'a refused confirm never replaces the committed key');
    assert.equal(JSON.stringify(await (await fetch(`${base}/email/status`, { headers: await login(base) })).json()).includes(committed.key), false, 'the status never shows the key');
  }, {
    siteConfig: { ...SHOP_CONFIG, email: emailBlock({ provisioned: false }) },
    provisioned: false,
    setupHub: (email) => {
      email.requireCredential = true;
      email.credential = 'set-once-the-cms-credential-is-known';
    },
  });
});

test('a key-rotation hint pulls the new key; the old one still verifies hub calls for 10 minutes; reconnect is for the owner', async () => {
  await withSite(async ({ base, dataPath, email, cms, admin }) => {
    const engine = cms.emailEngine;
    await cms.hubConfig.get({ fresh: true });
    email.seq = 1;
    const rotation = await signedPost(`${base}/email/hub-event`, KEY, { type: 'key-rotation', keyId: 'ek_2', siteId: 'site_1', at: new Date().toISOString() });
    assert.equal(rotation.status, 200);
    assert.equal((await rotation.json()).provisioned, true);
    assert.equal(engine.key.current().keyId, 'ek_2');
    assert.notEqual(engine.key.current().key, KEY);
    const signed = (key, now) => ({ header: hubSignature(key, 'x', now, { path: '/api/cms/email/tick' }), path: '/api/cms/email/tick', body: 'x', now });
    assert.equal(engine.verifySignature(signed(KEY, Date.now())), true, 'the previous key inside its grace time');
    assert.equal(engine.verifySignature(signed(KEY, Date.now() + 11 * 60_000)), false, 'not after it');
    assert.equal(readKeyFile(dataPath).previous.keyId, 'ek_1');

    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'POST', '/email/reconnect', {})).status, 403);
  });
});

test('"Koble til e-post på nytt" on a working site: the key in use stays until a new one is confirmed on both sides, and mail keeps going', async () => {
  await withSite(async ({ base, dataPath, email, cms, admin }) => {
    const engine = cms.emailEngine;
    await cms.hubConfig.get({ fresh: true });
    assert.equal(engine.mode().mode, 'engine');

    // The hub gives no key (the site left the rollout for a moment): nothing changes here.
    email.offerKey = false;
    const refused = await api(base, admin, 'POST', '/email/reconnect', {});
    assert.equal(refused.status, 202, JSON.stringify(refused.data));
    assert.equal(refused.data.code, 'no-key');
    assert.deepEqual(engine.key.current(), { keyId: 'ek_1', key: KEY }, 'the key in use is kept');
    assert.equal(refused.data.status.mode, 'engine', 'email keeps working');
    assert.equal((await api(base, admin, 'POST', '/email/test', { to: 'eier@example.com' })).status, 200, 'a test send still goes out');

    // The hub hands out a new key (a rotation for a site that has one): pulled, confirmed, swapped.
    email.offerKey = true;
    const back = await api(base, admin, 'POST', '/email/reconnect', {});
    assert.equal(back.status, 200, JSON.stringify(back.data));
    assert.equal(back.data.status.mode, 'engine');
    assert.notEqual(email.keyId, 'ek_1');
    assert.equal(back.data.status.key.keyId, email.keyId, 'the CMS holds the key id the hub confirmed');
    assert.equal(engine.key.current().key, email.key, 'and the same key');
    assert.notEqual(engine.key.current().key, KEY);
    assert.equal(readKeyFile(dataPath).previous.keyId, 'ek_1', 'the old key still verifies hub calls for its grace time');
    const sends = email.sends.length;
    assert.equal((await api(base, admin, 'POST', '/email/test', { to: 'eier@example.com' })).status, 200, 'a test send works with the new key');
    assert.equal(email.sends.length, sends + 1);
    assert.equal(JSON.stringify(back.data).includes(email.key), false, 'the answer never shows the key');

    // The hub's daily allowance is used up: the button answers 202 and the key stays.
    email.requestsToday = email.dailyLimit;
    const limited = await api(base, admin, 'POST', '/email/reconnect', {});
    assert.equal(limited.status, 202);
    assert.equal(engine.key.current().key, email.key);
  });
});

test('reconnect with a pending key the hub no longer knows drops it and asks for a new one at once', async () => {
  await withSite(async ({ dataPath, email, cms }) => {
    const engine = cms.emailEngine;
    await cms.hubConfig.get({ fresh: true });
    writeFileSync(emailKeyPath(dataPath), JSON.stringify({ ...readKeyFile(dataPath), pending: { keyId: 'ek_99', key: OTHER_KEY, receivedAt: new Date().toISOString() } }));
    const result = await engine.reconnect();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(engine.key.current().key, email.key, 'the new key the hub confirmed');
    assert.equal(engine.key.current().keyId, 'ek_2');
    assert.equal(readKeyFile(dataPath).pending, null);
  });
});

test('a confirm whose answer is lost after the hub committed the key: hub calls signed with that key verify at once, and the next tick confirms it without a new request', async () => {
  await withSite(async ({ base, email, dataPath, cms }) => {
    const engine = cms.emailEngine;
    await cms.hubConfig.get({ fresh: true });
    email.dropConfirmAnswers = 1;
    const result = await engine.reconnect();
    assert.equal(result.code, 'hub-unreachable', JSON.stringify(result));
    assert.equal(email.keyId, 'ek_2', 'the hub committed the new key');
    assert.equal(engine.key.current().keyId, 'ek_1', 'the CMS never saw the answer');
    assert.equal(readKeyFile(dataPath).pending.keyId, 'ek_2', 'and keeps the key as pending');
    const requests = email.provisionRequests;
    // The hub signs with its current key: a hint verifies at once, with the stored pending key.
    const hint = await signedPost(`${base}/email/hub-event`, email.key, { type: 'suppression', siteId: 'site_1', at: new Date().toISOString() });
    assert.equal(hint.status, 200);
    assert.equal((await signedPost(`${base}/email/hub-event`, OTHER_KEY, { type: 'suppression', siteId: 'site_1', at: new Date().toISOString() })).status, 401, 'another key still gets 401');
    // The hub's wake runs the tick, which confirms the stored key.
    const wake = await signedPost(`${base}/email/tick`, email.key, { type: 'wake', siteId: 'site_1', at: new Date().toISOString() });
    assert.equal(wake.status, 200);
    assert.equal((await wake.json()).ran, true);
    assert.deepEqual(engine.key.current(), { keyId: 'ek_2', key: email.key }, 'the tick confirmed the key the hub holds');
    assert.equal(readKeyFile(dataPath).pending, null);
    assert.equal(readKeyFile(dataPath).previous.keyId, 'ek_1');
    assert.equal(email.provisionRequests, requests, 'without a new request');
    // Calls to the hub now carry the new key: with the old one gone at the hub, a test send still works.
    email.previousKey = '';
    assert.equal((await engine.sendTest({ to: 'eier@example.com' })).status, 200);
  });
});

test('provision requests are rationed: at most two automatic ones per Oslo day, a hint may add a third, the owner always asks; a new day starts over', async () => {
  const dataPath = tempDir();
  let now = Date.parse('2026-11-04T07:00:00Z');
  const requests = [];
  let down = true;
  const hubFetch = async (url) => {
    if (down) throw new TypeError('fetch failed');
    requests.push(new URL(url).pathname);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const key = createEmailKey({ dataPath, hubUrl: 'https://hub.example.com', siteKey: SITE_KEY, hubFetch, clock: () => now, log: { log() {}, warn() {} } });
    const auto = async () => (await key.provision()).code;
    // A hub that never answers keeps the gap but uses up nothing.
    assert.equal(await auto(), 'hub-unreachable');
    assert.equal(await auto(), 'waiting');
    now += 10 * 60_000;
    assert.equal(await auto(), 'hub-unreachable');
    assert.equal(key.status().requestsToday, 0, 'unanswered requests are not counted');
    down = false;
    now += 10 * 60_000;
    assert.equal(await auto(), 'no-key', 'the first automatic request goes out');
    assert.equal(await auto(), 'waiting', 'the next one waits 10 minutes');
    now += 10 * 60_000;
    assert.equal(await auto(), 'no-key', 'the second automatic request of the day');
    for (let i = 0; i < 20; i += 1) {
      now += 10 * 60_000;
      assert.equal(await auto(), 'daily-budget', 'no third automatic request that day');
    }
    assert.equal(requests.length, 2);
    assert.equal((await key.provision({ source: 'hint' })).code, 'no-key', 'a hint may use the third');
    assert.equal((await key.provision({ source: 'hint' })).code, 'daily-budget', 'not a fourth');
    assert.equal((await key.provision({ force: true })).code, 'no-key', 'the owner\'s button always asks');
    assert.equal(requests.length, 4);
    assert.equal(key.status().requestsToday, 4);
    now = Date.parse('2026-11-05T00:30:00Z'); // 01:30 in Oslo: a new day
    assert.equal(await auto(), 'no-key', 'a new Oslo day starts over');
    assert.equal(requests.length, 5);
    assert.ok(requests.every((p) => p === '/api/hub/email/provision-request'));
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('a 401 to a call made with the key keeps the key and makes the next tick pull a new one', async () => {
  await withSite(async ({ email, cms }) => {
    const engine = cms.emailEngine;
    await cms.hubConfig.get({ fresh: true });
    // The hub no longer knows the CMS's key (its record was restored from an older copy).
    email.key = 'R'.repeat(43);
    email.keyId = 'ek_7';
    email.seq = 7;
    const sent = await engine.sendTest({ to: 'eier@example.com' });
    assert.equal(sent.status, 401);
    assert.deepEqual(engine.key.current(), { keyId: 'ek_1', key: KEY }, 'a refusal never drops the key here');
    const tick = await engine.tick({ now: Date.now() });
    assert.equal(tick.ran, true, JSON.stringify(tick));
    assert.equal(engine.key.current().keyId, 'ek_8', 'the next tick pulled and confirmed a new key');
    assert.equal(engine.key.current().key, email.key);
    assert.equal((await engine.sendTest({ to: 'eier@example.com' })).status, 200);
  });
});

test('the step executor in engine mode: sends with the emailKey, 409 duplicate counts as sent, 429 waits, 503 pauses, suppressed stops', async () => {
  await withSite(async ({ dataPath, email, cms }) => {
    const engine = cms.emailEngine;
    engine.registerRenderer('cart-recovery', renderer);
    await cms.hubConfig.get({ fresh: true });
    const now = Date.now();
    writeIntents(dataPath, [intent('int_a', now - 5000, { steps: 2 }), intent('int_b', now - 4000), intent('int_c', now + 3_600_000)]);
    email.seen.add('cart-recovery:int_b:0');
    let tick = await engine.tick({ now });
    assert.equal(tick.ran, true, JSON.stringify(tick));
    assert.equal(tick.sent, 2);
    let rows = readIntents(dataPath).items;
    assert.equal(rows.find((r) => r.id === 'int_a').steps[0].result, 'sent');
    assert.equal(rows.find((r) => r.id === 'int_a').status, 'in_sequence', 'its second step is still to come');
    assert.equal(rows.find((r) => r.id === 'int_b').steps[0].result, 'sent', 'a duplicate counts as sent');
    assert.equal(rows.find((r) => r.id === 'int_c').steps[0].result, 'pending', 'not due');
    assert.deepEqual(email.sends.map((s) => `${s.ref}:${s.step}`), ['int_a:0', 'int_b:0']);
    assert.equal(email.sends[0].to.email, 'int_a@example.com');

    email.sendStatus = { status: 429, body: { ok: false, code: 'quota', retryAt: new Date(now + 3_600_000).toISOString() } };
    tick = await engine.tick({ now: now + 60_000 });
    rows = readIntents(dataPath).items;
    assert.equal(rows.find((r) => r.id === 'int_a').steps[1].retryAt, new Date(now + 3_600_000).toISOString());
    const before = email.sends.length;
    await engine.tick({ now: now + 120_000 });
    assert.equal(email.sends.length, before, 'waits for retryAt');

    email.sendStatus = { status: 503, body: { ok: false, code: 'paused' } };
    await engine.tick({ now: now + 3_700_000 });
    rows = readIntents(dataPath).items;
    assert.equal(rows.find((r) => r.id === 'int_a').status, 'paused');
    assert.equal(rows.find((r) => r.id === 'int_a').pausedReason, 'paused');
    assert.equal(rows.find((r) => r.id === 'int_a').steps[1].result, 'pending', 'nothing closes on a pause');

    email.sendStatus = { status: 409, body: { ok: false, code: 'suppressed' } };
    await engine.tick({ now: now + 3_800_000 });
    rows = readIntents(dataPath).items;
    assert.equal(rows.find((r) => r.id === 'int_a').status, 'stopped');
    assert.equal(rows.find((r) => r.id === 'int_a').closeReason, 'unsubscribed');
    assert.equal(engine.isSuppressed('int_a@example.com', 'cart-recovery'), true, 'the refusal is mirrored');
    email.sendStatus = null;
  });
});

test('(f) a hub hiccup: when the config fetch fails during a tick no row changes; the next good tick sends the due steps', async () => {
  await withSite(async ({ hub, dataPath, email, cms }) => {
    const engine = cms.emailEngine;
    engine.registerRenderer('cart-recovery', renderer);
    await cms.hubConfig.get({ fresh: true });
    const now = Date.now();
    writeIntents(dataPath, [intent('int_1', now - 1000), intent('int_2', now - 1000)]);
    const before = readFileSync(emailIntentsPath(dataPath), 'utf8');
    const config = hub.siteConfig;
    hub.siteConfig = null;
    const failed = await engine.tick({ now });
    assert.equal(failed.ran, false);
    assert.equal(failed.reason, 'hub_unavailable');
    assert.equal(failed.dueSteps, 2);
    assert.equal(readFileSync(emailIntentsPath(dataPath), 'utf8'), before, '0 rows changed');
    assert.equal(email.sends.length, 0);
    assert.equal(engine.mode().mode, 'engine', 'the mode is kept');
    hub.siteConfig = config;
    const good = await engine.tick({ now: now + 60_000 });
    assert.equal(good.ran, true);
    assert.equal(good.sent, 2);
    assert.deepEqual(email.sends.map((s) => s.ref).sort(), ['int_1', 'int_2']);
  });
});

test('a feature that is not on pauses the row without closing it, and sending resumes when it is back', async () => {
  const dataPath = tempDir();
  try {
    let on = false;
    const engine = createEmailEngine({ dataPath, hubUrl: '', siteKey: '', clock: () => T0, featureCheck: async () => ({ effective: on }) });
    engine.registerRenderer('cart-recovery', renderer);
    writeIntents(dataPath, [intent('int_1', T0 - 1000)]);
    await engine.tick({ now: T0 });
    assert.deepEqual([readIntents(dataPath).items[0].status, readIntents(dataPath).items[0].pausedReason], ['paused', 'feature_off']);
    on = true;
    const tick = await engine.tick({ now: T0 + 60_000 });
    assert.equal(tick.sent, 1);
    assert.equal(readIntents(dataPath).items[0].status, 'done');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('(g) the email settings: an employee gets 403; the owner\'s change is stamped, so a later settings spec leaves it alone', async () => {
  await withSite(async ({ base, admin, cms }) => {
    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'PUT', '/email/settings', { recovery: { enabled: false } })).status, 403);
    assert.equal((await api(base, emp, 'GET', '/email/settings')).status, 403);
    assert.equal((await api(base, admin, 'PUT', '/email/settings', { nope: 1 })).status, 400);
    const saved = await api(base, admin, 'PUT', '/email/settings', { recovery: { steps: [{ delayMinutes: 90 }, { delayMinutes: 2880 }] }, sender: { replyTo: 'post@example.com' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.changed.sort(), ['recovery', 'sender']);
    assert.deepEqual(saved.data.recovery.steps.map((s) => s.delayMinutes), [90, 2880]);
    assert.ok(saved.data.meta.editedAt.recovery);
    assert.equal(saved.data.meta.rev, 1);
    const spec = cms.settingsSpec.applySpec({ rev: 5, sections: { email: { recovery: { steps: [{ delayMinutes: 60 }] }, ownerNotifications: { checkoutStarted: 'instant' } } } }, { source: 'hub' });
    assert.ok(spec.conflicts.includes('email.recovery'), JSON.stringify(spec));
    const after = await api(base, admin, 'GET', '/email/settings');
    assert.deepEqual(after.data.recovery.steps.map((s) => s.delayMinutes), [90, 2880], 'the owner\'s steps stay');
    assert.equal(after.data.ownerNotifications.checkoutStarted, 'instant', 'a part the owner did not touch is applied');
    const same = await api(base, admin, 'PUT', '/email/settings', { sender: { replyTo: 'post@example.com' } });
    assert.deepEqual(same.data.changed, [], 'saving the same value changes nothing');
  });
});

test('(h) a hub wake at T and another at T+30 s run the tick once; the wake answers { ran, dueSteps }', async () => {
  await withSite(async ({ base, dataPath, cms }) => {
    await cms.hubConfig.get({ fresh: true });
    writeIntents(dataPath, [intent('int_late', Date.now() + 86_400_000)]);
    const first = await signedPost(`${base}/email/tick`, KEY, { type: 'wake', siteId: 'site_1', at: new Date().toISOString() });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ran: true, dueSteps: 0 });
    const ticksAfterFirst = JSON.parse(readFileSync(emailMetaPath(dataPath), 'utf8')).ticks;
    const second = await signedPost(`${base}/email/tick`, KEY, { type: 'wake', siteId: 'site_1', at: new Date().toISOString() });
    assert.deepEqual(await second.json(), { ran: false, dueSteps: 0, reason: 'recent' });
    assert.equal(JSON.parse(readFileSync(emailMetaPath(dataPath), 'utf8')).ticks, ticksAfterFirst, 'the tick ran once');
    const later = await cms.emailEngine.wake({ now: Date.now() + 61_000 });
    assert.equal(later.ran, true, 'a wake a minute later runs again');
  });
});

test('the heartbeat carries the email block and the emailKey header once the hub sent a block; quota and status for staff', async () => {
  await withSite(async ({ base, admin, hub, cms }) => {
    await cms.hubConfig.get({ fresh: true });
    hub.heartbeats.length = 0;
    hub.heartbeatEmailKeys = [];
    assert.equal(await cms.sendHeartbeat(), true);
    const beat = hub.heartbeats.at(-1);
    assert.equal(beat.email.mode, 'engine');
    assert.equal(beat.email.provisioned, true);
    assert.equal(beat.email.keyId, 'ek_1');
    assert.equal(JSON.stringify(beat).includes(KEY), false, 'never the key in the body');
    assert.equal(hub.heartbeatEmailKeys.at(-1), KEY, 'the key goes in its header');
    const quota = await api(base, admin, 'GET', '/email/quota');
    assert.equal(quota.status, 200);
    assert.equal(quota.data.mode, 'engine');
    assert.equal(quota.data.quota.pool, 'ok');
    const status = await api(base, admin, 'GET', '/email/status');
    assert.equal(status.data.mode, 'engine');
    assert.equal(status.data.key.keyId, 'ek_1');
  });
});

test('daily jobs at 08:00 and 10:00 Oslo run the handlers a module registers, under the lease; without a handler they are never due', async () => {
  const dataPath = tempDir();
  const jobs = [];
  const scheduler = { register: (spec, run, opts) => jobs.push({ spec, run, opts }) };
  try {
    const engine = createEmailEngine({ dataPath, hubUrl: '', siteKey: '', clock: () => T0, scheduler });
    assert.deepEqual(jobs.map((j) => [j.spec.id, j.spec.at || j.spec.everyMs, j.spec.tz || '']), [['email.tick', 300_000, ''], ['email.daily.0800', '08:00', 'Europe/Oslo'], ['email.daily.1000', '10:00', 'Europe/Oslo']]);
    const morning = jobs.find((j) => j.spec.id === 'email.daily.0800');
    const late = jobs.find((j) => j.spec.id === 'email.daily.1000');
    assert.equal(morning.opts.when(), false, 'no handler: not due, so the scheduler writes nothing for it');
    const seen = [];
    engine.registerDaily('08:00', async ({ now, held }) => {
      seen.push([now, typeof held.release]);
    });
    assert.equal(morning.opts.when(), true);
    assert.equal(late.opts.when(), false, 'the other slot has no handler');
    assert.deepEqual(await morning.run({ now: T0 }), { ran: true, handlers: 1 });
    assert.deepEqual(seen, [[T0, 'function']], 'the handler ran with the lease held');
    assert.throws(() => engine.registerDaily('09:00', () => {}), /slot/);
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

test('the email test clock route exists only with CMS_EMAIL_TEST_CLOCK=1 (or NODE_ENV=test) and answers only a direct loopback call', async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, CMS_EMAIL_TEST_CLOCK: process.env.CMS_EMAIL_TEST_CLOCK };
  const restore = () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  async function site(fn) {
    const dataPath = tempDir();
    const app = express();
    app.use(express.json());
    const router = createCmsRoutes({ dataPath, hubUrl: '', siteKey: 'local-only', adminSecret: 'test-secret' });
    app.use('/api/cms', router);
    const server = await listen(app);
    try {
      await fn(`http://127.0.0.1:${server.address().port}/api/cms`);
    } finally {
      router.cms.scheduler.stop();
      await new Promise((r) => server.close(r));
      rmSync(dataPath, { recursive: true, force: true });
    }
  }
  const tick = (base, headers = {}) => fetch(`${base}/email/_tick`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ now: '2026-11-04T07:00:00.000Z' }) });
  try {
    delete process.env.NODE_ENV;
    delete process.env.CMS_EMAIL_TEST_CLOCK;
    await site(async (base) => {
      assert.equal((await tick(base)).status, 404, 'no route on a normal site');
    });
    process.env.CMS_EMAIL_TEST_CLOCK = '1';
    await site(async (base) => {
      const res = await tick(base);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.now, '2026-11-04T07:00:00.000Z');
      // The scheduler's own boot tick may hold the lease for a moment; the route runs the tick when it is free.
      let ran = body.tick;
      for (let i = 0; i < 20 && !ran.ran; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
        ran = (await (await tick(base)).json()).tick;
      }
      assert.equal(ran.ran, true, JSON.stringify(ran));
      assert.equal(ran.mode, 'local');
      assert.equal((await tick(base, { 'x-forwarded-for': '203.0.113.9' })).status, 404, 'not through a proxy');
    });
  } finally {
    restore();
  }
});
