// Paged admin product list: filters, stable pages, stock buckets and the admin route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { listAdminProducts } from '../server/admin-products-list.js';
import { createStore } from '../server/store.js';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

const LOW = { lowStockAt: 3 };

function product(over = {}) {
  return {
    id: 'p',
    handle: 'p',
    name: 'Item',
    subtitle: '',
    sku: '',
    brand: '',
    status: 'active',
    productType: 'normal',
    price: 10,
    comparePrice: '',
    contactInsteadOfPrice: false,
    imageUrl: '',
    categoryId: '',
    categoryIds: [],
    collectionIds: [],
    tags: [],
    availability: 'in_stock',
    stockQty: null,
    soldOut: false,
    variants: [],
    lowStockAt: '',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    description: '<p>secret description</p>',
    ...over,
  };
}

function list(products, categories, query, options = LOW) {
  return listAdminProducts(products, categories, query, options);
}

const SLIM_KEYS = [
  'id', 'handle', 'name', 'sku', 'status', 'productType', 'availability', 'imageUrl', 'price', 'comparePrice',
  'contactInsteadOfPrice', 'categoryIds', 'stockTotal', 'lowStock', 'variantCount', 'updatedAt',
];

function idsOf(result) {
  return result.items.map((item) => item.id);
}

function median(run, times = 20) {
  const samples = [];
  for (let i = 0; i < times; i += 1) {
    const start = performance.now();
    run();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

test('pages of 25 cover 1,000 products once for every sort, with id as the tie break', () => {
  const products = [];
  for (let i = 0; i < 1000; i += 1) {
    const id = `p${String(i).padStart(4, '0')}`;
    products.push(product({
      id,
      handle: `h-${id}`,
      name: `Name ${i % 17}`,
      price: (i * 3) % 50,
      stockQty: i % 11 === 0 ? null : i % 9,
      updatedAt: new Date(Date.UTC(2026, 0, 1) + (i % 40) * 86400000).toISOString(),
      createdAt: new Date(Date.UTC(2025, 0, 1) + (i % 60) * 86400000).toISOString(),
      sku: `SKU-${i}`,
    }));
  }
  for (const sort of ['', 'name', '-name', 'price', '-price', 'stock', '-stock', 'updated', '-updated', 'created', '-created']) {
    const seen = [];
    for (let page = 1; page <= 40; page += 1)
      seen.push(...idsOf(list(products, [], { sort, page, limit: '25' })));
    assert.equal(seen.length, 1000, sort || 'default');
    assert.equal(new Set(seen).size, 1000, sort || 'default');
    const wide = [];
    for (let page = 1; page <= 10; page += 1)
      wide.push(...idsOf(list(products, [], { sort, page, limit: 100 })));
    assert.deepEqual(seen, wide, sort || 'default');
  }
  const tied = [
    product({ id: 'b', name: 'Same', price: 5 }),
    product({ id: 'a', name: 'Same', price: 5 }),
    product({ id: 'c', name: 'Other', price: 5 }),
  ];
  assert.deepEqual(idsOf(list(tied, [], { sort: 'name', limit: 10 })), ['c', 'a', 'b']);
  assert.deepEqual(idsOf(list(tied, [], { sort: '-name', limit: 10 })), ['a', 'b', 'c']);
  assert.deepEqual(idsOf(list(tied, [], { sort: 'price', limit: 10 })), ['a', 'b', 'c']);
});

test('filters apply one by one and together, and page 2 is the next slice', () => {
  const categories = [{ id: 'c1', name: 'Wool' }, { id: 'c2', name: 'Wood' }];
  const products = [
    product({ id: 'a', name: 'Alpha wool', handle: 'alpha-wool', sku: 'AW', brand: 'Nord', subtitle: 'soft', tags: ['warm'], status: 'active', productType: 'normal', categoryId: 'c1', categoryIds: ['c1'], collectionIds: ['k1'], availability: 'in_stock', stockQty: 10, price: 40, updatedAt: '2026-03-01T00:00:00.000Z' }),
    product({ id: 'b', name: 'Alpha silk', handle: 'alpha-silk', sku: 'AS', brand: 'Nord', status: 'draft', productType: 'menu', categoryId: 'c1', categoryIds: ['c1'], collectionIds: ['k1'], availability: 'in_stock', stockQty: 2, price: 80 }),
    product({ id: 'c', name: 'Beta wool', handle: 'beta-wool', sku: 'BW', brand: 'Syd', tags: ['warm'], status: 'active', productType: 'normal', categoryId: 'c2', categoryIds: ['c2'], collectionIds: ['k2'], availability: 'preorder', stockQty: 0, price: 15 }),
    product({ id: 'd', name: 'Gamma', handle: 'gamma', sku: 'GM', status: 'active', productType: 'tiers', categoryId: 'c1', categoryIds: ['c1', 'c2'], collectionIds: ['k2'], availability: 'coming_soon', stockQty: null, price: 0 }),
    product({ id: 'e', name: 'Blåbær', handle: 'blaabaer', sku: 'BB', brand: 'Nord', status: 'active', productType: 'normal', categoryIds: ['c1'], categoryId: 'c1', collectionIds: ['k1'], availability: 'in_stock', stockQty: 1, price: 9 }),
  ];
  const sorted = (query) => idsOf(list(products, categories, query)).sort();
  assert.deepEqual(sorted({ q: 'alpha wool' }), ['a']);
  assert.deepEqual(sorted({ q: 'blabaer' }), ['e']);
  assert.deepEqual(sorted({ q: ['nord', 'ignored'] }), ['a', 'b', 'e']);
  assert.deepEqual(sorted({ status: 'draft' }), ['b']);
  assert.deepEqual(sorted({ status: ['active', 'draft'] }), ['a', 'c', 'd', 'e']);
  assert.deepEqual(sorted({ kind: 'menu' }), ['b']);
  assert.deepEqual(sorted({ category: 'c2' }), ['c', 'd']);
  assert.deepEqual(sorted({ collection: 'k1' }), ['a', 'b', 'e']);
  assert.deepEqual(sorted({ availability: 'preorder' }), ['c']);
  assert.deepEqual(idsOf(list(products, categories, { stock: 'low' })).sort(), ['b', 'e']);
  assert.deepEqual(idsOf(list(products, categories, { stock: 'out' })), ['c']);
  assert.deepEqual(idsOf(list(products, categories, { stock: 'untracked' })), ['d']);
  assert.ok(idsOf(list(products, categories, { stock: 'in' })).includes('d'), 'untracked stock is also in');
  assert.ok(idsOf(list(products, categories, { stock: 'in' })).includes('a'));
  const combined = { q: 'wool', status: 'active', kind: 'normal', category: 'c1', collection: 'k1', availability: 'in_stock', stock: 'in', sort: '-price' };
  assert.deepEqual(idsOf(list(products, categories, combined)), ['a']);
  const many = [];
  for (let i = 0; i < 30; i += 1) {
    many.push(product({ id: `w${String(i).padStart(2, '0')}`, name: `Wool ${i}`, price: i, status: 'active', productType: 'normal', categoryIds: ['c1'], categoryId: 'c1', stockQty: 10 }));
  }
  many.push(product({ id: 'no', name: 'Silk', stockQty: 10 }));
  const page2 = list(many, categories, { q: 'wool', sort: '-price', limit: 10, page: 2 });
  const full = list(many, categories, { q: 'wool', sort: '-price', limit: 100 });
  assert.deepEqual(idsOf(page2), idsOf(full).slice(10, 20));
  assert.equal(page2.total, 30);
  const activeOnly = list(products, categories, { status: 'active' });
  assert.equal(activeOnly.facets.status.draft, 1);
  assert.equal(activeOnly.items.some((item) => item.status === 'draft'), false);
  const woolOnly = list(products, categories, { category: 'c1' });
  assert.equal(woolOnly.facets.categories.find((row) => row.id === 'c2').count > 0, true);
  assert.equal(woolOnly.items.every((item) => item.categoryIds.includes('c1')), true);
});

test('stock buckets follow enabled variant quantities, and rows stay slim', () => {
  const products = [
    product({
      id: 'coat',
      name: 'Coat',
      sku: 'COAT',
      stockQty: 100,
      variants: [
        { id: 'a', sku: 'COAT-A', stockQty: 1, enabled: true },
        { id: 'b', sku: 'COAT-B', stockQty: 1, enabled: true },
        { id: 'c', sku: 'COAT-C', stockQty: 9, enabled: false },
        { id: 'd', sku: 'COAT-D', stockQty: '', enabled: true },
      ],
    }),
    product({
      id: 'open',
      variants: [{ id: 'a', sku: 'OPEN', stockQty: '', enabled: true }],
      stockQty: 5,
    }),
    product({
      id: 'gone',
      variants: [{ id: 'a', sku: 'GONE', stockQty: 0, enabled: true }, { id: 'b', sku: 'GONE-B', stockQty: 0, enabled: true }],
    }),
    product({
      id: 'sold',
      soldOut: true,
      variants: [{ id: 'a', sku: 'SOLD', stockQty: 8, enabled: true }],
    }),
    product({
      id: 'off',
      stockQty: 4,
      variants: [{ id: 'a', sku: 'OFF', stockQty: 1, enabled: false }],
    }),
    product({ id: 'own', lowStockAt: 1, stockQty: 2 }),
  ];
  const rows = Object.fromEntries(list(products, [], { limit: 100 }).items.map((item) => [item.id, item]));
  assert.equal(rows.coat.stockTotal, 2);
  assert.equal(rows.coat.variantCount, 3);
  assert.equal(rows.coat.lowStock, true);
  assert.deepEqual(idsOf(list(products, [], { q: 'coat-c' })), ['coat']);
  assert.equal(rows.open.stockTotal, null);
  assert.equal(rows.open.variantCount, 1);
  assert.equal(rows.open.lowStock, false);
  assert.equal(rows.gone.stockTotal, 0);
  assert.equal(rows.gone.lowStock, false);
  assert.equal(rows.sold.stockTotal, 8);
  assert.equal(rows.sold.lowStock, false);
  assert.equal(rows.off.stockTotal, 4);
  assert.equal(rows.off.variantCount, 0);
  assert.equal(rows.own.lowStock, false);
  assert.deepEqual(idsOf(list(products, [], { stock: 'low' })), ['coat']);
  assert.deepEqual(idsOf(list(products, [], { stock: 'out' })).sort(), ['gone', 'sold']);
  assert.deepEqual(idsOf(list(products, [], { stock: 'untracked' })), ['open']);
  const facets = list(products, [], {}).facets.stock;
  assert.equal(facets.low, 1);
  assert.equal(facets.out, 2);
  assert.equal(facets.untracked, 1);
  assert.ok(facets.in >= facets.untracked);
  for (const item of Object.values(rows)) {
    assert.equal('description' in item, false);
    assert.deepEqual(Object.keys(item).sort(), [...SLIM_KEYS].sort());
  }
});

test('garbage query values fall back, and limit stops at 100', () => {
  const products = [product({ id: 'a', name: 'Alpha' }), product({ id: 'b', name: 'Beta' })];
  const plain = list(products, [], {});
  const junk = list(products, [], { page: 'nope', limit: 'lots', sort: 'random', status: 'archived', kind: '', availability: 'maybe', stock: 'full', category: '', collection: '', q: '   ' });
  assert.equal(junk.page, 1);
  assert.equal(junk.limit, 25);
  assert.equal(junk.pages, 1);
  assert.deepEqual(idsOf(junk), idsOf(plain));
  assert.equal(list(products, [], { limit: '500' }).limit, 100);
  assert.equal(list(products, [], { limit: 0 }).limit, 25);
  assert.equal(list(products, [], { page: '-4', limit: ['10', '50'] }).limit, 10);
  assert.equal(list([], null, {}).pages, 0);
  assert.deepEqual(list([], [], {}).facets.categories, []);
});

test('one page of 1,000 products stays under 150 ms with and without a search', () => {
  const products = [];
  for (let i = 0; i < 1000; i += 1) {
    const id = `p${String(i).padStart(4, '0')}`;
    products.push(product({
      id,
      handle: `h-${id}`,
      name: `Blanket ${i}`,
      subtitle: i % 2 ? 'soft' : 'heavy',
      sku: `SKU-${i}`,
      brand: i % 3 ? 'Nord' : 'Syd',
      tags: ['wool', i % 2 ? 'warm' : 'cool'],
      stockQty: i % 5 === 0 ? null : i % 8,
      price: i,
      variants: i % 10 === 0 ? [
        { sku: `V-${i}-a`, stockQty: 1, enabled: true },
        { sku: `V-${i}-b`, stockQty: 2, enabled: true },
      ] : [],
      description: '<p>A long stored description that the list must not copy into the row.</p>',
    }));
  }
  const categories = [{ id: 'c1', name: 'Wool' }];
  median(() => list(products, categories, { limit: 25 }));
  const plain = median(() => list(products, categories, { limit: 25 }));
  const searched = median(() => list(products, categories, { q: 'blanket wool', limit: 25 }));
  console.log(`admin product list median ms: plain ${plain.toFixed(2)}, q ${searched.toFixed(2)}`);
  assert.ok(plain < 150, `plain median ${plain}`);
  assert.ok(searched < 150, `search median ${searched}`);
  assert.equal(list(products, categories, { limit: 25 }).items.length, 25);
  assert.equal('description' in list(products, categories, { q: 'blanket' }).items[0], false);
});

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  return { Authorization: `Bearer ${data.token}` };
}

test('GET /admin/products is paged and authenticated; GET /products stays a plain array', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-products-list-'));
  const products = [];
  for (let i = 0; i < 1000; i += 1) {
    const id = `p${String(i).padStart(4, '0')}`;
    products.push({
      id,
      handle: `h-${id}`,
      name: `Blanket ${i}`,
      price: i % 40,
      status: i % 2 ? 'draft' : 'active',
      productType: 'normal',
      stockQty: i % 4 === 0 ? '' : i % 6,
      sku: `SKU-${i}`,
      updatedAt: '2026-01-02T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      description: '<p>kept on the old route</p>',
    });
  }
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'products.json'), JSON.stringify(products));
  writeFileSync(path.join(root, 'cms', 'categories.json'), JSON.stringify([{ id: 'c1', name: 'Wool', sortOrder: 0 }]));
  const store = createStore(root);
  const readStart = performance.now();
  const stored = store.getAllProducts();
  const readMs = performance.now() - readStart;
  const again = performance.now();
  store.getAllProducts();
  const readAgainMs = performance.now() - again;
  const listStart = performance.now();
  const page = listAdminProducts(stored, store.getAllCategories(), { limit: '25' }, { lowStockAt: 3 });
  const listMs = performance.now() - listStart;
  assert.equal(page.total, 1000);
  assert.equal(page.items.length, 25);
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'products-list' });
  try {
    const open = await fetch(`${cms.base}/admin/products`);
    assert.ok(open.status === 401 || open.status === 403, `status ${open.status}`);
    const headers = await login(cms.base);
    const first = await fetch(`${cms.base}/admin/products?limit=25`, { headers });
    assert.equal(first.status, 200);
    const coldStart = performance.now();
    const cold = await fetch(`${cms.base}/admin/products?limit=25&q=blanket`, { headers });
    const coldBody = await cold.json();
    const coldMs = performance.now() - coldStart;
    const hotStart = performance.now();
    const hot = await fetch(`${cms.base}/admin/products?limit=25&page=2`, { headers });
    const hotBody = await hot.json();
    const hotMs = performance.now() - hotStart;
    assert.equal(cold.status, 200);
    assert.equal(coldBody.total, 1000);
    assert.equal(coldBody.items.length, 25);
    assert.equal(hotBody.page, 2);
    assert.equal(hotBody.items.length, 25);
    const legacy = await fetch(`${cms.base}/products`, { headers });
    const legacyBody = await legacy.json();
    assert.equal(Array.isArray(legacyBody), true);
    assert.equal(legacyBody.length, 1000);
    assert.equal(typeof legacyBody[0].description, 'string');
    assert.equal(legacyBody[0].stockTotal, undefined);
    console.log(`admin products route ms: read ${readMs.toFixed(1)}, read-again ${readAgainMs.toFixed(1)}, list ${listMs.toFixed(1)}, http-cold ${coldMs.toFixed(1)}, http-hot ${hotMs.toFixed(1)}`);
  }
  finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});
