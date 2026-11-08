import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './_admin.js';
import { bootCms, bearer, postJson } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { navGroups } from '../client/app/access.js';
import { resolveFeatures } from '../server/features.js';
import { dataProblems, mod11Valid } from '../scripts/admin-smoke/fixture-rules.mjs';
import {
  PRESET_IDS, listPresets, loadPreset, seedPreset, buildHubConfig, shiftDates, refreshHubConfigs, stableJson, hubConfigProblems,
} from '../scripts/cms-seed-preset.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolvedOf(preset) {
  const plan = preset.plan || {};
  const spec = { defaults: plan.defaults || {}, values: plan.values || {}, locks: plan.locks || [] };
  return resolveFeatures({ services: plan.services || [], tierId: plan.tierId, spec, catalogType: plan.catalogType || undefined });
}

test('the eight preset ids are the whole set', () => {
  assert.deepEqual(listPresets().map((row) => row.id), [...PRESET_IDS]);
});

test('each hub config matches resolveFeatures', () => {
  for (const id of PRESET_IDS) {
    const preset = loadPreset(id);
    const resolved = resolvedOf(preset);
    const tree = preset.hubConfig.featureTree;
    assert.deepEqual(tree.entitled, [...resolved.entitled], id);
    assert.equal(tree.tier, resolved.tier, id);
    assert.deepEqual(tree.values, resolved.values, id);
    assert.deepEqual(preset.expect.navGroups, navGroups({ rank: 'admin', effective: resolved.effective }).map((g) => g.id), id);
    assert.deepEqual(hubConfigProblems(preset), [], id);
  }
});

test('hubConfigProblems names an extra entitled key, a changed tier, and a missing value', () => {
  const preset = loadPreset('shop-normal');
  const extra = structuredClone(preset);
  extra.hubConfig.featureTree.entitled = [...extra.hubConfig.featureTree.entitled, 'extra.key'];
  assert.ok(hubConfigProblems(extra).some((p) => p.includes('entitled')));
  const tier = structuredClone(preset);
  tier.hubConfig.featureTree.tier = 'not-a-tier';
  assert.ok(hubConfigProblems(tier).some((p) => p.includes('tier')));
  const missing = structuredClone(preset);
  const key = Object.keys(missing.hubConfig.featureTree.values)[0];
  delete missing.hubConfig.featureTree.values[key];
  assert.ok(hubConfigProblems(missing).some((p) => p.includes(key)));
});

test('preset text follows the public-data rules, and a broken copy does not', () => {
  for (const id of PRESET_IDS) {
    const preset = loadPreset(id);
    assert.deepEqual(dataProblems(preset), [], id);
    const phone = structuredClone(preset);
    phone.data.note = 'ring 999 99 999';
    assert.ok(dataProblems(phone).some((p) => p.startsWith('phone')));
    const email = structuredClone(preset);
    email.about = 'Write to owner@shop.invalid please';
    assert.ok(dataProblems(email).some((p) => p.startsWith('email')));
    const url = structuredClone(preset);
    url.about = 'See https://example.org/secret';
    assert.ok(dataProblems(url).some((p) => p.startsWith('url')));
    const org = structuredClone(preset);
    org.data.org = '123456785';
    assert.equal(mod11Valid('123456785'), true);
    assert.equal(mod11Valid('123456789'), false);
    assert.ok(dataProblems(org).some((p) => p.includes('MOD11')));
  }
});

test('shiftDates moves a whole ISO date and leaves a date inside a sentence', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(shiftDates('2026-01-15', day), '2026-01-16');
  assert.equal(shiftDates('2026-01-15T12:00:00.000Z', day), '2026-01-16T12:00:00.000Z');
  assert.equal(shiftDates('see 2026-01-15 in the text', day), 'see 2026-01-15 in the text');
});

test('refresh --check matches the committed hub configs', () => {
  assert.deepEqual(refreshHubConfigs({ check: true }), { ok: true, changed: [] });
  const preset = loadPreset('shop-normal');
  assert.equal(readFileSync(preset.hubFile, 'utf8').replace(/\r\n/g, '\n'), stableJson(buildHubConfig(preset)));
});

