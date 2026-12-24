/**
 * Public storefront routes: product page, cart, checkout, return, hub notifications.
 * A version 1 site keeps the pages it has today. A version 2 site with a route table
 * renders the same shop inside the site's own page shell.
 */
import express from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { clearCart, cartCount, emptyCart, readCart, readOrderRef, writeCart, writeOrderRef } from './cart.js';
import { hashToken } from './index.js';
import { lineKey } from './pricing.js';
import { normalizeCode } from './discounts.js';
import { discountHandoff, mountDiscountRoute } from './discount-links.js';
import { touchForCheckout } from '../attribution.js';
import { checkoutCapiFields } from '../integrations/meta-capi.js';
import { normalizeGiftcardCode } from './giftcards.js';
import { productJsonLd } from './product.js';
import { isPublicProduct } from '../catalog.js';
import { productRating } from '../reviews.js';
import { sellerBlock } from './documents.js';
import { cartPage, layout, messagePage, productPage, resultPage } from './pages.js';
import { bookingFragment, cartFragment, checkoutFragment, messageFragment, productBuyFragment, productFragment, resultFragment } from './fragments.js';
import { minorFactor } from './money.js';
import { clientIp as requestAddress } from '../login-limiter.js';
import { consentBlock, consentTexts, REMINDER_EMAIL_REQUIRED_MESSAGE } from '../email/consent-block.js';
import { localizeMessage, localizeSetting, storefrontLanguage, storefrontStrings } from '../i18n/index.js';
import { isPublicAnalyticsEnabled } from '../analytics-flag.js';
import { preparePublicHtml } from '../html-tracker.js';
import { defaultRobotsForKind, renderInShell } from '../page-shell.js';
import { applyHead as applySeoHead, buildContentHead } from '../seo-head.js';
import { isIndexableHost, seoActive } from '../seo-host-guard.js';
import { notFoundFragment, unavailableFragment } from '../content-fragments.js';
import { sendUnavailable } from '../ssr-errors.js';
import { bookingWired, buildPath, matchRoute, resolveRoutes } from '../routes-map.js';
import { waitlistAdvertised, waitlistEligible } from '../waitlist.js';

const RECOVER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ORDER_REF_RE = /^chk_[0-9a-f]{24}$/;
const PROVIDER_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const SITE_KEYS = new Set(['cart', 'checkout', 'orderConfirmation', 'account', 'product', 'booking']);
/** The legal page route keys: rendered by the legal pages handler (server/legal), not by this storefront. */
const LEGAL_KEYS = new Set(['legalTerms', 'legalPrivacy', 'legalCookies']);
const NO_STORE = new Set(['cart', 'checkout', 'order-confirmation', 'account']);
const shellContext = new AsyncLocalStorage();

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

/** The purchase report must never fail the checkout. */
function capiCheckoutFields(req, shop, email, ref) {
  try {
    return checkoutCapiFields(req, { dataPath: shop.dataPath, email, ref });
  }
  catch (error) {
    console.warn(`[cms] The purchase report could not be prepared (${error?.code || 'error'}).`);
    return {};
  }
}

function list(value) {
  return Array.isArray(value) ? value : value == null || value === '' ? [] : [value];
}

/** In-memory per-key rate limiter. */
export function createRateLimiter({ max, windowMs }) {
  const hits = new Map();
  return function limited(key) {
    const now = Date.now();
    const row = (hits.get(key) || []).filter((t) => now - t < windowMs);
    row.push(now);
    hits.set(key, row);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return row.length > max;
  };
}

/** Caller address for shop limits: the socket, or the hop a local proxy appended (never the client-written first hop). */
export function clientIp(req) {
  return clean(requestAddress(req), 60);
}

/** Cart summary JSON for the storefront. `checkoutUrl` stays the legacy cart address unless a caller passes another. */
export function summary(priced, cart, { checkoutUrl = '/api/cms/cart' } = {}) {
  return {
    count: cartCount(cart),
    currency: priced.currency,
    items: priced.lines.map((l) => ({ key: l.key, productId: l.productId, variantId: l.variantId, name: l.name, variantLabel: l.variantLabel, quantity: l.quantity, lineTotalMinor: l.lineTotalMinor, discountMinor: l.discountMinor, ...(l.preorder === true ? { preorder: true } : {}) })),
    codes: priced.appliedCodes,
    subtotalMinor: priced.subtotalMinor,
    discountMinor: priced.discountMinor,
    shippingMinor: priced.shipping.amountMinor,
    taxMinor: priced.taxMinor,
    totalMinor: priced.totalMinor,
    amountDueMinor: priced.amountDueMinor,
    errors: priced.errors,
    checkoutUrl,
  };
}

function productUsesTemplate(seed) {
  return (seed?.pages || []).some((page) => page?.kind === 'product-page' && page?.binding?.mode === 'template');
}

/** A cart total in major units, or null when the cart is empty or cannot be priced. */
function cartTotal(shop, cart) {
  if (!cart.items.length) return null;
  try {
    const priced = shop.priceFor(cart);
    return priced.totalMinor / minorFactor(priced.currency);
  } catch {
    return null;
  }
}

/**
 * The storefront for one site. `v2` is true only when the seed has a route table.
 * Version 1 (no table) keeps today's pages, status codes, redirects and headers.
 * @param {object} shop
 * @param {object} options
 */
