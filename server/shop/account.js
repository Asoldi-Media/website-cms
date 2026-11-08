/**
 * Customer-facing extras: magic-link accounts, account page, downloads, withdrawal form, reviews.
 * Magic links: 256-bit token stored hashed, 15 min, single use, consumed by POST
 * (mail scanners only GET), identical answer for unknown emails, rate-limited.
 * Visible copy comes from server/i18n. With no storefront the Norwegian table is used,
 * which is what a version 1 site serves.
 */
import express from 'express';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hashToken } from './index.js';
import { newId } from './db.js';
import { parseCookies } from './cart.js';
import { createRateLimiter, clientIp } from './storefront.js';
import { esc, layout, messagePage } from './pages.js';
import { formatMinor, fmt, storefrontStrings } from '../i18n/index.js';
import { bookingIcs } from './bookings.js';
import { isPublicProduct } from '../catalog.js';
import { balanceOf } from './giftcards.js';
import { sellerBlock } from './documents.js';
import { WITHDRAWAL_FORM_PATH } from './fragments.js';
import { isSignInFileName } from '../secret.js';

const SESSION_COOKIE = 'asoldi_account';
const LINK_TTL_MS = 15 * 60_000;
const SESSION_TTL_MS = 30 * 86_400_000;

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function localDate(iso, copy) {
  return new Date(iso).toLocaleDateString(copy.locale.intl);
}

