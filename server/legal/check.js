/**
 * The `legal.pages` publish check.
 *
 * A site meets the check for a page kind when it has the generated page, or, in external mode, an address
 * for it (and the address answers 200, where a probe result is given). Which kinds a site needs:
 *  - a site with a shop that sells: terms, privacy and cookies. A missing one blocks.
 *  - any other tier 3 site: privacy and cookies. A missing one blocks.
 *  - any other site: privacy. A missing one is a warning; it never blocks.
 * Terms are not required of a site that does not sell, and are not generated for it.
 *
 * The function is pure: the facts come from the service (mode, which pages exist, the addresses) and from the
 * caller (tier 3, an optional probe of the external addresses). `templateKept` names kinds whose template
 * file is served instead of the generated page. It does not change pass, warn or fail.
 */
export const LEGAL_PAGES_CHECK_ID = 'legal.pages';

/** The kinds a site needs. */
export function requiredKinds({ sells = false, tier3 = false } = {}) {
    if (sells) return ['terms', 'privacy', 'cookies'];
    return tier3 ? ['privacy', 'cookies'] : ['privacy'];
}

function validUrl(value) {
    return /^(\/(?!\/)|https:\/\/)/i.test(String(value || '').trim());
}

/**
 * @param {object} facts
 * @param {'generated'|'external'} facts.mode
 * @param {boolean} [facts.enabled] the legal pages feature is on
 * @param {Record<string, boolean>} [facts.generated] which kinds have a generated page
 * @param {Record<string, string>} [facts.urls] the external addresses
 * @param {Record<string, number>} [facts.urlStatus] an HTTP status per kind from a probe (optional)
 * @param {boolean} [facts.sells]
 * @param {boolean} [facts.tier3]
 * @param {string[]} [facts.templateKept] kinds whose template file is served instead; not a pass or fail
 */
export function evaluateLegalPages({ mode = 'generated', enabled = true, generated = {}, urls = {}, urlStatus = null, sells = false, tier3 = false, templateKept = [] } = {}) {
    const required = requiredKinds({ sells, tier3 });
    const blocking = sells || tier3;
    const missing = [];
    const unreachable = [];
    for (const kind of required) {
        if (mode === 'external') {
            if (!validUrl(urls[kind])) {
                missing.push(kind);
                continue;
            }
            if (urlStatus && Object.prototype.hasOwnProperty.call(urlStatus, kind) && urlStatus[kind] !== 200) unreachable.push(kind);
        } else if (!enabled || !generated[kind]) {
            missing.push(kind);
        }
    }
    const problems = [...missing, ...unreachable];
    const status = problems.length === 0 ? 'pass' : blocking ? 'fail' : 'warn';
    return {
        id: LEGAL_PAGES_CHECK_ID,
        status,
        blocking: status === 'fail',
        mode,
        required,
        checked: required.length,
        missing,
        unreachable,
        templateKept: (Array.isArray(templateKept) ? templateKept : []).filter((kind) => typeof kind === 'string' && kind),
    };
}
