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
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { completeLines, createJsonlFile } from './jsonl-file.js';
import { zonedDate } from './scheduler.js';

export const ENFORCEMENT_MODES = Object.freeze(['off', 'log', 'on']);
export const DEFAULT_ENFORCEMENT = 'log';
export const ROUTE_CLASSES = Object.freeze(['core', 'retained']);
export const BLOCK_LINES_PER_DAY = 500;
const LINES_PER_DAY = BLOCK_LINES_PER_DAY;
const DAYS_KEPT = 14;
const TOP_MAX = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Own lines between two counts of today's lines in the file (what another process wrote meanwhile). */
const RECOUNT_EVERY = 50;
/** Tail of the line file read to count today's lines (500 lines are about 60 KB). */
const COUNT_TAIL_BYTES = 256 * 1024;

/** Every route of the CMS router and what it needs. Append a row with every new route. */
export const ROUTE_FEATURES = Object.freeze({
    // Configuration, features, sign-in and the hub link.
    'GET /config': 'core',
    'GET /features': 'core',
    'GET /features/public': 'core',
    'GET /site-profile': 'social.profiles',
    'PUT /features': 'core',
    'GET /hub-enroll-proof': 'core',
    'GET /capabilities': 'core',
    'GET /health': 'core',
    'POST /_test/tick': 'core',
    'GET /admin/local-open': 'core',
    'GET /admin/local-session': 'core',
    'GET /admin/sso': 'core',
    'GET /admin/audit': 'core',
    'POST /admin/login': 'core',
    'GET /admin/me': 'core',
    'PUT /admin/me': 'core',
    'GET /admin/settings/general': 'core',
    'PUT /admin/settings/general': 'core',
    'GET /admin/settings/integrations': 'integrations.scripts',
    'PUT /admin/settings/integrations': 'integrations.scripts',
    'GET /admin/settings/integrations/meta': 'integrations.metaCapi',
    'PUT /admin/settings/integrations/meta': 'integrations.metaCapi',
    'GET /admin/settings/integrations/meta/deliveries': 'integrations.metaCapi',
    'POST /admin/settings/integrations/meta/test': 'integrations.metaCapi',
    'GET /admin/webhooks': 'integrations.webhooks',
    'POST /admin/webhooks': 'integrations.webhooks',
    'GET /admin/webhooks/deliveries': 'integrations.webhooks',
    'POST /admin/webhooks/deliveries/:id/redeliver': 'integrations.webhooks',
    'PATCH /admin/webhooks/:id': 'integrations.webhooks',
    'DELETE /admin/webhooks/:id': 'integrations.webhooks',
    'POST /admin/webhooks/:id/rotate-secret': 'integrations.webhooks',
    'POST /admin/webhooks/:id/test': 'integrations.webhooks',
    'GET /admin/settings/consent': 'site.consent',
    'PUT /admin/settings/consent': 'site.consent',
    'GET /admin/about': 'core',
    'GET /admin/content-types': 'content',
    'PUT /admin/content-types': 'content',
    'GET /content/:type': 'content',
    'GET /content/:type/:id': 'content',
    'GET /admin/content/:type': 'content',
    'POST /admin/content/:type': 'content',
    'PUT /admin/content/:type/:id': 'content',
    'DELETE /admin/content/:type/:id': 'content',
    'GET /admin/dashboard': 'core',
    'POST /admin/dashboard/dismiss': 'core',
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
    'GET /forms/ts': 'forms',
    'GET /site-hydrator.js': 'core',
    'GET /content-runtime.js': 'content',
    'GET /commerce-runtime.js': 'core',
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
    // The email engine. Opt-out hints and the opt-out mirror stay open whatever is switched on:
    // an opt-out must reach the site and the hub's record even after email is turned off.
    'POST /email/tick': 'email',
    'POST /email/hub-event': 'retained',
    'GET /email/suppressions': 'retained',
    'GET /email/settings': 'email',
    'PUT /email/settings': 'email',
    'GET /email/owner-recipients': 'email',
    'PUT /email/owner-recipients': 'email',
    'POST /email/reconnect': 'email',
    'POST /email/test': 'email',
    'GET /email/status': 'email',
    'GET /email/quota': 'email',
    'GET /email/recovery/intents': 'email.automations.abandonedCart',
    'GET /email/reports': 'email',
    // A link in mail already sent keeps working.
    'GET /email/c/:token': 'retained',
    'GET /email/outbox': 'email',
    'POST /email/_tick': 'core',
    // Templates, test mail and the double opt-in (server/email/routes.js, email-state.js).
    'POST /email/templates/reset/:key': 'email',
    'POST /email/templates/:id/preview': 'email',
    'POST /email/test-send': 'email',
    'GET /email/confirm': 'email',
    'POST /email/confirm': 'email',
    // A link in mail already sent keeps working: the unsubscribe stays open whatever is switched on.
    'POST /email/waitlist': 'shop.preorder',
    'GET /email/waitlist/unsubscribe': 'retained',
    'POST /email/waitlist/unsubscribe': 'retained',
    'GET /feeds/google-products.xml': 'seo.productFeed',
    'POST /email/signups/resume': 'email',
    // Automations and the privacy notice (server/email/automations.js, privacy.js).
    'GET /email/automations/:key': 'email.automations',
    'PUT /email/automations/:key': 'email.automations',
    // Campaigns (server/email/campaigns.js).
    'GET /email/campaigns': 'email.campaigns',
    'POST /email/campaigns': 'email.campaigns',
    'GET /email/campaigns/:id': 'email.campaigns',
    'PUT /email/campaigns/:id': 'email.campaigns',
    'DELETE /email/campaigns/:id': 'email.campaigns',
    'POST /email/campaigns/:id/preview': 'email.campaigns',
    'POST /email/campaigns/:id/send': 'email.campaigns',
    'POST /email/campaigns/:id/copy': 'email.campaigns',
    // Cancel only stops a send, so it stays available when campaigns are switched off.
    'POST /email/campaigns/:id/cancel': 'retained',
    'GET /email/campaigns/:id/results': 'email.campaigns',
    'GET /email/privacy-notice': 'email',
    // Personal data: an export or an erase must work whatever is switched on.
    'GET /admin/export/data': 'retained',
    'GET /admin/privacy/stores': 'retained',
    'POST /admin/privacy/export': 'retained',
    'POST /admin/privacy/erase': 'retained',
    'GET /admin/privacy/retention': 'retained',
    'GET /admin/privacy/access-log': 'retained',
    // Blog.
    'GET /posts': 'blog.posts',
    'GET /posts/taxonomy': 'blog.posts',
    'GET /posts/:slug': 'blog.posts',
    'GET /admin/posts': 'blog.posts',
    'POST /admin/posts': 'blog.posts',
    'PUT /admin/posts/:id': 'blog.posts',
    'DELETE /admin/posts/:id': 'blog.posts',
    'POST /admin/posts/:id/preview-link': 'blog.posts',
    'POST /admin/posts/:id/submit': 'blog.posts',
    'POST /admin/posts/:id/approve': 'blog.posts',
    'POST /admin/posts/:id/reject': 'blog.posts',
    'GET /admin/posts/:id/revisions': 'blog.posts',
    'POST /admin/posts/:id/revisions/:n/restore': 'blog.posts',
    'GET /admin/blog/auto': 'blog.autoPosts',
    'PUT /admin/blog/auto': 'blog.autoPosts',
    // Analytics. The first-party tracker runs on every site and its visits go to Asoldi whatever the
    // plan, so its two routes are core; the owner's analytics pages and settings need the key.
    'GET /analytics': 'analytics',
    'PUT /analytics': 'analytics',
    'POST /analytics/verify': 'analytics',
    'GET /analytics/public': 'analytics',
    'GET /analytics/collect.js': 'core',
    'POST /analytics/collect': 'core',
    'GET /consent-embeds.js': 'core',
    'GET /consent-runtime.js': 'core',
    // The generated legal pages (server/legal/routes.js).
    'GET /legal/:kind': 'core',
    'GET /admin/legal': 'site.legalPages',
    'PUT /admin/legal': 'site.legalPages',
    'POST /admin/legal/regenerate': 'site.legalPages',
    'GET /admin/legal/check': 'site.legalPages',
    'GET /admin/legal/:kind/versions/:n': 'site.legalPages',
    'GET /admin/legal/:kind/preview': 'site.legalPages',
    'POST /consent': 'core',
    'POST /attribution': 'core',
    'POST /consent/embeds': 'core',
    'GET /analytics/overview': 'analytics',
    // Catalog and products.
    'GET /admin/products': 'shop',
    'GET /catalog': 'shop',
    'GET /categories': 'shop',
    'POST /categories': 'shop',
    'PUT /categories/:id': 'shop',
    'DELETE /categories/:id': 'shop',
    'GET /collections': 'shop',
    'GET /collections/admin/list': 'shop',
    'POST /collections': 'shop',
    'PUT /collections/:id': 'shop',
    'DELETE /collections/:id': 'shop',
    'GET /collections/:handle': 'shop',
    'GET /custom-fields': 'shop',
    'PUT /custom-fields': 'shop',
    'GET /products': 'shop',
    'GET /products/:id/handle-check': 'shop',
    'GET /products/:handleOrId': 'shop',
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
    'GET /discount/:code': 'shop.discounts',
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
    'GET /reviews': 'reviews.onsite',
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
    'GET /shop/admin/customers/export.csv': 'retained',
    'GET /shop/admin/customers/:id': 'retained',
    'GET /shop/admin/customers/:id/privacy': 'retained',
    'POST /shop/admin/customers/:id/export': 'retained',
    'POST /shop/admin/customers/:id/erase': 'retained',
    'PUT /shop/admin/customers/:id': 'shop',
    'GET /shop/admin/bookings': 'retained',
    'POST /shop/admin/bookings': 'shop.bookings',
    'PUT /shop/admin/bookings/:id': 'shop.bookings',
    'GET /shop/admin/subscriptions': 'retained',
    'POST /shop/admin/subscriptions/:id/cancel': 'retained',
    'GET /shop/admin/reviews': 'retained',
    'PUT /shop/admin/reviews/:id': 'reviews.onsite',
    // Regulated-category handling (server/regulated.js) and the Google reviews tab (server/reviews-google.js).
    'GET /admin/compliance': 'core',
    'POST /admin/compliance/claims-check': 'core',
    'PUT /admin/compliance/products/:id': 'core',
    'POST /admin/compliance/signoff': 'core',
    'GET /admin/reviews/google': 'reviews.google',
    'DELETE /shop/admin/reviews/:id': 'retained',
    'GET /shop/admin/checkouts': 'shop.checkout',
    'GET /shop/admin/reports': 'retained',
    'GET /shop/admin/reports/vat': 'retained',
    'GET /shop/admin/reports/orders.csv': 'retained',
    'POST /shop/admin/test-data/clear': 'shop',
    'GET /shop/admin/orders': 'retained',
    'POST /shop/admin/orders/bulk': 'shop',
    'GET /shop/admin/orders/print': 'retained',
    'POST /shop/admin/orders/import': 'shop',
    'GET /shop/admin/mode': 'retained',
    'PUT /shop/admin/mode': 'shop',
    'GET /shop/admin/products/export.csv': 'shop',
    'POST /shop/admin/products/import': 'shop',
    'GET /shop/admin/files': 'shop.digital',
    'POST /shop/admin/files': 'shop.digital',
    'DELETE /shop/admin/files/:file': 'retained',
    'GET /shop/admin/audit': 'core',
    'GET /change-requests': 'changeRequests',
    'POST /change-requests': 'changeRequests',
    'GET /wizard-runtime.js': 'forms.wizard',
    'GET /admin/wizards': 'forms.wizard',
    'PUT /admin/wizards/:id': 'forms.wizard',
    'GET /wizards/:id': 'forms.wizard',
    'POST /wizards/:id/submit': 'forms.wizard',
    // API keys for other systems (integrations.apiKeys). Off answers like any other feature that is off.
    'GET /v1/products': 'integrations.apiKeys',
    'PATCH /v1/products/:id/stock': 'integrations.apiKeys',
    'GET /v1/orders': 'integrations.apiKeys',
    'GET /v1/customers': 'integrations.apiKeys',
    'GET /admin/api-keys': 'integrations.apiKeys',
    'POST /admin/api-keys': 'integrations.apiKeys',
    'GET /admin/api-keys/access-log': 'integrations.apiKeys',
    'DELETE /admin/api-keys/:id': 'integrations.apiKeys',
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
 * (Europe/Oslo date) and written as a line, about 500 lines a day at most. The line count is taken
 * from the file itself (once a day per process and again every 50 own lines), so the cap holds
 * across restarts and across processes (each may add up to 49 lines between two counts). Counts
 * are kept in memory and merged into the daily file on flush() (a few seconds after a block, and
 * before each heartbeat). prune() (a daily job) keeps the lines of the last 14 days; appends and the
 * prune share a short lock (jsonl-file.js), so a line written during a prune is kept.
 * `appendLock` passes the lock options (tests).
 */
export function createFeatureBlocks({ dataPath, clock = () => Date.now(), log = console, flushDelayMs = 5000, appendLock = {} } = {}) {
    const linesPath = featureBlocksPath(dataPath);
    const lineFile = createJsonlFile(linesPath, appendLock);
    const dailyPath = featureBlocksDailyPath(dataPath);
    const pending = new Map(); // date -> { count, top: Map }
    /** Today's lines: `known` in the file at the last count, `since` written by this process after it. */
    let linesToday = { date: null, known: 0, since: 0 };
    let timer = null;

    /** The lines of a date in the file (read from its tail; lines are in time order). */
    function countLines(date) {
        let text;
        let fd = null;
        try {
            if (!existsSync(linesPath))
                return 0;
            fd = openSync(linesPath, 'r');
            const size = fstatSync(fd).size;
            const length = Math.min(size, COUNT_TAIL_BYTES);
            const buffer = Buffer.alloc(length);
            readSync(fd, buffer, 0, length, size - length);
            text = buffer.toString('utf8');
            if (length < size)
                text = text.slice(text.indexOf('\n') + 1);
        }
        catch {
            return 0;
        }
        finally {
            if (fd !== null)
                closeSync(fd);
        }
        const lines = text.split('\n');
        let n = 0;
        for (let i = lines.length - 1; i >= 0; i -= 1) {
            if (!lines[i].trim())
                continue;
            let at;
            try {
                at = Date.parse(JSON.parse(lines[i]).at);
            }
            catch {
                continue;
            }
            if (!Number.isFinite(at))
                continue;
            const day = zonedDate(at);
            if (day === date)
                n += 1;
            else if (day < date)
                break;
        }
        return n;
    }

    /** Whether one more line may be written today (counts the file when the day changes or every 50 lines). */
    function lineAllowed(date) {
        if (linesToday.date !== date)
            linesToday = { date, known: countLines(date), since: 0 };
        else if (linesToday.since >= RECOUNT_EVERY && linesToday.known + linesToday.since < LINES_PER_DAY)
            linesToday = { date, known: countLines(date), since: 0 };
        return linesToday.known + linesToday.since < LINES_PER_DAY;
    }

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
        if (lineAllowed(date)) {
            linesToday.since += 1;
            try {
                lineFile.append(JSON.stringify({ at: new Date(now).toISOString(), key, route, mode }));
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

    /**
     * Keep the lines of the last 14 days (and at most 14 x 500 lines). Lines another process adds
     * while this runs are kept (jsonl-file.js). Returns { kept, dropped }.
     */
    function prune({ now = clock() } = {}) {
        // Only the complete lines: a line being written right now belongs to the tail the rewrite keeps.
        const text = completeLines(lineFile.read());
        if (!text)
            return { kept: 0, dropped: 0 };
        const cutoff = zonedDate(now - (DAYS_KEPT - 1) * DAY_MS);
        const all = text.split('\n').filter((line) => line.trim());
        let kept = all.filter((line) => {
            try {
                const at = Date.parse(JSON.parse(line).at);
                return Number.isFinite(at) && zonedDate(at) >= cutoff;
            }
            catch {
                return false;
            }
        });
        if (kept.length > DAYS_KEPT * LINES_PER_DAY)
            kept = kept.slice(-DAYS_KEPT * LINES_PER_DAY);
        const dropped = all.length - kept.length;
        if (!dropped)
            return { kept: kept.length, dropped: 0 };
        try {
            if (!lineFile.rewrite(text, kept.map((line) => `${line}\n`).join('')))
                return { kept: all.length, dropped: 0 };
        }
        catch (error) {
            log.warn?.(`[cms] The feature block log could not be pruned (${error?.code || 'error'}).`);
            return { kept: all.length, dropped: 0 };
        }
        linesToday = { date: null, known: 0, since: 0 };
        return { kept: kept.length, dropped };
    }

    return { record, flush, daily, today, prune };
}

function wantsHtml(req) {
    const type = String(req.get?.('content-type') || '');
    if (req.method === 'POST' && /application\/x-www-form-urlencoded|multipart\/form-data/.test(type))
        return true;
    return req.method === 'GET' && typeof req.accepts === 'function' && req.accepts(['json', 'html']) === 'html';
}

const OFF_PAGE = '<!doctype html><meta charset="utf-8"><title>Ikke tilgjengelig</title><p>Ikke tilgjengelig.</p>';

/**
 * Guard for one site. `getConfig()` gives the (cached) hub config, `peekConfig()` the config at hand
 * without waiting (null when there is none yet), `isEffective(config, key)` the resolved tree's
 * answer, `blocks` the block log. Returns { middleware, requireFeature, check, decide }.
 *
 * Requests never wait for the hub: they are decided on the config at hand (memory, else the saved
 * answer). With none yet the default mode (log) applies: the request is served at once and the
 * check runs in the background when the config arrives. Jobs use check(), which may wait.
 */
export function createFeatureGuard({ getConfig, peekConfig = () => null, isEffective, blocks, log = console }) {
    /** { allowed, effective, mode } for a key and a config. Never throws (an error allows). */
    function decide(key, config, { route = `job ${key}`, record = true } = {}) {
        if (ROUTE_CLASSES.includes(key))
            return { allowed: true, effective: true, mode: null };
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

    /** { allowed, effective, mode } for a key now (waits for the config). Never throws (an error allows). */
    async function check(key, options = {}) {
        if (ROUTE_CLASSES.includes(key))
            return { allowed: true, effective: true, mode: null };
        let config;
        try {
            config = await getConfig();
        }
        catch {
            return { allowed: true, effective: true, mode: null };
        }
        return decide(key, config, options);
    }

    function peek() {
        try {
            return peekConfig() || null;
        }
        catch {
            return null;
        }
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
            const config = peek();
            if (!config) {
                // Nothing at hand yet: the default mode (log) serves the request; record once the config is in.
                next();
                void check(row.key, { route: row.route }).catch(() => { });
                return;
            }
            let allowed = true;
            try {
                allowed = decide(row.key, config, { route: row.route }).allowed;
            }
            catch (error) {
                log.warn?.(`[cms] Feature check for ${row.key} failed: ${error?.message || error}`);
            }
            if (allowed)
                return next();
            refuse(req, res, row.key);
        };
    }

    return {
        /** Router-level middleware: looks up ROUTE_FEATURES for every request. */
        middleware: guardFor((req) => routeFeatureFor(req.method, req.path)),
        /** Route-level middleware for one key. */
        requireFeature: (key) => guardFor((req) => ({ key, route: `${req.method} ${req.route?.path || req.path}` })),
        check,
        decide,
    };
}
