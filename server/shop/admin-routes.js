/**
 * Shop admin API. adminAuth = staff (employee rank and up); ownerAuth = admin rank only,
 * used for anything that moves money or changes prices/tax rules.
 */
import express from 'express';
import multer from 'multer';
import { randomBytes } from 'crypto';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'fs';
import { extname, join } from 'path';
import { newId } from './db.js';
import { normalizeDiscount } from './discounts.js';
import { balanceOf, publicGiftcard } from './giftcards.js';
import { exportProducts, importProducts } from './csv.js';
import { ordersCsv, parseRange, salesReport, vatReport } from './reports.js';
import { toMinor } from './money.js';
import { vatIncludesManual } from './settings.js';
import { productVariants, variantStockQty } from './product.js';
import { emitStockChanges } from './stock.js';
import { renderOrderSheets, PRINT_KINDS } from './order-print.js';
import { isSignInFileName } from '../secret.js';
import { isReadOnlyOrder, listUnifiedOrders, toUnifiedOrder, unifiedOrders } from '../orders.js';
import { importOrders, parseImportInput } from '../orders-import.js';
import { SHOP_MODE_VALUES } from '../shop-mode.js';
import { adminReview, moderateReview } from '../reviews.js';

/** What the bulk order endpoint does. */
const BULK_ACTIONS = Object.freeze(['ship', 'label', 'cancel', 'print', 'export']);
/** Most orders one bulk or print call takes, and how many run at once. */
const BULK_MAX = 200;
const BULK_PARALLEL = 5;

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function send(res, err) {
  res.status(err.status || 500).json({ message: err.message || 'Noe gikk galt.' });
}

const PRIVATE_EXT = new Set(['.pdf', '.zip', '.epub', '.mp3', '.wav', '.mp4', '.m4a', '.png', '.jpg', '.jpeg', '.txt', '.csv', '.docx', '.xlsx', '.pptx', '.psd', '.ai', '.svg', '.mobi']);

/**
 * Shop admin API under /shop/*. Money-moving and settings routes need the owner.
 * `onSettingsSaved(before, after, patch, req)` is told after each shop settings save; `settingsLock(fn)`
 * runs the save and that call together (the settings spec lock, so no spec lands in between).
 */
