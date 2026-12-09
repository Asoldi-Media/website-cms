/**
 * Custom content type definitions. Validation only: a submitted definition is accepted
 * or rejected, and a cleaned copy is returned. Nothing is stored here.
 *
 * A key that matches a built-in type is accepted only when every field is a new optional
 * field. The result then carries note 'extends' (the cleaned copy is the submitted fields
 * only; the caller merges). Unknown properties are dropped. The input is not changed.
 * Known properties are read by name, so a deep value is never walked.
 */
import { FIELD_TYPES, validateFieldDefinition } from '../field-types.js';
import { BUILT_IN_DEFINITIONS } from './built-in.js';

const MAX_CUSTOM_TYPES = 20;
const MAX_FIELDS = 40;
const LABEL_MAX = 60;
const FIELD_LABEL_MAX = 200;
const OPTION_MAX = 200;
const OPTIONS_MAX = 50;
const KEY_RE = /^[a-z0-9-]{2,40}$/;

/** Language reserved words, plus object keys a type name must not use. */
const RESERVED = new Set(`
__proto__ constructor prototype
await break case catch class const continue debugger default delete do else enum
export extends false finally for function if implements import in instanceof interface
let new null package private protected public return static super switch this throw
true try typeof var void while with yield
`.trim().split(/\s+/));

