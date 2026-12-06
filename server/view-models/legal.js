/**
 * Views of the legal pages: the article a visitor reads (the public route, the page in the site shell, the
 * admin preview) and the status the admin page shows.
 */
import { KIND_ROUTE_KEYS, LEGAL_KINDS } from '../legal/inputs.js';

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

export const KIND_SLUGS = Object.freeze({ terms: 'terms', privacy: 'privacy', cookies: 'cookies', legalTerms: 'terms', legalPrivacy: 'privacy', legalCookies: 'cookies' });

/** The page kind for a URL parameter (`terms`, `legalTerms`, ...), or '' when it is none. */
export function legalKindOf(value) {
    const key = String(value ?? '');
    return Object.hasOwn(KIND_SLUGS, key) ? KIND_SLUGS[key] : '';
}

/** The route key of a page kind. */
export function routeKeyOf(kind) {
    return KIND_ROUTE_KEYS[kind] || '';
}

/** "14. november 2026" / "14 November 2026" in Oslo time. */
export function dateText(iso, language) {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return '';
    return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'nb-NO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Oslo' }).format(at);
}

/** The version line at the bottom of a page. */
export function versionLine({ version, at, language }) {
    const date = dateText(at, language);
    return language === 'en' ? `Version ${version} · updated ${date}` : `Versjon ${version} · oppdatert ${date}`;
}

/** The article for one saved version: heading, text and the version line. */
export function legalArticle({ kind, title, html, version, at, language }) {
    return `<article class="cms-legal" data-legal-kind="${esc(kind)}" data-legal-version="${esc(version)}" lang="${esc(language)}"><h1>${esc(title)}</h1>${html}<p class="cms-legal-version" data-legal-version-line><small>${esc(versionLine({ version, at, language }))}</small></p></article>`;
}

/**
 * The public path visitors see from the template, when a file there is served instead of the generated page.
 * External mode, a switched-off feature and a kind that does not apply leave no generated page to replace.
 * @returns {string}
 */
export function keptTemplatePath({ mode, enabled, applicable, path, hasFile }) {
    if (mode === 'external' || enabled === false || !applicable || !hasFile) return '';
    const urlPath = String(path || '');
    return urlPath.startsWith('/') ? urlPath : '';
}

/**
 * What the admin page shows.
 * @param {object} state from the service: mode, enabled, kinds, clauses, check, legal settings, templateFiles
 */
export function legalAdminView(state) {
    const templateFiles = new Set(Array.isArray(state.templateFiles) ? state.templateFiles : []);
    return {
        mode: state.mode,
        enabled: state.enabled,
        language: state.language,
        settings: state.settings,
        extra: state.extra,
        clauses: state.clauses,
        kinds: LEGAL_KINDS.map((kind) => {
            const path = state.paths?.[kind] || '';
            const row = {
                kind,
                routeKey: KIND_ROUTE_KEYS[kind],
                path,
                applicable: Boolean(state.kinds?.[kind]?.applicable),
                version: state.kinds?.[kind]?.version || 0,
                updatedAt: state.kinds?.[kind]?.updatedAt || '',
                versions: state.kinds?.[kind]?.versions || [],
                reason: state.kinds?.[kind]?.reason || '',
            };
            const kept = keptTemplatePath({ mode: state.mode, enabled: state.enabled, applicable: row.applicable, path, hasFile: templateFiles.has(kind) });
            if (kept) row.templatePageKept = kept;
            return row;
        }),
        sellerMissing: state.sellerMissing || [],
        check: state.check,
    };
}
