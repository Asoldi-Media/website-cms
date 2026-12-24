/**
 * `/api/cms/v1` for a key issued under integrations.apiKeys, and the owner routes that issue keys.
 *
 * Bearer only: the key is never read from the query string, and these routes do not use cookies.
 * While the feature is not effective the answer is the same one other features give when they are off.
 * Stock changes go through server/shop/stock.js, so stock.changed and stock.low fire as they do for an admin edit.
 */
import { eligibility } from './email/email-state.js';
import { clientIp } from './login-limiter.js';
import { requireOwner } from './ranks.js';
import { productVariants, publicCommerce, variantStockQty } from './shop/product.js';
import { createApiKeys } from './integrations/api-keys.js';

const FEATURE_KEY = 'integrations.apiKeys';
const QUERY_NAMES = new Set(['key', 'api_key', 'apikey', 'access_token', 'token']);
const ORDER_PAYMENTS = new Set(['paid', 'partially_refunded', 'refunded']);
const AUTH_FAIL_LIMIT = 30;
const AUTH_FAIL_WINDOW_MS = 60_000;
const AUTH_FAIL_MAX_KEYS = 1024;

function fail(res, status, code, message) {
    res.status(status).json({ error: { code, message } });
}

function authHeader(req) {
    return String(req.get?.('authorization') || '').trim();
}

/** RFC 7235: the scheme is case-insensitive. The credential is the rest of the header. */
function bearer(req) {
    const match = /^Bearer\s+(\S.*)$/i.exec(authHeader(req));
    return match ? match[1].trim() : '';
}

function hasBearer(req) {
    return /^Bearer\s+\S/i.test(authHeader(req));
}

/** Same answer the feature guard gives a Bearer call, or a public call, when a feature is off. */
function featureOff(req, res) {
    if (hasBearer(req)) {
        res.status(403).json({ code: 'feature_off', key: FEATURE_KEY, message: 'Denne funksjonen er ikke aktivert.' });
        return;
    }
    res.status(404).json({ code: 'feature_off', message: 'Not available' });
}

/** A key in the query string is refused, even when the Authorization header is also set. */
function queryCarriesKey(req) {
    const query = req.query && typeof req.query === 'object' ? req.query : {};
    for (const [name, value] of Object.entries(query)) {
        if (QUERY_NAMES.has(String(name).toLowerCase()) && String(value ?? '') !== '')
            return true;
        if (String(value ?? '').includes('cmsk_'))
            return true;
    }
    return false;
}

function cmp(a, b) {
    if (a < b)
        return -1;
    if (a > b)
        return 1;
    return 0;
}

function byUpdatedThenId(a, b) {
    const time = cmp(String(a.updatedAt || ''), String(b.updatedAt || ''));
    return time || cmp(String(a.id || ''), String(b.id || ''));
}

function encodeCursor(row) {
    return Buffer.from(JSON.stringify({ u: String(row.updatedAt || ''), i: String(row.id || '') }), 'utf8').toString('base64url');
}

function decodeCursor(value) {
    try {
        const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
        if (!parsed || typeof parsed.u !== 'string' || typeof parsed.i !== 'string')
            return null;
        return parsed;
    }
    catch {
        return null;
    }
}

function afterCursor(row, cursor) {
    const time = String(row.updatedAt || '');
    if (time !== cursor.u)
        return time > cursor.u;
    return String(row.id || '') > cursor.i;
}

/**
 * Failed authentications for one process. `note` records one failure from an address.
 * Once that address has `limit` hits inside `windowMs`, `note` answers `limited: true`
 * and does not record another hit. `size` is how many addresses are held.
 * The map drops expired entries and never grows past `maxKeys`.
 */
