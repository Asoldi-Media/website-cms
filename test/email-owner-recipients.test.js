import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountEmailRoutes } from '../server/email/routes.js';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/** A bearer token the test auth reads. The route must take the username from this, never from the body. */
function tokenFor(username, rank) {
  return Buffer.from(JSON.stringify({ username, rank }), 'utf8').toString('base64url');
}

function ownerAuth(req, res, next) {
  const raw = String(req.get('authorization') || '');
  const token = raw.startsWith('Bearer ') ? raw.slice(7) : '';
  let payload = null;
  try {
    payload = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  }
  catch {
    payload = null;
  }
  if (!payload || typeof payload.username !== 'string' || !payload.username) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  req.actor = { username: payload.username, rank: payload.rank || 'employee', role: payload.rank === 'admin' ? 'admin' : 'staff' };
  next();
}

/**
 * Mount the email routes with a stubbed hub. `mode` is what engine.mode() returns.
 * The hub records every call the route actually makes.
 */
async function withRoutes(fn, { mode = { mode: 'engine', reason: '' }, list, save } = {}) {
  const calls = [];
  const engine = {
    mode: () => mode,
    hub: {
      ownerRecipients: async () => {
        calls.push({ op: 'list' });
        return list ? list() : { status: 200, body: [] };
      },
      setOwnerRecipients: async (body) => {
        calls.push({ op: 'save', body });
        return save ? save(body) : { status: 200, body: [] };
      },
    },
  };
  const app = express();
  app.use(express.json());
  const router = express.Router();
  mountEmailRoutes(router, { engine, dataPath: '/tmp/email-owner-recipients', adminAuth: ownerAuth, ownerAuth, settingsSpec: { readState: () => ({ editedAt: {} }) } });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    await fn(base, calls);
  }
  finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function auth(username, rank) {
  return { Authorization: `Bearer ${tokenFor(username, rank)}`, 'Content-Type': 'application/json' };
}

async function call(base, method, path, { username = 'eier', rank = 'admin', body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: auth(username, rank),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, cache: res.headers.get('cache-control') };
}

test('GET /email/owner-recipients returns the hub list for the owner and does not cache it', async () => {
  const listed = [{ email: 'eier@example.no', status: 'confirmed' }, { email: 'ny@example.no', status: 'pending' }];
  await withRoutes(async (base, calls) => {
    const res = await call(base, 'GET', '/email/owner-recipients');
    assert.equal(res.status, 200);
    assert.equal(res.cache, 'no-store');
    assert.deepEqual(res.data, { mode: 'engine', recipients: listed });
    assert.ok(calls.length > 0, 'a list call reaches the hub');
    assert.equal(calls.filter((row) => row.op === 'list').length, 1);
  }, { list: () => ({ status: 200, body: listed }) });
});

test('a hub failure on the list is 502 with the hub code and still counts as a hub call', async () => {
  await withRoutes(async (base, calls) => {
    const res = await call(base, 'GET', '/email/owner-recipients');
    assert.equal(res.status, 502);
    assert.deepEqual(res.data, { code: 'hub_unreachable' });
    assert.ok(calls.length > 0);
  }, { list: () => ({ status: 0, body: { ok: false, code: 'hub_unreachable' } }) });
});

test('GET /email/owner-recipients stays empty when the engine is off and does not call the hub', async () => {
  await withRoutes(async (base, calls) => {
    const res = await call(base, 'GET', '/email/owner-recipients');
    assert.equal(res.status, 200);
    assert.equal(res.cache, 'no-store');
    assert.deepEqual(res.data, { mode: 'legacy', reason: 'no_email_block', recipients: [] });
    assert.equal(calls.length, 0);
  }, { mode: { mode: 'legacy', reason: 'no_email_block' } });
});

test('PUT /email/owner-recipients forwards the emails and the actor from the token, never one from the body', async () => {
  const saved = [{ email: 'eier@example.no', status: 'confirmed' }, { email: 'ny@example.no', status: 'pending' }];
  await withRoutes(async (base, calls) => {
    const res = await call(base, 'PUT', '/email/owner-recipients', {
      username: 'eier',
      body: { emails: ['eier@example.no', 'ny@example.no'], actor: { username: 'inntrenger', rank: 'owner' } },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, saved);
    assert.ok(calls.length > 0, 'a save call reaches the hub');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, {
      emails: ['eier@example.no', 'ny@example.no'],
      actor: { username: 'eier', rank: 'owner' },
    });
    assert.equal(JSON.stringify(calls[0].body).includes('inntrenger'), false);
  }, { save: () => ({ status: 200, body: saved }) });
});

test('the hub status and body of a refused save are passed through', async () => {
  await withRoutes(async (base, calls) => {
    const res = await call(base, 'PUT', '/email/owner-recipients', { body: { emails: ['feil@example.no'] } });
    assert.equal(res.status, 422);
    assert.deepEqual(res.data, { code: 'bad_address' });
    assert.ok(calls.length > 0);
  }, { save: () => ({ status: 422, body: { code: 'bad_address' } }) });
});

test('an employee gets 403 and the hub is not called', async () => {
  await withRoutes(async (base, calls) => {
    const listed = await call(base, 'GET', '/email/owner-recipients', { username: 'ansatt', rank: 'employee' });
    const saved = await call(base, 'PUT', '/email/owner-recipients', { username: 'ansatt', rank: 'employee', body: { emails: ['a@example.no'] } });
    assert.equal(listed.status, 403);
    assert.equal(saved.status, 403);
    assert.equal(calls.length, 0);
  });
});

test('PUT /email/owner-recipients answers 409 engine_off when the engine is off and does not call the hub', async () => {
  await withRoutes(async (base, calls) => {
    const res = await call(base, 'PUT', '/email/owner-recipients', { body: { emails: ['eier@example.no'] } });
    assert.equal(res.status, 409);
    assert.deepEqual(res.data, { code: 'engine_off' });
    assert.equal(calls.length, 0);
  }, { mode: { mode: 'paused', reason: 'hub_paused' } });
});

test('more than three addresses is refused before the hub is called', async () => {
  await withRoutes(async (base, calls) => {
    const res = await call(base, 'PUT', '/email/owner-recipients', {
      body: { emails: ['a@example.no', 'b@example.no', 'c@example.no', 'd@example.no'] },
    });
    assert.equal(res.status, 400);
    assert.equal(calls.length, 0);
  });
});
