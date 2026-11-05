// Legacy product files stay equal in the public catalog and in the rendered price, except a tier
// display price, which becomes a number plus the original label.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { parseDisplayPrice, publicProduct, upgradeLegacyProduct, normalizeProduct } from '../server/catalog.js';
import { migration } from '../server/migrations/2.3.0-products.js';
import { MIGRATIONS, readMigrationsLedger, runBootMigrations } from '../server/migrations.js';
import { writeJsonAtomic } from '../server/atomic-write.js';
import { createStore } from '../server/store.js';
import { fillPage, fillProduct, makeContext } from '../server/ssr-fill.js';
import { normalizeSiteSeed } from '../server/site-seed.js';
import { contentRuntimeScript } from '../server/content-runtime.js';
import { isBuyable } from '../server/shop/product.js';
import { priceCart } from '../server/shop/pricing.js';
import { bootCms } from './_cms-boot.js';

const quiet = { error() {}, warn() {}, log() {} };
const fixture = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/products/${name}`, import.meta.url)), 'utf8');
const FILES = ['shop', 'salon', 'restaurant'];

function ctxFor(root) {
  return {
    dataPath: root,
    cmsDir: path.join(root, 'cms'),
    now: Date.now(),
    log: quiet,
    readJson(rel, fallback) {
      try {
        return JSON.parse(readFileSync(path.join(root, 'cms', rel), 'utf8'));
      } catch {
        return fallback;
      }
    },
    writeJson(rel, value) {
      writeJsonAtomic(path.join(root, 'cms', rel), value);
    },
  };
}

function place(file) {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-products-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'products.json'), fixture(`${file}.products.json`));
  writeFileSync(path.join(root, 'cms', 'categories.json'), fixture(`${file}.categories.json`));
  return root;
}

/** Run the browser runtime the way the content-runtime tests do, against one catalog. */
async function run({ html, path: pathname, config = null, catalog }) {
  for (const name of ['__cmsContentRuntime', '__CMS__', '__cmsContentRefresh']) delete globalThis[name];
  const { window, document } = parseHTML(html);
  if (config) window.__CMS__ = config;
  Object.defineProperty(document, 'cookie', { value: '', configurable: true });
  const fetchStub = async (url) => ({ ok: true, json: async () => (String(url).includes('catalog') ? catalog : []) });
  new Function('window', 'document', 'location', 'fetch', 'Promise', contentRuntimeScript())(window, document, { pathname }, fetchStub, Promise);
  await new Promise((resolve) => setTimeout(resolve, 30));
  return document;
}

function priceSlot(document) {
  const el = document.querySelector('[data-cms-slot="product.price"]');
  return { text: el.textContent.trim(), hidden: el.hasAttribute('hidden') };
}

test('a migrated fixture keeps every legacy public field, and the rendered price text', { timeout: 180000 }, async () => {
  const legacyPublic = JSON.parse(fixture('legacy-public.json'));
  const legacyRender = JSON.parse(fixture('legacy-render.json'));
  const seed = normalizeSiteSeed({ version: 2, site: { language: 'nb', locale: 'nb-NO', currency: 'NOK' } });
  const ctx = makeContext(seed, { cart: { count: 0, total: null } });
  const page = '<html><body data-asoldi-page-kind="product-page"><div data-cms-slot="product.price">x</div></body></html>';
  for (const file of FILES) {
    const root = place(file);
    try {
      const first = migration.run(ctxFor(root));
      assert.ok(first.changed > 0, file);
      const store = createStore(root);
      const stored = store.getAllProducts();
      const categories = JSON.parse(fixture(`${file}.categories.json`));
      const products = stored.map((product) => publicProduct(product));
      const snap = legacyPublic[file];
      assert.equal(products.length, snap.length, file);
      for (const row of snap) {
        const next = products.find((product) => product.id === row.id);
        const stringTier = row.productType === 'tiers' && typeof row.price === 'string';
        for (const key of Object.keys(row)) {
          if (key === 'price' && stringTier) continue;
          assert.deepEqual(next[key], row[key], `${file} ${row.id} ${key}`);
        }
        if (stringTier) {
          assert.equal(next.priceLabel, row.price, row.id);
          assert.equal(next.price, parseDisplayPrice(row.price).price ?? 0, row.id);
        }
        const ssr = fillProduct('<html><body><div data-cms-slot="product.price">x</div></body></html>', { product: next, products, categories, ctx });
        assert.deepEqual(priceSlot(parseHTML(ssr.html).document), legacyRender[file][row.id].ssr, `${file} ${row.id} ssr`);
        const catalog = { products, categories };
        const v1 = await run({ html: page, path: `/products/${row.id}`, catalog });
        const v2 = await run({ html: page, path: `/products/${row.id}`, config: { contract: 2, locale: 'nb-NO', currency: 'NOK' }, catalog });
        assert.deepEqual(priceSlot(v1), legacyRender[file][row.id].runtimeV1, `${file} ${row.id} v1`);
        assert.deepEqual(priceSlot(v2), legacyRender[file][row.id].runtimeV2, `${file} ${row.id} v2`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a display price becomes a number, a month or year, and the original label', () => {
  const cases = [
    ['1499,-/mnd', 1499, 'month'],
    ['1 499,-/mnd', 1499, 'month'],
    ['12 000,-/år', 12000, 'year'],
    ['349 kr/mnd', 349, 'month'],
    ['kr 1.499,50 per måned', 1499.5, 'month'],
    ['1,499.00/year', 1499, 'year'],
    ['fra 3 500,-', 3500, ''],
    ['Pris på forespørsel', null, ''],
    ['12 mnd binding – 399,-/mnd', 399, 'month'],
    ['2 timer: 990,-', 990, ''],
    ['Medlemskap 1 år 4990,-', 4990, 'year'],
    ['Behandling 60 min 890', 890, ''],
  ];
  for (const [text, price, interval] of cases) assert.deepEqual(parseDisplayPrice(text), { price, interval }, text);
  const raw = normalizeProduct({ id: 't', name: 'Medlem', productType: 'tiers', price: '1499,-/mnd' });
  const once = upgradeLegacyProduct(raw);
  assert.equal(once.price, 1499);
  assert.equal(once.priceLabel, '1499,-/mnd');
  assert.equal(once.plan.interval, 'month');
  assert.equal(once.plan.ctaMode, 'contact');
  assert.deepEqual(upgradeLegacyProduct(once), once);
  // The label is the old string exactly, also with no-break spaces, and it stays so when the row is read again.
  const spaced = '1\u00a0499,-\u00a0/mnd';
  const kept = upgradeLegacyProduct(normalizeProduct({ id: 'nb', name: 'Plan', productType: 'tiers', price: spaced }));
  assert.equal(kept.price, 1499);
  assert.equal(kept.plan.interval, 'month');
  assert.equal(normalizeProduct(kept).priceLabel, spaced);
  const plain = normalizeProduct({ id: 'n', name: 'Vare', price: 10, productType: 'normal' });
  assert.equal(JSON.stringify(upgradeLegacyProduct(plain)), JSON.stringify(plain));
  assert.equal(upgradeLegacyProduct(plain), plain);
});

test('the product migration is idempotent, keeps order, and is recorded at boot', () => {
  const root = place('salon');
  try {
    const ctx = ctxFor(root);
    const beforeIds = ctx.readJson('products.json').map((row) => row.id);
    const first = migration.run(ctx);
    assert.ok(first.handles > 0);
    assert.ok(first.priceLabels > 0);
    const file = path.join(root, 'cms', 'products.json');
    const bytes = readFileSync(file);
    const second = migration.run(ctx);
    assert.equal(second.changed, 0);
    assert.deepEqual(readFileSync(file), bytes);
    const products = createStore(root).getAllProducts();
    assert.deepEqual(products.map((product) => product.id), beforeIds);
    assert.equal(new Set(products.map((product) => product.handle)).size, products.length);
    const boot = runBootMigrations({ dataPath: root, version: '2.3.0', migrations: MIGRATIONS, log: quiet });
    assert.equal(boot.status, 'ok');
    assert.ok(boot.ran.includes('2.3.0-products-v2'));
    assert.ok(boot.backup);
    const applied = readMigrationsLedger(root).applied['2.3.0-products-v2'];
    assert.equal(applied.status, 'ok');
    assert.ok(applied.backup);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the migration keeps a plain size note byte for byte', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-plain-mig-'));
  try {
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    const text = 'Størrelse <M> passer';
    writeFileSync(path.join(root, 'cms', 'products.json'), JSON.stringify([{ id: 'p', name: 'Genser', price: 10, description: text }]));
    migration.run(ctxFor(root));
    const stored = JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'));
    assert.equal(stored[0].description, text);
    migration.run(ctxFor(root));
    assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'))[0].description, text);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a migrated tier with a display price cannot be bought and has no variant price', () => {
  const root = place('salon');
  try {
    migration.run(ctxFor(root));
    const product = createStore(root).getAllProducts().find((row) => row.priceLabel === '1499,-/mnd');
    assert.equal(isBuyable(product), false);
    assert.equal(publicProduct(product).variants[0].price, null);
    const priced = priceCart({
      items: [{ productId: product.id, quantity: 1 }],
      getProduct: () => product,
      settings: { currency: 'nok', country: 'NO', checkout: { maxQuantity: 10 }, tax: { pricesIncludeTax: true, classes: {} }, shipping: { zones: [] } },
    });
    assert.ok(priced.errors.some((error) => error.message.includes(product.name)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('listing cards show the same name and price text after the migration, in the browser and on the server', async () => {
  const legacy = JSON.parse(fixture('legacy-public.json')).salon;
  const categories = JSON.parse(fixture('salon.categories.json'));
  const root = place('salon');
  try {
    migration.run(ctxFor(root));
    const migrated = createStore(root).getAllProducts().map((product) => publicProduct(product));
    const html = '<html><body data-asoldi-page-kind="product-index"><div data-cms-listing="limit=50"><div data-cms-slot="listing.item"><b data-cms-slot="listing.item.name">x</b><span data-cms-slot="listing.item.price">x</span></div></div></body></html>';
    const cards = (document) => [...document.querySelectorAll('[data-cms-slot="listing.item"]')].map((el) => {
      const price = el.querySelector('[data-cms-slot="listing.item.price"]');
      return `${el.querySelector('[data-cms-slot="listing.item.name"]').textContent.trim()} | ${price.textContent.trim()} | ${price.hasAttribute('hidden') ? 'hidden' : 'shown'}`;
    });
    for (const config of [null, { contract: 2, locale: 'nb-NO', currency: 'NOK' }]) {
      const before = cards(await run({ html, path: '/products', config, catalog: { products: legacy, categories } }));
      const after = cards(await run({ html, path: '/products', config, catalog: { products: migrated, categories } }));
      assert.equal(before.length, legacy.length);
      assert.ok(before.some((line) => line.includes('1499,-/mnd')), before.join('\n'));
      assert.deepEqual(after, before);
    }
    const ctx = makeContext(normalizeSiteSeed({ version: 2, site: { language: 'nb', locale: 'nb-NO', currency: 'NOK' } }), { cart: { count: 0, total: null } });
    const server = (products) => cards(parseHTML(fillPage(html, { kind: 'product-index', products, categories, ctx }).html).document);
    assert.ok(server(legacy).some((line) => line.includes('1499,-/mnd')));
    assert.deepEqual(server(migrated), server(legacy));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the shop product page still asks the visitor to get in touch for a migrated tier', async () => {
  const root = place('salon');
  const id = JSON.parse(fixture('salon.products.json')).find((row) => row.price === '1499,-/mnd').id;
  const page = async () => {
    const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'tier-page' });
    try {
      const res = await fetch(`${cms.base}/shop/product/${encodeURIComponent(id)}`);
      assert.equal(res.status, 200);
      return res.text();
    } finally {
      await cms.close();
    }
  };
  try {
    assert.match(await page(), /Ta kontakt for å bestille dette produktet\./);
    migration.run(ctxFor(root));
    const after = await page();
    assert.match(after, /Ta kontakt for å bestille dette produktet\./);
    assert.equal(after.includes('name="quantity"'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
