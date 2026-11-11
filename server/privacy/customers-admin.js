/**
 * Personal-data routes of one customer (docs/personal-data.md). The customer list, view, notes and
 * CSV export are in server/shop/admin-routes.js; these add what the record needs for a person's rights:
 *   GET  /shop/admin/customers/:id/privacy   staff: the consent summary read from the e-mail state
 *   POST /shop/admin/customers/:id/export    owner: { reason? } the person's data from every store
 *   POST /shop/admin/customers/:id/erase     owner: { confirm, reason? } confirm repeats the address
 * Both POSTs go through the personal-data registry (the one export and erase); an Asoldi support
 * session must give a reason (400 reason_required), which is written to both audit logs without the
 * address.
 */
import { eligibility } from '../email/email-state.js';
import { normalizePrivacyEmail, reasonWithoutAddress } from './registry.js';
import { ownerOnly, privacyActor } from './routes.js';

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function pick(source, keys) {
    if (!isPlainObject(source))
        return null;
    const out = {};
    for (const key of keys) {
        if (source[key] !== undefined)
            out[key] = source[key];
    }
    return out;
}

/** The consent summary of a customer row (no hashes of the visitor's address or of texts). */
export function consentSummary(row) {
    const state = isPlainObject(row?.emailState) ? row.emailState : {};
    const marketing = row?.consent?.marketing;
    return {
        eligibility: eligibility(row),
        marketing: marketing ? pick(marketing, ['status', 'at', 'source']) : null,
        evidence: pick(state.evidence, ['grade', 'at', 'formId', 'page', 'label', 'formHeading', 'button']),
        doubleOptIn: pick(state.doubleOptIn, ['required', 'sentAt', 'confirmedAt']),
        suppression: pick(state.suppression, ['scope', 'source', 'at']),
        cartReminder: pick(state.cartReminder, ['status', 'at', 'source']),
        softOptIn: pick(state.softOptIn, ['at', 'orderId']),
        automations: pick(state.automations, ['welcomeSentAt', 'winbackSentAt', 'reviewRequestedOrderIds']),
    };
}

/**
 * Mount the routes. deps: shop (customers), registry (server/privacy/registry.js), adminAuth (staff),
 * ownerAuth (any signed-in rank; the owner is checked here), supportAudit(entry).
 */
export function mountCustomerPrivacyRoutes(router, { shop, registry, adminAuth, ownerAuth, supportAudit = () => { } }) {
    function customerOf(req, res) {
        const row = shop.customers.getById(String(req.params.id || '').slice(0, 60));
        const email = normalizePrivacyEmail(row?.email);
        if (!row || !email) {
            res.status(404).json({ message: 'Fant ikke kunden.' });
            return null;
        }
        return { row, email };
    }

    router.get('/shop/admin/customers/:id/privacy', adminAuth, (req, res) => {
        res.set('Cache-Control', 'no-store');
        const found = customerOf(req, res);
        if (found)
            res.json({ id: found.row.id, ...consentSummary(found.row) });
    });

    router.post('/shop/admin/customers/:id/export', ownerAuth, ownerOnly, async (req, res) => {
        const found = customerOf(req, res);
        if (!found)
            return;
        const actor = privacyActor(req, res);
        if (!actor)
            return;
        const data = await registry.exportFor(found.email);
        registry.noteExport(found.email, actor);
        if (actor.support)
            supportAudit({ action: 'privacy-export', by: actor.actor, reason: reasonWithoutAddress(found.email, actor.reason) });
        res.json(data);
    });

    router.post('/shop/admin/customers/:id/erase', ownerAuth, ownerOnly, async (req, res) => {
        const found = customerOf(req, res);
        if (!found)
            return;
        if (normalizePrivacyEmail(req.body?.confirm) !== found.email) {
            res.status(400).json({ code: 'confirm_required', message: 'Skriv e-postadressen en gang til for å bekrefte slettingen.' });
            return;
        }
        const actor = privacyActor(req, res);
        if (!actor)
            return;
        const result = await registry.erase(found.email, actor);
        if (actor.support)
            supportAudit({ action: 'privacy-erase', by: actor.actor, reason: reasonWithoutAddress(found.email, actor.reason) });
        res.status(result.failed.length ? 207 : 200).json({ ok: result.failed.length === 0, ...result });
    });
}
