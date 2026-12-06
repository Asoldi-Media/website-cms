// Product list screen: hash query, facet chips, the paged table and the legacy fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import {
  chipsFromFacets,
  legacyForced,
  listQuery,
  queryFromState,
  stateFromQuery,
  viewChoice,
} from '../client/panels/products/products-list-model.js';

const SORTS = ['name', 'price', 'stock', 'updated', 'created'];
const STATUSES = ['', 'active', 'draft'];
const AVAILABILITY = ['', 'in_stock', 'preorder', 'coming_soon'];
const STOCKS = ['', 'in', 'low', 'out', 'untracked'];

function samples() {
  const list = [];
  for (let i = 0; i < 20; i += 1) {
    list.push({
      q: i % 2 === 0 ? '' : `item ${i}`,
      status: STATUSES[i % STATUSES.length],
      availability: AVAILABILITY[i % AVAILABILITY.length],
      stock: STOCKS[i % STOCKS.length],
      category: i % 3 === 0 ? `cat-${i}` : '',
      collection: i % 4 === 0 ? `col-${i}` : '',
      sort: SORTS[i % SORTS.length],
      dir: i % 2 === 0 ? 'asc' : 'desc',
      page: (i % 4) + 1,
      limit: [25, 50, 10, 100][i % 4],
    });
  }
  return list;
}

function without(qs, key) {
  const params = new URLSearchParams(qs);
  params.delete(key);
  return params.toString();
}

test('list state round-trips through the hash, and page 2 keeps filters and sort', () => {
  assert.equal(samples().length, 20);
  for (const sample of samples()) {
    assert.deepEqual(stateFromQuery(queryFromState(sample)), stateFromQuery(sample), JSON.stringify(sample));
    const first = listQuery({ ...sample, page: 1 });
    const second = listQuery({ ...sample, page: 2 });
    assert.equal(without(first, 'page'), without(second, 'page'));
    assert.notEqual(first, second);
    assert.match(second, /(?:^|&)page=2(?:&|$)/);
  }
  assert.equal(listQuery({ sort: 'name', dir: 'desc' }), 'sort=-name&page=1&limit=25');
  assert.deepEqual(queryFromState(stateFromQuery({})), {});
});

test('garbage query values fall back to the defaults', () => {
  assert.deepEqual(stateFromQuery({
    q: '  hat  ',
    status: 'archived',
    availability: 'later',
    stock: 'many',
    category: ' cat-wool ',
    collection: ['k1'],
    sort: 'rainbow',
    dir: 'sideways',
    page: '0',
    limit: 'lots',
    legacy: '1',
  }), {
    q: 'hat',
    status: '',
    availability: '',
    stock: '',
    category: 'cat-wool',
    collection: '',
    sort: 'name',
    dir: 'asc',
    page: 1,
    limit: 25,
  });
  assert.deepEqual(stateFromQuery({ sort: '-price', page: '2.9', limit: '101' }), {
    q: '',
    status: '',
    availability: '',
    stock: '',
    category: '',
    collection: '',
    sort: 'price',
    dir: 'desc',
    page: 2,
    limit: 100,
  });
  assert.equal(stateFromQuery({ sort: '-nope', dir: 'desc' }).sort, 'name');
  assert.equal(stateFromQuery({ sort: '-nope', dir: 'desc' }).dir, 'asc');
  assert.equal(stateFromQuery({ dir: 'desc' }).dir, 'desc');
  assert.equal(stateFromQuery({ dir: 'desc' }).sort, 'name');
});