export function createStorefront(shop, { siteOrigin, emailState = null, seed = null, publicPath = '', siteEdits = null, shopMode = null, waitlistFeatureOn = () => false } = {}) {
  const routes = resolveRoutes(seed);
  const v2 = routes != null;
  const lang = v2 ? storefrontLanguage(seed) : 'nb';
  const strings = () => storefrontStrings(lang);
  const href = (key, params) => buildPath(key, params || {}, routes) || '';
  function shownCheckout(checkout) {
    if (!v2) return checkout;
    return { ...checkout, reminderText: localizeSetting(checkout.reminderText, 'reminderText', strings()) };
  }
  function consentCopy() {
    if (!v2) return undefined;
    const block = strings().consent;
    if (!block) return undefined;
    return {
      marketingDefault: block.marketingDefault,
      softOptInNotice: block.softOptInNotice,
      softOptOut: block.softOptOut,
      privacyLine: block.privacyLine,
      privacyLink: block.privacyLink,
      emailRequiredLabel: block.emailRequiredLabel,
    };
  }
  const pages = new Map();
  const cartUrl = () => (v2 ? routes.cart : '/api/cms/cart');
  const say = (text) => localizeMessage(text, strings());

  /** The SEO head of a product page (null without an active seo block), for a request on this site. */
  function productHead(req, product) {
    if (!req || !product || !seoActive(seed)) return null;
    const category = (shop.store.getAllCategories?.() || []).find((row) => String(row.id) === String(product.categoryId || ''));
    return buildContentHead({
      kind: 'product-page',
      entity: { ...product, ...(category ? { categoryName: category.name } : {}) },
      seed,
      origin: siteOrigin(req),
      shop: shop.db.getSettings(),
      hostIndexable: isIndexableHost(req, seed),
    });
  }

  function renderShell({ title, body, kind, siteName, product = null, notFound = false }) {
    const copy = strings();
    const ctx = shellContext.getStore() || {};
    const name = siteName || ctx.siteName || copy.common.siteFallback;
    const file = ctx.shellFile || seed?.shell?.file;
    const shellSeed = {
      ...(seed || {}),
      shell: { ...(seed?.shell || {}), ...(file ? { file } : {}) },
    };
    const seoHead = notFound ? null : productHead(ctx.req, product);
    const rendered = renderInShell({
      seed: shellSeed,
      body,
      kind,
      pageTitle: title,
      head: seoHead || { title: `${title} \u2013 ${name}`, robots: notFound ? 'noindex' : defaultRobotsForKind(kind) },
      ...(seoHead ? { applyHead: applySeoHead } : {}),
      patches: siteEdits?.readPublished?.()?.patches || [],
      publicPath,
    });
    return rendered.html;
  }

  function shell(kind) {
    return { render: (inner) => renderShell({ ...inner, kind: inner.kind || kind }) };
  }

  function deliver(req, res, html, { status = 200, kind = '', noindex = false } = {}) {
    const prepared = preparePublicHtml(String(html ?? ''), { editor: false, analytics: isPublicAnalyticsEnabled() });
    res.status(status);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Length', Buffer.byteLength(prepared));
    if (NO_STORE.has(kind)) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Robots-Tag', 'noindex, follow');
    } else if (kind === 'product-page') {
      res.setHeader('Cache-Control', 'private, no-cache');
    } else if (kind === 'legal') {
      res.setHeader('Cache-Control', 'no-cache');
    }
    // Until an seo block lets the host guard decide, a version 2 response is not for indexing.
    // The storefront pages are mounted ahead of the host guard, so the host is checked here as well.
    if (!res.getHeader('X-Robots-Tag') && (noindex || status === 404 || !seoActive(seed) || !isIndexableHost(req, seed))) res.setHeader('X-Robots-Tag', 'noindex');
    if (req.method === 'HEAD') res.end();
    else res.end(prepared);
  }

  const view = {
    layout: (opts = {}) => layout({
      ...opts,
      strings: opts.strings || strings(),
      shell: opts.shell !== undefined ? opts.shell : (v2 ? shell(opts.kind || '') : null),
    }),
    messagePage: (opts = {}) => messagePage({
      ...opts,
      strings: opts.strings || strings(),
      kind: opts.kind || (v2 ? 'account' : ''),
      shell: opts.shell !== undefined ? opts.shell : (v2 ? shell(opts.kind || 'account') : null),
    }),
    send: (req, res, html, opts = {}) => (v2 ? deliver(req, res, html, opts) : res.status(opts.status || 200).type('html').send(html)),
  };

  function modeName() {
    if (!shopMode) return 'sell';
    const resolved = shopMode.resolve?.();
    return resolved?.mode || 'sell';
  }

  /** Whether this product shows the notify form, and whether the last sign-up just landed. */
  function waitlistFlags(product, req) {
    const mode = modeName();
    const products = shop.store.getAllProducts();
    const advertised = waitlistAdvertised({
      mode,
      featureOn: typeof waitlistFeatureOn === 'function' && waitlistFeatureOn() === true,
      products,
    });
    return {
      notify: Boolean(advertised && product && (mode === 'closed' || waitlistEligible(product))),
      notified: clean(req?.query?.waitlist, 20) === 'ok',
    };
  }

  function mount(router) {
    const form = express.urlencoded({ extended: false, limit: '20kb' });
    const jsonBody = express.json({ limit: '20kb' });
    const jsonWhenEngineOn = (req, res, next) => (emailState?.active() ? jsonBody(req, res, next) : next());
    const giftcardLimit = createRateLimiter({ max: 10, windowMs: 15 * 60_000 });
    const emailLimit = createRateLimiter({ max: 20, windowMs: 15 * 60_000 });
    const discountLimit = createRateLimiter({ max: 20, windowMs: 60 * 60_000 });
    const codeLimit = createRateLimiter({ max: 20, windowMs: 60 * 60_000 });
    mountDiscountRoute(router, {
      shop,
      limited: (req) => discountLimit(clientIp(req)),
      secure: (req) => secure(req),
      fallback: () => (v2 ? (routes.cart || '/') : '/api/cms/cart'),
    });
    const secret = shop.adminSecret;
    const { store, db } = shop;
    const bus = shop.events || { emit: () => null };
    const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ''));
    const isJson = (req) => clean(req.get('content-type')).includes('application/json');
    const secure = (req) => siteOrigin(req).startsWith('https:');
    const siteName = () => shop.getSiteName();
    const copy = () => strings();
    const checkoutTarget = () => ({ checkoutUrl: v2 ? routes.cart : '/api/cms/cart' });

    function loadCart(req) {
      return readCart(req, secret);
    }

    function saveCart(req, res, cart) {
      return writeCart(res, cart, secret, { secure: secure(req) });
    }

    /** Country and method, saved the same way as POST /cart/options. True when a posted value differs. */
    function shownShipping(cart) {
      const was = shop.priceFor(cart);
      return { country: was.country, methodId: was.shipping?.method?.id || '' };
    }

    function postedShipping(cart, body, shown = null) {
      let changed = false;
      if (body.country !== undefined) {
        const country = clean(body.country, 2).toUpperCase();
        if (country !== (shown ? shown.country : cart.country)) changed = true;
        cart.country = country;
      }
      if (body.method !== undefined) {
        const method = clean(body.method, 60);
        if (method !== (shown ? shown.methodId : cart.methodId)) changed = true;
        cart.methodId = method;
      }
      return changed;
    }

    function showErrors(errors) {
      return (errors || []).map((error) => {
        if (error && typeof error === 'object') return { ...error, message: say(error.message) };
        return { message: say(error) };
      });
    }

    async function renderCart(req, res, cart, { status = 200, errors = [], notice = '' } = {}) {
      shop.rememberOrigin(siteOrigin(req));
      const settings = db.getSettings();
      const priced = shop.priceFor(cart);
      const shown = showErrors([...errors, ...priced.errors]);
      if (isJson(req)) return res.status(status).json({ ...summary(priced, cart, checkoutTarget()), errors: shown });
      const name = await siteName();
      const consentHtml = emailState?.active() ? consentBlock({ checkout: settings.checkout, emailSettings: emailState.settings(), privacyUrl: emailState.privacyUrl() }) : undefined;
      if (!v2) {
        const html = cartPage({ priced, cart, settings, providers: await shop.readyProviders(), siteName: name, cartCount: cartCount(cart), errors: shown, notice, seller: sellerBlock(settings, name), consentHtml });
        return res.status(status).type('html').send(html);
      }
      const body = cartFragment({
        priced, cart, settings, strings: copy(), routes, errors: shown, notice, seller: sellerBlock(settings, name),
        products: store.getAllProducts(), seed,
      });
      return deliver(req, res, renderShell({ title: copy().cart.title, body, kind: 'cart', siteName: name }), { status, kind: 'cart' });
    }

    async function renderCheckout(req, res, cart, { status = 200, errors = [], notice = '' } = {}) {
      shop.rememberOrigin(siteOrigin(req));
      const settings = db.getSettings();
      const priced = shop.priceFor(cart);
      const name = await siteName();
      const shown = showErrors([...errors, ...priced.errors]);
      const consentHtml = emailState?.active() ? consentBlock({ checkout: shownCheckout(settings.checkout), emailSettings: emailState.settings(), privacyUrl: emailState.privacyUrl(), strings: consentCopy() }) : '';
      const body = checkoutFragment({
        priced, cart, settings, providers: await shop.readyProviders(), strings: copy(), routes,
        seller: sellerBlock(settings, name), consentHtml, privacyUrl: emailState?.privacyUrl?.() || '',
        errors: shown, notice, seed,
      });
      return deliver(req, res, renderShell({ title: copy().checkout.title, body, kind: 'checkout', siteName: name }), { status, kind: 'checkout' });
    }

    function done(req, res, cart, { next = '' } = {}) {
      if (isJson(req)) return renderCart(req, res, cart);
      if (v2 && next === 'checkout') return res.redirect(303, routes.checkout);
      return res.redirect(303, cartUrl());
    }

    function rejectForm(req, res, cart, status, message, { checkout = false } = {}) {
      if (isJson(req)) return res.status(status).json({ message: say(message) });
      if (v2 && checkout) return renderCheckout(req, res, cart, { status, errors: [{ message }] });
      return renderCart(req, res, cart, { status, errors: [{ message }] });
    }
    function visibleProduct(id) {
      const product = store.getProductById(clean(id, 80));
      return product && isPublicProduct(product) ? product : null;
    }

    async function renderProduct(req, res, productId, { status = 200, error = '' } = {}) {
      shop.rememberOrigin(siteOrigin(req));
      const settings = db.getSettings();
      const product = visibleProduct(productId);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(clean(req.query.date)) ? clean(req.query.date) : '';
      const slots = product?.kind === 'booking' && date ? shop.bookings.slotsFor(product, date) : null;
      const summary = product ? productRating(db.list('reviews'), product.id) : { reviews: [], rating: null };
      const reviews = summary.reviews;
      const rating = summary.rating;
      const origin = siteOrigin(req);
      const name = await siteName();
      const code = product ? status : 404;
      const flags = waitlistFlags(product, req);
      if (!v2) {
        const html = productPage({
          product, settings, providers: await shop.readyProviders(), siteName: name, cartCount: cartCount(loadCart(req)),
          error: say(error), variantId: clean(req.query.variant || req.body?.variant, 60), date, slots, reviews, rating,
          jsonLd: product ? productJsonLd(product, { origin, currency: settings.currency, rating }) : null, origin,
          notify: flags.notify, notified: flags.notified,
        });
        return res.status(code).type('html').send(html);
      }
      const body = productFragment({
        product, products: store.getAllProducts(), settings, providers: await shop.readyProviders(), strings: copy(), routes,
        shopMode: modeName(), reviews, rating, variantId: clean(req.query.variant || req.body?.variant, 60), date, slots, seed,
        error: say(error), notify: flags.notify, notified: flags.notified,
      });
      const title = product ? product.name : copy().product.notFoundTitle;
      return deliver(req, res, renderShell({ title, body, kind: 'product-page', siteName: name, product, notFound: !product }), { status: code, kind: 'product-page', noindex: !product });
    }

    async function renderResult(req, res, { ok, pending = false, order = null, message = '', status = 200 }) {
      const name = await siteName();
      const settings = db.getSettings();
      if (!v2) return res.status(status).type('html').send(resultPage({ ok, pending, siteName: name, settings, message: ok ? '' : message, order }));
      const body = resultFragment({ ok, pending, order, message: ok ? '' : say(message), strings: copy(), routes, settings, seller: sellerBlock(settings, name), seed });
      const title = ok ? copy().result.thanksTitle : pending ? copy().result.pendingTitle : copy().result.failedTitle;
      return deliver(req, res, renderShell({ title, body, kind: 'order-confirmation', siteName: name }), { status, kind: 'order-confirmation' });
    }

    async function showConfirmation(req, res) {
      const saved = readOrderRef(req);
      const name = await siteName();
      const dot = saved.indexOf('.');
      const ref = dot < 0 ? saved : saved.slice(0, dot);
      const providerId = dot < 0 ? '' : saved.slice(dot + 1);
      // A cookie this site did not write (a made-up reference or provider id) counts as no cookie.
      if (!ORDER_REF_RE.test(ref) || (providerId && !PROVIDER_ID_RE.test(providerId))) {
        const body = messageFragment({ title: copy().result.noOrderTitle, text: copy().result.noOrderText, strings: copy() });
        return deliver(req, res, renderShell({ title: copy().result.noOrderTitle, body, kind: 'order-confirmation', siteName: name }), { status: 200, kind: 'order-confirmation' });
      }
      try {
        const result = await shop.finalize(ref, providerId ? { providerId } : {});
        if (result.ok) clearCart(res, { secure: secure(req) });
        return renderResult(req, res, { ok: result.ok, pending: result.pending, order: result.order, message: result.ok ? '' : result.message, status: result.ok ? 200 : result.pending ? 202 : 400 });
      } catch {
        return renderResult(req, res, { ok: false, message: copy().messages.paymentUnconfirmed, status: 502 });
      }
    }

    router.get('/shop/product/:id', (req, res) => {
      if (discountHandoff(req, res, req.path)) return;
      return renderProduct(req, res, req.params.id);
    });
    router.get('/checkout', (req, res) => renderProduct(req, res, req.query.product));

    router.get('/shop/slots', (req, res) => {
      const product = visibleProduct(req.query.product);
      if (!product || product.kind !== 'booking') return res.status(404).json({ message: copy().messages.serviceNotFound });
      res.json({ date: clean(req.query.date, 10), slots: shop.bookings.slotsFor(product, clean(req.query.date, 10)) });
    });

    router.post('/cart/add', form, async (req, res) => {
      const body = req.body || {};
      const productId = clean(body.productId || body.product, 80);
      const product = visibleProduct(productId);
      if (!product) return isJson(req) ? res.status(404).json({ message: copy().messages.productNotFound }) : renderProduct(req, res, productId, { status: 404 });
      if (product.availability === 'coming_soon' || (product.availability === 'preorder' && !shop.preorderAllowed())) {
        if (isJson(req)) return res.status(409).json({ code: 'coming_soon' });
        return renderProduct(req, res, productId, { status: 409, error: copy().product.comingSoon });
      }
      const item = {
        productId,
        variantId: clean(body.variantId || body.variant, 60) || 'default',
        quantity: Math.max(1, Math.floor(Number(body.quantity) || 1)),
        extras: list(body.extras).map((e) => clean(e, 80)).filter(Boolean),
      };
      if (product.kind === 'giftcard') {
        const raw = body.giftcard?.amount ?? (body.giftcardAmount === 'custom' ? body.giftcardCustom : body.giftcardAmount);
        item.giftcard = { amount: Number(String(raw ?? '').replace(',', '.')) || 0, recipientName: clean(body.giftcard?.recipientName ?? body.recipientName, 80), recipientEmail: clean(body.giftcard?.recipientEmail ?? body.recipientEmail, 160), message: clean(body.giftcard?.message ?? body.giftcardMessage, 300) };
        item.quantity = 1;
      }
      if (product.kind === 'booking') {
        item.booking = { start: clean(body.booking?.start ?? body.slot, 40), staffId: clean(body.booking?.staffId ?? body.staffId, 60) };
        if (product.booking.capacity <= 1) item.quantity = 1;
      }
      const planLine = product.plan && typeof product.plan === 'object' && !Array.isArray(product.plan) && Object.hasOwn(product.plan, 'ctaMode') && product.plan.ctaMode === 'buy';
      if (product.kind === 'subscription' || planLine) item.quantity = 1;
      const cart = loadCart(req);
      const key = lineKey(item);
      const existing = cart.items.find((it) => lineKey(it) === key);
      if (existing) existing.quantity = planLine ? 1 : existing.quantity + item.quantity;
      else cart.items.push(item);
      const priced = shop.priceFor(cart);
      const problem = priced.errors.find((e) => e.scope === 'item' && e.key === key) || priced.errors.find((e) => e.scope === 'cart');
      if (problem) {
        if (isJson(req)) return res.status(400).json({ message: say(problem.message) });
        req.query.date = req.query.date || clean(body.date, 10);
        return renderProduct(req, res, productId, { status: 400, error: problem.message });
      }
      if (!saveCart(req, res, cart)) {
        const message = copy().messages.cartFull;
        return isJson(req) ? res.status(413).json({ message }) : renderProduct(req, res, productId, { status: 413, error: message });
      }
      shop.emailHooks.cartChanged(cart);
      return done(req, res, cart);
    });

    router.post('/cart/update', form, (req, res) => {
      const cart = loadCart(req);
      const key = clean(req.body?.key, 400);
      const qty = Math.floor(Number(req.body?.quantity));
      const item = cart.items.find((it) => lineKey(it) === key);
      if (item) {
        if (!Number.isFinite(qty) || qty <= 0) cart.items = cart.items.filter((it) => it !== item);
        else if (!item.booking && !item.giftcard) {
          item.quantity = qty;
          const problem = shop.priceFor(cart).errors.find((e) => e.scope === 'item' && e.key === key);
          if (problem?.maxQuantity) item.quantity = problem.maxQuantity;
        }
      }
      saveCart(req, res, cart);
      shop.emailHooks.cartChanged(cart);
      return done(req, res, cart);
    });

    router.post('/cart/remove', form, (req, res) => {
      const cart = loadCart(req);
      const key = clean(req.body?.key, 400);
      cart.items = cart.items.filter((it) => lineKey(it) !== key);
      saveCart(req, res, cart);
      shop.emailHooks.cartChanged(cart);
      return done(req, res, cart);
    });

    router.post('/cart/code', form, (req, res) => {
      const cart = loadCart(req);
      if (codeLimit(clientIp(req))) return renderCart(req, res, cart, { status: 429, errors: [{ message: copy().messages.tooManyAttempts }] });
      const code = normalizeCode(req.body?.code);
      if (!code) return done(req, res, cart);
      if (req.body?.email) cart.email = clean(req.body.email, 160);
      if (!cart.codes.includes(code)) cart.codes.push(code);
      const problem = shop.priceFor(cart).errors.find((e) => e.scope === 'code' && e.key === code);
      if (problem) {
        cart.codes = cart.codes.filter((c) => c !== code);
        saveCart(req, res, cart);
        return renderCart(req, res, cart, { status: 400, errors: [problem] });
      }
      saveCart(req, res, cart);
      return done(req, res, cart);
    });

    router.post('/cart/code/remove', form, (req, res) => {
      const cart = loadCart(req);
      const code = normalizeCode(req.body?.code);
      cart.codes = cart.codes.filter((c) => c !== code);
      saveCart(req, res, cart);
      return done(req, res, cart);
    });

    router.post('/cart/giftcard', form, (req, res) => {
      const cart = loadCart(req);
      if (giftcardLimit(clientIp(req))) return renderCart(req, res, cart, { status: 429, errors: [{ message: copy().messages.tooManyAttempts }] });
      const code = normalizeGiftcardCode(req.body?.code);
      if (!code) return done(req, res, cart);
      if (!cart.giftcards.includes(code)) cart.giftcards.push(code);
      const problem = shop.priceFor(cart).errors.find((e) => e.scope === 'giftcard' && e.key === code);
      if (problem) {
        cart.giftcards = cart.giftcards.filter((c) => c !== code);
        saveCart(req, res, cart);
        return renderCart(req, res, cart, { status: 400, errors: [problem] });
      }
      saveCart(req, res, cart);
      return done(req, res, cart);
    });

    router.post('/cart/giftcard/remove', form, (req, res) => {
      const cart = loadCart(req);
      const code = normalizeGiftcardCode(req.body?.code);
      cart.giftcards = cart.giftcards.filter((c) => c !== code);
      saveCart(req, res, cart);
      return done(req, res, cart);
    });

    router.post('/cart/options', jsonWhenEngineOn, form, (req, res) => {
      const cart = loadCart(req);
      const body = req.body || {};
      const fromCheckout = v2 && body.next === 'checkout';
      if (clean(body.website, 200)) return rejectForm(req, res, cart, 400, copy().messages.couldNotSend, { checkout: fromCheckout });
      const email = body.email !== undefined ? clean(body.email, 160) : '';
      if (email && emailLimit(clientIp(req))) return rejectForm(req, res, cart, 429, copy().messages.tooManyAttempts, { checkout: fromCheckout });
      const engineOn = Boolean(emailState?.active());
      const was = { email: String(cart.email || '').toLowerCase(), consent: Boolean(cart.consent) };
      postedShipping(cart, body);
      if (body.email !== undefined) cart.email = clean(body.email, 160);
      if (body.note !== undefined) cart.note = clean(body.note, 500);
      if (body.consent !== undefined) cart.consent = body.consent === '1' || body.consent === true;
      shop.emailHooks.cartOptions(cart, body);
      saveCart(req, res, cart);
      const repeated = engineOn && was.email === String(cart.email || '').toLowerCase() && was.consent === Boolean(cart.consent);
      if (body.email !== undefined && isEmail(cart.email) && !repeated) {
        const priced = shop.priceFor(cart);
        bus.emit('checkout.email_captured', {
          email: cart.email.toLowerCase(),
          consent: { cartReminder: Boolean(db.getSettings().checkout.reminderConsent && cart.consent) },
          ...(engineOn ? { reminderTextHash: consentTexts({ checkout: shownCheckout(db.getSettings().checkout), emailSettings: emailState.settings(), strings: consentCopy() }).reminder?.textHash || '' } : {}),
          items: priced.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, name: l.name, quantity: l.quantity })),
          totalMinor: priced.totalMinor,
          currency: priced.currency,
        });
      }
      return done(req, res, cart, { next: fromCheckout ? 'checkout' : '' });
    });

    router.get('/cart', (req, res) => {
      if (discountHandoff(req, res, '/api/cms/cart')) return;
      return renderCart(req, res, loadCart(req));
    });
    router.get('/cart/recover', (req, res) => {
      if (shop.emailHooks.recover(req, res, { save: (c) => saveCart(req, res, c), secure: secure(req) })) return;
      const hash = hashToken(clean(req.query.token, 100));
      const row = shop.readCheckouts().find((r) => r.recoverTokenHash === hash);
      if (row?.status === 'expired' && Date.now() - Date.parse(row.createdAt) < RECOVER_TTL_MS) {
        saveCart(req, res, { ...emptyCart(), items: row.cart?.items || [], codes: row.cart?.codes || [], giftcards: row.cart?.giftcards || [], country: row.country || '', methodId: row.priced?.shipping?.method?.id || '', email: row.email || '', note: row.note || '' });
      }
      res.redirect(303, cartUrl());
    });
    router.get('/cart.json', (req, res) => {
      const cart = loadCart(req);
      res.json(summary(shop.priceFor(cart), cart, checkoutTarget()));
    });

    router.post('/checkout', form, async (req, res) => {
      const body = req.body || {};
      const cart = loadCart(req);
      if (clean(body.website, 200)) return rejectForm(req, res, cart, 400, copy().messages.couldNotSend, { checkout: true });
      if (body.productId || body.product) {
        return res.redirect(303, `/api/cms/checkout?product=${encodeURIComponent(clean(body.productId || body.product, 80))}`);
      }
      cart.email = clean(body.email, 160) || cart.email;
      cart.note = body.note !== undefined ? clean(body.note, 500) : cart.note;
      cart.consent = body.consent === '1' || body.consent === true;
      const engineOn = Boolean(emailState?.active());
      if (engineOn && (body.softOptOut === '1' || body.softOptOut === true)) cart.softOptOut = true;
      // No script: the payment form carries the country and method. Apply a change and show the new total before any order.
      if (v2 && postedShipping(cart, body, shownShipping(cart))) {
        saveCart(req, res, cart);
        return renderCheckout(req, res, cart);
      }
      saveCart(req, res, cart);
      const settings = db.getSettings();
      const fail = (status, message) => (v2 ? renderCheckout(req, res, cart, { status, errors: [{ message }] }) : renderCart(req, res, cart, { status, errors: [{ message }] }));
      if (!(body.terms === '1' || body.terms === true)) return fail(400, copy().messages.acceptTerms);
      const emailSettings = engineOn ? emailState.settings() : null;
      if (engineOn && settings.checkout.reminderConsent && cart.consent && emailSettings.consent.reminderRequiresEmail !== false && !isEmail(cart.email)) return fail(400, REMINDER_EMAIL_REQUIRED_MESSAGE);
      const priced = shop.priceFor(cart);
      if (!priced.ok || priced.errors.length) return v2 ? renderCheckout(req, res, cart, { status: 409 }) : renderCart(req, res, cart, { status: 409 });
      const provider = clean(body.provider, 20);
      const onlyBookings = priced.lines.every((l) => l.booking);
      const email = cart.email;
      const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      const consent = Boolean(settings.checkout.reminderConsent && cart.consent && (engineOn || validEmail));
      const texts = engineOn ? consentTexts({ checkout: shownCheckout(settings.checkout), emailSettings, strings: consentCopy() }) : null;
      const marketingTicked = Boolean(texts?.marketing && (body.marketing === '1' || body.marketing === true));
      const consentEvidence = engineOn
        ? {
            reminder: texts.reminder ? { ticked: consent, textHash: texts.reminder.textHash } : null,
            marketing: texts.marketing ? { ticked: marketingTicked, text: texts.marketing.text, textHash: texts.marketing.textHash } : null,
            softOptIn: texts.softOptIn ? { shown: true, optedOut: Boolean(cart.softOptOut), textHash: texts.softOptIn.textHash } : null,
            ipHash: emailState.hashIp(clientIp(req)),
          }
        : null;
      const ship = priced.shipping;
      const collectShipping = ship.required && ship.method?.type !== 'pickup';
      const address = provider === 'giftcard' && collectShipping ? { line: clean(body.line, 160), postal: clean(body.postal, 12), city: clean(body.city, 80), country: priced.country } : null;
      if (provider === 'giftcard') {
        if (priced.amountDueMinor > 0 || !priced.giftcardPayments.length) return fail(400, copy().messages.giftCardShort);
        if (!validEmail) return fail(400, copy().messages.emailRequired);
        if (address && !(clean(body.name, 120) && address.line && address.postal && address.city)) return fail(400, copy().messages.nameAndAddress);
      } else if (provider === 'reserve') {
        if (!onlyBookings || settings.bookings.payMode === 'prepay') return fail(400, copy().messages.mustPayOnline);
        if (!validEmail) return fail(400, copy().messages.emailRequired);
      } else {
        const providers = await shop.readyProviders();
        if (!providers.includes(provider)) return fail(409, copy().messages.providerUnavailable);
        if (priced.requiresStripe && provider !== 'stripe') return fail(409, copy().messages.subscriptionCardOnly);
        if (onlyBookings && settings.bookings.payMode === 'reserve') return fail(409, copy().messages.reserveNoPrepay);
        if (priced.amountDueMinor <= 0 && !priced.trialDays) return fail(400, copy().messages.nothingToPay);
      }
      const ref = `chk_${randomBytes(12).toString('hex')}`;
      const origin = siteOrigin(req);
      shop.rememberOrigin(origin);
      const holdExpiresAt = shop.stock.hold(ref, priced.lines, settings.checkout.holdMinutes, priced.giftcardPayments);
      const touch = touchForCheckout(req);
      shop.addCheckout({
        ref, provider, mode: priced.mode, status: 'pending', currency: priced.currency, amountMinor: priced.amountDueMinor, priced,
        cart: { items: cart.items, codes: priced.appliedCodes, giftcards: cart.giftcards },
        country: priced.country, email, name: clean(body.name, 120), phone: clean(body.phone, 40), address, consent,
        ...shop.emailHooks.checkoutFields(req, cart),
        ...(consentEvidence ? { consentEvidence } : {}), note: cart.note, createdAt: new Date().toISOString(), holdExpiresAt,
        ...(touch ? { touch } : {}),
        ...capiCheckoutFields(req, shop, validEmail ? email : '', ref),
      });
      bus.emit('checkout.started', { ref, provider, amountMinor: priced.amountDueMinor, currency: priced.currency, email: validEmail ? email.toLowerCase() : '', consent, ...(texts?.reminder ? { reminderTextHash: texts.reminder.textHash } : {}) });
      if (provider === 'giftcard' || provider === 'reserve') {
        return res.redirect(303, v2 ? `${routes.orderConfirmation}?ref=${ref}` : `/api/cms/checkout/return?ref=${ref}`);
      }
      try {
        const created = await shop.hub.call('POST', provider === 'stripe' ? '/api/hub/shop/stripe/checkout' : '/api/hub/shop/paypal/order', {
          ref, currency: priced.currency, mode: priced.mode, lineItems: priced.providerLines, recurringLines: priced.recurringLines,
          trialDays: priced.trialDays, shipping: priced.providerShipping, collectShipping,
          allowedCountries: collectShipping ? [priced.country] : [],
          customerEmail: validEmail ? email : undefined, reminderConsent: consent,
          ...(texts?.reminder ? { reminderTextHash: texts.reminder.textHash } : {}),
          expiresInMinutes: settings.checkout.holdMinutes,
          locale: v2 ? copy().locale.stripe : 'nb',
          giftcardRecipients: priced.lines.map((l) => l.giftcard?.recipientEmail).filter(Boolean),
          successUrl: v2 ? `${origin}${routes.orderConfirmation}?ref=${ref}&provider=${provider}` : `${origin}/api/cms/checkout/return?ref=${ref}&provider=${provider}`,
          cancelUrl: `${origin}/api/cms/checkout/cancel?ref=${ref}`,
        });
        shop.patchCheckout(ref, { providerId: created.id });
        if (isJson(req)) return res.json({ url: created.url, ref });
        return res.redirect(303, created.url);
      } catch (err) {
        shop.stock.release(ref);
        shop.patchCheckout(ref, { status: 'failed', error: clean(err.message, 300) });
        return fail(err.status && err.status < 500 ? err.status : 502, copy().messages.paymentOpenFailed);
      }
    });

    router.get('/checkout/return', async (req, res) => {
      const ref = clean(req.query.ref, 80);
      try {
        const result = await shop.finalize(ref, { providerId: clean(req.query.session_id || req.query.token, 200) });
        if (result.ok) clearCart(res, { secure: secure(req) });
        return renderResult(req, res, { ok: result.ok, pending: result.pending, order: result.order, message: result.ok ? '' : result.message, status: result.ok ? 200 : result.pending ? 202 : 400 });
      } catch {
        return renderResult(req, res, { ok: false, message: copy().messages.paymentUnconfirmed, status: 502 });
      }
    });

    router.get('/checkout/cancel', (req, res) => {
      const ref = clean(req.query.ref, 80);
      const row = shop.getCheckout(ref);
      if (row && row.status === 'pending') {
        shop.patchCheckout(ref, { status: 'cancelled' });
        shop.stock.release(ref);
      }
      res.redirect(303, v2 ? routes.checkout : '/api/cms/cart');
    });

    router.post('/checkout/notify', async (req, res) => {
      const body = req.body || {};
      const type = clean(body.type, 60) || 'checkout.completed';
      try {
        if (type === 'checkout.completed') {
          const id = clean(body.id, 200);
          const row = id ? shop.readCheckouts().find((r) => r.providerId === id) : null;
          if (!row) return res.status(404).json({ ok: false });
          const result = await shop.finalize(row.ref, { providerId: id });
          return res.json({ ok: result.ok });
        }
        if (type === 'checkout.expired') return res.json(await shop.handleExpired(clean(body.id, 200)));
        if (type === 'invoice.paid') return res.json(await shop.handleInvoicePaid(clean(body.id, 200)));
        if (type === 'subscription.updated') return res.json(await shop.handleSubscriptionUpdated(clean(body.id, 200)));
        return res.json({ ok: true, ignored: type });
      } catch (err) {
        return res.status(502).json({ ok: false, message: clean(err.message, 200) });
      }
    });

    async function renderPage(req, res, key, { params = {}, shellFile = '' } = {}) {
      if (!SITE_KEYS.has(key)) throw new TypeError(`renderPage: no storefront page for "${key}"`);
      if ((key === 'cart' || key === 'product') && discountHandoff(req, res, key === 'cart' ? (routes.cart || '/api/cms/cart') : (req.path || routes.cart || '/'))) return;
      const name = await shop.getSiteName();
      return shellContext.run({ siteName: name, shellFile: shellFile || null, req }, async () => {
        if (key === 'cart') return renderCart(req, res, loadCart(req));
        if (key === 'checkout') return renderCheckout(req, res, loadCart(req));
        if (key === 'product') return renderProduct(req, res, params.slug);
        if (key === 'booking') return renderBooking(req, res);
        if (key === 'account') {
          const handler = pages.get('account');
          if (handler) return handler(req, res);
          return deliver(req, res, renderShell({ title: copy().account.title, body: '', kind: 'account', siteName: name }), { kind: 'account' });
        }
        // The reference moves into a cookie and the address loses its query, so the reference never reaches a
        // Referer header or the page address the analytics reads.
        if (req.originalUrl.includes('?')) {
          const ref = clean(req.query.ref, 80);
          const providerId = clean(req.query.session_id || req.query.token, 200);
          if (ORDER_REF_RE.test(ref)) {
            const id = PROVIDER_ID_RE.test(providerId) ? providerId : '';
            writeOrderRef(res, id ? `${ref}.${id}` : ref, { secure: secure(req), path: routes.orderConfirmation });
          }
          return res.redirect(302, routes.orderConfirmation);
        }
        return showConfirmation(req, res);
      });
    }

    /**
     * What a template page needs to be filled on the server: the shop mode, the cart badge and, for a product, the
     * buy block (variants, quantity, add button) ready to put in `product.buy`.
     */
    async function renderBooking(req, res) {
      const mode = modeName();
      const name = await siteName();
      if (mode === 'none') {
        const body = notFoundFragment({ strings: copy() });
        return deliver(req, res, renderShell({ title: copy().content.notFoundTitle, body, kind: '404', siteName: name, notFound: true }), { status: 404, kind: '404', noindex: true });
      }
      const body = bookingFragment({
        products: store.getAllProducts(), settings: db.getSettings(), strings: copy(), routes, shopMode: mode, seed,
      });
      return deliver(req, res, renderShell({ title: copy().booking.title, body, kind: 'booking', siteName: name }), { kind: 'booking' });
    }

    async function contentContext(req, { product = null } = {}) {
      const settings = db.getSettings();
      const cart = loadCart(req);
      const out = { shopMode: modeName(), cart: { count: cartCount(cart), total: cartTotal(shop, cart) }, fragments: {} };
      if (product) {
        const flags = waitlistFlags(product, req);
        out.fragments.buy = productBuyFragment({
          product, settings, providers: await shop.readyProviders(), strings: copy(), routes, shopMode: out.shopMode,
          variantId: clean(req.query.variant, 60), seed, notify: flags.notify, notified: flags.notified,
        });
      }
      return out;
    }

    return { renderPage, contentContext };
  }

  function sitePages() {
    return function sitePage(req, res, next) {
      if (!v2 || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
      const path = req.path.length > 1 && req.path.endsWith('/') ? req.path.slice(0, -1) : req.path;
      const hit = matchRoute(path, routes);
      if (hit && LEGAL_KEYS.has(hit.key)) return renderLegalPage(req, res, next, hit.key);
      if (!hit || !SITE_KEYS.has(hit.key)) return next();
      if (hit.key === 'booking' && !bookingWired(seed)) return next();
      if (seed?.funnel?.[hit.key]?.mode === 'bind') return next();
      if (hit.key === 'product' && productUsesTemplate(seed)) return next();
      return pageApi.renderPage(req, res, hit.key, { params: hit.params }).catch((error) => sendUnavailable(req, res, error, { render: unavailablePage }));
    };
  }

  /** The 503 page: the unavailable text in the site shell (the caller falls back to plain HTML when the shell fails too). */
  function unavailablePage() {
    return renderShell({ title: strings().content.unavailableTitle, body: unavailableFragment({ strings: strings() }), kind: '404', notFound: true });
  }

  /** The legal pages handler: (req, res, next, routeKey). Set once by the CMS router; without it the legal routes fall through. */
  let legalHandler = null;
  /** Draw one legal route, or `false` when `routeKey` is not a legal page. The page router calls this after a template file misses. */
  function renderLegalPage(req, res, next, routeKey) {
    if (!LEGAL_KEYS.has(routeKey)) return false;
    return legalHandler ? legalHandler(req, res, next, routeKey) : next();
  }
  let pageApi = { renderPage: async () => { throw new Error('The storefront is not mounted on the CMS router.'); } };
  function mountRouter(router) {
    pageApi = mount(router);
  }

  return Object.freeze({
    v2,
    routes,
    lang,
    strings,
    href,
    mount: mountRouter,
    shell,
    send: deliver,
    renderPage: (req, res, key, options) => pageApi.renderPage(req, res, key, options),
    contentContext: (req, options) => pageApi.contentContext(req, options),
    unavailablePage,
    setPage: (key, handler) => pages.set(key, handler),
    setLegalHandler: (handler) => { legalHandler = typeof handler === 'function' ? handler : null; },
    renderLegalPage,
    /** Send a page body in the site shell (the legal pages use it): { title, body, kind } with the request for the shell file. */
    renderBodyPage: async (req, res, { title, body, kind = 'legal', status = 200 }) => {
      const name = await shop.getSiteName();
      return shellContext.run({ siteName: name, shellFile: null, req }, () => deliver(req, res, renderShell({ title, body, kind, siteName: name }), { status, kind }));
    },
    sitePages,
    view,
  });
}

/**
 * Mount the storefront and return it. The returned object is what the account pages and the site app use.
 * @param {import('express').Router} router
 * @param {object} shop
 * @param {object} options
 */
export function mountStorefront(router, shop, options = {}) {
  const storefront = createStorefront(shop, options);
  storefront.mount(router);
  return storefront;
}

/**
 * Serve the version 2 cart, checkout, confirmation, account and product routes on the site app.
 * A version 1 router mounts nothing here.
 * @param {import('express').Express} app
 * @param {import('express').Router} cmsRouter
 */
export function mountStorefrontPages(app, cmsRouter) {
  const storefront = cmsRouter?.cms?.storefront;
  if (storefront?.v2) app.use(storefront.sitePages());
}
