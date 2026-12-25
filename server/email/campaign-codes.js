/**
 * Helpers for campaigns that do no I/O of their own. server/email/campaigns.js passes in the shop,
 * the row-id key and the clock.
 *  - codeSpec: the code settings a campaign may carry (a percent, or a fixed amount in minor units).
 *  - ensureRecipientCode: one single-use code for one recipient, made when that mail is rendered and
 *    found again on a retry.
 *  - sweepExpiredCampaignCodes: removes the campaign code rows that ended long enough ago.
 *  - mergeValuesForCode: the {{discountCode}} and {{discountEnds}} values of a mail.
 *  - draftFromPost: a draft campaign from a published post.
 *  - estimateDelivery: the best-case time a send takes, from the tick rate.
 */
import { randomBytes } from 'crypto';
import { slugify } from '../blog.js';
import { readingMinutes } from '../posts/model.js';
import { zonedDate } from '../scheduler.js';
import { DISCOUNT_TYPES, normalizeCode, normalizeDiscount } from '../shop/discounts.js';
import { fromMinor } from '../shop/money.js';
import { EMAIL_TICK_EVERY_MS, MAX_STEPS_PER_TICK } from './jobs.js';
import { escapeHtml, htmlToText } from './render.js';

/** The longest html a campaign keeps. */
export const HTML_CAP = 100_000;
/** The merge fields that need a code setting on the campaign. */
export const CODE_FIELDS = Object.freeze(['discountCode', 'discountEnds']);
/** The code a preview or a test mail shows. It is never stored. */
export const SAMPLE_CODE = 'SAMPLE-CODE';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_VALID_DAYS = 14;
const MAX_VALID_DAYS = 365;
/** The largest fixed amount, in minor units (1,000,000 kr). */
const MAX_FIXED_VALUE = 100_000_000;
const CODE_ATTEMPTS = 5;
const CODE_PREFIX = 'C';
/** The alphabet the cart-recovery codes use: no I, O, 0 or 1. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** The prefix of a campaign's code row id. campaigns.js makes the id: this prefix, then 24 lower-case hex characters. */
export const CODE_ROW_PREFIX = 'dc_';
const CODE_ROW_ID = new RegExp(`^${CODE_ROW_PREFIX}[0-9a-f]{24}$`);
const CODE_SHAPE = new RegExp(`^${CODE_PREFIX}[${CODE_ALPHABET}]{8}$`);
const SUBJECT_MAX = 150;
const PREHEADER_MAX = 200;
const NAME_MAX = 120;
const EXCERPT_MAX = 300;
/** The title of every code row. It names no campaign: the row shows in the cart and the admin. */
const CODE_TITLE = 'Kampanjekode';
/** Setting type -> discount type. A fixed amount is the shop's `amount` type. */
const SETTING_TYPES = Object.freeze({ percent: 'percent', fixed: 'amount' });
const COPY = Object.freeze({
    nb: { reading: 'Lesetid', read: 'Les innlegget', unsubscribe: 'Meld deg av' },
    en: { reading: 'Reading time', read: 'Read the post', unsubscribe: 'Unsubscribe' },
});

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A number from a number or a string of plain decimal digits (no exponent, no hex, no sign). Anything else is NaN. */
function numberOf(raw) {
    if (typeof raw === 'number')
        return raw;
    if (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw.trim()))
        return Number(raw.trim());
    return NaN;
}

/** One line of text: control characters and braces out (a brace would read as a merge field), cut to `max` characters. */
function plainLine(value, max) {
    const text = String(value ?? '').replace(/[\p{Cc}\s]+/gu, ' ').replace(/[{}]/g, '').trim();
    return [...text].slice(0, max).join('');
}

/**
 * The code settings a campaign may carry, checked. type: percent (a whole number, 1 to 100) or fixed
 * (a whole amount above zero and at most 100000000 in minor units, øre). validDays: 1 to 365, 14 when not given.
 * Returns { ok: true, spec } or { ok: false, error }. Never throws.
 */
export function codeSpec(input) {
    if (!isPlainObject(input))
        return { ok: false, error: 'bad_codes' };
    const type = typeof input.type === 'string' ? input.type.trim() : '';
    const discountType = Object.hasOwn(SETTING_TYPES, type) ? SETTING_TYPES[type] : '';
    if (!DISCOUNT_TYPES.includes(discountType))
        return { ok: false, error: 'bad_type' };
    const value = numberOf(input.value);
    const valueOk = Number.isSafeInteger(value) && (type === 'percent' ? value >= 1 && value <= 100 : value > 0 && value <= MAX_FIXED_VALUE);
    if (!valueOk)
        return { ok: false, error: 'bad_value' };
    const days = input.validDays === undefined || input.validDays === null || input.validDays === '' ? DEFAULT_VALID_DAYS : numberOf(input.validDays);
    if (!Number.isInteger(days) || days < 1 || days > MAX_VALID_DAYS)
        return { ok: false, error: 'bad_days' };
    return { ok: true, spec: { type, value, validDays: days } };
}

