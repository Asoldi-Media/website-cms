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
 * of that type exist (or the old values kept). `existingEntries` is the entry count of the
 * stored type, with the stored fields (`{ count, keys|fields }`, or a field list). The guard
 * fails closed: unless the count is provably zero (`0` or `{ count: 0 }`), the stored fields
 * must be given, and a change to an existing type without them is refused. An omitted
 * parameter counts as zero only for a key that is not already a stored custom type. With the
 * stored fields named, a field removal or a type change is refused, and so is a select that
 * drops an option. Removal messages name five fields at most, each key clipped to 40
 * code points, then one count for the rest. A stored field given as a plain key string carries
 * no type: its type is unknown, so a submitted field with that key is refused too.
 *
 * `existingKeys`, when omitted or null, means no stored types. When it is present and is not
 * an array of non-empty strings, the definition is refused. A number, a string, an object or
 * an array that holds something else is not treated as an empty list.
 *
 * A new field marked required is refused while entries may exist. So is a stored field that
 * was optional, or whose required flag is absent, when it is now required. A plain key has
 * no flag: that flag is unknown, and a required submission is refused. A new optional field
 * is still accepted. A count of zero skips this.
 *
 * Stored select options are cleaned the same way as submitted options (markup dropped, inner
 * spaces collapsed) before they are compared, so an option kept in that cleaned form is not
 * treated as removed. A stored option that cleans to an empty string is ignored: a submitted
 * list drops those, so they are not a narrowing.
 */
import { FIELD_TYPES, validateFieldDefinition } from '../field-types.js';
import { htmlToText } from '../sanitize.js';
import { BUILT_IN_DEFINITIONS } from './built-in.js';

const MAX_CUSTOM_TYPES = 20;
const MAX_FIELDS = 40;
const LABEL_MAX = 60;
const FIELD_LABEL_MAX = 200;
const OPTION_MAX = 200;
const KEY_RE = /^[a-z0-9-]{2,40}$/;
const TAG_LIKE = /<[a-z!/?]/i;
/** Removal guard: how many removed fields are named, and the most code points of each key shown. */
const GUARD_LISTED = 5;
const GUARD_KEY_SHOWN = 40;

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
angreskjema change-requests discount downloads email health legal payments reviews wizards
site-profile v1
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

/**
 * Stored type keys. Omitted and null mean none. A present value that is not an array of
 * non-empty strings is null: it is unreadable, and it is not an empty list.
 */
