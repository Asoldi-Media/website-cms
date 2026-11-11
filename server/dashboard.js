/**
 * The admin dashboard (#/home): a setup checklist, web-order numbers, and what needs attention.
 *
 *   GET  /admin/dashboard           { checklist, kpis, todos, recentOrders, dismissed }
 *   POST /admin/dashboard/dismiss   { id } hides one checklist item for good
 *
 * The numbers come from the same sales report as /shop/admin/reports for the same window (the last
 * 30 days), so this screen never contradicts the reports page. The module reads through the
 * `sources` it is given and writes only its own small state file, {dataPath}/cms/private/state/dashboard.json.
 *
 * A checklist item shows only when the feature it belongs to is effective, and some rules also look
 * at the data: a shop that only offers pickup has no shipping item.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { zonedDate } from './scheduler.js';
import { productVariants, variantStockQty } from './shop/product.js';
import { parseRange, salesReport } from './shop/reports.js';

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;
const RECENT_ORDERS = 5;
const CHECKLIST_IDS = Object.freeze(['seller', 'payments', 'shipping', 'legal', 'testOrder', 'analytics', 'reviewsGoogle', 'firstPost', 'content', 'password', 'socialProfiles']);

/** {dataPath}/cms/private/state/dashboard.json */
export function dashboardStatePath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'dashboard.json');
}

/** The checklist item ids, in the order they are shown. */
export function checklistIds() {
    return [...CHECKLIST_IDS];
}

function readState(dataPath) {
    try {
        const file = dashboardStatePath(dataPath);
        const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
        const dismissed = Array.isArray(raw?.dismissed) ? raw.dismissed.filter((id) => CHECKLIST_IDS.includes(id)) : [];
        return { dismissed: [...new Set(dismissed)] };
    }
    catch {
        return { dismissed: [] };
    }
}

const text = (value) => String(value ?? '').trim();

/** True when every enabled shipping method of the shop is pickup (or there is none to set up). */
export function pickupOnly(settings) {
    const methods = (settings?.shipping?.zones || []).flatMap((zone) => zone.methods || []).filter((method) => method.enabled !== false);
    return methods.length > 0 && methods.every((method) => method.type === 'pickup');
}

/**
 * The dashboard of one site.
 * @param {object} options
 * @param {string} options.dataPath
 * @param {() => number} [options.clock]
 * @param {object} options.sources read-only views, all functions:
 *   shopSettings(), readyProviders() (async), editedAt() ({ section: iso }), orders() (real orders in the shop shape),
 *   allOrders() (stored rows, tests included), analytics() ({ measurementId }), pageviews(fromMs, toMs), reviews() ({ googlePlaceId }),
 *   social() (map of profile urls), legal() ({ mode, termsUrl, privacyUrl, cookiesUrl }), posts(), contentTypes() ([{ id, enabled, entries }]),
 *   passwordPending(), todos() (counts that need no data of their own: toShip, unpaid, unreadMessages, pendingReviews, lowStock, openChangeRequests)
 */
