import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { parseHTML } from 'linkedom';
import { CMS_COMMANDS } from '../server/capabilities.js';
import { COMMERCE_RUNTIME_TAG, COMMAND_HANDLERS, LEGACY_COMMERCE_ROUTES, commandFallback, commerceRoutes, commerceRuntimeScript, commerceStrings } from '../server/commerce-runtime.js';
import { injectSiteRuntimes } from '../server/site-hydrator.js';
import createCmsRoutes from '../server/routes.js';
import { analyticsTrackerScript } from '../server/analytics-tracker.js';
import { ROUTE_FEATURES, featureBlocksPath } from '../server/feature-routes.js';

const REGISTRY = JSON.parse(readFileSync(new URL('./fixtures/contract-v2-requests.json', import.meta.url), 'utf8')).rows;
const ROUTES = {
  cart: '/handlekurv',
  checkout: '/kasse',
  account: '/min-side',
  booking: '/bestill-time',
  product: '/produkter/:slug',
};
const V2 = { version: 2, site: { language: 'nb', name: 'Example' }, routes: { cart: '/handlekurv', product: '/produkter/:slug' } };

function memoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

function remember(registry, node, type, listener, options) {
  const capture = options === true || !!(options && options.capture);
  const list = registry.get(node) || [];
  list.push({ type, listener, capture });
  registry.set(node, list);
}

function listeners(registry, node, type, capture) {
  return (registry.get(node) || []).filter((entry) => entry.type === type && (capture == null || entry.capture === capture));
}

