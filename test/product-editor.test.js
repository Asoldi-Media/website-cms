// Product editor: form round trip, claims, the screen and a save that keeps variant stock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { importJsx } from './_jsx.js';
import {
  addImages,
  blankProduct,
  canPublish,
  customRowErrors,
  formFromProduct,
  isDirty,
  moveImage,
  payloadFromForm,
  setCover,
  validateForm,
} from '../client/panels/products/product-editor-model.js';

const RAW = '<p>ok</p><img src=x onerror=alert(1)><script>alert(1)</script>';

function assertStored(value) {
  const text = String(value);
  assert.equal(text.includes('onerror'), false, text);
  assert.equal(text.toLowerCase().includes('javascript:'), false, text);
  assert.equal(/<script/i.test(text), false, text);
  assert.equal(text.includes('<p>ok</p>'), true, text);
}

function noClaims(body) {
  assert.equal(Object.prototype.hasOwnProperty.call(body, 'claims'), false);
}

test('custom rows, image order and a form round trip keep the stored fields and drop claims', () => {
  const custom = { farge: 'hvit', vekt: 12, synlig: false, merker: ['a', 'b'], dato: '2026-12-01', lenke: 'https://example.no/bord', fargekode: '#336699' };
  const form = formFromProduct({ name: 'Bord', price: 10, custom });
  assert.equal(form.customRows.find((row) => row.key === 'vekt').type, 'number');
  assert.equal(form.customRows.find((row) => row.key === 'synlig').type, 'boolean');
  assert.equal(form.customRows.find((row) => row.key === 'dato').type, 'date');
  assert.equal(form.customRows.find((row) => row.key === 'lenke').type, 'url');
  assert.equal(form.customRows.find((row) => row.key === 'fargekode').type, 'color');
  assert.deepEqual(payloadFromForm(form).custom, custom);

  assert.ok(customRowErrors([{ key: 'Bad', type: 'text', value: 'a' }]).some((item) => item.code === 'bad-key'));
  assert.ok(customRowErrors([{ key: 'farge', type: 'text', value: 'a' }, { key: 'farge', type: 'text', value: 'b' }]).some((item) => item.code === 'duplicate'));
  assert.ok(customRowErrors([{ key: 'note', type: 'text', value: 'a'.repeat(2001) }]).some((item) => item.code === 'too-long'));
  const many = Array.from({ length: 31 }, (_, i) => ({ key: `k${i}`, type: 'text', value: 'a' }));
  assert.ok(customRowErrors(many).some((item) => item.code === 'too-many'));

  const images = Array.from({ length: 20 }, (_, i) => ({ url: `https://example.no/${i}.png`, alt: String(i) }));
  assert.equal(addImages(images, [{ url: 'https://example.no/extra.png', alt: 'x' }]).length, 20);
  const moved = moveImage(images, 0, 3);
  assert.equal(moved.length, images.length);
  assert.equal(moved[3].url, images[0].url);
  const cover = setCover(images, 4);
  assert.equal(cover.length, images.length);
  const covered = payloadFromForm({ ...blankProduct(), name: 'Bord', price: 1, images: cover });
  assert.equal(covered.imageUrl, cover[0].url);
  assert.equal(covered.imageUrl, images[4].url);

  const withClaims = formFromProduct({ name: 'Lampe', price: 10, claims: { regulated: true, signoff: null } });
  noClaims(payloadFromForm(withClaims));
  assert.throws(() => noClaims({ ...payloadFromForm(withClaims), claims: { regulated: true } }));

  const blank = blankProduct();
  assert.equal(isDirty(blank, blank), false);
  assert.equal(isDirty(blank, { ...blank, name: 'Bord' }), true);
  assert.deepEqual(validateForm(blank).map((item) => item.field).sort(), ['name', 'price']);
  assert.equal(canPublish(blank, null), false);
  const ready = { ...blank, name: 'Bord', price: 10 };
  assert.equal(canPublish(ready, null), true);
  assert.equal(canPublish(ready, { claims: { regulated: true, signoff: null } }), false);
  assert.equal(canPublish(ready, { claims: { regulated: true, signoff: { at: '2026-01-01', by: 'Ada' } } }), true);
  assert.equal(canPublish({ ...ready, availableFrom: '2026-13-40' }, null), false);
  assert.equal(canPublish({ ...ready, variantsValid: false }, null), false);
});

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  return { Authorization: `Bearer ${data.token}`, 'Content-Type': 'application/json' };
}

