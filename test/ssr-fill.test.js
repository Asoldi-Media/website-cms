// Server-side fill: the stamped template pages come out with the entity's values and none of the template's demo text
// in bound slots, money follows the site's locale and price format, the compare-at price is only ever a real førpris,
// and nothing a person typed becomes markup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { indexHtml } from '../server/html-splice.js';
import { formatDate, formatMoney, parseAmount, plainSpaces } from '../server/format.js';
import { normalizeProduct } from '../server/catalog.js';
import { publicProduct } from '../server/catalog.js';
import { normalizeSiteSeed } from '../server/site-seed.js';
import {
  applyWhen,
  categoryHref,
  fillCart,
  fillListings,
  fillPage,
  fillPinnedItems,
  fillPost,
  fillProduct,
  fillRelated,
  makeContext,
  relatedProducts,
  selectItems,
} from '../server/ssr-fill.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const stamped = (name) => readFileSync(`${FIXTURES}shells/stamped/${name}`, 'utf8').split(String.fromCharCode(13) + '\n').join('\n');
const json = (name) => JSON.parse(readFileSync(`${FIXTURES}${name}`, 'utf8'));

const seedOf = (extra = {}) =>
  normalizeSiteSeed({
    version: 2,
    site: { name: 'Fjellbakeriet Test', language: 'nb', locale: 'nb-NO', currency: 'NOK' },
    routes: { product: '/produkter/:slug', cart: '/handlekurv', blogPost: '/blogg/:slug', productCategory: '/meny/:slug', productIndex: '/meny' },
    ...extra,
  });

const mk = (raw) => publicProduct(normalizeProduct(raw));
const ctxOf = (extra, seedExtra) => makeContext(seedOf(seedExtra), extra);

const CATEGORIES = [
  { id: 'c3', name: 'Dessert', sortOrder: 3 },
  { id: 'c1', name: 'Forrett', sortOrder: 1 },
  { id: 'c2', name: 'Hovedrett', sortOrder: 2 },
  { id: 'c4', name: 'Tom kategori', sortOrder: 4 },
];

const MENU = [
  mk({ id: 'suppe', name: 'Suppe', price: 89, categoryId: 'c1', productType: 'menu' }),
  mk({ id: 'biff', name: 'Biff', price: 249, salePrice: 199, categoryId: 'c2', productType: 'menu' }),
  mk({ id: 'fisk', name: 'Fisk', price: 219, categoryId: 'c2', productType: 'menu' }),
  mk({ id: 'kake', name: 'Kake', price: 79, categoryId: 'c3', soldOut: true, productType: 'menu' }),
  mk({ id: 'uten', name: 'Uten kategori', price: 10, productType: 'menu' }),
];

const slotElements = (html) => indexHtml(html).elements.filter((el) => el.attribs['data-cms-slot']);
const slotTexts = (html) => {
  const index = indexHtml(html);
  return index.elements.filter((el) => el.attribs['data-cms-slot']).map((el) => ({ slot: el.attribs['data-cms-slot'], hidden: 'hidden' in el.attribs, text: index.textOf(el), el }));
};
const textOfSlot = (html, slot) => slotTexts(html).filter((s) => s.slot === slot);

/** No visible bound slot still shows the template's demo text, and a hidden one is empty. */
function assertNoDemo(html, except = []) {
  for (const s of slotTexts(html)) {
    if (except.includes(s.slot)) continue;
    assert.doesNotMatch(s.text, /demo|før 499|kr 999|kr 1 499/i, `${s.slot} still shows demo text: ${s.text}`);
    // A zero cart badge and the empty-listing message keep their own text while hidden.
    if (s.hidden && !['cart.count', 'listing.empty'].includes(s.slot)) assert.equal(s.text, '', `${s.slot} is hidden but not empty`);
  }
}

