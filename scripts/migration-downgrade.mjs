#!/usr/bin/env node
/**
 * Prove a 2.4.0 data directory still reads the same on an older server.
 *
 *   node scripts/migration-downgrade.mjs --ref v2.3.1 --ref v2.2.2 [--keep]
 *
 * Builds an invented shop, runs every server/migrations/2.4.0-*.js migration on a copy,
 * and compares the public payloads and the admin order list. See docs/rollback.md.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, cpSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import express from 'express';
import { MIGRATIONS, runMigrations } from '../server/migrations.js';
import { webOrder, seedOrders } from '../test/_orders-helpers.js';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(repoRoot, 'server', 'migrations');

/** Keys the 2.4.0 dark-defaults migration pins off, plus the clientRev step that write causes. */
export const DOWNGRADE_ALLOW = Object.freeze({
  keys: Object.freeze([
    'changeRequests',
    'site.consent',
    'site.legalPages',
    'email.automations.backInStock',
    'seo.productFeed',
  ]),
  clientRev: Object.freeze({ from: 1, to: 2 }),
});

const CONFIG_ENDPOINT = '/api/cms/config';
const VOLATILE_KEY = /(At|Hash)$|^hash$|^packageBuild$|^build$|^etag$|^nonce$|^timestamp$/;
const QUIET = { log() {}, warn() {}, error() {}, info() {} };
const FIXTURE_NOW = Date.parse('2026-12-01T12:00:00.000Z');
const ENDPOINTS = ['/products', '/categories', '/posts', '/config', '/features/public', '/orders'];
const PUBLIC_ENDPOINTS = new Set(['/posts', '/config', '/features/public']);
// An older ref may not have these at all: a 404 on both sides skips them. Any other endpoint must answer 2xx on both sides.
const OPTIONAL_ENDPOINTS = new Set(['/categories', '/features/public']);

/** File names of every 2.4.0 migration in a directory, in list order. */
export function listReleaseMigrations(dir) {
  return readdirSync(dir).filter((name) => /^2\.4\.0-.*\.js$/.test(name)).sort();
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripVolatile(value) {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (!isObject(value)) return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (VOLATILE_KEY.test(key)) continue;
    out[key] = stripVolatile(item);
  }
  return out;
}

function same(a, b) {
  return Object.is(a, b) || (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b));
}

/**
 * Compare two endpoint maps. `allow.keys` may drop out of an `effective` list (they read as off)
 * and `allow.clientRev` may move from its `from` value to `to`. Anything else is a difference.
 * Time and hash fields on the config endpoint are ignored.
 * @param {Record<string, unknown>} before
 * @param {Record<string, unknown>} after
 * @param {{keys: readonly string[], clientRev: {from: number, to: number}}} [allow]
 * @returns {{endpoints: number, differences: object[], expected: object[]}}
 */
export function compareDowngrade(before, after, allow = DOWNGRADE_ALLOW) {
  const names = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])].sort();
  const differences = [];
  const expected = [];
  const allowKeys = new Set(allow?.keys || []);
  const rev = allow?.clientRev || { from: 1, to: 2 };
  for (const endpoint of names) {
    let left = before?.[endpoint];
    let right = after?.[endpoint];
    if (endpoint === CONFIG_ENDPOINT) {
      left = stripVolatile(left);
      right = stripVolatile(right);
    }
    walk(endpoint, '', left, right, differences, expected, allowKeys, rev);
  }
  return { endpoints: names.length, differences, expected };
}

function walk(endpoint, pathName, left, right, differences, expected, allowKeys, rev) {
  const key = pathName.split('.').pop();
  if (key === 'clientRev') {
    if (same(left, right)) return;
    if (left === rev.from && right === rev.to) {
      expected.push({ endpoint, path: pathName, before: left, after: right });
      return;
    }
    differences.push({ endpoint, path: pathName, before: left, after: right });
    return;
  }
  if (key === 'effective') {
    const listed = effectiveChange(left, right, allowKeys);
    if (listed.ok) {
      if (listed.off.length) expected.push({ endpoint, path: pathName, before: listed.off, after: 'off' });
      return;
    }
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    const nested = [...left, ...right].some((item) => isObject(item) || Array.isArray(item));
    if (nested && left.length === right.length) {
      left.forEach((item, index) => walk(endpoint, `${pathName}[${index}]`, item, right[index], differences, expected, allowKeys, rev));
      return;
    }
    if (left.length === right.length && left.every((item, index) => same(item, right[index]))) return;
    differences.push({ endpoint, path: pathName, before: left, after: right });
    return;
  }
  if (isObject(left) && isObject(right)) {
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    for (const child of keys) {
      walk(endpoint, pathName ? `${pathName}.${child}` : child, left[child], right[child], differences, expected, allowKeys, rev);
    }
    return;
  }
  if (!same(left, right)) differences.push({ endpoint, path: pathName, before: left, after: right });
}

