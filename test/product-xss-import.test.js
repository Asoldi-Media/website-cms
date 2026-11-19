// A product description is cleaned on every write, and a Shopify HTML body cannot run script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Parser } from 'htmlparser2';
import { parseHTML } from 'linkedom';
import { RICH_PROFILE, htmlToText, safeUrl } from '../server/sanitize.js';
import { descriptionHtml, normalizeProduct, publicProduct, sanitizeDescription } from '../server/catalog.js';
import { isDescriptionMarkup } from '../server/description.js';
import { migration } from '../server/migrations/2.3.0-products.js';
import { writeJsonAtomic } from '../server/atomic-write.js';
import { createStore } from '../server/store.js';
import { contentRuntimeScript } from '../server/content-runtime.js';
import { productJsonLd } from '../server/shop/product.js';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const XSS = JSON.parse(read('./fixtures/xss/vectors.json'));
const EXTRA = JSON.parse(read('./fixtures/shells/stamped/xss-extra.json')).vectors.map((row) => row.payload);
const VECTORS = [...XSS.vectors.map((row) => row.payload), ...EXTRA];
const ALLOWED = new Set(RICH_PROFILE.tags);

/** The same allow-list check the sanitizer tests use. */
function problems(html) {
  const found = [];
  const parser = new Parser({
    onopentag(name, attribs) {
      if (!ALLOWED.has(name)) found.push(`tag <${name}>`);
      for (const [attr, value] of Object.entries(attribs)) {
        if (!(RICH_PROFILE.attributes[name] || []).includes(attr)) found.push(`attribute ${name}[${attr}]`);
        if (attr === 'href' || attr === 'src') {
          const schemes = name === 'img' ? ['http', 'https'] : undefined;
          if (!safeUrl(value, schemes ? { schemes } : undefined)) found.push(`url ${attr}=${value}`);
        }
      }
    },
  });
  parser.write(html);
  parser.end();
  if (/<\s*(?:script|iframe|svg|math|object|embed|style|link|meta|base|form)/i.test(html)) found.push('raw executable text');
  return found;
}

function assertClean(product, label) {
  for (const value of [product.description, publicProduct(product).description, publicProduct(product).descriptionHtml]) {
    assert.deepEqual(problems(value), [], `${label}: ${value}`);
  }
}

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  const data = await res.json();
  return { Authorization: `Bearer ${data.token}` };
}

async function runRuntime(html, pathname, catalog, config) {
  for (const name of ['__cmsContentRuntime', '__CMS__', '__cmsContentRefresh']) delete globalThis[name];
  const { window, document } = parseHTML(html);
  if (config) window.__CMS__ = config;
  Object.defineProperty(document, 'cookie', { value: '', configurable: true });
  const fetchStub = async (url) => ({ ok: true, json: async () => (String(url).includes('catalog') ? catalog : []) });
  new Function('window', 'document', 'location', 'fetch', 'Promise', contentRuntimeScript())(window, document, { pathname }, fetchStub, Promise);
  await new Promise((resolve) => setTimeout(resolve, 30));
  return document;
}

