#!/usr/bin/env node
/**
 * Write a synthetic preset into a CMS data folder through the CMS's own stores.
 *
 *   node scripts/cms-seed-preset.mjs --preset <id> --data <dir> [--now <ISO>] [--no-shift] [--force] [--json]
 *   node scripts/cms-seed-preset.mjs --list
 *   node scripts/cms-seed-preset.mjs --refresh-hub-config [--check]
 *
 * Sections with no store (collections, contentEntries, later) are kept in the preset and listed,
 * not written. Refuses to run when NODE_ENV is production, and refuses a data folder whose cms
 * directory already holds a file unless --force. Never deletes anything outside {data}/cms.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../server/store.js';
import { createShopDb } from '../server/shop/db.js';
import { normalizeDiscount } from '../server/shop/discounts.js';
import { normalizeCustomerRow } from '../server/shop/customers.js';
import { createContentTypesStore } from '../server/content-types-store.js';
import { legacyFromTree, resolveFeatures } from '../server/features.js';
import { parseArgs } from './admin-smoke/args.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PRESETS_DIR = path.join(ROOT, 'test', 'fixtures', 'presets');
export const PRESET_IDS = Object.freeze([
  'shop-normal', 'single-product', 'it-services', 'architect', 'restaurant-menu', 'saas-tiers', 'salon-bookings', 'craftsman-local',
]);

const KNOWN = new Set([
  'shopSettings', 'orderSettings', 'categories', 'products', 'posts', 'orders', 'reviews', 'customers',
  'bookings', 'subscriptions', 'discounts', 'giftcards', 'contentTypes', 'collections', 'contentEntries', 'later',
]);
const NO_STORE = new Set(['collections', 'contentEntries', 'later']);

const ISO = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?)?$/;

/** Object keys in sorted order, arrays left as they are, so a rewrite is byte-stable. */
export function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

export function stableJson(value) {
  return `${JSON.stringify(stable(value), null, 2)}\n`;
}

/** Move every ISO date string by deltaMs. Other strings stay. */
export function shiftDates(value, deltaMs) {
  if (typeof value === 'string') {
    const m = ISO.exec(value);
    if (!m || !Number.isFinite(deltaMs) || deltaMs === 0) return value;
    const next = new Date(Date.parse(value) + deltaMs);
    if (Number.isNaN(next.getTime())) return value;
    if (!m[2]) return next.toISOString().slice(0, 10);
    return next.toISOString();
  }
  if (Array.isArray(value)) return value.map((item) => shiftDates(item, deltaMs));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shiftDates(item, deltaMs)]));
  }
  return value;
}

export function listPresets(dir = PRESETS_DIR) {
  const have = new Set(existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : []);
  return PRESET_IDS.filter((id) => have.has(id)).map((id) => {
    const preset = JSON.parse(readFileSync(path.join(dir, id, 'preset.json'), 'utf8'));
    return { id, title: preset.title, dir: path.join(dir, id) };
  });
}

export function loadPreset(id, dir = PRESETS_DIR) {
  if (!PRESET_IDS.includes(id)) throw new Error(`Unknown preset "${id}". Known: ${PRESET_IDS.join(', ')}.`);
  const folder = path.join(dir, id);
  const file = path.join(folder, 'preset.json');
  if (!existsSync(file)) throw new Error(`Unknown preset "${id}": ${file} is missing.`);
  const preset = JSON.parse(readFileSync(file, 'utf8'));
  const hubFile = path.join(folder, 'hub-config.json');
  const hubConfig = existsSync(hubFile) ? JSON.parse(readFileSync(hubFile, 'utf8')) : null;
  return { ...preset, dir: folder, hubFile, hubConfig };
}

/** Hub site-config for a preset, from the feature registry (same shape a hub sends). */
export function buildHubConfig(preset) {
  const plan = preset.plan || {};
  const spec = {
    defaults: plan.defaults || {},
    values: plan.values || {},
    locks: plan.locks || [],
  };
  const resolved = resolveFeatures({
    services: plan.services || [],
    tierId: plan.tierId,
    spec,
    catalogType: plan.catalogType || undefined,
  });
  const hub = {
    name: preset.title,
    domain: '',
    websitePlan: plan.tierId,
    features: legacyFromTree(resolved),
    featureTree: {
      v: 1,
      registryVersion: resolved.registryVersion,
      rev: 1,
      plan: plan.tierId,
      tier: resolved.tier,
      services: resolved.services,
      source: 'sitePlan',
      entitled: [...resolved.entitled],
      defaults: spec.defaults,
      values: resolved.values,
      locks: spec.locks,
    },
    featureEnforcement: 'log',
  };
  if (plan.catalogType) hub.ecommerceCatalogType = plan.catalogType;
  if (resolved.values['analytics.level']) hub.analyticsLevel = resolved.values['analytics.level'];
  return hub;
}

