/**
 * Legal page routes.
 *
 *   GET  /legal/:kind                        public: the page as an HTML article (terms | privacy | cookies, or the
 *                                            route key legalTerms | legalPrivacy | legalCookies). ?format=json gives
 *                                            { kind, title, html, version, updatedAt, language }. 404 when the site
 *                                            uses its own addresses (code external, with the address), the pages are
 *                                            off, or the page does not apply (terms for a site without a shop).
 *   GET  /admin/legal                        the admin page's state (mode, versions, clauses, the check)
 *   PUT  /admin/legal                        owner: mode, addresses, return days, complaints address and the extra
 *                                            text of each page
 *   POST /admin/legal/regenerate             owner: read the hub's clauses again and regenerate what changed
 *   GET  /admin/legal/check?tier=3           the legal.pages publish check
 *   GET  /admin/legal/:kind/versions/:n      one saved version with its text (evidence)
 *   GET  /admin/legal/:kind/preview          the current text as saved, with its version, for the admin preview
 */
import { requireOwner } from '../ranks.js';
import { legalAdminView, legalKindOf } from '../view-models/legal.js';
import { LEGAL_KINDS } from './inputs.js';
import { normalizeLegalSettings } from './service.js';

function kindOrNull(res, value) {
    const kind = legalKindOf(value);
    if (!kind) res.status(404).json({ code: 'unknown_kind' });
    return kind || null;
}

/**
 * @param {import('express').Router} router
 * @param {object} deps legal (createLegalPages), adminAuth, ownerAuth, siteSettings, settingsSpec, clock
 */
export function mountLegalRoutes(router, { legal, adminAuth, ownerAuth, siteSettings, settingsSpec, clock = () => Date.now() }) {
    router.get('/legal/:kind', async (req, res) => {
        const kind = kindOrNull(res, req.params.kind);
        if (!kind) return;
        const page = await legal.article(kind);
        res.set('Cache-Control', 'no-cache');
        if (page.status === 'external') return res.status(404).json({ code: 'external', url: page.url });
        if (page.status !== 'ok') return res.status(404).json({ code: page.status === 'off' ? 'feature_off' : page.status });
        if (req.query.format === 'json') return res.json({ kind, title: page.title, html: page.html, version: page.version, updatedAt: page.at, language: page.language });
        res.type('html').send(page.article);
    });

    router.get('/admin/legal', adminAuth, async (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(legalAdminView(await legal.status()));
    });

    router.put('/admin/legal', ownerAuth, async (req, res) => {
        if (!requireOwner(req.actor)) return res.status(403).json({ message: 'Forbidden' });
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const next = normalizeLegalSettings({ ...(siteSettings.read().legal || {}), ...(body.settings && typeof body.settings === 'object' ? body.settings : {}) });
        for (const key of ['termsUrl', 'privacyUrl', 'cookiesUrl']) {
            const value = next[key];
            if (value && !/^(\/(?!\/)|https:\/\/)/i.test(value)) return res.status(400).json({ message: 'Invalid settings', errors: [{ field: key, code: 'bad_url' }] });
        }
        if (next.complaintsEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.complaintsEmail)) return res.status(400).json({ message: 'Invalid settings', errors: [{ field: 'complaintsEmail', code: 'bad_email' }] });
        settingsSpec.locked(() => {
            siteSettings.write('legal', next, new Date(clock()).toISOString());
            settingsSpec.stampEdited('legal');
        });
        if (body.extra && typeof body.extra === 'object') legal.store.setExtra(body.extra);
        legal.invalidate();
        await legal.refresh();
        return res.json(legalAdminView(await legal.status()));
    });

    router.post('/admin/legal/regenerate', ownerAuth, async (req, res) => {
        if (!requireOwner(req.actor)) return res.status(403).json({ message: 'Forbidden' });
        legal.invalidate();
        await legal.refresh({ fetchClauses: true });
        return res.json(legalAdminView(await legal.status()));
    });

    router.get('/admin/legal/check', adminAuth, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(await legal.check({ tier3: String(req.query.tier || '') === '3' }));
    });

    router.get('/admin/legal/:kind/versions/:n', adminAuth, (req, res) => {
        const kind = kindOrNull(res, req.params.kind);
        if (!kind) return;
        const row = legal.store.version(kind, req.params.n);
        if (!row) return res.status(404).json({ code: 'unknown_version' });
        return res.json({ kind, version: row.version, at: row.at, hash: row.hash, language: row.language, title: row.title, html: row.html });
    });

    router.get('/admin/legal/:kind/preview', adminAuth, async (req, res) => {
        const kind = kindOrNull(res, req.params.kind);
        if (!kind) return;
        await legal.ensureFresh();
        const row = legal.store.latest(kind);
        if (!row) return res.status(404).json({ code: 'not-generated' });
        return res.json({ kind, version: row.version, at: row.at, language: row.language, title: row.title, html: row.html });
    });
}

export { LEGAL_KINDS };
