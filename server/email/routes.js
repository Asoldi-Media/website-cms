/**
 * /api/cms/email/* routes of the email engine.
 *
 * Signed by the hub with this site's emailKey over the method, the path with its query and the body
 * (x-asoldi-signature, server/email/key.js); anything else, a signature made with the site key or
 * for another path included, gets 401:
 *   POST /email/tick          the hub's wake: run the tick (at most once a minute) -> { ran, dueSteps }
 *   POST /email/hub-event     { type: 'suppression' | 'key-rotation' }
 *   GET  /email/suppressions  this site's opt-out mirror (the hub reads it to rebuild its record)
 * Signed in:
 *   GET  /email/settings      owner: the email settings with meta.editedAt
 *   PUT  /email/settings      owner: change parts; each changed part is stamped as edited, so a
 *                             later settings spec leaves it alone
 *   POST /email/reconnect     owner: "Koble til e-post på nytt" (pull and confirm a new key; the key
 *                             in use stays until the new one is confirmed)
 *   POST /email/test          owner: { to, subject?, text? } a test mail (kind test)
 *   GET  /email/status        staff: mode, key ids, last tick, due steps (no key, no address)
 *   GET  /email/quota         staff: the hub's quota view for this site
 *   GET  /email/outbox        staff: the local outbox (local mode)
 * Test clock (only with CMS_EMAIL_TEST_CLOCK=1 or NODE_ENV=test, loopback only):
 *   POST /email/_tick         { now, daily? } run the tick (and a daily slot) at a simulated time
 * The route feature table (server/feature-routes.js) guards them like every other route.
 */
import express from 'express';
import { hostnameFromHostHeader, isLoopbackOrPrivateHostname } from '../local-open.js';
import { requireOwner } from '../ranks.js';
import { EMAIL_SIGNATURE_HEADER } from './key.js';
import { EMAIL_SPEC_PARTS, normalizeEmailSettings, readEmailSettings, writeEmailSettings } from './settings.js';

/** Parts of the settings the owner may change here (evidence and toggles come from elsewhere). */
export const OWNER_EMAIL_PARTS = Object.freeze(EMAIL_SPEC_PARTS.filter((part) => part !== 'evidence' && part !== 'features'));
const OTHER_OWNER_FIELDS = Object.freeze(['consent', 'language']);
const SIGNED_BODY_LIMIT = '64kb';

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The request body as the text the hub signed (raw when this route read it, else the compact JSON the hub sends). */
export function signedBodyText(req) {
    if (req.method === 'GET' || req.method === 'HEAD')
        return '';
    const body = req.body;
    if (typeof body === 'string')
        return body;
    if (Buffer.isBuffer(body))
        return body.toString('utf8');
    if (body === undefined || body === null)
        return '';
    if (isPlainObject(body) && !Object.keys(body).length && !req.get('content-length'))
        return '';
    return JSON.stringify(body);
}

/** The path the hub signed: the request's own path with its query, as it arrived (before any mount). */
export function signedPath(req) {
    return String(req.originalUrl || req.url || '');
}

function parsedBody(req) {
    const body = req.body;
    if (isPlainObject(body))
        return body;
    try {
        const parsed = JSON.parse(typeof body === 'string' ? body : Buffer.isBuffer(body) ? body.toString('utf8') : '');
        return isPlainObject(parsed) ? parsed : {};
    }
    catch {
        return {};
    }
}

/**
 * Mount the routes. deps: engine (server/email/index.js), dataPath, adminAuth (staff), ownerAuth
 * (any signed-in rank; the route checks the owner), settingsSpec, clock.
 */
