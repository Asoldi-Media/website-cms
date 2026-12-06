// Related products: a manual list, then products bought in the same paid order, then the old
// same-category list only when the caller has no orders at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { forProduct, recommendationsForProduct } from '../server/recommendations.js';
import { fillRelated, makeContext, relatedProducts } from '../server/ssr-fill.js';

/** The related list as it was before co-purchase: named ids, else the same category. */
function relatedBefore(product, products, { limit = 4, ids = null } = {}) {
  const compact = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const others = (products || []).filter((row) => String(row.id) !== String(product?.id));
  const named = ids || product?.relatedIds;
  if (Array.isArray(named) && named.length) {
    const byId = new Map(others.map((row) => [String(row.id), row]));
    return named.map((id) => byId.get(String(id))).filter(Boolean).slice(0, limit);
  }
  const category = compact(product?.categoryId);
  return others.filter((row) => category && compact(row.categoryId) === category).slice(0, limit);
}

const saw = { id: 'saw', name: 'Hand saw', status: 'active', categoryId: 'tools', price: 200 };
const wedge = { id: 'wedge', name: 'Splitting wedge', status: 'active', categoryId: 'tools', price: 80 };
const plane = { id: 'plane', name: 'Block plane', status: 'active', categoryId: 'tools', price: 300 };
const draft = { id: 'draft', name: 'Hidden chisel', status: 'draft', categoryId: 'tools', price: 50 };
const other = { id: 'oil', name: 'Linseed oil', status: 'active', categoryId: 'finish', price: 40 };
const products = [saw, wedge, plane, draft, other];

function paid(id, productIds, extra = {}) {
  return {
    id,
    number: `W-${id}`,
    source: 'web',
    status: 'new',
    paymentStatus: 'paid',
    lines: productIds.map((productId) => ({ productId, quantity: 1 })),
    ...extra,
  };
}

const orders = [
  paid('1', ['saw', 'wedge', 'wedge']),
  paid('2', ['saw', 'wedge']),
  paid('3', ['saw', 'plane']),
  paid('4', ['saw', 'draft', 'missing']),
  paid('5', ['saw', 'plane'], { paymentStatus: 'pending' }),
];

function ids(rows) {
  return rows.map((row) => row.id);
}

test('the filler and the shared function are the same', () => {
  assert.equal(forProduct, recommendationsForProduct);
});

test('no manual list and no order history matches the previous category list', () => {
  const before = ids(relatedBefore(saw, products));
  assert.deepEqual(ids(relatedProducts(saw, products)), before);
  assert.deepEqual(ids(relatedProducts(saw, products, { orders: [] })), before);
  assert.deepEqual(ids(recommendationsForProduct(saw, products, [])), []);
  const html = '<div data-cms-slot="product.related"><article data-cms-slot="listing.item"><span data-cms-slot="listing.item.name">demo</span></article></div>';
  const filled = fillRelated(html, { product: saw, products, categories: [], ctx: makeContext({ site: { language: 'nb' } }) });
  for (const name of relatedBefore(saw, products).map((row) => row.name)) assert.ok(filled.includes(name));
  assert.equal(filled.includes(saw.name), false);
});

test('five orders rank the co-purchased product first and skip self, unpublished and dead ids', () => {
  const ranked = relatedProducts(saw, products, { orders });
  assert.deepEqual(ids(ranked), ['wedge', 'plane']);
  assert.equal(ids(ranked).includes('saw'), false);
  assert.equal(ids(ranked).includes('draft'), false);
  assert.equal(ids(ranked).includes('missing'), false);
});

test('equal counts keep name then id order, and limit cuts the list', () => {
  const birchA = { id: 'a', name: 'Birch mallet', status: 'active', categoryId: 'tools' };
  const birchB = { id: 'b', name: 'Birch mallet', status: 'active', categoryId: 'tools' };
  const cedar = { id: 'c', name: 'Cedar mallet', status: 'active', categoryId: 'tools' };
  const subject = { id: 'bench', name: 'Work bench', status: 'active', categoryId: 'tools' };
  const rows = [subject, birchB, cedar, birchA];
  const history = [
    paid('t1', ['bench', 'b']),
    paid('t2', ['bench', 'a']),
    paid('t3', ['bench', 'c']),
  ];
  assert.deepEqual(ids(relatedProducts(subject, rows, { orders: history })), ['a', 'b', 'c']);
  assert.deepEqual(ids(relatedProducts(subject, rows, { orders: history, limit: 1 })), ['a']);
});

test('a manual list wins and drops dead, self and unpublished ids', () => {
  const named = { ...saw, relatedIds: ['missing', 'saw', 'draft', 'plane', 'wedge'] };
  const ranked = relatedProducts(named, products, { orders });
  assert.deepEqual(ids(ranked), ['plane', 'wedge']);
});

test('orders that share nothing do not fall back to the category', () => {
  const alone = [paid('z', ['oil'])];
  assert.deepEqual(relatedProducts(saw, products, { orders: alone }), []);
});
