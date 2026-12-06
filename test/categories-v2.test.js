/** Categories gain a parent and a handle, collections filter the catalog, and a large page stays fast. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { normalizeCategory, publicCategory, queryCatalog } from '../server/catalog.js';
import { categoryTreeError } from '../server/categories.js';
import { evaluateCollection } from '../server/collections.js';
import { migration } from '../server/migrations/2.4.0-categories.js';
import { MIGRATIONS } from '../server/migrations.js';
import { ROUTE_FEATURES } from '../server/feature-routes.js';
import { createStore } from '../server/store.js';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

const CATEGORIES = [
  { id: 'cat-hats', name: 'Hats', sortOrder: 2, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', note: 'kept' },
  { id: 'cat-caps', name: 'Caps', sortOrder: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', handle: 'caps', parentId: null },
  { id: 'cat-hats-b', name: 'Hats', sortOrder: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
];
const PRODUCTS = [
  { id: 'p-beanie', name: 'Beanie', price: 12, categoryId: 'cat-hats', categoryIds: ['cat-hats', 'cat-caps'] },
  { id: 'p-cap', name: 'Cap', price: 8, categoryId: 'cat-caps' },
];

function site() {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-cat-v2-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'categories.json'), JSON.stringify(CATEGORIES));
  writeFileSync(path.join(root, 'cms', 'products.json'), JSON.stringify(PRODUCTS));
  return root;
}

function ctxFor(root, writes) {
  return {
    readJson(rel, fallback) {
      try {
        return JSON.parse(readFileSync(path.join(root, 'cms', rel), 'utf8'));
      }
      catch {
        return fallback;
      }
    },
    writeJson(rel, value) {
      writes.count += 1;
      writeFileSync(path.join(root, 'cms', rel), JSON.stringify(value));
    },
  };
}

/** Public category shape from before parentId and handle existed. */
function legacyPublicCategory(row) {
  return {
    id: String(row?.id || ''),
    name: String(row?.name || ''),
    sortOrder: Number.isFinite(Number(row?.sortOrder)) ? Number(row.sortOrder) : 0,
  };
}

function removedKeys(before, after) {
  const problems = [];
  const byId = new Map(after.filter((row) => row && row.id).map((row) => [String(row.id), row]));
  for (const row of before) {
    if (!row || !row.id)
      continue;
    const next = byId.get(String(row.id));
    for (const key of Object.keys(row)) {
      if (!next || !Object.prototype.hasOwnProperty.call(next, key))
        problems.push(`${row.id}.${key}`);
    }
  }
  return problems;
}

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  return { Authorization: `Bearer ${(await res.json()).token}`, 'Content-Type': 'application/json' };
}

