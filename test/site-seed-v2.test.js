/** cms.site.json version 2: v1 seeds stay byte-identical, v2 keys are kept and checked, seedFileHash is over raw bytes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { loadSiteSeed, normalizeSeedPage, normalizeSiteSeed, resolveSiteSeedFile, seedFileHash, siteSeedVersion } from '../server/site-seed.js';
import { checkCmsSeedCompatibility, cmsCapabilities } from '../server/capabilities.js';

const V1_INPUTS = JSON.parse(readFileSync(new URL('./fixtures/seed-v1/inputs.json', import.meta.url), 'utf8')).seeds;
const V1_OUTPUT = JSON.parse(readFileSync(new URL('./fixtures/seed-v1/normalized.json', import.meta.url), 'utf8')).normalized;
const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;

/** A complete version 2 seed (synthetic shop). */
function exampleSeed() {
  return {
    version: 2,
    contract: { version: 2, minCms: '2.3.0' },
    generatedAt: '2026-11-02T10:00:00.000Z',
    site: { name: 'Example Shop', language: 'nb', locale: 'nb-NO', currency: 'NOK', domain: 'shop.example', country: 'NO' },
    brand: { name: 'Example Shop', logo: '/assets/logo.svg', logoText: 'EXAMPLE', colors: { primary: '#0f2a44' } },
    publish: { target: 'staging', at: '2026-11-02T10:00:00.000Z' },
    sourceStep: '4',
    routes: {
      productIndex: '/produkter', product: '/produkter/:slug', productCategory: '/produkter/kategori/:slug',
      blogIndex: '/blogg', blogPost: '/blogg/:slug', cart: '/handlekurv', checkout: '/kasse',
      orderConfirmation: '/kasse/bekreftelse', account: '/min-side', booking: '/bestill-time', notFound: '/404',
      aliases: { '/cart': 'cart', '/checkout': 'checkout', '/product-category/vitamins': 'productIndex' },
    },
    shell: {
      file: '_cms/shell.html', hash: HASH_A, source: 'markers', sourceRoute: '/om-oss',
      chromeKeys: ['header-1', 'footer-1'], allowDerived: false, headerOffsetPx: 0,
      qa: { pass: true, desktop: { headerVisible: true, h1Contrast: 7.9, overflowX: 0, consoleErrors: 0 }, mobile: { headerVisible: true, overflowX: 0, consoleErrors: 0 } },
    },
    theme: {
      colors: { bg: '#ffffff', surface: '#f6f4f0', text: '#1b1b1b', muted: '#6b6b6b', primary: '#0f2a44', onPrimary: '#ffffff', border: '#d9d6cf', link: '#0f2a44', focus: 'rgb(15, 42, 68)' },
      fonts: { body: '"Inter", sans-serif', heading: '"Playfair Display", serif', headingWeight: 600 },
      radius: '6px', controlHeight: '44px', containerMax: '1200px',
      button: { textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 600, padding: '12px 28px' },
      classes: { button: 'btn btn-primary', buttonSecondary: 'btn btn-outline', input: '', container: 'container' },
      classesQa: { button: { deltaE: 3.1, pass: true } },
      priceFormat: { symbol: 'kr', position: 'suffix', decimals: 0, dash: true, thousands: 'space', samples: 7 },
    },
    setup: {
      rev: 3, source: 'hub-spec', specHash: HASH_B, tier: 'tier-3-ecommerce', catalogType: 'normal',
      features: {
        legacy: { users: true, analytics: true, ecommerce: true, blog: true, socialSync: true, emailMarketing: true, general: true },
        tree: { shop: true, 'shop.checkout': true, 'shop.accounts': false, blog: true },
      },
      sections: {
        'shop.mode': 'closed',
        'shop.seller': { legalName: 'Example Shop AS', orgNumber: '000000000', vatRegistered: true, address: '', postal: '', city: '', email: '' },
        'shop.shipping': { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ type: 'flat', name: 'Post', priceMinor: 9900 }] }] },
        'shop.tax': { pricesIncludeTax: true },
        'shop.checkout': { termsUrl: '/salgsbetingelser', reminderConsent: true },
        'shop.orders': { testMode: true },
      },
    },
    funnel: {
      cart: { mode: 'synthesize', route: '/handlekurv' },
      checkout: { mode: 'synthesize', route: '/kasse' },
      orderConfirmation: { mode: 'synthesize', route: '/kasse/bekreftelse' },
      account: { mode: 'synthesize', route: '/min-side' },
      booking: { mode: 'keep' },
    },
    pages: [
      { route: '/', title: 'Example Shop', kind: 'home', pageType: 'home', isTemplate: false, inNav: true, slots: { cmsSlots: [] }, binding: { mode: 'static', commands: 4, items: 0, cartSlots: 1 } },
      {
        route: '/produkt/classic', kind: 'product-page', pageType: 'product-page', isTemplate: true, inNav: false, entity: 'product', kindSource: 'manual',
        binding: { mode: 'template', score: 0.92, stamped: ['product.name', 'product.price', 'product.image', 'product.description', 'product.buy'], injected: [], region: false },
      },
      { route: '/handlekurv', kind: 'cart', pageType: 'cart', inNav: false },
    ],
    lists: [],
    forms: [],
    content: { cmsSlotAttr: 'data-cms-slot', injectOrder: ['forms-runtime', 'asoldi-hydrator', 'content-runtime', 'commerce-runtime'], asoldiHydratorSkipsCmsSlots: true },
    catalog: { catalogType: 'normal', source: 'hub', confirmedAt: '2026-11-02T09:55:00Z', categories: [], products: [] },
    seo: { version: 1, indexableHosts: ['shop.example'], redirects: [{ from: '/old', to: '/', status: 301, source: 'slug' }] },
    keptFromLive: ['forms'],
  };
}

