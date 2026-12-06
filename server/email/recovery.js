/**
 * Cart recovery: one open intent per address, abandonment on each tick, and the 1-3 step
 * mail (server/email/jobs.js sends it). With the email engine off nothing here runs, except
 * the recover link, which keeps working for mail already sent.
 *
 * Intents live in cms/email/intents.json (kind cart-recovery). A tick writes them under the
 * lease; a capture (the shop hooks, an event) takes the same short write lock without a lease.
 */
import { createHash, createHmac, randomBytes } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { emailDataDir } from './hub.js';
import { OPEN_STATUSES, emailIntentsPath, readIntents } from './jobs.js';
import { StaleLeaseError } from './lease.js';
import { consentTexts } from './consent-block.js';
import { escapeHtml, renderEmail } from './render.js';
import { normalizeCustomerEmail } from '../shop/customers.js';
import { newId } from '../shop/db.js';
import { normalizeCode, normalizeDiscount } from '../shop/discounts.js';
import { formatMoney, toMinor } from '../shop/money.js';
import { isBuyable } from '../shop/product.js';
import { resolveRoutes } from '../routes-map.js';
import { emptyCart } from '../shop/cart.js';

export const RECOVERY_DEFAULTS = Object.freeze({
    lateSkipHours: 24,
    finalStepGraceDays: 7,
    cooldownHours: 24,
    maxSequencesPer30d: 3,
    attributionDays: 7,
    unconsentedKeepDays: 30,
    staleCheckoutMinutes: 10,
    reserveAbandonMinutes: 30,
    failedAbandonMinutes: 30,
    maxIntents: 5000,
    recoverTtlDays: 30,
});

const KIND = 'cart-recovery';
const DAY_MS = 24 * 60 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** True when `steps` is 1 to 3 steps with strictly increasing delays from 30 minutes to 30 days. */
export function recoveryStepsValid(steps) {
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 3)
        return false;
    let previous = 0;
    for (const step of steps) {
        const delay = step?.delayMinutes;
        if (!Number.isInteger(delay) || delay < 30 || delay > 43200 || delay <= previous)
            return false;
        previous = delay;
    }
    return true;
}

/** `o***@example.com`, or '' when there is no address. */
export function maskEmail(email) {
    const address = String(email || '').trim().toLowerCase();
    const at = address.indexOf('@');
    if (at < 1)
        return '';
    return `${address[0]}***${address.slice(at)}`;
}

function iso(ms) {
    return new Date(ms).toISOString();
}

function clean(value, max = 120) {
    return String(value ?? '').trim().slice(0, max);
}

/**
 * Cart recovery for one site.
 * deps: dataPath, clock, engine, emailState, shop, store, events, getSeed, log.
 */
