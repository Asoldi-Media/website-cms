/**
 * Shop service: prices carts, runs checkouts through the hub (Stripe Connect / PayPal),
 * and finalizes paid checkouts into numbered orders with every side effect in one place.
 */
import { createHash, randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { writeJsonAtomic } from '../atomic-write.js';
import { readEmailSettings } from '../email/settings.js';
import { join } from 'path';
import { createShopDb, newId } from './db.js';
import { createStock } from './stock.js';
import { createBookings } from './bookings.js';
import { createGiftcards } from './giftcards.js';
import { createHubClient } from './hub-client.js';
import { priceCart } from './pricing.js';
import { brandFromDesign, orderDocument, sellerBlock } from './documents.js';
import { normalizeGiftcardCode } from './giftcards.js';
import { NO_EVENTS } from '../events.js';
import { NO_EMAIL_HOOKS } from '../email/hooks.js';
import { createCustomers } from './customers.js';

const PENDING_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_CHECKOUTS = 3000;

/** SHA-256 of a one-time token. Only the hash is stored. */
export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Shop engine shared by the storefront, account and admin routes. `events` (the site's event bus)
 * receives the order, checkout, customer, booking, stock and subscription events.
 */
export function createShop({ store, dataPath, hubUrl, siteKey, hubCredential = null, adminSecret, getSiteName = async () => '', notifyOwner = async () => {}, events: bus = NO_EVENTS }) {
  const db = createShopDb(dataPath);
  const stock = createStock({ db, store, events: bus });
  const bookings = createBookings({ db, getSettings: () => db.getSettings(), heldSlots: (exceptRef) => stock.heldSlots(exceptRef) });
  const giftcards = createGiftcards({ db });
  const customers = createCustomers({ db, dataPath, events: bus });
  const hub = createHubClient({ hubUrl, siteKey, credential: hubCredential });
  const checkoutsPath = join(dataPath, 'cms', 'checkouts.json');
  const finalizing = new Map();
  // The email state (server/email/email-state.js), set by createCmsRoutes once it exists; null for a bare shop.
  let emailState = null;
  // Cart recovery (server/email/hooks.js). The no-op set until createCmsRoutes wires the engine.
  let emailHooks = NO_EMAIL_HOOKS;
  // shop.preorder. On until createCmsRoutes wires the feature tree; off makes a preorder line unsellable.
  let allowPreorder = () => true;
  // Plan cards. Off until a caller wires the check; anything but true stays off.
  let allowPlans = () => false;

  function preorderAllowed() {
    try {
      return allowPreorder() !== false;
    }
    catch {
      return true;
    }
  }

  function plansAllowed() {
    try {
      return allowPlans() === true;
    }
    catch {
      return false;
    }
  }

  function rememberOrigin(origin) {
    if (!origin) return;
    const meta = db.read('meta', {}) || {};
    if (meta.origin !== origin) db.write('meta', { ...meta, origin });
  }

  function origin() {
    const fromEnv = String(process.env.CMS_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    return fromEnv || (db.read('meta', {}) || {}).origin || '';
  }

  function readCheckouts() {
    if (!existsSync(checkoutsPath)) return [];
    try {
      const rows = JSON.parse(readFileSync(checkoutsPath, 'utf8'));
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }

  function writeCheckouts(rows) {
    const dir = join(dataPath, 'cms');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const kept = rows.filter((row) => row.status !== 'pending' || now - Date.parse(row.createdAt || 0) < PENDING_TTL_MS).slice(-MAX_CHECKOUTS);
    writeJsonAtomic(checkoutsPath, kept);
  }

  function getCheckout(ref) {
    return readCheckouts().find((row) => row.ref === ref) || null;
  }

  function addCheckout(row) {
    const rows = readCheckouts();
    rows.push(row);
    writeCheckouts(rows);
  }

  function patchCheckout(ref, patch) {
    const rows = readCheckouts();
    const i = rows.findIndex((row) => row.ref === ref);
    if (i === -1) return null;
    const from = rows[i].status;
    rows[i] = { ...rows[i], ...patch, updatedAt: new Date().toISOString() };
    writeCheckouts(rows);
    if (patch.status && patch.status !== from) bus.emit('checkout.status_changed', { ref, provider: rows[i].provider, status: patch.status, from: from || null });
    return rows[i];
  }

  function heldGiftcardMinor(cardId, exceptRef) {
    let sum = 0;
    for (const hold of stock.activeHolds()) if (hold.ref !== exceptRef) for (const g of hold.giftcards || []) if (g.id === cardId) sum += g.amountMinor;
    return sum;
  }

  /** Re-price a cart from the live catalog, stock, holds and rules. */
  function priceFor(cart, { exceptRef = '', now } = {}) {
    const settings = db.getSettings();
    const products = new Map(store.getAllProducts().map((p) => [p.id, p]));
    const errors = [];
    const cards = [];
    for (const code of cart.giftcards || []) {
      const card = giftcards.forPricing(code);
      if (!card) errors.push({ scope: 'giftcard', key: normalizeGiftcardCode(code), message: 'Ukjent gavekort.' });
      else cards.push({ ...card, balanceMinor: card.balanceMinor - heldGiftcardMinor(card.id, exceptRef) });
    }
    const priced = priceCart({
      items: cart.items,
      settings,
      country: cart.country || settings.country,
      methodId: cart.methodId,
      codes: cart.codes,
      discounts: db.list('discounts'),
      giftcards: cards,
      email: cart.email,
      now,
      getProduct: (id) => products.get(id) || null,
      available: (productId, variantId) => stock.available(productId, variantId, exceptRef),
      checkBooking: (product, booking, qty) => bookings.check(product, booking, qty, { exceptRef }),
      allowPreorder: preorderAllowed(),
      allowPlans: plansAllowed(),
    });
    priced.errors.unshift(...errors);
    return priced;
  }

  async function readyProviders() {
    const status = await hub.status();
    const local = store.getPayments();
    const list = [];
    if (status?.stripe?.ready && local.stripe.enabled) list.push('stripe');
    if (status?.paypal?.ready && local.paypal.enabled) list.push('paypal');
    return list;
  }

  async function adminPayload(fresh = true) {
    const status = await hub.status({ fresh });
    const local = store.getPayments();
    return {
      linked: hub.linked,
      currency: db.getSettings().currency,
      stripe: { ...(status?.stripe || { available: false, connected: false, ready: false }), enabled: local.stripe.enabled },
      paypal: { ...(status?.paypal || { available: false, connected: false, ready: false }), enabled: local.paypal.enabled },
      hubReachable: Boolean(status),
    };
  }

  function addEvent(orderId, type, text, by = '') {
    const order = store.getOrderById(orderId);
    if (!order) return null;
    return store.updateOrder(orderId, { events: [...order.events, { at: new Date().toISOString(), type, text, by }] }).order;
  }

  /** Ask the hub to render + email a sales document; result is logged on the order. */
  async function sendDocument(order, kind, extra = {}) {
    const settings = db.getSettings();
    const brand = brandFromDesign(readEmailSettings(dataPath).design);
    const doc = orderDocument(order, { settings, siteName: await getSiteName(), origin: origin(), kind, ...extra, ...(brand ? { brand } : {}) });
    let entry;
    try {
      const sent = await hub.call('POST', '/api/hub/shop/document', { document: doc, to: extra.to || undefined, resend: Boolean(extra.resend) }, 40_000);
      entry = { kind, number: doc.number, at: new Date().toISOString(), ok: true, error: sent.skipped ? 'allerede sendt' : '' };
    } catch (err) {
      entry = { kind, number: doc.number, at: new Date().toISOString(), ok: false, error: String(err.message || err).slice(0, 200) };
    }
    const fresh = store.getOrderById(order.id);
    if (fresh) store.updateOrder(order.id, { documents: [...fresh.documents, entry] });
    return entry;
  }

  /** Add the order to its customer (made on the first order; server/shop/customers.js). Returns { row, created }, or null without an email. */
  function upsertCustomer(order, options) {
    try {
      return customers.upsertFromOrder(order, options);
    } catch (error) {
      // A busy customer list never stops an order: the order is saved, only its customer row misses this update.
      if (error?.code !== 'busy') throw error;
      console.warn(`[cms] Order ${order?.number || order?.id || ''} was not added to its customer row: the customer list was busy.`);
      return null;
    }
  }

  /** order.created, and order.paid once the money is in, with the customer's order count. */
  function emitOrder(order, customer, extra = {}) {
    const base = { orderId: order.id, number: order.number, provider: order.paymentProvider, totalMinor: order.totalMinor, currency: order.currency, test: Boolean(order.test), customerEmail: order.customerEmail || '', ...extra };
    bus.emit('order.created', base);
    if (order.paymentStatus !== 'paid') return;
    const orderIds = customer?.row?.orderIds || [];
    bus.emit('order.paid', { ...base, checkoutRef: order.checkoutRef || '', customerOrderIndex: orderIds.indexOf(order.id) + 1 || null, orderCount: orderIds.length || null });
  }

  function recordCodeUse(codes, email) {
    if (!codes?.length) return;
    const rows = db.list('discounts');
    const key = String(email || '').toLowerCase();
    for (const d of rows) {
      if (d.method !== 'code' || !codes.includes(d.code)) continue;
      d.usedCount += 1;
      if (key) d.usedBy[key] = (d.usedBy[key] || 0) + 1;
    }
    db.save('discounts', rows);
  }

  /** Next number in the real gap-free series, or in the separate TEST- series so test orders never use real numbers. */
  function nextOrderNumber(test = db.getSettings().orders.testMode) {
    if (test) return `TEST-${db.nextNumber('test', 1)}`;
    const settings = db.getSettings();
    return `${settings.orders.prefix}${db.nextNumber('order', settings.orders.numberStart)}`;
  }

  /** Create the order + every side effect. `payment` = verified provider result (or {} for gift card / reserve). */
  async function createOrderFromCheckout(checkout, payment) {
    const settings = db.getSettings();
    const priced = checkout.priced;
    const email = payment.customerEmail || checkout.email || '';
    const test = settings.orders.testMode;
    const number = nextOrderNumber(test);
    const lines = priced.lines.map((l) => ({ ...l, unitGrossMinor: l.unitGrossMinor }));
    const events = [{ at: new Date().toISOString(), type: 'created', text: `Bestilling ${number} opprettet (${checkout.provider}).` }];
    const created = store.createOrder({
      number,
      test,
      lines,
      productId: lines[0]?.productId || '',
      productName: lines.length > 1 ? `${lines[0].name} + ${lines.length - 1} til` : lines[0]?.name || 'Bestilling',
      quantity: lines.reduce((s, l) => s + l.quantity, 0),
      amount: priced.totalMinor / (settings.currency === 'jpy' ? 1 : 100),
      currency: priced.currency.toUpperCase(),
      subtotalMinor: priced.subtotalMinor,
      discountMinor: priced.discountMinor,
      shippingMinor: priced.shipping.amountMinor,
      taxMinor: priced.taxMinor,
      totalMinor: priced.totalMinor,
      amountPaidMinor: priced.amountDueMinor,
      discounts: priced.discounts,
      taxLines: priced.taxLines,
      shippingMethod: priced.shipping.method ? { id: priced.shipping.method.id, name: priced.shipping.method.name, type: priced.shipping.method.type } : null,
      giftcardPayments: priced.giftcardPayments,
      customerName: payment.customerName || checkout.name || (email ? '' : 'Nettkunde'),
      customerEmail: email,
      customerPhone: payment.customerPhone || checkout.phone || '',
      customNote: checkout.note || '',
      shippingAddress: payment.shippingAddressParts || checkout.address || { line: payment.shippingAddress || '' },
      country: checkout.country,
      consent: Boolean(checkout.consent),
      status: 'new',
      preset: lines.every((l) => l.booking) ? 'service' : 'normal',
      bookingFrom: lines.find((l) => l.booking)?.booking.start || '',
      bookingTo: lines.find((l) => l.booking)?.booking.end || '',
      paymentProvider: checkout.provider,
      paymentStatus: checkout.provider === 'reserve' ? 'pending' : 'paid',
      paymentRef: payment.paymentRef || '',
      providerCheckoutId: checkout.providerId || '',
      stripeCustomerId: payment.customerId || '',
      checkoutRef: checkout.ref,
      fulfillment: { status: lines.some((l) => l.requiresShipping) ? 'unfulfilled' : 'fulfilled', shipments: [] },
      events,
      ...emailHooks.orderFields(checkout, email),
      ...(checkout.touch ? { touch: checkout.touch } : {}),
    });
    if (!created.ok) throw new Error(created.error);
    let order = created.order;

    const low = stock.commit(checkout.ref, lines, settings.checkout.lowStockAt);
    recordCodeUse(priced.appliedCodes, email);
    if (priced.giftcardPayments.length) {
      try {
        giftcards.redeem(priced.giftcardPayments, { orderId: order.id, orderNumber: number });
      } catch (err) {
        order = addEvent(order.id, 'warning', `${err.message} Sjekk og refunder differansen.`) || order;
      }
    }

    const bookingIds = [];
    const bookingByLine = new Map();
    for (const line of lines.filter((l) => l.booking)) {
      const staff = settings.bookings.staff.find((s) => s.id === line.booking.staffId);
      const product = store.getProductById(line.productId);
      const row = {
        id: newId('bk_'),
        ref: checkout.ref,
        orderId: order.id,
        orderNumber: number,
        productId: line.productId,
        productName: line.name,
        staffId: line.booking.staffId,
        staffName: staff?.name || '',
        start: line.booking.start,
        end: line.booking.end,
        quantity: line.quantity,
        status: product?.booking.requiresConfirmation ? 'pending' : 'confirmed',
        paid: checkout.provider !== 'reserve',
        amountMinor: line.lineTotalMinor,
        customerName: order.customerName,
        customerEmail: order.customerEmail,
        customerPhone: order.customerPhone,
        note: order.customNote,
        source: 'online',
        createdAt: new Date().toISOString(),
      };
      db.upsert('bookings', row);
      bus.emit('booking.created', { bookingId: row.id, productId: row.productId, start: row.start, end: row.end, orderId: order.id, status: row.status, source: 'online' });
      bookingIds.push(row.id);
      bookingByLine.set(line.key, { id: row.id, staffName: row.staffName });
    }

    const issued = [];
    const issuedByLine = new Map();
    for (const line of lines.filter((l) => l.giftcard)) {
      for (let k = 0; k < line.quantity; k += 1) {
        const card = giftcards.issue({ amountMinor: line.unitGrossMinor, currency: priced.currency, validityMonths: settings.giftcards.validityMonths, orderId: order.id, orderNumber: number, recipientName: line.giftcard.recipientName, recipientEmail: line.giftcard.recipientEmail, message: line.giftcard.message });
        issued.push(card);
        if (!issuedByLine.has(line.key)) issuedByLine.set(line.key, card.id);
      }
    }

    const downloadIds = [];
    const downloadLinks = [];
    for (const line of lines.filter((l) => l.digital)) {
      const product = store.getProductById(line.productId);
      for (const file of product?.digitalFiles || []) {
        const token = randomBytes(24).toString('base64url');
        const grant = { id: newId('dl_'), orderId: order.id, productId: product.id, fileId: file.id, fileName: file.name, tokenHash: hashToken(token), downloadsLeft: product.downloadLimit, expiresAt: new Date(Date.now() + product.downloadDays * 86_400_000).toISOString(), email };
        db.upsert('downloads', grant);
        downloadIds.push(grant.id);
        downloadLinks.push({ name: file.name || product.name, url: `${origin()}/api/cms/downloads/${token}` });
      }
    }

    let subscriptionId = '';
    if (priced.mode === 'subscription') {
      const sub = {
        id: newId('sub_'),
        orderId: order.id,
        orderNumber: number,
        stripeSubscriptionId: payment.subscriptionId || '',
        stripeCustomerId: payment.customerId || '',
        status: payment.subscriptionStatus || (priced.trialDays ? 'trialing' : 'active'),
        email,
        name: order.customerName,
        lines: lines.filter((l) => l.recurring),
        currency: priced.currency,
        interval: lines.find((l) => l.recurring)?.recurring.interval || 'month',
        intervalCount: lines.find((l) => l.recurring)?.recurring.intervalCount || 1,
        currentPeriodEnd: payment.currentPeriodEnd || '',
        renewals: [],
        createdAt: new Date().toISOString(),
      };
      db.upsert('subscriptions', sub);
      subscriptionId = sub.id;
    }

    order = store.updateOrder(order.id, { bookingIds, downloadIds, subscriptionId, lines: lines.map((l) => {
      if (l.giftcard) return { ...l, giftcard: { ...l.giftcard, giftcardId: issuedByLine.get(l.key) || '' } };
      if (l.booking) return { ...l, booking: { ...l.booking, bookingId: bookingByLine.get(l.key)?.id || '', staffName: bookingByLine.get(l.key)?.staffName || '' } };
      return l;
    }) }).order;
    const customer = upsertCustomer(order);
    patchCheckout(checkout.ref, { status: 'paid', orderId: order.id, paidAt: new Date().toISOString() });
    emitOrder(order, customer);

    const kind = checkout.provider === 'reserve' || lines.every((l) => l.booking) ? 'booking' : 'order';
    await sendDocument(order, kind, { extra: { downloads: downloadLinks, bookings: bookingIds.map((id) => db.find('bookings', (b) => b.id === id)) } });
    for (const card of issued) {
      await sendDocument(order, 'giftcard', { extra: { giftcard: { code: card.code, amountMinor: card.initialMinor, expiresAt: card.expiresAt, recipientName: card.recipientName, message: card.message } }, to: card.recipientEmail || undefined });
    }
    void notifyOwner(order, { lowStock: low }).catch(() => {});
    return order;
  }

  async function finalize(ref, { providerId } = {}) {
    if (finalizing.has(ref)) return finalizing.get(ref);
    const run = (async () => {
      const checkout = getCheckout(ref);
      if (!checkout) return { ok: false, message: 'Fant ikke bestillingen.' };
      if (checkout.status === 'paid') return { ok: true, checkout, order: store.getOrderById(checkout.orderId) };
      if (checkout.provider === 'giftcard' || checkout.provider === 'reserve') {
        const order = await createOrderFromCheckout(checkout, {});
        return { ok: true, checkout: getCheckout(ref), order };
      }
      const id = String(providerId || '').trim() || checkout.providerId;
      if (!id || (checkout.providerId && id !== checkout.providerId)) return { ok: false, message: 'Ukjent betaling.' };
      const result = checkout.provider === 'stripe'
        ? await hub.call('GET', `/api/hub/shop/stripe/session/${encodeURIComponent(id)}`)
        : await hub.call('POST', '/api/hub/shop/paypal/capture', { orderId: id });
      if (result.ref !== ref) return { ok: false, message: 'Betalingen hører ikke til denne bestillingen.' };
      if (!result.paid) return { ok: false, pending: true, message: 'Betalingen er ikke fullført ennå.' };
      if (Number(result.amountMinor) !== Number(checkout.amountMinor) || String(result.currency || '').toLowerCase() !== checkout.currency) {
        patchCheckout(ref, { status: 'mismatch', providerResult: { amountMinor: result.amountMinor, currency: result.currency } });
        return { ok: false, message: 'Beløpet stemmer ikke. Butikken er varslet.' };
      }
      const order = await createOrderFromCheckout(checkout, result);
      return { ok: true, checkout: getCheckout(ref), order };
    })();
    finalizing.set(ref, run);
    try {
      return await run;
    } finally {
      finalizing.delete(ref);
    }
  }

  /** Stripe session expired: free the hold; one reminder only with explicit consent (markedsføringsloven §15). */
  async function handleExpired(sessionId) {
    const rows = readCheckouts();
    const row = rows.find((r) => r.providerId === sessionId);
    // "cancelled" = the buyer clicked back on the payment page; that is still an abandoned cart.
    if (!row || !['pending', 'cancelled'].includes(row.status)) return { ok: true, skipped: true };
    const session = await hub.call('GET', `/api/hub/shop/stripe/session/${encodeURIComponent(sessionId)}`);
    if (session.ref !== row.ref || session.status !== 'expired') return { ok: false, message: 'Session is not expired.' };
    stock.release(row.ref);
    patchCheckout(row.ref, { status: 'expired', expiredAt: new Date().toISOString() });
    let email = String(row.email || '').toLowerCase();
    // With the engine on, the address typed on the payment page counts when the cart page had none.
    if (!email && emailState?.active() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(session.customerEmail || '').trim())) {
      email = String(session.customerEmail).trim().toLowerCase();
      patchCheckout(row.ref, { email });
      if (row.consent) emailState.recordCartReminder({ email, granted: true, textHash: row.consentEvidence?.reminder?.textHash || '' });
    }
    if (emailHooks.checkoutExpired({ ref: row.ref, provider: 'stripe', email, consent: Boolean(row.consent) })) return { ok: true, reminded: false, engine: true };
    const triedAgain = rows.some((r) => r.ref !== row.ref && String(r.email || '').toLowerCase() === email && Date.parse(r.createdAt) > Date.parse(row.createdAt));
    if (!row.consent || !email || row.reminderSentAt || triedAgain) return { ok: true, reminded: false };
    const token = randomBytes(24).toString('base64url');
    const base = origin();
    try {
      const siteName = await getSiteName();
      await hub.call('POST', '/api/hub/shop/document', {
        document: { kind: 'cart-reminder', provider: 'stripe', providerId: sessionId, siteName, seller: sellerBlock(db.getSettings(), siteName), siteUrl: base, recoveryUrl: base ? `${base}/api/cms/cart/recover?token=${token}` : '', currency: row.currency, totalMinor: row.priced?.totalMinor || 0, lines: (row.priced?.lines || []).map((l) => ({ name: l.name, quantity: l.quantity, totalMinor: l.lineTotalMinor })) },
      });
      patchCheckout(row.ref, { reminderSentAt: new Date().toISOString(), recoverTokenHash: hashToken(token) });
      return { ok: true, reminded: true };
    } catch (err) {
      return { ok: true, reminded: false, error: String(err.message || err).slice(0, 200) };
    }
  }

  /** Renewal invoice paid → a new numbered order + receipt. The first invoice is the checkout itself. */
  async function handleInvoicePaid(invoiceId) {
    const invoice = await hub.call('GET', `/api/hub/shop/stripe/invoice/${encodeURIComponent(invoiceId)}`);
    if (!invoice.paid) return { ok: false, message: 'Invoice is not paid.' };
    const subs = db.list('subscriptions');
    const sub = subs.find((s) => s.stripeSubscriptionId && s.stripeSubscriptionId === invoice.subscriptionId);
    if (!sub) return { ok: false, message: 'Unknown subscription.' };
    sub.currentPeriodEnd = invoice.periodEnd || sub.currentPeriodEnd;
    sub.status = 'active';
    if (invoice.billingReason === 'subscription_create' || sub.renewals.some((r) => r.invoiceId === invoiceId)) {
      db.save('subscriptions', subs);
      return { ok: true, skipped: true };
    }
    const settings = db.getSettings();
    const test = Boolean(store.getOrderById(sub.orderId)?.test);
    const number = nextOrderNumber(test);
    const lines = sub.lines.map((l) => ({ ...l, key: `${l.key}|renewal|${invoiceId}` }));
    const taxByRate = new Map();
    for (const l of lines) {
      const t = taxByRate.get(l.rate) || { rate: l.rate, netMinor: 0, taxMinor: 0 };
      t.taxMinor += l.taxMinor;
      t.netMinor += l.lineTotalMinor - l.taxMinor;
      taxByRate.set(l.rate, t);
    }
    const created = store.createOrder({
      number,
      test,
      lines,
      productId: lines[0]?.productId || '',
      productName: `${lines[0]?.name || 'Abonnement'} (fornyelse)`,
      quantity: lines.reduce((s, l) => s + l.quantity, 0),
      amount: invoice.amountMinor / (settings.currency === 'jpy' ? 1 : 100),
      currency: String(invoice.currency || sub.currency).toUpperCase(),
      subtotalMinor: invoice.amountMinor,
      totalMinor: invoice.amountMinor,
      amountPaidMinor: invoice.amountMinor,
      taxMinor: [...taxByRate.values()].reduce((s, t) => s + t.taxMinor, 0),
      taxLines: [...taxByRate.values()],
      customerName: sub.name,
      customerEmail: invoice.customerEmail || sub.email,
      status: 'completed',
      paymentProvider: 'stripe',
      paymentStatus: 'paid',
      paymentRef: invoice.paymentRef || invoiceId,
      providerCheckoutId: invoiceId,
      subscriptionId: sub.id,
      fulfillment: { status: 'fulfilled', shipments: [] },
      events: [{ at: new Date().toISOString(), type: 'renewal', text: `Fornyelse av abonnement (${sub.orderNumber}).` }],
    });
    if (!created.ok) throw new Error(created.error);
    sub.renewals.push({ invoiceId, orderId: created.order.id, orderNumber: number, at: new Date().toISOString(), amountMinor: invoice.amountMinor });
    db.save('subscriptions', subs);
    const customer = upsertCustomer(created.order);
    emitOrder(created.order, customer, { subscriptionId: sub.id });
    bus.emit('subscription.renewed', { subscriptionId: sub.id, orderId: created.order.id, invoiceId });
    await sendDocument(created.order, 'renewal', { extra: { provider: 'stripe-invoice', providerId: invoiceId } });
    return { ok: true, orderId: created.order.id };
  }

  async function handleSubscriptionUpdated(subscriptionId) {
    const remote = await hub.call('GET', `/api/hub/shop/stripe/subscription/${encodeURIComponent(subscriptionId)}`);
    const subs = db.list('subscriptions');
    const sub = subs.find((s) => s.stripeSubscriptionId === subscriptionId);
    if (!sub) return { ok: false, message: 'Unknown subscription.' };
    const was = sub.status;
    Object.assign(sub, { status: remote.status, currentPeriodEnd: remote.currentPeriodEnd || sub.currentPeriodEnd, cancelAtPeriodEnd: Boolean(remote.cancelAtPeriodEnd) });
    db.save('subscriptions', subs);
    if (sub.status === 'canceled' && was !== 'canceled') bus.emit('subscription.cancelled', { subscriptionId: sub.id, atPeriodEnd: false, status: sub.status, by: 'provider' });
    return { ok: true, status: sub.status };
  }

  async function cancelSubscription(id, { atPeriodEnd = true, by = '' } = {}) {
    const subs = db.list('subscriptions');
    const sub = subs.find((s) => s.id === id);
    if (!sub) return { ok: false, status: 404, message: 'Fant ikke abonnementet.' };
    if (!sub.stripeSubscriptionId) return { ok: false, status: 409, message: 'Abonnementet mangler Stripe-kobling.' };
    const remote = await hub.call('POST', `/api/hub/shop/stripe/subscription/${encodeURIComponent(sub.stripeSubscriptionId)}/cancel`, { atPeriodEnd });
    Object.assign(sub, { status: remote.status, cancelAtPeriodEnd: Boolean(remote.cancelAtPeriodEnd), currentPeriodEnd: remote.currentPeriodEnd || sub.currentPeriodEnd, cancelledBy: by, cancelledAt: new Date().toISOString() });
    db.save('subscriptions', subs);
    bus.emit('subscription.cancelled', { subscriptionId: sub.id, atPeriodEnd: Boolean(atPeriodEnd), status: sub.status, by: by ? 'admin' : '' });
    return { ok: true, subscription: sub };
  }

  /** Owner reset after testing: deletes test orders and what they created, returns their stock, restarts the TEST- series. */
  function clearTestData() {
    const orders = store.getAllOrders().filter((o) => o.test);
    const ids = new Set(orders.map((o) => o.id));
    const back = [];
    for (const o of orders) {
      for (const l of o.lines) {
        if (l.booking || l.kind === 'giftcard') continue;
        const restocked = l.kind === 'physical' ? o.refunds.filter((r) => r.restocked).reduce((s, r) => s + (r.lines.find((x) => x.key === l.key)?.quantity || 0), 0) : 0;
        back.push({ productId: l.productId, variantId: l.variantId, quantity: l.quantity - restocked });
      }
    }
    stock.restock(back);
    const counts = { orders: store.deleteOrders([...ids]) };
    for (const name of ['bookings', 'downloads', 'subscriptions']) {
      const rows = db.list(name);
      const kept = rows.filter((r) => !r.test && !ids.has(r.orderId));
      counts[name] = rows.length - kept.length;
      db.save(name, kept);
    }
    const cards = giftcards.all();
    const keptCards = cards.filter((c) => !c.test && !ids.has(c.orderId));
    counts.giftcards = cards.length - keptCards.length;
    db.save('giftcards', keptCards);
    const remaining = new Map(store.getAllOrders().map((o) => [o.id, o]));
    const customers = db.list('customers');
    const keptCustomers = customers
      .map((c) => {
        if (!c.orderIds.some((id) => ids.has(id))) return c;
        const orderIds = c.orderIds.filter((id) => remaining.has(id));
        // Customers only come from orders, so one with no real order left was made by the test, notes included.
        return orderIds.length ? { ...c, orderIds, totalSpentMinor: orderIds.reduce((s, id) => s + remaining.get(id).totalMinor, 0) } : null;
      })
      .filter(Boolean);
    counts.customers = customers.length - keptCustomers.length;
    db.save('customers', keptCustomers);
    writeCheckouts(readCheckouts().filter((c) => !ids.has(c.orderId)));
    const counters = db.read('counters', {}) || {};
    delete counters.test;
    delete counters['test-credit'];
    db.write('counters', counters);
    return counts;
  }

  /** Next number of the owner's own order log: M-1, M-2, ... (gap-free, its own series). */
  function nextManualNumber() {
    return `M-${db.nextNumber('manual', 1)}`;
  }

  /** Next number of the historic orders import: H-1, H-2, ... (its own series; real order numbers are never used). */
  function nextImportNumber() {
    return `H-${db.nextNumber('import', 1)}`;
  }

  /**
   * Write what a promotion to production clears to {dataPath}/cms/private/test-archive-<time>.json: the test
   * orders with the bookings, gift cards, subscriptions, downloads, checkouts and customers they made, and the
   * leads and form submissions received before `at`. The file is read back before this returns, so nothing is
   * cleared unless the archive is whole. Returns { file, counts, leadIds, submissionIds }.
   */
  function archiveTestData({ at = '', by = '' } = {}) {
    const cutoff = Date.parse(at);
    const before = Number.isFinite(cutoff) ? cutoff : Date.now();
    const orders = store.getAllOrders().filter((o) => o.test);
    const ids = new Set(orders.map((o) => o.id));
    const madeByTest = (row) => row.test || ids.has(row.orderId);
    const receivedBefore = (row) => {
      const ms = Date.parse(row.createdAt || row.signupAt || '');
      return !Number.isFinite(ms) || ms < before;
    };
    const archive = {
      version: 1,
      archivedAt: new Date().toISOString(),
      promotion: { at: String(at || ''), by: String(by || '').slice(0, 120) },
      orders,
      bookings: db.list('bookings').filter(madeByTest),
      giftcards: db.list('giftcards').filter(madeByTest),
      subscriptions: db.list('subscriptions').filter(madeByTest),
      downloads: db.list('downloads').filter(madeByTest),
      checkouts: readCheckouts().filter((c) => ids.has(c.orderId)),
      customers: db.list('customers').filter((c) => (c.orderIds || []).some((id) => ids.has(id))),
      leads: store.getAllLeads().filter(receivedBefore),
      submissions: store.getAllSubmissions().filter(receivedBefore),
    };
    const counts = Object.fromEntries(Object.entries(archive).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.length]));
    const file = join(dataPath, 'cms', 'private', `test-archive-${archive.archivedAt.replace(/[:.]/g, '-')}.json`);
    writeJsonAtomic(file, archive, { mode: 0o600 });
    const written = JSON.parse(readFileSync(file, 'utf8'));
    if (!written || written.orders?.length !== orders.length) throw new Error('The test data archive could not be written.');
    return { file, counts, leadIds: archive.leads.map((l) => l.id), submissionIds: archive.submissions.map((s) => s.id) };
  }

  /**
   * The promotion hook: archive the test data (archiveTestData), then clear it with clearTestData() and delete the
   * archived staging leads and form submissions. Nothing is cleared when the archive fails (it throws first).
   * Returns { archive: { file, counts }, cleared }.
   */
  function archiveAndClearTestData(promotion = {}) {
    const archive = archiveTestData(promotion);
    return clearArchivedTestData(archive, promotion);
  }

  /** The second half of archiveAndClearTestData, for a caller that archived first (the settings applier). */
  function clearArchivedTestData(archive, promotion = {}) {
    const cleared = clearTestData();
    cleared.leads = archive.leadIds.filter((id) => store.deleteLead(id).ok).length;
    cleared.submissions = archive.submissionIds.filter((id) => store.deleteSubmission(id).ok).length;
    db.audit({ action: 'test-data-promotion', by: String(promotion.by || '').slice(0, 120), promotedAt: String(promotion.at || ''), archive: archive.file.split(/[\\/]/).pop(), ...cleared });
    return { archive: { file: archive.file, counts: archive.counts }, cleared };
  }

  return {
    setEmailState(state) {
      emailState = state;
    },
    setEmailHooks(hooks) {
      emailHooks = hooks || NO_EMAIL_HOOKS;
    },
    setAllowPreorder(fn) {
      allowPreorder = typeof fn === 'function' ? fn : () => true;
    },
    preorderAllowed,
    setPlansAllowed(fn) {
      allowPlans = typeof fn === 'function' ? fn : () => false;
    },
    plansAllowed,
    get emailHooks() {
      return emailHooks;
    },
    clearTestData,
    archiveTestData,
    archiveAndClearTestData,
    clearArchivedTestData,
    nextManualNumber,
    nextImportNumber,
    handleExpired,
    handleInvoicePaid,
    handleSubscriptionUpdated,
    cancelSubscription,
    db,
    stock,
    bookings,
    giftcards,
    hub,
    adminSecret,
    getSiteName,
    notifyOwner,
    events: bus,
    rememberOrigin,
    origin,
    readCheckouts,
    writeCheckouts,
    getCheckout,
    addCheckout,
    patchCheckout,
    priceFor,
    readyProviders,
    adminPayload,
    addEvent,
    sendDocument,
    nextOrderNumber,
    upsertCustomer,
    customers,
    finalize,
    store,
    dataPath,
  };
}
