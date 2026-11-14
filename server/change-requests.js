/**
 * Change requests from the site admin to the hub.
 *
 * POST /api/cms/change-requests checks the body and forwards it. When the hub
 * cannot be reached the body is kept in cms/private/change-requests-outbox.json
 * and the scheduler job changeRequests.outbox sends it later. A queued request
 * leaves only when the hub answers 201 or a final 4xx (not 401, 403, 404, 408, 429).
 * GET /api/cms/change-requests returns the hub list and quota, cached for 60
 * seconds. The quota is display-only: the hub decides whether to accept.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { withPathLock, writeJsonAtomic } from './atomic-write.js';

const TYPES = new Set(['text', 'image', 'section', 'page', 'function', 'other']);
const PRIORITIES = new Set(['normal', 'urgent']);
const LIMITS = { body: 16384, title: 120, description: 4000, pageUrl: 300, excerpt: 200, attachments: 10, attachment: 500, selector: 200 };
const CACHE_MS = 60 * 1000;
const BACKOFF_MS = 30 * 1000;
const BACKOFF_CAP_MS = 6 * 60 * 60 * 1000;

/** {dataPath}/cms/private/change-requests-outbox.json */
export function changeRequestOutboxPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', 'change-requests-outbox.json');
}

function readJson(file, fallback) {
    try {
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
    }
    catch {
        return fallback;
    }
}

function readOutbox(file) {
    const raw = readJson(file, null);
    const items = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
    return { items };
}

function httpsUrl(value) {
    const text = String(value || '');
    if (!text || text.length > LIMITS.attachment) return false;
    try {
        return new URL(text).protocol === 'https:';
    }
    catch {
        return false;
    }
}

/**
 * The request the hub accepts, or an error. `textExcerpt` is cut to 200 characters.
 * Unknown fields are ignored.
 * @param {object} body
 * @returns {{ ok: true, value: object } | { ok: false, status: number, code: string }}
 */
export function validateChangeRequest(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
        return { ok: false, status: 400, code: 'invalid' };
    if (Buffer.byteLength(JSON.stringify(body)) > LIMITS.body)
        return { ok: false, status: 413, code: 'too-large' };
    if (!TYPES.has(body.type))
        return { ok: false, status: 400, code: 'bad-type' };
    if (typeof body.title !== 'string' || (body.description !== undefined && typeof body.description !== 'string')
        || (body.pageUrl !== undefined && typeof body.pageUrl !== 'string'))
        return { ok: false, status: 400, code: 'invalid' };
    const title = String(body.title ?? '').trim();
    if (!title || title.length > LIMITS.title)
        return { ok: false, status: 400, code: 'invalid' };
    const description = String(body.description ?? '').trim();
    if (description.length > LIMITS.description)
        return { ok: false, status: 400, code: 'invalid' };
    const pageUrl = String(body.pageUrl ?? '');
    // eslint-disable-next-line no-control-regex
    if (pageUrl.length > LIMITS.pageUrl || pageUrl.startsWith('//') || /[\\\s\x00-\x1f]/.test(pageUrl) || (pageUrl !== '' && !pageUrl.startsWith('/')))
        return { ok: false, status: 400, code: 'invalid' };
    if (!PRIORITIES.has(body.priority))
        return { ok: false, status: 400, code: 'invalid' };
    if (body.attachments !== undefined && !Array.isArray(body.attachments))
        return { ok: false, status: 400, code: 'invalid' };
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (attachments.length > LIMITS.attachments || attachments.some((item) => !httpsUrl(item)))
        return { ok: false, status: 400, code: 'invalid' };
    const value = { type: body.type, title, description, pageUrl, attachments: attachments.map(String), priority: body.priority };
    if (body.elementRef !== undefined && body.elementRef !== null) {
        const ref = body.elementRef;
        if (!ref || typeof ref !== 'object' || Array.isArray(ref))
            return { ok: false, status: 400, code: 'invalid' };
        value.elementRef = {
            route: String(ref.route ?? '').slice(0, LIMITS.pageUrl),
            selectorKey: String(ref.selectorKey ?? '').slice(0, LIMITS.selector),
            textExcerpt: String(ref.textExcerpt ?? '').slice(0, LIMITS.excerpt),
        };
    }
    return { ok: true, value };
}

/** A 4xx the sender cannot fix by retrying. 401, 403, 404, 408 and 429 are fixable or transient. */
function finalFault(status) {
    return status >= 400 && status < 500 && ![401, 403, 404, 408, 429].includes(status);
}

function backoff(attempts) {
    const step = Math.max(0, Number(attempts) - 1);
    return Math.min(BACKOFF_CAP_MS, BACKOFF_MS * (2 ** Math.min(step, 16)));
}

/**
 * The outbox as a personal-data store. Export and erase match the address in the queued text.
 * Retention is `keep`: a queued request is not dropped by the daily job.
 * @param {string} dataPath
 * @returns {object}
 */
