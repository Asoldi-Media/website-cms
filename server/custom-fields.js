/**
 * Custom field schema for products. Definitions are checked with field-types.js.
 * No schema (a missing file or an empty list) leaves product custom values as they are.
 */
import { validateFieldDefinition, validateFieldValue } from './field-types.js';

/** Most definitions one shop stores. */
export const MAX_CUSTOM_FIELDS = 30;

function listFrom(input) {
    if (Array.isArray(input))
        return input;
    if (input && typeof input === 'object' && Array.isArray(input.definitions))
        return input.definitions;
    if (input && typeof input === 'object' && Array.isArray(input.fields))
        return input.fields;
    return null;
}

function storedDefinition(result) {
    const out = {
        key: result.key,
        label: result.label,
        type: result.type,
        public: result.public,
        required: result.required,
    };
    if (result.type === 'select')
        out.options = result.options;
    return out;
}

/**
 * Replace the whole schema. An invalid definition, a duplicate key or more than 30 fields
 * is rejected with the errors listed.
 * @param {unknown} input
 * @returns {{ ok: true, definitions: object[] } | { ok: false, errors: string[] }}
 */
export function validateCustomFieldList(input) {
    const list = listFrom(input);
    if (!list)
        return { ok: false, errors: ['Expected a list of fields'] };
    if (list.length > MAX_CUSTOM_FIELDS)
        return { ok: false, errors: [`At most ${MAX_CUSTOM_FIELDS} fields`] };
    const definitions = [];
    const errors = [];
    const seen = new Set();
    for (let index = 0; index < list.length; index += 1) {
        const result = validateFieldDefinition(list[index]);
        if (!result.ok) {
            for (const error of result.errors)
                errors.push(`${index}: ${error}`);
            continue;
        }
        if (seen.has(result.key))
            errors.push(`${index}: Duplicate key`);
        else
            seen.add(result.key);
        definitions.push(storedDefinition(result));
    }
    if (errors.length)
        return { ok: false, errors };
    return { ok: true, definitions };
}

/**
 * Product custom values against a schema. Unknown keys are dropped. A missing required
 * field or a value of the wrong type is an error. Pass null when no schema is defined.
 * @param {unknown} raw
 * @param {object[]|null} definitions
 * @returns {{ ok: true, custom?: object } | { ok: false, errors: string[] }}
 */
export function applyCustomValues(raw, definitions) {
    if (!Array.isArray(definitions))
        return { ok: true };
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const custom = {};
    const errors = [];
    for (const def of definitions) {
        const has = Object.prototype.hasOwnProperty.call(source, def.key);
        const result = validateFieldValue(def, has ? source[def.key] : undefined);
        if (!result.ok) {
            errors.push(`${def.key}: ${result.error}`);
            continue;
        }
        if (result.value !== null)
            custom[def.key] = result.value;
    }
    if (errors.length)
        return { ok: false, errors };
    return { ok: true, custom };
}
