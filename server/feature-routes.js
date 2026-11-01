/**
 * Server-side feature enforcement.
 *
 * ROUTE_FEATURES names, for every route of the CMS router ('METHOD /path' as Express registers
 * it), the feature key that must be effective, or a class that is always allowed:
 *  - 'core': configuration, features, sign-in, users, capabilities, health, legal pages and
 *    runtimes that only serve what exists;
 *  - 'retained': what existing orders, bookings, subscriptions, downloads and personal data need
 *    whatever is switched on (payment returns and notices, refunds, documents, reports, reads and
 *    deletes).
 * test/feature-route-coverage.test.js fails on any route without a row.
 *
 * Modes come from the hub's `featureEnforcement` ('off' | 'log' | 'on', default 'log'):
 *  - off: nothing is checked;
 *  - log: a request whose feature is not effective is served as before and recorded in
 *    {dataPath}/cms/private/state/feature-blocks.jsonl, with a count per day for the heartbeat;
 *  - on:  it is refused: admin calls 403 { code: 'feature_off', key }, browser pages and form posts
 *    404 "Ikke tilgjengelig", other public calls 404 { code: 'feature_off' }.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { zonedDate } from './scheduler.js';

export const ENFORCEMENT_MODES = Object.freeze(['off', 'log', 'on']);
export const DEFAULT_ENFORCEMENT = 'log';
export const ROUTE_CLASSES = Object.freeze(['core', 'retained']);
const LINES_PER_DAY = 500;
const DAYS_KEPT = 14;
const TOP_MAX = 10;

/** Every route of the CMS router and what it needs. Append a row with every new route. */
export const ROUTE_FEATURES = Object.freeze({
    // Configuration, features, sign-in and the hub link.
    'GET /config': 'core',
    'GET /features': 'core',
    'GET /features/public': 'core',
    'PUT /features': 'core',
    'GET /hub-enroll-proof': 'core',
    'GET /capabilities': 'core',
    'POST /_test/tick': 'core',
    'GET /admin/local-open': 'core',
    'GET /admin/local-session': 'core',
    'GET /admin/sso': 'core',
    'GET /admin/audit': 'core',
    'POST /admin/login': 'core',
    'GET /admin/me': 'core',
    'POST /admin/change-password': 'core',
    'POST /auth/login': 'core',
    'GET /admin/users': 'core',
    'POST /admin/users': 'core',
    'PUT /admin/users/:id': 'core',
    'DELETE /admin/users/:id': 'core',
    // Site structure, runtimes and media.
    'GET /site': 'site',
    'GET /pages': 'site',
    'GET /forms': 'forms',
    'GET /content-pages': 'content',
    'GET /forms-runtime.js': 'forms',
    'GET /site-hydrator.js': 'core',
    'GET /content-runtime.js': 'content',
    'GET /site-editor-runtime.js': 'site.editor',
    'GET /site-edits/public': 'core',
    'GET /site-edits': 'site.editor',
    'PUT /site-edits/draft': 'site.editor',
    'POST /site-edits/publish': 'site.editor',
    'GET /site-edits/scan': 'site.editor',
    'GET /uploads/media-index.json': 'core',
    'USE /uploads': 'core',
    'POST /upload': 'site.media',
    'GET /media': 'site.media',
    'POST /media': 'site.media',
    'PATCH /media/:name': 'site.media',
    'DELETE /media/:name': 'site.media',
    // Forms, lists and email.
    'POST /forms/:id/submit': 'forms',
    'GET /submissions': 'retained',
    'PUT /submissions/:id': 'retained',
    'DELETE /submissions/:id': 'retained',
    'OPTIONS /leads': 'core',
    'POST /leads': 'forms.lists',
    'GET /leads': 'retained',
    'DELETE /leads/:id': 'retained',
    'GET /lists': 'forms.lists',
    'POST /lists': 'forms.lists',
    'GET /email-templates': 'email',
    'POST /email-templates': 'email',
    'PUT /email-templates/:id': 'email',
    'DELETE /email-templates/:id': 'email',
    'POST /email-templates/import': 'email',
    // Blog.
    'GET /posts': 'blog.posts',
    'GET /posts/:slug': 'blog.posts',
    'GET /admin/posts': 'blog.posts',
    'POST /admin/posts': 'blog.posts',
    'PUT /admin/posts/:id': 'blog.posts',
    'DELETE /admin/posts/:id': 'blog.posts',
    // Analytics.
    'GET /analytics': 'analytics',
    'PUT /analytics': 'analytics',
    'POST /analytics/verify': 'analytics',
    'GET /analytics/public': 'analytics',
    'GET /analytics/collect.js': 'analytics',
    'POST /analytics/collect': 'analytics',
    'GET /analytics/overview': 'analytics',
    // Catalog and products.
    'GET /catalog': 'shop',
    'GET /categories': 'shop',
    'POST /categories': 'shop',
    'PUT /categories/:id': 'shop',
    'DELETE /categories/:id': 'shop',
    'GET /products': 'shop',
    'POST /products': 'shop',
    'PUT /products/:id': 'shop',
    'DELETE /products/:id': 'shop',
    'GET /settings': 'shop',
    'PUT /settings': 'shop',
    'GET /shop/product/:id': 'shop',
    // Orders: existing ones stay readable and refundable.
    'GET /orders': 'retained',
    'GET /orders/stats': 'retained',
    'POST /orders': 'shop',
    'PUT /orders/:id': 'retained',
    'GET /orders/:id': 'retained',
    'POST /orders/:id/ship': 'shop',
    'POST /orders/:id/refund': 'retained',
    'POST /orders/:id/resend': 'retained',
    'POST /orders/:id/note': 'retained',
    'POST /orders/:id/cancel': 'retained',
    // Payments.
    'GET /payments': 'shop.payments',
    'PUT /payments': 'shop.payments',
    'POST /payments/stripe/connect': 'shop.payments.stripe',
    'POST /payments/paypal/connect': 'shop.payments.paypal',
    'POST /payments/disconnect': 'retained',
    // Cart and checkout.
    'GET /checkout': 'shop.checkout',
    'GET /shop/slots': 'shop.bookings',
    'POST /cart/add': 'shop.checkout',
    'POST /cart/update': 'shop.checkout',
    'POST /cart/remove': 'shop.checkout',
    'POST /cart/code': 'shop.discounts',
    'POST /cart/code/remove': 'shop.discounts',
    'POST /cart/giftcard': 'shop.giftcards',
    'POST /cart/giftcard/remove': 'shop.giftcards',
    'POST /cart/options': 'shop.checkout',
    'GET /cart': 'shop.checkout',
    'GET /cart/recover': 'shop.checkout',
    'GET /cart.json': 'shop.checkout',
    'POST /checkout': 'shop.checkout',
    'GET /checkout/return': 'retained',
    'GET /checkout/cancel': 'retained',
    'POST /checkout/notify': 'retained',
    // Customer accounts, downloads and the legal withdrawal form.
    'GET /account': 'shop.accounts',
    'POST /account/login': 'shop.accounts',
    'GET /account/verify': 'shop.accounts',
    'POST /account/verify': 'shop.accounts',
    'POST /account/logout': 'shop.accounts',
    'GET /account/orders/:number': 'shop.accounts',
    'GET /account/bookings/:id.ics': 'shop.bookings',
    'POST /account/bookings/:id/cancel': 'retained',
    'POST /account/subscriptions/:id/cancel': 'retained',
    'GET /downloads/:token': 'retained',
    'GET /angreskjema': 'core',
    'POST /angreskjema': 'core',
    'POST /reviews': 'reviews.onsite',
    // Shop admin.
    'GET /shop/admin/overview': 'shop',
    'GET /shop/admin/settings': 'shop',
    'PUT /shop/admin/settings': 'shop',
    'GET /shop/admin/discounts': 'shop.discounts',
    'POST /shop/admin/discounts': 'shop.discounts',
    'PUT /shop/admin/discounts/:id': 'shop.discounts',
    'DELETE /shop/admin/discounts/:id': 'shop.discounts',
    'GET /shop/admin/giftcards': 'shop.giftcards',
    'POST /shop/admin/giftcards': 'shop.giftcards',
    'PUT /shop/admin/giftcards/:id': 'shop.giftcards',
    'GET /shop/admin/customers': 'retained',
    'GET /shop/admin/customers/:id': 'retained',
    'PUT /shop/admin/customers/:id': 'shop',
    'GET /shop/admin/bookings': 'retained',
    'POST /shop/admin/bookings': 'shop.bookings',
    'PUT /shop/admin/bookings/:id': 'shop.bookings',
    'GET /shop/admin/subscriptions': 'retained',
    'POST /shop/admin/subscriptions/:id/cancel': 'retained',
    'GET /shop/admin/reviews': 'retained',
    'PUT /shop/admin/reviews/:id': 'reviews.onsite',
    'DELETE /shop/admin/reviews/:id': 'retained',
    'GET /shop/admin/checkouts': 'shop.checkout',
    'GET /shop/admin/reports': 'retained',
    'GET /shop/admin/reports/vat': 'retained',
    'GET /shop/admin/reports/orders.csv': 'retained',
    'POST /shop/admin/test-data/clear': 'shop',
    'GET /shop/admin/products/export.csv': 'shop',
    'POST /shop/admin/products/import': 'shop',
    'GET /shop/admin/files': 'shop.digital',
    'POST /shop/admin/files': 'shop.digital',
    'DELETE /shop/admin/files/:file': 'retained',
    'GET /shop/admin/audit': 'core',
});