/** One code: a prefix and eight characters from the cart-recovery alphabet, drawn with crypto.randomBytes. */
export function freshCode() {
    const bytes = randomBytes(8);
    let code = CODE_PREFIX;
    for (let i = 0; i < 8; i += 1)
        code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    return code;
}

/**
 * A lookup of the discount rows, read once and kept up to date by ensureRecipientCode as it makes rows, so
 * a campaign tick of many recipients parses the discounts file once and not twice for each recipient.
 * Needs db.list; returns null when the shop db has none. The caller decides how long an index lives.
 */
export function discountIndex(db) {
    if (typeof db?.list !== 'function')
        return null;
    const byId = new Map();
    const codes = new Set();
    for (const row of db.list('discounts')) {
        byId.set(row.id, row);
        if (row.code)
            codes.add(row.code);
    }
    return { db, byId, codes };
}

/**
 * The single-use code of one recipient of one campaign. The row id is rowId(campaignId, the lower-case
 * address), a keyed hash the caller passes in, so a retry finds the same row and a second call makes no
 * second row. A new row takes a code from freshCode(); a code already taken is tried again, up to five
 * times. `currency` (lower case) turns a fixed amount into the major units the discount rows use.
 * `index` (from discountIndex) is optional: with it the rows are not read again, a new row costs one
 * upsert, and the index learns the row; without it every call reads the shop db itself.
 * Returns { ok: true, discount } or { ok: false, error: no_shop | bad_codes | bad_recipient | bad_time | code_failed | code_taken }.
 */
export function ensureRecipientCode({ shop, campaignId, email, spec, now, currency = 'nok', rowId, freshCode: nextCode, index = null } = {}) {
    const db = shop?.db;
    if (typeof db?.find !== 'function' || typeof db?.upsert !== 'function')
        return { ok: false, error: 'no_shop' };
    const checked = codeSpec(spec);
    if (!checked.ok)
        return { ok: false, error: 'bad_codes' };
    const address = String(email ?? '').trim().toLowerCase();
    if (!address)
        return { ok: false, error: 'bad_recipient' };
    if (!Number.isFinite(now))
        return { ok: false, error: 'bad_time' };
    const live = index && index.db === db ? index : null;
    const id = rowId(campaignId, address);
    // Never ahead of the wall clock, so a send time in the future still gives a code that works now.
    const startsAt = new Date(Math.min(now, Date.now())).toISOString();
    const endsAt = new Date(now + checked.spec.validDays * DAY_MS).toISOString();
    const existing = live ? live.byId.get(id) : db.find('discounts', (row) => row.id === id);
    if (existing) {
        // A campaign scheduled again after it expired keeps its row. A code nobody has used gets a new window (same code); a used one is kept as it is.
        const lapsed = Date.parse(existing.endsAt) <= now;
        if (!lapsed || existing.usedCount > 0)
            return { ok: true, discount: existing };
        // Read the row fresh before it is written over, so a use recorded since the index was read is not lost.
        const current = live ? db.find('discounts', (row) => row.id === id) : existing;
        if (!current)
            return { ok: false, error: 'code_failed' };
        if (current.usedCount > 0 || Date.parse(current.endsAt) > now)
            return { ok: true, discount: current };
        const renewed = normalizeDiscount({ ...current, startsAt, endsAt, updatedAt: startsAt });
        db.upsert('discounts', renewed);
        live?.byId.set(id, renewed);
        return { ok: true, discount: renewed };
    }
    for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
        const code = normalizeCode(nextCode());
        if (!code)
            return { ok: false, error: 'code_failed' };
        if (live ? live.codes.has(code) : db.find('discounts', (row) => row.code === code))
            continue;
        const discount = normalizeDiscount({
            id,
            method: 'code',
            code,
            title: CODE_TITLE,
            type: SETTING_TYPES[checked.spec.type],
            value: checked.spec.type === 'fixed' ? fromMinor(checked.spec.value, currency) : checked.spec.value,
            usageLimit: 1,
            usageLimitPerEmail: 1,
            startsAt,
            endsAt,
            combinesWith: { product: false, order: false, shipping: false },
            usedCount: 0,
            usedBy: {},
            createdAt: startsAt,
            updatedAt: startsAt,
        });
        db.upsert('discounts', discount);
        if (live) {
            live.byId.set(id, discount);
            live.codes.add(discount.code);
        }
        return { ok: true, discount };
    }
    return { ok: false, error: 'code_taken' };
}