function localWhen(iso, tz, copy) {
  return new Date(iso).toLocaleString(copy.locale.intl, { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

/** Customer account routes: magic-link login, orders, downloads and subscriptions. */
export function mountAccount(router, shop, ops, { siteOrigin, privateDir, storefront = null }) {
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  const ipLimit = createRateLimiter({ max: 5, windowMs: 15 * 60_000 });
  const emailLimit = createRateLimiter({ max: 3, windowMs: 15 * 60_000 });
  const reviewLimit = createRateLimiter({ max: 5, windowMs: 60 * 60_000 });
  const withdrawLimit = createRateLimiter({ max: 5, windowMs: 60 * 60_000 });
  const { store, db } = shop;
  const secure = (req) => siteOrigin(req).startsWith('https:');
  const copy = () => (storefront ? storefront.strings() : storefrontStrings('nb'));
  const accountHref = () => storefront?.href('account') || '/api/cms/account';
  const send = (req, res, html, status = 200) => {
    if (storefront?.view) return storefront.view.send(req, res, html, { status, kind: 'account' });
    return res.status(status).type('html').send(html);
  };
  const page = async (opts) => {
    const built = { siteName: await shop.getSiteName(), settings: db.getSettings(), strings: copy(), kind: 'account', ...opts };
    return storefront?.view ? storefront.view.messagePage(built) : messagePage(built);
  };
  const frame = (opts) => (storefront?.view
    ? storefront.view.layout({ ...opts, strings: copy(), kind: 'account' })
    : layout({ ...opts, strings: copy() }));

  function session(req) {
    const raw = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!raw) return null;
    const hash = hashToken(raw);
    const rows = db.list('sessions');
    const live = rows.filter((s) => Date.parse(s.expiresAt) > Date.now());
    if (live.length !== rows.length) db.save('sessions', live);
    return live.find((s) => s.tokenHash === hash) || null;
  }

  function ordersFor(email) {
    const key = email.toLowerCase();
    return store.getAllOrders().filter((o) => o.number && o.customerEmail.toLowerCase() === key);
  }

  async function accountPage(req, res) {
    shop.rememberOrigin(siteOrigin(req));
    const s = session(req);
    const settings = db.getSettings();
    const siteName = await shop.getSiteName();
    const t = copy();
    const money = (minor, currency) => esc(formatMinor(minor, currency, t));
    if (!s) {
      const body = `<div class="card"><h1>${esc(t.account.title)}</h1><p class="muted">${esc(t.account.loginIntro)}</p>
<form method="post" action="/api/cms/account/login"><label for="email">${esc(t.account.email)}</label><input id="email" type="email" name="email" required maxlength="160"><button class="btn block" type="submit">${esc(t.account.sendLink)}</button></form></div>`;
      return send(req, res, frame({ title: t.account.title, siteName, accent: settings.checkout.accentColor, body }));
    }
    const c = settings.currency;
    const orders = ordersFor(s.email);
    const bookings = db.list('bookings').filter((b) => b.customerEmail.toLowerCase() === s.email && b.status !== 'cancelled' && Date.parse(b.end) > Date.now()).sort((a, b) => a.start.localeCompare(b.start));
    const subs = db.list('subscriptions').filter((x) => x.email.toLowerCase() === s.email);
    const cards = shop.giftcards.all().filter((g) => orders.some((o) => o.id === g.orderId));
    const downloads = db.list('downloads').filter((d) => d.email?.toLowerCase() === s.email && Date.parse(d.expiresAt) > Date.now() && d.downloadsLeft > 0);
    const statusName = (row) => t.account.subStatus[row.status] || row.status;
    const body = `<div class="card"><div class="row"><h1>${esc(t.account.title)}</h1><form method="post" action="/api/cms/account/logout" style="flex:0 0 auto"><button class="btn ghost small" type="submit">${esc(t.account.logout)}</button></form></div><p class="muted">${esc(s.email)}</p></div>
${bookings.length ? `<div class="card"><h2>${esc(t.account.upcoming)}</h2><table>${bookings.map((b) => `<tr><td>${esc(b.productName)}${b.staffName ? ` ${esc(fmt(t.account.withStaff, { name: b.staffName }))}` : ''}<br><span class="muted small">${esc(localWhen(b.start, settings.bookings.timezone, t))}${b.status === 'pending' ? ` \u00b7 ${esc(t.account.pending)}` : ''}</span></td><td class="r"><a class="btn ghost small" href="/api/cms/account/bookings/${esc(b.id)}.ics">${esc(t.account.calendar)}</a> <form method="post" action="/api/cms/account/bookings/${esc(b.id)}/cancel" style="display:inline" onsubmit="return confirm('${esc(t.account.cancelConfirm)}')"><button class="btn ghost small" type="submit">${esc(t.account.cancel)}</button></form></td></tr>`).join('')}</table><p class="muted small">${esc(fmt(t.account.cancelHours, { hours: settings.bookings.cancelHours }))}</p></div>` : ''}
${subs.length ? `<div class="card"><h2>${esc(t.account.subscriptions)}</h2><table>${subs.map((x) => `<tr><td>${esc(x.lines.map((l) => l.name).join(', '))}<br><span class="muted small">${esc(statusName(x))}${x.cancelAtPeriodEnd ? ` \u00b7 ${esc(t.account.endsAtPeriod)}` : ''}${x.currentPeriodEnd ? ` \u00b7 ${esc(fmt(t.account.nextPeriod, { date: localDate(x.currentPeriodEnd, t) }))}` : ''}</span></td><td class="r">${['active', 'trialing'].includes(x.status) && !x.cancelAtPeriodEnd ? `<form method="post" action="/api/cms/account/subscriptions/${esc(x.id)}/cancel" onsubmit="return confirm('${esc(t.account.cancelSubConfirm)}')"><button class="btn ghost small" type="submit">${esc(t.account.cancelSub)}</button></form>` : ''}</td></tr>`).join('')}</table></div>` : ''}
${downloads.length ? `<div class="card"><h2>${esc(t.account.downloads)}</h2><p class="muted small">${esc(t.account.downloadHint)}</p><ul>${downloads.map((d) => `<li>${esc(fmt(t.account.downloadLine, { name: d.fileName, left: d.downloadsLeft, date: localDate(d.expiresAt, t) }))}</li>`).join('')}</ul></div>` : ''}
${cards.length ? `<div class="card"><h2>${esc(t.account.giftCards)}</h2><ul>${cards.map((g) => `<li>${esc(fmt(t.account.giftCardLine, { last4: g.code.slice(-4), balance: formatMinor(balanceOf(g), g.currency, t), date: localDate(g.expiresAt, t) }))}</li>`).join('')}</ul></div>` : ''}
<div class="card"><h2>${esc(t.account.orders)}</h2>${orders.length ? `<table>${orders.map((o) => `<tr><td><a href="/api/cms/account/orders/${esc(o.number)}">#${esc(o.number)}</a><br><span class="muted small">${esc(localDate(o.purchasedAt, t))} \u00b7 ${esc(o.productName)}</span></td><td class="r">${money(o.totalMinor, c)}</td></tr>`).join('')}</table>` : `<p class="muted">${esc(t.account.noOrders)}</p>`}</div>`;
    return send(req, res, frame({ title: t.account.title, siteName, accent: settings.checkout.accentColor, body }));
  }

  router.get('/account', accountPage);
  storefront?.setPage('account', accountPage);

  router.post('/account/login', form, async (req, res) => {
    const t = copy();
    const email = clean(req.body?.email, 160).toLowerCase();
    const answer = async () => send(req, res, await page({ title: t.account.checkEmailTitle, text: t.account.checkEmailText }));
    if (!EMAIL_RE.test(email)) return send(req, res, await page({ title: t.account.invalidEmailTitle, text: t.account.invalidEmailText, ok: false }), 400);
    if (ipLimit(clientIp(req)) || emailLimit(email)) return answer();
    const known = ordersFor(email).length > 0 || db.list('bookings').some((b) => b.customerEmail.toLowerCase() === email);
    if (!known) return answer();
    const token = randomBytes(32).toString('base64url');
    const rows = db.list('loginTokens').filter((row) => Date.parse(row.expiresAt) > Date.now() && !row.usedAt);
    rows.push({ id: newId('lt_'), email, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + LINK_TTL_MS).toISOString(), createdAt: new Date().toISOString() });
    db.save('loginTokens', rows.slice(-500));
    try {
      const siteName = await shop.getSiteName();
      await shop.hub.call('POST', '/api/hub/shop/document', { to: email, document: { kind: 'magic-link', siteName, seller: sellerBlock(db.getSettings(), siteName), siteUrl: siteOrigin(req), link: `${siteOrigin(req)}/api/cms/account/verify?token=${token}` } });
    } catch {
      /* same answer either way; never reveal whether the address exists */
    }
    return answer();
  });

  router.get('/account/verify', async (req, res) => {
    const t = copy();
    const token = clean(req.query.token, 100);
    res.set('Referrer-Policy', 'no-referrer');
    return send(req, res, await page({ title: t.account.loginTitle, text: '', html: `<form method="post" action="/api/cms/account/verify"><input type="hidden" name="token" value="${esc(token)}"><button class="btn" type="submit">${esc(t.account.loginButton)}</button></form>` }));
  });

  router.post('/account/verify', form, async (req, res) => {
    const t = copy();
    const hash = hashToken(clean(req.body?.token, 100));
    const rows = db.list('loginTokens');
    const row = rows.find((tokenRow) => tokenRow.tokenHash === hash);
    if (!row || row.usedAt || Date.parse(row.expiresAt) < Date.now()) {
      return send(req, res, await page({ title: t.account.linkExpiredTitle, text: t.account.linkExpiredText, ok: false, html: `<p><a class="btn" href="${esc(accountHref())}">${esc(t.account.newLink)}</a></p>` }), 401);
    }
    row.usedAt = new Date().toISOString();
    db.save('loginTokens', rows);
    const token = randomBytes(32).toString('base64url');
    const sessions = db.list('sessions').filter((s) => Date.parse(s.expiresAt) > Date.now());
    sessions.push({ id: newId('ses_'), email: row.email, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(), createdAt: new Date().toISOString() });
    db.save('sessions', sessions.slice(-2000));
    res.append('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; SameSite=Lax${secure(req) ? '; Secure' : ''}`);
    res.redirect(303, accountHref());
  });

  router.post('/account/logout', form, (req, res) => {
    const s = session(req);
    if (s) db.remove('sessions', s.id);
    res.append('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${secure(req) ? '; Secure' : ''}`);
    res.redirect(303, accountHref());
  });

  router.get('/account/orders/:number', async (req, res) => {
    const t = copy();
    const s = session(req);
    if (!s) return res.redirect(303, accountHref());
    const order = ordersFor(s.email).find((o) => o.number === clean(req.params.number, 30));
    if (!order) return send(req, res, await page({ title: t.account.orderMissingTitle, text: '', ok: false }), 404);
    const c = order.currency.toLowerCase();
    const settings = db.getSettings();
    const money = (minor) => esc(formatMinor(minor, c, t));
    const orderStatus = t.account.orderStatus[order.status] || order.status;
    const body = `<div class="card"><h1>${esc(fmt(t.account.orderHeading, { number: order.number }))}</h1><p class="muted">${esc(new Date(order.purchasedAt).toLocaleString(t.locale.intl))} \u00b7 ${esc(orderStatus)}</p>
<table>${order.lines.map((l) => `<tr><td>${l.quantity} \u00d7 ${esc(l.name)}${l.variantLabel ? ` \u2013 ${esc(l.variantLabel)}` : ''}${l.refundedQty ? ` <span class="muted small">${esc(fmt(t.account.refundedQty, { qty: l.refundedQty }))}</span>` : ''}</td><td class="r">${money(l.lineTotalMinor)}</td></tr>`).join('')}
${order.shippingMinor ? `<tr><td>${esc(t.account.shipping)}</td><td class="r">${money(order.shippingMinor)}</td></tr>` : ''}<tr><td><strong>${esc(t.account.total)}</strong></td><td class="r"><strong>${money(order.totalMinor)}</strong></td></tr>
${order.refundedMinor ? `<tr><td>${esc(t.account.refunded)}</td><td class="r">\u2212${money(order.refundedMinor)}</td></tr>` : ''}</table>
${order.fulfillment.shipments.map((sh) => `<p>${esc(fmt(t.account.shippedOn, { date: localDate(sh.at, t) }))}${sh.carrier ? ` ${esc(fmt(t.account.withCarrier, { carrier: sh.carrier }))}` : ''}${sh.trackingUrl ? ` \u2013 <a href="${esc(sh.trackingUrl)}" target="_blank" rel="noopener">${esc(t.account.track)}</a>` : sh.trackingNumber ? ` (${esc(sh.trackingNumber)})` : ''}</p>`).join('')}
<p class="muted small">${esc(t.account.changedMind)} <a href="${WITHDRAWAL_FORM_PATH}?order=${esc(order.number)}">${esc(t.account.withdrawalForm)}</a></p><p><a href="${esc(accountHref())}">${esc(t.account.backToAccount)}</a></p></div>`;
    return send(req, res, frame({ title: fmt(t.account.orderTitle, { number: order.number }), siteName: await shop.getSiteName(), accent: settings.checkout.accentColor, body }));
  });

  router.get('/account/bookings/:id.ics', (req, res) => {
    const s = session(req);
    const b = s && db.find('bookings', (x) => x.id === clean(req.params.id, 60) && x.customerEmail.toLowerCase() === s.email);
    if (!b) return res.status(404).send('Not found');
    const settings = db.getSettings();
    res.type('text/calendar').set('Content-Disposition', `attachment; filename="time-${b.id}.ics"`).send(bookingIcs({ id: b.id, start: b.start, end: b.end, title: b.productName, location: settings.bookings.location || settings.seller.address, host: new URL(siteOrigin(req)).host }));
  });

  router.post('/account/bookings/:id/cancel', form, async (req, res) => {
    const t = copy();
    const s = session(req);
    if (!s) return res.redirect(303, accountHref());
    const back = `<p><a href="${esc(accountHref())}">${esc(t.account.backToAccount)}</a></p>`;
    try {
      await ops.cancelBookingByCustomer(clean(req.params.id, 60), s.email);
      return send(req, res, await page({ title: t.account.bookingCancelledTitle, text: t.account.bookingCancelledText, html: back }));
    } catch (err) {
      return send(req, res, await page({ title: t.account.cancelFailedTitle, text: err.message, ok: false, html: back }), err.status || 500);
    }
  });

  router.post('/account/subscriptions/:id/cancel', form, async (req, res) => {
    const t = copy();
    const s = session(req);
    if (!s) return res.redirect(303, accountHref());
    const sub = db.find('subscriptions', (x) => x.id === clean(req.params.id, 60) && x.email.toLowerCase() === s.email);
    if (!sub) return send(req, res, await page({ title: t.account.subMissingTitle, text: '', ok: false }), 404);
    try {
      const result = await shop.cancelSubscription(sub.id, { atPeriodEnd: true, by: 'kunde' });
      if (!result.ok) throw Object.assign(new Error(result.message), { status: result.status });
      const names = sub.lines.map((l) => l.name).join(', ');
      void shop.notifyOwner(null, { message: fmt(storefrontStrings('nb').owner.subscriptionCancelled, { names, email: sub.email }) }).catch(() => {});
      return send(req, res, await page({ title: t.account.subCancelledTitle, text: t.account.subCancelledText, html: `<p><a href="${esc(accountHref())}">${esc(t.account.backToAccount)}</a></p>` }));
    } catch (err) {
      return send(req, res, await page({ title: t.account.subCancelFailedTitle, text: err.message, ok: false }), err.status || 502);
    }
  });

  router.get('/downloads/:token', async (req, res) => {
    const t = copy();
    const hash = hashToken(clean(req.params.token, 100));
    const rows = db.list('downloads');
    const grant = rows.find((d) => d.tokenHash === hash);
    if (!grant || Date.parse(grant.expiresAt) < Date.now() || grant.downloadsLeft <= 0) {
      return send(req, res, await page({ title: t.account.downloadExpiredTitle, text: t.account.downloadExpiredText, ok: false }), 410);
    }
    const product = store.getProductById(grant.productId);
    const file = product?.digitalFiles.find((f) => f.id === grant.fileId);
    const path = file ? join(privateDir, file.file) : '';
    // Only a plain file directly in the private folder (never a folder such as secrets/, nor a sign-in file name).
    if (!file || isSignInFileName(file.file) || !existsSync(path) || !statSync(path).isFile()) return send(req, res, await page({ title: t.account.fileMissingTitle, text: t.account.fileMissingText, ok: false }), 404);
    grant.downloadsLeft -= 1;
    db.save('downloads', rows);
    res.set({ 'Content-Disposition': `attachment; filename="${encodeURIComponent(file.name || file.file)}"`, 'Cache-Control': 'no-store' });
    createReadStream(path).pipe(res);
  });

  router.get('/angreskjema', async (req, res) => {
    const t = copy();
    const settings = db.getSettings();
    const seller = settings.seller;
    const body = `<div class="card"><h1>${esc(t.account.withdrawalTitle)}</h1><p class="muted small">${esc(t.account.withdrawalIntro)}</p>
<p class="small">${esc(t.account.to)} ${esc(seller.legalName || (await shop.getSiteName()))}${seller.address ? `, ${esc(seller.address)} ${esc(seller.postal)} ${esc(seller.city)}` : ''}${seller.email ? `, ${esc(seller.email)}` : ''}</p>
<form method="post" action="/api/cms/angreskjema"><label for="order">${esc(t.account.orderNumber)}</label><input id="order" name="order" value="${esc(clean(req.query.order, 30))}" maxlength="30" required>
<label for="email">${esc(t.account.emailUsed)}</label><input id="email" type="email" name="email" maxlength="160" required><label for="name">${esc(t.account.name)}</label><input id="name" name="name" maxlength="120" required>
<label for="text">${esc(t.account.withdrawalStatement)}</label><textarea id="text" name="text" maxlength="2000" required></textarea>
<label for="received">${esc(t.account.received)}</label><input id="received" name="received" maxlength="60">
<button class="btn block" type="submit">${esc(t.account.sendForm)}</button></form></div>`;
    return send(req, res, frame({ title: t.account.withdrawalTitle, siteName: await shop.getSiteName(), accent: settings.checkout.accentColor, body }));
  });

  router.post('/angreskjema', form, async (req, res) => {
    const t = copy();
    if (withdrawLimit(clientIp(req))) return send(req, res, await page({ title: t.account.tooManyTitle, text: t.account.tooManyText, ok: false }), 429);
    const b = req.body || {};
    if (!EMAIL_RE.test(clean(b.email, 160)) || !clean(b.text, 2000)) return send(req, res, await page({ title: t.account.missingTitle, text: t.account.missingWithdrawal, ok: false }), 400);
    const result = await ops.withdraw({ orderNumber: clean(b.order, 30), email: clean(b.email, 160), name: clean(b.name, 120), text: `${clean(b.text, 2000)}${b.received ? ` (dato: ${clean(b.received, 60)})` : ''}`, ip: clientIp(req) });
    return send(req, res, await page({ title: t.account.receivedTitle, text: result.matched ? t.account.receivedMatched : t.account.receivedUnmatched }));
  });

  router.post('/reviews', form, async (req, res) => {
    const t = copy();
    const b = req.body || {};
    const found = store.getProductById(clean(b.productId || b.product, 80));
    const product = found && isPublicProduct(found) ? found : null;
    const back = product ? `/api/cms/shop/product/${encodeURIComponent(product.id)}` : '/';
    const json = clean(req.get('content-type')).includes('application/json');
    const reply = async (status, title, text) => (json ? res.status(status).json({ ok: status < 300, message: text }) : send(req, res, await page({ title, text, ok: status < 300, html: `<p><a href="${esc(back)}">${esc(t.account.backToProduct)}</a></p>` }), status));
    if (!product || !product.reviewsEnabled) return reply(404, t.account.reviewMissingProduct, t.account.reviewsClosed);
    if (reviewLimit(clientIp(req))) return reply(429, t.account.tooManyReviewsTitle, t.account.tooManyReviewsText);
    const rating = Math.round(Number(b.rating));
    const email = clean(b.email, 160).toLowerCase();
    if (!(rating >= 1 && rating <= 5) || !clean(b.name, 80) || !clean(b.text, 2000) || !EMAIL_RE.test(email)) return reply(400, t.account.missingTitle, t.account.reviewMissing);
    const verified = store.getAllOrders().some((o) => o.customerEmail.toLowerCase() === email && ['paid', 'partially_refunded'].includes(o.paymentStatus) && o.lines.some((l) => l.productId === product.id));
    const review = db.upsert('reviews', { id: newId('rv_'), productId: product.id, productName: product.name, rating, name: clean(b.name, 80), email, text: clean(b.text, 2000), verified, status: 'pending', reply: '', createdAt: new Date().toISOString() });
    shop.events?.emit('review.created', { reviewId: review.id, productId: product.id, rating, verified, email });
    return reply(201, t.account.reviewThanksTitle, t.account.reviewThanksText);
  });
}