export function changeRequestOutboxStore(dataPath) {
    const file = changeRequestOutboxPath(dataPath);
    const matches = (item, email) => {
        const address = String(email || '').trim().toLowerCase();
        return Boolean(address) && JSON.stringify(item).toLowerCase().includes(address);
    };
    return {
        id: 'change-requests-outbox',
        owner: 'cms',
        path: 'cms/private/change-requests-outbox.json',
        fields: ['title', 'description', 'pageUrl'],
        retention: { days: 30, action: 'keep' },
        export(email) {
            return { items: readOutbox(file).items.filter((item) => matches(item, email)) };
        },
        erase(email) {
            const box = readOutbox(file);
            const items = box.items.filter((item) => !matches(item, email));
            const removed = box.items.length - items.length;
            if (removed) writeJsonAtomic(file, { items });
            return { removed };
        },
    };
}

/**
 * Forwarding, the 60 second list cache and the outbox. `fetchImpl` is the hub fetch
 * (it adds the site credential). `clock` is injectable. `enabled` reports the feature.
 * @param {object} options
 * @returns {object}
 */
export function createChangeRequests({ dataPath, hubUrl = '', siteKey = '', fetchImpl = fetch, clock = () => Date.now(), enabled = async () => false } = {}) {
    const file = changeRequestOutboxPath(dataPath);
    let cache = null;
    let seq = 0;

    async function update(fn) {
        return withPathLock(file, async () => {
            const next = await fn(readOutbox(file));
            writeJsonAtomic(file, next);
            return next;
        });
    }

    async function callHub(method, body) {
        const base = String(hubUrl || '').replace(/\/+$/, '');
        if (!base) throw Object.assign(new Error('no hub'), { code: 'unreachable' });
        const headers = { Accept: 'application/json', 'x-site-key': String(siteKey || '') };
        const init = { method, headers };
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
        const response = await fetchImpl(`${base}/api/hub/change-requests`, init);
        const payload = await response.json().catch(() => null);
        return { status: response.status, body: payload && typeof payload === 'object' ? payload : {} };
    }

    function queuedView(box) {
        return { items: box.items.length };
    }

    async function intake(body) {
        if (!(await enabled())) return { status: 404, body: { code: 'disabled' } };
        const checked = validateChangeRequest(body);
        if (!checked.ok) return { status: checked.status, body: { ok: false, code: checked.code } };
        try {
            const res = await callHub('POST', checked.value);
            if (res.status === 201) {
                cache = null;
                const answer = { ...res.body };
                if (checked.value.elementRef) answer.elementRef = checked.value.elementRef;
                return { status: 201, body: answer };
            }
            if (finalFault(res.status))
                return { status: res.status, body: res.body };
        }
        catch { /* the hub could not be reached */ }
        cache = null;
        await update((box) => ({
            items: [...box.items, { id: `q${Date.now().toString(36)}${seq += 1}`, body: checked.value, attempts: 0, nextAt: 0, createdAt: new Date(clock()).toISOString() }],
        }));
        return { status: 202, body: { ok: true, queued: true } };
    }

    async function list() {
        if (!(await enabled())) return { status: 404, body: { code: 'disabled' } };
        const now = clock();
        if (cache && now - cache.at < CACHE_MS) return { status: 200, body: cache.body };
        let res;
        try {
            res = await callHub('GET');
        }
        catch {
            return { status: 503, body: { ok: false, code: 'unreachable' } };
        }
        if (res.status !== 200) return { status: res.status, body: res.body };
        const hidden = res.body.itemsHidden === true;
        const view = {
            ok: true,
            items: hidden ? [] : (Array.isArray(res.body.items) ? res.body.items : []),
            quota: res.body.quota || null,
            ...(hidden ? { itemsHidden: true } : {}),
        };
        cache = { at: now, body: view };
        return { status: 200, body: view };
    }

    /**
     * Send due outbox rows. 201 and a final 4xx remove the row; 401, 403, 404, 408 and 429 keep it.
     * @returns {Promise<{ sent: number, kept: number }>}
     */
    async function flush() {
        const now = clock();
        const due = readOutbox(file).items.filter((item) => Number(item.nextAt) <= now);
        const results = new Map();
        for (const item of due) {
            try {
                const res = await callHub('POST', item.body);
                const remove = res.status === 201 || finalFault(res.status);
                results.set(item.id, remove ? 'remove' : 'keep');
            }
            catch {
                results.set(item.id, 'keep');
            }
        }
        const next = await update((box) => ({
            items: box.items.flatMap((item) => {
                const result = results.get(item.id);
                if (!result) return [item];
                if (result === 'remove') return [];
                const attempts = Number(item.attempts) + 1;
                return [{ ...item, attempts, nextAt: now + backoff(attempts) }];
            }),
        }));
        return { sent: [...results.values()].filter((result) => result === 'remove').length, kept: next.items.length };
    }

    function pending() {
        return readOutbox(file).items.length > 0;
    }

    return { intake, list, flush, pending, queued: () => queuedView(readOutbox(file)), path: file };
}

/**
 * Admin routes. Both answer 404 while change requests are off.
 * @param {import('express').Router} router
 * @param {ReturnType<typeof createChangeRequests>} service
 * @param {{ adminAuth: Function }} deps
 */
export function mountChangeRequestRoutes(router, service, { adminAuth } = {}) {
    router.get('/change-requests', adminAuth, async (_req, res) => {
        const result = await service.list();
        res.status(result.status).json(result.body);
    });
    router.post('/change-requests', adminAuth, async (req, res) => {
        const result = await service.intake(req.body);
        res.status(result.status).json(result.body);
    });
}
