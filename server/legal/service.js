/**
 * The legal pages of one site: salgsbetingelser (terms), personvern (privacy) and informasjonskapsler (cookies).
 *
 * The pages are generated from the site's data (server/legal/inputs.js) with the templates in
 * server/legal/templates.js. Each page keeps a version: when the hash of what a page is filled from changes,
 * the page is regenerated and its version number goes up; the earlier versions stay (at most 20, as evidence).
 * The processor clauses in which the supplier of the website appears come from the hub
 * (server/legal/clauses.js) and are read at generation time; the last answer is cached.
 *
 * Modes (site settings, section `legal`): `generated` (default) serves these pages; `external` serves nothing
 * and points to the owner's own addresses. The feature `site.legalPages` switches the pages on and off.
 *
 * `sources` is the site's state, read through functions so tests can give a small fake:
 *   language(), siteName(), shopSettings(), shopMode(), effective() (a Set of feature keys), providers(),
 *   sections(), retention() (the personal-data registry list), visitStatistics(), emailActive(),
 *   emailParts(), embeds(), links(), defaultLinks() (each kind's default path, used only when another page
 *   took its route), enabled(), publicHtml(path) (truthy when the page router serves a template file there).
 */
import { collectLegalInputs, KIND_ROUTE_KEYS, LEGAL_KINDS, legalInputsHash } from './inputs.js';
import { evaluateLegalPages } from './check.js';
import { RENDERERS } from './templates.js';
import { createLegalStore } from './store.js';
import { keptTemplatePath, legalArticle, routeKeyOf } from '../view-models/legal.js';

const FRESH_MS = 30_000;
const LEGAL_MODES = ['generated', 'external'];

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

/** The `legal` site-settings section as the pages read it. */
export function normalizeLegalSettings(raw) {
    const section = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const days = Number(section.returnsDays);
    return {
        mode: LEGAL_MODES.includes(section.mode) ? section.mode : 'generated',
        termsUrl: clean(section.termsUrl, 300),
        privacyUrl: clean(section.privacyUrl, 300),
        cookiesUrl: clean(section.cookiesUrl, 300),
        returnsDays: Number.isFinite(days) ? Math.max(0, Math.min(365, Math.floor(days))) : 14,
        complaintsEmail: clean(section.complaintsEmail, 160),
    };
}