test('a product page with variants gets the product and keeps no demo text in bound slots', () => {
  const product = mk({
    id: 'genser',
    name: 'Ullgenser <b>',
    subtitle: 'Varm',
    price: 199,
    imageUrl: '/media/genser.jpg',
    categoryId: 'klaer',
    description: '<p>Myk ull.</p><script>alert(1)</script>',
    included: ['Vaskeråd', 'Pose'],
    productType: 'normal',
    options: [{ name: 'Størrelse', values: 'S,M' }],
    variants: [
      { id: 's', optionValues: { Størrelse: 'S' }, price: 199, salePrice: 149 },
      { id: 'm', optionValues: { Størrelse: 'M' }, price: 229 },
    ],
  });
  const related = [mk({ id: 'lue', name: 'Lue', price: 99, categoryId: 'klaer', imageUrl: '/media/lue.jpg' }), mk({ id: 'sokk', name: 'Sokk', price: 59, categoryId: 'annet' })];
  const result = fillProduct(stamped('product-page.html'), { product, products: [product, ...related], categories: [{ id: 'klaer', name: 'Klær' }], ctx: ctxOf({ shopMode: 'sell', cart: { count: 3, total: 2397 } }) });
  const html = result.html;
  assertNoDemo(html);
  assert.equal(textOfSlot(html, 'product.name')[0].text, 'Ullgenser <b>');
  assert.match(html, /Ullgenser &lt;b&gt;/);
  assert.equal(plainSpaces(textOfSlot(html, 'product.price')[0].text), 'kr 149,00');
  assert.equal(plainSpaces(textOfSlot(html, 'product.comparePrice')[0].text), 'kr 199,00');
  assert.equal(textOfSlot(html, 'product.comparePrice')[0].hidden, false);
  assert.equal(textOfSlot(html, 'product.description')[0].text, 'Myk ull.');
  assert.doesNotMatch(html, /<script>alert/);
  assert.equal(textOfSlot(html, 'product.included')[0].text, 'Vaskeråd Pose');
  assert.equal(textOfSlot(html, 'product.category')[0].text, 'Klær');
  assert.match(html, /<img data-cms-slot="product.image" src="\/media\/genser.jpg" alt="Ullgenser &lt;b>">/);
  assert.doesNotMatch(html, /srcset|placeholder/);
  assert.match(html, /<a class="cta" data-cms-slot="product.cta" href="\/produkter\/genser">Kjøp<\/a>/);
  assert.equal(textOfSlot(html, 'product.subtitle')[0].text, 'Varm');
  // Related products: the same category, the product itself left out.
  const card = textOfSlot(html, 'listing.item.name');
  assert.deepEqual(card.map((s) => s.text), ['Lue']);
  assert.match(html, /<a class="card" data-cms-slot="listing.item" href="\/produkter\/lue">/);
  // Header cart badge and link.
  assert.equal(textOfSlot(html, 'cart.count')[0].text, '3');
  assert.match(html, /data-cms-slot="cart.link" href="\/handlekurv"/);
  assert.match(html, /<html lang="nb" data-cms-ssr="1">/);
  // Bytes outside the slots are the template's own.
  const original = stamped('product-page.html');
  assert.ok(html.includes(original.slice(original.indexOf('<meta charset'), original.indexOf('</head>'))));
  assert.ok(html.includes('<footer><p data-asoldi-text="footer.copy">Fjellbakeriet Test AS</p></footer>'));
});

test('an unknown product or post is notFound, never the first one', () => {
  const ctx = ctxOf();
  assert.deepEqual(fillProduct(stamped('product-page.html'), { product: null, products: MENU, ctx }), { notFound: true });
  assert.deepEqual(fillProduct(stamped('product-page.html'), { product: undefined, ctx }), { notFound: true });
  assert.deepEqual(fillPost(stamped('blog-post.html'), { post: null, posts: [{ id: '1', slug: 'a', title: 'A' }], ctx }), { notFound: true });
});

test('a menu with three categories is grouped in category order, with the static card removed', () => {
  const ctx = ctxOf({ shopMode: 'sell', catalogType: 'menu', pageTitle: 'Meny' });
  const { html } = fillPage(stamped('menu-index.html'), { kind: 'product-index', products: MENU, categories: CATEGORIES, ctx });
  assertNoDemo(html);
  const index = indexHtml(html);
  const groups = index.elements.filter((el) => el.attribs['data-cms-slot'] === 'listing.group');
  assert.equal(groups.length, 4, 'three categories with products plus the products without a category');
  const names = slotTexts(html).filter((s) => s.slot === 'listing.group.name');
  assert.deepEqual(names.map((s) => s.text), ['Forrett', 'Hovedrett', 'Dessert', '']);
  assert.equal(names[3].hidden, true, 'the group without a category has no heading');
  const itemsIn = (group) => index.descendants(group).filter((el) => el.attribs['data-cms-slot'] === 'listing.item.name').map((el) => index.textOf(el));
  assert.deepEqual(groups.map(itemsIn), [['Suppe'], ['Biff', 'Fisk'], ['Kake'], ['Uten kategori']]);
  assert.doesNotMatch(html, /Static demo card|Hardcoded dish|Second demo group|Demo Dish/);
  assert.doesNotMatch(html, /Tom kategori/, 'a category without products is not shown');
  assert.equal(textOfSlot(html, 'listing.empty')[0].hidden, true);
  // Sold out shown only on the sold out item; Biff is on sale with a førpris.
  assert.deepEqual(textOfSlot(html, 'listing.item.soldOut').map((s) => s.text), ['', '', '', 'Utsolgt', '']);
  assert.deepEqual(textOfSlot(html, 'listing.item.comparePrice').filter((s) => !s.hidden).map((s) => plainSpaces(s.text)), ['kr 249,00']);
  assert.doesNotMatch(html, /før 149/, 'the static compare-at text in the cards is gone');
  // Category links for the filter, built from the routes.
  assert.deepEqual([...html.matchAll(/<a class="chip" href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]), [
    ['/meny/c3', 'Dessert'],
    ['/meny/c1', 'Forrett'],
    ['/meny/c2', 'Hovedrett'],
  ]);
});

test('an empty listing shows the empty message and drops the groups', () => {
  const { html } = fillPage(stamped('menu-index.html'), { kind: 'product-index', products: [], categories: CATEGORIES, ctx: ctxOf() });
  assert.equal(textOfSlot(html, 'listing.empty')[0].hidden, false);
  assert.equal(textOfSlot(html, 'listing.group').length, 0);
  assert.match(html, /data-cms-listing-extra/, 'static extras stay when the listing has nothing to replace them');
});

