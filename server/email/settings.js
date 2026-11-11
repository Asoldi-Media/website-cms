/**
 * Email settings of this site ({dataPath}/cms/email/settings.json) and the `email` section of the
 * settings spec.
 *
 * Asoldi's spec writer sends an `email` section (sender, identity, recovery steps, welcome,
 * win-back, review requests, campaigns, owner notifications, evidence and email feature toggles).
 * applyEmailSpec merges it part by part into the stored settings. A part the owner changed in the
 * admin (its edit time `email.<part>` in the settings-spec edit map) is left alone unless the spec
 * forces the email section; skipped parts come back as conflicts. The edit times are not stored in
 * this file: `meta.editedAt` is read through from the one edit map of the settings spec.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';

export const EMAIL_SETTINGS_VERSION = 1;
/**
 * True while no email engine reads these settings: the section is then reported as stored (and kept as
 * deferred), not as applied. The engine that sends from them sets this to false.
 */
export const EMAIL_SECTION_STORE_ONLY = true;
/** Parts of the email section that are applied (and edited) one by one. */
export const EMAIL_SPEC_PARTS = Object.freeze(['sender', 'identity', 'recovery', 'welcome', 'winback', 'reviewRequest', 'campaigns', 'ownerNotifications', 'evidence', 'features', 'design', 'signup']);
const MIN_DELAY = 30;
const MAX_DELAY = 43_200;

/** {dataPath}/cms/email/settings.json */
export function emailSettingsPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'email', 'settings.json');
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value, max = 200) {
    return String(value ?? '').trim().slice(0, max);
}

function int(value, fallback, min, max) {
    const n = Number(value);
    return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Keys of the design tokens (server/email/brand-templates.js resolves the empty ones from the site). */
export const DESIGN_KEYS = Object.freeze(['logoUrl', 'logoText', 'accent', 'accentText', 'background', 'surface', 'text', 'muted', 'font', 'radius', 'footerText', 'addressOverride']);
/** Public signup limits (double opt-in mail cooldown and the surge guard). */
export const SIGNUP_DEFAULTS = Object.freeze({ cooldownDays: 7, maxUnconfirmedSends: 2, alertPerDay: 30, pauseAbovePerDay: 100, minFillSeconds: 3 });

function normalizeDesign(raw) {
    const src = isPlainObject(raw) ? raw : {};
    const out = {};
    for (const key of DESIGN_KEYS) {
        if (src[key] === undefined || src[key] === null)
            continue;
        out[key] = key === 'radius' ? int(src[key], 8, 0, 32) : text(src[key], key === 'font' ? 160 : 200);
    }
    return out;
}

function normalizeSignup(raw) {
    const src = isPlainObject(raw) ? raw : {};
    return {
        cooldownDays: int(src.cooldownDays, SIGNUP_DEFAULTS.cooldownDays, 0, 90),
        maxUnconfirmedSends: int(src.maxUnconfirmedSends, SIGNUP_DEFAULTS.maxUnconfirmedSends, 1, 10),
        alertPerDay: int(src.alertPerDay, SIGNUP_DEFAULTS.alertPerDay, 1, 100000),
        pauseAbovePerDay: int(src.pauseAbovePerDay, SIGNUP_DEFAULTS.pauseAbovePerDay, 1, 100000),
        minFillSeconds: int(src.minFillSeconds, SIGNUP_DEFAULTS.minFillSeconds, 0, 60),
    };
}

function normalizeDiscount(raw) {
    if (!isPlainObject(raw) || !['percent', 'amount', 'free_shipping'].includes(raw.type))
        return null;
    const out = { type: raw.type, value: Math.max(0, Number(raw.value) || 0), validDays: int(raw.validDays, 7, 1, 30) };
    if (raw.minSubtotal !== undefined && Number.isFinite(Number(raw.minSubtotal)))
        out.minSubtotal = Math.max(0, Number(raw.minSubtotal));
    return out;
}

/**
 * A Google review link the owner may put in review requests: https on search.google.com with the path
 * /local/writereview, or on g.page with a path under /r/. Anything else gives ''.
 */
export function normalizeGoogleReviewUrl(value) {
    const raw = text(value, 500);
    if (!raw)
        return '';
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        return '';
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.port)
        return '';
    const host = url.hostname.toLowerCase();
    const ok = (host === 'search.google.com' && url.pathname === '/local/writereview') || (host === 'g.page' && /^\/r\/[^/]+/.test(url.pathname));
    return ok ? url.href : '';
}

function own(object, key) {
    return isPlainObject(object) && Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined;
}

/** The optional win-back fields, present only when set (a site that never set them keeps the same file). */
function optionalWinbackFields(src) {
    const out = {};
    if (own(src, 'maxPerDay') && src.maxPerDay !== null)
        out.maxPerDay = int(src.maxPerDay, 20, 1, 500);
    if (own(src, 'repeatAfterDays') && src.repeatAfterDays !== null)
        out.repeatAfterDays = int(src.repeatAfterDays, 180, 30, 730);
    if (own(src, 'discount'))
        out.discount = normalizeDiscount(src.discount);
    return out;
}

