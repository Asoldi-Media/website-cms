/**
 * The e-mail automations of a site: the welcome after a confirmed sign-up, the review request after
 * an order and the win-back to customers who have not bought for a while (docs/email-automations.md).
 *
 * Each one is a step row in {dataPath}/cms/email/intents.json that the step executor
 * (server/email/jobs.js) sends with ref = the row id and step 0, so the hub's dedupe makes a repeat
 * a no-op. The ids are fixed per contact (welcome), per order (review request) and per contact and
 * day (win-back), so a second trigger never adds a second row.
 *
 *   welcome         after customer.consent_changed to `eligible` from a confirmed sign-up (due at
 *                   once), or from a box form while the confirmation is turned off (due 5 minutes
 *                   later); once per contact per site
 *   review-request  on review.request_due { orderId, productIds }: up to 3 products with rating
 *                   links, and the Google review button whenever a Google review link is set (never
 *                   depending on any rating)
 *   winback         the daily 10:00 (Oslo) job over customers whose last order is `afterDays` old
 *
 * Every send re-checks, in the renderer: the automation switch, the contact, its opt-out, its
 * consent (welcome: eligible; review request and win-back: eligible, or the existing-customer
 * exception when the owner chose it), the single-send guard on the contact (`emailState.automations`)
 * and the kind's own checks. A renderer that cannot build a sound mail throws, so the executor pauses
 * the row and tries again on the next tick. Nothing here runs while the engine is off.
 */
import { createHmac, randomInt } from 'crypto';
import { writeJsonAtomic } from '../atomic-write.js';
import { NO_EVENTS } from '../events.js';
import { zonedDate } from '../scheduler.js';
import { normalizeCustomerEmail } from '../shop/customers.js';
import { newId } from '../shop/db.js';
import { normalizeDiscount } from '../shop/discounts.js';
import { formatMoney } from '../shop/money.js';
import { OPEN_STATUSES, emailIntentsPath, readIntents } from './jobs.js';
import { escapeHtml, renderEmail } from './render.js';
import { normalizeGoogleReviewUrl } from './settings.js';

/** The automations an owner can change (`GET/PUT /api/cms/email/automations/:key`). */
export const AUTOMATION_KEYS = Object.freeze(['welcome', 'winback', 'reviewRequest']);
/** Fixed limits and defaults of the automations. */
export const AUTOMATION_DEFAULTS = Object.freeze({ welcomeDelayMinutes: 5, winbackMaxPerDay: 20, winbackRepeatAfterDays: 180, reviewMaxProducts: 3 });
/** Fields the owner may set per automation. */
export const AUTOMATION_FIELDS = Object.freeze({
    welcome: Object.freeze(['enabled', 'discount']),
    winback: Object.freeze(['enabled', 'afterDays', 'maxPerDay', 'repeatAfterDays', 'discount']),
    reviewRequest: Object.freeze(['enabled', 'googleReviewUrl']),
});
/** Step-row kind, settings part and feature key of each automation. */
export const AUTOMATION_KINDS = Object.freeze({
    welcome: Object.freeze({ key: 'welcome', feature: 'email.automations.welcome', prefix: 'wel_' }),
    'review-request': Object.freeze({ key: 'reviewRequest', feature: 'email.automations.reviewRequest', prefix: 'rr_' }),
    winback: Object.freeze({ key: 'winback', feature: 'email.automations.winback', prefix: 'wb_' }),
});
const KIND_OF_KEY = Object.freeze({ welcome: 'welcome', reviewRequest: 'review-request', winback: 'winback' });
const DAY_MS = 24 * 60 * 60_000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const REVIEW_ORDER_IDS_KEPT = 50;

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** dd.mm.yyyy of a time in Oslo, or '' for no time. */
export function osloDate(value) {
    const ms = typeof value === 'number' ? value : Date.parse(value || '');
    if (!Number.isFinite(ms))
        return '';
    const [y, m, d] = zonedDate(ms, 'Europe/Oslo').split('-');
    return `${d}.${m}.${y}`;
}

