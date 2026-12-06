/**
 * The email state of a contact: which consent it rests on, whether the double opt-in is done, the
 * cart reminder choice and the opt-out mirror, kept on the customer record (`emailState`, written
 * through customers.patchEmail) so a contact lives in one place.
 *
 * eligibility(row) is computed, never typed by hand:
 *   eligible     consent.marketing granted on evidence of grade checkout, form-label or admin-import,
 *                the double opt-in confirmed when it is required, not suppressed
 *   pending_doi  granted, but the double opt-in is required and not confirmed yet
 *   unverified   a consent from before the engine, or from /leads without a confirmation
 *   suppressed   an unsubscribe, bounce, complaint or block (the hub's rows mirrored here)
 *   none         no marketing consent
 * Terms and privacy boxes are never consent. A visitor's own timestamp is never kept.
 *
 * Everything here applies only while the engine is on for the site (mode engine, local or paused);
 * a site in legacy mode keeps its old behaviour exactly (active() is false).
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { NO_EVENTS } from '../events.js';
import { zonedDate } from '../scheduler.js';
import { consentTextHash, normalizeCustomerEmail } from '../shop/customers.js';
import { generateSystemTemplate, generateSystemTemplates, resolveDesign } from './brand-templates.js';
import { emailDataDir } from './hub.js';
import { renderEmail } from './render.js';
import { SIGNUP_DEFAULTS, readEmailSettings } from './settings.js';

export const ELIGIBILITY = Object.freeze(['eligible', 'pending_doi', 'unverified', 'suppressed', 'none']);
export const STATE_MIGRATION_VERSION = 2;
/** The double opt-in link works for 7 days. */
export const DOI_TOKEN_MS = 7 * 24 * 60 * 60_000;
/** A contact that never confirmed is kept 30 days after its last confirmation mail (the customers retention rule). */
export const UNCONFIRMED_KEEP_MS = 30 * 24 * 60 * 60_000;
export const FORM_TS_MAX_MS = 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const ACTIVE_MODES = new Set(['engine', 'local', 'paused']);

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

/** The eligibility of a customer row (see the table above). */
export function eligibility(row) {
    const state = isPlainObject(row?.emailState) ? row.emailState : {};
    if (state.suppression)
        return 'suppressed';
    const marketing = row?.consent?.marketing;
    if (!marketing || marketing.status !== 'granted')
        return 'none';
    const evidence = state.evidence;
    if (!isPlainObject(evidence) || !evidence.grade)
        return 'unverified';
    const doi = isPlainObject(state.doubleOptIn) ? state.doubleOptIn : {};
    const confirmed = Boolean(doi.confirmedAt);
    switch (evidence.grade) {
        case 'checkout':
            return 'eligible';
        case 'form-label':
        case 'admin-import':
            return doi.required && !confirmed ? 'pending_doi' : 'eligible';
        case 'lead-api':
            // A lead from outside a bound form counts only after the owner of the address confirmed it.
            return confirmed ? 'eligible' : doi.required ? 'pending_doi' : 'unverified';
        default:
            return 'unverified';
    }
}