async function withCms(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-editor-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'product-editor' });
  try {
    const headers = await login(cms.base);
    const send = (urlPath, body, method = 'POST') => fetch(`${cms.base}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const list = async () => {
      const res = await fetch(`${cms.base}/products`, { headers });
      assert.equal(res.status, 200);
      return res.json();
    };
    await fn({ send, list });
  }
  finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('a stored product survives form to payload, and the description is sanitized on the real route', async () => {
  assert.throws(() => assertStored(RAW));
  await withCms(async ({ send, list }) => {
    const body = {
      name: 'Testbord',
      subtitle: 'Lite bord',
      sku: 'TB-1',
      brand: 'Eksempel',
      kind: 'physical',
      price: 1250,
      comparePrice: '1490',
      salePrice: '',
      contactInsteadOfPrice: false,
      description: '<p>Et bord til test.</p>',
      images: [
        { url: 'https://example.no/bord.png', alt: 'Front', width: 800, height: 600 },
        { url: 'https://example.no/side.png', alt: 'Side' },
      ],
      categoryIds: ['cat-wood'],
      collectionIds: ['sommer'],
      tags: ['tre'],
      custom: { farge: 'hvit', vekt: 12, synlig: true, merker: ['a', 'b'] },
      availability: 'preorder',
      availableFrom: '2026-12-01',
      seo: { title: 'Testbord', description: 'Et bord', ogImage: '', noindex: false },
      handle: 'testbord',
      status: 'active',
      options: [{ name: 'Farge', values: ['Hvit', 'Svart'] }],
      variants: [
        { id: 'v1', optionValues: { Farge: 'Hvit' }, sku: 'TB-H', barcode: '', price: '', salePrice: '', stockQty: 4, weightGrams: '', imageUrl: '', enabled: true },
        { id: 'v2', optionValues: { Farge: 'Svart' }, sku: 'TB-S', barcode: '', price: '', salePrice: '', stockQty: 5, weightGrams: '', imageUrl: '', enabled: true },
      ],
      stockQty: '',
      lowStockAt: 2,
      backorders: 'no',
      subtitleNote: '',
    };
    const created = await send('/products', body);
    assert.equal(created.status, 201);
    const stored = (await list()).find((product) => product.name === 'Testbord');
    assert.ok(stored);
    const payload = payloadFromForm(formFromProduct(stored));
    noClaims(payload);
    for (const key of ['name', 'price', 'description', 'custom', 'sku', 'brand', 'subtitle', 'kind', 'status', 'availability', 'availableFrom', 'handle', 'options', 'variants', 'images', 'seo', 'tags', 'collectionIds']) {
      assert.deepEqual(payload[key], stored[key], `payload ${key}`);
    }
    const saved = await send(`/products/${stored.id}`, payload, 'PUT');
    assert.equal(saved.status, 200);
    const again = (await list()).find((product) => product.id === stored.id);
    for (const key of Object.keys(stored)) {
      if (key === 'updatedAt') continue;
      assert.deepEqual(again[key], stored[key], key);
    }

    const nasty = payloadFromForm({ ...formFromProduct({ name: 'Notat', price: 12 }), description: RAW });
    assert.throws(() => assertStored(nasty.description));
    const posted = await send('/products', nasty);
    assert.equal(posted.status, 201);
    const note = (await list()).find((product) => product.name === 'Notat');
    assertStored(note.description);
  });
});

test('changing one variant price leaves every other variant stock', async () => {
  await withCms(async ({ send, list }) => {
    const form = formFromProduct({
      name: 'Kasse',
      price: 40,
      status: 'active',
      handle: 'kasse',
      options: [{ name: 'Farge', values: ['Hvit', 'Svart'] }],
      variants: [
        { id: 'v1', optionValues: { Farge: 'Hvit' }, sku: '', barcode: '', price: 40, salePrice: '', stockQty: 4, weightGrams: '', imageUrl: '', enabled: true },
        { id: 'v2', optionValues: { Farge: 'Svart' }, sku: '', barcode: '', price: 42, salePrice: '', stockQty: 7, weightGrams: '', imageUrl: '', enabled: true },
      ],
    });
    const created = await send('/products', payloadFromForm(form));
    assert.equal(created.status, 201);
    const stored = (await list()).find((product) => product.name === 'Kasse');
    const edited = formFromProduct(stored);
    edited.variants = edited.variants.map((variant) => (
      variant.optionValues?.Farge === 'Hvit' ? { ...variant, price: 55 } : variant
    ));
    const saved = await send(`/products/${stored.id}`, payloadFromForm(edited), 'PUT');
    assert.equal(saved.status, 200);
    const again = (await list()).find((product) => product.id === stored.id);
    const hvit = again.variants.find((variant) => variant.optionValues?.Farge === 'Hvit');
    const svart = again.variants.find((variant) => variant.optionValues?.Farge === 'Svart');
    assert.equal(hvit.price, 55);
    assert.equal(hvit.stockQty, 4);
    assert.equal(svart.stockQty, 7);
    assert.ok(hvit.stockQty > 0 && svart.stockQty > 0);
    assert.equal(svart.price, 42);
  });
});

function tags(html, name) {
  const out = [];
  const re = new RegExp(`<${name}(\\s[^>]*)?>`, 'g');
  for (const match of html.matchAll(re)) {
    const attrs = {};
    for (const attr of (match[1] || '').matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g)) attrs[attr[1]] = attr[2] ?? '';
    out.push({ attrs, index: match.index });
  }
  return out;
}

function textOf(fragment) {
  return fragment.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, 'x').trim();
}

function audit(html) {
  const problems = [];
  const headings = [...html.matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
  if (headings.filter((level) => level === 1).length !== 1) problems.push(`h1 count ${headings.filter((level) => level === 1).length}`);
  let prev = 0;
  for (const level of headings) {
    if (level > prev + 1) problems.push(`heading jump ${prev} to ${level}`);
    prev = level;
  }
  const ids = tags(html, '[a-zA-Z][a-zA-Z0-9]*').map((tag) => tag.attrs.id).filter(Boolean);
  const idSet = new Set(ids);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) problems.push(`duplicate ids: ${[...new Set(dupes)].join(', ')}`);
  for (const match of html.matchAll(/<button(\s[^>]*)?>([\s\S]*?)<\/button>/g)) {
    const attrs = match[1] || '';
    if (!/aria-label="[^"]+"/.test(attrs) && !/aria-labelledby=/.test(attrs) && !textOf(match[2])) {
      const id = /id="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !html.includes(`for="${id}"`)) problems.push(`button without a name: ${attrs.slice(0, 80)}`);
    }
  }
  for (const tag of ['input', 'select', 'textarea']) {
    for (const found of tags(html, tag)) {
      if (found.attrs.type === 'hidden') continue;
      const named = found.attrs['aria-label'] || found.attrs['aria-labelledby'] || (found.attrs.id && html.includes(`for="${found.attrs.id}"`));
      if (!named) problems.push(`${tag} without a label`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant']) {
    for (const match of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
      for (const ref of match[1].split(/\s+/)) if (ref && !idSet.has(ref)) problems.push(`${attr} points at a missing id ${ref}`);
    }
  }
  for (const found of tags(html, 'img')) if (!('alt' in found.attrs)) problems.push('img without alt');
  for (const found of tags(html, 'svg')) {
    if (found.attrs.role === 'img' && !found.attrs['aria-label']) problems.push('svg role=img without a label');
    if (!found.attrs.role && found.attrs['aria-hidden'] !== 'true') problems.push('decorative svg not hidden');
  }
  return problems;
}

const memory = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  },
});

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.history = { replaceState() {}, pushState() {}, back() {}, forward() {} };
dom.window.location = { hash: '#/products/new', pathname: '/admin', search: '', href: 'http://localhost/admin#/products/new' };
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'test' };

const ui = await importJsx(`
  export { ProductEditor, ClaimsSlot } from './client/panels/products/ProductEditor.jsx';
  export { ProductsScreen, EDITOR_READY } from './client/panels/products/screens.jsx';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

const SAMPLE = {
  id: 'p1',
  name: 'Testbord',
  price: 100,
  status: 'draft',
  description: '<p>Et bord.</p>',
  images: [{ url: 'https://example.no/bord.png', alt: 'Front' }],
  options: [{ name: 'Farge', values: ['Hvit', 'Svart'] }],
  variants: [
    { id: 'v1', optionValues: { Farge: 'Hvit' }, sku: '', barcode: '', price: '', salePrice: '', stockQty: 2, weightGrams: '', imageUrl: '', enabled: true },
    { id: 'v2', optionValues: { Farge: 'Svart' }, sku: '', barcode: '', price: '', salePrice: '', stockQty: 3, weightGrams: '', imageUrl: '', enabled: true },
  ],
};

function later(ms = 20) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(pred) {
  for (let i = 0; i < 50; i += 1) {
    if (pred()) return true;
    await later();
  }
  return false;
}

let root = null;
function mount(node) {
  if (root) {
    root.unmount();
    root = null;
  }
  const app = document.getElementById('app');
  app.replaceChildren();
  root = ui.createRoot(app);
  root.render(node);
  return root;
}

function Marker({ title, children }) {
  return ui.h('section', { 'data-legacy': 'products' }, title, children);
}

function Quiet() {
  return ui.h('p', null, 'previous form');
}

function BoomEditor() {
  throw new Error('editor broke');
}

const ctx = { path: '/products/new', catalogType: 'normal', authHeaders: () => ({}), loading: false, setLoading() {}, isOwner: true };

function editorLoad(product) {
  return async () => ({
    product,
    categories: [{ id: 'c1', name: 'Bord' }],
    others: [{ id: 'p2', name: 'Stol', imageUrl: '', collectionIds: ['sommer'] }],
  });
}

let turn = Promise.resolve();
function alone(name, fn) {
  test(name, async () => {
    const wait = turn;
    let release;
    turn = new Promise((resolve) => { release = resolve; });
    await wait;
    try {
      await fn();
    }
    finally {
      release();
    }
  });
}

function publishButton() {
  return [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Publiser');
}

alone('claims keep publish off until sign-off, and the slot stays empty without claims', async () => {
  const held = { ...SAMPLE, claims: { regulated: true, signoff: null } };
  mount(ui.h(ui.ProductEditor, { ctx, id: 'p1', load: editorLoad(held) }));
  assert.equal(await waitFor(() => publishButton()), true);
  assert.equal(publishButton().hasAttribute('disabled'), true);
  assert.match(document.querySelector('[data-slot="claims"]').textContent, /Venter på godkjenning/);

  const signed = { ...SAMPLE, claims: { regulated: true, signoff: { at: '2026-04-01', by: 'Ada' } } };
  mount(ui.h(ui.ProductEditor, { ctx, id: 'p1', load: editorLoad(signed) }));
  assert.equal(await waitFor(() => publishButton() && !publishButton().hasAttribute('disabled')), true);
  assert.match(document.querySelector('[data-slot="claims"]').textContent, /Godkjent/);

  mount(ui.h(ui.ProductEditor, { ctx, id: 'p1', load: editorLoad(SAMPLE) }));
  assert.equal(await waitFor(() => publishButton() && !publishButton().hasAttribute('disabled')), true);
  const slot = document.querySelector('[data-slot="claims"]');
  assert.equal(slot.innerHTML.trim(), '');
  assert.equal(slot.querySelector('[role="status"], [role="alert"]'), null);
});

alone('the editor renders one h1, ordered headings, the matrix and alt text', async () => {
  mount(ui.h(ui.ProductEditor, { ctx, id: 'p1', load: editorLoad(SAMPLE) }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Testbord') && document.body.textContent.includes('Hvit')), true);
  const html = document.getElementById('app').innerHTML;
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.match(html, /Grunnlag/);
  assert.match(html, /Beskrivelse/);
  assert.match(html, /Bilder/);
  assert.match(html, /Egendefinerte felt/);
  assert.match(html, /Varianter/);
  assert.match(html, /Lager/);
  assert.match(html, /Kategorier/);
  assert.match(html, /Samlinger/);
  assert.match(html, /Tilgjengelighet/);
  assert.match(html, /Relaterte produkter/);
  assert.match(html, /Mersalg/);
  assert.match(html, /Kryssalg/);
  assert.match(html, /Hvit/);
  assert.match(html, /Svart/);
  assert.match(html, /value="Front"|Front/);
  assert.ok(document.querySelector('[data-screen="product-editor"]'));
  assert.deepEqual(audit(html), []);
});

alone('new and detail routes render the editor, and legacy wins when forced or the editor throws', async () => {
  assert.equal(ui.EDITOR_READY, true);
  let seen = 0;
  const screen = (extra) => ui.h(ui.ProductsScreen, {
    ctx,
    title: 'Produkter',
    Legacy: Marker,
    Panel: Quiet,
    editorLoad: editorLoad(null),
    ...extra,
  });

  mount(screen({ route: { path: '/products/new' }, params: {} }));
  assert.equal(await waitFor(() => document.querySelector('[data-screen="product-editor"]')), true);
  seen += document.querySelectorAll('[data-screen="product-editor"]').length;
  assert.equal(document.querySelector('[data-legacy]'), null);

  mount(screen({ route: { path: '/products/:id' }, params: { id: 'p1' }, editorLoad: editorLoad(SAMPLE) }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Testbord')), true);
  seen += document.querySelectorAll('[data-screen="product-editor"]').length;
  assert.ok(seen > 0, 'denominator: the editor markup was seen');

  mount(screen({ route: { path: '/products/new' }, params: {}, query: { legacy: '1' } }));
  await later();
  assert.ok(document.querySelector('[data-legacy="products"]'));
  assert.equal(document.querySelector('[data-screen="product-editor"]'), null);

  memory.set('cms.products.legacy', '1');
  mount(screen({ route: { path: '/products/:id' }, params: { id: 'p1' } }));
  await later();
  assert.ok(document.querySelector('[data-legacy="products"]'));
  memory.delete('cms.products.legacy');

  const report = console.error;
  console.error = (...args) => {
    const text = args.map((part) => (part instanceof Error ? part.message : String(part))).join(' ');
    if (text.includes('editor broke') || text.includes('The above error')) return;
    report(...args);
  };
  try {
    mount(screen({ route: { path: '/products/new' }, params: {}, Editor: BoomEditor }));
    assert.equal(await waitFor(() => document.querySelector('[data-legacy="products"]')), true);
  }
  finally {
    console.error = report;
  }
  assert.equal(document.querySelector('[data-screen="product-editor"]'), null);
});

test.after(() => {
  if (root) root.unmount();
});