/** The optional review request field, present only when it holds a valid link. */
function optionalReviewFields(src) {
    const url = own(src, 'googleReviewUrl') ? normalizeGoogleReviewUrl(src.googleReviewUrl) : '';
    return url ? { googleReviewUrl: url } : {};
}

/** Recovery steps: 1 to 3, delays 30 minutes to 30 days and strictly increasing. */
export function normalizeRecoverySteps(raw, fallbackDiscount = null) {
    const steps = [];
    for (const [i, step] of (Array.isArray(raw) ? raw : []).slice(0, 3).entries()) {
        const delayMinutes = int(step?.delayMinutes, NaN, MIN_DELAY, MAX_DELAY);
        if (!Number.isFinite(delayMinutes) || (steps.length && delayMinutes <= steps.at(-1).delayMinutes))
            continue;
        steps.push({
            delayMinutes,
            template: text(step?.template, 60) || `cart-recovery-${i + 1}`,
            discount: step?.discount !== undefined ? normalizeDiscount(step.discount) : normalizeDiscount(fallbackDiscount),
        });
    }
    return steps;
}

/** Defaults for a site that has no email settings yet (no automatic email starts on its own). */
export function defaultEmailSettings({ siteName = '' } = {}) {
    return {
        version: EMAIL_SETTINGS_VERSION,
        sender: { name: text(siteName, 80), replyTo: '' },
        identity: { legalName: '', orgNumber: '', address: '', email: '' },
        language: 'nb',
        consent: { mode: 'explicit', doubleOptIn: true, reminderRequiresEmail: true },
        recovery: { enabled: true, idleMinutes: 60, steps: normalizeRecoverySteps([{ delayMinutes: 60 }, { delayMinutes: 1440 }]) },
        welcome: { enabled: false, template: 'welcome', discount: null },
        reviewRequest: { enabled: true, template: 'review-request' },
        winback: { enabled: false, afterDays: 90, template: 'winback' },
        campaigns: { enabled: true },
        ownerNotifications: { checkoutStarted: 'off', dailyDigest: false },
        evidence: {},
        meta: { rev: 0, specRev: 0 },
    };
}

/** Stored settings with defaults filled in and values clamped. */
export function normalizeEmailSettings(raw = {}) {
    const base = defaultEmailSettings();
    const src = isPlainObject(raw) ? raw : {};
    const recovery = isPlainObject(src.recovery) ? src.recovery : {};
    const steps = normalizeRecoverySteps(recovery.steps);
    const owner = isPlainObject(src.ownerNotifications) ? src.ownerNotifications : {};
    const evidence = {};
    for (const [key, value] of Object.entries(isPlainObject(src.evidence) ? src.evidence : {}).slice(0, 30))
        evidence[text(key, 80)] = text(value, 500);
    return {
        ...base,
        sender: { name: text(src.sender?.name ?? base.sender.name, 80), replyTo: text(src.sender?.replyTo, 254) },
        identity: { legalName: text(src.identity?.legalName, 120), orgNumber: text(src.identity?.orgNumber, 30), ...(text(src.identity?.personalName, 120) ? { personalName: text(src.identity?.personalName, 120) } : {}), address: text(src.identity?.address, 200), email: text(src.identity?.email, 254) },
        language: text(src.language, 10) || base.language,
        consent: isPlainObject(src.consent) ? { ...base.consent, ...src.consent } : base.consent,
        recovery: { ...base.recovery, enabled: recovery.enabled !== false, idleMinutes: int(recovery.idleMinutes, 60, 15, 1440), steps: steps.length ? steps : base.recovery.steps },
        welcome: { ...base.welcome, enabled: src.welcome?.enabled === true, discount: normalizeDiscount(src.welcome?.discount) },
        reviewRequest: { ...base.reviewRequest, enabled: src.reviewRequest?.enabled !== false, ...optionalReviewFields(src.reviewRequest) },
        winback: { ...base.winback, enabled: src.winback?.enabled === true, afterDays: int(src.winback?.afterDays, 90, 14, 730), ...optionalWinbackFields(src.winback) },
        campaigns: { enabled: src.campaigns?.enabled !== false },
        ownerNotifications: {
            checkoutStarted: ['off', 'instant', 'digest'].includes(owner.checkoutStarted) ? owner.checkoutStarted : 'off',
            dailyDigest: owner.dailyDigest === true,
        },
        evidence,
        // Present only when set, so a site that never used them keeps the same file and the same answers.
        ...(isPlainObject(src.design) ? { design: normalizeDesign(src.design) } : {}),
        ...(isPlainObject(src.signup) ? { signup: normalizeSignup(src.signup) } : {}),
        meta: { rev: int(src.meta?.rev, 0, 0, 1e9), specRev: int(src.meta?.specRev, 0, 0, 1e9) },
    };
}

