/**
 * Personal-data admin routes (the owner; docs/personal-data.md):
 *   GET  /admin/privacy/stores                 what is registered, with retention
 *   POST /admin/privacy/export { email, reason? }        one JSON with a section per store
 *   POST /admin/privacy/erase  { email, confirm, reason? }  confirm must repeat the address
 *   GET  /admin/privacy/retention              the retention mode and the last report (counts only)
 *   GET  /admin/privacy/access-log             the API's customer reads (hashes only), newest first
 * An Asoldi support session (SSO) must give a reason (400 without one); it goes into the
 * personal-data audit log and the sign-in audit log. The audit rows hold a hash of the address, and
 * a reason that names the address holds [e-post] in its place in both logs.
 */
import { requireOwner } from '../ranks.js';
import { normalizePrivacyEmail, reasonWithoutAddress } from './registry.js';

function clean(value, max = 500) {
    return String(value ?? '').trim().slice(0, max);
}

/** Express middleware: only the owner (403 otherwise); the answer is not cached. */
export function ownerOnly(req, res, next) {
    if (!requireOwner(req.actor)) {
        res.status(403).json({ message: 'Forbidden' });
        return;
    }
    res.set('Cache-Control', 'no-store');
    next();
}

/**
 * The actor and reason of a personal-data request: { actor, reason, support }, or null after
 * answering 400 reason_required for an Asoldi support session without a reason.
 */
export function privacyActor(req, res) {
    // Cut only after the address is taken out (reasonWithoutAddress), so no part of it stays.
    const reason = clean(req.body?.reason, 2000);
    const support = Boolean(req.admin?.sso);
    if (support && !reason) {
        res.status(400).json({ code: 'reason_required', message: 'Oppgi en grunn (Asoldi-støtte).' });
        return null;
    }
    return { actor: support ? `asoldi:${clean(req.admin?.by, 120) || 'support'}` : clean(req.actor?.username, 120) || 'owner', reason, support };
}

/**
 * Mount the routes. deps: registry, ownerAuth (any signed-in rank; the owner is checked here),
 * supportAudit(entry), accessLog (server/privacy/access-log.js; optional).
 */
export function mountPrivacyRoutes(router, { registry, ownerAuth, supportAudit = () => { }, accessLog = null }) {
    const owner = ownerOnly;
    const who = privacyActor;

    router.get('/admin/privacy/stores', ownerAuth, owner, (_req, res) => {
        res.json({ stores: registry.list() });
    });

    router.get('/admin/privacy/retention', ownerAuth, owner, (_req, res) => {
        res.json({ mode: registry.retentionMode(), report: registry.retentionReport() });
    });

    router.get('/admin/privacy/access-log', ownerAuth, owner, (req, res) => {
        res.json({ rows: accessLog ? accessLog.rows({ limit: Number(req.query?.limit) || 100 }) : [] });
    });

    router.post('/admin/privacy/export', ownerAuth, owner, async (req, res) => {
        const email = normalizePrivacyEmail(req.body?.email);
        if (!email) {
            res.status(400).json({ code: 'bad_email', message: 'Skriv en gyldig e-postadresse.' });
            return;
        }
        const actor = who(req, res);
        if (!actor)
            return;
        const data = await registry.exportFor(email);
        registry.noteExport(email, actor);
        if (actor.support)
            supportAudit({ action: 'privacy-export', by: actor.actor, reason: reasonWithoutAddress(email, actor.reason) });
        res.json(data);
    });

    router.post('/admin/privacy/erase', ownerAuth, owner, async (req, res) => {
        const email = normalizePrivacyEmail(req.body?.email);
        if (!email) {
            res.status(400).json({ code: 'bad_email', message: 'Skriv en gyldig e-postadresse.' });
            return;
        }
        if (normalizePrivacyEmail(req.body?.confirm) !== email) {
            res.status(400).json({ code: 'confirm_required', message: 'Skriv e-postadressen en gang til for å bekrefte slettingen.' });
            return;
        }
        const actor = who(req, res);
        if (!actor)
            return;
        const result = await registry.erase(email, actor);
        if (actor.support)
            supportAudit({ action: 'privacy-erase', by: actor.actor, reason: reasonWithoutAddress(email, actor.reason) });
        res.status(result.failed.length ? 207 : 200).json({ ok: result.failed.length === 0, ...result });
    });
}
