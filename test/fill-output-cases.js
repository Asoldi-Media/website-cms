// Fixed inputs for the fill snapshots. Invented shop, one clock, the same pad the speed check uses.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { padHtml } from '../scripts/perf-fill-check.mjs';
import { normalizeProduct, publicProduct } from '../server/catalog.js';
import { applyHead } from '../server/seo-head.js';
import { makeContext, fillPage, fillPost, fillProduct } from '../server/ssr-fill.js';

const SHELLS = fileURLToPath(new URL('./fixtures/shells/stamped/', import.meta.url));
const shell = (name) => readFileSync(`${SHELLS}${name}`, 'utf8').replace(/\r\n/g, '\n');

export const SNAPSHOT_BYTES = 40 * 1024;
export const NOW = Date.parse('2026-06-01T09:00:00.000Z');
const STAMP = '2026-06-01T09:00:00.000Z';

export const HEAD = {
  title: 'Example Market item',
  description: 'A made-up line for the example market.',
  robots: 'index,follow',
  ogTags: [
    { property: 'og:title', content: 'Example Market item' },
    { property: 'og:description', content: 'A made-up line for the example market.' },
  ],
};

const mk = (raw) => publicProduct(normalizeProduct({ ...raw, createdAt: STAMP, updatedAt: STAMP }));

const categories = [
  { id: 'bowls', name: 'Bowls', sortOrder: 1 },
  { id: 'linen', name: 'Linen', sortOrder: 2 },
  { id: 'pantry', name: 'Pantry', sortOrder: 3 },
];

const products = [
  ['Cedar Bowl', 'cedar-bowl', 'bowls'],
  ['Ash Plate', 'ash-plate', 'linen'],
  ['Oak Cup', 'oak-cup', 'pantry'],
  ['Birch Tray', 'birch-tray', 'bowls'],
  ['Linen Napkin', 'linen-napkin', 'linen'],
  ['Wool Runner', 'wool-runner', 'pantry'],
  ['Cotton Cloth', 'cotton-cloth', 'bowls'],
  ['Hemp Sack', 'hemp-sack', 'linen'],
  ['Rye Tin', 'rye-tin', 'pantry'],
  ['Oat Jar', 'oat-jar', 'bowls'],
  ['Honey Pot', 'honey-pot', 'linen'],
  ['Salt Crock', 'salt-crock', 'pantry'],
].map(([name, id, categoryId], index) => mk({
  id,
  name,
  price: 40 + index * 15,
  stockQty: 8,
  productType: 'menu',
  status: 'active',
  subtitle: 'Example Market',
  description: '<p>A made-up item on the example market table.</p>',
  allergens: 'None listed',
  categoryId,
}));

const posts = [
  ['Market Morning', 'market-morning', '2026-06-01T08:00:00.000Z'],
  ['Linen Care', 'linen-care', '2026-05-02T08:00:00.000Z'],
  ['Pantry Notes', 'pantry-notes', '2026-04-03T08:00:00.000Z'],
  ['Winter Stores', 'winter-stores', '2026-03-04T08:00:00.000Z'],
  ['Table Setting', 'table-setting', '2026-02-05T08:00:00.000Z'],
  ['Harbour Bread', 'harbour-bread', '2026-01-06T08:00:00.000Z'],
].map(([title, slug, publishedAt]) => ({
  title,
  slug,
  id: slug,
  authorName: 'Example Editor',
  status: 'published',
  excerpt: 'Notes from the example market.',
  publishedAt,
  blocks: [{ type: 'text', text: 'Body text for the example market.' }],
}));

const plans = [
  mk({ id: 'plan-a', name: 'Weekday bowl', price: 120, included: ['One refill'], productType: 'tiers' }),
  mk({ id: 'plan-b', name: 'Weekend bowl', price: 80, comparePrice: '140', included: ['Linen napkin'], productType: 'tiers' }),
];

function contextFor(api, extra = {}) {
  const catalogType = extra.catalogType || 'menu';
  return api.makeContext({
    site: { name: 'Example Market', language: 'nb', locale: 'nb-NO', currency: 'NOK' },
    routes: {
      product: '/produkter/:slug',
      cart: '/handlekurv',
      blogPost: '/blogg/:slug',
      productIndex: '/produkter',
      blogIndex: '/blogg',
    },
    catalog: { catalogType },
  }, {
    shopMode: extra.shopMode || 'sell',
    catalogType,
    cart: extra.cart || { count: 2, total: 80 },
    fragments: extra.fragments || {},
    pageTitle: extra.pageTitle || '',
    now: NOW,
  });
}

