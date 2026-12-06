/**
 * Custom field types shared by product and content fields. Definitions and values only:
 * nothing is stored and no route is mounted here.
 */

/** The types a field definition may name. */
export const FIELD_TYPES = Object.freeze(['text', 'longtext', 'number', 'boolean', 'date', 'select', 'url', 'color']);

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
const TEXT_MAX = 500;
const LONGTEXT_MAX = 5000;
const LABEL_MAX = 200;
const OPTION_MAX = 200;
const OPTIONS_MAX = 50;
const URL_MAX = 2000;

function isPlain(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Check a field definition. A valid one is returned with `ok: true` and the normalised fields
 * (`public` defaults to false). An invalid type, key or select without options is rejected.
 * @param {object} def
 * @returns {{ ok: true, errors: [], key: string, label: string, type: string, public: boolean, required: boolean, options?: string[] } | { ok: false, errors: string[] }}
 */
export function validateFieldDefinition(def) {
    const errors = [];
    if (!isPlain(def))
        return { ok: false, errors: ['Invalid definition'] };
    const key = typeof def.key === 'string' ? def.key.trim() : '';
    if (!KEY_RE.test(key))
        errors.push('Invalid key');
    const label = typeof def.label === 'string' ? def.label.trim() : '';
    if (!label || label.length > LABEL_MAX)
        errors.push('Label is required');
    const type = typeof def.type === 'string' ? def.type : '';
    if (!FIELD_TYPES.includes(type))
        errors.push('Invalid type');
    let isPublic = false;
    if (def.public !== undefined && typeof def.public !== 'boolean')
        errors.push('public must be a boolean');
    else if (def.public === true)
        isPublic = true;
    let required = false;
    if (def.required !== undefined && typeof def.required !== 'boolean')
        errors.push('required must be a boolean');
    else if (def.required === true)
        required = true;
    let options;
    if (type === 'select') {
        options = normalizeOptions(def.options);
        if (!options)
            errors.push('Select needs options');
    }
    else if (def.options !== undefined)
        errors.push('options');
    if (errors.length)
        return { ok: false, errors };
    const out = { ok: true, errors: [], key, label, type, public: isPublic, required };
    if (type === 'select')
        out.options = options;
    return out;
}

function normalizeOptions(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > OPTIONS_MAX)
        return null;
    const out = [];
    for (const item of value) {
        if (typeof item !== 'string')
            return null;
        const text = item.trim();
        if (!text || text.length > OPTION_MAX || out.includes(text))
            return null;
        out.push(text);
    }
    return out;
}

function empty(value) {
    return value == null || (typeof value === 'string' && value.trim() === '');
}

function boundedText(value, max) {
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
        return { ok: false, error: 'invalid' };
    const text = String(value).trim();
    if (text.length > max)
        return { ok: false, error: 'invalid' };
    return { ok: true, value: text };
}

function boundedNumber(value) {
    if (typeof value === 'number') {
        if (!Number.isFinite(value))
            return { ok: false, error: 'invalid' };
        return { ok: true, value };
    }
    if (typeof value !== 'string' || value.trim() === '')
        return { ok: false, error: 'invalid' };
    const number = Number(value.trim());
    if (!Number.isFinite(number))
        return { ok: false, error: 'invalid' };
    return { ok: true, value: number };
}

function boundedBoolean(value) {
    if (value === true || value === false)
        return { ok: true, value };
    if (value === 1 || value === 0)
        return { ok: true, value: value === 1 };
    if (typeof value !== 'string')
        return { ok: false, error: 'invalid' };
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === 'yes' || text === 'on' || text === '1')
        return { ok: true, value: true };
    if (text === 'false' || text === 'no' || text === 'off' || text === '0')
        return { ok: true, value: false };
    return { ok: false, error: 'invalid' };
}

function boundedDate(value) {
    if (typeof value !== 'string')
        return { ok: false, error: 'invalid' };
    const text = value.trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match)
        return { ok: false, error: 'invalid' };
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
        return { ok: false, error: 'invalid' };
    return { ok: true, value: text };
}

function boundedUrl(value) {
    if (typeof value !== 'string')
        return { ok: false, error: 'invalid' };
    const text = value.trim();
    if (!text || text.length > URL_MAX)
        return { ok: false, error: 'invalid' };
    let url;
    try {
        url = new URL(text);
    }
    catch {
        return { ok: false, error: 'invalid' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        return { ok: false, error: 'invalid' };
    return { ok: true, value: text };
}

function boundedColor(value) {
    if (typeof value !== 'string')
        return { ok: false, error: 'invalid' };
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
    if (!match)
        return { ok: false, error: 'invalid' };
    const hex = match[1].toLowerCase();
    const full = hex.length === 3 ? `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}` : hex;
    return { ok: true, value: `#${full}` };
}

function boundedSelect(def, value) {
    const options = Array.isArray(def?.options) ? def.options : [];
    const text = typeof value === 'string' ? value.trim() : (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
    if (!text || !options.includes(text))
        return { ok: false, error: 'invalid' };
    return { ok: true, value: text };
}

/**
 * Coerce `value` for `def`. Empty is `null` when the field is not required.
 * @param {object} def
 * @param {unknown} value
 * @returns {{ ok: true, value: unknown } | { ok: false, error: string }}
 */
export function validateFieldValue(def, value) {
    if (!def || !FIELD_TYPES.includes(def.type))
        return { ok: false, error: 'invalid' };
    if (empty(value)) {
        if (def.required)
            return { ok: false, error: 'required' };
        return { ok: true, value: null };
    }
    if (def.type === 'text')
        return boundedText(value, TEXT_MAX);
    if (def.type === 'longtext')
        return boundedText(value, LONGTEXT_MAX);
    if (def.type === 'number')
        return boundedNumber(value);
    if (def.type === 'boolean')
        return boundedBoolean(value);
    if (def.type === 'date')
        return boundedDate(value);
    if (def.type === 'url')
        return boundedUrl(value);
    if (def.type === 'color')
        return boundedColor(value);
    return boundedSelect(def, value);
}

/**
 * Values of fields marked `public`, and no other keys.
 * @param {object[]} definitions
 * @param {object} values
 */
export function publicValues(definitions, values) {
    const source = isPlain(values) ? values : {};
    const out = {};
    for (const def of Array.isArray(definitions) ? definitions : []) {
        if (!def || def.public !== true || typeof def.key !== 'string')
            continue;
        if (!Object.prototype.hasOwnProperty.call(source, def.key))
            continue;
        out[def.key] = source[def.key];
    }
    return out;
}
