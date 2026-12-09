/**
 * Custom content type definitions. Validation only: a submitted definition is accepted
 * or rejected, and a cleaned copy is returned. Nothing is stored here.
 *
 * A key that matches a built-in type is accepted only when every field is a new optional
 * field. The result then carries note 'extends' (the cleaned copy is the submitted fields
 * only; the caller merges). Unknown properties are dropped. The input is not changed.
 * Known properties are read by name, so a deep value is never walked.
 *
 * The cleaned shape differs from a stored definition. `label` and `pluralLabel` are strings
 * (a stored label may be a locale map). The cleaned definition has no `public` and no `route`.
 * `visibleDefinition` requires `public === true`, so a cleaned definition is never public
 * until the caller sets `public`.
 *
 * Removing or retyping a field, or narrowing select options, must be refused while entries
 * of that type exist (or the old values kept). `existingEntries` is an optional count or the
 * stored field keys (`{ count, keys|fields }`, a field list, or a number). When that count
 * is greater than zero and the stored fields are named, a field removal or a type change is
 * refused, and so is a select that drops an option.
 */
import { FIELD_TYPES, validateFieldDefinition } from '../field-types.js';
import { sanitizeText } from '../sanitize.js';
import { BUILT_IN_DEFINITIONS } from './built-in.js';

const MAX_CUSTOM_TYPES = 20;
const MAX_FIELDS = 40;
const LABEL_MAX = 60;
const FIELD_LABEL_MAX = 200;
const OPTION_MAX = 200;
const KEY_RE = /^[a-z0-9-]{2,40}$/;

/** Object keys a name must not use. Route words are checked on the type key. */
const OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * First segment of a CMS route (server/routes.js) or a site route (server/routes-map.js),
 * plus the words this API must not take.
 */
