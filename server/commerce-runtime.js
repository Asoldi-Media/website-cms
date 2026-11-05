/** Browser clicks for `data-cms-command`, and the no-JavaScript fallbacks the server sets. */
import { CMS_COMMANDS } from './capabilities.js';
import { buildPath, resolveRoutes, routeLanguage } from './routes-map.js';
import { siteSeedVersion } from './site-seed.js';

export const COMMERCE_RUNTIME_VERSION = 1;
export const COMMERCE_RUNTIME_TAG = `<script src="/api/cms/commerce-runtime.js?v=${COMMERCE_RUNTIME_VERSION}" defer></script>`;

/** Paths a site without a route table still serves. */
export const LEGACY_COMMERCE_ROUTES = Object.freeze({
    cart: '/api/cms/cart',
    checkout: '/api/cms/cart',
    account: '/api/cms/account',
    product: '/api/cms/shop/product/:slug',
    booking: '',
});

const COMMERCE_KEYS = Object.freeze(['cart', 'checkout', 'account', 'booking', 'product']);

/** Cart, checkout, account, booking and product paths for this seed. */
export function commerceRoutes(seed) {
    const resolved = resolveRoutes(seed);
    const out = { ...LEGACY_COMMERCE_ROUTES };
    if (!resolved)
        return out;
    for (const key of COMMERCE_KEYS) {
        if (typeof resolved[key] === 'string')
            out[key] = resolved[key];
    }
    return out;
}

export const COMMERCE_STRINGS = Object.freeze({
    nb: Object.freeze({
        added: 'Lagt i handlekurven',
        viewCart: 'Gå til handlekurven',
        failed: 'Kunne ikke legge i handlekurven. Prøv igjen.',
    }),
    en: Object.freeze({
        added: 'Added to cart',
        viewCart: 'View cart',
        failed: 'Could not add to cart. Please try again.',
    }),
});

/** Toast strings for the active route language. */
export function commerceStrings(language) {
    return COMMERCE_STRINGS[routeLanguage(language)];
}

function productHref(routes, productId) {
    if (!productId)
        return null;
    return buildPath('product', { slug: productId }, routes || {});
}

function routeHref(ctx, key) {
    const href = ctx && ctx.routes ? ctx.routes[key] : '';
    return typeof href === 'string' && href ? { href } : null;
}

/** No-JavaScript fallback for each `data-cms-command`. One own key per command. */
export const COMMAND_HANDLERS = Object.freeze({
    'cart.add'(ctx) {
        if (ctx && ctx.form)
            return { action: '/api/cms/cart/add', method: 'post' };
        const href = productHref(ctx && ctx.routes, ctx && ctx.productId);
        return href ? { href } : null;
    },
    'cart.open'(ctx) {
        return routeHref(ctx, 'cart');
    },
    'checkout.start'(ctx) {
        return routeHref(ctx, 'checkout');
    },
    'account.open'(ctx) {
        return routeHref(ctx, 'account');
    },
    'booking.open'(ctx) {
        const routes = ctx && ctx.routes;
        if (ctx && ctx.productId) {
            const href = productHref(routes, ctx.productId);
            return href ? { href } : null;
        }
        if (!routes || !routes.booking)
            return null;
        return { href: routes.booking };
    },
});

/** Fallback for one command, or null when the command is not one of ours. */
export function commandFallback(command, ctx) {
    if (!Object.prototype.hasOwnProperty.call(COMMAND_HANDLERS, command))
        return null;
    return COMMAND_HANDLERS[command](ctx);
}

/** Whether this HTML response should load the commerce runtime. */
export function wantsCommerceRuntime(html, { seed = null, editor = false } = {}) {
    if (editor)
        return false;
    if (siteSeedVersion(seed) >= 2)
        return true;
    return /data-cms-command\s*=/i.test(String(html || ''));
}

