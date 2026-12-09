// Stored product fields, handles, the public catalog and the admin save.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEvents, eventsPath } from '../server/events.js';
import {
  assignHandles,
  normalizeProduct,
  pruneProductRefs,
  publicProduct,
  queryCatalog,
  slugifyHandle,
  validateProductInput,
} from '../server/catalog.js';
import { createStore } from '../server/store.js';
import { isBuyable, variantPricing } from '../server/shop/product.js';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

const fixture = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/products/${name}`, import.meta.url)), 'utf8');

function tempStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-product-v2-'));
  return { dir, store: createStore(dir) };
}

test('normalizeProduct defaults, limits and both mirrors', () => {
  const thin = normalizeProduct({ id: '1', name: 'Hat' });
  assert.equal(thin.status, 'active');
  assert.equal(thin.handle, '');
  assert.deepEqual(thin.handleHistory, []);
  assert.deepEqual(thin.images, []);
  assert.equal(thin.imageUrl, '');
  assert.deepEqual(thin.categoryIds, []);
  assert.deepEqual(thin.collectionIds, []);
  assert.deepEqual(thin.tags, []);
  assert.deepEqual(thin.relatedIds, []);
  assert.deepEqual(thin.upsellIds, []);
  assert.deepEqual(thin.crossSellIds, []);
  assert.deepEqual(thin.custom, {});
  assert.equal(thin.availability, 'in_stock');
  assert.equal(thin.availableFrom, '');
  assert.deepEqual(thin.seo, { title: '', description: '', ogImage: '', noindex: false });
  assert.equal(thin.priceLabel, '');
  assert.equal(thin.plan, null);
  assert.deepEqual(thin.modifierGroups, []);
  assert.deepEqual(thin.translations, {});
  assert.equal(thin.description, '');

  const mirrored = normalizeProduct({
    id: '2',
    name: 'Vase',
    imageUrl: '/uploads/vase.jpg',
    categoryId: 'c1',
    status: 'nope',
    availability: 'later',
    tags: 'Ull, ull, ny',
    relatedIds: ['2', 'other', 'other'],
    custom: { 'bad key': 1, material: 'Ull', nested: { ok: true, drop: { a: 1 } }, list: ['a', 2, false] },
    seo: { title: 't', description: '<b>d</b>', ogImage: 'javascript:alert(1)', noindex: true },
    priceLabel: '<b>fra 10</b>',
    translations: { en: { name: '<i>Vase</i>', description: '<script>x</script><p>Hi</p>' }, 'EN': { name: 'no' } },
    modifierGroups: [{ id: 'bad id', name: 'x', options: [] }, { id: 'saus', name: 'Saus', min: 2, max: 1, options: [{ id: 'h', name: 'Hvit', price: '10' }, { id: '', name: 'drop' }] }],
    plan: { interval: 'week', ctaMode: 'buy', features: [{ text: '', included: true }, { text: 'Fem', included: true }], ctaUrl: 'javascript:alert(1)' },
  });
  assert.equal(mirrored.status, 'active');
  assert.equal(mirrored.availability, 'in_stock');
  assert.equal(mirrored.imageUrl, '/uploads/vase.jpg');
  assert.deepEqual(mirrored.images, [{ url: '/uploads/vase.jpg', alt: '' }]);
  assert.deepEqual(mirrored.categoryIds, ['c1']);
  assert.equal(mirrored.categoryId, 'c1');
  assert.deepEqual(mirrored.tags, ['ull', 'ny']);
  assert.deepEqual(mirrored.relatedIds, ['other']);
  assert.deepEqual(mirrored.custom, { material: 'Ull', nested: { ok: true }, list: ['a', 2] });
  assert.equal(mirrored.seo.ogImage, '');
  assert.equal(mirrored.seo.description, 'd');
  assert.equal(mirrored.priceLabel, 'fra 10');
  assert.equal(mirrored.translations.en.name, 'Vase');
  assert.match(mirrored.translations.en.description, /<p>Hi<\/p>/);
  assert.equal(mirrored.translations.EN, undefined);
  assert.equal(mirrored.modifierGroups.length, 1);
  assert.equal(mirrored.modifierGroups[0].max, 2);
  assert.deepEqual(mirrored.modifierGroups[0].options, [{ id: 'h', name: 'Hvit', price: 10 }]);
  assert.equal(mirrored.plan.interval, '');
  assert.equal(mirrored.plan.ctaMode, 'contact');
  assert.equal(mirrored.plan.ctaUrl, '');
  assert.deepEqual(mirrored.plan.features, [{ text: 'Fem', included: true }]);

  const fromImages = normalizeProduct({
    id: '3',
    name: 'Bilde',
    imageUrl: '/old.jpg',
    images: [{ url: 'https://example.com/a.jpg', alt: '<b>A</b>', width: 10, height: 0 }, { url: 'javascript:alert(1)', alt: 'x' }],
    categoryIds: ['c2', 'c2', 'c3'],
    categoryId: 'old',
  });
  assert.equal(fromImages.imageUrl, 'https://example.com/a.jpg');
  assert.equal(fromImages.images[0].alt, 'A');
  assert.equal(fromImages.images[0].width, 10);
  assert.equal(fromImages.images[0].height, undefined);
  assert.equal(fromImages.images.length, 1);
  assert.deepEqual(fromImages.categoryIds, ['c2', 'c3']);
  assert.equal(fromImages.categoryId, 'c2');

  const many = normalizeProduct({
    id: '4',
    name: 'Mange',
    images: Array.from({ length: 25 }, (_n, i) => ({ url: `https://example.com/${i}.jpg`, alt: '' })),
    tags: Array.from({ length: 40 }, (_n, i) => `tag${i}`),
    relatedIds: Array.from({ length: 25 }, (_n, i) => `p${i}`),
    handle: 'X'.repeat(100),
    handleHistory: Array.from({ length: 12 }, (_n, i) => `old-${i}`),
    seo: { title: 't'.repeat(90), description: 'd'.repeat(400) },
  });
  assert.equal(many.images.length, 20);
  assert.equal(many.tags.length, 30);
  assert.equal(many.relatedIds.length, 20);
  assert.equal(many.handle.length <= 80, true);
  assert.equal(many.handleHistory.length, 10);
  assert.equal(many.handleHistory.at(-1), 'old-11');
  assert.equal(many.seo.title.length, 70);
  assert.equal(many.seo.description.length, 320);
  assert.equal(slugifyHandle('Bløtkake & Ost Ål'), 'blotkake-ost-al');
});