export function createDashboard({ dataPath, clock = () => Date.now(), sources = {} } = {}) {
    const call = (name, fallback) => {
        try {
            const fn = sources[name];
            return typeof fn === 'function' ? fn() : fallback;
        }
        catch {
            return fallback;
        }
    };

    function items({ settings, providers, effective, editedAt }) {
        const legal = call('legal', {}) || {};
        const social = call('social', {}) || {};
        const analytics = call('analytics', {}) || {};
        const posts = call('posts', []) || [];
        const contentTypes = call('contentTypes', []) || [];
        const seller = settings?.seller || {};
        const wants = (feature) => !feature || effective(feature);
        // A step the admin has no page for stays out unless the caller supplies its data.
        const has = (name) => typeof sources[name] === 'function';
        const rows = [
            { id: 'seller', feature: 'shop', href: '#/settings/store', done: Boolean(text(seller.legalName) && text(seller.orgNumber) && text(seller.email)) },
            { id: 'payments', feature: 'shop.payments', href: '#/settings/payments', done: providers.length > 0 },
            { id: 'shipping', feature: 'shop.shipping', href: '#/settings/shipping', done: Boolean(editedAt['shop.shipping']), skip: pickupOnly(settings) },
            { id: 'legal', feature: 'shop', href: '#/settings/legal', skip: !has('legal'), done: legal.mode === 'generated' || (legal.mode === 'external' && Boolean(text(legal.termsUrl) && text(legal.privacyUrl) && text(legal.cookiesUrl))) },
            { id: 'testOrder', feature: 'shop.checkout', href: '#/settings/test', done: (call('allOrders', []) || []).some((order) => order?.test) },
            { id: 'analytics', feature: 'analytics', href: '#/analytics', done: Boolean(text(analytics.measurementId)) || (call('pageviewTotal', 0) || 0) > 0 },
            { id: 'reviewsGoogle', feature: 'reviews', href: '#/reviews', skip: !has('reviews'), done: Boolean(text((call('reviews', {}) || {}).googlePlaceId)) },
            { id: 'firstPost', feature: 'blog.posts', href: '#/blog', done: posts.some((post) => post?.status === 'published' && !post?.test && !/^test\b/i.test(text(post?.title))) },
            { id: 'content', feature: 'content', href: '#/settings/features', done: contentTypes.filter((type) => type.enabled).every((type) => (type.entries || 0) > 0), skip: !contentTypes.some((type) => type.enabled) },
            { id: 'password', feature: null, href: '#/settings/staff', done: !call('passwordPending', false) },
            { id: 'socialProfiles', feature: null, href: '#/settings/general', skip: !has('social'), done: Object.values(social).some((url) => text(url)) },
        ];
        return rows.filter((row) => !row.skip && wants(row.feature)).map(({ id, feature, href, done }) => ({ id, done, href, ...(feature ? { feature } : {}) }));
    }

    /** Build the dashboard for a signed-in admin. `effective(key)` says whether a feature is on. */
    async function build({ effective = () => true } = {}) {
        const now = clock();
        const settings = call('shopSettings', null);
        const shopOn = effective('shop');
        let providers = [];
        if (shopOn) {
            try {
                providers = (await sources.readyProviders?.()) || [];
            }
            catch {
                providers = [];
            }
        }
        const editedAt = call('editedAt', {}) || {};
        const state = readState(dataPath);
        const checklist = items({ settings, providers, effective, editedAt }).filter((item) => !state.dismissed.includes(item.id));

        const orders = shopOn ? call('orders', []) || [] : [];
        const range = parseRange({ from: new Date(now - WINDOW_DAYS * DAY_MS).toISOString(), to: new Date(now).toISOString() });
        const report = salesReport(orders, { from: now - WINDOW_DAYS * DAY_MS, to: now });
        // "Today" is the shop's day in Norwegian time, as the rest of the admin shows it.
        const todayKey = zonedDate(now);
        const sameDay = (order) => {
            const at = Date.parse(order.purchasedAt || '');
            // Only orders from the last two days can be today's; the date formatter runs for those alone.
            return Number.isFinite(at) && at > now - 2 * DAY_MS && at <= now + DAY_MS && zonedDate(at) === todayKey;
        };
        const today = salesReport(orders.filter(sameDay), { from: 0, to: now });
        const visitors = new Set();
        let pageviews = 0;
        if (effective('analytics')) {
            try {
                for (const row of sources.pageviews?.(range.from, range.to) || []) {
                    if (row.type && row.type !== 'pageview')
                        continue;
                    pageviews += 1;
                    if (row.visitorId)
                        visitors.add(row.visitorId);
                }
            }
            catch { /* the numbers stay zero */ }
        }
        const kpis = {
            label: 'web',
            webOrdersToday: today.orders,
            webOrders30d: report.orders,
            webRevenue30dMinor: report.grossMinor,
            visitors30d: visitors.size || pageviews,
            conversionRate30d: visitors.size && report.orders ? Math.round((report.orders / visitors.size) * 10000) / 100 : 0,
        };
        const todos = { toShip: 0, unpaid: 0, unreadMessages: 0, pendingReviews: 0, pendingPosts: 0, lowStock: 0, scheduledPosts: 0, openChangeRequests: 0, ...(call('todos', {}) || {}) };
        const newer = (a, b) => String(b.purchasedAt || '').localeCompare(String(a.purchasedAt || ''));
        const recent = [];
        for (const order of orders) {
            if (!order?.number)
                continue;
            if (recent.length === RECENT_ORDERS && newer(order, recent[RECENT_ORDERS - 1]) >= 0)
                continue;
            recent.push(order);
            recent.sort(newer);
            recent.length = Math.min(recent.length, RECENT_ORDERS);
        }
        const recentOrders = recent
            .map((order) => ({ id: order.id, number: order.number, totalMinor: order.totalMinor, currency: order.currency || settings?.currency || 'nok', at: order.purchasedAt || '', paymentStatus: order.paymentStatus || '' }));
        return { currency: String(settings?.currency || 'nok').toUpperCase(), checklist, kpis, todos, recentOrders, dismissed: state.dismissed };
    }

    /** Hide one checklist item. Returns { ok, dismissed } or { ok: false } for an id that is not an item. */
    function dismiss(id) {
        const key = text(id);
        if (!CHECKLIST_IDS.includes(key))
            return { ok: false, dismissed: readState(dataPath).dismissed };
        const state = readState(dataPath);
        if (!state.dismissed.includes(key))
            state.dismissed.push(key);
        writeJsonAtomic(dashboardStatePath(dataPath), { dismissed: state.dismissed, updatedAt: new Date(clock()).toISOString() });
        return { ok: true, dismissed: state.dismissed };
    }

    return { build, dismiss };
}

/** The number of product variants at or below their low-stock level (the same rule as the shop overview). */
export function lowStockCount(products, settings) {
    let count = 0;
    for (const product of products || []) {
        for (const variant of productVariants(product)) {
            const qty = variantStockQty(product, variant);
            const threshold = typeof product.lowStockAt === 'number' ? product.lowStockAt : settings?.checkout?.lowStockAt ?? 3;
            if (typeof qty === 'number' && qty <= threshold)
                count += 1;
        }
    }
    return count;
}
