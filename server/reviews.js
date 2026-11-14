/**
 * Reviews: public submission, the public list, moderation and the product rating.
 * A stored row keeps the shape it was saved in. A row from before scopes is read as a product
 * review when it names a product, and as a business review otherwise. Reading never rewrites the file.
 */
import express from 'express';
import { isPublicProduct } from './catalog.js';
import { storefrontStrings } from './i18n/index.js';
import { parseCookies } from './shop/cart.js';
import { newId } from './shop/db.js';
import { hashToken } from './shop/index.js';
import { esc, messagePage } from './shop/pages.js';
import { clientIp, createRateLimiter } from './shop/storefront.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACCOUNT_COOKIE = 'asoldi_account';
const SCOPES = new Set(['product', 'business']);
const VERIFIED_BY = new Set(['order-token', 'cookie', 'account', 'none']);
const STATUSES = new Set(['pending', 'approved', 'rejected']);
/** Reasons a review may be rejected. Anything else is refused. */
export const REJECT_REASONS = Object.freeze(['spam', 'unlawful', 'personal-data', 'not-about-business']);
const HONEYPOTS = ['website', '_gotcha', '_honey', 'website_url_hp'];
const POLICY = Object.freeze({ url: '/personvern#omtaler', text: 'Slik verifiserer vi omtaler' });

const verifiers = [];
let referenceHook = null;

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function flagged(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

/** Scope of a stored row. Missing scope follows the product link and is not written back. */
export function scopeOf(row) {
  if (SCOPES.has(row?.scope)) return row.scope;
  return row?.productId ? 'product' : 'business';
}

/** How a row was checked. A row that does not say is `none`. */
export function verifiedByOf(row) {
  return VERIFIED_BY.has(row?.verifiedBy) ? row.verifiedBy : 'none';
}

/**
 * Register a check that runs before the built-in ones.
 * `fn(review, req)` returns `{verified, verifiedBy}` or null when it has nothing to say.
 * The first result with `verified: true` wins.
 * @param {(review: object, req: import('express').Request) => {verified?: boolean, verifiedBy?: string}|null} fn
 * @returns {() => void} removes this check
 */
export function registerVerifier(fn) {
  if (typeof fn !== 'function') return () => {};
  verifiers.push(fn);
  return () => {
    const index = verifiers.indexOf(fn);
    if (index >= 0) verifiers.splice(index, 1);
  };
}

/**
 * Where a featured review is handed when the writer allowed it to be a reference.
 * With no hook the review is still marked featured and nothing else happens.
 * @param {(payload: object) => void} fn
 * @returns {() => void}
 */
export function registerReferenceHook(fn) {
  referenceHook = typeof fn === 'function' ? fn : null;
  return () => {
    if (referenceHook === fn) referenceHook = null;
  };
}

/** Google's review link for a place id, or null when the id is missing or not a place id. */
export function googleReviewUrl(placeId) {
  const id = clean(placeId, 200);
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) return null;
  return `https://search.google.com/local/reviews?placeid=${id}`;
}

function bought(shop, email, productId) {
  const key = clean(email, 160).toLowerCase();
  if (!key || !productId) return false;
  return shop.store.getAllOrders().some((order) => order.customerEmail?.toLowerCase() === key
    && ['paid', 'partially_refunded'].includes(order.paymentStatus)
    && (order.lines || []).some((line) => line.productId === productId));
}

function accountVerified(shop, review, req) {
  if (!review.productId) return false;
  const raw = parseCookies(req.headers?.cookie)[ACCOUNT_COOKIE];
  if (!raw) return false;
  const hash = hashToken(raw);
  const now = Date.now();
  const session = shop.db.list('sessions').find((row) => row.tokenHash === hash && Date.parse(row.expiresAt) > now);
  return Boolean(session?.email && bought(shop, session.email, review.productId));
}

function verificationFor(shop, review, req) {
  for (const fn of verifiers) {
    let result;
    try {
      result = fn(review, req);
    } catch {
      result = null;
    }
    if (result?.verified === true && VERIFIED_BY.has(result.verifiedBy) && result.verifiedBy !== 'none') {
      return { verified: true, verifiedBy: result.verifiedBy };
    }
  }
  if (accountVerified(shop, review, req)) return { verified: true, verifiedBy: 'account' };
  // A typed address that paid for the product proves nothing: only a verifier may mark a review verified.
  return { verified: false, verifiedBy: 'none' };
}

/** One review as the public list shows it. The address is not copied. */
export function publicReview(row) {
  return {
    id: row.id,
    source: 'onsite',
    author: clean(row.name, 80),
    rating: row.rating,
    text: clean(row.text, 2000),
    date: clean(row.createdAt, 10),
    reply: clean(row.reply, 1000),
    verified: Boolean(row.verified),
  };
}

function onsiteRows(rows, { scope = '', productId = '' } = {}) {
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (row?.status !== 'approved') return false;
    if (row?.source === 'google' || row?.via === 'google') return false;
    if (scope && scopeOf(row) !== scope) return false;
    if (productId && String(row.productId || '') !== productId) return false;
    return true;
  });
}