test('validateProductInput rejects the documented limits and unknown enums', () => {
  assert.equal(validateProductInput({ name: 'Ok' }), null);
  assert.equal(validateProductInput({ images: Array.from({ length: 21 }, () => ({})) }).field, 'images');
  assert.equal(validateProductInput({ tags: Array.from({ length: 31 }, (_n, i) => `t${i}`) }).field, 'tags');
  assert.equal(validateProductInput({ seo: { title: 't'.repeat(71) } }).field, 'seo.title');
  assert.equal(validateProductInput({ seo: { description: 'd'.repeat(321) } }).field, 'seo.description');
  assert.equal(validateProductInput({ status: 'archived' }).field, 'status');
  assert.equal(validateProductInput({ availability: 'soon' }).field, 'availability');
});

test('handles stay unique, a rename does not move the handle, and history keeps the ten newest', () => {
  const { dir, store } = tempStore();
  try {
    const first = store.createProduct({ name: 'Bløtkake & Ost Ål', price: 10 });
    const second = store.createProduct({ name: 'Bløtkake & Ost Ål', price: 11 });
    assert.equal(first.product.handle, 'blotkake-ost-al');
    assert.equal(second.product.handle, 'blotkake-ost-al-2');
    assert.equal(store.isHandleAvailable('blotkake-ost-al', second.product.id), false);
    assert.equal(store.suggestHandle('blotkake-ost-al', second.product.id), 'blotkake-ost-al-2');
    const renamed = store.updateProduct(first.product.id, { name: 'Annet navn' });
    assert.equal(renamed.product.handle, 'blotkake-ost-al');
    const taken = store.updateProduct(second.product.id, { handle: 'blotkake-ost-al' });
    assert.equal(taken.ok, false);
    assert.equal(taken.code, 'handle-taken');
    assert.equal(taken.suggestion, 'blotkake-ost-al-2');
    const invalid = store.updateProduct(first.product.id, { handle: '!!!' });
    assert.equal(invalid.code, 'handle-invalid');
    let current = first.product.id;
    let handle = first.product.handle;
    for (let n = 1; n <= 12; n += 1) {
      const next = `steg-${n}`;
      const saved = store.updateProduct(current, { handle: next });
      assert.equal(saved.ok, true, saved.error);
      handle = saved.product.handle;
    }
    const history = store.getProductById(current).handleHistory;
    assert.equal(history.length, 10);
    assert.equal(history.at(-1), 'steg-11');
    assert.equal(history.includes('blotkake-ost-al'), false);
    assert.equal(store.getProductById(current).handle, handle);
    // A handle made from a name never equals another product's id, on create or when handles are filled in.
    const byId = store.createProduct({ name: first.product.id, price: 12 });
    assert.notEqual(byId.product.handle, first.product.id);
    const filled = assignHandles([{ id: 'genser-bla', name: 'Genser', handle: '' }, { id: 'p2', name: 'Genser blå', handle: '' }]);
    assert.equal(filled[0].handle, 'genser');
    assert.equal(filled[1].handle, 'genser-bla-2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy image and category writes keep the mirror, and a deleted category leaves the rest', () => {
  const { dir, store } = tempStore();
  try {
    const a = store.createCategory({ name: 'A' }).category;
    const b = store.createCategory({ name: 'B' }).category;
    const created = store.createProduct({ name: 'Vare', price: 5, imageUrl: 'https://example.com/1.jpg', categoryId: a.id });
    assert.deepEqual(created.product.images, [{ url: 'https://example.com/1.jpg', alt: '' }]);
    const extra = store.updateProduct(created.product.id, { images: [{ url: 'https://example.com/1.jpg', alt: 'en' }, { url: 'https://example.com/2.jpg', alt: 'to' }], categoryIds: [a.id, b.id] });
    const replaced = store.updateProduct(extra.product.id, { imageUrl: 'https://example.com/3.jpg' });
    assert.equal(replaced.product.images[0].url, 'https://example.com/3.jpg');
    assert.equal(replaced.product.images[1].url, 'https://example.com/2.jpg');
    assert.equal(replaced.product.imageUrl, 'https://example.com/3.jpg');
    const cleared = store.updateProduct(replaced.product.id, { imageUrl: '' });
    assert.equal(cleared.product.images[0].url, 'https://example.com/2.jpg');
    const moved = store.updateProduct(cleared.product.id, { categoryId: b.id });
    assert.equal(moved.product.categoryId, b.id);
    assert.deepEqual(moved.product.categoryIds, [b.id]);
    const blocked = store.deleteCategory(b.id);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 409);
    assert.equal(store.deleteCategory(b.id, { moveTo: a.id }).ok, true);
    const after = store.getProductById(created.product.id);
    assert.deepEqual(after.categoryIds, [a.id]);
    assert.equal(after.categoryId, a.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a price label stays while the price stays, and goes when a save changes only the price', () => {
  const { dir, store } = tempStore();
  try {
    const created = store.createProduct({ name: 'Plan', productType: 'tiers', price: 1499, priceLabel: '1499,-/mnd', plan: { interval: 'month', ctaMode: 'contact' } });
    const id = created.product.id;
    assert.equal(store.updateProduct(id, { price: '1499', name: 'Plan' }).product.priceLabel, '1499,-/mnd');
    assert.equal(store.updateProduct(id, { price: 1599, priceLabel: '1599,-/mnd' }).product.priceLabel, '1599,-/mnd');
    const priced = store.updateProduct(id, { price: 1699 }).product;
    assert.equal(priced.priceLabel, '');
    assert.equal(priced.price, 1699);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dangling related ids are dropped on read, and a draft or a coming-soon product is not buyable', () => {
  const products = assignHandles([
    normalizeProduct({ id: 'a', name: 'A', price: 10, relatedIds: ['a', 'missing', 'b'], upsellIds: ['gone'] }),
    normalizeProduct({ id: 'b', name: 'B', price: 12 }),
  ]);
  const pruned = pruneProductRefs(products);
  assert.deepEqual(pruned[0].relatedIds, ['b']);
  assert.deepEqual(pruned[0].upsellIds, []);
  const draft = normalizeProduct({ id: 'd', name: 'D', price: 10, status: 'draft' });
  const soon = normalizeProduct({ id: 's', name: 'S', price: 10, availability: 'coming_soon' });
  const pre = normalizeProduct({ id: 'p', name: 'P', price: 10, availability: 'preorder' });
  assert.equal(isBuyable(draft), false);
  assert.equal(isBuyable(soon), false);
  assert.equal(isBuyable(pre), true);
  const contact = normalizeProduct({ id: 'c', name: 'C', price: 10, productType: 'tiers', plan: { ctaMode: 'contact', interval: 'month' } });
  assert.deepEqual(variantPricing(contact, null), { regular: null, price: null, onSale: false, beforePrice: null });
});

test('seedCatalog accepts nested categories, a catalogs list and meny', () => {
  const { dir, store } = tempStore();
  try {
    const seeded = store.seedCatalog({
      categories: [{ name: 'Mat', items: [{ name: 'Brød', price: 40 }] }],
      catalogs: [{ layout: 'meny', categories: [{ name: 'Lunsj', products: [{ title: 'Suppe', price: '89,-/mnd', description: '<script>x</script><p>Varm</p>' }] }] }],
    });
    assert.equal(seeded.seeded, true);
    const products = store.getAllProducts();
    const bread = products.find((product) => product.name === 'Brød');
    const soup = products.find((product) => product.name === 'Suppe');
    assert.equal(bread.categoryId, store.getAllCategories().find((category) => category.name === 'Mat').id);
    assert.equal(soup.productType, 'menu');
    assert.equal(soup.handle, 'suppe');
    assert.match(soup.id, /^seed-/);
    assert.equal(soup.description.includes('<script'), false);
    assert.match(soup.description, /<p>Varm<\/p>/);
    assert.equal(store.seedCatalog({ products: [{ name: 'Igjen', price: 1 }] }).seeded, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test('the public catalog hides drafts, searches, and a save round-trips with a product.updated event', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-catalog-api-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'products.json'), fixture('shop.products.json'));
  writeFileSync(path.join(root, 'cms', 'categories.json'), fixture('shop.categories.json'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'product-v2' });
  try {
    const headers = await login(cms.base);
    const json = { ...headers, 'Content-Type': 'application/json' };
    const legacy = await fetch(`${cms.base}/catalog`).then((res) => res.json());
    assert.deepEqual(Object.keys(legacy).sort(), ['catalogType', 'categories', 'checkout', 'name', 'products']);
    assert.equal(legacy.page, undefined);
    assert.ok(legacy.products.length > 0);
    const draft = await fetch(`${cms.base}/products`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Hemmelig', price: 50, status: 'draft', handle: 'hemmelig' }) }).then((res) => res.json());
    const again = await fetch(`${cms.base}/catalog`).then((res) => res.json());
    assert.equal(again.products.some((product) => product.id === draft.id || product.handle === 'hemmelig'), false);
    assert.equal((await fetch(`${cms.base}/catalog?q=hemmelig`)).status, 200);
    const queriedDraft = await fetch(`${cms.base}/catalog?q=hemmelig`).then((res) => res.json());
    assert.equal(queriedDraft.products.some((product) => product.id === draft.id), false);
    assert.equal((await fetch(`${cms.base}/products/hemmelig`)).status, 404);
    assert.equal((await fetch(`${cms.base}/products/${draft.id}`)).status, 404);
    const active = again.products[0];
    assert.equal((await fetch(`${cms.base}/products/${active.handle}`)).status, 200);
    assert.equal((await fetch(`${cms.base}/products/${active.id}`)).status, 200);
    const renamed = await fetch(`${cms.base}/products/${active.id}`, { method: 'PUT', headers: json, body: JSON.stringify({ handle: `${active.handle}-ny` }) });
    assert.equal(renamed.status, 200);
    assert.equal((await fetch(`${cms.base}/products/${active.handle}`)).status, 200);
    const cart = await fetch(`${cms.base}/cart/add`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ product: draft.id }) });
    assert.equal(cart.status, 404);

    const found = await fetch(`${cms.base}/catalog?q=boxer&sort=price-asc&page=2&limit=12`).then((res) => res.json());
    assert.equal(found.total, 19);
    assert.equal(found.pages, 2);
    assert.equal(found.page, 2);
    assert.deepEqual(found.products.map((product) => product.name), [
      'Boxer Bambus Grå', 'Gavesett sokker og boxer', 'Boxer Ull Svart', 'Boxer Ull Marine', 'Boxer Ull Grå', 'Boxer 3-pakning Classic', 'Bedriftsbestilling boxer',
    ]);
    const first = await fetch(`${cms.base}/catalog?q=boxer&sort=price-asc&page=1&limit=12`).then((res) => res.json());
    assert.deepEqual(first.products.slice(0, 3).map((product) => product.name), ['T-skjorte Basis Hvit', 'Boxer Classic Svart', 'Boxer Sport Svart']);
    const sokker = await fetch(`${cms.base}/catalog?category=c_sokker`).then((res) => res.json());
    assert.ok(sokker.products.every((product) => product.categoryId === 'c_sokker' || product.categoryIds.includes('c_sokker')));
    const boxer = sokker.facets.categories.find((row) => row.id === 'c_boxer');
    assert.equal(boxer.count, again.products.filter((product) => product.categoryId === 'c_boxer' || product.categoryIds.includes('c_boxer')).length);

    const other = await fetch(`${cms.base}/products`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Annen', price: 15 }) }).then((res) => res.json());
    const body = {
      name: 'Round',
      price: 120,
      status: 'active',
      handle: 'round-trip',
      description: '<p>Hei</p>',
      images: [{ url: 'https://example.com/a.jpg', alt: 'A', width: 10, height: 20 }],
      categoryIds: ['c_boxer'],
      collectionIds: ['col'],
      tags: ['Bomull', 'Nyhet'],
      relatedIds: [active.id, other.id],
      upsellIds: [active.id],
      crossSellIds: [],
      custom: { material: 'Ull' },
      availability: 'preorder',
      availableFrom: '2026-12-15',
      seo: { title: 'Tittel', description: 'Tekst', ogImage: 'https://example.com/og.jpg', noindex: true },
      priceLabel: 'fra 120',
      plan: { interval: 'month', highlight: true, badge: 'Pop', features: [{ text: 'Fem', included: true }], ctaMode: 'contact', ctaUrl: '' },
      modifierGroups: [{ id: 'saus', name: 'Saus', min: 0, max: 1, options: [{ id: 'hvit', name: 'Hvit', price: 10 }] }],
      translations: { en: { name: 'Round', subtitle: 'Soft', description: '<p>Hi</p>' } },
    };
    const before = parseEvents(readFileSync(eventsPath(root), 'utf8')).length;
    const saved = await fetch(`${cms.base}/products/${other.id}`, { method: 'PUT', headers: json, body: JSON.stringify(body) });
    assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()));
    const stored = (await fetch(`${cms.base}/products`, { headers }).then((res) => res.json())).find((product) => product.id === other.id);
    assert.equal(stored.handle, 'round-trip');
    assert.equal(stored.description, '<p>Hei</p>');
    assert.equal(stored.images[0].width, 10);
    assert.deepEqual(stored.tags, ['bomull', 'nyhet']);
    assert.deepEqual(stored.relatedIds, [active.id]);
    assert.deepEqual(stored.upsellIds, [active.id]);
    assert.deepEqual(stored.custom, { material: 'Ull' });
    assert.equal(stored.availability, 'preorder');
    assert.equal(stored.availableFrom, '2026-12-15');
    assert.equal(stored.seo.noindex, true);
    assert.equal(stored.priceLabel, 'fra 120');
    assert.equal(stored.plan.ctaMode, 'contact');
    assert.equal(stored.modifierGroups[0].options[0].price, 10);
    assert.equal(stored.translations.en.name, 'Round');
    assert.equal(publicProduct(stored).custom, undefined);
    const events = parseEvents(readFileSync(eventsPath(root), 'utf8')).slice(before);
    const updated = events.filter((event) => event.type === 'product.updated');
    assert.equal(updated.length, 1);
    assert.equal(updated[0].data.productId, other.id);
    assert.equal(updated[0].data.handle, 'round-trip');
    assert.ok(updated[0].data.changed.includes('name'));

    for (const [field, value] of [
      ['images', Array.from({ length: 21 }, () => ({ url: 'https://example.com/x.jpg' }))],
      ['tags', Array.from({ length: 31 }, (_n, i) => `t${i}`)],
      ['seo', { title: 't'.repeat(71) }],
      ['seo', { description: 'd'.repeat(321) }],
      ['status', 'archived'],
      ['availability', 'soon'],
    ]) {
      const refused = await fetch(`${cms.base}/products/${other.id}`, { method: 'PUT', headers: json, body: JSON.stringify({ [field]: value }) });
      assert.equal(refused.status, 400, field);
      assert.ok((await refused.json()).field);
    }
    const clash = await fetch(`${cms.base}/products/${draft.id}`, { method: 'PUT', headers: json, body: JSON.stringify({ handle: 'round-trip' }) });
    assert.equal(clash.status, 409);
    const clashBody = await clash.json();
    assert.equal(clashBody.code, 'handle-taken');
    assert.ok(clashBody.suggestion);
    const check = await fetch(`${cms.base}/products/${draft.id}/handle-check?handle=round-trip`, { headers });
    assert.equal(check.status, 200);
    const checkBody = await check.json();
    assert.equal(checkBody.available, false);
    assert.equal(checkBody.handle, 'round-trip');
    assert.equal((await fetch(`${cms.base}/products/${draft.id}/handle-check?handle=!!!`, { headers })).status, 400);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a nested catalog query does not throw, and a following catalog request still answers', async () => {
  assert.doesNotThrow(() => queryCatalog([{ id: 'a', name: 'A', handle: 'a', status: 'active', price: 10, categoryIds: [], tags: [] }], [], { q: { toString: 'x' }, page: { toString: 'x' } }));
  const root = mkdtempSync(path.join(tmpdir(), 'cms-query-crash-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'products.json'), fixture('shop.products.json'));
  writeFileSync(path.join(root, 'cms', 'categories.json'), fixture('shop.categories.json'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'query-crash' });
  try {
    const headers = await login(cms.base);
    const queries = [
      'q[toString]=x', 'category[toString]=x', 'collection[toString]=x', 'tag[toString]=x',
      'page[toString]=x', 'limit[toString]=x', 'sort[toString]=x', 'q=boxer', 'q[]=boxer&q[]=x', 'page[]=2',
    ];
    for (const query of queries) {
      const res = await fetch(`${cms.base}/catalog?${query}`);
      assert.equal(res.status, 200, query);
      await res.json();
    }
    const searched = await fetch(`${cms.base}/catalog?q[]=boxer&q[]=x`).then((res) => res.json());
    assert.equal(searched.total, 19);
    const paged = await fetch(`${cms.base}/catalog?q=boxer&sort=price-asc&page[]=2&limit=12`).then((res) => res.json());
    assert.equal(paged.page, 2);
    const legacyRes = await fetch(`${cms.base}/catalog`);
    assert.equal(legacyRes.status, 200);
    const legacy = await legacyRes.json();
    assert.deepEqual(Object.keys(legacy).sort(), ['catalogType', 'categories', 'checkout', 'name', 'products']);
    assert.equal(legacy.page, undefined);
    const json = { ...headers, 'Content-Type': 'application/json' };
    const holder = await fetch(`${cms.base}/products`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Holder', price: 10 }) });
    assert.equal(holder.status, 201);
    const holderId = (await holder.json()).id;
    const bodies = [
      { name: 'A', handle: { toString: 'x' } },
      { name: 'A', seo: { title: { toString: 'x' } } },
      { name: 'A', priceLabel: { toString: 'x' } },
      { name: 'A', tags: [{ toString: 'x' }] },
      { name: { toString: 'x' } },
      { name: 'A', description: { toString: 'x' } },
    ];
    for (const body of bodies) {
      const saved = await fetch(`${cms.base}/products`, { method: 'POST', headers: json, body: JSON.stringify(body) });
      assert.ok(saved.status === 201 || (saved.status >= 400 && saved.status < 500), `${saved.status} ${JSON.stringify(body)}`);
      await saved.json().catch(() => null);
    }
    // A field the product model does not clean yet still gets an answer instead of stopping the server.
    const unknownShape = await fetch(`${cms.base}/products`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'A', comparePrice: { toString: 'x' } }) });
    assert.ok(unknownShape.status === 201 || unknownShape.status >= 400, String(unknownShape.status));
    await unknownShape.json().catch(() => null);
    assert.equal((await fetch(`${cms.base}/catalog`)).status, 200);
    const put = await fetch(`${cms.base}/products/${holderId}`, { method: 'PUT', headers: json, body: JSON.stringify({ handle: { toString: 'x' } }) });
    assert.equal(put.status, 400);
    const handleCheck = await fetch(`${cms.base}/products/${holderId}/handle-check?handle[toString]=x`, { headers });
    assert.equal(handleCheck.status, 400);
    const again = await fetch(`${cms.base}/catalog`);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).page, undefined);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a draft is hidden on the shop pages, and a handle cannot copy another product id', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-draft-handle-'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'draft-handle' });
  try {
    const headers = await login(cms.base);
    const json = { ...headers, 'Content-Type': 'application/json' };
    const send = (path, body, method = 'POST') => fetch(`${cms.base}${path}`, { method, headers: json, body: JSON.stringify(body) });
    const draft = await send('/products', { name: 'Skjult vare', price: 55, status: 'draft', description: '<p>hemmelig</p>' }).then((res) => res.json());
    assert.equal((await fetch(`${cms.base}/products/skjult-vare`)).status, 404);
    const hidden = await fetch(`${cms.base}/shop/product/${draft.id}`);
    assert.equal(hidden.status, 404);
    assert.equal((await hidden.text()).includes('hemmelig'), false);
    assert.equal((await fetch(`${cms.base}/checkout?product=${encodeURIComponent(draft.id)}`)).status, 404);
    assert.equal((await fetch(`${cms.base}/shop/slots?product=${encodeURIComponent(draft.id)}&date=2026-12-01`)).status, 404);
    const cart = await fetch(`${cms.base}/cart/add`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ product: draft.id }) });
    assert.equal(cart.status, 404);
    const shown = await send(`/products/${draft.id}`, { status: 'active' }, 'PUT');
    assert.equal(shown.status, 200);
    const page = await fetch(`${cms.base}/shop/product/${draft.id}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Skjult vare/);

    const first = await send('/products', { name: 'En', price: 1 }).then((res) => res.json());
    const second = await send('/products', { name: 'To', price: 2 }).then((res) => res.json());
    const third = await send('/products', { name: 'Tre', price: 3 }).then((res) => res.json());
    const copied = await send(`/products/${third.id}`, { handle: second.id }, 'PUT');
    assert.equal(copied.status, 409);
    const copiedBody = await copied.json();
    assert.equal(copiedBody.code, 'handle-taken');
    assert.ok(copiedBody.suggestion);
    assert.equal((await fetch(`${cms.base}/products/${second.id}`).then((res) => res.json())).id, second.id);
    const taken = await send('/products', { name: 'Fire', price: 4, handle: first.handle });
    assert.equal(taken.status, 409);
    assert.equal((await taken.json()).code, 'handle-taken');
    const sameA = await send('/products', { name: 'Samme navn', price: 5 }).then((res) => res.json());
    const sameB = await send('/products', { name: 'Samme navn', price: 6 }).then((res) => res.json());
    assert.equal(sameA.handle, 'samme-navn');
    assert.equal(sameB.handle, 'samme-navn-2');
    const check = await fetch(`${cms.base}/products/${first.id}/handle-check?handle=${encodeURIComponent(second.id)}`, { headers }).then((res) => res.json());
    assert.equal(check.available, false);
    assert.ok(check.suggestion);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a review for a draft product is refused, a page number that is not finite is page 1, and a long price text parses fast', async () => {
  const { queryCatalog, parseDisplayPrice, normalizeProduct } = await import('../server/catalog.js');
  const list = [normalizeProduct({ id: 'a', name: 'A', price: 1 })];
  for (const page of ['Infinity', '1e400', '-5', 'x']) assert.equal(queryCatalog(list, [], { page }).page, 1);
  const started = Date.now();
  parseDisplayPrice('1a'.repeat(50000));
  assert.ok(Date.now() - started < 1000);
  assert.equal(normalizeProduct({ id: 't', name: 'Plan', productType: 'tiers', price: 1499, plan: { ctaMode: 'buy', interval: 'month' } }).kind, 'subscription');
  assert.equal(normalizeProduct({ id: 't', name: 'Plan', productType: 'tiers', price: 1499, plan: { ctaMode: 'contact', interval: 'month' } }).kind, 'service');
  const root = mkdtempSync(path.join(tmpdir(), 'cms-draft-review-'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'draft-review' });
  try {
    const headers = await login(cms.base);
    const json = { ...headers, 'Content-Type': 'application/json' };
    const draft = await fetch(`${cms.base}/products`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Utkast', price: 5, status: 'draft', reviewsEnabled: true }) }).then((res) => res.json());
    const review = await fetch(`${cms.base}/reviews`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: draft.id, rating: 5, name: 'A', email: 'a@example.com', text: 'Bra vare' }) });
    assert.equal(review.status, 404);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});