function readStoredTypeKeys(value) {
    if (value === undefined || value === null)
        return new Set();
    if (!Array.isArray(value))
        return null;
    const keys = new Set();
    for (const item of value) {
        if (typeof item !== 'string' || !item)
            return null;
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

/**
 * Plain text of a label or option: tags (and the content of script and style) dropped,
 * entities decoded, so `Q&A` stays `Q&A`. Text that decodes into something that reads as a
 * tag (`&lt;b&gt;`) is stripped again; if tag-like text remains the result is empty.
 */
function plainText(value) {
    let text = htmlToText(value);
    for (let round = 0; round < 3 && TAG_LIKE.test(text); round += 1)
        text = htmlToText(text);
    return TAG_LIKE.test(text) ? '' : text;
}

function readText(value, max, missing) {
    if (typeof value !== 'string')
        return { ok: false, reason: value === undefined || value === null ? missing : 'Must be text' };
    const trimmed = value.trim();
    if (!trimmed)
        return { ok: false, reason: missing };
    if (trimmed.length > max)
        return { ok: false, reason: `At most ${max} characters` };
    const text = plainText(trimmed);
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

/** One option, already trimmed, cleaned the same way a submitted option is. */
function cleanOptionText(trimmed) {
    return trimmed.length > OPTION_MAX ? trimmed : plainText(trimmed);
}

function prepareOptions(options) {
    if (!Array.isArray(options))
        return { options, duplicate: false, tooLong: false };
    const cleaned = [];
    const seen = new Set();
    let duplicate = false;
    let tooLong = false;
    for (const item of options) {
        if (typeof item !== 'string') {
            cleaned.push(item);
            continue;
        }
        const trimmed = item.trim();
        if (trimmed.length > OPTION_MAX)
            tooLong = true;
        const text = cleanOptionText(trimmed);
        if (text) {
            if (seen.has(text))
                duplicate = true;
            seen.add(text);
        }
        cleaned.push(text);
    }
    return { options: cleaned, duplicate, tooLong };
}

function checkOptions(type, field) {
    const present = own(field, 'options');
    const prepared = present ? prepareOptions(field.options) : null;
    if (type === 'select' && prepared?.duplicate)
        return { ok: false, reason: 'Duplicate option' };
    if (type === 'select' && prepared?.tooLong)
        return { ok: false, reason: `At most ${OPTION_MAX} characters` };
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
    if (rawLabel === undefined || rawLabel === null || (typeof rawLabel === 'string' && !rawLabel.trim())) {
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

/** True only when the stored field object itself says required. A plain key has no flag. */
function storedMarkedRequired(stored) {
    return isPlain(stored) && own(stored, 'required') && stored.required === true;
}

/**
 * What `existingEntries` says. `given` is false when the parameter is missing.
 * `zero` is true only for a count of exactly 0. `fields` holds the stored fields that name
 * a key, or null when there are none. A bare number, a non-numeric count or a count without
 * stored fields never proves anything.
 */
function readGuard(value) {
    if (value === undefined || value === null)
        return { given: false, zero: false, fields: null };
    let list = null;
    let count = null;
    if (typeof value === 'number')
        count = value;
    else if (Array.isArray(value))
        list = value;
    else if (isPlain(value)) {
        count = typeof value.count === 'number' ? value.count : null;
        list = Array.isArray(value.fields) ? value.fields : (Array.isArray(value.keys) ? value.keys : null);
    }
    const fields = list && list.some((stored) => storedKey(stored)) ? list : null;
    return { given: true, zero: count === 0, fields };
}

const NEED_FIELDS = 'Stored fields are required while entries may exist';
const NEED_REQUIRED = 'Cannot add a required field while entries exist';

function applyEntryGuard(fields, existingEntries, isStored, errors) {
    const guard = readGuard(existingEntries);
    if (guard.zero)
        return;
    // A missing parameter is zero only for a type that is not stored yet.
    if (!guard.given && !isStored)
        return;
    if (!guard.fields) {
        errors.push({ path: 'fields', reason: NEED_FIELDS });
        return;
    }
    const byKey = new Map();
    for (let index = 0; index < fields.length; index += 1)
        byKey.set(fields[index].key, { field: fields[index], index });
    const storedKeys = new Set();
    // Named removals, keys clipped to GUARD_KEY_SHOWN code points; one count covers the rest.
    let removed = 0;
    for (const stored of guard.fields) {
        const key = storedKey(stored);
        if (!key)
            continue;
        storedKeys.add(key);
        const found = byKey.get(key);
        if (!found) {
            removed += 1;
            if (removed <= GUARD_LISTED) {
                // Whole code points, so a surrogate pair is never split.
                const points = Array.from(key);
                const shown = points.length > GUARD_KEY_SHOWN ? `${points.slice(0, GUARD_KEY_SHOWN).join('')}…` : key;
                errors.push({ path: 'fields', reason: `Cannot remove field ${shown} while entries exist` });
            }
            continue;
        }
        // Missing, false, or a plain key (no flag) cannot become required.
        if (found.field.required === true && !storedMarkedRequired(stored))
            errors.push({ path: `fields[${found.index}].required`, reason: NEED_REQUIRED });
        // A stored field without a type (a plain key string) leaves its type unknown, so a
        // field kept under that key could have been retyped and is refused.
        if (!isPlain(stored) || typeof stored.type !== 'string' || !stored.type) {
            errors.push({ path: `fields[${found.index}].type`, reason: 'Stored field type is required while entries exist' });
            continue;
        }
        if (stored.type !== found.field.type) {
            errors.push({ path: `fields[${found.index}].type`, reason: 'Cannot change a field type while entries exist' });
            continue;
        }
        if (found.field.type !== 'select')
            continue;
        if (!Array.isArray(stored.options)) {
            errors.push({ path: `fields[${found.index}].options`, reason: 'Stored select options are required while entries exist' });
            continue;
        }
        const next = new Set(Array.isArray(found.field.options) ? found.field.options : []);
        const narrowed = stored.options.some((option) => {
            if (typeof option !== 'string')
                return false;
            const cleaned = cleanOptionText(option.trim());
            // Empty after cleaning was never a value an entry can keep.
            return cleaned !== '' && !next.has(cleaned);
        });
        if (narrowed)
            errors.push({ path: `fields[${found.index}].options`, reason: 'Cannot narrow select options while entries exist' });
    }
    if (removed > GUARD_LISTED) {
        const rest = removed - GUARD_LISTED;
        errors.push({ path: 'fields', reason: `Cannot remove ${rest} more ${rest === 1 ? 'field' : 'fields'} while entries exist` });
    }
    for (const { field, index } of byKey.values()) {
        if (!storedKeys.has(field.key) && field.required === true)
            errors.push({ path: `fields[${index}].required`, reason: NEED_REQUIRED });
    }
}

function checkDefinition(raw, options) {
    if (!isPlain(raw))
        return { ok: false, errors: [{ path: '', reason: 'Must be an object' }], definition: null, note: null };
    const opts = isPlain(options) ? options : {};
    const storedTypes = readStoredTypeKeys(opts.existingKeys);
    if (storedTypes === null)
        return { ok: false, errors: [{ path: 'key', reason: 'Stored types are required' }], definition: null, note: null };
    const existing = storedTypes;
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
        applyEntryGuard(cleanedFields, opts.existingEntries, custom.has(key.key), errors);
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
 * Omitted or null means no stored types. A present value that is not an array of non-empty
 * strings is refused.
 * `existingEntries` is a count, the stored fields, or `{ count, keys|fields }`.
 * Unless the count is provably zero, the stored fields must be named (a missing parameter
 * is accepted only for a key that is not stored yet), and then a field cannot be removed,
 * retyped, or made required (including a new required field). Stored select options are
 * compared after the same cleaning as submitted options.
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
