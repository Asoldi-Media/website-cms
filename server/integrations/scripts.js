/**
 * Script slots and the consent banner config.
 * Nothing is injected until a tracker or a script slot is configured, and a page
 * with no config is returned unchanged. GA4, the Meta pixel and marketing scripts
 * stay out until the site has a privacy page.
 */
import { sectionHash } from '../settings-spec.js';
import { readCapiToken, tokenAcceptable, writeCapiToken } from './meta-capi.js';

const GA4_RE = /^G-[A-Z0-9]{4,20}$/;
const PIXEL_RE = /^\d{5,20}$/;
const TEST_CODE_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SECRET_KEYS = ['capiToken', 'metaCapiToken', 'accessToken', 'token'];
const CATEGORIES = new Set(['necessary', 'analytics', 'marketing']);
const RUNTIME_SRC = '/api/cms/consent-runtime.js?v=1';

let provider = null;

/** Where injectIntegrations reads the live site settings. Pass null to clear it. */
export function setIntegrationsProvider(fn) {
    provider = typeof fn === 'function' ? fn : null;
}

/** Drop the provider so a later test sees an unconfigured site. */
export function resetIntegrationsProvider() {
    provider = null;
}

function cleanUrl(value) {
    const raw = String(value || '').trim();
    if (!raw || /[\r\n]/.test(raw) || raw.length > 300) return '';
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    if (/^https?:\/\//i.test(raw)) return raw;
    return '';
}

function legalPage(pages) {
    for (const page of Array.isArray(pages) ? pages : []) {
        if (page && page.kind === 'legal' && typeof page.route === 'string' && /privacy|personvern/i.test(page.route)) return page.route;
    }
    return '';
}

function textSide(value) {
    return {
        title: String(value?.title || '').trim().slice(0, 200),
        body: String(value?.body || '').trim().slice(0, 2000),
    };
}

/**
 * What the public page should inject, or { active: false }.
 * @param {{ sections?: object, pages?: object[] }} input
 */
export function integrationView({ sections = {}, pages = [] } = {}) {
    const integrations = sections?.integrations && typeof sections.integrations === 'object' ? sections.integrations : {};
    const consent = integrations.consent && typeof integrations.consent === 'object' ? integrations.consent : {};
    const enabled = consent.enabled === 'off' || consent.enabled === 'on' ? consent.enabled : 'auto';
    if (enabled === 'off') return { active: false };
    const privacy = cleanUrl(consent.privacyUrl) || cleanUrl(sections?.legal?.privacyUrl) || legalPage(pages);
    const scripts = [];
    for (const raw of Array.isArray(integrations.scripts) ? integrations.scripts : []) {
        if (!raw || raw.active === false) continue;
        const category = CATEGORIES.has(raw.category) ? raw.category : '';
        const code = String(raw.code || '').slice(0, 20000);
        if (!category || !code.trim()) continue;
        if (category === 'marketing' && !privacy) continue;
        const id = String(raw.id || `s${scripts.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || `s${scripts.length + 1}`;
        scripts.push({ id, placement: raw.placement === 'head' ? 'head' : 'body-end', category, code });
    }
    const ga4 = privacy && GA4_RE.test(String(integrations.ga4MeasurementId || '')) ? integrations.ga4MeasurementId : '';
    const meta = privacy && PIXEL_RE.test(String(integrations.metaPixelId || '')) ? integrations.metaPixelId : '';
    const active = Boolean(ga4 || meta || scripts.length);
    if (!active) return { active: false };
    const en = textSide(consent.text?.en);
    const nb = textSide(consent.text?.nb);
    const version = Number.isInteger(consent.version) && consent.version > 0 && consent.version < 1000000 ? consent.version : 1;
    return {
        active: true,
        banner: Boolean(ga4 || meta || scripts.some((script) => script.category !== 'necessary')),
        version,
        ga4,
        meta,
        privacyUrl: privacy,
        text: {
            en: {
                title: en.title || 'Cookies and similar tools',
                body: en.body || 'Choose which tools this site may use. Necessary tools stay on.',
            },
            nb,
        },
        scripts,
    };
}

function readProvided() {
    if (!provider) return null;
    try {
        const value = provider();
        if (!value) return null;
        if (value.active === true || value.active === false) return value;
        return integrationView(value);
    } catch {
        return null;
    }
}

function escapeAttr(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function plainScript(script) {
    const body = String(script.code || '').replace(/<\/script/gi, '<\\/script');
    return `<script type="text/plain" data-cms-consent="${script.category}" data-cms-script="${escapeAttr(script.id)}" data-cms-placement="${script.placement}">${body}</script>`;
}

/**
 * Insert the consent config, held scripts and the consent runtime.
 * Returns the same string when the editor is open, the page already has the runtime,
 * or nothing is configured.
 */
export function injectIntegrations(html, { editor = false, view = null } = {}) {
    if (typeof html !== 'string' || !html || editor) return html;
    if (html.includes('consent-runtime.js') || html.includes('id="cms-consent-config"')) return html;
    const resolved = view || readProvided();
    if (!resolved?.active) return html;
    const config = {
        version: resolved.version,
        banner: resolved.banner === true,
        ga4: resolved.ga4 || '',
        meta: resolved.meta || '',
        privacyUrl: resolved.privacyUrl || '',
        text: resolved.text || {},
    };
    let head = `<script type="application/json" id="cms-consent-config">${JSON.stringify(config).replace(/</g, '\\u003c')}</script>`;
    let body = `<script src="${RUNTIME_SRC}" defer></script>`;
    for (const script of resolved.scripts || []) {
        const tag = plainScript(script);
        if (script.placement === 'head') head += tag;
        else body = tag + body;
    }
    let out = html;
    if (/<\/head>/i.test(out)) out = out.replace(/<\/head>/i, `${head}</head>`);
    else out = head + out;
    if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, `${body}</body>`);
    else out += body;
    return out;
}

/** Script and image addresses that point at GA4 or Meta. A planted tag counts. */
export function countThirdParty(html) {
    const srcs = [...String(html || '').matchAll(/<(?:script|img)\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((match) => match[1]);
    return {
        gtag: srcs.filter((src) => /googletagmanager\.com/i.test(src)).length,
        ga: srcs.filter((src) => /google-analytics\.com/i.test(src)).length,
        fb: srcs.filter((src) => /connect\.facebook\.net|fbevents\.js/i.test(src)).length,
    };
}

function integrationsOf(siteSettings) {
    const row = siteSettings.read().integrations;
    return row && typeof row === 'object' && !Array.isArray(row) ? row : {};
}

/** The integrations section without a Conversions API token, which never belongs in this file. */
function withoutSecrets(row) {
    const next = { ...row };
    for (const key of SECRET_KEYS)
        delete next[key];
    return next;
}

function sliceOf(row) {
    return {
        ga4MeasurementId: String(row.ga4MeasurementId || ''),
        metaPixelId: String(row.metaPixelId || ''),
        scripts: Array.isArray(row.scripts) ? row.scripts : [],
    };
}

function normalizeScripts(list) {
    const out = [];
    for (const raw of Array.isArray(list) ? list.slice(0, 30) : []) {
        if (!raw || typeof raw !== 'object') continue;
        const category = CATEGORIES.has(raw.category) ? raw.category : '';
        const code = String(raw.code || '').slice(0, 20000);
        if (!category || !code.trim()) continue;
        const id = String(raw.id || `s${out.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || `s${out.length + 1}`;
        out.push({
            id,
            name: String(raw.name || '').trim().slice(0, 80),
            placement: raw.placement === 'head' ? 'head' : 'body-end',
            category,
            code,
            active: raw.active !== false,
        });
    }
    return out;
}

/**
 * Admin read and write for the integrations and consent sections.
 * A save of GA4, the pixel or a marketing script without a privacy URL is refused.
 */
export function createIntegrationSettings({ siteSettings, settingsSpec = null, dataPath = '' } = {}) {
    function privacyNow(extra = '') {
        const sections = siteSettings.read();
        return cleanUrl(extra) || cleanUrl(sections.integrations?.consent?.privacyUrl) || cleanUrl(sections.legal?.privacyUrl);
    }
    return {
        integrations: {
            read() {
                const values = sliceOf(integrationsOf(siteSettings));
                return { rev: sectionHash(values), values };
            },
            write(values, rev) {
                const current = integrationsOf(siteSettings);
                const slice = sliceOf(current);
                if (sectionHash(slice) !== rev) return { status: 409, body: { message: 'stale' } };
                const ga4 = String(values?.ga4MeasurementId || '').trim();
                const pixel = String(values?.metaPixelId || '').trim();
                const errors = {};
                if (ga4 && !GA4_RE.test(ga4)) errors.ga4MeasurementId = 'ga4';
                if (pixel && !PIXEL_RE.test(pixel)) errors.metaPixelId = 'pixel';
                const scripts = normalizeScripts(values?.scripts);
                const needsPrivacy = Boolean(ga4 || pixel || scripts.some((script) => script.active !== false && script.category === 'marketing'));
                if (needsPrivacy && !privacyNow()) errors.privacyUrl = 'privacyUrl';
                if (Object.keys(errors).length) return { status: 400, body: { errors } };
                siteSettings.write('integrations', { ...withoutSecrets(current), ga4MeasurementId: ga4, metaPixelId: pixel, scripts });
                settingsSpec?.stampEdited?.('integrations');
                return { status: 200, body: this.read() };
            },
        },
        consent: {
            read() {
                const row = integrationsOf(siteSettings).consent;
                const consent = row && typeof row === 'object' ? row : {};
                const values = {
                    enabled: consent.enabled === 'off' || consent.enabled === 'on' ? consent.enabled : 'auto',
                    version: Number.isInteger(consent.version) && consent.version > 0 ? consent.version : 1,
                    privacyUrl: cleanUrl(consent.privacyUrl) || cleanUrl(siteSettings.read().legal?.privacyUrl),
                    text: { nb: textSide(consent.text?.nb), en: textSide(consent.text?.en) },
                };
                return { rev: sectionHash(values), values };
            },
            write(values, rev) {
                const currentView = this.read();
                if (currentView.rev !== rev) return { status: 409, body: { message: 'stale' } };
                const privacyUrl = cleanUrl(values?.privacyUrl);
                const enabled = values?.enabled === 'off' || values?.enabled === 'on' ? values.enabled : 'auto';
                const version = Number.isInteger(Number(values?.version)) ? Number(values.version) : currentView.values.version;
                const safeVersion = version > 0 && version < 1000000 ? version : 1;
                const current = integrationsOf(siteSettings);
                const next = {
                    ...withoutSecrets(current),
                    consent: {
                        enabled,
                        version: safeVersion,
                        privacyUrl,
                        text: { nb: textSide(values?.text?.nb), en: textSide(values?.text?.en) },
                    },
                };
                siteSettings.write('integrations', next);
                if (privacyUrl) {
                    const legal = siteSettings.read().legal;
                    siteSettings.write('legal', { ...(legal && typeof legal === 'object' ? legal : {}), privacyUrl });
                    settingsSpec?.stampEdited?.('legal');
                }
                settingsSpec?.stampEdited?.('integrations');
                return { status: 200, body: this.read() };
            },
        },
        meta: {
            read() {
                const row = integrationsOf(siteSettings);
                const values = {
                    metaPixelId: String(row.metaPixelId || ''),
                    testEventCode: String(row.metaTestEventCode || ''),
                    tokenSet: Boolean(readCapiToken(dataPath)),
                };
                return { rev: sectionHash(values), values };
            },
            write(values, rev) {
                const currentView = this.read();
                if (currentView.rev !== rev)
                    return { status: 409, body: { message: 'stale' } };
                const current = integrationsOf(siteSettings);
                const pixel = String(values?.metaPixelId ?? current.metaPixelId ?? '').trim();
                const testCode = String(values?.testEventCode ?? '').trim();
                let token = readCapiToken(dataPath);
                if (values?.clearToken === true)
                    token = '';
                else if (typeof values?.capiToken === 'string' && values.capiToken.trim())
                    token = values.capiToken.trim();
                const errors = {};
                if (pixel && !PIXEL_RE.test(pixel))
                    errors.metaPixelId = 'pixel';
                if (testCode && !TEST_CODE_RE.test(testCode))
                    errors.testEventCode = 'testEventCode';
                if (token && !tokenAcceptable(token))
                    errors.capiToken = 'token';
                if ((token || pixel) && !privacyNow())
                    errors.privacyUrl = 'privacyUrl';
                if (Object.keys(errors).length)
                    return { status: 400, body: { errors } };
                if (!writeCapiToken(dataPath, token))
                    return { status: 400, body: { errors: { capiToken: 'token' } } };
                siteSettings.write('integrations', { ...withoutSecrets(current), metaPixelId: pixel, metaTestEventCode: testCode });
                settingsSpec?.stampEdited?.('integrations');
                return { status: 200, body: this.read() };
            },
        },
    };
}