/** [keys, value] for every leaf of a JSON value (keys may hold dots, so a path is a list). */
function leaves(value, at = []) {
  if (Array.isArray(value)) return value.length ? value.flatMap((v, i) => leaves(v, [...at, i])) : [[at, []]];
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    return keys.length ? keys.flatMap((k) => leaves(value[k], [...at, k])) : [[at, {}]];
  }
  return [[at, value]];
}

function valueAt(root, at) {
  return at.reduce((node, key) => (node === undefined || node === null ? undefined : node[key]), root);
}

test('negative control: every version 1 seed normalizes to the exact bytes the version 1 normalizer gave', () => {
  assert.ok(V1_INPUTS.length >= 6);
  for (const { name, seed } of V1_INPUTS) {
    assert.equal(JSON.stringify(normalizeSiteSeed(seed)), V1_OUTPUT[name], name);
  }
});

test('a version 1 seed keeps the version 1 page kinds, page fields and catalog rule', () => {
  const v1 = normalizeSiteSeed({ version: 1, pages: [{ route: '/cart', kind: 'cart', pageType: 'cart', binding: { mode: 'static' } }], catalog: { source: 'hub', products: [] } });
  assert.deepEqual(v1.pages[0], { route: '/cart', title: '', navLabel: '', kind: 'other', isTemplate: false, inNav: true, slots: { sections: [], text: [], media: [], cmsSlots: [], hasMarkers: false } });
  assert.equal(v1.catalog, null);
  assert.equal('contract' in v1, false);
  assert.deepEqual(normalizeSeedPage({ route: '/x', kind: 'cart' }).kind, 'other', 'a page without a seed version is read as version 1');
  assert.equal(siteSeedVersion({}), 1);
  assert.equal(siteSeedVersion({ version: '2' }), 2);
});