/** An effective list whose only change is allow-listed keys turning off. */
function effectiveChange(left, right, allowKeys) {
  if (Array.isArray(left) && Array.isArray(right) && left.every((item) => typeof item === 'string') && right.every((item) => typeof item === 'string')) {
    const after = new Set(right);
    const before = new Set(left);
    const removed = left.filter((item) => !after.has(item));
    const added = right.filter((item) => !before.has(item));
    const off = removed.filter((item) => allowKeys.has(item));
    return { ok: added.length === 0 && off.length === removed.length, off };
  }
  if (isObject(left) && isObject(right)) {
    const off = [];
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const name of keys) {
      if (same(left[name], right[name])) continue;
      if (allowKeys.has(name) && right[name] === false && left[name] !== false) {
        off.push(name);
        continue;
      }
      return { ok: false, off: [] };
    }
    return { ok: true, off };
  }
  return { ok: false, off: [] };
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2));
}

/**
 * Invented shop: 12 products, 3 categories, 6 posts, 8 orders, 2 reviews, no owner feature toggles.
 * Then the migrations at or below 2.3.1, so the directory is what that version leaves behind.
 */
export function buildDowngradeFixture(dir) {
  const cms = path.join(dir, 'cms');
  mkdirSync(path.join(cms, 'shop'), { recursive: true });
  const at = '2026-04-01T10:00:00.000Z';
  const categories = [
    { id: 'cat-timber', name: 'Timber', sortOrder: 0, createdAt: at, updatedAt: at },
    { id: 'cat-lamps', name: 'Lamps', sortOrder: 1, createdAt: at, updatedAt: at },
    { id: 'cat-linens', name: 'Linens', sortOrder: 2, createdAt: at, updatedAt: at },
  ];
  const names = {
    'cat-timber': ['Oak stool', 'Oak bench', 'Pine shelf', 'Birch tray'],
    'cat-lamps': ['Desk lamp', 'Wall lamp', 'Floor lamp', 'Reading lamp'],
    'cat-linens': ['Table cloth', 'Napkin set', 'Cushion cover', 'Wool throw'],
  };
  const products = [];
  let n = 0;
  for (const category of categories) {
    for (const name of names[category.id]) {
      n += 1;
      const id = `p${String(n).padStart(2, '0')}`;
      products.push({
        id,
        name,
        price: String(40 + n * 15),
        productType: 'normal',
        categoryId: category.id,
        stockQty: 4 + n,
        soldOut: false,
        status: 'active',
        createdAt: at,
        updatedAt: at,
      });
    }
  }
  writeJson(path.join(cms, 'categories.json'), categories);
  writeJson(path.join(cms, 'products.json'), products);
  const posts = [];
  for (let i = 1; i <= 6; i += 1) {
    const stamp = `2026-04-0${i}T09:00:00.000Z`;
    posts.push({
      id: `post-${i}`,
      title: `Note ${i} from the workshop`,
      slug: `workshop-note-${i}`,
      status: 'published',
      publishedAt: stamp,
      authorName: 'Nia Holt',
      excerpt: `A short note about piece ${i}.`,
      featuredImage: '',
      blocks: [{ id: `b${i}`, type: 'text', text: `Wipe the timber, then leave piece ${i} to dry.` }],
      categories: [i % 2 === 0 ? 'care' : 'workshop'],
      tags: ['oak', i % 2 === 0 ? 'oil' : 'cloth'],
      createdAt: stamp,
      updatedAt: stamp,
    });
  }
  writeJson(path.join(cms, 'posts.json'), posts);
  seedOrders(dir, Array.from({ length: 8 }, (_, index) => {
    const i = index + 1;
    const stamp = `2026-05-0${i}T11:00:00.000Z`;
    return webOrder(i, {
      id: `ord-${i}`,
      customerName: `Buyer ${i}`,
      customerEmail: `buyer${i}@example.invalid`,
      purchasedAt: stamp,
      createdAt: stamp,
      updatedAt: stamp,
      productId: `p${String(i).padStart(2, '0')}`,
      productName: products[i - 1].name,
    });
  }));
  writeJson(path.join(cms, 'shop', 'reviews.json'), [
    { id: 'rv-1', productId: 'p01', rating: 5, name: 'Buyer 1', email: 'buyer1@example.invalid', text: 'The stool is steady.', status: 'approved', createdAt: '2026-05-02T12:00:00.000Z' },
    { id: 'rv-2', productId: 'p05', rating: 4, name: 'Buyer 2', email: 'buyer2@example.invalid', text: 'The lamp is bright.', status: 'approved', createdAt: '2026-05-03T12:00:00.000Z' },
  ]);
  writeJson(path.join(cms, 'dev-hub-config.json'), {
    name: 'Northline Supply',
    domain: 'northline.example',
    websitePlan: 'tier-3-ecommerce',
    ecommerceCatalogType: 'normal',
    features: { users: true, ecommerce: true, blog: true, emailMarketing: true, analytics: true, general: true },
  });
  const prepared = runMigrations({ dataPath: dir, version: '2.3.1', migrations: MIGRATIONS, now: FIXTURE_NOW, log: QUIET });
  if (prepared.status === 'failed') throw new Error(`Preparing the shop failed on ${prepared.failed}`);
  return dir;
}

