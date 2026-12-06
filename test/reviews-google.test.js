// The Google tab: live from the hub, never kept. A stub Places hub plants one review sentence; after 50 loads no file
// in the data folder and no log line holds it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, bootCms, listen, postJson } from './_cms-boot.js';
import { createGoogleReviews, shapeLive } from '../server/reviews-google.js';

process.env.NODE_ENV = 'test';

const SITE_KEY = 'google-site';
const PLANTED = 'Planted sentence about the quiet harbour cafe and its excellent rye bread';
const PLACE = 'ChIJexampleplaceid1234';

async function login(base) {
  for (let i = 0; i < 20; i += 1) {
    const res = await postJson(`${base}/admin/login`, { username: 'admin', password: TEST_ADMIN_PASSWORD });
    if (res.status === 200) return bearer(res.data.token);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('login failed');
}

/** A hub stand-in for the site config and the Google reviews route. `answer` decides what the route says. */
async function stubHub(answer) {
  const state = { calls: 0, keys: [] };
  const app = express();
  app.get('/api/hub/site-config', (_req, res) => res.json({ name: 'Eksempel Kafe', features: { users: true } }));
  app.post('/api/hub/heartbeat', (_req, res) => res.json({ ok: true }));
  app.get('/api/hub/google/reviews', (req, res) => {
    state.calls += 1;
    state.keys.push(req.get('x-site-key'));
    const out = answer(req);
    res.status(out.status).json(out.body);
  });
  const server = await listen(app);
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

const LIVE = { status: 200, body: { ok: true, live: true, mode: 'shadow', rating: 4.6, count: 128, url: 'https://maps.google.com/?cid=1', reviews: [{ rating: 5, text: PLANTED, author: 'Kari Example', publishedAt: '2026-01-01T10:00:00Z' }] } };

async function withCms(answer, fn) {
  const hub = await stubHub(answer);
  const root = mkdtempSync(path.join(tmpdir(), 'cms-google-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'site-settings.json'), JSON.stringify({ sections: { reviews: { googlePlaceId: PLACE } } }));
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: SITE_KEY });
  try {
    await fn({ base: cms.base, root, hub, admin: await login(cms.base) });
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** Files under `dir` (recursive) whose bytes hold `needle`; also how many files were scanned. */
function scan(dir, needle) {
  let scanned = 0;
  const found = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const file = path.join(d, name);
      if (statSync(file).isDirectory()) walk(file);
      else {
        scanned += 1;
        const text = readFileSync(file).toString('latin1') + readFileSync(file, 'utf8');
        if (text.includes(needle)) found.push(file);
      }
    }
  };
  walk(dir);
  return { scanned, found };
}

test('shapeLive keeps only the known fields and bounds them', () => {
  const shaped = shapeLive({ ok: true, live: true, mode: 'auto', rating: '4.5', count: 3, url: 'javascript:alert(1)', reviews: Array.from({ length: 9 }, () => ({ rating: 9, text: 'x'.repeat(5000), author: 'a', extra: 1 })) });
  assert.equal(shaped.url, '');
  assert.equal(shaped.reviews.length, 5);
  assert.equal(shaped.reviews[0].text.length, 2000);
  assert.equal(shaped.reviews[0].rating, 5);
  assert.equal('extra' in shaped.reviews[0], false);
  assert.equal(shapeLive({ ok: true, live: false, reason: 'no_place' }), null);
  assert.equal(shapeLive(null), null);
});

test('after 50 loads of the Google tab no file and no log line holds the review text (with a planted-copy control)', async () => {
  const lines = [];
  const originals = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    originals[level] = console[level];
    console[level] = (...args) => { lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
  }
  try {
    await withCms(() => LIVE, async ({ base, root, hub, admin }) => {
      for (let i = 0; i < 50; i += 1) {
        const res = await fetch(`${base}/admin/reviews/google`, { headers: admin });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const body = await res.json();
        if (i === 0) {
          assert.equal(body.live, true);
          assert.equal(body.rating, 4.6);
          assert.equal(body.reviews[0].text, PLANTED, 'the signed-in person sees the text');
        }
      }
      assert.equal(hub.state.calls, 50);
      assert.ok(hub.state.keys.every((k) => k === SITE_KEY));
      const result = scan(root, PLANTED);
      assert.ok(result.scanned > 0, 'denominator: files scanned');
      assert.deepEqual(result.found, [], 'no file under the CMS data folder holds the text');
      assert.equal(lines.filter((l) => l.includes(PLANTED)).length, 0, 'no log line holds the text');
      // Control: the scan finds one planted copy exactly once.
      const copy = mkdtempSync(path.join(tmpdir(), 'cms-google-copy-'));
      try {
        cpSync(root, copy, { recursive: true });
        writeFileSync(path.join(copy, 'planted.txt'), PLANTED);
        const control = scan(copy, PLANTED);
        assert.ok(control.scanned > 1);
        assert.equal(control.found.length, 1);
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    });
  } finally {
    for (const [level, fn] of Object.entries(originals)) console[level] = fn;
  }
});

test('when the hub cannot give live data the tab gets the place link and nothing else', async () => {
  for (const [name, answer, reason] of [
    ['route off', () => ({ status: 404, body: { code: 'disabled' } }), 'disabled'],
    ['rate limit', () => ({ status: 429, body: { code: 'rate_limited' } }), 'rate_limited'],
    ['no credential', () => ({ status: 401, body: { message: 'x' } }), 'unavailable'],
    ['hub error', () => ({ status: 500, body: {} }), 'unavailable'],
    ['not live', () => ({ status: 200, body: { ok: true, live: false, reason: 'no_place' } }), 'no_place'],
    ['not json shape', () => ({ status: 200, body: { reviews: [{ text: PLANTED }] } }), 'unavailable'],
  ]) {
    await withCms(answer, async ({ base, admin }) => {
      const body = await (await fetch(`${base}/admin/reviews/google`, { headers: admin })).json();
      assert.deepEqual(body, { live: false, reason, url: `https://search.google.com/local/reviews?placeid=${PLACE}` }, name);
    });
  }
  // Not linked to a hub: no call is made.
  const google = createGoogleReviews({ hubUrl: '', siteKey: '', placeId: () => PLACE });
  assert.equal((await google.load()).reason, 'not_linked');
  // The route needs a signed-in person.
  await withCms(() => LIVE, async ({ base, hub }) => {
    const before = hub.state.calls;
    assert.equal((await fetch(`${base}/admin/reviews/google`)).status, 401);
    assert.equal(hub.state.calls, before, 'a refused request calls nobody');
  });
});

test('a hub that is down does not break the tab', async () => {
  const google = createGoogleReviews({ hubUrl: 'http://127.0.0.1:9', siteKey: SITE_KEY, hubFetch: async () => { throw new Error('connect refused'); }, placeId: () => '' });
  assert.deepEqual(await google.load(), { live: false, reason: 'unavailable', url: '' });
});