export function mountEmailRoutes(router, { engine, dataPath, adminAuth, ownerAuth, settingsSpec, clock = () => Date.now(), testClock = false }) {
    const rawText = express.text({ type: () => true, limit: SIGNED_BODY_LIMIT });

    function signedByHub(req, res, next) {
        res.set('Cache-Control', 'no-store');
        const ok = engine.verifySignature({ header: req.get(EMAIL_SIGNATURE_HEADER), method: req.method, path: signedPath(req), body: signedBodyText(req), now: clock() });
        if (!ok) {
            res.status(401).json({ ok: false, code: 'unauthorized' });
            return;
        }
        next();
    }

    function owner(req, res, next) {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        next();
    }

    router.post('/email/tick', rawText, signedByHub, async (_req, res) => {
        const result = await engine.wake({ now: clock() });
        res.json({ ran: result.ran === true, dueSteps: Number(result.dueSteps) || 0, ...(result.reason ? { reason: result.reason } : {}) });
    });

    router.post('/email/hub-event', rawText, signedByHub, async (req, res) => {
        const result = await engine.handleHubEvent(parsedBody(req), { now: clock() });
        res.status(result.ok ? 200 : 400).json(result);
    });

    router.get('/email/suppressions', signedByHub, (req, res) => {
        res.json(engine.mirrorRows({ since: String(req.query?.since || '') }));
    });

    function settingsView() {
        return readEmailSettings(dataPath, { editedAt: settingsSpec.readState().editedAt });
    }

    router.get('/email/settings', ownerAuth, owner, (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(settingsView());
    });

    router.put('/email/settings', ownerAuth, owner, (req, res) => {
        const body = isPlainObject(req.body) ? req.body : {};
        const unknown = Object.keys(body).filter((key) => !OWNER_EMAIL_PARTS.includes(key) && !OTHER_OWNER_FIELDS.includes(key));
        if (unknown.length) {
            res.status(400).json({ message: `Unknown settings: ${unknown.join(', ')}`, code: 'unknown_fields', fields: unknown });
            return;
        }
        const changed = settingsSpec.locked(() => {
            const current = readEmailSettings(dataPath);
            const merged = { ...current };
            for (const [part, value] of Object.entries(body)) {
                merged[part] = isPlainObject(value) && isPlainObject(current[part]) ? { ...current[part], ...value } : value;
            }
            const next = normalizeEmailSettings(merged);
            const parts = OWNER_EMAIL_PARTS.filter((part) => JSON.stringify(next[part]) !== JSON.stringify(current[part]));
            const others = OTHER_OWNER_FIELDS.filter((field) => JSON.stringify(next[field]) !== JSON.stringify(current[field]));
            if (!parts.length && !others.length)
                return [];
            next.meta = { rev: current.meta.rev + 1, specRev: current.meta.specRev };
            writeEmailSettings(dataPath, next);
            if (parts.length)
                settingsSpec.stampEdited(parts.map((part) => `email.${part}`));
            return [...parts, ...others];
        });
        res.json({ ...settingsView(), changed });
    });

    router.post('/email/reconnect', ownerAuth, owner, async (_req, res) => {
        const result = await engine.reconnect();
        res.status(result.ok ? 200 : result.code === 'not-linked' ? 409 : 202).json({ ok: result.ok === true, code: result.code || '', status: engine.status() });
    });

    router.post('/email/test', ownerAuth, owner, async (req, res) => {
        const body = isPlainObject(req.body) ? req.body : {};
        const answer = await engine.sendTest({ to: body.to, subject: body.subject, text: body.text });
        res.status(answer.status || 502).json(answer.body || { ok: false });
    });

    router.get('/email/status', adminAuth, (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(engine.status());
    });

    router.get('/email/quota', adminAuth, async (_req, res) => {
        res.set('Cache-Control', 'no-store');
        const current = engine.mode();
        if (current.mode !== 'engine') {
            res.json({ mode: current.mode, reason: current.reason, quota: null });
            return;
        }
        const answer = await engine.hub.quota();
        res.status(answer.status === 200 ? 200 : 502).json(answer.status === 200 ? { mode: 'engine', quota: answer.body } : { mode: 'engine', quota: null, code: answer.body?.code || 'hub_error' });
    });

    if (testClock) {
        // The email test clock (CMS_EMAIL_TEST_CLOCK=1 or NODE_ENV=test; never on a live site): run the email tick,
        // and a daily slot's handlers when `daily` names one, at the simulated time `now`. Only a direct loopback
        // connection with a local Host is answered; a request through a proxy (X-Forwarded-For) gets 404.
        router.post('/email/_tick', async (req, res) => {
            const socket = String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '');
            const loopback = (socket === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(socket)) && !req.get('x-forwarded-for');
            if (!loopback || !isLoopbackOrPrivateHostname(hostnameFromHostHeader(req.get('host') || ''))) {
                res.status(404).json({ message: 'Not found' });
                return;
            }
            const body = isPlainObject(req.body) ? req.body : {};
            const at = Date.parse(body.now);
            const now = Number.isFinite(at) ? at : clock();
            const tick = await engine.tick({ now, source: 'test' });
            const daily = typeof body.daily === 'string' && body.daily
                ? await engine.runDaily(body.daily, { now }).catch((error) => ({ ran: false, reason: error?.code || 'error' }))
                : null;
            res.json({ now: new Date(now).toISOString(), tick, ...(daily ? { daily } : {}) });
        });
    }

    router.get('/email/outbox', adminAuth, (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json({ mode: engine.mode().mode, items: engine.outbox.list(50) });
    });
}