test('a Shopify HTML body is stored and shown without script, handlers or javascript urls', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-xss-csv-'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'xss-csv' });
  try {
    const headers = await login(cms.base);
    const csv = read('./fixtures/products/shopify-xss.csv');
    const imported = await fetch(`${cms.base}/shop/admin/products/import`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'text/csv' },
      body: csv,
    });
    assert.equal(imported.status, 200, await imported.text());
    const stored = (await fetch(`${cms.base}/products`, { headers }).then((res) => res.json())).find((product) => product.name === 'Trygg t-skjorte');
    const catalog = await fetch(`${cms.base}/catalog`).then((res) => res.json());
    const served = catalog.products.find((product) => product.id === stored.id);
    const byHandle = await fetch(`${cms.base}/products/${stored.handle}`).then((res) => res.json());
    for (const value of [stored.description, served.description, served.descriptionHtml, byHandle.description, byHandle.descriptionHtml]) {
      assert.equal(value, '<p>Tekst</p>', value);
    }
    assert.equal(htmlToText(served.descriptionHtml), 'Tekst');
    const page = '<html><body data-asoldi-page-kind="product-page"><div data-cms-slot="product.description">x</div></body></html>';
    for (const config of [null, { contract: 2, locale: 'nb-NO', currency: 'NOK' }]) {
      const document = await runRuntime(page, `/products/${stored.id}`, catalog, config);
      const slot = document.querySelector('[data-cms-slot="product.description"]');
      assert.equal(slot.querySelector('p p'), null);
      assert.equal(slot.querySelector('[onerror], [onclick], [onload]'), null);
      assert.equal([...slot.querySelectorAll('*')].some((el) => [...el.attributes].some((attr) => attr.name.toLowerCase().startsWith('on'))), false);
      assert.match(slot.innerHTML, /<p>Tekst<\/p>/);
    }
    // The shop's own product page shows the cleaned markup, not its tags as text, and nothing that runs.
    const shopPage = await fetch(`${cms.base}/shop/product/${encodeURIComponent(stored.id)}`).then((res) => res.text());
    assert.match(shopPage, /<p>Tekst<\/p>/);
    assert.equal(shopPage.includes('&lt;p&gt;Tekst'), false);
    assert.equal(/onerror|<script>alert/i.test(shopPage), false);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// About 330 admin requests: half a minute on an idle machine, several minutes when other suites share it. The limit
// only guards against a hang.
test('every corpus vector stays safe through each product write path', { timeout: 600000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-xss-seed-'));
  try {
    const seeded = createStore(root).seedCatalog({
      products: VECTORS.map((description, index) => ({ id: `seed-${index}`, name: `Seed ${index}`, price: 10, description })),
    });
    assert.equal(seeded.seeded, true);
    for (const product of createStore(root).getAllProducts()) assertClean(product, `seed ${product.id}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const migratedRoot = mkdtempSync(path.join(tmpdir(), 'cms-xss-mig-'));
  try {
    mkdirSync(path.join(migratedRoot, 'cms'), { recursive: true });
    const rows = VECTORS.map((description, index) => ({ id: `m-${index}`, name: `Mig ${index}`, price: 10, description }));
    writeFileSync(path.join(migratedRoot, 'cms', 'products.json'), JSON.stringify(rows));
    migration.run({
      readJson: (rel, fallback) => {
        try { return JSON.parse(readFileSync(path.join(migratedRoot, 'cms', rel), 'utf8')); } catch { return fallback; }
      },
      writeJson: (rel, value) => writeJsonAtomic(path.join(migratedRoot, 'cms', rel), value),
    });
    for (const product of createStore(migratedRoot).getAllProducts()) assertClean(product, `migration ${product.id}`);
  } finally {
    rmSync(migratedRoot, { recursive: true, force: true });
  }

  const httpRoot = mkdtempSync(path.join(tmpdir(), 'cms-xss-http-'));
  const cms = await bootCms({ dataPath: httpRoot, adminSecret: 'test-secret', siteKey: 'xss-http' });
  try {
    const headers = await login(cms.base);
    const json = { ...headers, 'Content-Type': 'application/json' };
    for (let index = 0; index < VECTORS.length; index += 1) {
      const description = VECTORS[index];
      const created = await fetch(`${cms.base}/products`, { method: 'POST', headers: json, body: JSON.stringify({ name: `Post ${index}`, price: 10, description }) });
      assert.equal(created.status, 201);
      const product = await created.json();
      assertClean(product, `post ${index}`);
      const updated = await fetch(`${cms.base}/products/${product.id}`, { method: 'PUT', headers: json, body: JSON.stringify({ description: VECTORS[(index + 1) % VECTORS.length] }) });
      assert.equal(updated.status, 200);
      assertClean(await updated.json(), `put ${index}`);
      const cell = `"${description.replace(/"/g, '""')}"`;
      const csv = `Type,Name,Regular price,Description\nsimple,Csv ${index},${20 + index},${cell}\n`;
      const imported = await fetch(`${cms.base}/shop/admin/products/import`, { method: 'POST', headers: { ...headers, 'Content-Type': 'text/csv' }, body: csv });
      assert.equal(imported.status, 200, await imported.clone().text());
      const row = (await fetch(`${cms.base}/products`, { headers }).then((res) => res.json())).find((item) => item.name === `Csv ${index}`);
      assertClean(row, `csv ${index}`);
    }
  } finally {
    await cms.close();
    rmSync(httpRoot, { recursive: true, force: true });
  }
});