test('the full version 2 example normalizes losslessly, including seo and brand', () => {
  const input = exampleSeed();
  const output = normalizeSiteSeed(structuredClone(input));
  const lost = leaves(input).filter(([at, value]) => JSON.stringify(valueAt(output, at)) !== JSON.stringify(value));
  assert.deepEqual(lost, []);
  assert.deepEqual(output.seo, input.seo);
  assert.deepEqual(output.brand, input.brand);
  assert.deepEqual(Object.keys(output), ['version', 'contract', 'generatedAt', 'site', 'brand', 'publish', 'sourceStep', 'routes', 'shell', 'theme', 'setup', 'funnel', 'lists', 'forms', 'pages', 'catalog', 'content', 'seo', 'keptFromLive']);
  assert.deepEqual(checkCmsSeedCompatibility(input, { ...cmsCapabilities(), packageVersion: '2.3.0' }), { ok: true, errors: [] });
});

test('invalid theme values are dropped, not thrown', () => {
  const seed = exampleSeed();
  seed.theme = {
    colors: { primary: 'red; background:url(x)', text: '#12', bg: '#ffffff', 'bad key': '#000000', link: 'rgb(1,2,3)' },
    fonts: { body: '"Inter"} body{display:none', heading: 'x'.repeat(121), headingWeight: 50 },
    radius: '6px;', controlHeight: '44px', containerMax: 'url(javascript:alert(1))',
    button: { padding: '12px <b>', fontWeight: 600, textTransform: { nested: true } },
    classes: { button: 'btn" onclick="x', input: 'form-control', container: 'c'.repeat(201), '1bad': 'x' },
    classesQa: ['not', 'an', 'object'],
    priceFormat: { symbol: 'kr</b>', position: 'middle', decimals: 9, dash: 'yes', thousands: 'space', samples: -1 },
  };
  let output;
  assert.doesNotThrow(() => { output = normalizeSiteSeed(seed); });
  assert.deepEqual(output.theme, {
    colors: { bg: '#ffffff', link: 'rgb(1,2,3)' },
    controlHeight: '44px',
    button: { fontWeight: 600 },
    classes: { input: 'form-control' },
    priceFormat: { thousands: 'space' },
  });
  seed.theme = { colors: { primary: 'nope' } };
  assert.equal('theme' in normalizeSiteSeed(seed), false, 'a theme with nothing valid is left out');
  seed.theme = 'dark';
  assert.equal('theme' in normalizeSiteSeed(seed), false);
});

test('routes, aliases, funnel, shell and publish drop what they cannot use', () => {
  const seed = exampleSeed();
  seed.routes = { cart: '/handlekurv', checkout: '/api/cms/checkout', account: 'min-side', booking: '/a b', search: '/sok', blogIndex: '/admin', product: '/p/../x', aliases: { '/cart': 'cart', '/old': 'search', 'no-slash': 'cart', '/api/x': 'cart' } };
  seed.funnel = { cart: { mode: 'strip' }, checkout: { mode: 'bind', route: '/api/x' }, wishlist: { mode: 'keep' }, booking: 'keep' };
  seed.shell = { file: '../secret.html', hash: HASH_A };
  seed.publish = { target: 'live', at: 'tomorrow' };
  seed.contract = { version: 'two', minCms: 'latest' };
  const out = normalizeSiteSeed(seed);
  assert.deepEqual(out.routes, { cart: '/handlekurv', aliases: { '/cart': 'cart' } });
  assert.deepEqual(out.funnel, { checkout: { mode: 'bind' } });
  assert.equal('shell' in out, false);
  assert.equal('publish' in out, false);
  assert.deepEqual(out.contract, { version: 2, minCms: '' });
});

test('seo passes through up to 64 KB; a larger or non-object seo is left out', () => {
  const seed = exampleSeed();
  seed.seo = { version: 1, pages: Array.from({ length: 50 }, (_, i) => ({ route: `/p${i}`, title: 't'.repeat(100) })) };
  assert.deepEqual(normalizeSiteSeed(seed).seo, seed.seo);
  seed.seo = { blob: 'x'.repeat(64 * 1024) };
  assert.equal('seo' in normalizeSiteSeed(seed), false);
  seed.seo = ['not', 'an', 'object'];
  assert.equal('seo' in normalizeSiteSeed(seed), false);
});