test('a pricing page with three pinned cards hides the one whose product is missing', () => {
  const products = [mk({ id: 'plan-a', name: 'Gull', price: 1000, included: ['x', 'y'] }), mk({ id: 'plan-b', name: 'Sølv', price: 500, comparePrice: '999' })];
  const { html } = fillPage(stamped('pricing.html'), { kind: 'other', products, categories: [], ctx: ctxOf() });
  const index = indexHtml(html);
  const cards = index.elements.filter((el) => el.attribs['data-cms-item']);
  assert.equal(cards.length, 4);
  assert.deepEqual(cards.map((el) => 'hidden' in el.attribs), [false, false, true, false]);
  assert.equal(index.textOf(cards[2]), '', 'the hidden card keeps no demo text');
  assert.match(index.slice(cards[3].openStart, cards[3].end), /Kept demo plan/, 'data-cms-missing="keep" leaves the block');
  assert.deepEqual(textOfSlot(html, 'product.name').slice(0, 2).map((s) => s.text), ['Gull', 'Sølv']);
  assert.equal(plainSpaces(textOfSlot(html, 'product.price')[0].text), 'kr 1 000,00');
  assert.equal(textOfSlot(html, 'product.included')[0].text, 'x y');
  assert.match(html, /<ul data-cms-slot="product.included"><li>x<\/li><li>y<\/li><\/ul>/, 'a list slot that is a ul gets list items, not a nested list');
  assert.doesNotMatch(html, /Demo plan|før 199|kr 399|Velg/);
});

test('a blog post gets its title, author, date, body with images, and a cover from the first image', () => {
  const post = {
    id: 'p1',
    slug: 'hei-verden',
    title: 'Hei <i>verden</i>',
    authorName: 'Kari Test',
    publishedAt: '2026-10-05T10:00:00Z',
    blocks: [
      { type: 'text', text: '<p>Første avsnitt</p>' },
      { type: 'image', url: '/media/a.jpg', alt: 'Bilde A' },
      { type: 'image', url: 'javascript:alert(1)', alt: 'Dårlig' },
      { type: 'text', html: '<h2>Del to</h2><p onclick="x()">Tekst</p>' },
    ],
  };
  const { html } = fillPost(stamped('blog-post.html'), { post, ctx: ctxOf() });
  assertNoDemo(html);
  assert.equal(textOfSlot(html, 'post.title')[0].text, 'Hei <i>verden</i>');
  assert.match(html, /Hei &lt;i&gt;verden&lt;\/i&gt;/);
  assert.equal(textOfSlot(html, 'post.authorName')[0].text, 'Kari Test');
  assert.equal(textOfSlot(html, 'post.publishedAt')[0].text, formatDate('2026-10-05T10:00:00Z', { locale: 'nb-NO' }));
  const body = textOfSlot(html, 'post.body')[0].el;
  const bodyHtml = html.slice(body.innerStart, body.innerEnd);
  assert.equal(bodyHtml, '<p>Første avsnitt</p>\n<figure><img src="/media/a.jpg" alt="Bilde A"></figure>\n<h2>Del to</h2><p>Tekst</p>');
  assert.match(html, /<img data-cms-slot="post.featuredImage" src="\/media\/a.jpg" alt="Hei &lt;i>verden&lt;\/i>">/);
  assert.match(html, /data-cms-slot="post.href" href="\/blogg\/hei-verden"/);
  assert.equal(textOfSlot(html, 'post.excerpt')[0].text, 'Første avsnitt');
});

test('a blog index lists the posts newest as given, with dates and links from the routes', () => {
  const posts = [
    { id: '1', slug: 'en', title: 'En', excerpt: 'Utdrag en', publishedAt: '2026-10-01', featuredImage: '/media/en.jpg' },
    { id: '2', slug: 'to', title: 'To', blocks: [{ type: 'text', text: '<p>Fra blokk</p>' }], authorName: 'Ola' },
  ];
  const { html } = fillPage(stamped('blog-index.html'), { kind: 'blog-index', posts, ctx: ctxOf() });
  assertNoDemo(html);
  assert.deepEqual(textOfSlot(html, 'listing.item.name').map((s) => s.text), ['En', 'To']);
  assert.match(html, /<h2><a data-cms-slot="listing.item.href" href="\/blogg\/en">/);
  assert.deepEqual(textOfSlot(html, 'listing.item.excerpt').map((s) => s.text), ['Utdrag en', 'Fra blokk']);
  assert.deepEqual(textOfSlot(html, 'listing.item.author').map((s) => [s.hidden, s.text]), [[true, ''], [false, 'Ola']]);
  assert.equal(textOfSlot(html, 'listing.empty')[0].hidden, true);
  const none = fillPage(stamped('blog-index.html'), { kind: 'blog-index', posts: [], ctx: ctxOf() }).html;
  assert.equal(textOfSlot(none, 'listing.empty')[0].hidden, false);
});