/** The text after a discount code: "(10 % rabatt)", "(50 kr rabatt)" or "(fri frakt)". */
export function discountText(discount, currency = 'nok') {
    if (!discount)
        return '';
    if (discount.type === 'free_shipping')
        return '(fri frakt)';
    if (discount.type === 'percent')
        return `(${discount.value} % rabatt)`;
    return `(${formatMoney(Math.round(Number(discount.value) * 100), currency)} rabatt)`;
}

function codeError(code, message = code) {
    return Object.assign(new Error(message), { code });
}

/**
 * The automations of one site. deps: dataPath, clock, engine (server/email/index.js), emailState
 * (server/email/email-state.js), customers (shop/customers.js), store (orders and products), shop
 * (origin, db, settings), events (the bus), featureCheck(key) -> { effective }, fallbackOrigin() (the
 * site's address from its seed, used while the shop has not seen a request yet).
 */
export function createEmailAutomations({ dataPath, clock = () => Date.now(), engine, emailState, customers, store, shop = null, events = NO_EVENTS, featureCheck = async () => ({ effective: true }), fallbackOrigin = () => '' } = {}) {
    const settings = () => emailState.settings();
    const file = emailIntentsPath(dataPath);

    function idFor(prefix, text) {
        return `${prefix}${createHmac('sha256', engine.secrets.deriveKey('automation')).update(String(text)).digest('hex').slice(0, 24)}`;
    }

    function newRow({ id, kind, email, dueAt, now, extra = {} }) {
        const at = new Date(now).toISOString();
        return {
            id,
            kind,
            email,
            status: 'open',
            pausedReason: '',
            createdAt: at,
            updatedAt: at,
            closedAt: '',
            closeReason: '',
            ...extra,
            steps: [{ i: 0, dueAt: new Date(dueAt).toISOString(), result: 'pending', attempts: 0, retryAt: '', sentAt: '', messageId: '', lastError: '' }],
        };
    }

    /** Add rows whose id is not there yet (fenced with a lease, else under the engine's write lock). Returns how many were added. */
    function addRows(rows, held = null) {
        if (!rows.length)
            return 0;
        const write = () => {
            const data = readIntents(dataPath);
            const ids = new Set(data.items.map((row) => row?.id));
            const added = rows.filter((row) => !ids.has(row.id));
            if (added.length)
                writeJsonAtomic(file, { ...data, items: [...data.items, ...added] });
            return added.length;
        };
        return held ? engine.lease.fenced(held, write) : engine.lease.unfenced(write);
    }

    function patchRow(id, mutate) {
        return engine.lease.unfenced(() => {
            const data = readIntents(dataPath);
            const row = data.items.find((item) => item?.id === id);
            if (!row)
                return null;
            mutate(row);
            writeJsonAtomic(file, data);
            return row;
        });
    }

    async function featureOn(key) {
        try {
            return (await featureCheck(key))?.effective !== false;
        }
        catch {
            return false;
        }
    }

    /** The consent a send rests on for this kind, or null: { basis, grade, at, textHash }. */
    function consentFor(row, kind) {
        const state = isPlainObject(row?.emailState) ? row.emailState : {};
        if (state.suppression)
            return null;
        if (emailState.eligibility(row) === 'eligible') {
            const evidence = isPlainObject(state.evidence) ? state.evidence : {};
            return { basis: 'consent', grade: clean(evidence.grade, 40), at: clean(evidence.at, 40), textHash: clean(evidence.textHash, 90) };
        }
        const soft = state.softOptIn;
        if (kind !== 'welcome' && isPlainObject(soft) && settings().consent?.mode === 'softOptIn') {
            return { basis: 'soft-opt-in', grade: 'soft-opt-in', at: clean(soft.at, 40), textHash: clean(soft.textHash, 90) };
        }
        return null;
    }

    function automationsOf(row) {
        return isPlainObject(row?.emailState?.automations) ? row.emailState.automations : {};
    }

    /** Merge `fields` into the contact's `emailState.automations` (the single-send guards). */
    function stamp(address, fields) {
        const row = customers.get(address);
        if (!row)
            return null;
        const current = automationsOf(row);
        return customers.patchEmail(address, { automations: { ...current, ...fields(current) } });
    }

    function origin() {
        return clean(shop?.origin?.() || fallbackOrigin() || '', 300).replace(/\/$/, '');
    }

    function currency() {
        return String(shop?.db?.getSettings?.()?.currency || 'nok').toLowerCase();
    }

    /** One single-use code per row (reused on a retry). Returns the merge values. */
    function discountValues(intent, setting, { now, title }) {
        if (!setting || !shop?.db)
            return {};
        const rows = shop.db.list('discounts');
        let row = intent.discountId ? rows.find((d) => d.id === intent.discountId) : null;
        if (!row) {
            const taken = new Set(rows.map((d) => d.code));
            const newCode = () => `W${Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')}`;
            let code = newCode();
            while (taken.has(code))
                code = newCode();
            row = normalizeDiscount({
                id: newId('dc_'),
                method: 'code',
                code,
                title,
                type: setting.type,
                value: setting.value,
                minSubtotal: setting.minSubtotal,
                usageLimit: 1,
                usageLimitPerEmail: 1,
                startsAt: new Date(now).toISOString(),
                endsAt: new Date(now + (Number(setting.validDays) || 7) * DAY_MS).toISOString(),
                combinesWith: { product: false, order: false, shipping: false },
                usedCount: 0,
                usedBy: {},
            });
            shop.db.upsert('discounts', row);
            const id = row.id;
            patchRow(intent.id, (r) => {
                r.discountId = id;
            });
        }
        return { discountCode: row.code, discountText: discountText(row, currency()), discountExpires: osloDate(row.endsAt) };
    }

    /* ------------------------------------------------------------------ the kinds */

    function imageAllowed(url) {
        if (!/^https:\/\//i.test(url))
            return false;
        const hosts = engine.status().emailConfig?.imageHosts;
        if (!Array.isArray(hosts))
            return true;
        try {
            return hosts.includes(new URL(url).hostname.toLowerCase());
        }
        catch {
            return false;
        }
    }

    /** Rating links of one product: the reviews form's token link when the shop has one, else the product page. */
    function ratingUrl(product, n, { base, orderId, email }) {
        const mint = shop?.reviews?.mintReviewToken;
        if (typeof mint === 'function') {
            const token = mint({ orderId, productId: product.id, email });
            if (token)
                return `${base}/api/cms/reviews/write?t=${encodeURIComponent(token)}&r=${n}`;
        }
        return `${base}/api/cms/shop/product/${encodeURIComponent(product.id)}?rating=${n}`;
    }

    /** The CMS-built HTML of the review request: one block per product with five rating links. */
    function reviewBlocks(products, { base, design, orderId, email }) {
        const accent = clean(design?.accent, 20) || '#111827';
        return products.map((product) => {
            const image = imageAllowed(clean(product.imageUrl, 1000)) ? `<td width="72" valign="top" style="padding:0 12px 0 0;"><img src="${escapeHtml(product.imageUrl)}" alt="${escapeHtml(product.name)}" width="64" style="display:block;border:0;"></td>` : '';
            const links = [1, 2, 3, 4, 5].map((n) => `<a href="${escapeHtml(ratingUrl(product, n, { base, orderId, email }))}" style="display:inline-block;padding:6px 10px;margin:0 4px 4px 0;border:1px solid ${escapeHtml(accent)};color:${escapeHtml(accent)};text-decoration:none;">${n} ★</a>`).join('');
            return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 16px 0;"><tr>${image}<td valign="top"><p style="margin:0 0 8px 0;font-weight:bold;">${escapeHtml(product.name)}</p>${links}</td></tr></table>`;
        }).join('');
    }

    function lastOrderOf(row) {
        const orders = (row.orderIds || []).map((id) => store.getOrderById(id)).filter(Boolean);
        return orders.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))).at(-1) || null;
    }

    const KINDS = {
        welcome: {
            alreadySent: (row) => Boolean(automationsOf(row).welcomeSentAt),
            build: async (intent, row, { now }) => ({ values: discountValues(intent, settings().welcome.discount, { now, title: `Velkommen – ${intent.id}` }) }),
            sent: (address) => stamp(address, () => ({ welcomeSentAt: new Date(clock()).toISOString() })),
        },
        winback: {
            alreadySent: (row, intent, now) => {
                const at = Date.parse(automationsOf(row).winbackSentAt || '');
                return Number.isFinite(at) && now - at < repeatAfterDays() * DAY_MS;
            },
            build: async (intent, row, { now }) => {
                const order = lastOrderOf(row);
                return {
                    values: {
                        lastOrderDate: osloDate(row.lastOrderAt || order?.createdAt || ''),
                        lastProductName: clean(order?.lines?.[0]?.name || order?.lines?.[0]?.productName, 200),
                        ...discountValues(intent, settings().winback.discount, { now, title: `Tilbake igjen – ${intent.id}` }),
                    },
                };
            },
            sent: (address) => stamp(address, () => ({ winbackSentAt: new Date(clock()).toISOString() })),
        },
        'review-request': {
            alreadySent: (row, intent) => (automationsOf(row).reviewRequestedOrderIds || []).includes(intent.orderId),
            build: async (intent, row, { design, base }) => {
                const order = store.getOrderById(clean(intent.orderId, 80));
                if (!order)
                    return { stop: 'order_missing' };
                if (order.paymentStatus === 'refunded')
                    return { stop: 'refunded' };
                if (order.status === 'cancelled')
                    return { stop: 'cancelled' };
                if (!['paid', 'partially_refunded'].includes(order.paymentStatus))
                    return { stop: 'unpaid' };
                const wanted = new Set(Array.isArray(intent.productIds) ? intent.productIds : []);
                const ids = [...new Set((order.lines || []).filter((line) => !(Number(line?.refundedQty) >= Number(line?.quantity))).map((line) => clean(line?.productId, 80)).filter(Boolean))].filter((id) => !wanted.size || wanted.has(id));
                const products = ids.map((id) => store.getProductById(id)).filter((product) => product && product.reviewsEnabled).slice(0, AUTOMATION_DEFAULTS.reviewMaxProducts);
                const googleReviewUrl = normalizeGoogleReviewUrl(settings().reviewRequest.googleReviewUrl);
                if (!products.length && !googleReviewUrl)
                    return { stop: 'nothing_to_review' };
                return {
                    values: {
                        reviewButtons: reviewBlocks(products, { base, design, orderId: order.id, email: intent.email }),
                        googleReviewUrl,
                        orderNumber: clean(order.number, 40),
                        productName: clean(products[0]?.name, 200),
                    },
                };
            },
            sent: (address, intent) => stamp(address, (current) => ({ reviewRequestedOrderIds: [...(Array.isArray(current.reviewRequestedOrderIds) ? current.reviewRequestedOrderIds : []).filter((id) => id !== intent.orderId), intent.orderId].slice(-REVIEW_ORDER_IDS_KEPT) })),
        },
    };

    function repeatAfterDays() {
        return Number(settings().winback.repeatAfterDays) || AUTOMATION_DEFAULTS.winbackRepeatAfterDays;
    }

    /** The executor's renderer for one kind (see the header for the order of the checks). */
    function rendererFor(kind) {
        const own = KINDS[kind];
        const { key, feature } = AUTOMATION_KINDS[kind];
        return {
            feature,
            async render(intent, _step, { now, mode }) {
                const part = settings()[key] || {};
                if (!part.enabled)
                    return { stop: 'disabled' };
                const address = normalizeCustomerEmail(intent.email);
                const row = address ? customers.get(address) : null;
                if (!row)
                    return { stop: 'no_contact' };
                if (row.emailState?.suppression)
                    return { stop: 'unsubscribed' };
                const consent = consentFor(row, kind);
                if (!consent)
                    return { stop: 'no_consent' };
                if (own.alreadySent(row, intent, now))
                    return { stop: 'already_sent' };
                const base = origin();
                if (!/^https?:\/\//i.test(base))
                    throw codeError('no_origin', 'the site has no address yet');
                const ctx = await emailState.renderContext();
                const built = await own.build(intent, row, { now, design: ctx.design, base });
                if (built.stop)
                    return { stop: built.stop };
                const template = await emailState.templateFor(clean(part.template, 60) || (kind === 'review-request' ? 'review-request' : kind), ctx);
                const name = clean(row.name, 120);
                const values = { firstName: name.split(/\s+/)[0] || '', fullName: name, shopName: ctx.name, shopUrl: base, email: address, ...built.values };
                const hubFooter = (mode ?? engine.mode().mode) === 'engine';
                const mail = renderEmail(template, { kind, identity: ctx.identity, design: ctx.design, now, imageHosts: engine.status().emailConfig?.imageHosts || null, hubFooter, values });
                if (!mail.check.ok)
                    throw codeError('quality', `the mail does not pass the quality check (${mail.check.errors.map((e) => e.code || e).join(', ')})`);
                return {
                    payload: {
                        to: { email: address, ...(name ? { name } : {}) },
                        subject: mail.subject,
                        html: mail.html,
                        text: mail.text,
                        consent,
                        sender: ctx.identity,
                    },
                };
            },
            sent(intent) {
                const address = normalizeCustomerEmail(intent.email);
                if (address)
                    own.sent(address, intent);
            },
        };
    }

    for (const kind of Object.keys(KINDS))
        engine.registerRenderer(kind, rendererFor(kind));

    /* ------------------------------------------------------------------ triggers */

    /** A contact became eligible: the welcome row (a confirmed sign-up now, a box form without confirmation 5 minutes later). */
    function onConsentChanged(data, now = clock()) {
        if (data?.to !== 'eligible')
            return 0;
        const source = clean(data.source, 40);
        if (source !== 'doi-confirmed' && source !== 'form-label')
            return 0;
        if (!settings().welcome.enabled)
            return 0;
        const address = normalizeCustomerEmail(data.email);
        const row = address ? customers.get(address) : null;
        if (!row || automationsOf(row).welcomeSentAt)
            return 0;
        const dueAt = source === 'doi-confirmed' ? now : now + AUTOMATION_DEFAULTS.welcomeDelayMinutes * 60_000;
        return addRows([newRow({ id: idFor('wel_', address), kind: 'welcome', email: address, dueAt, now })]);
    }

    /** review.request_due { orderId, productIds }: the review request row of that order, due now. */
    function onReviewDue(data, now = clock()) {
        if (!settings().reviewRequest.enabled)
            return 0;
        const orderId = clean(data?.orderId, 80);
        const order = orderId ? store.getOrderById(orderId) : null;
        const address = normalizeCustomerEmail(order?.customerEmail);
        if (!order || !address)
            return 0;
        const productIds = Array.isArray(data.productIds) ? [...new Set(data.productIds.map((id) => clean(id, 80)).filter(Boolean))].slice(0, 50) : [];
        return addRows([newRow({ id: idFor('rr_', orderId), kind: 'review-request', email: address, dueAt: now, now, extra: { orderId, productIds } })]);
    }

    /**
     * The daily win-back pass (10:00 Oslo, under the email lease): customers whose last order is
     * `afterDays` old get one row each, oldest first, at most maxPerDay a day. Resolves { created }.
     */
    async function runWinback({ now = clock(), held = null } = {}) {
        if (!emailState.active())
            return { created: 0, reason: 'inactive' };
        const cfg = settings().winback;
        if (!cfg.enabled)
            return { created: 0, reason: 'disabled' };
        if (!(await featureOn(AUTOMATION_KINDS.winback.feature)))
            return { created: 0, reason: 'feature_off' };
        const day = zonedDate(now, 'Europe/Oslo');
        const rows = readIntents(dataPath).items;
        const createdToday = rows.filter((row) => row?.kind === 'winback' && zonedDate(Date.parse(row.createdAt || '') || 0, 'Europe/Oslo') === day).length;
        const room = (Number(cfg.maxPerDay) || AUTOMATION_DEFAULTS.winbackMaxPerDay) - createdToday;
        if (room <= 0)
            return { created: 0, reason: 'max_per_day' };
        const repeatMs = repeatAfterDays() * DAY_MS;
        const recent = new Set(rows.filter((row) => row?.kind === 'winback' && now - (Date.parse(row.createdAt || '') || 0) < repeatMs).map((row) => clean(row.email, 320).toLowerCase()));
        const inRecovery = new Set(rows.filter((row) => row?.kind === 'cart-recovery' && OPEN_STATUSES.includes(row.status)).map((row) => clean(row.email, 320).toLowerCase()));
        const cutoff = now - cfg.afterDays * DAY_MS;
        const audience = customers.all()
            .filter((row) => {
                const last = Date.parse(row.lastOrderAt || '');
                if (!row.orderIds.length || !Number.isFinite(last) || last > cutoff)
                    return false;
                if (recent.has(row.email) || inRecovery.has(row.email) || !consentFor(row, 'winback'))
                    return false;
                return !KINDS.winback.alreadySent(row, null, now);
            })
            .sort((a, b) => String(a.lastOrderAt).localeCompare(String(b.lastOrderAt)))
            .slice(0, room);
        const created = addRows(audience.map((row) => newRow({ id: idFor('wb_', `${row.email}:${day}`), kind: 'winback', email: row.email, dueAt: now, now })), held);
        return { created };
    }

    events.subscribe?.('email-automations', {
        types: ['customer.consent_changed', 'review.request_due'],
        handle: (event) => {
            if (!emailState.active())
                return;
            const run = event.type === 'review.request_due' ? onReviewDue : onConsentChanged;
            emailState.track(Promise.resolve().then(() => run(event.data || {})));
        },
    });
    // The 10:00 slot gets its handler only once win-back is switched on (checked now, on every tick and
    // after an owner's change), so a site without win-back keeps its daily slots idle.
    let dailyRegistered = false;
    function ensureDaily() {
        if (dailyRegistered || !settings().winback.enabled)
            return false;
        dailyRegistered = true;
        engine.registerDaily('10:00', ({ now, held }) => runWinback({ now, held }));
        return true;
    }
    ensureDaily();
    engine.onTick?.(() => ensureDaily());

    /* ------------------------------------------------------------------ admin view */

    /** The settings part of an automation with its defaults filled in. */
    function settingsFor(key) {
        const s = settings();
        if (key === 'welcome')
            return { enabled: s.welcome.enabled, discount: s.welcome.discount, delayMinutesWithoutConfirmation: AUTOMATION_DEFAULTS.welcomeDelayMinutes };
        if (key === 'winback')
            return { enabled: s.winback.enabled, afterDays: s.winback.afterDays, maxPerDay: s.winback.maxPerDay ?? AUTOMATION_DEFAULTS.winbackMaxPerDay, repeatAfterDays: s.winback.repeatAfterDays ?? AUTOMATION_DEFAULTS.winbackRepeatAfterDays, discount: s.winback.discount ?? null };
        return { enabled: s.reviewRequest.enabled, googleReviewUrl: s.reviewRequest.googleReviewUrl || '', maxProducts: AUTOMATION_DEFAULTS.reviewMaxProducts };
    }

    /** { key, settings, counts: { open, sent, stopped, paused } } of one automation. */
    function view(key) {
        const kind = KIND_OF_KEY[key];
        const counts = { open: 0, sent: 0, stopped: 0, paused: 0 };
        for (const row of readIntents(dataPath).items) {
            if (row?.kind !== kind)
                continue;
            if (row.status === 'paused')
                counts.paused += 1;
            else if (OPEN_STATUSES.includes(row.status))
                counts.open += 1;
            else if (row.status === 'done')
                counts.sent += 1;
            else
                counts.stopped += 1;
        }
        return { key, settings: settingsFor(key), counts };
    }

    return { runWinback, ensureDaily, onConsentChanged, onReviewDue, view, settingsFor, consentFor, rendererFor };
}