function compile(pattern) {
    const source = pattern
        .split(/(:[A-Za-z_][A-Za-z0-9_]*)/)
        .map((part) => (part.startsWith(':') ? '([^/]+?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('');
    return new RegExp(`^${source}\\/?$`, 'i');
}

const COMPILED = Object.entries(ROUTE_FEATURES)
    .filter(([route]) => !route.startsWith('USE '))
    .map(([route, key]) => {
        const [method, path] = route.split(' ');
        return { route, method, path, key, re: compile(path), params: (path.match(/:/g) || []).length };
    })
    // Static paths before parameter paths, so /orders/stats never reads as /orders/:id.
    .sort((a, b) => a.params - b.params);

/** The row for a request ({ route, key }), or null when no row matches. HEAD is checked as GET. */
export function routeFeatureFor(method, path) {
    const m = String(method || '').toUpperCase() === 'HEAD' ? 'GET' : String(method || '').toUpperCase();
    const p = String(path || '/');
    for (const row of COMPILED) {
        if (row.method === m && row.re.test(p))
            return { route: row.route, key: row.key };
    }
    for (const [route, key] of Object.entries(ROUTE_FEATURES)) {
        if (!route.startsWith('USE '))
            continue;
        const prefix = route.slice(4);
        if (p === prefix || p.startsWith(`${prefix}/`))
            return { route, key };
    }
    return null;
}

/** 'off' | 'log' | 'on' from a hub config (default 'log'). */
export function enforcementMode(config) {
    const mode = String(config?.featureEnforcement || '').trim().toLowerCase();
    return ENFORCEMENT_MODES.includes(mode) ? mode : DEFAULT_ENFORCEMENT;
}

/** {dataPath}/cms/private/state/feature-blocks.jsonl */
export function featureBlocksPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'feature-blocks.jsonl');
}