test('money: the locale default, and the template price format when there is one', () => {
  const check = (value, options, expected) => assert.equal(plainSpaces(formatMoney(value, options)), expected);
  check(1299, { locale: 'nb-NO', currency: 'NOK' }, 'kr 1 299,00');
  check(1299, { locale: 'en-US', currency: 'USD' }, '$1,299.00');
  check(1299, { locale: 'nb-NO', currency: 'NOK', priceFormat: { symbol: 'kr', position: 'suffix', decimals: 0, thousands: 'space' } }, '1 299 kr');
  check(299, { locale: 'nb-NO', currency: 'NOK', priceFormat: { symbol: 'kr', position: 'prefix', decimals: 0, dash: true } }, 'kr 299,-');
  check(299.5, { locale: 'nb-NO', currency: 'NOK', priceFormat: { symbol: 'kr', position: 'prefix', dash: true } }, 'kr 299,50');
  check(1299, { locale: 'en-US', currency: 'USD', priceFormat: { symbol: '$', position: 'prefix', decimals: 2, thousands: 'comma' } }, '$ 1,299.00');
  check(1299.9, { locale: 'de-DE', currency: 'EUR', priceFormat: { position: 'suffix', decimals: 2, thousands: 'dot' } }, '1.299,90 €');
  check('1 299,50', { locale: 'nb-NO', currency: 'NOK' }, 'kr 1 299,50');
  check('fra 99', { locale: 'nb-NO', currency: 'NOK' }, 'fra 99');
  check(-5, { locale: 'en-US', currency: 'USD' }, '-$5.00');
  assert.ok(Number.isNaN(parseAmount('abc')));
  assert.equal(parseAmount('kr 99,-'), 99);
  assert.equal(parseAmount('1.299,50'), 1299.5);
  assert.equal(parseAmount('1,299.50'), 1299.5);
  // Through a page: the seed's locale and price format decide.
  const product = mk({ id: 'p', name: 'P', price: 1299 });
  const price = (seedExtra, siteExtra) => plainSpaces(textOfSlot(fillProduct(stamped('product-page.html'), { product, ctx: ctxOf({}, { ...seedExtra, site: { name: 'S', language: 'nb', ...siteExtra } }) }).html, 'product.price')[0].text);
  assert.equal(price({}, { locale: 'nb-NO', currency: 'NOK' }), 'kr 1 299,00');
  assert.equal(price({}, { locale: 'en-US', currency: 'USD', language: 'en' }), '$1,299.00');
  assert.equal(price({ shell: { file: 'x.html' }, theme: { priceFormat: { symbol: 'kr', position: 'suffix', decimals: 0 } } }, { locale: 'nb-NO', currency: 'NOK' }), '1 299 kr');
  assert.equal(price({ theme: { priceFormat: { symbol: 'kr', position: 'prefix', decimals: 0, dash: true } } }, { locale: 'nb-NO', currency: 'NOK' }), 'kr 1 299,-');
});

test('compare-at price: only a real førpris of a product on sale, and the template’s own is removed', () => {
  const onSale = mk({ id: 'sale', name: 'Sale', price: 500, salePrice: 400, comparePrice: '9999' });
  const plain = mk({ id: 'plain', name: 'Plain', price: 500, comparePrice: '9999' });
  const log = mk({ id: 'logged', name: 'Logged', price: 500, salePrice: 400, saleFrom: '2026-09-01', priceLog: [{ at: '2026-08-20T00:00:00Z', v: 'default', p: 450 }] });
  const page = stamped('product-page.html');
  const ctx = ctxOf();
  const sale = fillProduct(page, { product: onSale, ctx }).html;
  assert.equal(plainSpaces(textOfSlot(sale, 'product.comparePrice')[0].text), 'kr 500,00', 'the førpris (regular price), never the raw compare-at value 9999');
  assert.doesNotMatch(sale, /9999|før 499/);
  const noSale = fillProduct(page, { product: plain, ctx }).html;
  assert.ok(textOfSlot(noSale, 'product.comparePrice').every((s) => s.hidden && s.text === ''), 'no visible compare-at slot');
  assert.doesNotMatch(noSale, /9999|før 499|<s[ >]|<del/, 'no strikethrough and no static før price');
  assert.doesNotMatch(noSale, />Før /, 'the label around the empty slot is gone');
  const lower = fillProduct(page, { product: log, ctx }).html;
  assert.equal(plainSpaces(textOfSlot(lower, 'product.comparePrice')[0].text), 'kr 450,00', 'lowest price of the 30 days before the sale');
});

test('data-cms-when shows what fits the catalog type, shop mode and features', () => {
  const html = '<p data-cms-when="menu">M</p><p data-cms-when="tiers|normal" hidden>TN</p><p data-cms-when="sell">S</p><p data-cms-when="closed|display">C</p><p data-cms-when="accounts">A</p><p data-cms-when="bookings|accounts">B</p><p data-cms-when="all" hidden>ALL</p><p data-cms-when="">E</p>';
  const visible = (out) => [...out.matchAll(/<p data-cms-when="([^"]*)"( hidden)?>/g)].filter((m) => !m[2]).map((m) => m[1]);
  assert.deepEqual(visible(applyWhen(html, ctxOf({ shopMode: 'sell', catalogType: 'menu' }))), ['menu', 'sell', 'all', '']);
  assert.deepEqual(visible(applyWhen(html, ctxOf({ shopMode: 'closed', catalogType: 'normal' }))), ['tiers|normal', 'closed|display', 'all', '']);
  assert.deepEqual(visible(applyWhen(html, ctxOf({ shopMode: 'display', catalogType: 'tiers', features: { accounts: true } }))), ['tiers|normal', 'closed|display', 'accounts', 'bookings|accounts', 'all', '']);
  assert.deepEqual(visible(applyWhen(html, ctxOf({ shopMode: 'sell', features: { bookings: true } }))), ['tiers|normal', 'sell', 'bookings|accounts', 'all', '']);
  assert.equal(applyWhen('<p>none</p>', ctxOf()), '<p>none</p>');
});