/** linkedom ignores capture, so record listeners and dispatch the path ourselves. */
function openPage(html, { routes = ROUTES, language = 'nb', fetchImpl, storage, cmsRoutes, script, extra } = {}) {
  const { document } = parseHTML(`<html><body>${html}</body></html>`);
  const registry = new WeakMap();
  const focusLog = [];
  const assigned = [];
  const calls = [];
  const restore = [];
  let cursor = Object.getPrototypeOf(document.createElement('i'));
  while (cursor && cursor !== Object.prototype && cursor !== EventTarget.prototype) {
    if (Object.prototype.hasOwnProperty.call(cursor, 'addEventListener')) {
      const add = cursor.addEventListener;
      const remove = cursor.removeEventListener;
      cursor.addEventListener = function addEventListener(type, listener, options) {
        remember(registry, this, type, listener, options);
      };
      cursor.removeEventListener = function removeEventListener(type, listener, options) {
        const capture = options === true || !!(options && options.capture);
        registry.set(this, (registry.get(this) || []).filter((entry) => !(entry.type === type && entry.listener === listener && entry.capture === capture)));
      };
      const previousDispatch = Object.prototype.hasOwnProperty.call(cursor, 'dispatchEvent') ? cursor.dispatchEvent : undefined;
      cursor.dispatchEvent = function dispatchEvent(event) {
        const sent = fire(this, event.type, event);
        return !sent.defaultPrevented;
      };
      restore.push(() => {
        cursor.addEventListener = add;
        cursor.removeEventListener = remove;
        if (previousDispatch)
          cursor.dispatchEvent = previousDispatch;
        else
          delete cursor.dispatchEvent;
      });
      break;
    }
    cursor = Object.getPrototypeOf(cursor);
  }
  const anchorProto = Object.getPrototypeOf(document.createElement('a'));
  const previousFocus = Object.prototype.hasOwnProperty.call(anchorProto, 'focus') ? anchorProto.focus : undefined;
  anchorProto.focus = function focus() {
    focusLog.push(this);
  };
  restore.push(() => {
    if (previousFocus)
      anchorProto.focus = previousFocus;
    else
      delete anchorProto.focus;
  });
  const window = {
    document,
    fetch(url, opts) {
      calls.push({ url: String(url), opts });
      if (fetchImpl)
        return fetchImpl(url, opts, calls);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ products: [], count: 0 }) });
    },
    sessionStorage: storage || memoryStorage(),
    location: { assign(url) { assigned.push(String(url)); } },
    setTimeout(fn, ms) {
      calls.push({ timer: ms });
      return 0;
    },
    addEventListener(type, listener, options) {
      remember(registry, window, type, listener, options);
    },
    removeEventListener() {},
    dispatchEvent(event) {
      return !fire(window, event.type, event).defaultPrevented;
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = !!(init && init.bubbles);
        this.detail = init && init.detail;
      }
    },
  };
  window.window = window;
  const previousDocumentDispatch = Object.prototype.hasOwnProperty.call(document, 'dispatchEvent') ? document.dispatchEvent : undefined;
  document.dispatchEvent = function dispatchEvent(event) {
    return !fire(document, event.type, event).defaultPrevented;
  };
  restore.push(() => {
    if (previousDocumentDispatch)
      document.dispatchEvent = previousDocumentDispatch;
    else
      delete document.dispatchEvent;
  });
  if (cmsRoutes)
    window.__CMS__ = { routes: cmsRoutes };
  const source = script || commerceRuntimeScript({ routes, language });
  new Function('window', 'document', source)(window, document);
  if (extra)
    extra(window, document);
  function fire(target, type, init = {}) {
    const chain = [];
    let node = target;
    while (node) {
      chain.push(node);
      if (node === document)
        break;
      node = node.parentNode;
    }
    if (chain[chain.length - 1] !== document)
      chain.push(document);
    const eventPath = [window, ...chain.reverse()];
    const event = {
      type,
      target,
      currentTarget: null,
      bubbles: init.bubbles !== false,
      defaultPrevented: false,
      detail: type === 'click' && (init.detail == null) ? 1 : init.detail,
      button: init.button == null ? 0 : init.button,
      ctrlKey: !!init.ctrlKey,
      metaKey: !!init.metaKey,
      shiftKey: !!init.shiftKey,
      altKey: !!init.altKey,
      stopped: false,
      immediate: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; this.immediate = true; },
    };
    function invoke(current, list) {
      event.currentTarget = current;
      for (const entry of list) {
        entry.listener.call(current, event);
        if (event.immediate)
          return true;
      }
      return event.stopped;
    }
    for (let i = 0; i < eventPath.length - 1; i += 1) {
      if (invoke(eventPath[i], listeners(registry, eventPath[i], type, true)))
        return event;
    }
    if (invoke(target, listeners(registry, target, type, null)))
      return event;
    if (event.bubbles) {
      for (let i = eventPath.length - 2; i >= 0; i -= 1) {
        if (invoke(eventPath[i], listeners(registry, eventPath[i], type, false)))
          return event;
      }
    }
    return event;
  }
  return {
    document,
    window,
    fire,
    focusLog,
    assigned,
    calls,
    close() {
      for (const undo of restore.reverse())
        undo();
    },
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function runCollect(win, document, posts) {
  const source = analyticsTrackerScript({ ctaPath: '/handlekurv' });
  const fetch = (url, opts) => {
    posts.push({ url: String(url), body: opts && opts.body });
    return Promise.resolve({ ok: true });
  };
  const location = {
    origin: 'http://site.invalid',
    href: 'http://site.invalid/',
    host: 'site.invalid',
    pathname: '/',
    search: '',
  };
  new Function('window', 'document', 'fetch', 'localStorage', 'location', 'navigator', 'setInterval', 'crypto', 'URL', source)(
    win,
    document,
    fetch,
    memoryStorage(),
    location,
    { userAgent: 'test' },
    () => 0,
    { getRandomValues(buf) { return buf; } },
    URL,
  );
}

function eventsOf(posts, type) {
  const events = [];
  for (const post of posts) {
    const body = JSON.parse(post.body || '{}');
    for (const event of body.events || []) {
      if (event.type === type)
        events.push(event);
    }
  }
  return events;
}

function catalogOf(products) {
  return { products };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('commerce runtime in the browser', { concurrency: false }, () => {
  test('a capture click blocks a vendor handler and a document handler', () => {
    const page = openPage('<button id="plain">Plain</button><button id="add" data-cms-command="cart.open">Cart</button>');
    try {
      const order = [];
      const plain = page.document.getElementById('plain');
      const button = page.document.getElementById('add');
      plain.addEventListener('click', () => order.push('plain'));
      button.addEventListener('click', () => order.push('vendor'));
      page.document.addEventListener('click', () => order.push('document'));
      page.fire(plain, 'click', { detail: 1, button: 0 });
      assert.deepEqual(order, ['plain', 'document']);
      const event = page.fire(button, 'click', { detail: 1, button: 0 });
      assert.deepEqual(order, ['plain', 'document']);
      assert.equal(event.defaultPrevented, true);
      assert.equal(page.calls.some((call) => call.url), false);
    }
    finally {
      page.close();
    }
  });

  test('bubbling the same listener lets the vendor handler run first', () => {
    const source = commerceRuntimeScript({ routes: ROUTES, language: 'nb' });
    const bubbled = source.replace("window.addEventListener('click', onClick, true);", "window.addEventListener('click', onClick, false);");
    assert.notEqual(bubbled, source);
    assert.equal(source.split("window.addEventListener('click', onClick, true);").length, 2);
    const page = openPage('<button id="add" data-cms-command="cart.open">Cart</button>', { script: bubbled });
    try {
      const order = [];
      const button = page.document.getElementById('add');
      button.addEventListener('click', () => order.push('vendor'));
      page.document.addEventListener('click', () => order.push('document'));
      page.fire(button, 'click', { detail: 1, button: 0 });
      assert.equal(order[0], 'vendor');
    }
    finally {
      page.close();
    }
  });

  test('cart.add sends the only variant of a product whose variant is not called default', async () => {
    const page = openPage('<button id="add" data-cms-command="cart.add" data-cms-product="hat">Add</button>', {
      fetchImpl(url) {
        if (String(url).includes('/catalog'))
          return Promise.resolve(jsonResponse(200, catalogOf([{ id: 'hat', variants: [{ id: 'only' }], kind: 'physical', buyable: true }])));
        return Promise.resolve(jsonResponse(200, { count: 1 }));
      },
    });
    try {
      page.fire(page.document.getElementById('add'), 'click', { detail: 1, button: 0 });
      await flush();
      const post = page.calls.find((call) => call.url === '/api/cms/cart/add');
      assert.deepEqual(JSON.parse(post.opts.body), { productId: 'hat', quantity: 1, variantId: 'only' });
    }
    finally {
      page.close();
    }
  });

  test('a data-cms-command that names an inherited property is not a command', async () => {
    const page = openPage('<a id="x" data-cms-command="toString" href="#x">x</a>');
    try {
      const e = page.fire(page.document.getElementById('x'), 'click', { detail: 1, button: 0 });
      assert.equal(e.defaultPrevented, false);
      assert.equal(page.calls.length, 0);
    }
    finally {
      page.close();
    }
  });

  test('cart.add posts JSON for one variant and updates the cart count', async () => {
    const page = openPage('<span id="count" data-cms-slot="cart.count" hidden>0</span><a id="asoldi-cart-fab" href="/api/cms/cart"><span>0</span></a><button id="add" data-cms-command="cart.add" data-cms-product="p1">Add</button>', {
      fetchImpl(url) {
        if (String(url).includes('/catalog'))
          return Promise.resolve(jsonResponse(200, catalogOf([{ id: 'p1', variants: [{ id: 'default' }], kind: 'physical', buyable: true }])));
        return Promise.resolve(jsonResponse(200, { count: 2 }));
      },
    });
    try {
      assert.equal(page.calls.length, 0);
      page.fire(page.document.getElementById('add'), 'click', { detail: 1, button: 0 });
      await flush();
      const post = page.calls.find((call) => call.url === '/api/cms/cart/add');
      assert.equal(post.opts.method, 'POST');
      assert.equal(post.opts.credentials, 'same-origin');
      assert.equal(post.opts.headers['Content-Type'], 'application/json');
      assert.equal(post.opts.headers.Accept, 'application/json');
      assert.deepEqual(JSON.parse(post.opts.body), { productId: 'p1', quantity: 1 });
      const count = page.document.getElementById('count');
      assert.equal(count.textContent, '2');
      assert.equal(count.hasAttribute('hidden'), false);
      assert.equal(page.document.querySelector('#asoldi-cart-fab span').textContent, '2');
      const toast = page.document.getElementById('cms-toast');
      assert.equal(toast.getAttribute('role'), 'status');
      assert.equal(toast.getAttribute('aria-live'), 'polite');
      assert.equal(toast.getAttribute('aria-atomic'), 'true');
      assert.match(toast.textContent, /Lagt i handlekurven/);
      assert.equal(toast.querySelector('a').getAttribute('href'), '/handlekurv');
      assert.equal(page.focusLog.length, 0);
    }
    finally {
      page.close();
    }
  });

  test('a keyboard add focuses the cart link and a mouse add does not', async () => {
    const html = '<button id="mouse" data-cms-command="cart.add" data-cms-product="p1">Add</button><button id="key" data-cms-command="cart.add" data-cms-product="p1">Add</button>';
    const fetchImpl = (url) => Promise.resolve(String(url).includes('/catalog')
      ? jsonResponse(200, catalogOf([{ id: 'p1', variants: [{ id: 'default' }], kind: 'physical', buyable: true }]))
      : jsonResponse(200, { count: 1 }));
    const mouse = openPage(html, { fetchImpl });
    try {
      mouse.fire(mouse.document.getElementById('mouse'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.equal(mouse.focusLog.length, 0);
      assert.equal(mouse.document.querySelector('.cms-toast-link').textContent, 'Gå til handlekurven');
    }
    finally {
      mouse.close();
    }
    const keys = openPage(html, { fetchImpl });
    try {
      keys.fire(keys.document.getElementById('key'), 'click', { detail: 0, button: 0 });
      await flush();
      assert.equal(keys.focusLog.length, 1);
      assert.equal(keys.focusLog[0].className, 'cms-toast-link');
    }
    finally {
      keys.close();
    }
  });

  test('several variants open the product page unless a variant is chosen', async () => {
    const multi = { id: 'mug', variants: [{ id: 'a' }, { id: 'b' }], kind: 'physical', buyable: true };
    const page = openPage('<button id="open" data-cms-command="cart.add" data-cms-product="mug">Add</button><button id="pick" data-cms-command="cart.add" data-cms-product="mug" data-cms-variant="a">Add</button>', {
      fetchImpl(url) {
        if (String(url).includes('/catalog'))
          return Promise.resolve(jsonResponse(200, catalogOf([multi])));
        return Promise.resolve(jsonResponse(200, { count: 1 }));
      },
    });
    try {
      page.fire(page.document.getElementById('open'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.deepEqual(page.assigned, ['/produkter/mug']);
      assert.equal(page.calls.some((call) => call.url === '/api/cms/cart/add'), false);
      page.fire(page.document.getElementById('pick'), 'click', { detail: 1, button: 0 });
      await flush();
      const post = page.calls.find((call) => call.url === '/api/cms/cart/add');
      assert.deepEqual(JSON.parse(post.opts.body), { productId: 'mug', variantId: 'a', quantity: 1 });
      assert.equal(page.calls.filter((call) => String(call.url).includes('/catalog')).length, 1);
    }
    finally {
      page.close();
    }
  });

  test('data-cms-then and the navigation commands use the route table', async () => {
    const page = openPage([
      '<button id="then" data-cms-command="cart.add" data-cms-product="p1" data-cms-then="cart">Add</button>',
      '<a id="cart" data-cms-command="cart.open" href="/old">Cart</a>',
      '<a id="pay" data-cms-command="checkout.start">Pay</a>',
      '<a id="account" data-cms-command="account.open">Account</a>',
      '<a id="book" data-cms-command="booking.open" data-cms-product="p9">Book</a>',
      '<a id="book-empty" data-cms-command="booking.open" href="/fallback">Book</a>',
      '<a id="newtab" data-cms-command="cart.open" href="/old">Cart</a>',
    ].join(''), {
      routes: { ...ROUTES, booking: '' },
      fetchImpl: (url) => Promise.resolve(String(url).includes('/catalog')
        ? jsonResponse(200, catalogOf([{ id: 'p1', variants: [{ id: 'default' }], kind: 'physical', buyable: true }]))
        : jsonResponse(200, { count: 1 })),
    });
    try {
      page.fire(page.document.getElementById('then'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.deepEqual(page.assigned, ['/handlekurv']);
      assert.equal(page.document.getElementById('cms-toast'), null);
      page.assigned.length = 0;
      page.fire(page.document.getElementById('cart'), 'click', { detail: 1, button: 0 });
      page.fire(page.document.getElementById('pay'), 'click', { detail: 1, button: 0 });
      page.fire(page.document.getElementById('account'), 'click', { detail: 1, button: 0 });
      page.fire(page.document.getElementById('book'), 'click', { detail: 1, button: 0 });
      page.fire(page.document.getElementById('book-empty'), 'click', { detail: 1, button: 0 });
      const modified = page.fire(page.document.getElementById('newtab'), 'click', { detail: 1, button: 0, ctrlKey: true });
      assert.equal(modified.defaultPrevented, false);
      assert.deepEqual(page.assigned, ['/handlekurv', '/kasse', '/min-side', '/produkter/p9', '/fallback']);
    }
    finally {
      page.close();
    }
  });

  test('a cart.add form is left to submit and gains action, method and a product field', () => {
    const page = openPage('<form id="buy" data-cms-command="cart.add" data-cms-product="p1"><button id="go">Add</button></form>');
    try {
      const form = page.document.getElementById('buy');
      assert.equal(form.getAttribute('action'), '/api/cms/cart/add');
      assert.equal(form.getAttribute('method'), 'post');
      assert.equal(form.querySelector('input[name="product"]').value, 'p1');
      const order = [];
      page.document.getElementById('go').addEventListener('click', () => order.push('vendor'));
      const event = page.fire(page.document.getElementById('go'), 'click', { detail: 1, button: 0 });
      assert.equal(event.defaultPrevented, false);
      assert.deepEqual(order, ['vendor']);
      assert.equal(page.calls.some((call) => call.url), false);
    }
    finally {
      page.close();
    }
  });

  test('the catalog is fetched once, a failed post shows text, and a message is not parsed as HTML', async () => {
    const storage = memoryStorage();
    let posts = 0;
    const page = openPage('<button id="a" data-cms-command="cart.add" data-cms-product="p1">Add</button><button id="b" data-cms-command="cart.add" data-cms-item="product:p1">Add</button>', {
      storage,
      fetchImpl(url) {
        if (String(url).includes('/catalog'))
          return Promise.resolve(jsonResponse(200, catalogOf([{ id: 'p1', variants: [{ id: 'default' }], kind: 'physical', buyable: true }])));
        posts += 1;
        if (posts === 1)
          return Promise.resolve(jsonResponse(500, {}));
        return Promise.resolve(jsonResponse(400, { message: '<img src=x onerror=alert(1)>' }));
      },
    });
    try {
      assert.equal(page.calls.length, 0);
      page.fire(page.document.getElementById('a'), 'click', { detail: 1, button: 0 });
      await flush();
      page.fire(page.document.getElementById('b'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.equal(page.calls.filter((call) => String(call.url).includes('/catalog')).length, 1);
      assert.equal(storage.getItem('cms:catalog:v1') != null, true);
      const toast = page.document.getElementById('cms-toast');
      assert.equal(toast.querySelector('img'), null);
      assert.equal(toast.querySelector('a'), null);
      assert.match(toast.textContent, /<img src=x onerror=alert\(1\)>/);
      const again = openPage('<button id="a" data-cms-command="cart.add" data-cms-product="p1">Add</button>', {
        fetchImpl: () => Promise.resolve(jsonResponse(500, {})),
      });
      try {
        again.fire(again.document.getElementById('a'), 'click', { detail: 1, button: 0 });
        await flush();
        const failed = again.document.getElementById('cms-toast');
        assert.match(failed.textContent, /Kunne ikke legge i handlekurven/);
        assert.equal(failed.querySelector('a'), null);
      }
      finally {
        again.close();
      }
    }
    finally {
      page.close();
    }
  });

  test('a 400 answer without a catalog opens the product page', async () => {
    const page = openPage('<button id="add" data-cms-command="cart.add" data-cms-product="mug">Add</button>', {
      fetchImpl(url) {
        if (String(url).includes('/catalog'))
          return Promise.resolve(jsonResponse(500, {}));
        return Promise.resolve(jsonResponse(400, { message: 'Velg en variant.' }));
      },
    });
    try {
      page.fire(page.document.getElementById('add'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.equal(page.calls.filter((call) => call.url === '/api/cms/cart/add').length, 1);
      assert.deepEqual(page.assigned, ['/produkter/mug']);
      assert.equal(page.document.getElementById('add').hasAttribute('aria-busy'), false);
    }
    finally {
      page.close();
    }
  });

  test('the toast text is cleared after 6 seconds', async () => {
    const page = openPage('<button id="add" data-cms-command="cart.add" data-cms-product="p1">Add</button>', {
      fetchImpl: (url) => Promise.resolve(String(url).includes('/catalog')
        ? jsonResponse(200, catalogOf([{ id: 'p1', variants: [{ id: 'default' }], kind: 'physical', buyable: true }]))
        : jsonResponse(200, { count: 1 })),
    });
    try {
      const timers = [];
      page.window.setTimeout = (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      };
      page.fire(page.document.getElementById('add'), 'click', { detail: 1, button: 0 });
      await flush();
      const toast = page.document.getElementById('cms-toast');
      assert.match(toast.textContent, /Lagt i handlekurven/);
      assert.equal(toast.style.display, 'block');
      assert.deepEqual(timers.map((timer) => timer.ms), [6000]);
      timers[0].fn();
      assert.equal(toast.textContent, '');
      assert.equal(toast.style.display, 'none', 'an emptied toast takes no room on the page');
      assert.equal(page.document.getElementById('cms-toast'), toast, 'the live region stays in the page');
    }
    finally {
      page.close();
    }
  });

  test('a command click still reaches the site analytics', async () => {
    const posts = [];
    const page = openPage('<button id="add" data-cms-command="cart.add" data-cms-product="p1">Legg i handlekurv</button><a id="cart" data-cms-command="cart.open" href="/handlekurv">Handlekurv</a><button id="plain">Legg i handlekurv</button>', {
      extra(win, document) {
        runCollect(win, document, posts);
      },
    });
    try {
      const order = [];
      const button = page.document.getElementById('add');
      button.addEventListener('click', () => order.push('vendor'));
      page.fire(button, 'click', { detail: 1, button: 0 });
      await flush();
      assert.deepEqual(order, []);
      assert.equal(eventsOf(posts, 'add_to_cart').length, 1);
      page.fire(page.document.getElementById('cart'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.deepEqual(eventsOf(posts, 'cta').map((event) => event.href), ['/handlekurv']);
      const modified = page.fire(page.document.getElementById('cart'), 'click', { detail: 1, button: 0, ctrlKey: true });
      await flush();
      assert.equal(modified.defaultPrevented, false);
      assert.deepEqual(eventsOf(posts, 'cta').map((event) => event.href), ['/handlekurv', '/handlekurv']);
      const beforePlain = eventsOf(posts, 'add_to_cart').length;
      page.fire(page.document.getElementById('plain'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.equal(eventsOf(posts, 'add_to_cart').length, beforePlain + 1);
    }
    finally {
      page.close();
    }
  });

  test('without the command event the analytics script records no add to cart', async () => {
    const source = commerceRuntimeScript({ routes: ROUTES, language: 'nb' });
    const silent = source.replace('announce(el, command);', '');
    assert.notEqual(silent, source);
    const posts = [];
    const page = openPage('<button id="add" data-cms-command="cart.add" data-cms-product="p1">Legg i handlekurv</button>', {
      script: silent,
      extra(win, document) {
        runCollect(win, document, posts);
      },
    });
    try {
      page.fire(page.document.getElementById('add'), 'click', { detail: 1, button: 0 });
      await flush();
      assert.equal(eventsOf(posts, 'add_to_cart').length, 0);
      assert.equal(eventsOf(posts, 'pageview').length, 1);
    }
    finally {
      page.close();
    }
  });

  test('window.__CMS__.routes replaces the embedded routes', () => {
    const page = openPage('<a id="cart" data-cms-command="cart.open" href="/old">Cart</a>', {
      cmsRoutes: { ...ROUTES, cart: '/bag' },
    });
    try {
      page.fire(page.document.getElementById('cart'), 'click', { detail: 1, button: 0 });
      assert.deepEqual(page.assigned, ['/bag']);
    }
    finally {
      page.close();
    }
  });
});

test('the commerce script is plain and the tag follows the content runtime', () => {
  const source = commerceRuntimeScript({ routes: ROUTES, language: 'nb' });
  assert.match(source, /window\.addEventListener\('click', onClick, true\);/);
  assert.doesNotMatch(source, /=>/);
  assert.doesNotMatch(source, /innerHTML/);
  assert.match(source, /Lagt i handlekurven/);
  assert.match(commerceRuntimeScript({ routes: ROUTES, language: 'en' }), /Added to cart/);
  assert.equal(commerceStrings('sv').viewCart, 'View cart');
  assert.equal(commerceStrings('').added, 'Lagt i handlekurven');
  const html = '<html><body><p>Hi</p></body></html>';
  const plain = injectSiteRuntimes(html, { editor: false });
  assert.equal(injectSiteRuntimes(html, { editor: false, seed: { version: 1 } }), plain);
  assert.equal(plain.includes('commerce-runtime.js'), false);
  const commanded = '<html><body><button data-cms-command="cart.add">Add</button></body></html>';
  const once = injectSiteRuntimes(commanded, { editor: false });
  assert.ok(once.includes(COMMERCE_RUNTIME_TAG));
  assert.ok(once.indexOf('content-runtime.js') < once.indexOf('commerce-runtime.js'));
  assert.equal(once.split('commerce-runtime.js').length, 2);
  assert.equal(injectSiteRuntimes(once, { editor: false, seed: { version: 2 } }).split('commerce-runtime.js').length, 2);
  const versioned = injectSiteRuntimes(html, { editor: false, seed: { version: 2 } });
  assert.ok(versioned.includes(COMMERCE_RUNTIME_TAG));
  const editor = injectSiteRuntimes(commanded, { editor: true, seed: { version: 2 } });
  assert.equal(editor.includes('commerce-runtime.js'), false);
  assert.ok(injectSiteRuntimes('<html><body><b DATA-CMS-COMMAND="cart.open"></b></body></html>', { editor: false }).includes('commerce-runtime.js'));
});

test('COMMAND_HANDLERS matches the command list for version 2 and version 1 routes', () => {
  assert.deepEqual(Object.keys(COMMAND_HANDLERS), [...CMS_COMMANDS]);
  for (const name of CMS_COMMANDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(COMMAND_HANDLERS, name), true);
    assert.equal(typeof COMMAND_HANDLERS[name], 'function');
  }
  const routes = commerceRoutes(V2);
  assert.equal(routes.cart, '/handlekurv');
  assert.equal(routes.product, '/produkter/:slug');
  assert.deepEqual(COMMAND_HANDLERS['cart.add']({ routes, productId: 'p1', form: true }), { action: '/api/cms/cart/add', method: 'post' });
  assert.deepEqual(COMMAND_HANDLERS['cart.add']({ routes, productId: 'p1' }), { href: '/produkter/p1' });
  assert.equal(COMMAND_HANDLERS['cart.add']({ routes }), null);
  assert.deepEqual(COMMAND_HANDLERS['cart.open']({ routes }), { href: '/handlekurv' });
  assert.deepEqual(COMMAND_HANDLERS['checkout.start']({ routes }), { href: '/kasse' });
  assert.deepEqual(COMMAND_HANDLERS['account.open']({ routes }), { href: '/min-side' });
  assert.deepEqual(COMMAND_HANDLERS['booking.open']({ routes, productId: 'p1' }), { href: '/produkter/p1' });
  assert.deepEqual(COMMAND_HANDLERS['booking.open']({ routes }), { href: '/bestill-time' });
  const legacy = commerceRoutes({ version: 1 });
  assert.deepEqual(legacy, { ...LEGACY_COMMERCE_ROUTES });
  assert.deepEqual(COMMAND_HANDLERS['cart.open']({ routes: legacy }), { href: '/api/cms/cart' });
  assert.deepEqual(COMMAND_HANDLERS['checkout.start']({ routes: legacy }), { href: '/api/cms/cart' });
  assert.deepEqual(COMMAND_HANDLERS['account.open']({ routes: legacy }), { href: '/api/cms/account' });
  assert.deepEqual(COMMAND_HANDLERS['cart.add']({ routes: legacy, productId: 'p1' }), { href: '/api/cms/shop/product/p1' });
  assert.equal(COMMAND_HANDLERS['booking.open']({ routes: legacy }), null);
  for (const name of ['cart.open', 'checkout.start', 'account.open']) {
    assert.equal(COMMAND_HANDLERS[name]({ routes: {} }), null, name);
    assert.equal(COMMAND_HANDLERS[name](), null, name);
  }
  assert.equal(commandFallback('cart.empty', { routes }), null);
  assert.deepEqual(commandFallback('cart.open', { routes }), { href: '/handlekurv' });
  for (const row of REGISTRY) {
    if (row.kind === 'command' && row.since === '2.3.0')
      assert.equal(typeof COMMAND_HANDLERS[row.name], 'function', row.name);
  }
});

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        type: String(res.headers['content-type'] || ''),
        cache: String(res.headers['cache-control'] || ''),
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    }).on('error', reject);
  });
}

async function withCms(seed, fn) {
  const data = mkdtempSync(path.join(tmpdir(), 'cms-commerce-'));
  const publicDir = mkdtempSync(path.join(tmpdir(), 'cms-commerce-pub-'));
  writeFileSync(path.join(publicDir, 'index.html'), '<html><body>home</body></html>');
  const router = createCmsRoutes({
    dataPath: data,
    hubUrl: '',
    siteKey: 'commerce-test',
    adminSecret: 'test-secret',
    siteSeed: seed,
    publicPath: publicDir,
  });
  const app = express();
  app.use('/api/cms', router);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, data);
  }
  finally {
    router.cms.scheduler.stop();
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    rmSync(data, { recursive: true, force: true });
    rmSync(publicDir, { recursive: true, force: true });
  }
}

test('the commerce runtime is a core route and is not recorded as a shop block', async () => {
  assert.equal(ROUTE_FEATURES['GET /commerce-runtime.js'], 'core');
  await withCms(V2, async (origin, data) => {
    const runtime = await get(`${origin}/api/cms/commerce-runtime.js`);
    assert.equal(runtime.status, 200);
    const file = featureBlocksPath(data);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const afterRuntime = existsSync(file) ? readFileSync(file, 'utf8') : '';
    assert.equal(afterRuntime.includes('GET /commerce-runtime.js'), false);
    await get(`${origin}/api/cms/catalog`);
    const started = Date.now();
    let text = afterRuntime;
    while (Date.now() - started < 2000) {
      text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      if (text.includes('GET /catalog'))
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.match(text, /GET \/catalog/);
    assert.equal(text.includes('GET /commerce-runtime.js'), false);
  });
});

test('GET /commerce-runtime.js is cached and carries the site cart route', async () => {
  await withCms(V2, async (origin) => {
    const res = await get(`${origin}/api/cms/commerce-runtime.js`);
    assert.equal(res.status, 200);
    assert.match(res.type, /application\/javascript/);
    assert.equal(res.cache, 'public, max-age=3600');
    assert.match(res.body, /\/handlekurv/);
  });
  await withCms({ version: 1, site: { language: 'nb', name: 'Example' } }, async (origin) => {
    const res = await get(`${origin}/api/cms/commerce-runtime.js`);
    assert.equal(res.status, 200);
    assert.match(res.type, /application\/javascript/);
    assert.equal(res.cache, 'public, max-age=3600');
    assert.match(res.body, /\/api\/cms\/cart/);
    assert.doesNotMatch(res.body, /\/handlekurv/);
  });
});