/** {dataPath}/cms/private/state/feature-blocks-daily.json: { days: { 'YYYY-MM-DD': { count, top: { 'key route': n } } } } */
export function featureBlocksDailyPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'state', 'feature-blocks-daily.json');
}

/**
 * Block log for one site: each would-block (log mode) or block (on mode) is counted per day
 * (Europe/Oslo date) and written as a line, at most 500 lines a day. Counts are kept in memory and
 * merged into the daily file on flush() (a few seconds after a block, and before each heartbeat).
 */
export function createFeatureBlocks({ dataPath, clock = () => Date.now(), log = console, flushDelayMs = 5000 } = {}) {
    const linesPath = featureBlocksPath(dataPath);
    const dailyPath = featureBlocksDailyPath(dataPath);
    const pending = new Map(); // date -> { count, top: Map }
    const linesToday = { date: null, count: 0 };
    let timer = null;

    function readDaily() {
        try {
            const raw = existsSync(dailyPath) ? JSON.parse(readFileSync(dailyPath, 'utf8')) : {};
            return raw && typeof raw.days === 'object' && raw.days ? raw.days : {};
        }
        catch {
            return {};
        }
    }

    function flush() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        if (!pending.size)
            return;
        try {
            const days = readDaily();
            for (const [date, row] of pending) {
                const day = days[date] || { count: 0, top: {} };
                day.count += row.count;
                for (const [name, n] of row.top)
                    day.top[name] = (day.top[name] || 0) + n;
                days[date] = day;
            }
            const keep = Object.keys(days).sort().slice(-DAYS_KEPT);
            writeJsonAtomic(dailyPath, { days: Object.fromEntries(keep.map((date) => [date, days[date]])) });
            pending.clear();
        }
        catch (error) {
            log.warn?.(`[cms] Feature block counts could not be saved (${error?.code || 'error'}).`);
        }
    }

    /** Count one block: { key, route, mode }. */
    function record({ key, route, mode }) {
        const now = clock();
        const date = zonedDate(now);
        const row = pending.get(date) || { count: 0, top: new Map() };
        row.count += 1;
        const name = `${key} ${route}`;
        row.top.set(name, (row.top.get(name) || 0) + 1);
        pending.set(date, row);
        if (linesToday.date !== date) {
            linesToday.date = date;
            linesToday.count = 0;
        }
        if (linesToday.count < LINES_PER_DAY) {
            linesToday.count += 1;
            try {
                mkdirSync(join(String(dataPath || ''), 'cms', 'private', 'state'), { recursive: true });
                appendFileSync(linesPath, `${JSON.stringify({ at: new Date(now).toISOString(), key, route, mode })}\n`);
            }
            catch { /* counted in memory anyway */ }
        }
        if (!timer && flushDelayMs > 0) {
            timer = setTimeout(flush, flushDelayMs);
            timer.unref?.();
        }
    }

    /** The heartbeat rows: [{ date, count, top: [{ key, route, count }] }], oldest first, at most 14 days. */
    function daily() {
        flush();
        const days = readDaily();
        return Object.keys(days).sort().slice(-DAYS_KEPT).map((date) => ({
            date,
            count: Number(days[date]?.count) || 0,
            top: Object.entries(days[date]?.top || {})
                .sort((a, b) => b[1] - a[1])
                .slice(0, TOP_MAX)
                .map(([name, count]) => {
                    const at = name.indexOf(' ');
                    return { key: name.slice(0, at), route: name.slice(at + 1), count };
                }),
        }));
    }

    /** Today's count (memory and file). */
    function today() {
        const date = zonedDate(clock());
        return (Number(readDaily()[date]?.count) || 0) + (pending.get(date)?.count || 0);
    }

    return { record, flush, daily, today };
}