test('cart slots: badge, link, total and cross-sell', () => {
  const page = '<a data-cms-slot="cart.link" href="/x"><b data-cms-slot="cart.count" hidden>9</b></a><span data-cms-slot="cart.total">0</span><div data-cms-slot="cart.crossSell">demo</div>';
  const full = fillCart(page, { ctx: ctxOf({ cart: { count: 2, total: 1299 }, fragments: { crossSell: '<p>Cross</p>' } }) });
  assert.equal(plainSpaces(full), '<a data-cms-slot="cart.link" href="/handlekurv"><b data-cms-slot="cart.count">2</b></a><span data-cms-slot="cart.total">kr 1 299,00</span><div data-cms-slot="cart.crossSell"><p>Cross</p></div>');
  const empty = fillCart(page, { ctx: ctxOf({ cart: { count: 0, total: null } }) });
  assert.match(empty, /<b data-cms-slot="cart.count" hidden>0<\/b>/);
  assert.match(empty, /<span data-cms-slot="cart.total" hidden><\/span>/);
  assert.match(empty, /<div data-cms-slot="cart.crossSell" hidden><\/div>/);
  const v1 = fillCart('<a data-cms-slot="cart.link" href="/x">k</a>', { ctx: makeContext(normalizeSiteSeed({ version: 1 })) });
  assert.match(v1, /href="\/api\/cms\/cart"/);
});

test('data-cms-listing picks ids, category and limit, and a page can hold products and posts side by side', () => {
  const html = `<section data-cms-listing="source=catalog&ids=fisk,suppe&limit=5"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">x</b></div><aside data-cms-listing-extra>static</aside></section>
<section data-cms-listing="category=Hovedrett"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">y</b></div><p data-cms-slot="listing.empty" hidden>none</p></section>
<section data-cms-listing="source=posts&limit=1"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">z</b></div></section>
<section data-cms-listing="category=finnes-ikke"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">w</b></div><p data-cms-slot="listing.empty" hidden>Ingen</p></section>`;
  const out = fillListings(html, { products: MENU, posts: [{ id: '1', slug: 'a', title: 'Post A' }, { id: '2', slug: 'b', title: 'Post B' }], categories: CATEGORIES, ctx: ctxOf() });
  const names = [...out.matchAll(/<b data-cms-slot="listing.item.name">([^<]*)<\/b>/g)].map((m) => m[1]);
  assert.deepEqual(names, ['Fisk', 'Suppe', 'Biff', 'Fisk', 'Post A']);
  assert.match(out, /<p data-cms-slot="listing.empty">Ingen<\/p>/);
  assert.match(out, /<p data-cms-slot="listing.empty" hidden>none<\/p>/);
  assert.doesNotMatch(out, /static/);
  assert.deepEqual(selectItems(MENU, { ids: [], category: '', limit: 2 }, { kind: 'product', categories: CATEGORIES }).map((p) => p.id), ['suppe', 'biff']);
  assert.deepEqual(selectItems(MENU, { ids: [], category: '', limit: 0 }, { kind: 'product', categories: CATEGORIES, categoryId: 'c3' }).map((p) => p.id), ['kake']);
});

test('slots inside a pinned or listing card are not filled with the page’s own product', () => {
  const page = `<h1 data-cms-slot="product.name">demo</h1><div data-cms-item="product:suppe"><i data-cms-slot="product.name">demo</i></div><div data-cms-slot="listing.item"><i data-cms-slot="product.name">keep</i></div>`;
  const out = fillProduct(page, { product: MENU[1], products: MENU, categories: CATEGORIES, ctx: ctxOf() }).html;
  assert.match(out, /<h1 data-cms-slot="product.name">Biff<\/h1>/);
  assert.match(out, /<i data-cms-slot="product.name">Suppe<\/i>/);
  assert.match(out, /<i data-cms-slot="product.name">keep<\/i>/);
});

test('data-cms-missing="keep" leaves a slot with no data as the template has it', () => {
  const page = '<p data-cms-slot="product.subtitle" data-cms-missing="keep">Template subtitle</p><p data-cms-slot="product.allergens">Template allergens</p>';
  const out = fillProduct(page, { product: mk({ id: 'x', name: 'X', price: 1 }), ctx: ctxOf() }).html;
  assert.match(out, /<p data-cms-slot="product.subtitle" data-cms-missing="keep">Template subtitle<\/p>/);
  assert.match(out, /<p data-cms-slot="product.allergens" hidden><\/p>/);
});