function sourceHtml(api, entry) {
  const pad = entry.pad === true || (entry.pad !== false && !entry.headOnly);
  return pad ? api.padHtml(entry.html, SNAPSHOT_BYTES) : entry.html;
}

function fillEntry(api, entry, html) {
  const ctx = contextFor(api, entry.extra);
  const list = entry.products || products;
  const product = entry.product || list[0];
  if (entry.kind === 'product') return api.fillProduct(html, { product, products: list, categories, ctx }).html;
  if (entry.kind === 'blog-post') return api.fillPost(html, { post: posts[0], posts, products: list, categories, ctx }).html;
  if (entry.kind === 'pricing') return api.fillPage(html, { kind: 'other', products: plans, categories, ctx }).html;
  const pageKind = entry.kind === 'blog-listing' ? 'blog-index' : entry.kind === 'product-listing' ? 'product-index' : entry.kind;
  return api.fillPage(html, { kind: pageKind, products: list, posts, categories, ctx }).html;
}

const workApi = { applyHead, fillProduct, fillPost, fillPage, makeContext, padHtml };

/** Fill `entry` with `api` (this tree, or the base tree when checking snapshots). */
export function renderWith(api, entry) {
  const html = sourceHtml(api, entry);
  return api.applyHead(entry.headOnly ? html : fillEntry(api, entry, html), HEAD);
}

/** The page the speed check fills, then the head tags. */
export function renderCase(entry) {
  return renderWith(workApi, entry);
}

const doc = (body) => `<!doctype html><html><head><title>Old</title></head><body>${body}</body></html>`;
const normalProduct = { ...products[0], productType: 'normal' };
const compared = { ...products[0], relatedIds: ['ash-plate', 'oak-cup', 'birch-tray', 'linen-napkin'] };
const relatedCard = '<a data-cms-slot="listing.item" href="/item"><img data-cms-slot="listing.item.image" alt=""><span data-cms-slot="listing.item.name">n</span><span data-cms-slot="listing.item.price">1</span></a>';

/** One case at its own length and the same case padded to the snapshot size. */
function bothSizes(entry) {
  return [entry, { ...entry, name: `${entry.name}-pad`, pad: true }];
}

const priceRow = (label) => doc(`<div class="row"><span data-cms-slot="product.price">1</span>${label}</div>`);

/**
 * A "Før ..." label that another fill stage edits inside: a missing pinned item, a pinned item holding a struck price,
 * an empty listing. Once that edit is made the label is a struck price and goes; before it, the label is too long
 * or too wide to count.
 */
function labelInsideCases() {
  const labels = [
    ['compare-label-missing-item', '<span class="was">Før 499,-<span data-cms-item="product:gone"><i></i><i></i><i></i></span></span>'],
    ['compare-label-missing-item-long', '<span class="was">Før 499,- <span data-cms-item="product:gone">a long demo text that makes this label far too long to count</span></span>'],
    ['compare-label-pinned-strike', '<span class="was">Før 499,- <span data-cms-item="product:ash-plate"><s>kr 99</s></span></span>'],
    ['compare-label-empty-listing', '<span class="was">Før 499,-<ul data-cms-listing="source=catalog&ids=nope"><li data-cms-slot="listing.item">x</li></ul></span>'],
    ['compare-label-empty-posts', '<span class="was">Før 499,-<ul data-cms-listing="source=posts&tag=none&hide=empty"><li data-cms-slot="listing.item">x</li></ul></span>'],
    ['compare-label-pinned-direct', '<span data-cms-item="product:ash-plate">Før 499,- <s>kr 99</s></span>'],
  ];
  return labels.flatMap(([name, label]) => bothSizes({
    name,
    kind: 'product',
    pad: false,
    product: normalProduct,
    extra: { catalogType: 'normal' },
    html: priceRow(label),
  }));
}

