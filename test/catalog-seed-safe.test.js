import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeJsonAtomic } from '../server/atomic-write.js';
import { backupDataDir } from '../server/backup.js';
import { planReseed, recordFirstSeed, reseedCatalog, rowHash, seedRowsOf } from '../server/catalog-seed.js';
import { createStore } from '../server/store.js';

const NOW = new Date('2026-11-22T06:00:00.000Z');
const STAMP = '2026-04-01T08:00:00.000Z';

function makeRoot() {
  return mkdtempSync(path.join(tmpdir(), 'cms-catalog-seed-'));
}

function cmsFile(root, name) {
  return path.join(root, 'cms', name);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function fileBytes(file) {
  return existsSync(file) ? readFileSync(file) : null;
}

function product(id, name, price, sortOrder, extra = {}) {
  return {
    id,
    name,
    price,
    sortOrder,
    handle: String(id).toLowerCase(),
    productType: 'normal',
    categoryId: 'cat-harbor',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

function harborCatalog(products, extra = {}) {
  return {
    source: 'hub',
    categories: [{ id: 'cat-harbor', name: 'Harbor goods', createdAt: STAMP, updatedAt: STAMP }],
    products,
    ...extra,
  };
}

function boot(catalog, now = NOW) {
  const root = makeRoot();
  const store = createStore(root);
  const seeded = store.seedCatalog(catalog);
  assert.equal(seeded.seeded, true, 'first boot writes the catalog');
  const state = recordFirstSeed({ dataPath: root, catalog, now });
  return { root, store, state };
}

function rowJson(products, id) {
  return JSON.stringify(products.find((row) => row.id === id));
}

/** The overwriting seed this module replaces: every shared id is replaced by the seed row. */
function naiveReseed(current, seedProducts) {
  const byId = new Map(seedProducts.map((row) => [row.id, row]));
  return current.map((row) => (byId.has(row.id) ? byId.get(row.id) : row));
}

function recordingIo(calls) {
  return {
    backup(args) {
      calls.push('backup');
      return backupDataDir(args.dataPath, 'catalog-reseed', { now: args.now });
    },
    writeProducts(args) {
      calls.push('writeProducts');
      const backups = path.join(args.dataPath, 'cms', 'backups');
      assert.equal(existsSync(backups), true, 'backup folder exists before the first write');
      assert.ok(readdirSync(backups).length >= 1, 'a backup set is on disk before the first write');
      writeJsonAtomic(path.join(args.dataPath, 'cms', 'products.json'), args.products);
    },
    writeCategories(args) {
      calls.push('writeCategories');
      writeJsonAtomic(path.join(args.dataPath, 'cms', 'categories.json'), args.categories);
    },
    writeState(args) {
      calls.push('writeState');
      writeJsonAtomic(path.join(args.dataPath, 'cms', 'catalog-seed.json'), args.state);
    },
  };
}

test('seedRowsOf uses the first-boot ids and the same content hash', () => {
  const catalog = {
    categories: [
      { name: 'Baked', products: [{ name: 'Roll', price: 15 }, { id: 'bun', name: 'Bun', price: '20' }] },
      { id: 'drinks', categoryName: 'Drinks', items: [{ name: 'Tea', price: 30, layout: 'menu' }] },
    ],
    products: [
      { id: 'cake', name: 'Cake', price: 40, createdAt: STAMP, updatedAt: STAMP },
      { name: 'Cookie', price: '12.5' },
    ],
    catalogs: [
      { layout: 'tiers', categories: [{ name: 'Plans', products: [{ name: 'Gold', price: '199 per month' }] }] },
    ],
  };
  const root = makeRoot();
  try {
    const seeded = createStore(root).seedCatalog(catalog);
    assert.equal(seeded.seeded, true);
    const diskProducts = readJson(cmsFile(root, 'products.json'));
    const diskCategories = readJson(cmsFile(root, 'categories.json'));
    const flat = seedRowsOf(catalog);
    assert.deepEqual(flat.products.map((row) => row.id), diskProducts.map((row) => row.id));
    assert.deepEqual(flat.categories.map((row) => row.id), diskCategories.map((row) => row.id));
    assert.deepEqual(flat.products.map((row) => row.id), ['seed-2', 'bun', 'seed-3', 'cake', 'seed-4', 'seed-6']);
    for (const row of diskProducts) {
      const seedRow = flat.products.find((item) => item.id === row.id);
      assert.equal(rowHash(seedRow), rowHash(row), row.id);
    }
    const gold = diskProducts.find((row) => row.id === 'seed-6');
    assert.equal(gold.productType, 'tiers');
    assert.equal(typeof gold.price, 'number');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rowHash ignores key order, timestamps, sort and price history', () => {
  const left = { id: 'A', name: 'Cup', price: 10, sortOrder: 1, createdAt: 'a', updatedAt: 'b', priceLog: [{ p: 9 }], seo: { title: 'T', description: '' } };
  const right = { seo: { description: '', title: 'T' }, priceLog: [{ p: 1 }], updatedAt: 'c', createdAt: 'd', sortOrder: 8, price: 10, name: 'Cup', id: 'A' };
  assert.equal(rowHash(left), rowHash(right));
  assert.notEqual(rowHash(left), rowHash({ ...left, price: 11 }));
});

test('planReseed never deletes and keeps client work ahead of a seed change', () => {
  const stamp = { createdAt: 't', updatedAt: 't' };
  const original = {
    A: { id: 'A', name: 'A', price: 1, sortOrder: 1, ...stamp },
    B: { id: 'B', name: 'B', price: 2, sortOrder: 2, ...stamp },
    C: { id: 'C', name: 'C', price: 3, sortOrder: 3, ...stamp },
    D: { id: 'D', name: 'D', price: 4, sortOrder: 4, ...stamp },
    Q: { id: 'Q', name: 'Q', price: 1, sortOrder: 1, ...stamp },
    R: { id: 'R', name: 'R', price: 1, sortOrder: 2, ...stamp },
  };
  const current = [
    original.A,
    { ...original.B, name: 'B-edited', updatedAt: 'later' },
    { ...original.C, sortOrder: 9 },
    original.D,
    { id: 'E', name: 'E', price: 5, sortOrder: 5, ...stamp },
    { id: 'G', name: 'Client scarf', price: 7, sortOrder: 7, ...stamp },
    { id: 'P', name: 'P', price: 1, sortOrder: 1, ...stamp },
    { ...original.Q, name: 'Q-edited' },
    { ...original.R, price: 5, sortOrder: 8 },
  ];
  const seed = [
    { ...original.A, price: 100 },
    { ...original.B },
    { ...original.C, price: 33 },
    { ...original.D, price: 40, sortOrder: 99, createdAt: 'new', updatedAt: 'new' },
    { id: 'E', name: 'E', price: 5, sortOrder: 5, ...stamp },
    { id: 'F', name: 'F', price: 6, sortOrder: 6, ...stamp },
    { id: 'H', name: 'H', price: 8, sortOrder: 8, ...stamp },
    { id: 'M', name: 'M', price: 9, sortOrder: 9, ...stamp },
    { id: 'P', name: 'P', price: 1, sortOrder: 1, ...stamp },
    { ...original.Q, name: 'Q-from-seed', price: 9 },
    { ...original.R, price: 1, sortOrder: 2 },
  ];
  const plan = planReseed({
    current,
    seed,
    state: {
      version: 1,
      rows: {
        A: { hash: rowHash(original.A), sortOrder: 1 },
        B: { hash: rowHash(original.B), sortOrder: 2 },
        C: { hash: rowHash(original.C), sortOrder: 3 },
        D: { hash: rowHash(original.D), sortOrder: 4 },
        E: { hash: rowHash(seed.find((row) => row.id === 'E')), sortOrder: 5 },
        Q: { hash: rowHash(original.Q), sortOrder: 1 },
        R: { hash: rowHash(original.R), sortOrder: 2 },
      },
      removed: ['H'],
    },
    orderedProductIds: ['A', 'H', 'M', 'Q'],
  });
  assert.equal(plan.delete, undefined);
  assert.deepEqual(plan.add.map((row) => row.id), ['F', 'M']);
  assert.deepEqual(plan.update.map((row) => row.id), ['D']);
  assert.equal(plan.update[0].price, 40);
  assert.equal(plan.update[0].sortOrder, 4);
  assert.equal(plan.update[0].createdAt, 't');
  assert.deepEqual(plan.keep, [
    { id: 'A', reason: 'order-reference' },
    { id: 'B', reason: 'client-edited' },
    { id: 'C', reason: 'reordered' },
    { id: 'H', reason: 'client-deleted' },
    { id: 'P', reason: 'client-edited' },
    { id: 'Q', reason: 'order-reference' },
    { id: 'R', reason: 'client-edited' },
  ]);
  assert.equal(plan.keep.some((row) => row.id === 'E' || row.id === 'G'), false);
});

test('reseed keeps ordered, edited and reordered rows byte-identical and refreshes the rest', () => {
  const catalog = harborCatalog([
    product('A', 'Wool blanket', 120, 1),
    product('B', 'Linen towel', 80, 2),
    product('C', 'Oak stool', 240, 3),
    product('D', 'Ceramic cup', 40, 4),
    product('E', 'Paper lamp', 15, 5),
  ]);
  const { root, store, state } = boot(catalog);
  try {
    assert.deepEqual(Object.keys(state.rows).sort(), ['A', 'B', 'C', 'D', 'E']);
    const order = store.createOrder({
      customerName: 'Ada Example',
      customerEmail: 'ada@example.no',
      productName: 'Wool blanket',
      lines: [{ productId: 'A', name: 'Wool blanket', quantity: 1, unitGrossMinor: 12000, lineTotalMinor: 12000 }],
    });
    assert.equal(order.ok, true);
    assert.equal(order.order.productId, '');
    assert.equal(store.updateProduct('B', { name: 'Linen towel hemmed' }).ok, true);
    assert.equal(store.updateProduct('C', { sortOrder: 30 }).ok, true);
    const beforeProducts = readJson(cmsFile(root, 'products.json'));
    const beforeCategories = readJson(cmsFile(root, 'categories.json'));
    const before = {
      A: rowJson(beforeProducts, 'A'),
      B: rowJson(beforeProducts, 'B'),
      C: rowJson(beforeProducts, 'C'),
      D: rowJson(beforeProducts, 'D'),
      E: rowJson(beforeProducts, 'E'),
      category: JSON.stringify(beforeCategories.find((row) => row.id === 'cat-harbor')),
    };
    const next = harborCatalog([
      product('A', 'Wool blanket', 121, 1, { createdAt: '2026-11-01T00:00:00.000Z' }),
      product('B', 'Linen towel', 81, 2),
      product('C', 'Oak stool', 241, 3),
      product('D', 'Ceramic cup', 45, 99, { createdAt: '2026-11-01T00:00:00.000Z' }),
      product('E', 'Paper lamp', 15, 5),
      product('F', 'Glass pitcher', 60, 6, { categoryId: 'cat-glass' }),
    ], {
      categories: [
        { id: 'cat-harbor', name: 'Renamed by the seed', createdAt: STAMP, updatedAt: STAMP },
        { id: 'cat-glass', name: 'Glass', createdAt: STAMP, updatedAt: STAMP },
      ],
    });
    const naive = naiveReseed(beforeProducts, seedRowsOf(next).products);
    assert.notEqual(rowJson(naive, 'A'), before.A, 'an overwriting seed changes the ordered row');
    const result = reseedCatalog({ dataPath: root, store, catalog: next, now: NOW });
    const afterProducts = readJson(cmsFile(root, 'products.json'));
    const afterCategories = readJson(cmsFile(root, 'categories.json'));
    const afterState = readJson(cmsFile(root, 'catalog-seed.json'));
    assert.equal(result.reseeded, true);
    assert.equal(result.added, 1);
    assert.equal(result.updated, 1);
    assert.deepEqual(result.kept, [
      { id: 'A', reason: 'order-reference' },
      { id: 'B', reason: 'client-edited' },
      { id: 'C', reason: 'reordered' },
    ]);
    assert.equal(rowJson(afterProducts, 'A'), before.A);
    assert.equal(rowJson(afterProducts, 'B'), before.B);
    assert.equal(rowJson(afterProducts, 'C'), before.C);
    assert.equal(rowJson(afterProducts, 'E'), before.E);
    const afterD = afterProducts.find((row) => row.id === 'D');
    assert.equal(afterD.price, 45);
    assert.equal(afterD.sortOrder, 4);
    assert.equal(afterD.createdAt, STAMP);
    assert.notEqual(rowJson(afterProducts, 'D'), before.D);
    const afterF = afterProducts.find((row) => row.id === 'F');
    assert.equal(afterF.name, 'Glass pitcher');
    assert.equal(afterF.price, 60);
    assert.deepEqual(afterProducts.map((row) => row.id), ['A', 'B', 'C', 'D', 'E', 'F']);
    assert.equal(JSON.stringify(afterCategories.find((row) => row.id === 'cat-harbor')), before.category);
    assert.equal(afterCategories.find((row) => row.id === 'cat-glass').name, 'Glass');
    assert.equal(afterState.rows.A.hash, state.rows.A.hash);
    assert.equal(afterState.rows.B.hash, state.rows.B.hash);
    assert.equal(afterState.rows.C.hash, state.rows.C.hash);
    assert.equal(afterState.rows.C.sortOrder, state.rows.C.sortOrder);
    assert.equal(afterState.rows.D.hash, rowHash(afterD));
    assert.equal(afterState.rows.D.sortOrder, 4);
    assert.equal(afterState.rows.E.hash, state.rows.E.hash);
    assert.equal(afterState.rows.F.hash, rowHash(afterF));
    assert.equal(afterState.source, 'hub');
    assert.equal(afterState.seededAt, NOW.toISOString());
    assert.equal(afterState.confirmedAt, '');
    assert.ok(result.backupId);
    assert.equal(existsSync(path.join(root, 'cms', 'backups', result.backupId)), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('backup runs before any write, and a no-op re-seed touches nothing', () => {
  const catalog = harborCatalog([product('D', 'Ceramic cup', 40, 4)]);
  const { root, store } = boot(catalog);
  try {
    const calls = [];
    const next = harborCatalog([
      product('D', 'Ceramic cup', 45, 4),
      product('F', 'Glass pitcher', 60, 6, { categoryId: 'cat-glass' }),
    ], {
      categories: [
        { id: 'cat-harbor', name: 'Harbor goods', createdAt: STAMP, updatedAt: STAMP },
        { id: 'cat-glass', name: 'Glass', createdAt: STAMP, updatedAt: STAMP },
      ],
    });
    const wrote = reseedCatalog({
      dataPath: root,
      store,
      catalog: next,
      now: NOW,
      io: recordingIo(calls),
    });
    assert.equal(wrote.reseeded, true);
    assert.deepEqual(calls, ['backup', 'writeProducts', 'writeCategories', 'writeState']);
    const productsBytes = fileBytes(cmsFile(root, 'products.json'));
    const stateBytes = fileBytes(cmsFile(root, 'catalog-seed.json'));
    const categoryBytes = fileBytes(cmsFile(root, 'categories.json'));
    const idle = [];
    const again = reseedCatalog({
      dataPath: root,
      store,
      catalog: next,
      now: new Date('2026-11-23T00:00:00.000Z'),
      io: recordingIo(idle),
    });
    assert.deepEqual(again, { reseeded: false, reason: 'nothing-to-do', kept: [] });
    assert.deepEqual(idle, []);
    assert.deepEqual(fileBytes(cmsFile(root, 'products.json')), productsBytes);
    assert.deepEqual(fileBytes(cmsFile(root, 'catalog-seed.json')), stateBytes);
    assert.deepEqual(fileBytes(cmsFile(root, 'categories.json')), categoryBytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unchanged catalog after the first seed does nothing', () => {
  const catalog = harborCatalog([product('E', 'Paper lamp', 15, 5)]);
  const { root, store } = boot(catalog);
  try {
    const before = {
      products: fileBytes(cmsFile(root, 'products.json')),
      categories: fileBytes(cmsFile(root, 'categories.json')),
      state: fileBytes(cmsFile(root, 'catalog-seed.json')),
    };
    const calls = [];
    const result = reseedCatalog({
      dataPath: root,
      store,
      catalog,
      now: NOW,
      io: recordingIo(calls),
    });
    assert.deepEqual(result, { reseeded: false, reason: 'nothing-to-do', kept: [] });
    assert.deepEqual(calls, []);
    assert.deepEqual(fileBytes(cmsFile(root, 'products.json')), before.products);
    assert.deepEqual(fileBytes(cmsFile(root, 'categories.json')), before.categories);
    assert.deepEqual(fileBytes(cmsFile(root, 'catalog-seed.json')), before.state);
    assert.equal(existsSync(path.join(root, 'cms', 'backups')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a second re-seed of the same catalog leaves the file bytes alone', () => {
  const catalog = harborCatalog([product('D', 'Ceramic cup', 40, 4)]);
  const { root, store } = boot(catalog);
  try {
    const next = harborCatalog([product('D', 'Ceramic cup', 45, 99, { createdAt: '2026-11-01T00:00:00.000Z' })]);
    const first = reseedCatalog({ dataPath: root, store, catalog: next, now: NOW });
    assert.equal(first.reseeded, true);
    assert.equal(first.updated, 1);
    const row = readJson(cmsFile(root, 'products.json'))[0];
    assert.equal(row.price, 45);
    assert.equal(row.sortOrder, 4);
    assert.equal(row.createdAt, STAMP);
    const productsBytes = fileBytes(cmsFile(root, 'products.json'));
    const second = reseedCatalog({
      dataPath: root,
      store,
      catalog: next,
      now: new Date('2026-12-01T00:00:00.000Z'),
    });
    assert.deepEqual(second, { reseeded: false, reason: 'nothing-to-do', kept: [] });
    assert.deepEqual(fileBytes(cmsFile(root, 'products.json')), productsBytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a seeded row the client deleted is not brought back, with no hand-made removed list', () => {
  const catalog = harborCatalog([product('S', 'Stone bowl', 25, 1), product('H', 'Hidden vase', 70, 2)]);
  const { root, store } = boot(catalog);
  try {
    assert.equal(store.deleteProduct('H').ok, true);
    const next = harborCatalog([
      product('S', 'Stone bowl', 25, 1),
      product('H', 'Hidden vase', 70, 2),
      product('C', 'Clay jug', 40, 3),
    ]);
    const result = reseedCatalog({ dataPath: root, store, catalog: next, now: NOW });
    const after = readJson(cmsFile(root, 'products.json'));
    assert.equal(result.reseeded, true);
    assert.equal(after.some((row) => row.id === 'H'), false);
    assert.equal(after.some((row) => row.id === 'C'), true);
    assert.equal(readJson(cmsFile(root, 'catalog-seed.json')).removed.includes('H'), true);
    // A second re-seed with another new row still leaves H out.
    const again = harborCatalog([...next.products, product('D', 'Dish', 20, 4)]);
    reseedCatalog({ dataPath: root, store, catalog: again, now: NOW });
    assert.equal(readJson(cmsFile(root, 'products.json')).some((row) => row.id === 'H'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a client-created row and a deleted seeded row are never rewritten or restored', () => {
  const catalog = harborCatalog([
    product('S', 'Stone bowl', 25, 1),
    product('H', 'Hidden vase', 70, 2),
  ]);
  const { root, store } = boot(catalog);
  try {
    assert.equal(store.deleteProduct('H').ok, true);
    const created = store.createProduct({ name: 'Client scarf', price: 55, categoryId: 'cat-harbor' });
    assert.equal(created.ok, true);
    const state = readJson(cmsFile(root, 'catalog-seed.json'));
    state.removed = ['H'];
    writeFileSync(cmsFile(root, 'catalog-seed.json'), JSON.stringify(state, null, 2));
    const before = readJson(cmsFile(root, 'products.json'));
    const clientBefore = rowJson(before, created.product.id);
    const next = harborCatalog([
      product('S', 'Stone bowl', 30, 1),
      product('H', 'Hidden vase', 99, 2),
      product('F', 'Glass pitcher', 60, 3),
    ]);
    const result = reseedCatalog({ dataPath: root, store, catalog: next, now: NOW });
    const after = readJson(cmsFile(root, 'products.json'));
    assert.equal(result.delete, undefined);
    assert.equal(result.reseeded, true);
    assert.deepEqual(result.kept, [{ id: 'H', reason: 'client-deleted' }]);
    assert.equal(after.some((row) => row.id === 'H'), false);
    assert.equal(rowJson(after, created.product.id), clientBefore);
    assert.equal(after.find((row) => row.id === 'S').price, 30);
    assert.equal(readJson(cmsFile(root, 'catalog-seed.json')).removed.includes('H'), true);
    const direct = planReseed({
      current: after,
      seed: seedRowsOf(next).products,
      state: readJson(cmsFile(root, 'catalog-seed.json')),
      orderedProductIds: [],
    });
    assert.equal(direct.delete, undefined);
    assert.equal(direct.add.some((row) => row.id === 'H'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a legacy order productId blocks an overwrite and writes nothing', () => {
  const catalog = harborCatalog([product('A', 'Wool blanket', 120, 1)]);
  const { root, store } = boot(catalog);
  try {
    writeJsonAtomic(cmsFile(root, 'orders.json'), [{
      id: 'ord-legacy',
      customerName: 'Bea Example',
      customerEmail: 'bea@example.no',
      productId: 'A',
      productName: 'Wool blanket',
      lines: [],
      createdAt: STAMP,
      purchasedAt: STAMP,
    }]);
    const before = fileBytes(cmsFile(root, 'products.json'));
    const calls = [];
    const next = harborCatalog([product('A', 'Wool blanket', 121, 1)]);
    const naive = naiveReseed(readJson(cmsFile(root, 'products.json')), seedRowsOf(next).products);
    assert.notEqual(naive[0].price, 120);
    const result = reseedCatalog({
      dataPath: root,
      store,
      catalog: next,
      now: NOW,
      io: recordingIo(calls),
    });
    assert.deepEqual(result, {
      reseeded: false,
      reason: 'nothing-to-do',
      kept: [{ id: 'A', reason: 'order-reference' }],
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(fileBytes(cmsFile(root, 'products.json')), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('html needs a confirmation; hub and bundle do not', () => {
  const cases = [
    { source: 'html', confirmedAt: undefined, reason: 'unconfirmed', price: 40 },
    { source: 'html', confirmedAt: '2026-11-02T00:00:00.000Z', reason: 'unconfirmed', price: 40 },
    { source: 'html', confirmedAt: '2026-11-02T00:00:00.000Z', hash: 'abc123', reason: null, price: 45 },
    { source: 'hub', confirmedAt: undefined, reason: null, price: 45 },
    { source: 'bundle', confirmedAt: undefined, reason: null, price: 45 },
  ];
  for (const item of cases) {
    const catalog = harborCatalog([product('D', 'Ceramic cup', 40, 4)], { source: 'hub' });
    const { root, store } = boot(catalog);
    try {
      const before = fileBytes(cmsFile(root, 'products.json'));
      const calls = [];
      const next = harborCatalog([product('D', 'Ceramic cup', 45, 4)], {
        source: item.source,
        ...(item.confirmedAt ? { confirmedAt: item.confirmedAt } : {}),
        ...(item.hash ? { confirmation: { confirmedAt: item.confirmedAt, catalogHash: item.hash } } : {}),
      });
      const result = reseedCatalog({
        dataPath: root,
        store,
        catalog: next,
        now: NOW,
        io: recordingIo(calls),
      });
      if (item.reason) {
        assert.deepEqual(result, { reseeded: false, reason: item.reason });
        assert.deepEqual(calls, []);
        assert.deepEqual(fileBytes(cmsFile(root, 'products.json')), before);
        assert.equal(existsSync(path.join(root, 'cms', 'backups')), false);
      } else {
        assert.equal(result.reseeded, true, item.source);
        assert.equal(readJson(cmsFile(root, 'products.json'))[0].price, item.price);
        assert.equal(calls[0], 'backup');
        if (item.confirmedAt)
          assert.equal(readJson(cmsFile(root, 'catalog-seed.json')).confirmedAt, item.confirmedAt);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a missing catalog or an empty one writes nothing', () => {
  const catalog = harborCatalog([product('D', 'Ceramic cup', 40, 4)]);
  const { root, store } = boot(catalog);
  try {
    const before = fileBytes(cmsFile(root, 'products.json'));
    for (const value of [null, undefined, {}, { products: [] }, { source: 'html', products: [{ name: '   ' }] }]) {
      const calls = [];
      const result = reseedCatalog({
        dataPath: root,
        store,
        catalog: value,
        now: NOW,
        io: recordingIo(calls),
      });
      assert.deepEqual(result, { reseeded: false, reason: 'no-seed' });
      assert.deepEqual(calls, []);
    }
    assert.deepEqual(fileBytes(cmsFile(root, 'products.json')), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a corrupt or missing provenance file keeps every current row and does not throw', () => {
  const catalog = harborCatalog([
    product('A', 'Wool blanket', 120, 1),
    product('B', 'Linen towel', 80, 2),
  ]);
  const samples = ['{', 'null', '[]', '"nope"', '{ "rows": "bad", "removed": "bad" }'];
  for (const sample of samples) {
    const { root, store } = boot(catalog);
    try {
      const stateFile = cmsFile(root, 'catalog-seed.json');
      writeFileSync(stateFile, sample);
      const before = fileBytes(cmsFile(root, 'products.json'));
      const next = harborCatalog([
        product('A', 'Wool blanket', 121, 1),
        product('B', 'Linen towel', 81, 2),
      ]);
      let result;
      assert.doesNotThrow(() => {
        result = reseedCatalog({ dataPath: root, store, catalog: next, now: NOW });
      });
      assert.equal(result.reseeded, false);
      assert.equal(result.reason, 'nothing-to-do');
      assert.deepEqual(result.kept.map((row) => row.reason), ['client-edited', 'client-edited']);
      assert.deepEqual(fileBytes(cmsFile(root, 'products.json')), before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const { root, store } = boot(catalog);
  try {
    rmSync(cmsFile(root, 'catalog-seed.json'));
    const before = fileBytes(cmsFile(root, 'products.json'));
    const next = harborCatalog([
      product('A', 'Wool blanket', 121, 1),
      product('B', 'Linen towel', 81, 2),
      product('F', 'Glass pitcher', 60, 6),
    ]);
    const result = reseedCatalog({ dataPath: root, store, catalog: next, now: NOW });
    const after = readJson(cmsFile(root, 'products.json'));
    assert.equal(result.reseeded, true);
    assert.equal(result.added, 1);
    assert.equal(result.updated, 0);
    assert.deepEqual(result.kept, [
      { id: 'A', reason: 'client-edited' },
      { id: 'B', reason: 'client-edited' },
    ]);
    assert.equal(rowJson(after, 'A'), rowJson(JSON.parse(before.toString('utf8')), 'A'));
    assert.equal(rowJson(after, 'B'), rowJson(JSON.parse(before.toString('utf8')), 'B'));
    assert.equal(after.find((row) => row.id === 'F').name, 'Glass pitcher');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