test('product.buy and product.related use the fragments the storefront gives, and hide without them', () => {
  const page = '<div data-cms-slot="product.buy"><button>demo</button></div><div data-cms-slot="product.related"><span>demo related</span></div>';
  const product = mk({ id: 'x', name: 'X', price: 1, categoryId: 'a' });
  const without = fillProduct(page, { product, products: [product], ctx: ctxOf() }).html;
  assert.match(without, /<div data-cms-slot="product.buy" hidden><\/div><div data-cms-slot="product.related" hidden><\/div>/);
  const withFragments = fillProduct(page, { product, products: [product], ctx: ctxOf({ fragments: { buy: '<form>buy</form>', related: '<ul>rel</ul>' } }) }).html;
  assert.match(withFragments, /<div data-cms-slot="product.buy"><form>buy<\/form><\/div><div data-cms-slot="product.related"><ul>rel<\/ul><\/div>/);
  assert.deepEqual(relatedProducts(MENU[1], MENU).map((p) => p.id), ['fisk']);
  assert.deepEqual(relatedProducts(MENU[1], MENU, { ids: ['kake', 'suppe', 'ukjent', 'biff'] }).map((p) => p.id), ['kake', 'suppe']);
  assert.equal(fillRelated('<p>none</p>', { product: MENU[0], products: MENU, ctx: ctxOf() }), '<p>none</p>');
});

test('page.title is filled from the context', () => {
  const out = fillPage('<h1 data-cms-slot="page.title">Demo</h1>', { kind: 'other', ctx: ctxOf({ pageTitle: 'Om oss & mer' }) }).html;
  assert.equal(out, '<h1 data-cms-slot="page.title">Om oss &amp; mer</h1>');
});

test('category links come from the category route or fall back to a query on the index', () => {
  assert.equal(categoryHref(ctxOf(), { id: 'c1' }), '/meny/c1');
  const noRoute = makeContext(normalizeSiteSeed({ version: 2, routes: { productIndex: '/butikk' } }));
  assert.equal(categoryHref(noRoute, { id: 'a b' }), '/butikk?category=a%20b');
  assert.equal(categoryHref(makeContext(normalizeSiteSeed({ version: 1 })), { id: 'x' }), '/products?category=x');
});

test('a template page is returned unchanged outside what is filled (bytes preserved), also when malformed', () => {
  const page = '<!DOCTYPE html>\n<HTML>\n<body class=x>\n<!-- keep -->\n<p>unclosed\n<h1 data-cms-slot=product.name   class=t>old</h1>\n<script>var s = "</div><h1 data-cms-slot=\'product.name\'>no</h1>";</script>\n<table><tr><td>a<td>b</table>\n</body>\n</HTML>\n';
  const out = fillProduct(page, { product: mk({ id: 'x', name: 'Nytt', price: 1 }), ctx: ctxOf() }).html;
  const expected = page.replace('<HTML>', '<HTML data-cms-ssr="1">').replace('>old</h1>', '>Nytt</h1>');
  assert.equal(out, expected);
});

const SAFE_TAGS = new Set(['html', 'head', 'meta', 'title', 'body', 'header', 'a', 'span', 'main', 'article', 'img', 'h1', 'p', 'div', 'footer', 'section', 'h2', 'ul', 'li', 'ol', 'figure', 'figcaption', 'blockquote', 'strong', 'em', 'b', 'i', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'h3', 'h4', 'time', 'link', 's', 'del', 'nav', 'h2']);

function executableProblems(html) {
  const index = indexHtml(html);
  const found = [];
  for (const el of index.elements) {
    if (!SAFE_TAGS.has(el.tag)) found.push(`<${el.tag}>`);
    for (const [name, value] of Object.entries(el.attribs)) {
      if (name.startsWith('on')) found.push(`${el.tag}[${name}]`);
      if (['style', 'srcdoc', 'formaction', 'srcset', 'background'].includes(name)) found.push(`${el.tag}[${name}]`);
      if ((name === 'href' || name === 'src') && /^[\s\x00-\x20]*(?:javascript|vbscript|data):/i.test(value.replace(/[\t\n\r]/g, ''))) found.push(`${el.tag}[${name}=${value}]`);
    }
  }
  return found;
}

test('post blocks and product descriptions from the XSS fixtures produce no executable markup', () => {
  const posts = json('xss/posts.json').posts;
  const products = json('xss/products.json').products.map((p) => mk(p));
  assert.ok(posts.length >= 8 && products.length >= 8);
  const vectors = new Set();
  const ctx = ctxOf();
  for (const post of posts) {
    const { html } = fillPost(stamped('blog-post.html'), { post, ctx });
    assert.deepEqual(executableProblems(html), [], `post ${post.id}`);
    assert.doesNotMatch(html, /<script>alert\("title"\)/, 'a title is text');
    for (const block of post.blocks) if (block.vector) vectors.add(block.vector);
  }
  for (const [i, product] of products.entries()) {
    const { html } = fillProduct(stamped('product-page.html'), { product, products, categories: [{ id: 'xss', name: 'XSS <script>' }], ctx });
    assert.deepEqual(executableProblems(html), [], `product ${product.id}`);
    assert.ok(i >= 0);
  }
  const listing = fillPage(stamped('menu-index.html'), { kind: 'product-index', products, categories: [{ id: 'xss', name: 'X <img src=x onerror=alert(1)>' }], ctx }).html;
  assert.deepEqual(executableProblems(listing), []);
  const blogIndex = fillPage(stamped('blog-index.html'), { kind: 'blog-index', posts, ctx }).html;
  assert.deepEqual(executableProblems(blogIndex), []);
  assert.ok(vectors.size >= 30, `${vectors.size} vectors reach post blocks`);
});