export function createAuthFailureLimiter({ clock = () => Date.now(), limit = AUTH_FAIL_LIMIT, windowMs = AUTH_FAIL_WINDOW_MS, maxKeys = AUTH_FAIL_MAX_KEYS } = {}) {
    const hits = new Map();

    function keyOf(ip) {
        const text = String(ip ?? '').trim().slice(0, 80);
        return text || 'unknown';
    }

    function prune(now) {
        for (const [key, times] of hits) {
            const kept = times.filter((at) => now - at < windowMs);
            if (kept.length)
                hits.set(key, kept);
            else
                hits.delete(key);
        }
    }

    function retryAfter(times, now) {
        return Math.max(1, Math.ceil((times[0] + windowMs - now) / 1000));
    }

    function note(ip) {
        const now = clock();
        prune(now);
        const key = keyOf(ip);
        const times = hits.get(key) || [];
        if (times.length >= limit)
            return { limited: true, retryAfter: retryAfter(times, now) };
        if (!hits.has(key) && hits.size >= maxKeys) {
            let oldestKey = null;
            let oldestAt = Infinity;
            for (const [name, list] of hits) {
                const first = list[0] ?? Infinity;
                if (first < oldestAt) {
                    oldestAt = first;
                    oldestKey = name;
                }
            }
            if (oldestKey)
                hits.delete(oldestKey);
        }
        times.push(now);
        hits.set(key, times);
        return { limited: false };
    }

    return { note, get size() { return hits.size; } };
}

function pageRows(rows, { since, limit, cursor }) {
    let list = rows.filter((row) => row && row.id);
    if (since) {
        const at = Date.parse(since);
        list = list.filter((row) => {
            const time = Date.parse(row.updatedAt || '');
            return Number.isFinite(time) && time >= at;
        });
    }
    list.sort(byUpdatedThenId);
    if (cursor)
        list = list.filter((row) => afterCursor(row, cursor));
    const items = list.slice(0, limit);
    const last = items.at(-1);
    return { items, nextCursor: list.length > limit && last ? encodeCursor(last) : null };
}

function readLimit(raw) {
    if (raw == null || raw === '')
        return 50;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 100)
        return null;
    return n;
}

function readSince(raw) {
    if (raw == null || raw === '')
        return '';
    const at = Date.parse(String(raw));
    if (!Number.isFinite(at))
        return null;
    return new Date(at).toISOString();
}

function publicProduct(product) {
    const commerce = publicCommerce(product);
    const shown = new Map((commerce.variants || []).map((row) => [row.id, row]));
    return {
        id: product.id,
        name: product.name || '',
        handle: product.handle || '',
        status: product.status || 'active',
        soldOut: Boolean(product.soldOut),
        updatedAt: product.updatedAt || product.createdAt || '',
        sku: commerce.sku || '',
        kind: commerce.kind || '',
        variants: productVariants(product).map((variant) => {
            const qty = variantStockQty(product, variant);
            const view = shown.get(variant.id);
            return {
                id: variant.id,
                sku: variant.sku || '',
                label: view?.label || '',
                price: view?.price ?? null,
                stock: typeof qty === 'number' ? qty : null,
            };
        }),
    };
}

function publicOrder(order) {
    return {
        id: order.id,
        number: order.number || '',
        status: order.status || '',
        paymentStatus: order.paymentStatus || '',
        currency: order.currency || '',
        totalMinor: order.totalMinor || 0,
        customerEmail: order.customerEmail || '',
        customerName: order.customerName || '',
        purchasedAt: order.purchasedAt || '',
        createdAt: order.createdAt || '',
        updatedAt: order.updatedAt || order.createdAt || '',
        lines: (Array.isArray(order.lines) ? order.lines : []).map((line) => ({
            productId: line.productId || '',
            variantId: line.variantId || '',
            name: line.name || '',
            sku: line.sku || '',
            quantity: line.quantity || 0,
            lineTotalMinor: line.lineTotalMinor || 0,
        })),
    };
}

function publicCustomer(row) {
    return {
        id: row.id,
        email: row.email || '',
        name: row.name || '',
        orderCount: row.orderCount || 0,
        consent: eligibility(row),
        updatedAt: row.updatedAt || row.createdAt || '',
    };
}

function integer(value) {
    return typeof value === 'number' && Number.isInteger(value);
}

/**
 * Mount the v1 routes and the owner key routes on the CMS router (paths are below `/api/cms`).
 */