function meanOf(rows) {
  if (!rows.length) return { average: null, count: 0, verifiedShare: 0 };
  const count = rows.length;
  const average = rows.reduce((sum, row) => sum + Number(row.rating), 0) / count;
  const verified = rows.filter((row) => row.verified).length;
  return { average, count, verifiedShare: verified / count };
}

/**
 * Public list for `GET /api/cms/reviews`. Onsite and Google numbers stay apart.
 * The Google block is the place link only: review text from Google is not stored.
 * @param {object[]} rows stored reviews
 * @param {object} [query]
 * @param {{placeId?: string}} [options]
 */
export function publicReviewsPayload(rows, query = {}, { placeId = '' } = {}) {
  const scope = SCOPES.has(query.scope) ? query.scope : '';
  const productId = clean(query.product || query.productId, 80);
  const source = ['all', 'onsite', 'google'].includes(query.source) ? query.source : 'all';
  const parsed = Number(query.limit);
  const limit = query.limit === undefined || query.limit === '' || !Number.isFinite(parsed) || parsed < 0
    ? 50
    : Math.min(100, Math.floor(parsed));
  const approved = onsiteRows(rows, { scope, productId });
  const items = source === 'google' ? [] : [...approved].reverse().slice(0, limit).map(publicReview);
  return {
    aggregate: {
      onsite: meanOf(approved),
      google: { average: null, count: 0, url: googleReviewUrl(placeId) || '', live: false },
    },
    items,
    policy: { ...POLICY },
  };
}

/**
 * Approved onsite product reviews for one product, in the same order the product page already uses,
 * plus the public list and the markup numbers. `rating` is the legacy average over the rows the page shows.
 * `aggregateRating` is the true mean over every approved onsite product review, and is null when there are none.
 * @param {object[]} rows
 * @param {string} productId
 */
export function productRating(rows, productId) {
  const id = String(productId || '');
  const all = onsiteRows(rows, { scope: 'product', productId: id });
  const reviews = all.slice(-50).reverse();
  const rating = reviews.length
    ? { average: reviews.reduce((sum, row) => sum + Number(row.rating), 0) / reviews.length, count: reviews.length }
    : null;
  const whole = meanOf(all);
  return {
    reviews,
    rating,
    aggregateRating: whole.count ? { ratingValue: whole.average, reviewCount: whole.count } : null,
    publicReviews: reviews.map(publicReview),
  };
}

/** Admin list row. Derived fields are filled in; the stored row is not written. */
export function adminReview(row) {
  return {
    ...row,
    scope: scopeOf(row),
    verifiedBy: verifiedByOf(row),
    via: row?.via || 'onsite',
    publishAsReference: Boolean(row?.publishAsReference),
    featured: Boolean(row?.featured),
    rejectReason: REJECT_REASONS.includes(row?.rejectReason) ? row.rejectReason : null,
    reply: row?.reply || '',
  };
}

function sameModeration(before, after) {
  return before.status === after.status
    && (before.reply || '') === (after.reply || '')
    && (before.rejectReason || null) === (after.rejectReason || null)
    && Boolean(before.featured) === Boolean(after.featured);
}

/**
 * Approve, reject, reply or feature one stored review.
 * A rejection without one of the four reasons is refused and the row is left as it was.
 * A real change appends the previous status, reply, reason and featured flag to `history` (kept to 20).
 * Repeating the same change does not add another history row.
 * @param {object} row
 * @param {object} body
 */
export function moderateReview(row, body = {}) {
  const next = { ...row };
  if (body.status !== undefined) {
    const status = clean(body.status, 20);
    if (!STATUSES.has(status)) return { ok: false, status: 400, message: 'Ukjent status.' };
    if (status === 'rejected' && !REJECT_REASONS.includes(body.rejectReason)) {
      return { ok: false, status: 400, message: 'Avvising krever en grunn.' };
    }
    next.status = status;
    next.rejectReason = status === 'rejected' ? body.rejectReason : null;
  }
  if (body.reply !== undefined) next.reply = clean(body.reply, 1000);
  let handoff = null;
  if (body.featured === true) {
    if (!row.publishAsReference) return { ok: false, status: 400, message: 'Omtalen er ikke merket som referanse.' };
    if (next.status !== 'approved') return { ok: false, status: 400, message: 'Bare en godkjent omtale kan fremheves.' };
    next.featured = true;
    // The reference hook runs once, on the change from not featured to featured.
    if (!row.featured) handoff = {
      name: row.name || '',
      text: row.text || '',
      evidence: { type: 'review', reviewId: row.id },
    };
  } else if (body.featured === false) {
    next.featured = false;
  }
  if (next.status !== 'approved') next.featured = false;
  if (!sameModeration(row, next)) {
    const history = Array.isArray(row.history) ? row.history.slice(-19) : [];
    history.push({
      at: new Date().toISOString(),
      status: row.status,
      reply: row.reply || '',
      rejectReason: row.rejectReason || null,
      featured: Boolean(row.featured),
    });
    next.history = history;
  }
  if (handoff && referenceHook) referenceHook(handoff);
  return { ok: true, review: next, testimonial: handoff };
}

