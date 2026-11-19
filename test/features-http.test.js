import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, bootCms, fakeHub, postJson } from './_cms-boot.js';
import { resolveFeatures } from '../server/features.js';
import { featuresPath } from '../server/feature-store.js';
import { eventsPath, parseEvents } from '../server/events.js';
import { requireOwner } from '../server/ranks.js';

const SITE_KEY = 'access-site';

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-features-'));
}

/** site-config with a feature tree, as a hub with the registry sends it. */
function hubConfigFor({ services = ['site', 'changes', 'blog'], tierId = 'tier-1-standard', spec = {}, enforcement = 'log', rev = 7 } = {}) {
  const resolved = resolveFeatures({ services, tierId, spec });
  return {
    name: 'Kafe',
    features: { users: true, ecommerce: resolved.effective.has('shop') },
    featureTree: { v: 1, registryVersion: '2.3.0', rev, plan: tierId, tier: resolved.tier, services: resolved.services, source: 'sitePlan', entitled: [...resolved.entitled], defaults: spec.defaults || {}, values: resolved.values, locks: spec.locks || [] },
    featureEnforcement: enforcement,
  };
}

async function login(base, username = 'admin', password = TEST_ADMIN_PASSWORD) {
  for (let i = 0; i < 20; i += 1) {
    const res = await postJson(`${base}/admin/login`, { username, password });
    if (res.status === 200) return bearer(res.data.token);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('login failed');
}

async function call(base, headers, method, url, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
}

async function withSite(fn, config = hubConfigFor({ services: ['site', 'changes', 'blog', 'ecom'] })) {
  const hub = await fakeHub({ siteKey: SITE_KEY, config });
  const root = tempData();
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: SITE_KEY });
  try {
    await fn({ base: cms.base, root, hub, admin: await login(cms.base) });
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('requireOwner: the admin rank only (local admin or Asoldi support)', () => {
  assert.equal(requireOwner({ role: 'admin', rank: 'admin' }), true);
  assert.equal(requireOwner({ role: 'staff', rank: 'admin' }), true);
  for (const rank of ['employee', 'writer', 'member', '', undefined]) assert.equal(requireOwner({ role: 'staff', rank }), false, String(rank));
  assert.equal(requireOwner(null), false);
});

test('GET /features: the admin shape the shell builds on; /features/public carries no plan data; /config adds the effective tree', async () => {
  await withSite(async ({ base, admin }) => {
    const res = await call(base, admin, 'GET', '/features');
    assert.equal(res.status, 200);
    const body = res.data;
    assert.equal(body.rev, 1, 'the first-run toggles are revision 1');
    assert.equal(body.featuresRev, 7);
    assert.equal(body.enforcement, 'log');
    assert.equal(body.effective.shop, true, 'effective is a key: true map');
    assert.equal(body.effective['email.campaigns'], undefined);
    const discounts = body.nodes.find((n) => n.key === 'shop.discounts');
    assert.deepEqual(
      { key: discounts.key, parent: discounts.parent, labelNb: discounts.labelNb, labelEn: discounts.labelEn, state: discounts.state, canToggle: discounts.canToggle },
      { key: 'shop.discounts', parent: 'shop', labelNb: 'Rabatter', labelEn: 'Discounts', state: 'on', canToggle: true },
    );
    assert.equal(body.nodes.find((n) => n.key === 'shop').state, 'locked', 'agency keys are managed by Asoldi');
    assert.equal(body.nodes.find((n) => n.key === 'i18n').state, 'notEntitled');
    assert.ok(body.nodes.every((n) => ['on', 'off', 'locked', 'notEntitled'].includes(n.state)));
    assert.equal(body.nodes.some((n) => 'owner' in n), false);
    assert.equal((await fetch(`${base}/features`)).status, 401, 'signed in only');

    const pub = await fetch(`${base}/features/public`);
    assert.equal(pub.headers.get('cache-control'), 'public, max-age=60');
    const pubBody = await pub.json();
    assert.deepEqual(Object.keys(pubBody).sort(), ['effective', 'values']);
    assert.ok(pubBody.effective.includes('shop.checkout'));

    const config = await fetch(`${base}/config`).then((r) => r.json());
    assert.ok(config.featureTree.effective.includes('shop'));
    for (const hidden of ['plan', 'services', 'entitled', 'locks']) assert.equal(hidden in config.featureTree, false, hidden);
  });
});

test('PUT /features: the owner toggles a client key; a stale rev gets 409; agency and unentitled keys get 403 feature_locked (negative controls)', async () => {
  await withSite(async ({ base, root, admin }) => {
    const off = await call(base, admin, 'PUT', '/features', { rev: 1, set: { 'shop.discounts': false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    assert.equal(off.data.rev, 2);
    assert.equal(off.data.effective['shop.discounts'], undefined);
    assert.equal(off.data.nodes.find((n) => n.key === 'shop.discounts').state, 'off');
    const stale = await call(base, admin, 'PUT', '/features', { rev: 1, set: { 'shop.discounts': true } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, 'stale_rev');
    assert.equal(stale.data.rev, 2);
    const agency = await call(base, admin, 'PUT', '/features', { rev: 2, set: { shop: false } });
    assert.equal(agency.status, 403);
    assert.deepEqual([agency.data.code, agency.data.key, agency.data.lock], ['feature_locked', 'shop', 'agency']);
    const plan = await call(base, admin, 'PUT', '/features', { rev: 2, set: { 'email.campaigns': true } });
    assert.equal(plan.status, 403);
    assert.deepEqual([plan.data.code, plan.data.lock], ['feature_locked', 'plan']);
    const mixed = await call(base, admin, 'PUT', '/features', { rev: 2, set: { 'shop.giftcards': true, shop: false } });
    assert.equal(mixed.status, 403, 'all or nothing');
    assert.equal(JSON.parse(readFileSync(featuresPath(root), 'utf8')).enabled['shop.giftcards'], undefined);
    assert.equal((await call(base, admin, 'PUT', '/features', { rev: 2, set: { 'shop.nope': true } })).status, 400);
    assert.equal((await call(base, admin, 'PUT', '/features', { rev: 2, set: { 'shop.discounts': 'yes' } })).status, 400);
    const alias = await call(base, admin, 'PUT', '/features', { rev: 2, set: { 'seo.meta': false } });
    assert.equal(alias.status, 200, 'an alias key is written as its real key');
    assert.equal(JSON.parse(readFileSync(featuresPath(root), 'utf8')).enabled['seo.contentHead'], false);
    const events = parseEvents(readFileSync(eventsPath(root), 'utf8')).filter((e) => e.type === 'features.changed');
    assert.deepEqual(events.map((e) => e.data.rev), [2, 3]);
    assert.equal(events[0].data.by, 'admin');
  });
});

test('PUT /features: writer and employee ranks get 403; an Asoldi support session may and is audited', async () => {
  await withSite(async ({ base, hub, admin }) => {
    for (const rank of ['employee', 'writer']) {
      const user = `${rank}-user`;
      assert.equal((await postJson(`${base}/admin/users`, { username: user, password: 'staff-pass-123', rank }, admin)).status, 201);
      const staff = await login(base, user, 'staff-pass-123');
      assert.equal((await call(base, staff, 'GET', '/features')).status, 200, `${rank} may read`);
      assert.equal((await call(base, staff, 'PUT', '/features', { rev: 1, set: { 'shop.discounts': false } })).status, 403, `${rank} may not write`);
    }
    const page = await fetch(`${base}/admin/sso?token=${hub.issueSso('support@example.com')}`);
    assert.equal(page.status, 200);
    const token = JSON.parse((await page.text()).match(/setItem\('adminToken',("[^"]+")\)/)[1]);
    const support = bearer(token);
    const res = await call(base, support, 'PUT', '/features', { rev: 1, set: { 'shop.upsell': false } });
    assert.equal(res.status, 200);
    const audit = (await call(base, admin, 'GET', '/admin/audit')).data;
    const row = audit.find((r) => r.action === 'features-change');
    assert.ok(row, 'the change is in the audit log');
    assert.equal(row.by, 'support@example.com');
    assert.deepEqual(row.keys, ['shop.upsell']);
  });
});

test('features: a tier-1 site with only the site service has no shop, and the owner cannot switch on what the plan lacks', async () => {
  await withSite(async ({ base, admin }) => {
    const body = (await call(base, admin, 'GET', '/features')).data;
    assert.equal(body.effective.shop, undefined);
    assert.equal(body.nodes.find((n) => n.key === 'shop.discounts').state, 'notEntitled');
    assert.ok(body.effective.blog && body.effective['blog.posts'], 'the blog on every tier');
    const res = await call(base, admin, 'PUT', '/features', { rev: body.rev, set: { 'shop.discounts': true } });
    assert.equal(res.status, 403);
  }, hubConfigFor({ services: ['site', 'changes', 'blog'] }));
});