function wantsHtml(req) {
    const type = String(req.get?.('content-type') || '');
    if (req.method === 'POST' && /application\/x-www-form-urlencoded|multipart\/form-data/.test(type))
        return true;
    return req.method === 'GET' && typeof req.accepts === 'function' && req.accepts(['json', 'html']) === 'html';
}

const OFF_PAGE = '<!doctype html><meta charset="utf-8"><title>Ikke tilgjengelig</title><p>Ikke tilgjengelig.</p>';

/**
 * Guard for one site. `getConfig()` gives the (cached) hub config, `isEffective(config, key)` the
 * resolved tree's answer, `blocks` the block log. Returns { middleware, requireFeature, check }.
 */
export function createFeatureGuard({ getConfig, isEffective, blocks, log = console }) {
    /** { allowed, effective, mode } for a key now. Never throws (an error allows). */
    async function check(key, { route = `job ${key}`, record = true } = {}) {
        if (ROUTE_CLASSES.includes(key))
            return { allowed: true, effective: true, mode: null };
        let config;
        try {
            config = await getConfig();
        }
        catch {
            return { allowed: true, effective: true, mode: null };
        }
        const mode = enforcementMode(config);
        let effective;
        try {
            effective = isEffective(config, key);
        }
        catch (error) {
            log.warn?.(`[cms] Feature check for ${key} failed: ${error?.message || error}`);
            return { allowed: true, effective: true, mode };
        }
        if (effective || mode === 'off')
            return { allowed: true, effective, mode };
        if (record)
            blocks.record({ key, route, mode });
        return { allowed: mode !== 'on', effective, mode };
    }

    function refuse(req, res, key) {
        const auth = String(req.get?.('authorization') || '');
        if (auth.startsWith('Bearer ')) {
            res.status(403).json({ code: 'feature_off', key, message: 'Denne funksjonen er ikke aktivert.' });
            return;
        }
        if (wantsHtml(req)) {
            res.status(404).type('html').send(OFF_PAGE);
            return;
        }
        res.status(404).json({ code: 'feature_off', message: 'Not available' });
    }

    function guardFor(resolveKey) {
        return (req, res, next) => {
            const row = resolveKey(req);
            if (!row || ROUTE_CLASSES.includes(row.key))
                return next();
            check(row.key, { route: row.route }).then(({ allowed }) => {
                if (allowed)
                    return next();
                refuse(req, res, row.key);
            }, () => next()).catch((error) => {
                if (!res.headersSent)
                    next(error);
            });
        };
    }

    return {
        /** Router-level middleware: looks up ROUTE_FEATURES for every request. */
        middleware: guardFor((req) => routeFeatureFor(req.method, req.path)),
        /** Route-level middleware for one key. */
        requireFeature: (key) => guardFor((req) => ({ key, route: `${req.method} ${req.route?.path || req.path}` })),
        check,
    };
}