/**
 * Public `GET /api/cms/reviews` and `POST /api/cms/reviews`.
 * The post keeps the old form fields and the old `{ok, message}` answer, and adds `googleReviewUrl`.
 * @param {import('express').Router} router
 * @param {{shop: object, storefront?: object, placeId?: () => string}} deps
 */
export function registerReviewRoutes(router, { shop, storefront = null, placeId = () => '' } = {}) {
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  const asJson = express.json({ limit: '20kb' });
  const reviewLimit = createRateLimiter({ max: 5, windowMs: 60 * 60_000 });
  const copy = () => (storefront ? storefront.strings() : storefrontStrings('nb'));
  const send = (req, res, html, status = 200) => {
    if (storefront?.view) return storefront.view.send(req, res, html, { status, kind: 'account' });
    return res.status(status).type('html').send(html);
  };
  const page = async (opts) => {
    const built = { siteName: await shop.getSiteName(), settings: shop.db.getSettings(), strings: copy(), kind: 'account', ...opts };
    return storefront?.view ? storefront.view.messagePage(built) : messagePage(built);
  };
  const parseBody = (req, res, next) => {
    const type = String(req.get('content-type') || '');
    // The app's JSON parser sets an empty body for every request, then skips a form post.
    // A form still has to be read here. JSON that was already read is left as it is.
    if (type.includes('application/json')) return req._body ? next() : asJson(req, res, next);
    return form(req, res, next);
  };

  router.get('/reviews', (req, res) => {
    const query = req.query || {};
    const wanted = clean(query.product || query.productId, 80);
    if (wanted) {
      const found = shop.store.getProductById(wanted);
      // Same rule as the product route: a draft or hidden product has no public reviews.
      if (!found || !isPublicProduct(found)) {
        return res.json(publicReviewsPayload([], query, { placeId: placeId() }));
      }
    }
    return res.json(publicReviewsPayload(shop.db.list('reviews'), query, { placeId: placeId() }));
  });

  router.post('/reviews', parseBody, async (req, res) => {
    const t = copy();
    const body = req.body || {};
    const productId = clean(body.productId || body.product, 80);
    const wantsBusiness = clean(body.scope, 20) === 'business' || !productId;
    const found = wantsBusiness ? null : shop.store.getProductById(productId);
    const product = found && isPublicProduct(found) ? found : null;
    const back = product ? `/api/cms/shop/product/${encodeURIComponent(product.id)}` : '/';
    const json = String(req.get('content-type') || '').includes('application/json');
    const reply = async (status, title, text, extra = null) => {
      if (json) {
        const answer = { ok: status < 300, message: text };
        if (extra) Object.assign(answer, extra);
        return res.status(status).json(answer);
      }
      const share = extra?.googleReviewUrl
        ? `<p><a href="${esc(extra.googleReviewUrl)}">Del også på Google</a></p>`
        : '';
      const html = `<p><a href="${esc(back)}">${esc(t.account.backToProduct)}</a></p>${share}`;
      return send(req, res, await page({ title, text, ok: status < 300, html }), status);
    };
    if (HONEYPOTS.some((name) => clean(body[name], 200))) return reply(400, t.account.missingTitle, t.account.reviewMissing);
    if (!wantsBusiness && (!product || !product.reviewsEnabled)) return reply(404, t.account.reviewMissingProduct, t.account.reviewsClosed);
    if (reviewLimit(clientIp(req))) return reply(429, t.account.tooManyReviewsTitle, t.account.tooManyReviewsText);
    const rating = Math.round(Number(body.rating));
    const email = clean(body.email, 160).toLowerCase();
    if (!(rating >= 1 && rating <= 5) || !clean(body.name, 80) || !clean(body.text, 2000) || !EMAIL_RE.test(email)) {
      return reply(400, t.account.missingTitle, t.account.reviewMissing);
    }
    const draft = {
      id: newId('rv_'),
      scope: wantsBusiness ? 'business' : 'product',
      productId: wantsBusiness ? '' : product.id,
      productName: wantsBusiness ? '' : product.name,
      rating,
      name: clean(body.name, 80),
      email,
      text: clean(body.text, 2000),
      publishAsReference: flagged(body.publishAsReference),
      reply: '',
      featured: false,
      rejectReason: null,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    const check = verificationFor(shop, draft, req);
    draft.verified = check.verified;
    draft.verifiedBy = check.verifiedBy;
    draft.via = check.verifiedBy === 'cookie' ? 'request' : 'onsite';
    const review = shop.db.upsert('reviews', draft);
    shop.events?.emit('review.created', { reviewId: review.id, productId: review.productId, rating, verified: review.verified, email });
    const url = googleReviewUrl(placeId());
    return reply(201, t.account.reviewThanksTitle, t.account.reviewThanksText, { googleReviewUrl: url });
  });
}