export function mountApiV1(router, { dataPath, clock = () => Date.now(), store, shop, ownerAuth, featureOn = () => false, privacy = null } = {}) {
    const keys = createApiKeys({ dataPath, clock });
    const authFailures = createAuthFailureLimiter({ clock });
    if (privacy)
        privacy.register(keys.personalStore());

    function enabled() {
        try {
            return featureOn() === true;
        }
        catch {
            return false;
        }
    }

    function gateFeature(req, res) {
        if (enabled())
            return true;
        featureOff(req, res);
        return false;
    }

    function tooMany(res, retryAfter, message) {
        res.set('Retry-After', String(retryAfter));
        fail(res, 429, 'rate_limited', message);
    }

    /** Count a refused key. Once the address is over the limit, only these failing requests get 429. */
    function authFailed(res, ip, message) {
        const failure = authFailures.note(ip);
        if (failure.limited) {
            tooMany(res, failure.retryAfter, 'Too many attempts.');
            return;
        }
        fail(res, 401, 'unauthorized', message);
    }

    async function gateKey(req, res, scope) {
        if (!gateFeature(req, res))
            return null;
        const ip = clientIp(req);
        if (queryCarriesKey(req)) {
            authFailed(res, ip, 'Send the key in the Authorization header.');
            return null;
        }
        let row;
        try {
            row = await keys.authenticate(bearer(req));
        }
        catch (error) {
            if (error?.code === 'busy' || error?.code === 'corrupt') {
                res.set('Retry-After', '2');
                fail(res, 503, 'unavailable', 'The key store is not available right now.');
                return null;
            }
            authFailed(res, ip, 'The key was refused.');
            return null;
        }
        if (row?.limited) {
            tooMany(res, row.retryAfter, 'Too many requests for this key.');
            return null;
        }
        if (!row) {
            authFailed(res, ip, 'The key was refused.');
            return null;
        }
        if (scope && !row.scopes.includes(scope)) {
            fail(res, 403, 'forbidden', 'The key does not allow this.');
            return null;
        }
        return row;
    }

    function readPage(req, res) {
        const limit = readLimit(req.query?.limit);
        const since = readSince(req.query?.updated_since);
        if (limit == null || since == null) {
            fail(res, 400, 'bad_request', 'updated_since must be a time and limit must be from 1 to 100.');
            return null;
        }
        let cursor = null;
        if (req.query?.cursor) {
            cursor = decodeCursor(req.query.cursor);
            if (!cursor) {
                fail(res, 400, 'bad_request', 'The cursor is not valid.');
                return null;
            }
        }
        return { limit, since, cursor };
    }

    router.get('/v1/products', async (req, res) => {
        try {
            const row = await gateKey(req, res, 'products:read');
            if (!row)
                return;
            const page = readPage(req, res);
            if (!page)
                return;
            const rows = store.getAllProducts().map(publicProduct);
            res.json(pageRows(rows, page));
        }
        catch {
            if (!res.headersSent)
                fail(res, 500, 'error', 'The product list could not be read.');
        }
    });

    router.patch('/v1/products/:id/stock', async (req, res) => {
        try {
            const row = await gateKey(req, res, 'products:stock');
            if (!row)
                return;
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const hasQty = Object.prototype.hasOwnProperty.call(body, 'qty');
            const hasDelta = Object.prototype.hasOwnProperty.call(body, 'delta');
            if (hasQty === hasDelta) {
                fail(res, 400, 'bad_request', 'Send qty or delta, and only one of them.');
                return;
            }
            const product = store.getProductById(req.params.id);
            if (!product) {
                fail(res, 404, 'not_found', 'Product not found.');
                return;
            }
            const variantId = body.variantId == null || body.variantId === '' ? '' : String(body.variantId);
            const variants = productVariants(product);
            const variant = variantId ? variants.find((item) => item.id === variantId) : (variants.length === 1 ? variants[0] : null);
            if (!variant) {
                fail(res, 400, 'bad_request', 'Name the variant.');
                return;
            }
            const current = variantStockQty(product, variant);
            if (typeof current !== 'number') {
                fail(res, 400, 'bad_request', 'This variant has no stock count.');
                return;
            }
            const amount = hasQty ? body.qty : body.delta;
            if (!integer(amount)) {
                fail(res, 400, 'bad_request', 'Stock must be a whole number.');
                return;
            }
            const next = hasQty ? amount : current + amount;
            if (next < 0 || next > 1_000_000_000) {
                fail(res, 400, 'bad_request', 'Stock cannot go below zero.');
                return;
            }
            if (next === current) {
                res.json({ productId: product.id, variantId: variant.id, stock: current });
                return;
            }
            // Sold out forces the stored count to 0, so a different level would look applied and then vanish.
            if (product.soldOut) {
                fail(res, 409, 'sold_out', 'The product is marked sold out.');
                return;
            }
            const result = shop.stock.adjust(product.id, variant.id, next - current, undefined, { keepSoldOut: true });
            if (!result || typeof result.qty !== 'number') {
                fail(res, 400, 'bad_request', 'Stock was not changed.');
                return;
            }
            res.json({ productId: product.id, variantId: variant.id, stock: result.qty });
        }
        catch {
            if (!res.headersSent)
                fail(res, 500, 'error', 'Stock could not be changed.');
        }
    });

    router.get('/v1/orders', async (req, res) => {
        try {
            const row = await gateKey(req, res, 'orders:read');
            if (!row)
                return;
            const page = readPage(req, res);
            if (!page)
                return;
            const rows = store.getAllOrders().filter((order) => order && !order.test && ORDER_PAYMENTS.has(order.paymentStatus)).map(publicOrder);
            const body = pageRows(rows, page);
            keys.recordAccess({ keyId: row.id, count: body.items.length, ip: clientIp(req) });
            res.json(body);
        }
        catch {
            if (!res.headersSent)
                fail(res, 500, 'error', 'The order list could not be read.');
        }
    });

    router.get('/v1/customers', async (req, res) => {
        try {
            const row = await gateKey(req, res, 'customers:read');
            if (!row)
                return;
            const page = readPage(req, res);
            if (!page)
                return;
            const listed = shop.customers.list({ all: true });
            const rows = (listed?.items || []).map(publicCustomer);
            const body = pageRows(rows, page);
            keys.recordAccess({ keyId: row.id, count: body.items.length, ip: clientIp(req) });
            res.json(body);
        }
        catch {
            if (!res.headersSent)
                fail(res, 500, 'error', 'The customer list could not be read.');
        }
    });

    function ownerGate(req, res) {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return false;
        }
        return gateFeature(req, res);
    }

    router.get('/admin/api-keys', ownerAuth, (req, res) => {
        try {
            if (!ownerGate(req, res))
                return;
            res.json({ keys: keys.list() });
        }
        catch {
            if (!res.headersSent)
                fail(res, 500, 'error', 'The keys could not be read.');
        }
    });

    router.post('/admin/api-keys', ownerAuth, async (req, res) => {
        try {
            if (!ownerGate(req, res))
                return;
            const created = await keys.create({ label: req.body?.label, scopes: req.body?.scopes });
            if (!created.ok) {
                fail(res, 400, created.code, created.message);
                return;
            }
            res.status(201).json({ ...created.record, key: created.key });
        }
        catch {
            if (!res.headersSent)
                fail(res, 500, 'error', 'The key could not be created.');
        }
    });

    router.get('/admin/api-keys/access-log', ownerAuth, (req, res) => {
        if (!ownerGate(req, res))
            return;
        res.json({ rows: keys.readAccess({ limit: 200 }) });
    });

    router.delete('/admin/api-keys/:id', ownerAuth, async (req, res) => {
        try {
            if (!ownerGate(req, res))
                return;
            const row = await keys.revoke(req.params.id);
            if (!row) {
                fail(res, 404, 'not_found', 'Key not found.');
                return;
            }
            res.json(row);
        }
        catch {
            if (!res.headersSent)
                fail(res, 500, 'error', 'The key could not be revoked.');
        }
    });

    return {
        /** Timed work for the caller's scheduler: the daily trim of the access log. Register it after the jobs that must run first at boot. */
        registerJobs(scheduler) {
            scheduler.register({ id: 'apiAccess.compact', everyMs: 24 * 60 * 60 * 1000 }, ({ now }) => keys.compactAccess(now));
        },
    };
}
