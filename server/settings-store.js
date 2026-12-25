/**
 * The general settings page (site name, contact details, languages, admin accent colour).
 *
 *   GET /admin/settings/general   { values, rev }
 *   PUT /admin/settings/general   { values, rev }  (owner)
 *
 * The values live in the `general` section of site-settings.json, the same place a settings spec
 * writes it (settings-spec.js), so the page and the spec never disagree. `rev` is a hash of the
 * stored values: a save that carries a stale `rev` is refused with 409, so two people editing the
 * page cannot overwrite each other. A save stamps the section as edited, so a later spec reports a
 * conflict instead of overwriting it.
 */
import { sectionHash } from './settings-spec.js';
import { contrastRatio } from './ui/color.js';

export const GENERAL_LANGUAGES = Object.freeze(['nb', 'en']);
const ACCENT_MIN_CONTRAST = 4.5;

const clean = (value, max) => String(value ?? '').trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Stored general values with defaults filled in. */
export function normalizeGeneral(raw) {
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const languages = (Array.isArray(input.languages) ? input.languages : []).map((l) => clean(l, 10)).filter((l) => /^[a-z]{2}(-[A-Z]{2})?$/.test(l));
    return {
        siteName: clean(input.siteName, 120),
        contactEmail: clean(input.contactEmail, 160),
        phone: clean(input.phone, 40),
        languages: [...new Set(languages)].slice(0, 10),
        currency: /^[A-Z]{3}$/.test(clean(input.currency, 3)) ? clean(input.currency, 3) : '',
        adminAccent: /^#[0-9a-f]{6}$/i.test(clean(input.adminAccent, 7)) ? clean(input.adminAccent, 7).toLowerCase() : '',
    };
}

/**
 * Checks a save. Returns { ok: true, values } or { ok: false, errors: { field: code } } with codes
 * the page maps to its own texts (email, accentContrast).
 */
export function validateGeneral(input) {
    const values = normalizeGeneral(input);
    const errors = {};
    for (const field of ['siteName', 'contactEmail', 'phone', 'adminAccent']) {
        const sent = input?.[field];
        if (sent !== undefined && sent !== null && typeof sent !== 'string')
            errors[field] = 'text';
    }
    if (input?.languages != null && !Array.isArray(input.languages))
        errors.languages = 'text';
    if (input?.currency != null && typeof input.currency !== 'string')
        errors.currency = 'text';
    if (values.contactEmail && !EMAIL.test(values.contactEmail))
        errors.contactEmail = 'email';
    if (clean(input?.adminAccent, 7) && !values.adminAccent)
        errors.adminAccent = 'color';
    else if (values.adminAccent && contrastRatio(values.adminAccent, '#ffffff') < ACCENT_MIN_CONTRAST)
        errors.adminAccent = 'accentContrast';
    return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}

/**
 * The store over the site settings. `siteSettings` is createSiteSettings(); `settingsSpec` gives
 * stampEdited and locked.
 */
export function createGeneralSettings({ siteSettings, settingsSpec, clock = () => Date.now() }) {
    const stored = () => normalizeGeneral(siteSettings.read().general);
    const rev = (values) => sectionHash(values);

    function read() {
        const values = stored();
        return { values, rev: rev(values) };
    }

    /** Save `values` if `expectedRev` is still current. Returns { status, body }. */
    function write(input, expectedRev) {
        const checked = validateGeneral(input);
        if (!checked.ok)
            return { status: 400, body: { message: 'Invalid settings', errors: checked.errors } };
        return settingsSpec.locked(() => {
            const current = read();
            if (expectedRev !== undefined && String(expectedRev) !== current.rev)
                return { status: 409, body: { message: 'The settings changed since you opened the page.', ...current } };
            // A field the page does not send keeps its stored value (a spec may carry fields the page has no input for).
            const sentFields = new Set(Object.keys(input && typeof input === 'object' ? input : {}));
            const merged = { ...current.values };
            for (const field of Object.keys(checked.values)) {
                if (sentFields.has(field))
                    merged[field] = checked.values[field];
            }
            siteSettings.write('general', merged, new Date(clock()).toISOString());
            settingsSpec.stampEdited('general');
            return { status: 200, body: { values: merged, rev: rev(merged) } };
        });
    }

    return { read, write };
}