/** Load every 2.4.0 migration module from a directory. */
export async function loadReleaseMigrations(dir) {
  const loaded = [];
  for (const name of listReleaseMigrations(dir)) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    if (!mod.migration?.run) throw new Error(`${name} has no migration`);
    loaded.push(mod.migration);
  }
  return loaded;
}

export function runReleaseMigrations(dir, migrations) {
  const result = runMigrations({ dataPath: dir, version: '2.4.0', migrations, now: FIXTURE_NOW + 86_400_000, log: QUIET });
  if (result.status === 'failed') throw new Error(`Migration ${result.failed} failed`);
  // Comparing against a copy that was not (fully) migrated would prove nothing: every found migration must have run.
  if (result.status !== 'ok') throw new Error(`The 2.4.0 migrations did not run (status ${result.status})`);
  const ran = new Set(result.ran || []);
  const missing = migrations.map((m) => m.id).filter((id) => !ran.has(id));
  if (missing.length) throw new Error(`These 2.4.0 migrations did not run: ${missing.join(', ')}`);
  return result;
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function fixtureAdmin() {
  const mod = await import('../test/_admin.js');
  return { username: mod.TEST_ADMIN_USERNAME, password: mod.TEST_ADMIN_PASSWORD };
}

async function login(base, admin) {
  for (let i = 0; i < 20; i += 1) {
    const res = await fetch(`${base}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(admin),
    });
    if (res.ok) return { Authorization: `Bearer ${(await res.json()).token}` };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('login failed');
}

async function getJson(url, headers) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* HTML or empty */
  }
  return { status: res.status, body };
}

/** Start one server on dataPath. `root` is the tree whose server/routes.js answers. */
export async function readSite(dataPath, { root = repoRoot } = {}) {
  const admin = await fixtureAdmin();
  const routesUrl = pathToFileURL(path.join(root, 'server', 'routes.js')).href;
  const { default: createCmsRoutes } = await import(routesUrl);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const router = createCmsRoutes({
    dataPath,
    hubUrl: '',
    siteKey: 'northline-supply',
    adminSecret: 'northline-fixture-secret',
    hubEnroll: false,
    localMode: true,
    bootDelayMs: 24 * 60 * 60 * 1000,
  });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    const auth = await login(base, admin);
    const out = {};
    for (const endpoint of ENDPOINTS) {
      const headers = PUBLIC_ENDPOINTS.has(endpoint) ? {} : auth;
      out[`/api/cms${endpoint}`] = await getJson(`${base}${endpoint}`, headers);
    }
    return out;
  } finally {
    try {
      router.cms?.scheduler?.stop?.();
    } catch {
      /* an older server has no scheduler */
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Keep endpoints the server actually has. A status that is not shared is a difference. */
export function pairReads(beforeReads, afterReads) {
  const before = {};
  const after = {};
  const problems = [];
  const names = [...new Set([...Object.keys(beforeReads), ...Object.keys(afterReads)])].sort();
  for (const name of names) {
    const left = beforeReads[name];
    const right = afterReads[name];
    const absent = (read) => !read || read.status === 404;
    const optional = [...OPTIONAL_ENDPOINTS].some((endpoint) => name === endpoint || name.endsWith(`/cms${endpoint}`));
    if (optional && absent(left) && absent(right)) continue;
    const leftOk = Boolean(left) && left.status >= 200 && left.status < 300;
    const rightOk = Boolean(right) && right.status >= 200 && right.status < 300;
    if (!leftOk || !rightOk || left.status !== right.status) {
      problems.push({ endpoint: name, path: 'status', before: left?.status ?? null, after: right?.status ?? null });
      continue;
    }
    before[name] = left.body;
    after[name] = right.body;
  }
  return { before, after, problems };
}

function archiveRef(ref, dest) {
  mkdirSync(dest, { recursive: true });
  return new Promise((resolve, reject) => {
    const git = spawn('git', ['archive', ref], { cwd: repoRoot });
    const tar = spawn('tar', ['-x', '-C', dest]);
    git.stdout.pipe(tar.stdin);
    let err = '';
    git.stderr.on('data', (chunk) => { err += chunk; });
    tar.stderr.on('data', (chunk) => { err += chunk; });
    let gitCode = null;
    let tarCode = null;
    const done = () => {
      if (gitCode === null || tarCode === null) return;
      if (gitCode === 0 && tarCode === 0) resolve();
      else reject(new Error(`extract ${ref} failed: ${err.trim()}`));
    };
    git.on('error', reject);
    tar.on('error', reject);
    git.on('close', (code) => { gitCode = code; if (code !== 0) tar.stdin.end(); done(); });
    tar.on('close', (code) => { tarCode = code; done(); });
  });
}

function printExpected(ref, item, log = console.log) {
  if (String(item.path).endsWith('clientRev')) {
    log(`expected ${ref} ${item.endpoint} ${item.path} ${item.before} -> ${item.after}`);
    return;
  }
  const keys = Array.isArray(item.before) ? item.before.join(', ') : JSON.stringify(item.before);
  log(`expected ${ref} ${item.endpoint} ${item.path} off: ${keys}`);
}

function parseArgs(argv) {
  const refs = [];
  let keep = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--ref') refs.push(argv[i + 1]);
    else if (argv[i] === '--keep') keep = true;
  }
  return { refs: refs.filter(Boolean), keep };
}

/** Run the proof. Returns the process exit code. */
export async function main(argv = process.argv.slice(2), log = console.log) {
  const { refs, keep } = parseArgs(argv);
  if (!refs.length) {
    log('Usage: node scripts/migration-downgrade.mjs --ref <git-ref> [--ref <git-ref> ...] [--keep]');
    return 2;
  }
  const work = mkdtempSync(path.join(tmpdir(), 'cms-downgrade-'));
  let failed = false;
  try {
    const base = path.join(work, 'base');
    buildDowngradeFixture(base);
    const migrated = path.join(work, 'migrated');
    cpSync(base, migrated, { recursive: true });
    const migrations = await loadReleaseMigrations(migrationsDir);
    if (!migrations.length) throw new Error('No 2.4.0 migrations found');
    runReleaseMigrations(migrated, migrations);
    for (const ref of refs) {
      const tree = path.join(work, 'src', ref.replace(/[^A-Za-z0-9._-]/g, '_'));
      try {
        await archiveRef(ref, tree);
        const modules = path.join(tree, 'node_modules');
        if (!existsSync(modules)) symlinkSync(path.join(repoRoot, 'node_modules'), modules, 'dir');
        const beforeDir = path.join(work, `${ref.replace(/[^A-Za-z0-9._-]/g, '_')}-before`);
        const afterDir = path.join(work, `${ref.replace(/[^A-Za-z0-9._-]/g, '_')}-after`);
        cpSync(base, beforeDir, { recursive: true });
        cpSync(migrated, afterDir, { recursive: true });
        const beforeReads = await readSite(beforeDir, { root: tree });
        const afterReads = await readSite(afterDir, { root: tree });
        const paired = pairReads(beforeReads, afterReads);
        const compared = compareDowngrade(paired.before, paired.after, DOWNGRADE_ALLOW);
        const differences = [...paired.problems, ...compared.differences];
        const n = compared.endpoints + paired.problems.length;
        log(`${ref}: endpoints compared ${n}, differences ${differences.length}`);
        for (const item of compared.expected) printExpected(ref, item, log);
        for (const item of differences) log(`difference ${ref} ${item.endpoint} ${item.path}${item.path === 'status' ? ` ${item.before} -> ${item.after}` : ''}`);
        if (n === 0 || differences.length > 0) failed = true;
      } catch (error) {
        failed = true;
        const missing = error?.code === 'ERR_MODULE_NOT_FOUND' ? ` missing dependency ${error.message}` : '';
        log(`${ref}: endpoints compared 0, differences 1`);
        log(`${ref} failed:${missing || ''} ${error?.message || error}`);
      }
    }
  } finally {
    if (keep) log(`kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().then((code) => process.exit(code)).catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  });
}