test('refresh --check reads CRLF hub configs (a Windows autocrlf checkout) as unchanged, and still sees a changed value', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-presets-crlf-'));
  for (const id of PRESET_IDS) {
    const preset = loadPreset(id);
    mkdirSync(path.join(dir, id));
    writeFileSync(path.join(dir, id, 'preset.json'), readFileSync(path.join(preset.dir, 'preset.json')));
    writeFileSync(path.join(dir, id, 'hub-config.json'), stableJson(buildHubConfig(preset)).replace(/\n/g, '\r\n'));
  }
  assert.deepEqual(refreshHubConfigs({ check: true, presetsDir: dir }), { ok: true, changed: [] });
  const file = path.join(dir, 'architect', 'hub-config.json');
  const edited = JSON.parse(readFileSync(file, 'utf8'));
  edited.name = `${edited.name} (edited)`;
  writeFileSync(file, stableJson(edited).replace(/\n/g, '\r\n'));
  assert.deepEqual(refreshHubConfigs({ check: true, presetsDir: dir }), { ok: false, changed: ['architect'] });
});

test('seed refuses production, an unknown id, an unknown section, and a second write', async () => {
  const prod = spawnSync(process.execPath, ['scripts/cms-seed-preset.mjs', '--preset', 'it-services', '--data', path.join(tmpdir(), 'cms-prod-seed')], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production' },
    encoding: 'utf8',
  });
  assert.notEqual(prod.status, 0);
  assert.match(prod.stderr, /production/);
  await assert.rejects(() => seedPreset({ id: 'no-such-shop', dataPath: path.join(tmpdir(), 'x') }), /Unknown preset/);
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-seed-'));
  const folder = path.join(dir, 'shop-normal');
  mkdirSync(folder);
  const preset = loadPreset('shop-normal');
  preset.data.notASection = { nope: true };
  writeFileSync(path.join(folder, 'preset.json'), stableJson(preset));
  await assert.rejects(() => seedPreset({ id: 'shop-normal', dataPath: path.join(dir, 'data'), presetsDir: dir, shift: false, now: preset.anchor }), /Unknown preset section/);
  const dataPath = path.join(dir, 'again');
  await seedPreset({ id: 'it-services', dataPath, shift: false, now: '2026-01-15T12:00:00.000Z' });
  await assert.rejects(() => seedPreset({ id: 'it-services', dataPath, shift: false, now: '2026-01-15T12:00:00.000Z' }), /already holds/);
});

test('every preset seeds through the stores', async () => {
  for (const id of PRESET_IDS) {
    const preset = loadPreset(id);
    const dataPath = mkdtempSync(path.join(tmpdir(), `cms-${id}-`));
    const seeded = await seedPreset({ id, dataPath, now: preset.anchor, shift: false });
    for (const key of ['products', 'posts', 'orders', 'reviews', 'bookings']) {
      if (Array.isArray(preset.data[key])) assert.equal(seeded.counts[key], preset.data[key].length, `${id} ${key}`);
    }
  }
});

test('seeding shop-normal is readable through the HTTP API, and kept sections stay unwritten', async () => {
  const preset = loadPreset('shop-normal');
  const dataPath = mkdtempSync(path.join(tmpdir(), 'cms-shop-'));
  const seeded = await seedPreset({ id: 'shop-normal', dataPath, now: preset.anchor, shift: true });
  assert.ok(seeded.kept.includes('collections'));
  assert.ok(seeded.kept.includes('contentEntries'));
  assert.equal(seeded.hubConfigPath, preset.hubFile);
  const cms = await bootCms({ dataPath });
  try {
    const login = await postJson(`${cms.base}/admin/login`, { username: 'admin', password: TEST_ADMIN_PASSWORD });
    assert.equal(login.status, 200);
    const auth = bearer(login.data.token);
    const get = async (url, headers) => {
      const res = await fetch(`${cms.base}${url}`, { headers });
      return res.json();
    };
    const products = await get('/products', auth);
    const categories = await get('/categories', auth);
    const orders = await get('/orders', auth);
    const reviews = await get('/shop/admin/reviews', auth);
    const posts = await get('/posts');
    assert.equal(products.length, preset.data.products.length);
    assert.equal(categories.length, preset.data.categories.length);
    assert.equal(orders.length, preset.data.orders.length);
    assert.equal(reviews.length, preset.data.reviews.length);
    assert.equal(posts.length, preset.data.posts.filter((p) => p.status === 'published').length);
    assert.ok(products.some((p) => (p.variants || []).length >= 2));
  }
  finally {
    await cms.close();
  }
});