/** Browser script. Routes come from `window.__CMS__.routes` when that object exists. */
export function commerceRuntimeScript({ routes, language } = {}) {
    const json = JSON.stringify({
        routes: routes || {},
        strings: commerceStrings(language),
        endpoints: { add: '/api/cms/cart/add', catalog: '/api/cms/catalog' },
    }).replace(/</g, '\\u003c');
    const commands = JSON.stringify(Object.fromEntries(CMS_COMMANDS.map((name) => [name, 1])));
    return `(function(){
if (window.__cmsCommerceRuntime) return; window.__cmsCommerceRuntime = true;
var CFG = ${json};
var routes = CFG.routes || {};
if (window.__CMS__ && window.__CMS__.routes && typeof window.__CMS__.routes === 'object') routes = window.__CMS__.routes;
var strings = CFG.strings || {};
var endpoints = CFG.endpoints || {};
var COMMANDS = ${commands};
var toastEl = null;
var toastGen = 0;
function go(url){ if (url) window.location.assign(url); }
function productPath(id){
  var pattern = routes.product || '';
  if (!id || pattern.indexOf(':slug') < 0) return '';
  return pattern.replace(':slug', encodeURIComponent(String(id)));
}
function itemId(value){
  if (!value || value.indexOf('product:') !== 0) return '';
  return value.slice(8);
}
function productIdOf(el){
  var own = el.getAttribute('data-cms-product');
  if (own) return own;
  var fromItem = itemId(el.getAttribute('data-cms-item'));
  if (fromItem) return fromItem;
  var cur = el.parentElement;
  while (cur){
    var product = cur.getAttribute('data-cms-product');
    if (product) return product;
    var item = itemId(cur.getAttribute('data-cms-item'));
    if (item) return item;
    var id = cur.getAttribute('data-cms-product-id');
    if (id) return id;
    cur = cur.parentElement;
  }
  return '';
}
function variantOf(el){
  var own = el.getAttribute('data-cms-variant');
  if (own) return own;
  var cur = el.parentElement;
  while (cur){
    var variant = cur.getAttribute('data-cms-variant');
    if (variant) return variant;
    cur = cur.parentElement;
  }
  return '';
}
function quantityOf(el){
  var n = parseInt(el.getAttribute('data-cms-qty'), 10);
  if (!isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}
function readCatalog(){
  try {
    var raw = window.sessionStorage.getItem('cms:catalog:v1');
    if (!raw) return null;
    var box = JSON.parse(raw);
    if (!box || typeof box.t !== 'number' || !box.d) return null;
    if (Date.now() - box.t > 60000) return null;
    return box.d;
  } catch (err) { return null; }
}
function writeCatalog(data){
  try { window.sessionStorage.setItem('cms:catalog:v1', JSON.stringify({ t: Date.now(), d: data })); }
  catch (err) {}
}
function loadCatalog(){
  var cached = readCatalog();
  if (cached) return Promise.resolve(cached);
  return window.fetch(endpoints.catalog, { credentials: 'same-origin' }).then(function(res){
    if (!res || !res.ok) return null;
    return res.json();
  }).then(function(data){
    if (!data) return null;
    writeCatalog(data);
    return data;
  }).catch(function(){ return null; });
}
function findProduct(catalog, id){
  var products = catalog && catalog.products;
  if (!products || !products.length) return null;
  for (var i = 0; i < products.length; i++){
    if (products[i] && String(products[i].id) === String(id)) return products[i];
  }
  return null;
}
function mustChoose(product, variantId){
  if (!product) return false;
  var variants = product.variants || [];
  if (variants.length > 1 && !variantId) return true;
  if (product.kind === 'booking' || product.kind === 'giftcard') return true;
  if (product.buyable === false) return true;
  return false;
}
function ensureToast(){
  if (toastEl && toastEl.ownerDocument === document) return toastEl;
  toastEl = document.getElementById('cms-toast');
  if (!toastEl){
    toastEl = document.createElement('div');
    toastEl.id = 'cms-toast';
    toastEl.className = 'cms-ui cms-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.setAttribute('aria-atomic', 'true');
    toastEl.style.cssText = 'display:none;position:fixed;right:16px;bottom:16px;z-index:2147483000;padding:12px 16px;border-radius:var(--cms-radius, 8px);background:var(--cms-bg, #fff);color:inherit;border:1px solid rgba(0,0,0,.2);box-shadow:0 8px 24px rgba(0,0,0,.18)';
    if (document.body) document.body.appendChild(toastEl);
  }
  return toastEl;
}
function showToast(message, withLink, focusLink){
  var el = ensureToast();
  if (!el) return;
  toastGen += 1;
  var gen = toastGen;
  el.textContent = '';
  var span = document.createElement('span');
  span.textContent = message || '';
  el.appendChild(span);
  el.style.display = 'block';
  var link = null;
  if (withLink && routes.cart){
    link = document.createElement('a');
    link.className = 'cms-toast-link';
    link.href = routes.cart;
    link.textContent = strings.viewCart || '';
    link.style.cssText = 'margin-left:12px;color:inherit;text-decoration:underline';
    el.appendChild(link);
  }
  var clear = function(){
    if (gen !== toastGen || !toastEl) return;
    if (toastEl.contains(document.activeElement)){ window.setTimeout(clear, 6000); return; }
    toastEl.textContent = '';
    toastEl.style.display = 'none';
  };
  window.setTimeout(clear, 6000);
  if (focusLink && link) link.focus();
}
function showCount(count){
  var text = String(count);
  var nodes = document.querySelectorAll('[data-cms-slot="cart.count"]');
  for (var i = 0; i < nodes.length; i++){
    nodes[i].textContent = text;
    if (Number(count) > 0) nodes[i].removeAttribute('hidden');
  }
  var fab = document.querySelector('#asoldi-cart-fab span');
  if (fab) fab.textContent = text;
}
function finishAdd(el, keyboard){
  var then = el.getAttribute('data-cms-then') || '';
  if (then === 'cart'){ go(routes.cart || ''); return; }
  if (then === 'checkout'){ go(routes.checkout || ''); return; }
  showToast(strings.added || '', true, keyboard);
}
function addToCart(el, keyboard){
  var id = productIdOf(el);
  if (!id) return;
  if (el.getAttribute('aria-busy') === 'true') return;
  el.setAttribute('aria-busy', 'true');
  var variantId = variantOf(el);
  var quantity = quantityOf(el);
  var hadCatalog = false;
  loadCatalog().then(function(catalog){
    hadCatalog = !!catalog;
    var product = findProduct(catalog, id);
    if (mustChoose(product, variantId)){
      go(productPath(id) || el.getAttribute('href') || '');
      return null;
    }
    var payload = { productId: id, quantity: quantity };
    if (variantId) payload.variantId = variantId;
    else if (product && product.variants && product.variants.length === 1 && product.variants[0] && product.variants[0].id != null && String(product.variants[0].id) !== 'default') payload.variantId = String(product.variants[0].id);
    return window.fetch(endpoints.add, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload)
    });
  }).then(function(res){
    if (!res) return null;
    var read = res.json ? res.json() : null;
    return Promise.resolve(read).then(function(data){
      return { res: res, data: data };
    }, function(){
      return { res: res, data: null };
    });
  }).then(function(pack){
    if (!pack) return;
    if (pack.res.ok){
      if (pack.data && pack.data.count != null) showCount(pack.data.count);
      finishAdd(el, keyboard);
      return;
    }
    if (pack.res.status === 400 && !hadCatalog){
      go(productPath(id) || el.getAttribute('href') || '');
      return;
    }
    var message = pack.data && typeof pack.data.message === 'string' && pack.data.message ? pack.data.message : (strings.failed || '');
    showToast(message, false, false);
  }).catch(function(){
    showToast(strings.failed || '', false, false);
  }).then(function(){
    el.removeAttribute('aria-busy');
  });
}
function navigate(el, command){
  var id = productIdOf(el);
  var target = '';
  if (command === 'cart.open') target = routes.cart || '';
  else if (command === 'checkout.start') target = routes.checkout || '';
  else if (command === 'account.open') target = routes.account || '';
  else if (command === 'booking.open') target = id ? productPath(id) : (routes.booking || '');
  if (!target) target = el.getAttribute('href') || '';
  go(target);
}
function announce(el, command){
  try {
    var CE = window.CustomEvent;
    if (typeof CE !== 'function' || !el.dispatchEvent) return;
    el.dispatchEvent(new CE('cms:command', { bubbles: true, cancelable: false, detail: { command: command } }));
  } catch (err) {}
}
function onClick(e){
  var el = e.target && e.target.closest && e.target.closest('[data-cms-command]');
  if (!el) return;
  var command = el.getAttribute('data-cms-command') || '';
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, command)) return;
  if (String(el.tagName).toUpperCase() === 'FORM') return;
  announce(el, command);
  e.stopImmediatePropagation();
  var href = el.getAttribute('href');
  var modified = !!(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (typeof e.button === 'number' && e.button !== 0));
  if (modified && String(el.tagName).toUpperCase() === 'A' && href) return;
  e.preventDefault();
  if (command === 'cart.add') addToCart(el, e.detail === 0);
  else navigate(el, command);
}
function prepareForms(){
  var forms = document.querySelectorAll('form[data-cms-command="cart.add"]');
  for (var i = 0; i < forms.length; i++){
    var form = forms[i];
    if (!form.getAttribute('action')){
      form.setAttribute('action', endpoints.add);
      form.setAttribute('method', 'post');
    }
    var id = productIdOf(form);
    if (!id || form.querySelector('input[name="product"]')) continue;
    var input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'product';
    input.value = id;
    form.appendChild(input);
  }
}
prepareForms();
window.addEventListener('click', onClick, true);
})();`;
}
