/** Regression tests for the catalog data review: required custom fields, rule field names, public collection list. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStore } from '../server/store.js';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'cat-fix-'));
}

test('a required custom field added later does not block stock or status saves', () => {
  const root = tempDir();
  try {
    const store = createStore(root);
    const made = store.createProduct({ name: 'A', price: 10, status: 'active' });
    assert.equal(made.ok, true);
    assert.equal(store.saveCustomFields([{ key: 'material', label: 'Material', type: 'text', required: true, public: true }]).ok, true);
    const stock = store.updateProduct(made.product.id, { stockQty: 3 });
    assert.equal(stock.ok, true);
    assert.equal(stock.product.stockQty, 3);
    assert.equal(store.updateProduct(made.product.id, { status: 'draft' }).ok, true);
    const bad = store.updateProduct(made.product.id, { custom: {} });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 422);
    assert.equal(store.updateProduct(made.product.id, { custom: { material: 'Wool' } }).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rule fields named like object members are rejected with 422, not thrown', () => {
  const root = tempDir();
  try {
    const store = createStore(root);
    for (const field of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const result = store.createCollection({ title: 'E', kind: 'smart', rules: { match: 'all', conditions: [{ field, op: 'eq', value: 1 }] } });
      assert.equal(result.ok, false, field);
      assert.equal(result.status, 422, field);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('null rules and a non-list productIds are refused', () => {
  const root = tempDir();
  try {
    const store = createStore(root);
    const smart = store.createCollection({ title: 'M3', kind: 'smart', rules: null });
    assert.equal(smart.ok, false);
    assert.equal(smart.status, 422);
    const manual = store.createCollection({ title: 'Picked', kind: 'manual' });
    assert.equal(manual.ok, true);
    const bad = store.updateCollection(manual.collection.id, { productIds: 'abc' });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 422);
    assert.equal(store.createCollection({ title: 'X', productIds: 'abc' }).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the public collection list hides product ids and rules; the admin list keeps them', async () => {
  const root = tempDir();
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'col-fix' });
  try {
    const login = await fetch(`${cms.base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }) });
    const headers = { Authorization: `Bearer ${(await login.json()).token}`, 'Content-Type': 'application/json' };
    const made = await fetch(`${cms.base}/collections`, { method: 'POST', headers, body: JSON.stringify({ title: 'Hidden', kind: 'manual', productIds: ['draft-id-77'] }) });
    assert.equal(made.status, 201);
    const pub = await (await fetch(`${cms.base}/collections`)).json();
    assert.equal(pub.collections.length, 1);
    assert.equal(JSON.stringify(pub).includes('draft-id-77'), false);
    assert.equal('rules' in pub.collections[0], false);
    const anon = await fetch(`${cms.base}/collections/admin/list`);
    assert.ok(anon.status === 401 || anon.status === 403);
    const admin = await (await fetch(`${cms.base}/collections/admin/list`, { headers })).json();
    assert.deepEqual(admin.collections[0].productIds, ['draft-id-77']);
  } finally {
    await cms.close?.();
    rmSync(root, { recursive: true, force: true });
  }
});