export function createLegalPages({ dataPath, clock = () => Date.now(), sources, clauseSource = null, log = console } = {}) {
    const store = createLegalStore({ dataPath, clock });
    let fresh = { at: 0, language: '' };
    let lastClauses = { source: 'none', reason: 'not-asked', fetchedAt: '' };

    const read = async (name, fallback) => {
        try {
            const fn = sources[name];
            return typeof fn === 'function' ? await fn() : fallback;
        } catch (error) {
            log.warn?.(`[cms] The legal pages could not read ${name} (${error?.code || error?.message || 'error'}).`);
            return fallback;
        }
    };

    async function language() {
        return (await read('language', 'nb')) === 'en' ? 'en' : 'nb';
    }

    async function settings() {
        return normalizeLegalSettings((await read('sections', {}))?.legal);
    }

    /** The collected inputs, from the sources and the cached clauses. */
    async function inputs() {
        const lang = await language();
        const sections = (await read('sections', {})) || {};
        const legal = normalizeLegalSettings(sections.legal);
        const cached = clauseSource ? clauseSource.cached(lang) : null;
        return collectLegalInputs({
            language: lang,
            siteName: await read('siteName', ''),
            shopSettings: await read('shopSettings', null),
            shopMode: await read('shopMode', 'none'),
            effective: await read('effective', new Set()),
            providers: await read('providers', []),
            sections: { ...sections, legal },
            retention: await read('retention', []),
            visitStatistics: await read('visitStatistics', false),
            emailActive: await read('emailActive', false),
            emailParts: await read('emailParts', {}),
            embeds: await read('embeds', false),
            extra: store.extra(),
            clauses: cached,
            links: await read('links', { terms: '', privacy: '', cookies: '' }),
        });
    }

    function applicability(kind, collected) {
        if (kind === 'terms' && !collected.shop.sells) return { applicable: false, reason: 'no-shop' };
        return { applicable: true, reason: '' };
    }

    /**
     * Regenerate the pages whose inputs changed. With `fetchClauses`, ask the hub for its processor clauses
     * first (and keep the cached answer when it cannot answer). Returns the state of each page.
     */
    async function refresh({ fetchClauses = false } = {}) {
        // Off pages are not served, so a version here would be evidence of a page nobody saw (and a second boot can store another).
        if (!(await read('enabled', true))) {
            invalidate();
            const out = {};
            for (const kind of LEGAL_KINDS) out[kind] = { applicable: false, reason: 'off', version: store.latest(kind)?.version || 0, changed: false };
            return out;
        }
        if (fetchClauses && clauseSource) {
            const effective = await read('effective', new Set());
            lastClauses = await clauseSource.refresh({ language: await language(), features: [...effective] }).then((result) => ({ source: result.source, reason: result.reason, fetchedAt: result.answer?.fetchedAt || '' }));
        }
        const collected = await inputs();
        const out = {};
        for (const kind of LEGAL_KINDS) {
            const { applicable, reason } = applicability(kind, collected);
            if (!applicable) {
                out[kind] = { applicable, reason, version: store.latest(kind)?.version || 0, changed: false };
                continue;
            }
            const rendered = RENDERERS[kind](collected);
            const hash = legalInputsHash(kind, collected);
            const saved = store.record(kind, { hash, html: rendered.html, title: rendered.title, language: collected.language });
            out[kind] = { applicable, reason, version: saved.version, changed: saved.changed, hash };
        }
        fresh = { at: clock(), language: collected.language };
        return out;
    }

    async function ensureFresh() {
        if (!(await read('enabled', true))) return;
        if (clock() - fresh.at < FRESH_MS && fresh.at > 0) return;
        await refresh();
    }

    /**
     * The page to serve: { status: 'ok', article, version } or { status: 'external' | 'off' | 'not-applicable' | 'unknown' }.
     */
    async function article(kind) {
        if (!LEGAL_KINDS.includes(kind)) return { status: 'unknown' };
        const current = await settings();
        if (current.mode === 'external') return { status: 'external', url: current[`${kind}Url`] || '' };
        if (!(await read('enabled', true))) return { status: 'off' };
        await ensureFresh();
        const latest = store.latest(kind);
        if (!latest) return { status: 'not-applicable' };
        const collected = await inputs();
        if (!applicability(kind, collected).applicable) return { status: 'not-applicable' };
        return {
            status: 'ok',
            version: latest.version,
            at: latest.at,
            title: latest.title,
            language: latest.language,
            html: latest.html,
            article: legalArticle({ kind, title: latest.title, html: latest.html, version: latest.version, at: latest.at, language: latest.language }),
        };
    }

    /**
     * The public path of each kind's page: its route, or, when a seed page of another kind took that
     * route (so it was dropped), the default path where that template page now sits.
     */
    async function pagePaths(collected) {
        // Read apart from the collected inputs: those feed the legal texts, and this path does not.
        const defaults = (await read('defaultLinks', {})) || {};
        return Object.fromEntries(LEGAL_KINDS.map((kind) => [kind, collected.links?.[kind] || (typeof defaults[kind] === 'string' ? defaults[kind] : '') || '']));
    }

    /** Kinds whose public path has a template file. `publicHtml` is the same check the page router makes. */
    async function templateFilesOf(links) {
        const found = [];
        const fn = sources?.publicHtml;
        if (typeof fn !== 'function') return found;
        for (const kind of LEGAL_KINDS) {
            const urlPath = links?.[kind] || '';
            if (!urlPath.startsWith('/') || urlPath === '/') continue;
            try {
                if (await fn(urlPath)) found.push(kind);
            } catch (error) {
                log.warn?.(`[cms] The legal pages could not read the public page (${error?.code || error?.message || 'error'}).`);
            }
        }
        return found;
    }

    /** Kinds whose template file is what visitors see. Same rule as the admin warning. */
    async function templateKeptKinds(collected, { mode, enabled }) {
        const paths = await pagePaths(collected);
        const files = new Set(await templateFilesOf(paths));
        const kept = [];
        for (const kind of LEGAL_KINDS) {
            if (keptTemplatePath({ mode, enabled, applicable: applicability(kind, collected).applicable, path: paths[kind], hasFile: files.has(kind) })) kept.push(kind);
        }
        return kept;
    }

    /** The check facts for the publish gate. `tier3` and `urlStatus` come from the caller. */
    async function check({ tier3 = false, urlStatus = null } = {}) {
        const current = await settings();
        const collected = await inputs();
        const enabled = Boolean(await read('enabled', true));
        await ensureFresh();
        const generated = {};
        for (const kind of LEGAL_KINDS) generated[kind] = applicability(kind, collected).applicable && Boolean(store.latest(kind));
        return evaluateLegalPages({
            mode: current.mode,
            enabled,
            generated,
            urls: { terms: current.termsUrl, privacy: current.privacyUrl, cookies: current.cookiesUrl },
            urlStatus,
            sells: collected.shop.sells,
            tier3,
            templateKept: await templateKeptKinds(collected, { mode: current.mode, enabled }),
        });
    }

    /** What the admin page shows. */
    async function status() {
        const current = await settings();
        const collected = await inputs();
        const enabled = Boolean(await read('enabled', true));
        if (current.mode === 'generated' && enabled) await ensureFresh();
        const kinds = {};
        for (const kind of LEGAL_KINDS) {
            const { applicable, reason } = applicability(kind, collected);
            const latest = store.latest(kind);
            kinds[kind] = { applicable, reason, version: latest?.version || 0, updatedAt: latest?.at || '', versions: store.history(kind) };
        }
        const cached = clauseSource ? clauseSource.cached(collected.language) : null;
        const sellerMissing = collected.shop.sells
            ? [['legalName', collected.seller.name], ['orgNumber', collected.seller.orgNumber], ['email', collected.seller.email]].filter(([, value]) => !value).map(([name]) => name)
            : [];
        const candidates = await pagePaths(collected);
        const files = await templateFilesOf(candidates);
        return {
            mode: current.mode,
            enabled,
            language: collected.language,
            settings: current,
            extra: store.extra(),
            kinds,
            // A dropped route shows its default path only where a template page is served there.
            paths: Object.fromEntries(LEGAL_KINDS.map((kind) => [kind, collected.links?.[kind] || (files.includes(kind) ? candidates[kind] : '')])),
            templateFiles: files,
            clauses: { source: lastClauses.source, reason: lastClauses.reason, fetchedAt: cached?.fetchedAt || lastClauses.fetchedAt, mode: cached?.mode || '', cached: Boolean(cached), inUse: Boolean(collected.clauses?.show) },
            sellerMissing,
            check: await check({ tier3: false }),
        };
    }

    /** Forget that the pages were just checked (a setting or the owner's text changed). */
    function invalidate() {
        fresh = { at: 0, language: '' };
    }

    return { store, settings, inputs, refresh, article, check, status, ensureFresh, invalidate, routeKeyOf, KIND_ROUTE_KEYS };
}