export function createRecovery({ dataPath, clock = () => Date.now(), engine, emailState, shop, store, events, getSeed = () => null, log = console } = {}) {
    const warn = (error) => log.warn?.(`[cms] Cart recovery: ${error?.message || error}`);
    const metaFile = join(emailDataDir(dataPath), 'recovery-meta.json');
    const active = () => emailState?.active?.() === true;

    function hashEmail(address) {
        const mac = createHmac('sha256', engine.secrets.deriveKey('intent-email')).update(address).digest('hex').slice(0, 32);
        return `hmac:${mac}`;
    }

    function change(held, fn) {
        const run = () => {
            const data = readIntents(dataPath);
            const before = JSON.stringify(data);
            const result = fn(data);
            if (JSON.stringify(data) !== before)
                writeJsonAtomic(emailIntentsPath(dataPath), data);
            return result;
        };
        return held ? engine.lease.fenced(held, run) : engine.lease.unfenced(run);
    }

    function snapshotCart(cart) {
        return {
            items: (Array.isArray(cart?.items) ? cart.items : []).map((item) => ({ ...item })),
            codes: [...(cart?.codes || [])],
            giftcards: [...(cart?.giftcards || [])],
            country: clean(cart?.country, 2).toUpperCase(),
            methodId: clean(cart?.methodId, 60),
        };
    }

    function snapshotPriced(priced) {
        const currency = String(priced?.currency || shop.db.getSettings().currency || 'nok').toLowerCase();
        const lines = (priced?.lines || []).map((line) => {
            const product = store.getProductById?.(line.productId);
            const image = String(product?.imageUrl || line.imageUrl || '');
            return {
                productId: line.productId || '',
                variantId: line.variantId || 'default',
                name: line.name || '',
                quantity: Number(line.quantity) || 0,
                totalMinor: Number(line.lineTotalMinor ?? line.totalMinor) || 0,
                imageUrl: /^https:\/\//i.test(image) ? image : '',
            };
        });
        return { currency, totalMinor: Number(priced?.totalMinor) || 0, lines };
    }

    function liveSnapshot(cart) {
        return { cart: snapshotCart(cart), priced: snapshotPriced(shop.priceFor(cart)) };
    }

    function checkoutSnapshot(row) {
        return {
            cart: snapshotCart({
                items: row?.cart?.items || [],
                codes: row?.cart?.codes || [],
                giftcards: row?.cart?.giftcards || [],
                country: row?.country || '',
                methodId: row?.priced?.shipping?.method?.id || '',
            }),
            priced: snapshotPriced(row?.priced),
        };
    }

    function ofKind(data) {
        return data.items.filter((row) => row?.kind === KIND);
    }

    function findOpenByEmail(data, address) {
        return ofKind(data).find((row) => OPEN_STATUSES.includes(row.status) && normalizeCustomerEmail(row.email) === address) || null;
    }

    function cooled(data, address) {
        if (!address)
            return false;
        const hash = hashEmail(address);
        const now = clock();
        const limit = RECOVERY_DEFAULTS.cooldownHours * 60 * 60 * 1000;
        return ofKind(data).some((row) => {
            if (OPEN_STATUSES.includes(row.status))
                return false;
            const closed = Date.parse(row.closedAt || '');
            if (!Number.isFinite(closed) || now - closed >= limit)
                return false;
            return normalizeCustomerEmail(row.email) === address || row.emailHash === hash;
        });
    }

    /** Closed rows do not count: the cap is how many live rows one site may hold. */
    function atCap(data) {
        return ofKind(data).filter((row) => OPEN_STATUSES.includes(row.status)).length >= RECOVERY_DEFAULTS.maxIntents;
    }

    function blank({ email = '', name = '', origin, provider = '', checkoutRef = '', snap, ticked, textHash, now }) {
        const at = iso(now);
        return {
            id: `int_${randomBytes(6).toString('hex')}`,
            kind: KIND,
            email,
            emailHash: '',
            name: clean(name, 120),
            language: emailState.settings().language || 'nb',
            consent: { ticked: Boolean(ticked), at, source: 'checkout-checkbox', textHash: textHash || '' },
            origin,
            provider: clean(provider, 20),
            checkoutRef: clean(checkoutRef, 80),
            cart: snap.cart,
            priced: snap.priced,
            status: 'open',
            pausedReason: '',
            createdAt: at,
            updatedAt: at,
            lastActivityAt: at,
            abandonedAt: '',
            steps: [],
            closedAt: '',
            closeReason: '',
            orderId: '',
            test: shop.db.getSettings().orders?.testMode === true,
        };
    }

    function buildSteps(abandonedMs, { sentFirst = null } = {}) {
        const configured = emailState.settings().recovery?.steps || [];
        return configured.map((step, i) => {
            const sent = i === 0 && sentFirst;
            return {
                i,
                delayMinutes: step.delayMinutes,
                template: step.template || `cart-recovery-${i + 1}`,
                discount: step.discount ?? null,
                dueAt: iso(abandonedMs + step.delayMinutes * 60_000),
                result: sent ? 'sent' : 'pending',
                attempts: sent ? 1 : 0,
                retryAt: '',
                sentAt: sent ? sentFirst : '',
                messageId: sent ? 'legacy' : '',
                tokenHash: '',
                discountId: '',
                clickedAt: '',
                lastError: '',
            };
        });
    }

    /** Drop the plaintext address. A hash stays only when there was an address to hash. */
    function forgetAddress(intent) {
        const address = normalizeCustomerEmail(intent.email);
        if (address)
            intent.emailHash = hashEmail(address);
        intent.email = '';
        intent.name = '';
        intent.cart = { ...(intent.cart || {}), items: [] };
        intent.priced = { ...(intent.priced || {}), lines: [] };
    }

    /** The buyer replaced this still-open intent. No address and no hash remain on it. */
    function closeReplaced(intent, nowMs) {
        const at = iso(nowMs);
        // A row that already mailed a step keeps a hash, so the cooldown and frequency guards still see it.
        const mailed = (intent.steps || []).some((step) => step?.result === 'sent');
        const hash = mailed ? intent.emailHash || hashEmail(normalizeCustomerEmail(intent.email)) : '';
        intent.status = 'stopped';
        intent.closeReason = 'replaced';
        intent.closedAt = at;
        intent.updatedAt = at;
        intent.pausedReason = '';
        intent.email = '';
        intent.emailHash = mailed ? hash : '';
        intent.name = '';
    }

    /** Stop a row and drop its address, without an abandonment event. */
    function stopQuiet(intent, nowMs, reason) {
        const at = iso(nowMs);
        intent.status = 'stopped';
        intent.closeReason = reason;
        intent.closedAt = at;
        intent.updatedAt = at;
        intent.pausedReason = '';
        forgetAddress(intent);
    }

    /** An open, empty cart with no checkout, idle for the keep period past the idle time. */
    function staleEmpty(intent, nowMs) {
        if (intent.status !== 'open' || intent.checkoutRef)
            return false;
        if ((intent.cart?.items || []).length > 0)
            return false;
        const last = Date.parse(intent.lastActivityAt || '');
        if (!Number.isFinite(last))
            return false;
        const idle = (Number(emailState.settings().recovery?.idleMinutes) || 60) * 60_000;
        return nowMs - last >= idle + RECOVERY_DEFAULTS.unconsentedKeepDays * DAY_MS;
    }

    /**
     * A row paused because recovery is off, idle longer than the last step may still be sent
     * (or the keep period, when it has no steps).
     */
    function pausedTooLong(intent, nowMs) {
        if (intent.status !== 'paused' || intent.pausedReason !== 'feature_off')
            return false;
        const updated = Date.parse(intent.updatedAt || '');
        const activity = Date.parse(intent.lastActivityAt || '');
        const idleAt = Math.max(Number.isFinite(updated) ? updated : 0, Number.isFinite(activity) ? activity : 0);
        if (!idleAt)
            return false;
        const steps = intent.steps || [];
        const limit = steps.length
            ? RECOVERY_DEFAULTS.finalStepGraceDays * DAY_MS + Math.max(...steps.map((step) => Number(step.delayMinutes) || 0)) * 60_000
            : RECOVERY_DEFAULTS.unconsentedKeepDays * DAY_MS;
        return nowMs - idleAt > limit;
    }

    /** Schedule the steps, or stop and drop the address. Returns the abandonment event. */
    function markAbandoned(intent, nowMs) {
        const at = iso(nowMs);
        const address = normalizeCustomerEmail(intent.email);
        const ticked = intent.consent?.ticked === true;
        intent.abandonedAt = at;
        intent.updatedAt = at;
        const payload = {
            intentId: intent.id,
            ref: intent.checkoutRef || '',
            provider: intent.provider || '',
            origin: intent.origin || '',
            consent: Boolean(address && ticked),
            totalMinor: Number(intent.priced?.totalMinor) || 0,
            currency: intent.priced?.currency || '',
        };
        if (address && ticked) {
            intent.status = 'abandoned';
            intent.steps = buildSteps(nowMs);
            return payload;
        }
        intent.status = 'stopped';
        intent.closeReason = address ? 'no_consent' : 'no_email';
        intent.closedAt = at;
        forgetAddress(intent);
        return payload;
    }

    function lastSentMs(intent) {
        let max = NaN;
        for (const step of intent.steps || []) {
            const at = Date.parse(step?.sentAt || '');
            if (step?.result === 'sent' && Number.isFinite(at) && !(at < max))
                max = at;
        }
        return max;
    }

    /** True when the order is attributed to this intent (the recovery link, or the same address after a send). */
    function attributedTo(intent, order) {
        const email = order?.attribution?.email;
        return Boolean(email && email.src === KIND && email.ref === intent.id);
    }

    /** Paid orders by address, newest first; read once per pass. */
    function paidOrdersByEmail() {
        const map = new Map();
        for (const order of store.getAllOrders?.() || []) {
            const email = normalizeCustomerEmail(order?.customerEmail);
            if (!email || order.paymentStatus !== 'paid')
                continue;
            if (!map.has(email))
                map.set(email, []);
            map.get(email).push(order);
        }
        for (const list of map.values())
            list.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        return map;
    }

    function paidOrders(address, afterMs, byEmail = null) {
        const email = normalizeCustomerEmail(address);
        if (!email)
            return [];
        return ((byEmail || paidOrdersByEmail()).get(email) || []).filter((order) => Date.parse(order.createdAt) >= afterMs);
    }

    /** The order that converts an open intent, or null. */
    function conversionOrder(intent, byEmail = null) {
        if (intent.checkoutRef) {
            const row = shop.getCheckout?.(intent.checkoutRef);
            if (row?.status === 'paid' && row.orderId) {
                const order = store.getOrderById?.(row.orderId);
                if (order)
                    return order;
            }
        }
        return paidOrders(intent.email, Date.parse(intent.createdAt || ''), byEmail)[0] || null;
    }

    /**
     * Close one intent for an order. A `done` intent is closed only inside the attribution
     * window; later it is left for the exhausted pass. Returns whether the row changed.
     */
    function closeForOrder(intent, order, nowMs) {
        if (intent.status === 'done') {
            const sent = lastSentMs(intent);
            if (!Number.isFinite(sent) || nowMs - sent > RECOVERY_DEFAULTS.attributionDays * DAY_MS)
                return false;
        }
        const recovered = attributedTo(intent, order);
        intent.status = recovered ? 'recovered' : 'converted';
        intent.closeReason = intent.status;
        intent.closedAt = iso(nowMs);
        intent.orderId = order.id || '';
        intent.updatedAt = intent.closedAt;
        return true;
    }

    function matchesOrder(intent, order) {
        if (intent?.kind !== KIND)
            return false;
        if (!OPEN_STATUSES.includes(intent.status) && intent.status !== 'done')
            return false;
        if (order.checkoutRef && intent.checkoutRef && intent.checkoutRef === order.checkoutRef)
            return true;
        const email = normalizeCustomerEmail(order.customerEmail);
        if (email && normalizeCustomerEmail(intent.email) === email && Date.parse(intent.createdAt || '') <= Date.parse(order.createdAt || ''))
            return true;
        return Boolean(order.attribution?.email?.ref && intent.id === order.attribution.email.ref);
    }

    function closeMatching(order) {
        if (!order)
            return;
        const now = clock();
        change(null, (data) => {
            for (const intent of data.items)
                if (matchesOrder(intent, order))
                    closeForOrder(intent, order, now);
        });
    }

    function shouldAbandon(intent, nowMs) {
        const row = intent.checkoutRef ? shop.getCheckout?.(intent.checkoutRef) : null;
        if (!intent.checkoutRef || !row) {
            const last = Date.parse(intent.lastActivityAt || '');
            const idle = (Number(emailState.settings().recovery?.idleMinutes) || 60) * 60_000;
            return (intent.cart?.items || []).length > 0 && Number.isFinite(last) && nowMs - last >= idle;
        }
        if (row.status === 'paid')
            return false;
        if (row.status === 'expired')
            return true;
        const provider = row.provider || intent.provider;
        if ((provider === 'stripe' || provider === 'paypal') && (row.status === 'pending' || row.status === 'cancelled')) {
            const hold = Date.parse(row.holdExpiresAt || '');
            return Number.isFinite(hold) && nowMs > hold + RECOVERY_DEFAULTS.staleCheckoutMinutes * 60_000;
        }
        if ((provider === 'reserve' || provider === 'giftcard') && row.status === 'pending') {
            const created = Date.parse(row.createdAt || '');
            return Number.isFinite(created) && nowMs - created >= RECOVERY_DEFAULTS.reserveAbandonMinutes * 60_000;
        }
        if (row.status === 'failed' || row.status === 'mismatch') {
            const updated = Date.parse(row.updatedAt || row.createdAt || '');
            return Number.isFinite(updated) && nowMs - updated >= RECOVERY_DEFAULTS.failedAbandonMinutes * 60_000;
        }
        return false;
    }

    function readMeta() {
        try {
            if (!existsSync(metaFile))
                return {};
            const raw = JSON.parse(readFileSync(metaFile, 'utf8'));
            return raw && typeof raw === 'object' ? raw : {};
        }
        catch {
            return {};
        }
    }

    /** The first tick copies a recent legacy reminder into an intent, then writes the flag. */
    function migrate(data, nowMs) {
        if (readMeta().version === 1)
            return;
        const week = 7 * DAY_MS;
        for (const row of shop.readCheckouts?.() || []) {
            const sent = Date.parse(row?.reminderSentAt || '');
            const address = normalizeCustomerEmail(row?.email);
            if (row?.status !== 'expired' || !row?.consent || !address || !Number.isFinite(sent) || nowMs - sent > week || nowMs < sent)
                continue;
            if (ofKind(data).some((intent) => intent.checkoutRef === row.ref) || atCap(data))
                continue;
            const abandonedMs = Date.parse(row.expiredAt || '') || sent;
            const steps = buildSteps(abandonedMs, { sentFirst: iso(sent) });
            const snap = checkoutSnapshot(row);
            const intent = blank({
                email: address,
                name: row.name || '',
                origin: 'checkout',
                provider: row.provider || '',
                checkoutRef: row.ref,
                snap,
                ticked: true,
                textHash: row.consentEvidence?.reminder?.textHash || '',
                now: abandonedMs,
            });
            intent.abandonedAt = iso(abandonedMs);
            intent.steps = steps;
            if (steps.length <= 1) {
                intent.status = 'done';
                intent.closedAt = iso(sent);
                intent.closeReason = 'sent';
            }
            else {
                intent.status = 'in_sequence';
            }
            data.items.push(intent);
        }
        writeJsonAtomic(metaFile, { version: 1, migratedAt: iso(nowMs) });
    }

    function sweep(data, nowMs, emitted) {
        const drop = [];
        let byEmail = null;
        for (const intent of ofKind(data)) {
            if (intent.status === 'open' || intent.status === 'done') {
                byEmail = byEmail || paidOrdersByEmail();
                const order = conversionOrder(intent, byEmail);
                if (order && closeForOrder(intent, order, nowMs))
                    continue;
            }
            if (staleEmpty(intent, nowMs))
                stopQuiet(intent, nowMs, 'empty_cart');
            else if (intent.status === 'open' && shouldAbandon(intent, nowMs))
                emitted.push(markAbandoned(intent, nowMs));
            else if (pausedTooLong(intent, nowMs))
                stopQuiet(intent, nowMs, 'expired');
            if (intent.status === 'stopped' && ['no_consent', 'no_email', 'empty_cart', 'expired'].includes(intent.closeReason)) {
                const closed = Date.parse(intent.closedAt || '');
                if (Number.isFinite(closed) && nowMs - closed > RECOVERY_DEFAULTS.unconsentedKeepDays * DAY_MS)
                    drop.push(intent.id);
            }
            const pending = (intent.steps || []).some((step) => step?.result === 'pending');
            if (OPEN_STATUSES.includes(intent.status) && (intent.steps || []).length > 0 && !pending) {
                intent.status = 'exhausted';
                intent.closedAt = iso(nowMs);
                intent.closeReason = intent.closeReason || 'exhausted';
                intent.updatedAt = intent.closedAt;
            }
            if (intent.status === 'done') {
                const sent = lastSentMs(intent);
                if (Number.isFinite(sent) && nowMs - sent >= RECOVERY_DEFAULTS.attributionDays * DAY_MS) {
                    intent.status = 'exhausted';
                    intent.closeReason = 'exhausted';
                    intent.updatedAt = iso(nowMs);
                }
            }
        }
        if (drop.length)
            data.items = data.items.filter((row) => !drop.includes(row?.id));
    }

    /**
     * One pass over the cart-recovery rows. Synchronous; nothing happens while the engine is off.
     * Emits checkout.abandoned after the write.
     */
    function detect(held, now) {
        if (!active() || !held)
            return;
        const emitted = [];
        try {
            change(held, (data) => {
                migrate(data, now);
                sweep(data, now, emitted);
            });
        }
        catch (error) {
            if (error instanceof StaleLeaseError)
                throw error;
            warn(error);
            return;
        }
        for (const payload of emitted) {
            try {
                events?.emit?.('checkout.abandoned', payload);
            }
            catch (error) {
                warn(error);
            }
        }
    }

    /** Capture A. Returns the intent id, or '' when nothing was stored. */
    function captureOptions(cart, body) {
        if (!active() || body?.email === undefined)
            return '';
        const address = normalizeCustomerEmail(cart?.email);
        if (!address)
            return '';
        const settings = shop.db.getSettings();
        const ticked = Boolean(settings.checkout?.reminderConsent && cart.consent);
        const textHash = consentTexts({ checkout: settings.checkout, emailSettings: emailState.settings() }).reminder?.textHash || '';
        const snap = liveSnapshot(cart);
        const now = clock();
        return change(null, (data) => {
            let intent = findOpenByEmail(data, address);
            // A still-open intent named by the cart moves to the corrected address. When that
            // address already has its own open intent, the named one is closed with no address.
            const named = cart.ri
                ? data.items.find((row) => row?.id === cart.ri && row.kind === KIND && OPEN_STATUSES.includes(row.status))
                : null;
            if (named && intent && named.id !== intent.id && (named.status === 'open' || normalizeCustomerEmail(named.email)))
                closeReplaced(named, now);
            else if (named && !intent && named.status === 'open')
                intent = named;
            else if (named && !intent && normalizeCustomerEmail(named.email))
                // Past 'open' the old address may have mail queued or sent: stop it and start fresh.
                closeReplaced(named, now);
            else if (!intent && cart.ri) {
                const held = data.items.find((row) => row?.id === cart.ri && row.kind === KIND && OPEN_STATUSES.includes(row.status) && !normalizeCustomerEmail(row.email));
                if (held)
                    intent = held;
            }
            if (!intent) {
                if (cooled(data, address) || atCap(data))
                    return '';
                intent = blank({ email: address, origin: 'cart', snap, ticked, textHash, now });
                data.items.push(intent);
            }
            intent.email = address;
            intent.consent = { ticked, at: iso(now), source: 'checkout-checkbox', textHash };
            intent.cart = snap.cart;
            intent.priced = snap.priced;
            intent.lastActivityAt = iso(now);
            intent.updatedAt = intent.lastActivityAt;
            if (!intent.origin)
                intent.origin = 'cart';
            return intent.id;
        }) || '';
    }

    /** Capture D. */
    function captureChange(cart) {
        if (!active() || !cart?.ri)
            return;
        const snap = liveSnapshot(cart);
        const now = clock();
        change(null, (data) => {
            const intent = data.items.find((row) => row?.id === cart.ri && row.kind === KIND && OPEN_STATUSES.includes(row.status));
            if (!intent)
                return;
            intent.cart = snap.cart;
            intent.priced = snap.priced;
            intent.lastActivityAt = iso(now);
            intent.updatedAt = intent.lastActivityAt;
        });
    }

    function onCheckoutStarted(event) {
        const row = shop.getCheckout?.(event?.ref);
        if (!row)
            return;
        const address = normalizeCustomerEmail(row.email);
        const snap = checkoutSnapshot(row);
        const now = clock();
        change(null, (data) => {
            const named = row.intentId
                ? data.items.find((item) => item?.id === row.intentId && item.kind === KIND && OPEN_STATUSES.includes(item.status))
                : null;
            const byEmail = address ? findOpenByEmail(data, address) : null;
            // The checkout address already belongs to another open intent: keep that one.
            if (named && byEmail && named.id !== byEmail.id)
                closeReplaced(named, now);
            let intent = named && byEmail && named.id !== byEmail.id ? byEmail : (named || byEmail);
            if (!intent)
                intent = ofKind(data).find((item) => item.checkoutRef === row.ref && OPEN_STATUSES.includes(item.status)) || null;
            if (!intent) {
                if (cooled(data, address) || atCap(data))
                    return;
                intent = blank({
                    email: address,
                    name: row.name || '',
                    origin: 'checkout',
                    provider: row.provider || '',
                    checkoutRef: row.ref,
                    snap,
                    ticked: Boolean(row.consent),
                    textHash: event?.reminderTextHash || '',
                    now,
                });
                data.items.push(intent);
                return;
            }
            intent.origin = 'checkout';
            intent.provider = clean(row.provider || event?.provider, 20);
            intent.checkoutRef = row.ref;
            intent.cart = snap.cart;
            intent.priced = snap.priced;
            if (address)
                intent.email = address;
            if (row.name)
                intent.name = clean(row.name, 120);
            intent.consent = {
                ticked: Boolean(row.consent),
                at: intent.consent?.at || iso(now),
                source: 'checkout-checkbox',
                textHash: clean(event?.reminderTextHash || intent.consent?.textHash, 90),
            };
            intent.lastActivityAt = iso(now);
            intent.updatedAt = intent.lastActivityAt;
        });
    }

    /** Capture C. The caller (the hook) has already checked that the engine is on. */
    function checkoutExpired({ ref, email, consent } = {}) {
        const row = shop.getCheckout?.(ref);
        const now = clock();
        const emitted = [];
        change(null, (data) => {
            let intent = ofKind(data).find((item) => item.checkoutRef === ref && OPEN_STATUSES.includes(item.status)) || null;
            const address = normalizeCustomerEmail(email) || normalizeCustomerEmail(row?.email);
            if (!intent) {
                const prior = ofKind(data).find((item) => item.checkoutRef === ref);
                if (prior && prior.status === 'stopped' && prior.closeReason === 'no_email' && address && row) {
                    const snap = checkoutSnapshot(row);
                    prior.status = 'open';
                    prior.closeReason = '';
                    prior.closedAt = '';
                    prior.emailHash = '';
                    prior.pausedReason = '';
                    prior.email = address;
                    prior.cart = snap.cart;
                    prior.priced = snap.priced;
                    intent = prior;
                }
                else if (prior || !row || cooled(data, address) || atCap(data)) {
                    return;
                }
                else {
                    const snap = checkoutSnapshot(row);
                    intent = blank({
                        email: address,
                        name: row.name || '',
                        origin: 'checkout',
                        provider: row.provider || 'stripe',
                        checkoutRef: ref,
                        snap,
                        ticked: Boolean(consent),
                        textHash: row.consentEvidence?.reminder?.textHash || '',
                        now,
                    });
                    data.items.push(intent);
                }
            }
            if (!intent)
                return;
            if (!normalizeCustomerEmail(intent.email) && address)
                intent.email = address;
            intent.consent = { ...(intent.consent || {}), ticked: Boolean(consent), source: 'checkout-checkbox' };
            if (intent.status === 'open')
                emitted.push(markAbandoned(intent, now));
            else
                intent.updatedAt = iso(now);
        });
        for (const payload of emitted) {
            try {
                events?.emit?.('checkout.abandoned', payload);
            }
            catch (error) {
                warn(error);
            }
        }
        return true;
    }

    function onStatus(event) {
        if (event?.status === 'paid') {
            const row = shop.getCheckout?.(event.ref);
            closeMatching(row?.orderId ? store.getOrderById?.(row.orderId) : null);
            return;
        }
        if (event?.status !== 'cancelled')
            return;
        const now = clock();
        change(null, (data) => {
            const intent = ofKind(data).find((item) => item.checkoutRef === event.ref && OPEN_STATUSES.includes(item.status));
            if (!intent)
                return;
            intent.lastActivityAt = iso(now);
            intent.updatedAt = intent.lastActivityAt;
        });
    }

    function onOrderPaid(event) {
        closeMatching(store.getOrderById?.(event?.orderId));
    }

    if (events?.subscribe) {
        events.subscribe('email-recovery', {
            types: ['checkout.started', 'checkout.status_changed', 'order.paid'],
            handle: (event) => {
                if (!active())
                    return;
                try {
                    if (event.type === 'checkout.started')
                        onCheckoutStarted(event.data || {});
                    else if (event.type === 'checkout.status_changed')
                        onStatus(event.data || {});
                    else if (event.type === 'order.paid')
                        onOrderPaid(event.data || {});
                }
                catch (error) {
                    warn(error);
                }
            },
        });
    }

    function freshCode() {
        const taken = new Set(shop.db.list('discounts').map((row) => row.code));
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const bytes = randomBytes(8);
            let code = 'R';
            for (let i = 0; i < 8; i += 1)
                code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
            if (!taken.has(code))
                return code;
        }
        return `R${randomBytes(4).toString('hex').toUpperCase()}`;
    }

    function osloDate(ms) {
        const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(ms));
        const pick = (type) => parts.find((part) => part.type === type)?.value || '';
        return `${pick('day')}.${pick('month')}.${pick('year')}`;
    }

    function discountLabel(discount, currency) {
        if (!discount)
            return '';
        if (discount.type === 'percent')
            return `(${discount.value} % rabatt)`;
        if (discount.type === 'amount')
            return `(${formatMoney(toMinor(discount.value, currency) || 0, currency)} rabatt)`;
        if (discount.type === 'free_shipping')
            return '(fri frakt)';
        return '';
    }

    function linesHtml(lines, currency) {
        const cell = 'padding:8px 0;border-bottom:1px solid #e5e5e5;font-size:15px;';
        const rows = lines.map((line) => {
            const image = /^https:\/\//i.test(line.imageUrl || '')
                ? `<td width="72" style="${cell}"><img src="${escapeHtml(line.imageUrl)}" alt="${escapeHtml(line.name)}" width="64" style="display:block;border:0;"></td>`
                : '';
            return `<tr>${image}<td style="${cell}">${escapeHtml(line.name)}<br>Antall: ${escapeHtml(line.quantity)}</td><td align="right" style="${cell}">${escapeHtml(formatMoney(line.totalMinor, currency))}</td></tr>`;
        }).join('');
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 16px 0;">${rows}</table>`;
    }

    /** The step renderer. Conditions run in the order the engine leaves to the kind. */
    async function render(intent, step, ctx) {
        if (emailState.settings().recovery?.enabled === false)
            return { pause: 'feature_off' };
        const address = normalizeCustomerEmail(intent.email);
        const order = paidOrders(address, Date.parse(intent.createdAt || ''))[0];
        if (order) {
            const recovered = attributedTo(intent, order);
            ctx.update((row) => { row.orderId = order.id || ''; });
            return { stop: recovered ? 'recovered' : 'converted', status: recovered ? 'recovered' : 'converted' };
        }
        const contact = address ? shop.customers.get(address) : null;
        if (contact?.emailState?.suppression || contact?.emailState?.cartReminder?.status === 'withdrawn' || intent.consent?.ticked !== true)
            return { stop: 'unsubscribed' };
        const lines = intent.priced?.lines || [];
        if (!lines.length)
            return { stop: 'empty_cart' };
        const unavailable = lines.every((line) => {
            const product = store.getProductById?.(line.productId);
            if (!product || !isBuyable(product))
                return true;
            return shop.stock.available(line.productId, line.variantId || 'default') <= 0;
        });
        if (unavailable)
            return { stop: 'unavailable' };
        if (step.i === 0 && address) {
            const since = ctx.now - 30 * DAY_MS;
            const others = readIntents(dataPath).items.filter((row) => row?.kind === KIND && row.id !== intent.id && normalizeCustomerEmail(row.email) === address && (row.steps || []).some((item) => item?.result === 'sent' && Date.parse(item.sentAt || '') >= since));
            if (others.length >= RECOVERY_DEFAULTS.maxSequencesPer30d)
                return { stop: 'frequency' };
        }
        const due = Date.parse(step.dueAt || '');
        if (Number.isFinite(due) && ctx.now - due > RECOVERY_DEFAULTS.lateSkipHours * 60 * 60 * 1000) {
            const last = Math.max(...(intent.steps || []).map((item) => item.i));
            const withinGrace = step.i === last && ctx.now - due <= RECOVERY_DEFAULTS.finalStepGraceDays * DAY_MS;
            if (!withinGrace)
                return { skip: 'late' };
        }
        const origin = String(shop.origin?.() || '').replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(origin))
            return { pause: 'no_origin' };
        let code = '';
        let expires = '';
        const offer = step.discount && typeof step.discount === 'object' ? step.discount : null;
        if (offer) {
            let discountId = step.discountId || '';
            const existing = discountId ? shop.db.find('discounts', (row) => row.id === discountId) : null;
            if (existing) {
                code = existing.code;
                expires = existing.endsAt || '';
            }
            else {
                const endsMs = ctx.now + (Number(offer.validDays) || 7) * DAY_MS;
                // A simulated send time can sit ahead of the wall clock; the code has to be usable when the mail is opened.
                const startsMs = Math.min(ctx.now, Date.now());
                const row = normalizeDiscount({
                    id: newId('dc_'),
                    method: 'code',
                    code: freshCode(),
                    title: `Påminnelse – ${intent.id}`,
                    type: offer.type,
                    value: offer.value,
                    ...(offer.minSubtotal !== undefined ? { minSubtotal: offer.minSubtotal } : {}),
                    usageLimit: 1,
                    usageLimitPerEmail: 1,
                    startsAt: iso(startsMs),
                    endsAt: iso(endsMs),
                    combinesWith: { product: false, order: false, shipping: false },
                    usedCount: 0,
                    usedBy: {},
                });
                shop.db.upsert('discounts', row);
                discountId = row.id;
                code = row.code;
                expires = row.endsAt;
            }
            const token = createHmac('sha256', engine.secrets.deriveKey('recover')).update(`${intent.id}.${step.i}`).digest('base64url');
            const tokenHash = createHash('sha256').update(token).digest('hex');
            ctx.update((row) => {
                const current = (row.steps || []).find((item) => item.i === step.i);
                if (!current)
                    return;
                current.discountId = discountId;
                current.tokenHash = tokenHash;
            });
            step.token = token;
        }
        else {
            const token = createHmac('sha256', engine.secrets.deriveKey('recover')).update(`${intent.id}.${step.i}`).digest('base64url');
            const tokenHash = createHash('sha256').update(token).digest('hex');
            ctx.update((row) => {
                const current = (row.steps || []).find((item) => item.i === step.i);
                if (current)
                    current.tokenHash = tokenHash;
            });
            step.token = token;
        }
        const view = await emailState.renderContext();
        const template = await emailState.templateFor(step.template || 'cart-recovery-1', view);
        const currency = intent.priced?.currency || 'nok';
        const hubFooter = (ctx.mode ?? engine.mode().mode) === 'engine';
        const mail = renderEmail(template, {
            kind: KIND,
            identity: view.identity,
            design: view.design,
            now: ctx.now,
            imageHosts: engine.status().emailConfig?.imageHosts || null,
            hubFooter,
            values: {
                firstName: clean(intent.name, 120).split(/\s+/)[0] || '',
                shopName: view.name || '',
                shopUrl: origin,
                cartLines: linesHtml(lines, currency),
                cartTotal: formatMoney(intent.priced?.totalMinor || 0, currency),
                recoveryUrl: `${origin}/api/cms/cart/recover?token=${encodeURIComponent(step.token)}`,
                discountCode: code,
                discountText: discountLabel(offer, currency),
                discountExpires: expires ? osloDate(Date.parse(expires)) : '',
                email: address,
            },
        });
        if (!mail.check?.ok) {
            warn(new Error(`mail failed the gate (${(mail.check?.errors || []).map((item) => item.code).join(', ')})`));
            return { pause: 'quality' };
        }
        return { payload: { to: { email: address, name: intent.name || '' }, subject: mail.subject, html: mail.html, text: mail.text } };
    }

    engine.onTick(({ now, held }) => detect(held, now));
    engine.registerRenderer(KIND, { feature: 'email.automations.abandonedCart', render });

    function cartPage() {
        const seed = getSeed() || null;
        const routes = resolveRoutes(seed);
        if (routes?.cart)
            return routes.cart;
        const page = (seed?.pages || []).find((item) => item?.kind === 'cart' && typeof item.route === 'string' && item.route.startsWith('/'));
        return page?.route || '/api/cms/cart';
    }

    /**
     * GET /cart/recover for an intent token. True when the token matched a sent step
     * (the cart is saved and the response is redirected). Works after the engine is off.
     */
    function restore(req, res, { save, setCookie } = {}) {
        const token = clean(req?.query?.token, 200);
        if (!token)
            return false;
        const tokenHash = createHash('sha256').update(token).digest('hex');
        const now = clock();
        const ttl = RECOVERY_DEFAULTS.recoverTtlDays * DAY_MS;
        let found = null;
        for (const intent of readIntents(dataPath).items) {
            if (intent?.kind !== KIND)
                continue;
            for (const step of intent.steps || []) {
                const sent = Date.parse(step?.sentAt || '');
                if (step?.tokenHash === tokenHash && Number.isFinite(sent) && now - sent < ttl)
                    found = { intent, step };
            }
        }
        if (!found)
            return false;
        const { intent, step } = found;
        const codes = [...(intent.cart?.codes || [])];
        if (step.discountId) {
            const discount = shop.db.find('discounts', (row) => row.id === step.discountId);
            const code = discount?.code ? normalizeCode(discount.code) : '';
            if (code && !codes.includes(code))
                codes.push(code);
        }
        const cart = {
            ...emptyCart(),
            items: intent.cart?.items || [],
            codes,
            giftcards: intent.cart?.giftcards || [],
            country: intent.cart?.country || '',
            methodId: intent.cart?.methodId || '',
            email: intent.email || '',
            consent: intent.consent?.ticked === true,
            ri: intent.id,
            rs: step.i,
        };
        save?.(cart);
        if (!step.clickedAt) {
            const at = iso(now);
            try {
                change(null, (data) => {
                    const row = data.items.find((item) => item?.id === intent.id);
                    const current = (row?.steps || []).find((item) => item.i === step.i);
                    if (current && !current.clickedAt)
                        current.clickedAt = at;
                });
            }
            catch (error) {
                warn(error);
            }
        }
        if (typeof setCookie === 'function')
            setCookie({ src: KIND, ref: intent.id, step: step.i, at: iso(now) });
        res.redirect(303, cartPage());
        return true;
    }

    /**
     * An address is shown in the list only while the row can still be mailed: an open status,
     * or a finished sequence that still has a step waiting. A stopped, closed or exhausted row
     * is masked, and so is a row closed because the buyer unsubscribed.
     */
    function mayContact(row, address) {
        if (!address || row.consent?.ticked !== true)
            return false;
        if (row.closeReason === 'unsubscribed' || row.closeReason === 'consent_withdrawn')
            return false;
        if (row.status === 'done')
            return (row.steps || []).some((step) => step?.result === 'pending');
        return OPEN_STATUSES.includes(row.status);
    }

    /**
     * The recover link for the latest sent step, or '' when none has been sent.
     * The token is the same HMAC the mail uses, so a copy opens the cart the mail would.
     */
    function recoverLink(row) {
        const sent = (row.steps || []).filter((step) => step?.result === 'sent' && Number.isInteger(step?.i));
        const step = sent.length ? sent[sent.length - 1] : null;
        if (!step) return '';
        const token = createHmac('sha256', engine.secrets.deriveKey('recover')).update(`${row.id}.${step.i}`).digest('base64url');
        const path = `/api/cms/cart/recover?token=${encodeURIComponent(token)}`;
        const origin = String(shop.origin?.() || '').replace(/\/+$/, '');
        return /^https?:\/\//i.test(origin) ? `${origin}${path}` : path;
    }

    /** GET /email/recovery/intents. The address is shown only while the row may be contacted. */
    function list({ status = '', page = 1 } = {}) {
        let rows = ofKind(readIntents(dataPath));
        if (status)
            rows = rows.filter((row) => row.status === status);
        rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1));
        const total = rows.length;
        const size = 50;
        const current = Math.max(1, Math.floor(Number(page) || 1));
        const pages = total ? Math.ceil(total / size) : 0;
        const items = rows.slice((current - 1) * size, current * size).map((row) => {
            const address = normalizeCustomerEmail(row.email);
            const contactable = mayContact(row, address);
            return {
                id: row.id,
                recoverUrl: contactable ? recoverLink(row) : '',
                status: row.status || '',
                pausedReason: row.pausedReason || '',
                closeReason: row.closeReason || '',
                origin: row.origin || '',
                provider: row.provider || '',
                createdAt: row.createdAt || '',
                abandonedAt: row.abandonedAt || '',
                closedAt: row.closedAt || '',
                lastActivityAt: row.lastActivityAt || '',
                totalMinor: Number(row.priced?.totalMinor) || 0,
                currency: row.priced?.currency || '',
                lineCount: (row.priced?.lines || []).length,
                steps: (row.steps || []).map((step) => ({ i: step.i, result: step.result || '', dueAt: step.dueAt || '', sentAt: step.sentAt || '', clickedAt: step.clickedAt || '' })),
                email: contactable ? address : (address ? maskEmail(address) : ''),
                contactable,
                orderId: row.orderId || '',
            };
        });
        return { items, page: current, pages, total };
    }

    return { captureOptions, captureChange, checkoutExpired, restore, detect, list, render };
}
