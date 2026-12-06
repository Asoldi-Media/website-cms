/**
 * The client's data export: what a cancelling client takes with them (the hub builds the zip from it,
 * lib/export-package.js in the hub).
 *
 *   buildCmsExport({ store, shop, now }) -> { kind, version, exportedAt, sections, counts }
 *   mountExportRoutes(router, { ownerAuth, store, shop, clock })   GET /admin/export/data (owner only)
 *
 * sections: products, orders, customers, posts, forms, consent. Each row carries the columns the hub's
 * CSV uses (id, name, ... see COLUMN_KEYS) plus the full detail of the record, so the JSON file loses
 * nothing and the CSV stays flat. Customers and consent rows carry the consent evidence: the status,
 * where it was given, the exact text shown, the time and the double opt-in state.
 *
 * What is never in it: server code, the site credential, the admin account and password hash, the
 * site key, sessions and tokens, test orders. The route only reads: nothing is written but one audit
 * line with the counts (no customer data). One CMS holds one client's site, so every row is that
 * client's; the hub drops anything it cannot attribute.
 */
import { ownerOnly } from './privacy/routes.js';

export const EXPORT_KIND = 'asoldi.cms-export';
export const EXPORT_VERSION = 1;
export const EXPORT_SECTIONS = Object.freeze(['products', 'orders', 'customers', 'posts', 'forms', 'consent']);

const text = (value) => String(value ?? '').trim();

/** The double opt-in state of a customer, as the admin customer list shows it. */
function doubleOptIn(customer) {
    const d = customer.emailState?.doubleOptIn;
    if (!customer.consent?.marketing)
        return '';
    return d?.confirmedAt ? 'bekreftet' : d?.sentAt ? 'sendt' : d?.required === false ? 'ikke krevd' : 'ikke sendt';
}

function postText(post) {
    return (Array.isArray(post.blocks) ? post.blocks : [])
        .map((block) => text(block?.text ?? block?.html ?? block?.content ?? block?.value ?? ''))
        .filter(Boolean)
        .join('\n\n');
}

function productRow(p, currency) {
    return {
        id: text(p.id),
        name: text(p.name),
        sku: text(p.sku),
        price: p.price ?? '',
        currency,
        status: text(p.status),
        description: text(p.description),
        handle: text(p.handle),
        detail: p,
    };
}

function orderRow(o) {
    const lines = Array.isArray(o.lines) ? o.lines : [];
    const total = Number.isFinite(Number(o.totalMinor)) && o.totalMinor !== undefined ? Number(o.totalMinor) / 100 : o.amount ?? '';
    return {
        id: text(o.id),
        number: text(o.number),
        createdAt: text(o.createdAt),
        status: text(o.status),
        customerId: text(o.customerId),
        email: text(o.customerEmail),
        total,
        currency: text(o.currency),
        items: lines.length ? lines.map((l) => `${l.quantity} x ${l.name}`).join('; ') : text(o.productName),
        detail: o,
    };
}

function customerRow(c) {
    const m = c.consent?.marketing || null;
    return {
        id: text(c.id),
        name: text(c.name),
        email: text(c.email),
        phone: text(c.phone),
        createdAt: text(c.createdAt),
        consentStatus: m?.status || '',
        consentSource: m?.source || '',
        consentTextShown: m?.text || '',
        consentTime: m?.at || '',
        doubleOptInState: doubleOptIn(c),
        orderCount: c.orderCount ?? 0,
        totalSpentMinor: c.totalSpentMinor ?? 0,
        address: c.address ?? null,
        tags: Array.isArray(c.tags) ? c.tags : [],
        note: text(c.note),
        detail: c,
    };
}

function postRow(p) {
    return { id: text(p.id), title: text(p.title), slug: text(p.slug), status: text(p.status), publishedAt: text(p.publishedAt), body: postText(p), detail: p };
}

function formRow(s) {
    return { id: text(s.id), form: text(s.formLabel || s.formId), submittedAt: text(s.createdAt), name: text(s.name), email: text(s.email), message: text(s.message), detail: s };
}

/** One row per recorded consent: a customer's marketing consent and a list sign-up's accept flags. */
function consentRows(customers, leads) {
    const rows = [];
    for (const c of customers) {
        const m = c.consent?.marketing;
        if (!m)
            continue;
        rows.push({ id: `customer:${text(c.id)}`, subject: text(c.email), purpose: 'marketing', status: text(m.status), source: text(m.source), textShown: text(m.text), time: text(m.at), doubleOptInState: doubleOptIn(c), textHash: text(m.textHash) });
    }
    for (const l of leads) {
        if (l.marketingAccept)
            rows.push({ id: `lead:${text(l.id)}`, subject: text(l.email), purpose: 'marketing', status: 'granted', source: text(l.source || l.formId || l.listId), textShown: '', time: text(l.marketingAcceptAt), doubleOptInState: '' });
        if (l.termsAccept)
            rows.push({ id: `lead-terms:${text(l.id)}`, subject: text(l.email), purpose: 'terms', status: 'granted', source: text(l.source || l.formId || l.listId), textShown: '', time: text(l.termsAcceptedAt), doubleOptInState: '' });
    }
    return rows;
}

/** The whole export as plain data. Reads only. */
export function buildCmsExport({ store, shop, now = () => Date.now() } = {}) {
    const currency = text(shop?.db?.getSettings?.()?.currency || 'nok').toUpperCase();
    const customers = shop?.customers?.list?.({ all: true })?.items || [];
    const leads = store.getAllLeads?.() || [];
    const sections = {
        products: store.getAllProducts().map((p) => productRow(p, currency)),
        orders: store.getAllOrders().filter((o) => !o.test).map(orderRow),
        customers: customers.map(customerRow),
        posts: store.getAllPosts().map(postRow),
        forms: (store.getAllSubmissions?.() || []).map(formRow),
        consent: consentRows(customers, leads),
    };
    const counts = Object.fromEntries(EXPORT_SECTIONS.map((name) => [name, sections[name].length]));
    return { kind: EXPORT_KIND, version: EXPORT_VERSION, exportedAt: new Date(now()).toISOString(), sections, counts };
}

/** GET /admin/export/data: the owner's session (the hub's single sign-on for Asoldi support included). */
export function mountExportRoutes(router, { ownerAuth, store, shop, clock = () => Date.now() }) {
    router.get('/admin/export/data', ownerAuth, ownerOnly, (req, res) => {
        const data = buildCmsExport({ store, shop, now: clock });
        shop?.db?.audit?.({ action: 'cms-export', by: text(req.actor?.username) || 'owner', counts: data.counts });
        res.json(data);
    });
}