/**
 * True when a discount row is one this feature made: the row id that the campaign's id hash makes (the prefix, then 24
 * hex characters), a code of the campaign shape (C, then eight characters of the alphabet) and the code method.
 * Admin and cart-recovery rows share only the prefix: a cart-recovery code starts with R, an automation code with W and an
 * admin code can be anything, and their ids are shorter, so none of them matches.
 */
function isCampaignCodeRow(row) {
    return isPlainObject(row) && row.method === 'code' && CODE_ROW_ID.test(String(row.id ?? '')) && CODE_SHAPE.test(String(row.code ?? ''));
}

/**
 * Removes the campaign code rows that ended more than `graceDays` days before `now`. Only a row isCampaignCodeRow
 * names, with an end date that is that far back, goes: a shop or cart-recovery row, a row with no end date, a row
 * still valid and a row that ended more recently stay, and a used code waits out the same grace as an unused one.
 * `index` is the tick's discountIndex for this db when it
 * has one. The candidates are read from it; when there are any, the file is read again before the write, so a use
 * recorded since the index was read is kept. Removed rows leave the index. The file is written once, and only when a
 * row goes. Removal is by id. Returns { removed }, a count. A `now` that is not a finite number, or a graceDays that is
 * not a finite number of zero or more, removes nothing. A db error is thrown to the caller.
 */
export function sweepExpiredCampaignCodes({ shop, now, graceDays = 30, index = null } = {}) {
    const db = shop?.db;
    if (typeof db?.list !== 'function' || typeof db?.save !== 'function')
        return { removed: 0 };
    if (!Number.isFinite(now) || !Number.isFinite(graceDays) || graceDays < 0)
        return { removed: 0 };
    const cutoff = now - graceDays * DAY_MS;
    const ended = (row) => {
        if (!isCampaignCodeRow(row))
            return false;
        const at = Date.parse(row.endsAt);
        return Number.isFinite(at) && at < cutoff;
    };
    const live = index && index.db === db ? index : null;
    const known = live ? [...live.byId.values()] : db.list('discounts');
    if (!known.some(ended))
        return { removed: 0 };
    const rows = live ? db.list('discounts') : known;
    const gone = new Set(rows.filter(ended).map((row) => row.id));
    if (!gone.size)
        return { removed: 0 };
    const kept = rows.filter((row) => !gone.has(row.id));
    db.save('discounts', kept);
    if (live) {
        for (const id of gone)
            live.byId.delete(id);
        live.codes.clear();
        for (const row of live.byId.values()) {
            if (row.code)
                live.codes.add(row.code);
        }
    }
    return { removed: rows.length - kept.length };
}

/** dd.mm.yyyy of an instant in Oslo time (the date style of the other e-mail codes), or '' for no time. */
function osloDate(value) {
    const ms = Date.parse(value || '');
    if (!Number.isFinite(ms))
        return '';
    const [y, m, d] = zonedDate(ms, 'Europe/Oslo').split('-');
    return `${d}.${m}.${y}`;
}

/** The merge values of a code: the code as stored, and its end date. Plain text, no HTML. */
export function mergeValuesForCode(discount) {
    return { discountCode: String(discount?.code ?? ''), discountEnds: osloDate(discount?.endsAt) };
}

/** The merge values a preview or a test mail shows for a campaign with codes: SAMPLE-CODE, valid for the setting's days. Nothing is stored. */
export function sampleCodeValues(spec, now) {
    const checked = codeSpec(spec);
    if (!checked.ok)
        return {};
    return mergeValuesForCode({ code: SAMPLE_CODE, endsAt: new Date(now + checked.spec.validDays * DAY_MS).toISOString() });
}

/**
 * The code merge fields a campaign's mail uses while it has no valid code setting. A mail must not go
 * out with one of them empty, so a non-empty list refuses the send.
 */
export function codeFieldsWithoutValue(campaign) {
    return codeSpec(campaign?.codes).ok ? [] : codeFieldsUsed(campaign);
}

