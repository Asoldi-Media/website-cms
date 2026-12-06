import { BUILT_IN_DEFINITIONS } from './built-in.js';

/**
 * The definition for `key`: the spec stored for this site, otherwise the built-in, otherwise null.
 * A stored type wins when the key is also built in, so a site can extend that type.
 * @param {{ types?: () => Record<string, object> }} contentTypesStore
 * @param {string} key
 * @returns {object|null}
 */
export function definitionFor(contentTypesStore, key) {
    if (typeof key !== 'string' || !key)
        return null;
    const stored = contentTypesStore?.types?.();
    if (stored && Object.prototype.hasOwnProperty.call(stored, key)) {
        const value = stored[key];
        if (value && typeof value === 'object' && !Array.isArray(value))
            return value;
    }
    if (Object.prototype.hasOwnProperty.call(BUILT_IN_DEFINITIONS, key))
        return BUILT_IN_DEFINITIONS[key];
    return null;
}