test('the public payload cleans a description again, even on a row that skipped the store', () => {
  const row = { ...normalizeProduct({ id: 'raw', name: 'Rå', price: 10 }), description: '<p onclick="x()">Hei</p><script>alert(1)</script>' };
  for (const value of [publicProduct(row).description, publicProduct(row).descriptionHtml]) {
    assert.deepEqual(problems(value), [], value);
    assert.equal(htmlToText(value), 'Hei');
  }
});

test('structured data carries the description as text', () => {
  const html = normalizeProduct({ id: 'ld', name: 'Ld', price: 10, description: '<p>Myk <strong>bomull</strong></p><script>alert(1)</script>' });
  assert.equal(productJsonLd(html, { origin: 'https://example.com' }).description, 'Myk bomull');
  const plain = normalizeProduct({ id: 'pl', name: 'Pl', price: 10, description: 'Linje en\n\nLinje to & mer' });
  assert.equal(productJsonLd(plain, { origin: 'https://example.com' }).description, 'Linje en\n\nLinje to & mer');
});

test('a plain-text description is stored unchanged and escaped when shown', async () => {
  const text = 'Pris & "kvalitet" <3';
  const { dir, close, base } = await (async () => {
    const dataPath = mkdtempSync(path.join(tmpdir(), 'cms-xss-plain-'));
    const cms = await bootCms({ dataPath, adminSecret: 'test-secret', siteKey: 'xss-plain' });
    return { dir: dataPath, close: cms.close, base: cms.base };
  })();
  try {
    const headers = await login(base);
    const json = { ...headers, 'Content-Type': 'application/json' };
    const created = await fetch(`${base}/products`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Ren tekst', price: 10, description: text }) }).then((res) => res.json());
    assert.equal(created.description, text);
    const pub = publicProduct(created);
    assert.equal(pub.description, text);
    assert.equal(pub.descriptionHtml.includes(text), false);
    assert.match(pub.descriptionHtml, /Pris &amp; &quot;kvalitet&quot; &lt;3/);
    assert.deepEqual(problems(pub.descriptionHtml), []);
    assert.equal(descriptionHtml(text).includes('<script'), false);
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plain text with an angle bracket is stored unchanged, and a broken image is dropped', async () => {
  for (const text of ['Størrelse <M> passer', 'Pris <ca 100,->', 'Vekt <5 kg', 'x <y> z </y>']) {
    assert.equal(sanitizeDescription(text), text, text);
    assert.equal(isDescriptionMarkup(text), false, text);
  }
  assert.equal(descriptionHtml('Størrelse <M> passer'), '<p>Størrelse &lt;M&gt; passer</p>');
  assert.equal(normalizeProduct({ id: 'p', name: 'P', price: 10, priceLabel: 'Fra <ca 500>' }).priceLabel, 'Fra <ca 500>');
  const shopify = '<img src=x onerror=alert(1)><script>alert(1)</script><p>Tekst</p>';
  assert.equal(sanitizeDescription(shopify), '<p>Tekst</p>');
  assert.equal(descriptionHtml(shopify), '<p>Tekst</p>');
  assert.equal(sanitizeDescription(sanitizeDescription(shopify)), sanitizeDescription(shopify));
  assert.match(sanitizeDescription('<img src="/uploads/a.jpg" alt="A">'), /src="\/uploads\/a\.jpg"/);
  assert.match(sanitizeDescription('<img src="https://cdn.example.com/a.jpg">'), /src="https:\/\/cdn\.example\.com\/a\.jpg"/);
  for (const src of ['x', 'images/a.jpg', '//evil.test/a.jpg']) {
    const html = sanitizeDescription(`<p>Hei</p><img src="${src}">`);
    assert.equal(html.includes('<img'), false, src);
    assert.equal(sanitizeDescription(html), html, src);
  }
  for (const markup of ['<x onclick=alert(1)>hi</x>', '<p>hi</p>', '<!-- c -->hi', '<S>hei</S>']) {
    assert.equal(isDescriptionMarkup(markup), true, markup);
    assert.equal(sanitizeDescription(markup).includes('onclick'), false, markup);
  }
  const root = mkdtempSync(path.join(tmpdir(), 'cms-plain-angle-'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'plain-angle' });
  try {
    const headers = await login(cms.base);
    const created = await fetch(`${cms.base}/products`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Genser', price: 10, description: 'Størrelse <M> passer\n\nVask på 40' }),
    }).then((res) => res.json());
    assert.equal(created.description, 'Størrelse <M> passer\n\nVask på 40');
    const page = await fetch(`${cms.base}/shop/product/${created.id}`).then((res) => res.text());
    // The shop page shows plain text in one paragraph, exactly as it did before descriptions could hold markup.
    assert.equal(page.includes('<p>Størrelse &lt;M&gt; passer\n\nVask på 40</p>'), true);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('telling markup from plain text stays linear in the length of a long description', () => {
  // 300 KB of tag-like tokens with no ">" and no "=": every read checks this text, so the check must not be quadratic.
  const long = '<zz '.repeat(75000);
  const started = performance.now();
  assert.equal(isDescriptionMarkup(long), false);
  const took = performance.now() - started;
  assert.ok(took < 1500, `took ${Math.round(took)} ms`);
  assert.equal(isDescriptionMarkup(`${'<zz '.repeat(10)}<zz onclick=x`), true);
  assert.equal(isDescriptionMarkup(`${'<zz '.repeat(10)}<p`), true);
  // A closing tag counts by its name too.
  assert.equal(isDescriptionMarkup('Tekst</p>'), true);
  assert.equal(isDescriptionMarkup('Tekst </zz> slutt'), false);
});

test('a paragraph slot gets the description without a nested paragraph, in both runtimes and the server fill', async () => {
  const page = '<html><body data-asoldi-page-kind="product-page"><main><p data-cms-slot="product.description">x</p></main></body></html>';
  const sample = [
    { id: 'p', name: 'Vare', price: 10, description: '<p>Tekst</p><p>Mer</p>' },
    { id: 'q', name: 'Vare', price: 10, description: 'Størrelse <M> passer' },
  ];
  for (const raw of sample) {
    const product = publicProduct(normalizeProduct(raw));
    const catalog = { products: [product], categories: [] };
    for (const config of [null, { contract: 2, locale: 'nb-NO', currency: 'NOK' }]) {
      const document = await runRuntime(page, `/products/${product.id}`, catalog, config);
      const slot = document.querySelector('[data-cms-slot="product.description"]');
      assert.equal(slot.querySelector('p'), null, slot.outerHTML);
      assert.ok(htmlToText(slot.innerHTML).length > 3);
    }
    const { fillProduct, makeContext } = await import('../server/ssr-fill.js');
    const { normalizeSiteSeed } = await import('../server/site-seed.js');
    const ctx = makeContext(normalizeSiteSeed({ version: 2, site: { language: 'nb', locale: 'nb-NO', currency: 'NOK' } }), { cart: { count: 0, total: null } });
    const filled = fillProduct(page, { product, products: [product], categories: [], ctx });
    const text = typeof filled === 'string' ? filled : filled.html;
    assert.doesNotMatch(text, /<p data-cms-slot="product.description"[^>]*><p>/);
  }
});