export function mountShopAdmin(router, shop, ops, { adminAuth, ownerAuth, privateDir, onSettingsSaved = null, settingsLock = (fn) => fn(), shopMode = null, onModeSaved = null, modeCap = null, productGate = null }) {
  const { store, db, giftcards } = shop;
  const bus = shop.events || { emit: () => null };
  const actor = (req) => req.actor?.username || req.actor?.name || 'admin';
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        if (!existsSync(privateDir)) mkdirSync(privateDir, { recursive: true });
        cb(null, privateDir);
      },
      filename: (_req, file, cb) => cb(null, `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}${extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: 200 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => cb(null, PRIVATE_EXT.has(extname(file.originalname).toLowerCase())),
  });

  router.get('/shop/admin/overview', adminAuth, (_req, res) => {
    const orders = store.getAllOrders();
    const settings = db.getSettings();
    const lowStock = [];
    for (const p of store.getAllProducts()) {
      for (const v of productVariants(p)) {
        const qty = variantStockQty(p, v);
        const threshold = typeof p.lowStockAt === 'number' ? p.lowStockAt : settings.checkout.lowStockAt;
        if (typeof qty === 'number' && qty <= threshold) lowStock.push({ productId: p.id, variantId: v.id, name: p.name, variantLabel: Object.values(v.optionValues).join(' / '), qty });
      }
    }
    const now = Date.now();
    res.json({
      toFulfil: orders.filter((o) => o.number && ['paid', 'partially_refunded'].includes(o.paymentStatus) && o.fulfillment.status !== 'fulfilled' && o.status !== 'cancelled').length,
      lowStock,
      upcomingBookings: db.list('bookings').filter((b) => b.status !== 'cancelled' && Date.parse(b.start) > now && Date.parse(b.start) < now + 7 * 86_400_000).length,
      pendingReviews: db.list('reviews').filter((r) => r.status === 'pending').length,
      activeSubscriptions: db.list('subscriptions').filter((s) => ['active', 'trialing'].includes(s.status)).length,
      abandoned: shop.readCheckouts().filter((c) => c.status === 'expired').length,
    });
  });

  router.get('/shop/admin/settings', adminAuth, (_req, res) => res.json(db.getSettings()));
  router.put('/shop/admin/settings', ownerAuth, (req, res) => {
    const saved = settingsLock(() => {
      const before = db.getSettings();
      const after = db.saveSettings(req.body || {});
      try {
        onSettingsSaved?.(before, after, req.body || {}, req);
      } catch (err) {
        console.warn(`[cms] Shop settings save hook failed: ${err?.message || err}`);
      }
      return after;
    });
    db.audit({ action: 'settings', by: actor(req), sections: Object.keys(req.body || {}) });
    res.json(saved);
  });

  router.get('/shop/admin/discounts', adminAuth, (_req, res) => res.json(db.list('discounts')));
  router.post('/shop/admin/discounts', ownerAuth, (req, res) => {
    const d = normalizeDiscount({ ...req.body, id: newId('dc_'), usedCount: 0, usedBy: {}, createdAt: new Date().toISOString() });
    if (d.method === 'code' && !d.code) return res.status(400).json({ message: 'Rabattkoden mangler.' });
    if (d.method === 'code' && db.list('discounts').some((x) => x.code === d.code)) return res.status(409).json({ message: 'Koden finnes allerede.' });
    res.status(201).json(db.upsert('discounts', d));
  });
  router.put('/shop/admin/discounts/:id', ownerAuth, (req, res) => {
    const current = db.find('discounts', (x) => x.id === req.params.id);
    if (!current) return res.status(404).json({ message: 'Fant ikke rabatten.' });
    const next = normalizeDiscount({ ...current, ...req.body, id: current.id, usedCount: current.usedCount, usedBy: current.usedBy, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
    if (next.method === 'code' && db.list('discounts').some((x) => x.id !== next.id && x.code === next.code)) return res.status(409).json({ message: 'Koden finnes allerede.' });
    res.json(db.upsert('discounts', next));
  });
  router.delete('/shop/admin/discounts/:id', ownerAuth, (req, res) => {
    res.status(db.remove('discounts', req.params.id) ? 200 : 404).json({ ok: true });
  });

  router.get('/shop/admin/giftcards', adminAuth, (_req, res) => res.json(giftcards.all().map(publicGiftcard).reverse()));
  router.post('/shop/admin/giftcards', ownerAuth, (req, res) => {
    const settings = db.getSettings();
    const amountMinor = toMinor(req.body?.amount, settings.currency);
    if (!(amountMinor > 0)) return res.status(400).json({ message: 'Beløpet må være større enn 0.' });
    const card = giftcards.issue({ amountMinor, currency: settings.currency, validityMonths: settings.giftcards.validityMonths, recipientName: clean(req.body?.recipientName, 80), recipientEmail: clean(req.body?.recipientEmail, 160), message: clean(req.body?.message, 300), by: `manuelt: ${actor(req)}`, test: settings.orders.testMode });
    db.audit({ action: 'giftcard-issue', by: actor(req), id: card.id, amountMinor });
    res.status(201).json(publicGiftcard(card));
  });
  router.put('/shop/admin/giftcards/:id', ownerAuth, (req, res) => {
    const settings = db.getSettings();
    const patch = { ...req.body };
    if (req.body?.adjust !== undefined) patch.adjustMinor = toMinor(req.body.adjust, settings.currency);
    const card = giftcards.update(req.params.id, patch);
    if (!card) return res.status(404).json({ message: 'Fant ikke gavekortet.' });
    if (balanceOf(card) < 0) {
      giftcards.update(card.id, { adjustMinor: -balanceOf(card), reason: 'korrigert til 0' });
    }
    db.audit({ action: 'giftcard-update', by: actor(req), id: card.id, patch: { active: req.body?.active, adjust: req.body?.adjust } });
    res.json(publicGiftcard(giftcards.all().find((c) => c.id === card.id)));
  });
  router.post('/shop/admin/giftcards/:id/resend', ownerAuth, async (req, res) => {
    try {
      const card = giftcards.all().find((c) => c.id === req.params.id);
      if (!card) return res.status(404).json({ message: 'Fant ikke gavekortet.' });
      const to = clean(card.recipientEmail, 160);
      if (!to) return res.status(400).json({ message: 'Gavekortet har ingen e-postadresse.' });
      const stored = card.orderId ? store.getOrderById(card.orderId) : null;
      const order = stored || {
        id: '',
        number: card.orderNumber || card.id,
        purchasedAt: card.createdAt,
        currency: card.currency,
        customerName: card.recipientName || '',
        customerEmail: to,
        customerPhone: '',
        lines: [],
        discounts: [],
        taxLines: [],
        subtotalMinor: card.initialMinor,
        totalMinor: card.initialMinor,
        giftcardPayments: [],
        amountPaidMinor: card.initialMinor,
        paymentProvider: 'manual',
        providerCheckoutId: '',
      };
      const entry = await shop.sendDocument(order, 'giftcard', {
        extra: { giftcard: { code: card.code, amountMinor: card.initialMinor, expiresAt: card.expiresAt, recipientName: card.recipientName, message: card.message } },
        to,
        resend: true,
      });
      db.audit({ action: 'giftcard-resend', by: actor(req), id: card.id, ok: Boolean(entry?.ok) && !entry?.error });
      if (!entry?.ok || entry.error) return res.status(502).json({ message: entry?.error || 'E-posten ble ikke sendt.' });
      res.json({ ok: true });
    } catch (err) {
      send(res, err);
    }
  });

  // Customers (server/shop/customers.js). The list stays an array; ?filter= buyers | repeat | lapsed90 |
  // tag:<tag> | spent-gt:<kr>, ?q= and ?page=&pageSize= narrow it, and X-Total-Count gives the full count.
  router.get('/shop/admin/customers', adminAuth, (req, res) => {
    const paged = req.query.page !== undefined || req.query.pageSize !== undefined;
    const result = shop.customers.list({ filter: clean(req.query.filter, 80) || 'all', q: clean(req.query.q, 80), ...(paged ? { page: Number(req.query.page) || 1, pageSize: Number(req.query.pageSize) || 50 } : { all: true }) });
    if (!result) return res.status(400).json({ message: 'Ukjent filter.', code: 'bad_filter' });
    res.set('X-Total-Count', String(result.total));
    res.json(result.items);
  });
  // The owner's export of the customer list: UTF-8 with BOM, ?sep=semicolon for Excel with Norwegian settings.
  router.get('/shop/admin/customers/export.csv', ownerAuth, (req, res) => {
    const result = shop.customers.list({ filter: clean(req.query.filter, 80) || 'all', q: clean(req.query.q, 80), all: true });
    if (!result) return res.status(400).json({ message: 'Ukjent filter.', code: 'bad_filter' });
    const sep = clean(req.query.sep, 20) === 'semicolon' ? ';' : ',';
    const cell = (value) => {
      // A leading =, +, - or @ would run as a formula in a spreadsheet: it is quoted with a leading apostrophe.
      const raw = String(value ?? '');
      const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return /["\r\n;,']/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const header = ['E-post', 'Navn', 'Telefon', 'Antall ordre', 'Totalt (kr)', 'Første ordre', 'Siste ordre', 'Tagger', 'Notat', 'Markedsføring', 'Samtykke kilde', 'Samtykke tekst vist', 'Samtykke tidspunkt', 'Samtykke dobbel bekreftelse'];
    // The four evidence columns are empty for a customer who never consented. Double opt-in reads from the e-mail state: confirmed, sent or not sent (pending); 'ikke krevd' only when double opt-in is not required.
    const optIn = (c) => {
      const d = c.emailState?.doubleOptIn;
      if (!c.consent?.marketing) return '';
      return d?.confirmedAt ? 'bekreftet' : d?.sentAt ? 'sendt' : d?.required === false ? 'ikke krevd' : 'ikke sendt';
    };
    const lines = result.items.map((c) => [c.email, c.name, c.phone, c.orderCount, (c.totalSpentMinor / 100).toFixed(2), c.firstOrderAt, c.lastOrderAt, c.tags.join(' '), c.note, c.consent?.marketing?.status || '', c.consent?.marketing?.source || '', c.consent?.marketing?.text || '', c.consent?.marketing?.at || '', optIn(c)].map(cell).join(sep));
    db.audit({ action: 'customers-export', by: actor(req), count: result.items.length });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="kunder.csv"', 'Cache-Control': 'no-store' });
    res.send(`\uFEFF${[header.map(cell).join(sep), ...lines].join('\r\n')}\r\n`);
  });
  router.get('/shop/admin/customers/:id', adminAuth, (req, res) => {
    const c = shop.customers.getById(req.params.id);
    if (!c) return res.status(404).json({ message: 'Fant ikke kunden.' });
    const same = (value) => String(value || '').toLowerCase() === c.email;
    const orders = store.getAllOrders().filter((o) => same(o.customerEmail));
    res.json({ ...c, orders, bookings: db.list('bookings').filter((b) => same(b.customerEmail)), subscriptions: db.list('subscriptions').filter((s) => same(s.email)) });
  });
  router.put('/shop/admin/customers/:id', adminAuth, (req, res) => {
    let c;
    try {
      c = shop.customers.update(req.params.id, { note: req.body?.note, tags: Array.isArray(req.body?.tags) ? req.body.tags : undefined });
    } catch (error) {
      if (error?.code !== 'busy') throw error;
      res.set('Retry-After', '2');
      return res.status(503).json({ message: 'Kundelisten er opptatt. Prøv igjen om litt.', code: 'busy' });
    }
    if (!c) return res.status(404).json({ message: 'Fant ikke kunden.' });
    res.json(c);
  });

  router.get('/shop/admin/bookings', adminAuth, (req, res) => {
    const from = Date.parse(req.query.from) || Date.now() - 86_400_000;
    const to = Date.parse(req.query.to) || from + 60 * 86_400_000;
    res.json(db.list('bookings').filter((b) => Date.parse(b.start) >= from && Date.parse(b.start) <= to).sort((a, b) => a.start.localeCompare(b.start)));
  });
  router.post('/shop/admin/bookings', adminAuth, (req, res) => {
    const product = store.getProductById(clean(req.body?.productId, 80));
    if (!product || product.kind !== 'booking') return res.status(400).json({ message: 'Velg en tjeneste som kan bookes.' });
    const start = Date.parse(req.body?.start);
    if (!Number.isFinite(start)) return res.status(400).json({ message: 'Ugyldig tidspunkt.' });
    const booking = { start: new Date(start).toISOString(), end: new Date(start + product.booking.durationMinutes * 60_000).toISOString(), staffId: clean(req.body?.staffId, 60) };
    if (!req.body?.force) {
      const problem = shop.bookings.check(product, booking, Math.max(1, Number(req.body?.quantity) || 1), { anyTime: true });
      if (problem) return res.status(409).json({ message: problem });
    }
    const settings = db.getSettings();
    const staff = settings.bookings.staff.find((s) => s.id === booking.staffId);
    const row = { id: newId('bk_'), ref: '', orderId: '', orderNumber: '', productId: product.id, productName: product.name, staffId: booking.staffId, staffName: staff?.name || '', start: booking.start, end: booking.end, quantity: Math.max(1, Number(req.body?.quantity) || 1), status: 'confirmed', paid: Boolean(req.body?.paid), amountMinor: 0, customerName: clean(req.body?.customerName, 120), customerEmail: clean(req.body?.customerEmail, 160).toLowerCase(), customerPhone: clean(req.body?.customerPhone, 40), note: clean(req.body?.note, 500), source: 'admin', test: settings.orders.testMode, createdAt: new Date().toISOString() };
    const saved = db.upsert('bookings', row);
    bus.emit('booking.created', { bookingId: saved.id, productId: saved.productId, start: saved.start, end: saved.end, orderId: '', status: saved.status, source: 'admin' });
    res.status(201).json(saved);
  });
  router.put('/shop/admin/bookings/:id', adminAuth, (req, res) => {
    const rows = db.list('bookings');
    const row = rows.find((b) => b.id === req.params.id);
    if (!row) return res.status(404).json({ message: 'Fant ikke timen.' });
    const body = req.body || {};
    const wasCancelled = row.status === 'cancelled';
    if (['confirmed', 'pending', 'cancelled', 'completed', 'no_show'].includes(body.status)) row.status = body.status;
    if (body.start && Number.isFinite(Date.parse(body.start))) {
      const product = store.getProductById(row.productId);
      const start = Date.parse(body.start);
      const booking = { start: new Date(start).toISOString(), end: new Date(start + (product?.booking.durationMinutes || 60) * 60_000).toISOString(), staffId: clean(body.staffId ?? row.staffId, 60) };
      if (product && !body.force) {
        db.save('bookings', rows.filter((b) => b.id !== row.id));
        const problem = shop.bookings.check(product, booking, row.quantity, { anyTime: true });
        db.save('bookings', rows);
        if (problem) return res.status(409).json({ message: problem });
      }
      Object.assign(row, booking);
    }
    if (body.note !== undefined) row.note = clean(body.note, 500);
    if (typeof body.paid === 'boolean') row.paid = body.paid;
    db.save('bookings', rows);
    if (row.status === 'cancelled' && !wasCancelled) bus.emit('booking.cancelled', { bookingId: row.id, productId: row.productId, start: row.start, end: row.end, orderId: row.orderId || '', reason: 'admin' });
    res.json(row);
  });

  router.get('/shop/admin/subscriptions', adminAuth, (_req, res) => res.json(db.list('subscriptions').reverse()));
  router.post('/shop/admin/subscriptions/:id/cancel', ownerAuth, async (req, res) => {
    try {
      const result = await shop.cancelSubscription(req.params.id, { atPeriodEnd: req.body?.atPeriodEnd !== false, by: actor(req) });
      if (!result.ok) return res.status(result.status || 400).json({ message: result.message });
      res.json(result.subscription);
    } catch (err) {
      send(res, err);
    }
  });

  router.get('/shop/admin/reviews', adminAuth, (_req, res) => res.json(db.list('reviews').reverse().map(adminReview)));
  router.put('/shop/admin/reviews/:id', adminAuth, (req, res) => {
    const row = db.find('reviews', (r) => r.id === req.params.id);
    if (!row) return res.status(404).json({ message: 'Fant ikke omtalen.' });
    const result = moderateReview(row, req.body || {});
    if (!result.ok) return res.status(result.status || 400).json({ message: result.message });
    res.json(db.upsert('reviews', result.review));
  });
  router.delete('/shop/admin/reviews/:id', adminAuth, (req, res) => res.status(db.remove('reviews', req.params.id) ? 200 : 404).json({ ok: true }));

  router.get('/shop/admin/checkouts', adminAuth, (req, res) => {
    const status = clean(req.query.status, 20);
    res.json(shop.readCheckouts().filter((c) => !status || c.status === status).slice(-200).reverse().map((c) => ({ ref: c.ref, status: c.status, provider: c.provider, email: c.email, consent: c.consent, amountMinor: c.amountMinor, currency: c.currency, items: (c.priced?.lines || []).map((l) => `${l.quantity} × ${l.name}`), createdAt: c.createdAt, reminderSentAt: c.reminderSentAt || '', orderId: c.orderId || '' })));
  });

  // Reports read web, manual and imported orders in the one shop shape (orders.js toUnifiedOrder), so /orders/stats and the reports agree.
  const realOrders = () => unifiedOrders(store.getAllOrders().filter((o) => !o.test), { settings: db.getSettings() });
  router.get('/shop/admin/reports', adminAuth, (req, res) => res.json(salesReport(realOrders(), parseRange(req.query))));
  router.get('/shop/admin/reports/vat', adminAuth, (req, res) => res.json(vatReport(realOrders(), parseRange(req.query), { includeManual: vatIncludesManual(db.getSettings()) })));
  router.get('/shop/admin/reports/orders.csv', adminAuth, (req, res) => {
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="ordrer.csv"').send(ordersCsv(realOrders(), parseRange(req.query)));
  });
  router.post('/shop/admin/test-data/clear', ownerAuth, (req, res) => {
    const counts = shop.clearTestData();
    db.audit({ action: 'test-data-clear', by: actor(req), ...counts });
    res.json(counts);
  });

  router.get('/shop/admin/products/export.csv', adminAuth, (_req, res) => {
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="produkter.csv"').send(exportProducts(store.getAllProducts(), store.getAllCategories()));
  });
  router.post('/shop/admin/products/import', ownerAuth, express.text({ type: ['text/csv', 'text/plain'], limit: '5mb' }), (req, res) => {
    const text = typeof req.body === 'string' ? req.body : String(req.body?.csv || '');
    const dryRun = req.query.dryRun === '1' || req.body?.dryRun === true;
    const parsed = importProducts(text);
    if (!parsed.format) return res.status(400).json(parsed);
    const existing = store.getAllProducts();
    const categories = store.getAllCategories();
    let created = 0;
    let updated = 0;
    const newCategories = new Set();
    for (const row of parsed.products) {
      const match = existing.find((p) => (row.sku && p.sku === row.sku) || (row.importId && p.id === row.importId));
      if (row.category && !categories.some((c) => c.name.toLowerCase() === row.category.toLowerCase())) newCategories.add(row.category);
      if (match) updated += 1;
      else created += 1;
    }
    if (dryRun) return res.json({ format: parsed.format, created, updated, newCategories: [...newCategories], errors: parsed.errors });
    for (const name of newCategories) store.createCategory({ name });
    const cats = store.getAllCategories();
    for (const row of parsed.products) {
      const { importId, category, ...input } = row;
      input.categoryId = category ? cats.find((c) => c.name.toLowerCase() === category.toLowerCase())?.id || '' : '';
      const match = store.getAllProducts().find((p) => (row.sku && p.sku === row.sku) || (importId && p.id === importId));
      const result = match ? store.updateProduct(match.id, input) : store.createProduct(input);
      // A regulated product that the sign-off does not cover is never left public by an import: it goes to draft in the same step.
      if (result?.ok && productGate && result.product?.status === 'active' && !productGate(result.product).ok) {
        const held = store.updateProduct(result.product.id, { status: 'draft' });
        if (held?.ok) result.product = held.product;
      }
      if (result?.ok) emitStockChanges(bus, match || null, result.product, db.getSettings().checkout.lowStockAt);
    }
    db.audit({ action: 'csv-import', by: actor(req), format: parsed.format, created, updated });
    res.json({ format: parsed.format, created, updated, newCategories: [...newCategories], errors: parsed.errors });
  });

  router.get('/shop/admin/files', adminAuth, (_req, res) => {
    if (!existsSync(privateDir)) return res.json([]);
    // Plain files only: the secrets/ folder next to them is not a shop file, and neither is a sign-in file name.
    const files = readdirSync(privateDir, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.') && !isSignInFileName(e.name));
    res.json(files.map((e) => ({ file: e.name, size: statSync(join(privateDir, e.name)).size })));
  });
  router.post('/shop/admin/files', ownerAuth, upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ message: 'Filtypen er ikke tillatt.' });
    res.status(201).json({ id: newId('f_'), file: req.file.filename, name: req.file.originalname, size: req.file.size });
  });
  router.delete('/shop/admin/files/:file', ownerAuth, (req, res) => {
    const name = clean(req.params.file, 200).replace(/[\\/]/g, '');
    const path = join(privateDir, name);
    if (!name || !existsSync(path) || !statSync(path).isFile()) return res.status(404).json({ message: 'Fant ikke filen.' });
    unlinkSync(path);
    res.json({ ok: true });
  });

  router.get('/orders/:id', adminAuth, (req, res) => {
    const order = store.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Fant ikke ordren.' });
    res.json(toUnifiedOrder(order, { settings: db.getSettings() }));
  });
  router.post('/orders/:id/ship', adminAuth, async (req, res) => {
    try {
      res.json(await ops.ship(req.params.id, { ...req.body, by: actor(req) }));
    } catch (err) {
      send(res, err);
    }
  });
  router.post('/orders/:id/refund', ownerAuth, async (req, res) => {
    try {
      const body = req.body || {};
      const settings = db.getSettings();
      const amountMinor = body.amount !== undefined && body.amount !== '' ? toMinor(body.amount, settings.currency) : body.amountMinor;
      res.json(await ops.refund(req.params.id, { lines: body.lines || [], shipping: body.shipping, amountMinor, restock: body.restock !== false, reason: body.reason, by: actor(req) }));
    } catch (err) {
      send(res, err);
    }
  });
  router.post('/orders/:id/resend', adminAuth, async (req, res) => {
    try {
      res.json(await ops.resend(req.params.id, clean(req.body?.kind, 30) || 'order'));
    } catch (err) {
      send(res, err);
    }
  });
  router.post('/orders/:id/note', adminAuth, (req, res) => {
    const target = store.getOrderById(req.params.id);
    if (target && isReadOnlyOrder(target)) return res.status(409).json({ message: 'Ordren er importert fra tidligere salg og kan ikke endres.' });
    const order = shop.addEvent(req.params.id, 'note', clean(req.body?.text, 500), actor(req));
    if (!order) return res.status(404).json({ message: 'Fant ikke ordren.' });
    res.json(order);
  });
  router.post('/orders/:id/cancel', adminAuth, (req, res) => {
    try {
      res.json(ops.cancelOrder(req.params.id, { by: actor(req) }));
    } catch (err) {
      send(res, err);
    }
  });

  // ---- Unified order list, bulk actions, print sheets and the historic import.
  const unifiedAll = () => unifiedOrders(store.getAllOrders(), { settings: db.getSettings() });

  router.get('/shop/admin/orders', adminAuth, (req, res) => {
    res.json(listUnifiedOrders(unifiedAll(), req.query || {}));
  });

  /** Ids from a body list or a comma separated query value, without repeats. */
  const idList = (value) => [...new Set((Array.isArray(value) ? value : String(value || '').split(',')).map((id) => clean(id, 80)).filter(Boolean))];

  router.post('/shop/admin/orders/bulk', adminAuth, async (req, res) => {
    const body = req.body || {};
    const action = clean(body.action, 20);
    if (!BULK_ACTIONS.includes(action)) return res.status(400).json({ message: `Ukjent handling. Bruk ${BULK_ACTIONS.join(', ')}.` });
    const ids = idList(body.ids);
    if (!ids.length) return res.status(400).json({ message: 'Velg minst én ordre.' });
    if (ids.length > BULK_MAX) return res.status(400).json({ message: `Velg høyst ${BULK_MAX} ordrer om gangen.` });
    const by = actor(req);
    const carrier = clean(body.carrier, 60);
    const notify = body.notify === undefined ? true : body.notify === true || body.notify === 'true' || body.notify === '1';
    const unified = new Map(unifiedAll().map((o) => [o.id, o]));
    const one = async (id) => {
      try {
        const order = store.getOrderById(id);
        if (!order) return { id, ok: false, status: 404, error: 'Fant ikke ordren.' };
        if (action === 'ship') {
          if (order.fulfillment.status === 'fulfilled' && order.status === 'shipped') return { id, ok: false, status: 409, error: 'Ordren er allerede sendt.' };
          const shipped = await ops.ship(id, { carrier, notify, by });
          return { id, ok: true, number: shipped.number, fulfillment: shipped.fulfillment.status };
        }
        if (action === 'cancel') {
          const cancelled = ops.cancelOrder(id, { by });
          return { id, ok: true, number: cancelled.number, status: cancelled.status };
        }
        if (action === 'label') {
          if (isReadOnlyOrder(order)) return { id, ok: false, status: 409, error: 'Ordren er importert fra tidligere salg og kan ikke endres.' };
          const labelled = shop.addEvent(id, 'label', `Fraktetikett skrevet ut${carrier ? ` (${carrier})` : ''}.`, by);
          return { id, ok: Boolean(labelled), number: order.number };
        }
        // print and export read the order; the sheet or file comes with the answer.
        return { id, ok: true, number: unified.get(id)?.number || order.number };
      } catch (err) {
        return { id, ok: false, status: err.status || 500, error: err.message || 'Noe gikk galt.' };
      }
    };
    const results = [];
    for (let i = 0; i < ids.length; i += BULK_PARALLEL) results.push(...(await Promise.all(ids.slice(i, i + BULK_PARALLEL).map(one))));
    const answer = { action, results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
    const found = ids.filter((id) => results.find((r) => r.id === id)?.ok).map((id) => unified.get(id)).filter(Boolean);
    if (action === 'print') {
      const kind = PRINT_KINDS.includes(clean(body.kind, 20)) ? clean(body.kind, 20) : 'packing';
      answer.printUrl = `${req.baseUrl}/shop/admin/orders/print?kind=${kind}&ids=${found.map((o) => encodeURIComponent(o.id)).join(',')}`;
    }
    if (action === 'export') answer.csv = ordersCsv(found, { from: 0, to: Number.MAX_SAFE_INTEGER });
    db.audit({ action: `orders-bulk-${action}`, by, requested: ids.length, succeeded: answer.succeeded, failed: answer.failed });
    res.json(answer);
  });

  router.get('/shop/admin/orders/print', adminAuth, (req, res) => {
    const kind = clean(req.query.kind, 20) || 'packing';
    if (!PRINT_KINDS.includes(kind)) return res.status(400).json({ message: `Ukjent type. Bruk ${PRINT_KINDS.join(' eller ')}.` });
    const ids = idList(req.query.ids);
    if (!ids.length || ids.length > BULK_MAX) return res.status(400).json({ message: `Velg mellom 1 og ${BULK_MAX} ordrer.` });
    const all = new Map(unifiedAll().map((o) => [o.id, o]));
    const orders = ids.map((id) => all.get(id)).filter(Boolean);
    if (!orders.length) return res.status(404).json({ message: 'Fant ikke ordrene.' });
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
    res.type('html').send(renderOrderSheets(orders, kind));
  });

  // Historic orders: read-only, never in the VAT report, customers without consent (orders-import.js).
  router.post('/shop/admin/orders/import', ownerAuth, express.text({ type: ['text/csv', 'text/plain'], limit: '5mb' }), express.json({ limit: '5mb' }), (req, res) => {
    const parsed = parseImportInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const dryRun = req.query.dryRun === '1' || req.body?.dryRun === true;
    const result = importOrders(shop, parsed.rows, { dryRun });
    if (!dryRun) db.audit({ action: 'orders-import', by: actor(req), imported: result.imported, duplicates: result.duplicates, invalid: result.invalid.length, totalMinor: result.totalMinor });
    res.json(result);
  });

  // The shop mode (shop-mode.js). The owner's change is stamped, so a later settings spec reports a conflict instead of overwriting it.
  // `allowed` are the modes the plan offers the owner on the settings page: with checkout all three, without it only the display catalog (the page offers them; a saved value is never refused here).
  const allowedModes = () => {
    const cap = typeof modeCap === 'function' ? modeCap() : 'sell';
    return cap === 'sell' ? ['sell', 'closed', 'display'] : cap === 'display' ? ['display'] : [];
  };
  router.get('/shop/admin/mode', adminAuth, (_req, res) => {
    if (!shopMode) return res.json({ mode: 'sell', source: 'default', modes: SHOP_MODE_VALUES, allowed: allowedModes() });
    const resolved = shopMode.resolve();
    res.json({ ...resolved, canSell: resolved.mode === 'sell', modes: SHOP_MODE_VALUES, allowed: allowedModes() });
  });
  router.put('/shop/admin/mode', ownerAuth, (req, res) => {
    if (!shopMode) return res.status(404).json({ message: 'Fant ikke.' });
    const mode = clean(req.body?.mode, 20);
    if (!SHOP_MODE_VALUES.includes(mode)) return res.status(400).json({ message: `Ukjent modus. Bruk ${SHOP_MODE_VALUES.join(', ')}.` });
    settingsLock(() => {
      shopMode.write(mode, { source: 'admin', by: actor(req) });
      onModeSaved?.();
    });
    db.audit({ action: 'shop-mode', by: actor(req), mode });
    res.json({ ...shopMode.resolve(), canSell: mode === 'sell', modes: SHOP_MODE_VALUES, allowed: allowedModes() });
  });
  router.get('/shop/admin/audit', ownerAuth, (_req, res) => res.json(db.list('audit').slice(-200).reverse()));
}

/** Connecting/disconnecting where money is paid out is owner-only. */
export function mountPayments(router, shop, { adminAuth, ownerAuth, siteOrigin }) {
  const { hub, store } = shop;
  const fail = (res, err) => res.status(err.status || 502).json({ message: err.message, code: err.code || '' });

  router.get('/payments', adminAuth, async (_req, res) => res.json(await shop.adminPayload(true)));

  router.put('/payments', ownerAuth, async (req, res) => {
    const body = req.body || {};
    const patch = {};
    if (body.stripe && typeof body.stripe.enabled === 'boolean') patch.stripe = { enabled: body.stripe.enabled };
    if (body.paypal && typeof body.paypal.enabled === 'boolean') patch.paypal = { enabled: body.paypal.enabled };
    store.writePayments(patch);
    res.json(await shop.adminPayload(false));
  });

  router.post('/payments/stripe/connect', ownerAuth, async (req, res) => {
    try {
      const data = await hub.call('POST', '/api/hub/shop/stripe/connect', { returnUrl: `${siteOrigin(req)}/admin?payments=stripe` });
      hub.resetStatus();
      res.json({ url: data.url });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/payments/paypal/connect', ownerAuth, async (req, res) => {
    try {
      const data = await hub.call('POST', '/api/hub/shop/paypal/connect', { returnUrl: `${siteOrigin(req)}/admin?payments=paypal`, email: clean(req.body?.email, 160) });
      hub.resetStatus();
      res.json(data);
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/payments/disconnect', ownerAuth, async (req, res) => {
    try {
      await hub.call('POST', '/api/hub/shop/disconnect', { provider: clean(req.body?.provider, 20) });
      hub.resetStatus();
      res.json(await shop.adminPayload(true));
    } catch (err) {
      fail(res, err);
    }
  });
}