test('negative control: filling without escaping or sanitizing would be caught by the same check', () => {
  const unsafe = stamped('product-page.html').replace('Demo Product Name', '<img src=x onerror=alert(1)>').replace('<p>Demo description paragraph that must go.</p>', '<script>alert(1)</script>');
  const problems = executableProblems(unsafe);
  assert.ok(problems.includes('img[onerror]'));
  assert.ok(problems.includes('<script>'));
});

test('pinned items outside any page also work as a function', () => {
  const html = '<div data-cms-item="product:biff"><b data-cms-slot="product.name">x</b><i data-cms-slot="listing.item.price">y</i></div>';
  const out = fillPinnedItems(html, { products: MENU, categories: CATEGORIES, ctx: ctxOf() });
  assert.equal(plainSpaces(out), plainSpaces('<div data-cms-item="product:biff"><b data-cms-slot="product.name">Biff</b><i data-cms-slot="listing.item.price">kr 199,00</i></div>'));
  assert.equal(fillPinnedItems('<p>none</p>', { products: MENU, ctx: ctxOf() }), '<p>none</p>');
});

test('82 payloads, in a post block and in a product description, leave no executable markup', () => {
  const payloads = [...json('xss/vectors.json').vectors.map((v) => v.payload), ...json('shells/stamped/xss-extra.json').vectors.map((v) => v.payload)];
  assert.ok(payloads.length >= 60);
  const ctx = ctxOf();
  for (const payload of payloads) {
    const post = fillPost(stamped('blog-post.html'), { post: { id: 'x', slug: 'x', title: 't', blocks: [{ type: 'text', html: `<p>before</p>${payload}<p>after</p>` }, { type: 'text', text: payload }] }, ctx }).html;
    assert.deepEqual(executableProblems(post), [], `post block: ${payload}`);
    const product = fillProduct(stamped('product-page.html'), { product: mk({ id: 'x', name: 'X', price: 1, description: payload, subtitle: payload, included: [payload], allergens: payload }), ctx }).html;
    assert.deepEqual(executableProblems(product), [], `product: ${payload}`);
  }
});

test('a ?code= notice built from a request value is escaped', () => {
  const code = json('xss/query.json').cases.find((c) => c.id === 'code-script').value;
  const page = '<div data-cms-slot="page.title">x</div>';
  const out = fillPage(page, { kind: 'cart', ctx: ctxOf({ pageTitle: `Kode ${code}` }) }).html;
  assert.equal(out, '<div data-cms-slot="page.title">Kode &lt;script&gt;alert(1)&lt;/script&gt;</div>');
});

// ---------------------------------------------------------------------------------------------------------------
// Review fixes

const ALFA = mk({ id: 'p1', name: 'Alfa', price: 100, categoryId: 'c1' });
const BETA = mk({ id: 'p2', name: 'Beta', price: 200, categoryId: 'c2' });
const CAT_ITEM = '<div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">demo</b></div>';
const namesOf = (html) => [...html.matchAll(/<b data-cms-slot="listing\.item\.name">([^<]*)<\/b>/g)].map((m) => m[1]);

test('a category page filters a data-cms-listing root without its own category, unless the root names ids', () => {
  const ctx = ctxOf({ categoryId: 'c1' });
  const data = { kind: 'product-category', products: [ALFA, BETA], categories: CATEGORIES, ctx };
  assert.deepEqual(namesOf(fillPage(`<section data-cms-listing="source=catalog">${CAT_ITEM}</section>`, data).html), ['Alfa']);
  assert.deepEqual(namesOf(fillPage(`<section data-cms-listing="source=catalog&category=c2">${CAT_ITEM}</section>`, data).html), ['Beta']);
  assert.deepEqual(namesOf(fillPage(`<section data-cms-listing="source=catalog&ids=p2">${CAT_ITEM}</section>`, data).html), ['Beta']);
});

test('an extra inside a listing.group template is removed from every generated group', () => {
  const html = `<div data-cms-listing="source=catalog&group=category"><div data-cms-slot="listing.group"><h2 data-cms-slot="listing.group.name">x</h2>${CAT_ITEM}<p data-cms-listing-extra>STATIC</p></div></div>`;
  const out = fillPage(html, { kind: 'product-index', products: [ALFA, BETA], categories: CATEGORIES, ctx: ctxOf({}) }).html;
  assert.equal(out.includes('STATIC'), false);
  assert.deepEqual(namesOf(out), ['Alfa', 'Beta']);
});

