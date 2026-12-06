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
 *   GET  /email/owner-recipients  owner: alert addresses ({ mode, recipients }); empty when the engine is off
 *   PUT  /email/owner-recipients  owner: { emails } (at most 3); the actor is the signed-in owner, never the body
 *   POST /email/reconnect     owner: "Koble til e-post på nytt" (pull and confirm a new key; the key
 *                             in use stays until the new one is confirmed)
 *   POST /email/test          owner: { to, subject?, text? } a test mail (kind test)
 *   GET  /email/status        staff: mode, key ids, last tick, due steps (no key, no address)
 *   GET  /email/quota         staff: the hub's quota view for this site
 *   GET  /email/outbox        staff: the local outbox (local mode)
 * Templates and consent (any engine mode; the engine's contacts and templates, server/email/email-state.js):
 *   POST /email/templates/:id/preview     staff: { kind?, sample? } the template rendered with sample data -> { subject, html, text, check }
 *   POST /email/templates/reset/:key      owner: put a system template back to what the generator makes
 *   POST /email/test-send                 owner: { templateId | automation | campaignId, to? } a [TEST] mail of a template or a saved campaign
 * Campaigns (server/email/campaigns.js; 404 while the engine is off; 404 while the campaigns feature is
 * off, except cancel, which only stops a send; owner and admin only, staff get 403 on every campaign route):
 *   GET/POST /email/campaigns             the campaigns, and whether the hub allows a send (and why)
 *   GET/PUT/DELETE /email/campaigns/:id   one campaign; a change only while it is a draft, a delete only of a draft or a cancelled campaign
 *   POST /email/campaigns/:id/preview     how many eligible contacts, and at most five masked addresses
 *   POST /email/campaigns/:id/send        { at? } send now, or at a time, after the hub's wording check
 *   POST /email/campaigns/:id/copy        a new draft: the same subject, preheader, html and lists, name plus " (kopi)"
 *   POST /email/campaigns/:id/cancel      stop a send, also while the feature is off; the next tick sends nothing
 *   GET  /email/campaigns/:id/results     the hub's stats for this campaign
 *   GET  /email/confirm?token=            public: the double opt-in page (changes nothing)
 *   POST /email/confirm { token }         public: confirm the double opt-in
 *   POST /email/signups/resume            owner: let the double opt-in mail go again after a signup surge
 * Automations and the privacy notice (server/email/automations.js, privacy.js; 404 disabled while the engine is off):
 *   GET  /email/automations/:key          owner: welcome | winback | reviewRequest -> { key, settings, counts }
 *   PUT  /email/automations/:key          owner: change that automation's settings (only its own fields)
 *   GET  /email/privacy-notice?lang=nb|en public: the privacy notice snippet for the privacy page
 * Cart recovery and attribution (server/email/recovery.js, attribution.js; 404 disabled while the engine is off):
 *   GET  /email/recovery/intents?status=&page=   staff: the cart-recovery intents, the address only while contactable
 *   GET  /email/reports?from=&to=                staff: recovery figures from intents and orders, plus the hub's stats
 *   GET  /email/c/:token                         public: the signed click redirect (sets asoldi_em); works while
 *                                                the email secret exists, also after the engine is off
 * Test clock (only with CMS_EMAIL_TEST_CLOCK=1 or NODE_ENV=test, loopback only):
 *   POST /email/_tick         { now, daily? } run the tick (and a daily slot) at a simulated time
 * The route feature table (server/feature-routes.js) guards them like every other route.
 */
import express from 'express';
import { formatMoney } from '../shop/money.js';
import { layout } from '../shop/pages.js';
import { AUTOMATION_FIELDS, AUTOMATION_KEYS } from './automations.js';
import { createEmailCampaigns } from './campaigns.js';
import { privacyLanguage, privacyNoticeHtml } from './privacy.js';
import { generateSystemTemplate, SYSTEM_TEMPLATES } from './brand-templates.js';
import { escapeHtml, renderEmail } from './render.js';
import { hostnameFromHostHeader, isLoopbackOrPrivateHostname } from '../local-open.js';
import { requireOwner } from '../ranks.js';
import { EMAIL_SIGNATURE_HEADER } from './key.js';
import { EMAIL_SPEC_PARTS, normalizeEmailSettings, normalizeGoogleReviewUrl, readEmailSettings, writeEmailSettings } from './settings.js';
import { recoveryStepsValid } from './recovery.js';

/** Parts of the settings the owner may change here (evidence and toggles come from elsewhere). */
export const OWNER_EMAIL_PARTS = Object.freeze(EMAIL_SPEC_PARTS.filter((part) => part !== 'evidence' && part !== 'features'));
const OTHER_OWNER_FIELDS = Object.freeze(['consent', 'language']);
const SIGNED_BODY_LIMIT = '64kb';

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The hub's owner-recipient rows as { email, status: 'pending'|'confirmed' }. An unknown status stays pending. */
function ownerRecipientRows(body) {
    const rows = Array.isArray(body) ? body : (Array.isArray(body?.recipients) ? body.recipients : null);
    if (!rows)
        return [];
    const out = [];
    for (const row of rows) {
        const email = String(row?.email ?? '').trim();
        if (!email)
            continue;
        out.push({ email, status: row?.status === 'confirmed' ? 'confirmed' : 'pending' });
    }
    return out;
}

/** { emails: [<=3 strings] }, or null when the body is not that shape. */
function ownerRecipientEmails(body) {
    if (!isPlainObject(body) || !Array.isArray(body.emails) || body.emails.length > 3)
        return null;
    const emails = [];
    for (const value of body.emails) {
        if (typeof value !== 'string')
            return null;
        emails.push(value);
    }
    return emails;
}

function hubFailureCode(body) {
    return isPlainObject(body) && body.code ? String(body.code).slice(0, 80) : 'hub_error';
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
export function mountEmailRoutes(router, { engine, dataPath, adminAuth, ownerAuth, settingsSpec, clock = () => Date.now(), testClock = false, emailState = null, templates = null, store = null, shop = null, siteOrigin = () => '', recovery = null, attribution = null, automations = null, featureCheck = async () => ({ effective: true }), getSeed = () => null }) {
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

    const campaigns = emailState ? createEmailCampaigns({ dataPath, clock, engine, emailState, customers: shop?.customers || null, store, shop, featureCheck, getSeed }) : null;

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
        if (isPlainObject(body.recovery) && Object.prototype.hasOwnProperty.call(body.recovery, 'steps') && !recoveryStepsValid(body.recovery.steps)) {
            res.status(400).json({ message: 'Recovery steps must be 1 to 3, with delays from 30 minutes to 30 days, each longer than the one before.', code: 'invalid_steps' });
            return;
        }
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

    router.get('/email/owner-recipients', ownerAuth, owner, async (_req, res) => {
        res.set('Cache-Control', 'no-store');
        const current = engine.mode();
        if (current.mode !== 'engine') {
            res.json({ mode: current.mode, reason: current.reason || '', recipients: [] });
            return;
        }
        const answer = await engine.hub.ownerRecipients();
        if (!answer || answer.status !== 200) {
            res.status(502).json({ code: hubFailureCode(answer?.body) });
            return;
        }
        res.json({ mode: 'engine', recipients: ownerRecipientRows(answer.body) });
    });

    router.put('/email/owner-recipients', ownerAuth, owner, async (req, res) => {
        const current = engine.mode();
        if (current.mode !== 'engine') {
            res.status(409).json({ code: 'engine_off' });
            return;
        }
        const emails = ownerRecipientEmails(req.body);
        if (!emails) {
            res.status(400).json({ code: 'bad_recipients' });
            return;
        }
        // The actor is whoever the session token named. body.actor is never forwarded.
        const answer = await engine.hub.setOwnerRecipients({
            emails,
            actor: { username: String(req.actor?.username || ''), rank: 'owner' },
        });
        const status = Number.isInteger(answer?.status) && answer.status >= 200 && answer.status <= 599 ? answer.status : 502;
        res.status(status).json(answer?.body === undefined ? { code: 'hub_error' } : answer.body);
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

    const recoveryOff = (res) => {
        if (emailState?.active?.())
            return false;
        res.status(404).json({ message: 'Not found', code: 'disabled' });
        return true;
    };

    if (recovery && attribution) {
        router.get('/email/recovery/intents', adminAuth, (req, res) => {
            res.set('Cache-Control', 'no-store');
            if (recoveryOff(res))
                return;
            const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
            res.json(recovery.list({ status: String(req.query.status || ''), page }));
        });

        router.get('/email/reports', adminAuth, async (req, res) => {
            res.set('Cache-Control', 'no-store');
            if (recoveryOff(res))
                return;
            res.json(await attribution.report({ from: String(req.query.from || ''), to: String(req.query.to || '') }));
        });

        // Public: a link in mail already sent. 404 until the email secret exists, and that 404 creates nothing.
        router.get('/email/c/:token', (req, res) => attribution.handleClick(req, res));
    }

    /** Sample merge values from the shop's own data (latest product and order), so a preview looks like the real mail. */
    function sampleValues(ctx, origin, now) {
        const products = store?.getAllProducts?.() || [];
        const product = products.filter((p) => p && p.name).slice(-1)[0] || null;
        const orders = store?.getAllOrders?.() || [];
        const order = orders.slice(-1)[0] || null;
        const currency = String(shop?.db?.getSettings?.().currency || 'nok').toLowerCase();
        const name = product?.name || 'Eksempelprodukt';
        const priceMinor = Number.isFinite(Number(product?.price)) && Number(product.price) > 0 ? Math.round(Number(product.price) * 100) : 49900;
        const imageUrl = String(product?.imageUrl || '');
        const image = /^https:\/\//i.test(imageUrl) ? imageUrl : /^\//.test(imageUrl) && /^https:/i.test(origin) ? `${origin}${imageUrl}` : '';
        const cell = 'padding:8px 0;border-bottom:1px solid #e5e5e5;font-size:15px;';
        const cartLines = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 16px 0;"><tr>${image ? `<td width="72" style="${cell}"><img src="${escapeHtml(image)}" alt="${escapeHtml(name)}" width="64" style="display:block;border:0;"></td>` : ''}<td style="${cell}">${escapeHtml(name)}<br>Antall: 1</td><td align="right" style="${cell}">${escapeHtml(formatMoney(priceMinor, currency))}</td></tr></table>`;
        const base = origin || 'https://example.com';
        return {
            firstName: 'Kari',
            fullName: 'Kari Nordmann',
            businessName: ctx.name,
            email: 'kari@example.com',
            shopName: ctx.name || 'Butikken',
            shopUrl: base,
            cartLines,
            cartTotal: formatMoney(priceMinor, currency),
            recoveryUrl: `${base}/api/cms/cart`,
            discountCode: '',
            discountText: '',
            discountExpires: '',
            orderNumber: order?.number || '1001',
            productName: name,
            reviewButtons: `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px 0;"><tr><td><a href="${escapeHtml(base)}/api/cms/shop" style="display:inline-block;padding:10px 16px;color:${ctx.design.accentText};background-color:${ctx.design.accent};text-decoration:none;">Skriv en omtale</a></td></tr></table>`,
            googleReviewUrl: '',
            lastOrderDate: new Date(now - 90 * 86_400_000).toISOString().slice(0, 10),
            lastProductName: name,
            confirmUrl: `${base}/api/cms/email/confirm?token=eksempel`,
            productUrl: `${base}/api/cms/shop/product/${encodeURIComponent(product?.id || 'eksempel')}`,
        };
    }

    function mountTemplateRoutes() {
        router.post('/email/templates/reset/:key', ownerAuth, owner, async (req, res) => {
            if (!emailState.active()) {
                res.status(404).json({ message: 'Not found', code: 'disabled' });
                return;
            }
            const key = String(req.params.key || '');
            if (!Object.prototype.hasOwnProperty.call(SYSTEM_TEMPLATES, key)) {
                res.status(404).json({ message: 'Unknown system template', code: 'unknown_template' });
                return;
            }
            const ctx = await emailState.renderContext();
            const row = templates.resetSystem(key, generateSystemTemplate(key, { design: ctx.design, language: ctx.emailSettings.language, siteName: ctx.name }));
            res.json({ template: row });
        });

        router.post('/email/templates/:id/preview', adminAuth, async (req, res) => {
            if (!emailState.active()) {
                res.status(404).json({ message: 'Not found', code: 'disabled' });
                return;
            }
            const template = templates.getById(req.params.id);
            if (!template) {
                res.status(404).json({ message: 'Template not found' });
                return;
            }
            const body = isPlainObject(req.body) ? req.body : {};
            const ctx = await emailState.renderContext();
            const now = clock();
            const values = { ...sampleValues(ctx, siteOrigin(req), now), ...(isPlainObject(body.sample) ? body.sample : {}) };
            const kind = String(body.kind || template.kind || 'campaign');
            const hubFooter = engine.mode().mode === 'engine';
            const mail = renderEmail(template, { kind, values, identity: ctx.identity, design: ctx.design, imageHosts: engine.status().emailConfig?.imageHosts || null, hubFooter, now });
            res.json({ kind, subject: mail.subject, html: mail.html, text: mail.text, check: mail.check });
        });

        router.post('/email/test-send', ownerAuth, owner, async (req, res) => {
            const body = isPlainObject(req.body) ? req.body : {};
            if (body.campaignId) {
                // A campaign that is not stored is the same refusal as before campaigns existed.
                if (!campaigns) {
                    res.status(400).json({ ok: false, code: 'campaign_unavailable' });
                    return;
                }
                const result = await campaigns.testSend(body.campaignId, { to: body.to, actorEmail: req.admin?.email || req.actor?.email, now: clock() });
                if (result.body?.code === 'not_found') {
                    res.status(400).json({ ok: false, code: 'campaign_unavailable' });
                    return;
                }
                res.status(result.status || 502).json(result.body || { ok: false });
                return;
            }
            const ctx = await emailState.renderContext();
            let key = String(body.templateId || '');
            if (!key && body.automation) {
                const part = ctx.emailSettings[String(body.automation)];
                key = String(part?.template || '');
            }
            const known = Object.prototype.hasOwnProperty.call(SYSTEM_TEMPLATES, key);
            const template = key ? templates.getById(key) || (known ? generateSystemTemplate(key, { design: ctx.design, language: ctx.emailSettings.language, siteName: ctx.name }) : null) : null;
            if (!template) {
                res.status(404).json({ ok: false, code: 'template_not_found' });
                return;
            }
            const to = String(body.to || req.admin?.email || req.actor?.email || '').trim().toLowerCase();
            if (!/^[^\s@<>,;"]+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/.test(to)) {
                res.status(400).json({ ok: false, code: 'bad_recipient' });
                return;
            }
            const now = clock();
            // A test mail is not marketing: it needs no unsubscribe link or sender block, but it still has to be a sound email.
            const hubFooter = engine.mode().mode === 'engine';
            const mail = renderEmail(template, { kind: 'test', values: sampleValues(ctx, siteOrigin(req), now), identity: ctx.identity, design: ctx.design, imageHosts: engine.status().emailConfig?.imageHosts || null, hubFooter, now });
            if (!mail.check.ok) {
                res.status(422).json({ ok: false, code: 'quality', errors: mail.check.errors });
                return;
            }
            const answer = await engine.sendRendered({ to, subject: mail.subject, html: mail.html, text: mail.text });
            res.status(answer.status || 502).json(answer.body || { ok: false });
        });

        /** The confirmation pages in the shop's own storefront look (its name and accent colour); noindex. */
        async function confirmPage(title, text, form = '') {
            let siteName = '';
            try {
                siteName = String((await shop?.getSiteName?.()) || '');
            }
            catch { /* the shop's default name */ }
            const accent = String(shop?.db?.getSettings?.()?.checkout?.accentColor || '') || undefined;
            return layout({ title, siteName, accent, body: `<div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${form}</div>` });
        }

        router.get('/email/confirm', async (req, res, next) => {
            if (!emailState.active())
                return next();
            res.set('Cache-Control', 'no-store');
            const token = String(req.query?.token || '').slice(0, 600);
            const read = emailState.readDoiToken(token, clock());
            if (!read.ok) {
                res.status(400).type('html').send(await confirmPage('Lenken virker ikke', read.code === 'expired' ? 'Lenken er for gammel. Meld deg på igjen.' : 'Lenken er ugyldig. Meld deg på igjen.'));
                return;
            }
            res.type('html').send(await confirmPage('Bekreft påmeldingen', 'Trykk på knappen for å bekrefte at du vil motta e-post.', `<form method="post" action="/api/cms/email/confirm"><input type="hidden" name="token" value="${escapeHtml(token)}"><button class="btn block" type="submit">Bekreft påmeldingen</button></form>`));
        });

        router.post('/email/confirm', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res, next) => {
            if (!emailState.active())
                return next();
            res.set('Cache-Control', 'no-store');
            const body = isPlainObject(req.body) ? req.body : {};
            const wantsJson = /application\/json/i.test(String(req.get('accept') || '')) || req.is('json') === 'json';
            const result = emailState.confirm(String(body.token || ''), { ip: emailState.clientAddress(req), now: clock() });
            if (wantsJson) {
                res.status(result.ok ? 200 : 400).json(result.ok ? { ok: true, already: result.already === true } : { ok: false, code: result.code });
                return;
            }
            res.status(result.ok ? 200 : 400).type('html').send(result.ok ? await confirmPage('Takk, du er påmeldt', 'Påmeldingen er bekreftet.') : await confirmPage('Lenken virker ikke', 'Lenken er ugyldig eller for gammel. Meld deg på igjen.'));
        });

        router.post('/email/signups/resume', ownerAuth, owner, (_req, res) => {
            if (!emailState.active()) {
                res.status(404).json({ message: 'Not found', code: 'disabled' });
                return;
            }
            res.json(emailState.resumeDoi());
        });

        router.get('/email/privacy-notice', async (req, res) => {
            if (!emailState.active()) {
                res.status(404).json({ message: 'Not found', code: 'disabled' });
                return;
            }
            const ctx = await emailState.renderContext();
            const lang = privacyLanguage(req.query?.lang, ctx.emailSettings.language);
            const feature = async (key) => {
                try {
                    return (await featureCheck(key))?.effective !== false;
                }
                catch {
                    return false;
                }
            };
            const checkout = ctx.shopSettings?.checkout || {};
            const parts = {
                newsletter: await emailState.newsletterEffective(),
                cartReminders: Boolean(checkout.reminderConsent) && ctx.emailSettings.recovery?.enabled !== false,
                reviewRequests: ctx.emailSettings.reviewRequest?.enabled !== false && (await feature('email.automations.reviewRequest')),
            };
            res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
            res.send(privacyNoticeHtml({ lang, identity: ctx.identity, siteName: ctx.name, privacyUrl: emailState.privacyUrl(), parts }));
        });
    }

    if (emailState && automations)
        mountAutomationRoutes();

    function mountAutomationRoutes() {
        function find(req, res) {
            res.set('Cache-Control', 'no-store');
            if (!emailState.active()) {
                res.status(404).json({ message: 'Not found', code: 'disabled' });
                return '';
            }
            const key = String(req.params.key || '');
            if (!AUTOMATION_KEYS.includes(key)) {
                res.status(404).json({ message: 'Unknown automation', code: 'unknown_automation' });
                return '';
            }
            return key;
        }

        /** The first field of a PUT body that has the wrong type, or ''. */
        function badField(key, body) {
            for (const [field, value] of Object.entries(body)) {
                if (field === 'enabled' && typeof value !== 'boolean')
                    return field;
                if (['afterDays', 'maxPerDay', 'repeatAfterDays'].includes(field) && !Number.isInteger(value))
                    return field;
                if (field === 'discount' && value !== null && !isPlainObject(value))
                    return field;
                if (field === 'googleReviewUrl' && typeof value !== 'string')
                    return field;
            }
            return '';
        }

        router.get('/email/automations/:key', ownerAuth, owner, (req, res) => {
            const key = find(req, res);
            if (key)
                res.json(automations.view(key));
        });

        router.put('/email/automations/:key', ownerAuth, owner, (req, res) => {
            const key = find(req, res);
            if (!key)
                return;
            const body = isPlainObject(req.body) ? req.body : {};
            const unknown = Object.keys(body).filter((field) => !AUTOMATION_FIELDS[key].includes(field));
            if (unknown.length) {
                res.status(400).json({ message: `Unknown fields: ${unknown.join(', ')}`, code: 'unknown_fields', fields: unknown });
                return;
            }
            const bad = badField(key, body);
            if (bad) {
                res.status(400).json({ message: `Wrong value for ${bad}`, code: 'bad_value', field: bad });
                return;
            }
            if (key === 'reviewRequest' && body.googleReviewUrl && !normalizeGoogleReviewUrl(body.googleReviewUrl)) {
                res.status(400).json({ message: 'Lim inn lenken fra Google (search.google.com/local/writereview eller g.page/r/...).', code: 'bad_google_review_url' });
                return;
            }
            const changed = settingsSpec.locked(() => {
                const current = readEmailSettings(dataPath);
                const part = { ...current[key], ...body };
                if (key === 'reviewRequest' && body.googleReviewUrl === '')
                    delete part.googleReviewUrl;
                const next = normalizeEmailSettings({ ...current, [key]: part });
                if (JSON.stringify(next[key]) === JSON.stringify(current[key]))
                    return false;
                next.meta = { rev: current.meta.rev + 1, specRev: current.meta.specRev };
                writeEmailSettings(dataPath, next);
                settingsSpec.stampEdited(`email.${key}`);
                return true;
            });
            automations.ensureDaily?.();
            res.json({ ...automations.view(key), changed });
        });
    }

    if (emailState && templates)
        mountTemplateRoutes();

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

    function campaignAnswer(res, result) {
        res.status(result?.status || 500).json(result?.body || { ok: false, code: 'disabled' });
    }

    // Owner and admin. While the engine is off, or campaigns are switched off, the handler answers 404.
    router.get('/email/campaigns', ownerAuth, owner, async (_req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.list());
    });
    router.post('/email/campaigns', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.create(req.body));
    });
    router.get('/email/campaigns/:id', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.get(req.params.id));
    });
    router.put('/email/campaigns/:id', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.update(req.params.id, req.body));
    });
    router.delete('/email/campaigns/:id', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.remove(req.params.id));
    });
    router.post('/email/campaigns/:id/preview', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.preview(req.params.id));
    });
    router.post('/email/campaigns/:id/send', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        const body = isPlainObject(req.body) ? req.body : {};
        campaignAnswer(res, await campaigns.send(req.params.id, { at: body.at }));
    });
    router.post('/email/campaigns/:id/copy', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.copy(req.params.id));
    });
    router.post('/email/campaigns/:id/cancel', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.cancel(req.params.id));
    });
    router.get('/email/campaigns/:id/results', ownerAuth, owner, async (req, res) => {
        if (!campaigns) {
            res.status(404).json({ ok: false, code: 'disabled', message: 'Not found' });
            return;
        }
        campaignAnswer(res, await campaigns.results(req.params.id));
    });

    router.get('/email/outbox', adminAuth, (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json({ mode: engine.mode().mode, items: engine.outbox.list(50) });
    });
}