/** The code merge fields the subject, preheader or html of a campaign uses. */
export function codeFieldsUsed(campaign) {
    const source = [campaign?.subject, campaign?.preheader, campaign?.html].map((part) => String(part ?? '')).join('\n');
    // {{field}}, and {{#if field}} with or without the field itself in the block.
    return CODE_FIELDS.filter((field) => new RegExp(`\\{\\{\\s*(?:#if\\s+)?${field}\\s*\\}\\}`).test(source));
}

/** The first text block of a post as plain text, or ''. */
function firstText(blocks) {
    for (const block of Array.isArray(blocks) ? blocks : []) {
        if (block?.type !== 'text')
            continue;
        const text = htmlToText(block.text || block.html || block.content || '');
        if (text)
            return text;
    }
    return '';
}

/**
 * The public page of a post on the site's origin: the blog page path, with the slug rule of blog.js.
 * Only https, or http on the same origin, is allowed. '' when refused.
 */
function postLink(post, origin) {
    let base;
    try {
        base = new URL(String(origin ?? ''));
    }
    catch {
        return '';
    }
    if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username || base.password)
        return '';
    const slug = slugify(post.slug || post.title);
    const link = new URL(`/blog/${encodeURIComponent(slug)}`, base.origin);
    const sameOrigin = link.origin === base.origin;
    if (link.protocol === 'https:' || (link.protocol === 'http:' && sameOrigin))
        return link.href;
    return '';
}

/**
 * A draft campaign from a published post. The subject is the title, the preheader the excerpt (or the
 * first text block), and the html a small body with the title, the excerpt, the reading time and one
 * link to the post. The footer is placeholders in the footer markers, so renderEmail's relay strip
 * removes them on a hub send and the local check finds them on a local one. The owner edits the draft.
 * Returns { ok: true, draft: { name, subject, preheader, html } } or { ok: false, error: not_published | no_title | bad_origin | too_large }.
 */
export function draftFromPost(post, { origin = '', locale = 'nb' } = {}) {
    if (post?.status !== 'published')
        return { ok: false, error: 'not_published' };
    const title = plainLine(post.title, SUBJECT_MAX);
    if (!title)
        return { ok: false, error: 'no_title' };
    const link = postLink(post, origin);
    if (!link)
        return { ok: false, error: 'bad_origin' };
    const copy = locale === 'en' ? COPY.en : COPY.nb;
    const summary = plainLine(post.excerpt || firstText(post.blocks), EXCERPT_MAX);
    const minutes = readingMinutes(post.blocks);
    const html = [
        `<h1>${escapeHtml(title)}</h1>`,
        summary ? `<p>${escapeHtml(summary)}</p>` : '',
        `<p>${copy.reading}: ${minutes} min</p>`,
        `<p><a href="${escapeHtml(link)}">${copy.read}</a></p>`,
        '<!--cms:footer-sender--><p>{{senderLegalName}}{{#if senderOrgNumber}} · {{senderOrgNumber}}{{/if}}<br>{{senderAddress}}</p><!--/cms:footer-sender-->',
        `<!--cms:footer-links--><p>${copy.unsubscribe}: {{unsubscribeUrl}}</p><!--/cms:footer-links-->`,
    ].filter(Boolean).join('\n');
    if (html.length > HTML_CAP)
        return { ok: false, error: 'too_large' };
    return { ok: true, draft: { name: plainLine(title, NAME_MAX), subject: title, preheader: plainLine(summary, PREHEADER_MAX), html } };
}

/**
 * The best case for a send of `count` recipients: ticks of `perTick` steps, one tick every `tickMs`.
 * Other mail in the queue, a hub 429 pause or a hub hold can make it slower, so this is never a
 * promise. `holdMs` is the campaign's hold (campaigns.js); a send that cannot finish inside it has
 * withinHold false. Returns { ok: true, ticks, minutes, finishAt, withinHold, bestCase: true } or { ok: false, error }.
 */
export function estimateDelivery({ count, perTick = MAX_STEPS_PER_TICK, tickMs = EMAIL_TICK_EVERY_MS, holdMs, now = Date.now() } = {}) {
    if (!Number.isInteger(count) || count < 0)
        return { ok: false, error: 'bad_count' };
    const sound = Number.isInteger(perTick) && perTick >= 1 && Number.isInteger(tickMs) && tickMs >= 1 && Number.isFinite(holdMs) && holdMs > 0 && Number.isFinite(now);
    if (!sound)
        return { ok: false, error: 'bad_options' };
    const ticks = Math.ceil(count / perTick);
    const spanMs = ticks * tickMs;
    return { ok: true, ticks, minutes: spanMs / 60_000, finishAt: new Date(now + spanMs).toISOString(), withinHold: spanMs < holdMs, bestCase: true };
}