function assertNotProduction() {
  if (String(process.env.NODE_ENV || '').trim() === 'production') {
    throw new Error('Refusing to seed a preset when NODE_ENV is production.');
  }
}

function assertDataEmpty(dataPath, force) {
  const cms = path.join(dataPath, 'cms');
  if (!existsSync(cms)) return;
  const entries = readdirSync(cms);
  if (entries.length && !force) {
    throw new Error(`${cms} already holds files (${entries.slice(0, 5).join(', ')}). Pass --force to write over them. Nothing was deleted.`);
  }
}

/**
 * Seed one preset. Dates in `data` move by `now - anchor` unless shift is false.
 * Returns counts, the sections kept because this version has no store, and the hub config path.
 */
export async function seedPreset({ id, dataPath, now, shift = true, force = false, presetsDir = PRESETS_DIR } = {}) {
  assertNotProduction();
  if (!dataPath) throw new Error('A data directory is required (--data).');
  const preset = loadPreset(id, presetsDir);
  const data = preset.data || {};
  for (const key of Object.keys(data)) {
    if (!KNOWN.has(key)) throw new Error(`Unknown preset section "${key}". Nothing was written.`);
  }
  assertDataEmpty(dataPath, force);
  const anchorMs = Date.parse(preset.anchor);
  const nowMs = Date.parse(now || new Date().toISOString());
  if (!Number.isFinite(anchorMs)) throw new Error(`Preset ${id} has no anchor date.`);
  if (!Number.isFinite(nowMs)) throw new Error(`--now is not a date: ${now}`);
  const shifted = shiftDates(data, shift ? nowMs - anchorMs : 0);

  const store = createStore(dataPath);
  const shop = createShopDb(dataPath);
  const counts = {};
  const kept = [];

  if (shifted.shopSettings) {
    shop.saveSettings(shifted.shopSettings);
    counts.shopSettings = 1;
  }
  if (shifted.orderSettings) {
    store.writeSettings(shifted.orderSettings);
    counts.orderSettings = 1;
  }

  const categoryIds = new Map();
  if (Array.isArray(shifted.categories)) {
    for (const row of shifted.categories) {
      const result = store.createCategory({ name: row.name, sortOrder: row.sortOrder });
      if (!result.ok) throw new Error(`Category "${row.name}": ${result.error}`);
      categoryIds.set(row.id, result.category.id);
    }
    counts.categories = shifted.categories.length;
  }

  const productIds = new Map();
  if (Array.isArray(shifted.products)) {
    for (const row of shifted.products) {
      const result = store.createProduct({ ...row, categoryId: categoryIds.get(row.categoryId) || row.categoryId || '' });
      if (!result.ok) throw new Error(`Product "${row.name}": ${result.error}`);
      productIds.set(row.id, result.product.id);
    }
    counts.products = shifted.products.length;
  }

  if (Array.isArray(shifted.posts)) {
    for (const row of shifted.posts) {
      const result = store.createPost(row, { name: row.authorName || '' });
      if (!result.ok) throw new Error(`Post "${row.title}": ${result.error}`);
    }
    counts.posts = shifted.posts.length;
  }

  if (Array.isArray(shifted.orders)) {
    for (const row of shifted.orders) {
      const result = store.createOrder({ ...row, productId: productIds.get(row.productId) || row.productId || '' });
      if (!result.ok) throw new Error(`Order "${row.number || row.customerEmail}": ${result.error}`);
    }
    counts.orders = shifted.orders.length;
  }

  const mapProduct = (value) => productIds.get(value) || value || '';
  if (Array.isArray(shifted.reviews)) {
    for (const row of shifted.reviews) shop.upsert('reviews', { ...row, productId: mapProduct(row.productId) });
    counts.reviews = shifted.reviews.length;
  }
  if (Array.isArray(shifted.customers)) {
    for (const row of shifted.customers) shop.upsert('customers', normalizeCustomerRow(row));
    counts.customers = shifted.customers.length;
  }
  if (Array.isArray(shifted.bookings)) {
    for (const row of shifted.bookings) shop.upsert('bookings', { ...row, productId: mapProduct(row.productId) });
    counts.bookings = shifted.bookings.length;
  }
  if (Array.isArray(shifted.subscriptions)) {
    for (const row of shifted.subscriptions) shop.upsert('subscriptions', row);
    counts.subscriptions = shifted.subscriptions.length;
  }
  if (Array.isArray(shifted.discounts)) {
    for (const row of shifted.discounts) shop.upsert('discounts', normalizeDiscount(row));
    counts.discounts = shifted.discounts.length;
  }
  if (Array.isArray(shifted.giftcards)) {
    for (const row of shifted.giftcards) shop.upsert('giftcards', row);
    counts.giftcards = shifted.giftcards.length;
  }
  if (shifted.contentTypes && typeof shifted.contentTypes === 'object') {
    const types = createContentTypesStore({ dataPath });
    for (const [key, enabled] of Object.entries(shifted.contentTypes)) types.setEnabled(key, Boolean(enabled));
    counts.contentTypes = Object.keys(shifted.contentTypes).length;
  }
  for (const key of NO_STORE) if (key in data) kept.push(key);

  const hub = buildHubConfig(preset);
  const devHub = path.join(dataPath, 'cms', 'dev-hub-config.json');
  mkdirSync(path.dirname(devHub), { recursive: true });
  writeFileSync(devHub, stableJson(hub));
  return {
    id,
    dataPath,
    hubConfigPath: preset.hubFile,
    devHubConfigPath: devHub,
    counts,
    kept,
    shifted: Boolean(shift),
    now: new Date(nowMs).toISOString(),
  };
}