test('setup keeps rev, features and sections; a bad feature value or key is dropped', () => {
  const seed = exampleSeed();
  seed.setup = { rev: -1, source: 'hub spec!', features: { legacy: { blog: 'yes', users: true }, tree: { 'shop.checkout': true, 'bad key': true, 'blog.posts': 'on' }, 'forms.wizard': true }, sections: { 'shop.mode': 'display' } };
  assert.deepEqual(normalizeSiteSeed(seed).setup, { features: { legacy: { users: true }, tree: { 'shop.checkout': true, 'blog.posts': 'on' } }, sections: { 'shop.mode': 'display' } });
});

test('setup also keeps the settings-spec fields the applier and the fallback config read', () => {
  const seed = exampleSeed();
  seed.setup = { rev: 4, sections: { 'shop.tax': { pricesIncludeTax: true } }, force: ['shop.tax', 'bad entry!'], featureSpec: { defaults: { blog: true } }, legacyFeatures: { ecommerce: true, blog: 'yes' } };
  assert.deepEqual(normalizeSiteSeed(seed).setup, { rev: 4, sections: { 'shop.tax': { pricesIncludeTax: true } }, force: ['shop.tax'], featureSpec: { defaults: { blog: true } }, legacyFeatures: { ecommerce: true } });
});

test('a version 2 catalog keeps source and confirmedAt, even before it has products', () => {
  const seed = exampleSeed();
  assert.deepEqual(normalizeSiteSeed(seed).catalog, { catalogType: 'normal', categories: [], products: [], source: 'hub', confirmedAt: '2026-11-02T09:55:00Z' });
  seed.catalog = { source: 'somewhere', products: [] };
  assert.equal(normalizeSiteSeed(seed).catalog, null);
  seed.catalog = { products: [{ id: 'p1', name: 'A' }], source: 'html', confirmedAt: 'never' };
  assert.deepEqual(normalizeSiteSeed(seed).catalog, { catalogType: 'normal', categories: [], products: [{ id: 'p1', name: 'A' }], source: 'html' });
});

test('seedFileHash is sha256 over the raw bytes with CRLF as LF', () => {
  const lf = Buffer.from('{\n  "version": 2\n}\n');
  const crlf = Buffer.from('{\r\n  "version": 2\r\n}\r\n');
  const expected = `sha256:${createHash('sha256').update(lf).digest('hex')}`;
  assert.equal(seedFileHash(lf), expected);
  assert.equal(seedFileHash(crlf), expected);
  assert.equal(seedFileHash(lf.toString('utf8')), expected, 'a string is hashed as its UTF-8 bytes');
  assert.notEqual(seedFileHash(Buffer.from('{\r  "version": 2\r}\r')), expected, 'a lone CR is kept');
  assert.notEqual(seedFileHash(Buffer.from('{\n  "version": 2 \n}\n')), expected, 'whitespace counts: the hash is never of a parsed seed');
});

test('seedFileHash of a seed with keys the CMS drops equals the hash of the bytes another reader sends', () => {
  const seed = { ...exampleSeed(), madeUpKey: { anything: true } };
  const published = `${JSON.stringify(seed, null, 2)}\n`;
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-seed-hash-'));
  try {
    const file = path.join(dir, 'cms.site.json');
    writeFileSync(file, published.replace(/\n/g, '\r\n'));
    assert.equal(resolveSiteSeedFile({ siteSeedPath: file }), file);
    const fromFile = seedFileHash(readFileSync(file));
    assert.equal(fromFile, seedFileHash(Buffer.from(published)));
    assert.equal(fromFile, `sha256:${createHash('sha256').update(published).digest('hex')}`);
    const loaded = loadSiteSeed({ siteSeedPath: file });
    assert.equal(loaded.version, 2);
    assert.equal('madeUpKey' in loaded, false);
    assert.deepEqual(loaded.seo, seed.seo);
    assert.notEqual(seedFileHash(Buffer.from(`${JSON.stringify(loaded, null, 2)}\n`)), fromFile, 'a normalized copy hashes differently');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