test('viewChoice is legacy when forced or failed, and the stored flag is read safely', () => {
  assert.equal(viewChoice({ forced: false, failed: false }), 'v2');
  assert.equal(viewChoice({ forced: true, failed: false }), 'legacy');
  assert.equal(viewChoice({ forced: false, failed: true }), 'legacy');
  assert.equal(viewChoice({ forced: true, failed: true }), 'legacy');
  assert.equal(viewChoice(), 'v2');
  assert.equal(legacyForced({ legacy: '1' }), true);
  assert.equal(legacyForced({ legacy: '0' }), false);
  const memory = new Map();
  const storage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    memory.set('cms.products.legacy', '1');
    assert.equal(legacyForced({}), true);
    memory.delete('cms.products.legacy');
    assert.equal(legacyForced({}), false);
    storage.getItem = () => { throw new Error('blocked'); };
    assert.equal(legacyForced({}), false);
    assert.equal(legacyForced({ legacy: '1' }), true);
  }
  finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('chipsFromFacets keeps each facet count', () => {
  const chips = chipsFromFacets({
    status: { active: 4, draft: 1 },
    availability: { in_stock: 3, preorder: 2, coming_soon: 0 },
    stock: { in: 5, low: 2, out: 1, untracked: 0 },
    categories: [{ id: 'c1', name: 'Wool', count: 6 }, { id: 'c2', name: 'Wood', count: 1 }],
  }, {
    status: { active: 'Aktiv', draft: 'Utkast' },
    availability: { in_stock: 'Lager', preorder: 'Forhand', coming_soon: 'Kommer' },
    stock: { in: 'Inne', low: 'Lavt', out: 'Tomt', untracked: 'Uten' },
  });
  assert.deepEqual(chips.status, [{ id: 'active', label: 'Aktiv', count: 4 }, { id: 'draft', label: 'Utkast', count: 1 }]);
  assert.equal(chips.availability[2].count, 0);
  assert.equal(chips.stock.find((chip) => chip.id === 'low').count, 2);
  assert.equal(chips.categories[0].label, 'Wool');
  assert.equal(chips.categories[1].count, 1);
  assert.deepEqual(chipsFromFacets(null, { status: { active: 'Aktiv' } }).status, [{ id: 'active', label: 'Aktiv', count: 0 }]);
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

/** Names, labels and a single page heading. Same idea as the primitive audit. */
function audit(html) {
  const problems = [];
  const headings = html.match(/<h1\b/g) || [];
  if (headings.length > 1) problems.push(`more than one h1 (${headings.length})`);
  for (const match of html.matchAll(/<button(\s[^>]*)?>([\s\S]*?)<\/button>/g)) {
    const attrs = match[1] || '';
    const named = /aria-label="[^"]+"/.test(attrs) || /aria-labelledby=/.test(attrs) || textOf(match[2]);
    if (!named) problems.push(`button without a name: ${attrs.slice(0, 80)}`);
  }
  for (const tag of ['input', 'select', 'textarea']) {
    for (const node of tags(html, tag)) {
      if (node.attrs.type === 'hidden') continue;
      const named = node.attrs['aria-label'] || node.attrs['aria-labelledby'] || (node.attrs.id && html.includes(`for="${node.attrs.id}"`));
      if (!named) problems.push(`${tag} without a label`);
    }
  }
  for (const node of tags(html, 'img')) if (!('alt' in node.attrs)) problems.push('img without alt');
  return problems;
}

const memory = new Map();
const storage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.history = { replaceState() {}, pushState() {}, back() {}, forward() {} };
dom.window.location = { hash: '#/products', pathname: '/admin', search: '', href: 'http://localhost/admin#/products' };
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const ui = await importJsx(`
  export { ProductsList } from './client/panels/products/ProductsList.jsx';
  export { ProductsScreen, ProductsBoundary, EDITOR_READY } from './client/panels/products/screens.jsx';
  export { navigate, toHash } from './client/app/router.js';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

const BODY = {
  page: 1,
  limit: 25,
  total: 40,
  pages: 2,
  items: [
    {
      id: 'p-blanket',
      name: 'Wool blanket',
      sku: 'NB-1',
      status: 'active',
      price: 490,
      stockTotal: 2,
      lowStock: true,
      variantCount: 3,
      updatedAt: '2026-04-02T10:00:00.000Z',
      imageUrl: '/media/blanket.png',
      contactInsteadOfPrice: false,
    },
    {
      id: 'p-stool',
      name: 'Oak stool',
      sku: 'NB-2',
      status: 'draft',
      price: 1200,
      stockTotal: null,
      lowStock: false,
      variantCount: 0,
      updatedAt: '2026-04-03T10:00:00.000Z',
      imageUrl: '',
    },
  ],
  facets: {
    status: { active: 30, draft: 10 },
    availability: { in_stock: 40, preorder: 0, coming_soon: 0 },
    stock: { in: 20, low: 8, out: 4, untracked: 8 },
    categories: [{ id: 'cat-wool', name: 'Wool', count: 12 }],
  },
};

function later(ms = 20) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(pred) {
  for (let i = 0; i < 40; i += 1) {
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

function click(el) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onClick = propsKey && el[propsKey].onClick;
  if (onClick) onClick({ preventDefault() {}, target: el, currentTarget: el });
  else el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function Marker({ title, children }) {
  return ui.h('section', { className: 'cms-legacy', 'data-legacy': 'products' }, title, children);
}

function Quiet() {
  return ui.h('p', null, 'previous form');
}

function Boom() {
  throw new Error('list broke');
}

function EditorProbe({ id }) {
  return ui.h('article', { 'data-editor': 'product', 'data-id': id == null ? '' : String(id) }, 'editor');
}

const ctx = {
  path: '/products',
  catalogType: 'normal',
  authHeaders: () => ({}),
  loading: false,
  setLoading() {},
  isOwner: true,
};

// The hash router is one module, so the browser tests take turns.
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

alone('ProductsList renders rows, pagination and pressed filter chips', async () => {
  const calls = [];
  mount(ui.h(ui.ProductsList, {
    load: (queryString) => {
      calls.push(queryString);
      return Promise.resolve(BODY);
    },
  }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Wool blanket')), true);
  const html = document.getElementById('app').innerHTML;
  assert.match(html, /Wool blanket/);
  assert.match(html, /Oak stool/);
  assert.match(html, /1.25 av 40/);
  assert.match(html, /aria-pressed="false"/);
  assert.match(html, />Aktiv</);
  assert.match(html, />Lavt</);
  assert.ok(!html.includes('2026-04-02T'), 'updated is formatted, not the raw timestamp');
  assert.equal((html.match(/<h1\b/g) || []).length <= 1, true);
  assert.deepEqual(audit(html), []);
  const status = [...document.querySelectorAll('button')].find((el) => el.textContent.startsWith('Aktiv'));
  assert.ok(status);
  click(status);
  assert.equal(await waitFor(() => document.querySelector('[aria-pressed="true"]')?.textContent.startsWith('Aktiv')), true);
  assert.equal(await waitFor(() => calls.some((query) => /status=active/.test(query) && /page=1/.test(query))), true);
  const next = document.querySelector('[aria-label="Neste side"]');
  assert.ok(next);
  assert.equal(next.hasAttribute('disabled'), false);
  click(next);
  assert.equal(await waitFor(() => calls.some((query) => /page=2/.test(query) && /status=active/.test(query) && /sort=name/.test(query))), true);
});

alone('the boundary shows the previous form when the list throws or legacy=1 is set, and the plain list shows rows', async () => {
  assert.equal(ui.EDITOR_READY, true);
  const calls = [];
  const load = (queryString) => {
    calls.push(queryString);
    return Promise.resolve(BODY);
  };
  const screen = (extra) => ui.h(ui.ProductsScreen, {
    ctx, title: 'Produkter', route: { path: '/products' }, Legacy: Marker, Panel: Quiet, load, ...extra,
  });

  ui.navigate(ui.toHash('/products'), { replace: true });
  mount(screen());
  assert.equal(await waitFor(() => document.querySelectorAll('tbody tr').length > 0), true, 'denominator: v2 table rendered');
  assert.equal(document.querySelector('[data-legacy]'), null);
  assert.equal((document.getElementById('app').innerHTML.match(/<h1\b/g) || []).length, 1);

  mount(screen({ query: { legacy: '1' } }));
  await later();
  assert.ok(document.querySelector('[data-legacy="products"]'));
  assert.equal(document.querySelector('tbody'), null);

  const report = console.error;
  console.error = (...args) => {
    const text = args.map((part) => (part instanceof Error ? part.message : String(part))).join(' ');
    if (text.includes('list broke') || text.includes('The above error')) return;
    report(...args);
  };
  try {
    mount(screen({ List: Boom }));
    assert.equal(await waitFor(() => document.querySelector('[data-legacy="products"]')), true);
  }
  finally {
    console.error = report;
  }
  assert.equal(document.querySelector('tbody'), null);

  mount(ui.h(ui.ProductsScreen, {
    ctx, title: 'Produkter', route: { path: '/products/new' }, params: {}, Legacy: Marker, Panel: Quiet, Editor: EditorProbe, load,
  }));
  await later();
  assert.ok(document.querySelector('[data-editor="product"]'), 'new product opens the editor');
  assert.equal(document.querySelector('[data-legacy]'), null);

  mount(ui.h(ui.ProductsScreen, {
    ctx, title: 'Produkter', route: { path: '/products/:id' }, params: { id: 'p-blanket' }, Legacy: Marker, Panel: Quiet, Editor: EditorProbe, load,
  }));
  await later();
  assert.equal(document.querySelector('[data-editor="product"]')?.getAttribute('data-id'), 'p-blanket');
  assert.equal(document.querySelector('[data-legacy]'), null);

  mount(screen({ load: () => Promise.reject(Object.assign(new Error('down'), { status: 500 })) }));
  assert.equal(await waitFor(() => document.querySelector('[data-legacy="products"]')), true, 'a failed first fetch falls back');

  mount(screen({ load: () => Promise.reject(Object.assign(new Error('signed out'), { status: 401 })) }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Prøv igjen')), true);
  assert.equal(document.querySelector('[data-legacy]'), null, '401 stays on the list');
});

test.after(() => {
  if (root) root.unmount();
});