function isPlain(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function own(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
}

function asKeys(value) {
    const keys = new Set();
    if (!Array.isArray(value))
        return keys;
    for (const item of value) {
        if (typeof item === 'string' && item)
            keys.add(item);
    }
    return keys;
}

function readKey(value) {
    if (typeof value !== 'string')
        return { ok: false, reason: 'Invalid key' };
    const key = value.trim();
    if (RESERVED.has(key))
        return { ok: false, reason: 'Reserved word' };
    if (!KEY_RE.test(key))
        return { ok: false, reason: 'Invalid key' };
    return { ok: true, key };
}

function readText(value, max, missing) {
    if (typeof value !== 'string')
        return { ok: false, reason: value === undefined || value === null ? missing : 'Must be text' };
    const text = value.trim();
    if (!text)
        return { ok: false, reason: missing };
    if (text.length > max)
        return { ok: false, reason: `At most ${max} characters` };
    return { ok: true, text };
}

function readFlag(field, name) {
    if (!own(field, name))
        return { ok: true, value: false };
    if (typeof field[name] !== 'boolean')
        return { ok: false, reason: 'Must be true or false' };
    return { ok: true, value: field[name] };
}

function knownFieldKeys(key) {
    const definition = own(BUILT_IN_DEFINITIONS, key) ? BUILT_IN_DEFINITIONS[key] : null;
    const fields = definition && Array.isArray(definition.fields) ? definition.fields : [];
    const keys = new Set();
    for (const field of fields) {
        if (field && typeof field.key === 'string')
            keys.add(field.key);
    }
    return keys;
}

function isOptionalAddition(field, known) {
    if (!isPlain(field) || !own(field, 'key'))
        return false;
    const key = readKey(field.key);
    if (!key.ok || known.has(key.key))
        return false;
    if (own(field, 'required') && field.required !== false)
        return false;
    return true;
}

/** Length caps used when field-types.js does not offer a validator. */
function lengthOnly(present, options) {
    if (!present)
        return { ok: true };
    if (!Array.isArray(options) || options.length > OPTIONS_MAX)
        return { ok: false, reason: `At most ${OPTIONS_MAX} choices` };
    const cleaned = [];
    for (const item of options) {
        if (typeof item !== 'string')
            return { ok: false, reason: 'Must be text' };
        const text = item.trim();
        if (!text || text.length > OPTION_MAX)
            return { ok: false, reason: `At most ${OPTION_MAX} characters` };
        cleaned.push(text);
    }
    return { ok: true, options: cleaned };
}

function checkOptions(type, field) {
    const present = own(field, 'options');
    if (typeof validateFieldDefinition !== 'function')
        return lengthOnly(present, present ? field.options : undefined);
    const probe = { key: 'aa', label: 'Label', type };
    if (present)
        probe.options = field.options;
    let result;
    try {
        result = validateFieldDefinition(probe);
    }
    catch {
        return { ok: false, reason: 'Invalid options' };
    }
    if (!result || result.ok !== true) {
        const list = Array.isArray(result?.errors) ? result.errors : [];
        const optionError = list.find((error) => error === 'options' || error === 'Select needs options' || /option/i.test(String(error)));
        if (optionError === 'options')
            return { ok: false, reason: 'Options are not allowed' };
        if (optionError)
            return { ok: false, reason: optionError };
        return { ok: false, reason: 'Invalid options' };
    }
    if (type === 'select')
        return { ok: true, options: Array.isArray(result.options) ? result.options.slice() : [] };
    return { ok: true };
}

function readField(field, index, seen, errors) {
    const path = (name) => (name ? `fields[${index}].${name}` : `fields[${index}]`);
    if (!isPlain(field)) {
        errors.push({ path: path(), reason: 'Must be an object' });
        return null;
    }
    const before = errors.length;
    const key = readKey(own(field, 'key') ? field.key : undefined);
    if (!key.ok)
        errors.push({ path: path('key'), reason: key.reason });
    else if (seen.has(key.key))
        errors.push({ path: path('key'), reason: 'Duplicate key' });
    else
        seen.add(key.key);
    const type = typeof field.type === 'string' ? field.type : '';
    if (!FIELD_TYPES.includes(type))
        errors.push({ path: path('type'), reason: 'Invalid type' });
    let label = null;
    if (own(field, 'label')) {
        const text = readText(field.label, FIELD_LABEL_MAX, 'Label is required');
        if (!text.ok)
            errors.push({ path: path('label'), reason: text.reason });
        else
            label = text.text;
    }
    const required = readFlag(field, 'required');
    if (!required.ok)
        errors.push({ path: path('required'), reason: required.reason });
    const isPublic = readFlag(field, 'public');
    if (!isPublic.ok)
        errors.push({ path: path('public'), reason: isPublic.reason });
    let options;
    if (FIELD_TYPES.includes(type)) {
        const checked = checkOptions(type, field);
        if (!checked.ok)
            errors.push({ path: path('options'), reason: checked.reason });
        else if (checked.options)
            options = checked.options;
    }
    if (errors.length !== before)
        return null;
    const cleaned = { key: key.key };
    if (label !== null)
        cleaned.label = label;
    cleaned.type = type;
    cleaned.public = isPublic.value;
    cleaned.required = required.value;
    if (options)
        cleaned.options = options;
    return cleaned;
}

function checkDefinition(raw, options) {
    if (!isPlain(raw))
        return { ok: false, errors: [{ path: '', reason: 'Must be an object' }], definition: null, note: null };
    const opts = isPlain(options) ? options : {};
    const existing = asKeys(opts.existingKeys);
    const builtIn = asKeys(opts.builtInKeys);
    const errors = [];
    const key = readKey(own(raw, 'key') ? raw.key : undefined);
    if (!key.ok)
        errors.push({ path: 'key', reason: key.reason });
    const label = readText(own(raw, 'label') ? raw.label : undefined, LABEL_MAX, 'Label is required');
    if (!label.ok)
        errors.push({ path: 'label', reason: label.reason });
    const plural = readText(own(raw, 'pluralLabel') ? raw.pluralLabel : undefined, LABEL_MAX, 'Plural label is required');
    if (!plural.ok)
        errors.push({ path: 'pluralLabel', reason: plural.reason });
    const fieldsValue = own(raw, 'fields') ? raw.fields : undefined;
    const cleanedFields = [];
    if (!Array.isArray(fieldsValue))
        errors.push({ path: 'fields', reason: 'Must be a list' });
    else if (fieldsValue.length < 1)
        errors.push({ path: 'fields', reason: 'At least 1 field' });
    else {
        if (fieldsValue.length > MAX_FIELDS)
            errors.push({ path: 'fields', reason: 'At most 40 fields' });
        const seen = new Set();
        const walk = Math.min(fieldsValue.length, MAX_FIELDS);
        for (let index = 0; index < walk; index += 1) {
            const cleaned = readField(fieldsValue[index], index, seen, errors);
            if (cleaned)
                cleanedFields.push(cleaned);
        }
    }
    let note = null;
    if (key.ok && builtIn.has(key.key)) {
        const onlyAdds = Array.isArray(fieldsValue)
            && fieldsValue.length >= 1
            && fieldsValue.length <= MAX_FIELDS
            && fieldsValue.every((field) => isOptionalAddition(field, knownFieldKeys(key.key)));
        if (onlyAdds)
            note = 'extends';
        else
            errors.push({ path: 'key', reason: 'A built-in type can only add optional fields' });
    }
    else if (key.ok && !existing.has(key.key) && existing.size >= MAX_CUSTOM_TYPES)
        errors.push({ path: 'key', reason: 'At most 20 custom types' });
    if (errors.length)
        return { ok: false, errors, definition: null, note: null };
    return {
        ok: true,
        errors: [],
        definition: { key: key.key, label: label.text, pluralLabel: plural.text, fields: cleanedFields },
        note,
    };
}

/**
 * Whether a submitted content type is acceptable.
 * `existingKeys` counts toward the 20 custom types already stored for the site.
 * `builtInKeys` are refused unless the definition only adds optional fields.
 * Never throws.
 * @param {unknown} raw
 * @param {{ existingKeys?: string[], builtInKeys?: string[] }} [options]
 * @returns {{ ok: boolean, errors: { path: string, reason: string }[], definition: object|null, note: ('extends'|null) }}
 */
export function validateDefinition(raw, options) {
    try {
        return checkDefinition(raw, options);
    }
    catch {
        return { ok: false, errors: [{ path: '', reason: 'Invalid definition' }], definition: null, note: null };
    }
}