const ROUTE_WORDS = new Set(`
content admin api private uploads shop checkout cart account blog products search static assets
agb bestill-time blogg boka book book-tid cookies datenschutz handelsbetingelser handlekurv
informasjonskapsler integritetspolicy kassa kasse konto kopvillkor kurv min-konto min-side
mina-sidor partner partnere partners personvern privacy privatlivspolitik produkte produkter
salgsbetingelser termin terms varukorg warenkorb
analytics attribution auth capabilities catalog categories collections config consent
content-pages custom-fields email-templates features feeds forms hub-enroll-proof leads lists
media orders pages posts settings site site-edits submissions upload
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

/** Same key rule as validateFieldDefinition, so a cleaned field passes it. */
function isFieldKey(key) {
    const result = validateFieldDefinition({ key, label: 'Label', type: 'text' });
    return result?.ok === true;
}

function readKey(value, mode) {
    if (typeof value !== 'string')
        return { ok: false, reason: 'Invalid key' };
    const key = value.trim();
    if (OBJECT_KEYS.has(key))
        return { ok: false, reason: 'Reserved word' };
    if (mode === 'field' ? !isFieldKey(key) : !KEY_RE.test(key))
        return { ok: false, reason: 'Invalid key' };
    return { ok: true, key };
}

function readText(value, max, missing) {
    if (typeof value !== 'string')
        return { ok: false, reason: value === undefined || value === null ? missing : 'Must be text' };
    const trimmed = value.trim();
    if (!trimmed)
        return { ok: false, reason: missing };
    if (trimmed.length > max)
        return { ok: false, reason: `At most ${max} characters` };
    const text = sanitizeText(trimmed).trim();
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
    const key = readKey(field.key, 'field');
    if (!key.ok || known.has(key.key))
        return false;
    if (own(field, 'required') && field.required !== false)
        return false;
    return true;
}

function prepareOptions(options) {
    if (!Array.isArray(options))
        return { options, duplicate: false };
    const cleaned = [];
    const seen = new Set();
    let duplicate = false;
    for (const item of options) {
        if (typeof item !== 'string') {
            cleaned.push(item);
            continue;
        }
        const trimmed = item.trim();
        const text = trimmed.length > OPTION_MAX ? trimmed : sanitizeText(trimmed).trim();
        if (text) {
            if (seen.has(text))
                duplicate = true;
            seen.add(text);
        }
        cleaned.push(text);
    }
    return { options: cleaned, duplicate };
}

function checkOptions(type, field) {
    const present = own(field, 'options');
    const prepared = present ? prepareOptions(field.options) : null;
    if (type === 'select' && prepared?.duplicate)
        return { ok: false, reason: 'Duplicate option' };
    const probe = { key: 'aa', label: 'Label', type };
    if (present)
        probe.options = prepared.options;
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
    const key = readKey(own(field, 'key') ? field.key : undefined, 'field');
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
    const rawLabel = own(field, 'label') ? field.label : undefined;
    if (rawLabel === undefined || rawLabel === null) {
        if (key.ok)
            label = key.key;
    }
    else {
        const text = readText(rawLabel, FIELD_LABEL_MAX, 'Label is required');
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
    const cleaned = { key: key.key, label, type, public: isPublic.value, required: required.value };
    if (options)
        cleaned.options = options;
    return cleaned;
}

function customExisting(existing, builtIn) {
    const custom = new Set();
    for (const key of existing) {
        if (!builtIn.has(key))
            custom.add(key);
    }
    return custom;
}

function storedKey(stored) {
    if (typeof stored === 'string' && stored)
        return stored;
    if (isPlain(stored) && typeof stored.key === 'string' && stored.key)
        return stored.key;
    return '';
}

/** A count, a field list, or `{ count, keys|fields }`. A bare count names no fields. */
function storedFieldsOf(value) {
    if (typeof value === 'number')
        return { active: Number.isFinite(value) && value > 0, fields: null };
    if (Array.isArray(value))
        return { active: value.length > 0, fields: value };
    if (!isPlain(value))
        return { active: false, fields: null };
    const count = typeof value.count === 'number' && Number.isFinite(value.count) ? value.count : null;
    const fields = Array.isArray(value.fields) ? value.fields : (Array.isArray(value.keys) ? value.keys : null);
    const active = count !== null ? count > 0 : Boolean(fields && fields.length);
    return { active, fields };
}

function applyEntryGuard(fields, existingEntries, errors) {
    const guard = storedFieldsOf(existingEntries);
    if (!guard.active || !Array.isArray(guard.fields))
        return;
    const byKey = new Map();
    for (let index = 0; index < fields.length; index += 1)
        byKey.set(fields[index].key, { field: fields[index], index });
    for (const stored of guard.fields) {
        const key = storedKey(stored);
        if (!key)
            continue;
        const found = byKey.get(key);
        if (!found) {
            errors.push({ path: 'fields', reason: `Cannot remove field ${key} while entries exist` });
            continue;
        }
        if (!isPlain(stored))
            continue;
        if (typeof stored.type === 'string' && stored.type && stored.type !== found.field.type) {
            errors.push({ path: `fields[${found.index}].type`, reason: 'Cannot change a field type while entries exist' });
            continue;
        }
        if (found.field.type !== 'select' || !Array.isArray(stored.options))
            continue;
        const next = new Set(Array.isArray(found.field.options) ? found.field.options : []);
        const narrowed = stored.options.some((option) => typeof option === 'string' && !next.has(option.trim()));
        if (narrowed)
            errors.push({ path: `fields[${found.index}].options`, reason: 'Cannot narrow select options while entries exist' });
    }
}

function checkDefinition(raw, options) {
    if (!isPlain(raw))
        return { ok: false, errors: [{ path: '', reason: 'Must be an object' }], definition: null, note: null };
    const opts = isPlain(options) ? options : {};
    const existing = asKeys(opts.existingKeys);
    const builtIn = new Set([...asKeys(opts.builtInKeys), ...Object.keys(BUILT_IN_DEFINITIONS)]);
    const custom = customExisting(existing, builtIn);
    const errors = [];
    const key = readKey(own(raw, 'key') ? raw.key : undefined);
    if (!key.ok)
        errors.push({ path: 'key', reason: key.reason });
    // `partners` is a built-in type and a site route; the built-in rule handles that key.
    const reservedRoute = key.ok && ROUTE_WORDS.has(key.key) && !builtIn.has(key.key);
    if (reservedRoute)
        errors.push({ path: 'key', reason: 'Reserved word' });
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
    if (key.ok && !reservedRoute && builtIn.has(key.key)) {
        const onlyAdds = Array.isArray(fieldsValue)
            && fieldsValue.length >= 1
            && fieldsValue.length <= MAX_FIELDS
            && fieldsValue.every((field) => isOptionalAddition(field, knownFieldKeys(key.key)));
        if (onlyAdds)
            note = 'extends';
        else
            errors.push({ path: 'key', reason: 'A built-in type can only add optional fields' });
    }
    else if (key.ok && !reservedRoute && !custom.has(key.key) && custom.size >= MAX_CUSTOM_TYPES)
        errors.push({ path: 'key', reason: 'At most 20 custom types' });
    const fieldsClean = !errors.some((error) => error.path === 'fields' || error.path.startsWith('fields['));
    if (fieldsClean && key.ok && !reservedRoute && !builtIn.has(key.key))
        applyEntryGuard(cleanedFields, opts.existingEntries, errors);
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
 * Built-in keys are always included, and a stored built-in key does not use a custom slot.
 * `existingEntries` is a count, the stored fields, or `{ count, keys|fields }`.
 * When that count is above zero, a named field cannot be removed or retyped.
 * Never throws.
 * @param {unknown} raw
 * @param {{ existingKeys?: string[], builtInKeys?: string[], existingEntries?: number | object[] | string[] | { count?: number, keys?: string[], fields?: object[] } }} [options]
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