test('the category migration adds parentId and a unique handle, keeps categoryId, and a second run does not write', () => {
  const registered = MIGRATIONS.find((row) => row.id === '2.4.0-categories-v2');
  assert.equal(registered.train, '2.4.0');
  assert.equal(registered, migration);
  const root = site();
  const productsBefore = readFileSync(path.join(root, 'cms', 'products.json'), 'utf8');
  const writes = { count: 0 };
  try {
    const first = migration.run(ctxFor(root, writes));
    assert.equal(first.changed, 2, 'the row that already had both fields is left alone');
    assert.equal(writes.count, 1);
    const stored = JSON.parse(readFileSync(path.join(root, 'cms', 'categories.json'), 'utf8'));
    assert.deepEqual(stored.map((row) => row.parentId), [null, null, null]);
    assert.deepEqual(stored.map((row) => row.handle), ['hats', 'caps', 'hats-2']);
    assert.equal(stored[0].note, 'kept');
    assert.equal(stored[0].name, 'Hats');
    assert.equal(new Set(stored.map((row) => row.handle)).size, stored.length);
    const productsAfter = readFileSync(path.join(root, 'cms', 'products.json'), 'utf8');
    assert.equal(productsAfter, productsBefore);
    const products = JSON.parse(productsAfter);
    assert.deepEqual(products.map((row) => row.categoryId), ['cat-hats', 'cat-caps']);
    assert.deepEqual(products[0].categoryIds, ['cat-hats', 'cat-caps']);
    writes.count = 0;
    const second = migration.run(ctxFor(root, writes));
    assert.deepEqual(second, { changed: 0 });
    assert.equal(writes.count, 0);
    const empty = mkdtempSync(path.join(tmpdir(), 'cms-cat-empty-'));
    mkdirSync(path.join(empty, 'cms'), { recursive: true });
    const none = { count: 0 };
    assert.deepEqual(migration.run(ctxFor(empty, none)), { changed: 0 });
    assert.equal(none.count, 0);
    rmSync(empty, { recursive: true, force: true });
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('migrated categories read by the pre-change public shape stay the same, and a renamed field is detected once', () => {
  const root = site();
  try {
    const before = JSON.parse(readFileSync(path.join(root, 'cms', 'categories.json'), 'utf8'));
    const products = JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'));
    migration.run(ctxFor(root, { count: 0 }));
    const after = JSON.parse(readFileSync(path.join(root, 'cms', 'categories.json'), 'utf8'));
    assert.deepEqual(after.map(legacyPublicCategory), before.map(legacyPublicCategory));
    assert.deepEqual(products.map((row) => row.categoryId), JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8')).map((row) => row.categoryId));
    assert.deepEqual(removedKeys(before, after), []);
    const planted = after.map((row, index) => {
      if (index !== 0)
        return row;
      const copy = { ...row, title: row.name };
      delete copy.name;
      return copy;
    });
    assert.deepEqual(removedKeys(before, planted), ['cat-hats.name']);
    assert.notDeepEqual(planted.map(legacyPublicCategory), before.map(legacyPublicCategory));
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a category without the new fields normalizes, and the public payload grows only when those fields exist', () => {
  const row = normalizeCategory({ id: 'cat-hats', name: 'Hats', sortOrder: 2 });
  assert.equal(row.parentId, null);
  assert.equal(row.handle, 'hats');
  assert.deepEqual(publicCategory({ id: 'cat-hats', name: 'Hats', sortOrder: 2 }), { id: 'cat-hats', name: 'Hats', sortOrder: 2 });
  assert.deepEqual(publicCategory(row), { id: 'cat-hats', name: 'Hats', sortOrder: 2, parentId: null, handle: 'hats' });
});

test('tree rules reject a missing parent, a cycle and a fourth level', () => {
  const { dir, store } = tempStore();
  try {
    const a = store.createCategory({ name: 'Outer' }).category;
    const b = store.createCategory({ name: 'Wool', parentId: a.id }).category;
    const c = store.createCategory({ name: 'Beanies', parentId: b.id }).category;
    assert.equal(c.parentId, b.id);
    assert.equal(categoryTreeError(store.getAllCategories()), null);
    const deep = store.createCategory({ name: 'Bobble', parentId: c.id });
    assert.equal(deep.ok, false);
    assert.equal(deep.status, 422);
    assert.match(deep.error, /3 levels/);
    const cycle = store.updateCategory(a.id, { parentId: c.id });
    assert.equal(cycle.ok, false);
    assert.equal(cycle.status, 422);
    assert.match(cycle.error, /ancestor/);
    const missing = store.updateCategory(c.id, { parentId: 'missing' });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 422);
    assert.match(missing.error, /does not exist/);
    const self = store.updateCategory(b.id, { parentId: b.id });
    assert.equal(self.ok, false);
    assert.match(self.error, /ancestor/);
    assert.equal(store.getCategoryById(a.id).parentId, null, 'a rejected update is not stored');
    const clash = store.createCategory({ name: 'Hats!' });
    const again = store.createCategory({ name: 'Hats' });
    assert.equal(clash.category.handle, 'hats');
    assert.equal(again.category.handle, 'hats-2');
  }
  finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('delete answers 409 until moveTo, then moves products and children', async () => {
  const root = tempDir();
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'cat-v2' });
  try {
    const headers = await login(cms.base);
    const post = (path, body) => fetch(`${cms.base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const parent = await (await post('/categories', { name: 'Outer' })).json();
    const child = await (await post('/categories', { name: 'Wool', parentId: parent.id })).json();
    const nested = await (await post('/categories', { name: 'Beanies', parentId: child.id })).json();
    const other = await (await post('/categories', { name: 'Linen' })).json();
    const product = await (await post('/products', { name: 'Beanie', price: 12, categoryId: child.id })).json();
    const blocked = await fetch(`${cms.base}/categories/${child.id}`, { method: 'DELETE', headers, body: '{}' });
    assert.equal(blocked.status, 409);
    assert.match((await blocked.json()).message, /moveTo/);
    const still = await (await fetch(`${cms.base}/products`, { headers })).json();
    assert.equal(still.find((row) => row.id === product.id).categoryId, child.id);
    const bad = await fetch(`${cms.base}/categories/${child.id}?moveTo=missing`, { method: 'DELETE', headers, body: '{}' });
    assert.equal(bad.status, 422);
    const cycle = await fetch(`${cms.base}/categories/${parent.id}`, { method: 'DELETE', headers, body: JSON.stringify({ moveTo: nested.id }) });
    assert.equal(cycle.status, 422, 'moving a parent under its own descendant is refused');
    const moved = await fetch(`${cms.base}/categories/${child.id}`, { method: 'DELETE', headers, body: JSON.stringify({ moveTo: other.id }) });
    assert.equal(moved.status, 200);
    const after = await (await fetch(`${cms.base}/categories`, { headers })).json();
    assert.equal(after.find((row) => row.id === child.id), undefined);
    assert.equal(after.find((row) => row.id === nested.id).parentId, other.id, 'the child category is re-parented');
    const saved = (await (await fetch(`${cms.base}/products`, { headers })).json()).find((row) => row.id === product.id);
    assert.equal(saved.categoryId, other.id);
    assert.deepEqual(saved.categoryIds, [other.id]);
    const empty = await fetch(`${cms.base}/categories/${parent.id}`, { method: 'DELETE', headers, body: '{}' });
    assert.equal(empty.status, 200, 'a category with nothing in it still deletes');
  }
  finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('collections reject a nonsense operator, empty rules match nothing, and the catalog resolves a handle', async () => {
  const root = tempDir();
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'col-v2' });
  try {
    const headers = await login(cms.base);
    const post = (path, body) => fetch(`${cms.base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const bad = await post('/collections', { title: 'Nope', kind: 'smart', rules: { match: 'all', conditions: [{ field: 'price', op: 'like', value: 1 }] } });
    assert.equal(bad.status, 422);
    assert.equal((await bad.json()).code, 'invalid_rule');
    const unknown = await post('/collections', { title: 'Nope', kind: 'smart', rules: { match: 'any', conditions: [{ field: 'colour', op: 'eq', value: 'red' }] } });
    assert.equal(unknown.status, 422);
    assert.equal((await unknown.json()).code, 'invalid_rule');
    const active = await (await post('/products', { name: 'Wool coat', price: 40, tags: ['wool'], status: 'active' })).json();
    const draft = await (await post('/products', { name: 'Hidden coat', price: 10, tags: ['wool'], status: 'draft' })).json();
    const other = await (await post('/products', { name: 'Linen shirt', price: 30, tags: ['linen'], status: 'active' })).json();
    const empty = await (await post('/collections', { title: 'Empty', kind: 'smart', rules: { match: 'all', conditions: [] } })).json();
    assert.deepEqual(evaluateCollection(empty, [active, draft, other]), []);
    const smart = await (await post('/collections', { title: 'Wool', kind: 'smart', rules: { match: 'all', conditions: [{ field: 'tag', op: 'eq', value: 'wool' }, { field: 'price', op: 'gte', value: 20 }] } })).json();
    assert.deepEqual(evaluateCollection(smart, [active, draft, other]).map((row) => row.id), [active.id]);
    const manual = await (await post('/collections', { title: 'Picked', kind: 'manual', productIds: [other.id] })).json();
    await fetch(`${cms.base}/products/${active.id}`, { method: 'PUT', headers, body: JSON.stringify({ collectionIds: [manual.id] }) });
    const listed = await (await fetch(`${cms.base}/collections`)).json();
    assert.ok(listed.collections.some((row) => row.handle === manual.handle));
    const one = await (await fetch(`${cms.base}/collections/${manual.handle}`)).json();
    assert.deepEqual(one.products.map((row) => row.id).sort(), [active.id, other.id].sort());
    const byHandle = await (await fetch(`${cms.base}/catalog?collection=${smart.handle}`)).json();
    assert.deepEqual(byHandle.products.map((row) => row.id), [active.id]);
    const byId = await (await fetch(`${cms.base}/catalog?collection=${smart.id}`)).json();
    assert.deepEqual(byId.products.map((row) => row.id), [active.id]);
    const legacy = await (await fetch(`${cms.base}/catalog?collection=${manual.id}`)).json();
    assert.ok(legacy.products.some((row) => row.id === active.id));
    assert.ok(legacy.products.some((row) => row.id === other.id));
  }
  finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a page over 1,000 products stays under 150 ms', () => {
  const products = Array.from({ length: 1100 }, (_, i) => ({
    id: `p${i}`,
    name: `Item ${i}`,
    status: 'active',
    price: i,
    stockQty: i % 5,
    sortOrder: i,
    categoryId: `c${i % 15}`,
    categoryIds: [`c${i % 15}`],
    collectionIds: i % 2 ? ['col-manual'] : [],
    tags: i % 2 ? ['wool'] : ['linen'],
    description: '',
    subtitle: '',
    sku: '',
    brand: '',
    handle: `item-${i}`,
    kind: 'physical',
    availability: 'in_stock',
    createdAt: '2026-01-01T00:00:00.000Z',
  }));
  const categories = Array.from({ length: 15 }, (_, i) => ({ id: `c${i}`, name: `Group ${i}`, sortOrder: i, handle: `group-${i}`, parentId: null }));
  const smart = { id: 'col-smart', handle: 'wool-under', kind: 'smart', productIds: [], rules: { match: 'all', conditions: [{ field: 'tag', op: 'eq', value: 'wool' }, { field: 'price', op: 'lt', value: 500 }] } };
  evaluateCollection(smart, products);
  queryCatalog(products, categories, { category: 'c0', page: '1', limit: '24', q: 'item' });
  const started = performance.now();
  const members = evaluateCollection(smart, products);
  const page = queryCatalog(products, categories, { category: 'c0', page: '1', limit: '24', q: 'item' });
  const elapsed = performance.now() - started;
  assert.equal(members.length, 250);
  assert.equal(page.limit, 24);
  assert.ok(page.items.length > 0);
  assert.ok(page.total > 24, 'the list is larger than one page');
  assert.ok(elapsed < 150, `query took ${elapsed.toFixed(1)} ms`);
});

test('collection and custom field routes have a shop feature row', () => {
  for (const route of [
    'GET /collections',
    'POST /collections',
    'PUT /collections/:id',
    'DELETE /collections/:id',
    'GET /collections/:handle',
    'GET /custom-fields',
    'PUT /custom-fields',
  ]) assert.equal(ROUTE_FEATURES[route], 'shop', route);
});

function tempDir() {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-cat-http-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  return root;
}

function tempStore() {
  const dir = tempDir();
  return { dir, store: createStore(dir) };
}