/** The sender identity of marketing mail: the shop's seller block, then email.identity, field by field. */
export function resolveIdentity({ shopSettings = null, emailSettings = null } = {}) {
    const seller = shopSettings?.seller || {};
    const own = emailSettings?.identity || {};
    const sellerAddress = [seller.address, [seller.postal, seller.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return {
        legalName: clean(seller.legalName) || clean(own.legalName),
        orgNumber: clean(seller.orgNumber) || clean(own.orgNumber),
        personalName: clean(own.personalName),
        address: clean(sellerAddress) || clean(own.address),
        email: clean(seller.email) || clean(own.email),
    };
}

function hmac(key, text) {
    return createHmac('sha256', key).update(text).digest('base64url').slice(0, 27);
}

function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * deps: dataPath, clock, customers (shop/customers.js), engine (email/index.js), events, store
 * (server/store.js), templates (email-templates.js store), shop (getCheckout, db), getSeed(),
 * featureCheck(key) -> { effective }, hasher ({ ipHash }), forwardOwner(form, mapped, extra, page),
 * siteName(), log.
 */
export function createEmailState({ dataPath, clock = () => Date.now(), customers, engine, events = NO_EVENTS, store, templates, shop, getSeed = () => null, featureCheck = async () => ({ effective: true }), hasher, clientAddress = () => '', forwardOwner = async () => false, siteName = async () => '', log = console } = {}) {
    const pending = new Set();
    const metaFile = join(emailDataDir(dataPath), 'state-meta.json');
    const signupsFile = join(emailDataDir(dataPath), 'signups.json');

    /** True while the engine is on for this site; false (legacy, unknown) leaves every old behaviour alone. */
    function active() {
        return ACTIVE_MODES.has(engine.mode().mode);
    }

    const settings = () => readEmailSettings(dataPath);
    const signupConfig = () => ({ ...SIGNUP_DEFAULTS, ...(settings().signup || {}) });

    function track(promise) {
        const p = Promise.resolve(promise).catch((error) => log.warn?.(`[cms] Email state: ${error?.message || error}`));
        pending.add(p);
        p.finally(() => pending.delete(p));
        return p;
    }

    /** Resolves when the work started by signups and events so far has finished (tests, shutdown). */
    async function settled() {
        while (pending.size)
            await Promise.all([...pending]);
    }

    /* ------------------------------------------------------------------ time trap */

    const tsKey = () => engine.secrets.deriveKey('form-ts');

    /** A signed render time for the forms runtime: "<ms>.<mac>". */
    function issueFormTs(now = clock()) {
        return `${now}.${hmac(tsKey(), String(now))}`;
    }

    /**
     * What the `_ts` of a submission says: { present, valid, tooFast, tooOld }. A missing `_ts`
     * (a browser without scripts) is present:false and is let through; a made-up one is not valid.
     */
    function checkFormTs(value, now = clock()) {
        const text = clean(value, 80);
        if (!text)
            return { present: false, valid: false, tooFast: false, tooOld: false };
        const dot = text.indexOf('.');
        const at = Number(text.slice(0, dot));
        if (dot < 1 || !Number.isFinite(at) || !safeEqual(text.slice(dot + 1), hmac(tsKey(), String(at))))
            return { present: true, valid: false, tooFast: false, tooOld: false };
        const age = now - at;
        return { present: true, valid: true, tooFast: age < signupConfig().minFillSeconds * 1000, tooOld: age > FORM_TS_MAX_MS || age < 0 };
    }

    /* ------------------------------------------------------------------ writes */

    function evidenceOf({ grade, label = '', formHeading = '', button = '', formId = '', page = '', ip = '', ipHash = '' }, at) {
        const text = clean(label, 1000) || [clean(formHeading, 200), clean(button, 100)].filter(Boolean).join(' ');
        return {
            grade,
            label: clean(label, 1000),
            formHeading: clean(formHeading, 200),
            button: clean(button, 100),
            formId: clean(formId, 120),
            page: clean(page, 300),
            textHash: text ? consentTextHash(text) : '',
            ipHash: ipHash || (ip && hasher ? hasher.ipHash(ip) : ''),
            at: new Date(at).toISOString(),
        };
    }

    /**
     * Merge `patch` into a contact's emailState, with the eligibility computed on the result.
     * Emits customer.consent_changed when the eligibility changes. Returns the row.
     */
    function commit(address, patch, { create = false, source = '', from: knownFrom = null } = {}) {
        const before = customers.get(address);
        const from = knownFrom || (before ? eligibility(before) : 'none');
        const preview = { ...(before || { consent: { marketing: null } }), emailState: { ...(before?.emailState || {}), ...patch } };
        const row = customers.patchEmail(address, { ...patch, eligibility: eligibility(preview) }, { create });
        if (!row)
            return null;
        const to = eligibility(row);
        if (to !== from)
            events.emit('customer.consent_changed', { email: address, from, to, source: clean(source, 40) });
        return row;
    }

    /**
     * Record a marketing consent with its evidence. grade: checkout | form-label | lead-api |
     * admin-import. The time is always the server's. Returns { address, eligibility, needsDoi }.
     */
    function recordConsent({ email, grade, label = '', formHeading = '', button = '', formId = '', page = '', ip = '', ipHash = '', doubleOptIn = null, strictDoi = false }) {
        const address = normalizeCustomerEmail(email);
        if (!address)
            return null;
        const now = clock();
        const at = new Date(now).toISOString();
        const before = customers.get(address);
        const was = before ? eligibility(before) : 'none';
        const evidence = evidenceOf({ grade, label, formHeading, button, formId, page, ip, ipHash }, now);
        const text = clean(label, 1000) || [clean(formHeading, 200), clean(button, 100)].filter(Boolean).join(' ');
        // Someone who opted out and signs up again always confirms again. So does a lead from outside a bound form and a sign-up without a consent box: the setting never turns the confirmation off for them.
        const required = doubleOptIn !== null ? doubleOptIn : grade === 'checkout' ? false : was === 'suppressed' || grade === 'lead-api' || strictDoi || settings().consent.doubleOptIn !== false;
        const previous = isPlainObject(before?.emailState?.doubleOptIn) ? before.emailState.doubleOptIn : {};
        const alreadyGood = was === 'eligible' && before?.emailState?.evidence?.grade !== 'legacy';
        if (alreadyGood && grade !== 'checkout') {
            // Signing up again when already eligible changes nothing: no new mail, no downgrade, the first evidence stays.
            return { address, eligibility: was, needsDoi: false };
        }
        customers.setMarketingConsent(address, { granted: true, source: grade, text, ipHash: evidence.ipHash });
        const unconfirmed = previous.required && !previous.confirmedAt;
        const doi = {
            required,
            sends: unconfirmed ? Number(previous.sends) || 0 : 0,
            sentAt: unconfirmed ? clean(previous.sentAt, 40) : '',
            sentTotal: Math.max(Number(previous.sentTotal) || 0, Number(previous.sends) || 0),
            confirmedAt: required ? '' : at,
            confirmIpHash: '',
        };
        const row = commit(address, { evidence, doubleOptIn: doi }, { create: true, source: grade, from: was });
        return { address, eligibility: eligibility(row), needsDoi: required && !doi.confirmedAt };
    }

    /** The cart reminder choice ('granted' or 'withdrawn') of an address. */
    function recordCartReminder({ email, granted, textHash = '' }) {
        const address = normalizeCustomerEmail(email);
        if (!address)
            return null;
        const row = customers.get(address);
        const current = row?.emailState?.cartReminder;
        if (!granted && current?.status !== 'granted')
            return null;
        if (granted && current?.status === 'granted' && current.textHash === textHash)
            return row;
        const cartReminder = { status: granted ? 'granted' : 'withdrawn', at: new Date(clock()).toISOString(), source: 'checkout-checkbox', textHash };
        return commit(address, { cartReminder }, { create: granted, source: 'cart-reminder' });
    }

    /* ------------------------------------------------------------------ signups */

    function readSignups() {
        try {
            const raw = existsSync(signupsFile) ? JSON.parse(readFileSync(signupsFile, 'utf8')) : {};
            return isPlainObject(raw) ? raw : {};
        }
        catch {
            return {};
        }
    }

    /** Count a signup against today's allowance: { count, alert, paused }. */
    function noteSignup(now) {
        const cfg = signupConfig();
        const day = zonedDate(now, 'Europe/Oslo');
        const state = readSignups();
        const next = { version: 1, day, count: state.day === day ? Number(state.count) || 0 : 0, alertedDay: clean(state.alertedDay, 12), pausedAt: clean(state.pausedAt, 40), resumedDay: clean(state.resumedDay, 12) };
        next.count += 1;
        let alert = false;
        if (next.count > cfg.alertPerDay && next.alertedDay !== day) {
            next.alertedDay = day;
            alert = true;
        }
        if (next.count > cfg.pauseAbovePerDay && !next.pausedAt && next.resumedDay !== day)
            next.pausedAt = new Date(now).toISOString();
        writeJsonAtomic(signupsFile, next);
        return { count: next.count, alert, paused: Boolean(next.pausedAt) };
    }

    /** True while the double opt-in mail is paused for the site (a signup surge). */
    function doiPaused() {
        return Boolean(clean(readSignups().pausedAt, 40));
    }

    /** The owner or Superadmin lets the double opt-in mail go again. */
    function resumeDoi() {
        const state = readSignups();
        if (!state.pausedAt)
            return { resumed: false };
        writeJsonAtomic(signupsFile, { ...state, pausedAt: '', resumedDay: zonedDate(clock(), 'Europe/Oslo') });
        return { resumed: true };
    }

    function doiToken(address, now = clock()) {
        const body = Buffer.from(JSON.stringify({ e: address, t: now })).toString('base64url');
        return `${body}.${hmac(engine.secrets.deriveKey('doi'), body)}`;
    }

    function readDoiToken(token, now = clock()) {
        const text = clean(token, 600);
        const dot = text.lastIndexOf('.');
        if (dot < 1)
            return { ok: false, code: 'invalid' };
        const body = text.slice(0, dot);
        if (!safeEqual(text.slice(dot + 1), hmac(engine.secrets.deriveKey('doi'), body)))
            return { ok: false, code: 'invalid' };
        try {
            const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
            if (!normalizeCustomerEmail(data.e) || !Number.isFinite(Number(data.t)))
                return { ok: false, code: 'invalid' };
            if (now - Number(data.t) > DOI_TOKEN_MS)
                return { ok: false, code: 'expired' };
            return { ok: true, address: normalizeCustomerEmail(data.e) };
        }
        catch {
            return { ok: false, code: 'invalid' };
        }
    }

    /** The site's privacy page for the consent line: a legal page of the seed, the one that looks like a privacy page first. */
    function privacyUrl() {
        const pages = (getSeed()?.pages || []).filter((page) => page?.kind === 'legal' && typeof page.route === 'string' && page.route.startsWith('/'));
        const likely = pages.find((page) => /privacy|personvern|privatliv|integritet/i.test(`${page.route} ${page.title || ''}`));
        return (likely || pages[0])?.route || '';
    }

    /** The template (stored, else generated) and what it needs to render for this site. */
    async function renderContext() {
        const emailSettings = settings();
        const shopSettings = shop?.db?.getSettings?.() || null;
        const name = await siteName();
        const design = resolveDesign({ design: emailSettings.design, seed: getSeed(), shopAccent: shopSettings?.checkout?.accentColor, siteName: name });
        return { emailSettings, shopSettings, name, design, identity: resolveIdentity({ shopSettings, emailSettings }) };
    }

    async function templateFor(key, ctx) {
        return templates?.getById?.(key) || generateSystemTemplate(key, { design: ctx.design, language: ctx.emailSettings.language, siteName: ctx.name });
    }

    /**
     * Send the double opt-in mail to an address that is pending_doi, within the limits: one mail
     * per cooldownDays, at most maxUnconfirmedSends in all, nothing while the site is paused.
     * Resolves { sent, reason }.
     */
    async function requestDoi(address, { origin = '', now = clock() } = {}) {
        const row = customers.get(address);
        const state = eligibility(row);
        const doi = row?.emailState?.doubleOptIn || {};
        // A marketing opt-out that signs up again may confirm again; a bounce, complaint or block (scope all) never gets mail.
        const signedUpAgain = state === 'suppressed' && row.emailState.suppression?.scope !== 'all' && doi.required && !doi.confirmedAt && row.consent?.marketing?.status === 'granted';
        if (!row || (state !== 'pending_doi' && !signedUpAgain))
            return { sent: false, reason: 'not_pending' };
        const cfg = signupConfig();
        if (doiPaused())
            return { sent: false, reason: 'paused' };
        if ((Number(doi.sends) || 0) >= cfg.maxUnconfirmedSends)
            return { sent: false, reason: 'max_unconfirmed' };
        const last = Date.parse(doi.sentAt || '');
        if (Number.isFinite(last) && now - last < cfg.cooldownDays * DAY_MS)
            return { sent: false, reason: 'cooldown' };
        // The hub dedupes on kind, ref and step, so the step counts every mail ever sent to the address, not only since the last sign-up.
        const sentTotal = Math.max(Number(doi.sentTotal) || 0, Number(doi.sends) || 0);
        const ctx = await renderContext();
        const template = await templateFor('double-opt-in', ctx);
        const base = clean(origin || shop?.origin?.() || '', 300).replace(/\/$/, '');
        if (!/^https?:\/\//i.test(base))
            return { sent: false, reason: 'no_origin' };
        const confirmUrl = `${base}/api/cms/email/confirm?token=${encodeURIComponent(doiToken(address, now))}`;
        const hubFooter = engine.mode().mode === 'engine';
        const mail = renderEmail(template, { kind: 'double-opt-in', identity: ctx.identity, design: ctx.design, now, hubFooter, values: { firstName: clean(row.name).split(/\s+/)[0] || '', shopName: ctx.name, shopUrl: base, confirmUrl, email: address } });
        if (!mail.check.ok)
            return { sent: false, reason: 'quality', errors: mail.check.errors };
        const answer = await engine.send({ kind: 'double-opt-in', ref: `doi:${hmac(engine.secrets.deriveKey('doi-ref'), address)}`, step: sentTotal + 1, to: { email: address }, subject: mail.subject, html: mail.html, text: mail.text });
        const refused = answer.status !== 200 || answer.body?.ok === false;
        const code = clean(answer.body?.code, 60);
        // The hub already holds this step (a mail it delivered whose answer was lost, or a count that started over after an erase): move on to the next step so a later attempt is not refused again.
        if (refused && code === 'duplicate') {
            commit(address, { doubleOptIn: { ...doi, sentTotal: sentTotal + 1 } }, { source: 'doi-duplicate' });
            return { sent: false, reason: 'duplicate' };
        }
        if (refused)
            return { sent: false, reason: code || `status_${answer.status}` };
        commit(address, { doubleOptIn: { ...doi, sends: (Number(doi.sends) || 0) + 1, sentTotal: sentTotal + 1, sentAt: new Date(now).toISOString() } }, { source: 'doi-mail' });
        return { sent: true };
    }

    /**
     * A visitor asked to join a list (a bound form or POST /leads). Records the consent as pending
     * and sends the double opt-in mail. consentGiven false does nothing. Resolves a summary.
     */
    async function signup({ email, grade, form = null, page = '', ip = '', origin = '', consentGiven = true, strictDoi = false }) {
        if (!consentGiven)
            return { recorded: false, reason: 'no_consent' };
        const address = normalizeCustomerEmail(email);
        if (!address)
            return { recorded: false, reason: 'bad_email' };
        const now = clock();
        const evidence = isPlainObject(form?.consentEvidence) ? form.consentEvidence : {};
        const counted = noteSignup(now);
        if (counted.alert) {
            await forwardOwner({ id: 'email-signup-surge', label: 'Mange påmeldinger', purpose: 'other' }, { name: 'Nettsted', message: `Mer enn ${signupConfig().alertPerDay} påmeldinger i dag. Ved ${signupConfig().pauseAbovePerDay} stoppes bekreftelses-e-postene til du åpner dem igjen.` }, {}, '').catch(() => false);
        }
        const recorded = recordConsent({
            email: address,
            grade,
            label: grade === 'form-label' ? evidence.label : '',
            formHeading: evidence.formHeading,
            button: evidence.buttonText,
            formId: form?.id || '',
            page: page || evidence.route || '',
            ip,
            strictDoi,
        });
        if (!recorded)
            return { recorded: false, reason: 'bad_email' };
        const result = { recorded: true, eligibility: recorded.eligibility, doi: null };
        if (recorded.needsDoi)
            result.doi = await requestDoi(recorded.address, { origin, now });
        syncContact(recorded.address);
        return result;
    }

    /** The double opt-in link was used (POST): { ok, code?, already?, eligibility? }. */
    function confirm(token, { ip = '', now = clock() } = {}) {
        const read = readDoiToken(token, now);
        if (!read.ok)
            return read;
        const row = customers.get(read.address);
        const doi = row?.emailState?.doubleOptIn;
        if (!row || !doi?.required || row.consent?.marketing?.status !== 'granted')
            return { ok: false, code: 'unknown' };
        if (doi.confirmedAt)
            return { ok: true, already: true, eligibility: eligibility(row) };
        const patch = { doubleOptIn: { ...doi, confirmedAt: new Date(now).toISOString(), confirmIpHash: ip && hasher ? hasher.ipHash(ip) : '' } };
        // A new confirmed signup lifts a local opt-out, unless the hub's mirror still holds one.
        if (row.emailState.suppression && !engine.isSuppressed(read.address, 'campaign'))
            patch.suppression = null;
        const updated = commit(read.address, patch, { source: 'doi-confirmed' });
        syncContact(read.address);
        return { ok: true, eligibility: eligibility(updated) };
    }

    /* ------------------------------------------------------------------ hub rows, orders, events */

    /** The hub's opt-out rows reached the mirror: mirror them onto the contacts. */
    function applySuppression(items) {
        let changed = 0;
        for (const item of Array.isArray(items) ? items : []) {
            const address = normalizeCustomerEmail(item?.email);
            if (!address)
                continue;
            const row = customers.get(address);
            if (!row)
                continue;
            const scope = ['none', 'marketing', 'all'].includes(item.scope) ? item.scope : 'marketing';
            const current = row.emailState?.suppression || null;
            if (scope === 'none') {
                if (current)
                    commit(address, { suppression: null }, { source: 'hub-resubscribe' });
                changed += current ? 1 : 0;
                continue;
            }
            if (current && current.scope === scope)
                continue;
            commit(address, { suppression: { scope, source: clean(item.source, 40) || 'hub', at: clean(item.at, 40) || new Date(clock()).toISOString() } }, { source: 'hub-suppression' });
            changed += 1;
        }
        return changed;
    }

    function onOrderPaid(data) {
        const address = normalizeCustomerEmail(data?.customerEmail);
        if (!address)
            return;
        const checkout = shop?.getCheckout?.(clean(data.checkoutRef, 80));
        const evidence = isPlainObject(checkout?.consentEvidence) ? checkout.consentEvidence : null;
        if (!evidence)
            return;
        if (evidence.marketing?.ticked) {
            recordConsent({ email: address, grade: 'checkout', label: evidence.marketing.text, formId: 'checkout', page: '/api/cms/cart', ipHash: clean(evidence.ipHash, 80), doubleOptIn: false });
        }
        if (evidence.reminder?.ticked)
            recordCartReminder({ email: address, granted: true, textHash: clean(evidence.reminder.textHash, 90) });
        const soft = evidence.softOptIn;
        if (soft?.shown && !soft.optedOut && settings().consent.mode === 'softOptIn') {
            const row = customers.get(address);
            if (row && !row.emailState?.suppression)
                commit(address, { softOptIn: { at: new Date(clock()).toISOString(), orderId: clean(data.orderId, 80), textHash: clean(soft.textHash, 90) } }, { source: 'soft-opt-in' });
        }
    }

    /** A hub contact sync, only when the hub's email block asks for it (config.email.syncContacts). */
    function syncContact(address) {
        if (engine.mode().mode !== 'engine' || engine.status().emailConfig?.syncContacts !== true)
            return;
        const row = customers.get(address);
        const send = row && eligibility(row) === 'eligible' ? engine.hub.contacts({ upsert: [{ email: address }] }) : engine.hub.contacts({ remove: [{ email: address }] });
        track(send);
    }

    const handlers = {
        'order.paid': (data) => onOrderPaid(data),
        'checkout.started': (data) => {
            if (data?.email)
                recordCartReminder({ email: data.email, granted: data.consent === true, textHash: clean(data.reminderTextHash, 90) });
        },
        'checkout.email_captured': (data) => {
            if (data?.email)
                recordCartReminder({ email: data.email, granted: data.consent?.cartReminder === true, textHash: clean(data.reminderTextHash, 90) });
        },
    };
    events.subscribe?.('email-state', {
        types: Object.keys(handlers),
        handle: (event) => {
            if (!active())
                return;
            track(Promise.resolve().then(() => handlers[event.type]?.(event.data || {})));
        },
    });

    /* ------------------------------------------------------------------ migration */

    function readMeta() {
        try {
            const raw = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : {};
            return isPlainObject(raw) ? raw : {};
        }
        catch {
            return {};
        }
    }

    /** Step 1: every consent from before the engine becomes `unverified` (never eligible). */
    function migrateLegacyConsents() {
        let marked = 0;
        const seen = new Set();
        for (const lead of store.getAllLeads()) {
            const address = normalizeCustomerEmail(lead.email);
            if (!address || lead.marketingAccept !== true || seen.has(address))
                continue;
            seen.add(address);
            const row = customers.get(address);
            if (row?.emailState?.evidence?.grade)
                continue;
            if (!row || row.consent?.marketing?.status !== 'granted')
                customers.setMarketingConsent(address, { granted: true, source: 'legacy-lead', text: '' });
            commit(address, { evidence: { grade: 'legacy', source: clean(lead.source, 80), formId: clean(lead.formId, 120), at: clean(lead.marketingAcceptAt, 40) } }, { create: true, source: 'migration' });
            marked += 1;
        }
        for (const row of customers.all()) {
            if (row.consent?.marketing?.status !== 'granted' || row.emailState?.evidence?.grade || seen.has(row.email))
                continue;
            commit(row.email, { evidence: { grade: 'legacy', source: clean(row.consent.marketing.source, 80), at: clean(row.consent.marketing.at, 40) } }, { source: 'migration' });
            marked += 1;
        }
        return marked;
    }

    /** Step 2: the nine system templates, added where missing (an owner's row is never touched). */
    async function seedSystemTemplates() {
        if (!templates?.seedSystem)
            return [];
        const ctx = await renderContext();
        return templates.seedSystem(generateSystemTemplates({ design: ctx.design, language: ctx.emailSettings.language, siteName: ctx.name }));
    }

    /**
     * Run the engine migration once (state-meta.json holds the version): legacy consents become
     * unverified, the system templates are added. Does nothing while the engine is off.
     */
    let migrating = null;
    function ensureMigrated() {
        if (migrating)
            return migrating;
        if (!active() || readMeta().version >= STATE_MIGRATION_VERSION)
            return Promise.resolve({ ran: false });
        // One run at a time in this process (the boot and the first tick can ask together).
        migrating = (async () => {
            const marked = migrateLegacyConsents();
            const seeded = await seedSystemTemplates();
            writeJsonAtomic(metaFile, { version: STATE_MIGRATION_VERSION, at: new Date(clock()).toISOString(), marked, seeded: seeded.length });
            return { ran: true, marked, seeded };
        })().finally(() => {
            migrating = null;
        });
        return migrating;
    }

    /**
     * Contacts that asked to join and never confirmed, 30 days after the last confirmation mail (or
     * after they were made). A count only: nothing is removed here; removing contacts is a decision
     * of the privacy retention settings, not of this module.
     */
    function removeUnconfirmed(now) {
        if (!active())
            return 0;
        let count = 0;
        for (const row of customers.all()) {
            const doi = row.emailState?.doubleOptIn;
            if (!doi?.required || doi.confirmedAt || row.orderIds.length || row.emailState?.suppression)
                continue;
            if (eligibility(row) !== 'pending_doi')
                continue;
            const last = Date.parse(doi.sentAt || row.createdAt || '');
            if (Number.isFinite(last) && now - last > UNCONFIRMED_KEEP_MS)
                count += 1;
        }
        return count;
    }

    async function newsletterEffective() {
        try {
            return (await featureCheck('email.newsletter')).effective !== false;
        }
        catch {
            return true;
        }
    }

    engine.onSuppression?.((items) => applySuppression(items));
    engine.onTick?.(() => ensureMigrated());
    if (active())
        track(ensureMigrated());

    return {
        active,
        settings,
        signupConfig,
        eligibility,
        issueFormTs,
        checkFormTs,
        recordConsent,
        recordCartReminder,
        signup,
        requestDoi,
        confirm,
        doiToken,
        readDoiToken,
        doiPaused,
        resumeDoi,
        applySuppression,
        removeUnconfirmed,
        onOrderPaid,
        migrateLegacyConsents,
        seedSystemTemplates,
        ensureMigrated,
        newsletterEffective,
        renderContext,
        templateFor,
        track,
        settled,
        clientAddress,
        privacyUrl,
        hashIp: (ip) => (ip && hasher ? hasher.ipHash(ip) : ''),
    };
}