test('the førpris cleanup covers a currency symbol after the label, a label in its own element, and stays inside the product block', () => {
  const product = mk({ id: 'p9', name: 'Nol', price: 299 });
  const ctx = ctxOf({});
  const fill = (html) => fillProduct(html, { product, products: [product], categories: [], ctx }).html;
  const wasEnglish = fill('<html><body><div><span data-cms-slot="product.price">1</span> <span>Was $499</span></div></body></html>');
  assert.equal(wasEnglish.includes('Was $499'), false);
  const labelBeside = fill('<html><body><div><span data-cms-slot="product.price">1</span> <small>Før</small> <s data-cms-slot="product.comparePrice">x</s></div></body></html>');
  assert.equal(labelBeside.includes('Før'), false);
  const promo = '<footer><p>Sommersalg! <s>kr 999</s> nå kr 499</p><span>Før 1 299,-</span></footer>';
  const page = fill(`<html><body><main><h1 data-cms-slot="product.name">x</h1><p data-cms-slot="product.price">1</p><s>kr 888</s></main>${promo}</body></html>`);
  assert.ok(page.includes(promo), 'the footer promo is the template’s own content');
  assert.equal(page.includes('kr 888'), false, 'the struck price next to the product price goes');
});

test('an image slot in a picture drops the template’s source elements', () => {
  const product = mk({ id: 'p9', name: 'Nol', price: 299, imageUrl: '/media/p.jpg' });
  const html = '<html><body><picture><source srcset="/demo.webp" type="image/webp"><img data-cms-slot="product.image" src="/demo.jpg"></picture></body></html>';
  const out = fillProduct(html, { product, products: [product], categories: [], ctx: ctxOf({}) }).html;
  assert.equal(out.includes('/demo.webp'), false);
  assert.ok(out.includes('/media/p.jpg'));
});

test('a stage that changes nothing does not parse the page again, and a product page of 100 KB and more fills fast', () => {
  const card = '<div class="col"><div class="card"><img src="/a.jpg" alt="x"><div class="body"><h3>Lorem ipsum dolor</h3><p>Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod</p><a href="/x">Les mer</a></div></div></div>\n';
  const page = `<!doctype html><html><head><title>t</title></head><body><main><h1 data-cms-slot="product.name">Demo</h1><p data-cms-slot="product.price">kr 9</p></main><section>${card.repeat(620)}</section></body></html>`;
  assert.ok(page.length > 100000);
  const product = mk({ id: 'p9', name: 'Nol', price: 299 });
  const ctx = ctxOf({});
  const run = () => fillProduct(page, { product, products: [product], categories: [], ctx });
  const warm = run();
  assert.ok(warm.html.includes('Nol'));
  const median = (fn) => {
    const times = [];
    for (let i = 0; i < 15; i += 1) {
      const start = process.hrtime.bigint();
      fn();
      times.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    return times.sort((x, y) => x - y)[7];
  };
  // Measured against one parse of the same page, so a loaded machine does not matter. The unfixed code parsed the page in
  // eight stages (roughly 8 to 10 parses); the fill now costs less than three.
  const fill = median(run);
  const parse = median(() => indexHtml(page));
  assert.ok(fill < parse * 3, `fill ${fill.toFixed(1)} ms against one parse ${parse.toFixed(1)} ms`);
});

test('a struck price marked by a framework class is removed when the product has no førpris', () => {
  const product = mk({ id: 'p9', name: 'Nol', price: 40 });
  const ctx = ctxOf({});
  const card = (cls) => `<section data-cms-listing="source=catalog"><div data-cms-slot="listing.item"><h5 data-cms-slot="listing.item.name">Demo</h5><div><span class="${cls}">$20.00</span> <span data-cms-slot="listing.item.price">$18.00</span></div></div></section>`;
  for (const cls of ['text-muted text-decoration-line-through', 'line-through text-gray-500', 'strike-price']) {
    const out = fillPage(card(cls), { kind: 'other', products: [product], ctx }).html;
    assert.equal(out.includes('20.00'), false, cls);
  }
  const filler = '<li>x</li>'.repeat(50);
  const page = (inner) => `<html><body><div class="info"><h1 data-cms-slot="product.name">x</h1>${inner}<ul>${filler}</ul></div></body></html>`;
  for (const inner of [
    '<div class="fs-5"><span class="text-decoration-line-through">$45.00</span> <span data-cms-slot="product.price">$40.00</span></div>',
    '<div class="price"><span data-cms-slot="product.price">$40.00</span></div><del class="was">$45.00</del>',
  ]) {
    const out = fillProduct(page(inner), { product, products: [product], categories: [], ctx }).html;
    assert.equal(out.includes('45.00'), false, inner);
  }
  const promo = '<footer><p>Sale <s>kr 999</s></p></footer>';
  const kept = fillProduct(`<html><body><main><h1 data-cms-slot="product.name">x</h1><p data-cms-slot="product.price">1</p><ul>${filler}</ul></main>${promo}</body></html>`, { product, products: [product], categories: [], ctx }).html;
  assert.ok(kept.includes(promo));
});

test('a price with øre is not rounded away when the price format asks for no decimals', () => {
  const options = { locale: 'nb-NO', currency: 'NOK', priceFormat: { symbol: 'kr', position: 'prefix', decimals: 0, dash: true } };
  assert.equal(plainSpaces(formatMoney(299.5, options)), 'kr 299,50');
  assert.equal(plainSpaces(formatMoney(299, options)), 'kr 299,-');
});