/** Where preset.hubConfig.featureTree differs from the registry: entitled, tier, or a value. */
export function hubConfigProblems(preset) {
  const want = buildHubConfig(preset).featureTree;
  const got = preset.hubConfig?.featureTree;
  if (!got) return ['featureTree missing'];
  const problems = [];
  if (JSON.stringify(got.entitled) !== JSON.stringify(want.entitled)) problems.push('entitled differs');
  if (got.tier !== want.tier) problems.push('tier differs');
  const keys = new Set([...Object.keys(want.values || {}), ...Object.keys(got.values || {})]);
  for (const key of [...keys].sort()) {
    if (JSON.stringify(got.values?.[key]) !== JSON.stringify(want.values?.[key])) problems.push(`value ${key}`);
  }
  return problems;
}

/**
 * Rewrite every hub-config.json from the registry. With check, change nothing and report drift.
 * Line endings are not drift: a Windows checkout with core.autocrlf has the committed files with CRLF.
 */
export function refreshHubConfigs({ check = false, presetsDir = PRESETS_DIR } = {}) {
  assertNotProduction();
  const changed = [];
  for (const id of PRESET_IDS) {
    const preset = loadPreset(id, presetsDir);
    const next = stableJson(buildHubConfig(preset));
    const current = existsSync(preset.hubFile) ? readFileSync(preset.hubFile, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== next || hubConfigProblems(preset).length) {
      changed.push(id);
      if (!check) writeFileSync(preset.hubFile, next);
    }
  }
  return { ok: changed.length === 0, changed };
}

function printResult(result, json) {
  if (json) {
    console.log(JSON.stringify(result));
    return;
  }
  const counts = Object.entries(result.counts).map(([key, n]) => `${key} ${n}`).join(', ') || 'no stored sections';
  const kept = result.kept.length ? `; kept ${result.kept.join(', ')} (no store in this version)` : '';
  console.log(`${result.id}: ${counts}${kept}`);
  console.log(result.hubConfigPath);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  try {
    if (args.list === 'true') {
      for (const preset of listPresets()) console.log(`${preset.id}\t${preset.title}`);
      return;
    }
    if (args['refresh-hub-config'] === 'true') {
      const result = refreshHubConfigs({ check: args.check === 'true' });
      if (args.json === 'true') console.log(JSON.stringify(result));
      else if (args.check === 'true') console.log(result.ok ? 'hub configs match the registry.' : `hub config differs: ${result.changed.join(', ')}`);
      else if (result.changed.length) console.log(`rewrote ${result.changed.join(', ')}`);
      else console.log('hub configs rewritten.');
      if (args.check === 'true' && !result.ok) process.exitCode = 1;
      return;
    }
    if (!args.preset || args.preset === 'true') throw new Error('Pass --preset <id>, --list, or --refresh-hub-config.');
    const result = await seedPreset({
      id: args.preset,
      dataPath: args.data && args.data !== 'true' ? path.resolve(args.data) : '',
      now: args.now && args.now !== 'true' ? args.now : undefined,
      shift: args['no-shift'] !== 'true',
      force: args.force === 'true',
    });
    printResult(result, args.json === 'true');
  }
  catch (error) {
    console.error(error?.message || error);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