/** The stored settings (normalized). `editedAt` (the settings-spec edit map) fills meta.editedAt. */
export function readEmailSettings(dataPath, { editedAt = null } = {}) {
    let raw = {};
    try {
        if (existsSync(emailSettingsPath(dataPath)))
            raw = JSON.parse(readFileSync(emailSettingsPath(dataPath), 'utf8'));
    }
    catch { /* defaults */ }
    const settings = normalizeEmailSettings(raw);
    if (editedAt) {
        settings.meta.editedAt = Object.fromEntries(EMAIL_SPEC_PARTS.filter((part) => (part !== 'design' && part !== 'signup') || editedAt[`email.${part}`]).map((part) => [part, editedAt[`email.${part}`] || '']));
    }
    return settings;
}

/** Write the settings (normalized, atomic). */
export function writeEmailSettings(dataPath, settings) {
    const next = normalizeEmailSettings(settings);
    delete next.meta.editedAt;
    writeJsonAtomic(emailSettingsPath(dataPath), next);
    return next;
}

/**
 * Merge a valid spec `email` section into the settings. Parts in `skip` stay as they are.
 * Returns { next, applied: [parts], skipped: [parts] }; `features` is reported but applied by the
 * caller (it lives in the feature toggles, not in this file).
 */
export function applyEmailSpec(current, section, { skip = new Set() } = {}) {
    const next = normalizeEmailSettings(current);
    const spec = isPlainObject(section) ? section : {};
    const applied = [];
    const skipped = [];
    for (const part of EMAIL_SPEC_PARTS) {
        if (spec[part] === undefined)
            continue;
        if (skip.has(part)) {
            skipped.push(part);
            continue;
        }
        const value = spec[part];
        switch (part) {
            case 'sender':
                next.sender = { ...next.sender, ...pick(value, ['name', 'replyTo']) };
                break;
            case 'identity':
                next.identity = { ...next.identity, ...pick(value, ['legalName', 'orgNumber', 'personalName', 'address', 'email']) };
                break;
            case 'recovery': {
                const steps = value.steps !== undefined ? normalizeRecoverySteps(value.steps, value.discount ?? null) : null;
                next.recovery = { ...next.recovery, ...(typeof value.enabled === 'boolean' ? { enabled: value.enabled } : {}), ...(steps && steps.length ? { steps } : {}) };
                if (!steps && value.discount !== undefined)
                    next.recovery.steps = next.recovery.steps.map((step) => ({ ...step, discount: normalizeDiscount(value.discount) }));
                break;
            }
            case 'welcome':
                next.welcome = { ...next.welcome, ...(typeof value.enabled === 'boolean' ? { enabled: value.enabled } : {}), ...(value.discount !== undefined ? { discount: normalizeDiscount(value.discount) } : {}) };
                break;
            case 'winback':
                next.winback = { ...next.winback, ...pick(value, ['enabled', 'afterDays']) };
                break;
            case 'reviewRequest':
            case 'campaigns':
                next[part] = { ...next[part], ...pick(value, ['enabled']) };
                break;
            case 'ownerNotifications':
                next.ownerNotifications = { ...next.ownerNotifications, ...pick(value, ['checkoutStarted', 'dailyDigest']) };
                break;
            case 'evidence':
                next.evidence = { ...value };
                break;
            case 'design':
                next.design = { ...(next.design || {}), ...pick(value, DESIGN_KEYS) };
                break;
            case 'signup':
                next.signup = { ...(next.signup || {}), ...pick(value, Object.keys(SIGNUP_DEFAULTS)) };
                break;
            default:
                break;
        }
        applied.push(part);
    }
    return { next: normalizeEmailSettings(next), applied, skipped };
}

function pick(value, keys) {
    const out = {};
    for (const key of keys) {
        if (isPlainObject(value) && value[key] !== undefined)
            out[key] = value[key];
    }
    return out;
}

/**
 * Register the `email` section with a settings spec. `featureStore.applySpecToggles` takes the
 * section's `features`; `getConfig()` gives the hub config it resolves them against.
 */
export function registerEmailSection(settingsSpec, { dataPath, featureStore = null, getConfig = () => null }) {
    settingsSpec.registerSection('email', {
        storeOnly: EMAIL_SECTION_STORE_ONLY,
        apply(value, ctx = {}) {
            const editedAt = ctx.editedAt || {};
            const skip = ctx.force ? new Set() : new Set(EMAIL_SPEC_PARTS.filter((part) => editedAt[`email.${part}`]));
            const current = readEmailSettings(dataPath);
            const { next, applied, skipped } = applyEmailSpec(current, value, { skip });
            next.meta = { rev: current.meta.rev + 1, specRev: Number.isInteger(value?.rev) ? value.rev : Number(ctx.rev) || 0 };
            writeEmailSettings(dataPath, next);
            if (applied.includes('features') && featureStore)
                featureStore.applySpecToggles(value.features, { config: ctx.config || getConfig() });
            return {
                conflicts: skipped.map((part) => `email.${part}`),
                cleared: ctx.force ? EMAIL_SPEC_PARTS.map((part) => `email.${part}`) : [],
            };
        },
        read: () => readEmailSettings(dataPath, { editedAt: settingsSpec.readState().editedAt }),
    });
}