/** Stamped shells, each speed-check page kind, and heads whose cut is not obvious. */
export function outputCases() {
  return [
    { name: 'product', kind: 'product', html: shell('product-page.html') },
    { name: 'product-listing', kind: 'product-listing', html: shell('menu-index.html') },
    { name: 'blog-post', kind: 'blog-post', html: shell('blog-post.html') },
    { name: 'blog-listing', kind: 'blog-listing', html: shell('blog-index.html') },
    { name: 'menu', kind: 'menu', html: shell('menu-index.html') },
    { name: 'pricing', kind: 'pricing', html: shell('pricing.html') },
    {
      name: 'head-no-body',
      headOnly: true,
      html: '<!doctype html><title>Old title</title><meta name="description" content="old"><p>Kept paragraph</p><svg><title>icon</title></svg>',
    },
    {
      name: 'head-in-script',
      headOnly: true,
      html: '<html><head><script>var label = "<title>keep</title><body>";</script><title>Old title</title></head><body><p>Kept paragraph</p></body></html>',
    },
    {
      name: 'head-in-comment',
      headOnly: true,
      html: '<html><head><!-- <head><title>keep</title></head><body> --><title>Old title</title></head><body><p>Kept paragraph</p></body></html>',
    },
    {
      name: 'head-uppercase',
      headOnly: true,
      html: '<HTML><HEAD><TITLE>Old title</TITLE><META NAME="description" CONTENT="old"></HEAD><BODY><P>Kept paragraph</P></BODY></HTML>',
    },
    ...bothSizes({
      name: 'when-product-name',
      kind: 'product',
      pad: false,
      product: normalProduct,
      extra: { catalogType: 'normal' },
      html: doc('<h1 data-cms-slot="product.name" data-cms-when="tiers">Demo</h1>'),
    }),
    ...bothSizes({
      name: 'when-page-title',
      kind: 'other',
      pad: false,
      extra: { catalogType: 'normal', pageTitle: 'Example table' },
      html: doc('<h1 data-cms-slot="page.title" data-cms-when="tiers">Demo</h1>'),
    }),
    ...bothSizes({
      name: 'when-cart-link',
      kind: 'other',
      pad: false,
      extra: { shopMode: 'display' },
      html: doc('<a data-cms-slot="cart.link" data-cms-when="sell" href="/old">Cart</a>'),
    }),
    ...bothSizes({
      name: 'when-cart-count',
      kind: 'other',
      pad: false,
      extra: { cart: { count: 0, total: null } },
      html: doc('<span data-cms-slot="cart.count" data-cms-when="sell" hidden>0</span>'),
    }),
    ...bothSizes({
      name: 'when-related',
      kind: 'product',
      pad: false,
      product: { ...normalProduct, relatedIds: ['ash-plate', 'oak-cup', 'birch-tray', 'linen-napkin'] },
      extra: { catalogType: 'normal' },
      html: doc(`<section data-cms-slot="product.related" data-cms-when="tiers"><a data-cms-slot="listing.item" href="/item"><span data-cms-slot="listing.item.name">n</span></a></section>`),
    }),
    ...bothSizes({
      name: 'when-listing-empty',
      kind: 'product-listing',
      pad: false,
      html: doc('<div data-cms-listing=""><a data-cms-slot="listing.item" href="/item"><span data-cms-slot="listing.item.name">n</span></a><p data-cms-slot="listing.empty" data-cms-when="all" hidden>None</p></div>'),
    }),
    ...bothSizes({
      name: 'when-pinned-missing',
      kind: 'other',
      pad: false,
      html: doc('<div data-cms-item="product:gone" data-cms-when="all" hidden><p>Missing</p></div>'),
    }),
    ...bothSizes({
      name: 'when-related-fragment',
      kind: 'product',
      pad: false,
      extra: { fragments: { related: '<span data-cms-slot="cart.count">9</span>' }, cart: { count: 4, total: 40 } },
      html: doc('<section data-cms-slot="product.related"></section>'),
    }),
    ...bothSizes({
      name: 'compare-price-badge',
      kind: 'product',
      pad: false,
      product: compared,
      html: doc(`<article><span data-cms-slot="product.price">1</span><div class="b"><span class="sale">Før 499,-</span>${'<i></i>'.repeat(25)}</div><section data-cms-slot="product.related">${relatedCard}</section></article>`),
    }),
    ...labelInsideCases(),
    ...bothSizes({
      name: 'head-cdata',
      headOnly: true,
      pad: false,
      html: '<html><head><title>Old</title><![CDATA[ x > <body> ]]><meta name="description" content="o"></head><body><p>Kept</p></body></html>',
    }),
    ...bothSizes({
      name: 'head-body-before-head',
      headOnly: true,
      pad: false,
      html: '<!doctype html><html><title>Old</title><body><p>x</p><head></body></html>',
    }),
    ...bothSizes({
      name: 'head-html-in-body',
      headOnly: true,
      pad: false,
      html: '<!doctype html><title>Old</title><body><div><html></div></body>',
    }),
    ...bothSizes({
      name: 'head-nested-head',
      headOnly: true,
      pad: false,
      html: '<html><head><title>Old</title><head></head><meta name="description" content="o"></html>',
    }),
  ];
}
