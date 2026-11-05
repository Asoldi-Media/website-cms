/**
 * The seed as a source of settings: what the site seed's `setup` block (cms.site.json, an offline copy
 * of the settings spec Website Creator wrote) contributes when the hub has not.
 *
 *   specFromSeed(seed, { held })  the spec { rev, sections, force } for the sections not in `held`
 *   legacyFeaturesOf(setup)       the seed's legacy flags (the fallback config's flags)
 *   isShopSetup(setup)            true when the setup is an e-commerce plan
 *
 * The settings applier (settings-spec.js) takes the spec at boot and whenever the seed changes. A
 * section the hub's spec already decided (or the owner changed) is never taken from the seed again.
 */
import { isSectionName } from './settings-spec-schema.js';

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The legacy feature flags the seed's setup names: `legacyFeatures`, else `features.legacy`. Null when it names none.
 */
export function legacyFeaturesOf(setup) {
    if (!isPlainObject(setup))
        return null;
    if (isPlainObject(setup.legacyFeatures) && Object.keys(setup.legacyFeatures).length)
        return setup.legacyFeatures;
    if (isPlainObject(setup.features?.legacy) && Object.keys(setup.features.legacy).length)
        return setup.features.legacy;
    return null;
}

/** True when the setup is an e-commerce plan: its tier names e-commerce or its legacy flags switch the shop on. */
export function isShopSetup(setup) {
    if (!isPlainObject(setup))
        return false;
    return /ecommerce/i.test(String(setup.tier || '')) || legacyFeaturesOf(setup)?.ecommerce === true;
}

/**
 * The spec the seed holds, as { rev, sections, force } for `applySpec`/`applyUnheld`, or null when the seed has no
 * setup sections. `held` names the sections that are not taken (the ones another spec already decided).
 */
export function specFromSeed(seed, { held = [] } = {}) {
    const setup = seed?.setup;
    if (!isPlainObject(setup) || !isPlainObject(setup.sections))
        return null;
    const skip = new Set(held);
    const sections = {};
    for (const [name, value] of Object.entries(setup.sections)) {
        if (isSectionName(name) && !skip.has(name))
            sections[name] = value;
    }
    const force = (Array.isArray(setup.force) ? setup.force : []).filter((name) => Object.prototype.hasOwnProperty.call(sections, name));
    const rev = Number(setup.rev);
    return { rev: Number.isInteger(rev) && rev > 0 ? rev : 0, sections, ...(force.length ? { force } : {}) };
}
