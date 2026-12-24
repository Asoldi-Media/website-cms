/** Stored post shape: statuses, taxonomy, reading time and block kinds. */
import { slugify } from '../blog.js';
import { approvalNote } from './approval.js';
import { MAX_REVISIONS } from './revisions.js';
import { normalizeTranslations } from './translations.js';
import { htmlToText, safeUrl, sanitizePulled, sanitizeRich, sanitizeText } from '../sanitize.js';

/** Statuses a post may be stored as. Anything else is stored as draft. */
export const POST_STATUSES = Object.freeze(['draft', 'pending', 'scheduled', 'published']);

const TAXONOMY_MAX = 12;
const TAXONOMY_SLUG_MAX = 40;
const WORDS_PER_MINUTE = 200;

/**
 * Category or tag slugs: trimmed, lower case, unique, at most 40 characters, at most 12.
 * A value that is not an array is an empty list.
 * @param {unknown} list
 * @returns {string[]}
 */
export function normalizeTaxonomy(list) {
    if (!Array.isArray(list))
        return [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
        const text = String(item ?? '').trim();
        if (!text)
            continue;
        const slug = slugify(text).slice(0, TAXONOMY_SLUG_MAX);
        if (seen.has(slug))
            continue;
        seen.add(slug);
        out.push(slug);
        if (out.length >= TAXONOMY_MAX)
            break;
    }
    return out;
}

/**
 * Minutes to read the text blocks, at least 1. Words are the plain text (tags stripped) divided by 200, rounded up.
 * @param {unknown} blocks
 * @returns {number}
 */
export function readingMinutes(blocks) {
    const parts = [];
    for (const block of Array.isArray(blocks) ? blocks : []) {
        if (!block || block.type !== 'text')
            continue;
        const text = htmlToText(block.text || block.html || block.content || '');
        if (text)
            parts.push(text);
    }
    const words = parts.join(' ').split(/\s+/).filter(Boolean);
    if (!words.length)
        return 1;
    return Math.max(1, Math.ceil(words.length / WORDS_PER_MINUTE));
}

/**
 * One block. Text and image keep their stored shape; heading (level 2 or 3) and quote are kept too.
 * Text is sanitized as rich text, heading and quote as plain text. An image URL that is not http(s) or relative is dropped.
 * Any other type is dropped.
 * @param {unknown} raw
 * @param {number} [index]
 * @param {(html: string) => string} [sanitizer] rich text, or the pull profile when the post was pulled
 * @returns {object|null}
 */
export function normalizeBlockV2(raw, index = 0, sanitizer = sanitizeRich) {
    if (!raw || typeof raw !== 'object')
        return null;
    const kind = String(raw.type || '').trim().toLowerCase();
    const id = String(raw.id || `block-${index}`);
    if (kind === 'image') {
        const url = safeUrl(raw.url, { schemes: ['http', 'https'] });
        if (!url)
            return null;
        return {
            id,
            type: 'image',
            url,
            alt: String(raw.alt || '').trim(),
        };
    }
    if (kind === 'heading') {
        return {
            id,
            type: 'heading',
            // Escaped text, as a heading used to be stored. A decoded `<img onerror>` must not sit in the block.
            text: sanitizeText(raw.text || ''),
            level: Number(raw.level) === 3 ? 3 : 2,
        };
    }
    if (kind === 'quote') {
        return {
            id,
            type: 'quote',
            text: sanitizeText(raw.text || ''),
        };
    }
    if (kind === 'text' || kind === '') {
        const clean = typeof sanitizer === 'function' ? sanitizer : sanitizeRich;
        return {
            id,
            type: 'text',
            text: clean(String(raw.text || raw.html || raw.content || '')),
        };
    }
    return null;
}

const APPROVAL_STATES = Object.freeze(['pending', 'approved', 'rejected']);

function normalizeRevision(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const n = Number(raw.n);
    if (!Number.isInteger(n) || n < 1)
        return null;
    const statusRaw = String(raw.status || 'draft').trim().toLowerCase();
    const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).map(normalizeBlockV2).filter(Boolean);
    return {
        n,
        title: String(raw.title || '').trim(),
        excerpt: String(raw.excerpt || '').trim().slice(0, 300),
        blocks,
        categories: normalizeTaxonomy(raw.categories),
        tags: normalizeTaxonomy(raw.tags),
        status: POST_STATUSES.includes(statusRaw) ? statusRaw : 'draft',
        savedAt: String(raw.savedAt || '').trim(),
        savedBy: String(raw.savedBy || '').trim(),
    };
}

/** Newest first, at most 20. A value that is not an array is an empty list. */
function normalizeRevisions(list) {
    if (!Array.isArray(list))
        return [];
    const rows = [];
    const seen = new Set();
    for (const raw of list) {
        const row = normalizeRevision(raw);
        if (!row || seen.has(row.n))
            continue;
        seen.add(row.n);
        rows.push(row);
    }
    rows.sort((a, b) => b.n - a.n);
    return rows.slice(0, MAX_REVISIONS);
}

/**
 * The queue marker `{ itemId, contentHash }`. Both are required. A partial or oversized value is
 * dropped, so a post cannot claim an item it does not name.
 * @param {unknown} raw
 * @returns {{itemId: string, contentHash: string}|null}
 */
function normalizeAuto(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const itemId = String(raw.itemId ?? '').trim();
    const contentHash = String(raw.contentHash ?? '').trim().toLowerCase();
    // eslint-disable-next-line no-control-regex
    if (!itemId || itemId.length > 200 || /[\u0000-\u001f\s]/.test(itemId))
        return null;
    if (!/^[a-f0-9]{16,128}$/.test(contentHash))
        return null;
    return { itemId, contentHash };
}

/** Approval is kept only for the three known states. Anything else is dropped. */
function normalizeApproval(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const state = String(raw.state || '').trim().toLowerCase();
    if (!APPROVAL_STATES.includes(state))
        return null;
    const approval = {
        state,
        requestedAt: String(raw.requestedAt || '').trim(),
        requestedBy: String(raw.requestedBy || '').trim(),
    };
    if (state === 'rejected')
        approval.note = approvalNote(raw.note);
    return approval;
}

/**
 * One stored post. Same fields as a v1 post, plus categories, tags and a reading time computed from the blocks.
 * Pending is kept. Any other unknown status becomes draft. A reading time on the input is ignored.
 * Revisions and approval are kept when present. A reading of either is never required.
 * `auto` (`{ itemId, contentHash }`) is kept when both fields are present, so a pulled post still
 * names its queue item after a save and a reload.
 * `translations` is kept only when a language entry has a title and a block; revisions never store it.
 * A post with no translations is the same shape as before the field existed.
 * @param {unknown} raw
 * @returns {object|null}
 */
export function normalizePostV2(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const createdAt = raw.createdAt || new Date().toISOString();
    const title = String(raw.title || '').trim();
    const statusRaw = String(raw.status || 'draft').trim().toLowerCase();
    const status = POST_STATUSES.includes(statusRaw) ? statusRaw : 'draft';
    const auto = normalizeAuto(raw.auto);
    const blockSanitizer = auto ? sanitizePulled : sanitizeRich;
    const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).map((block, index) => normalizeBlockV2(block, index, blockSanitizer)).filter(Boolean);
    const post = {
        id: String(raw.id || ''),
        title,
        slug: String(raw.slug || slugify(title)),
        status,
        scheduledAt: String(raw.scheduledAt || '').trim(),
        publishedAt: String(raw.publishedAt || '').trim(),
        authorId: String(raw.authorId || ''),
        authorName: String(raw.authorName || '').trim(),
        excerpt: String(raw.excerpt || '').trim().slice(0, 300),
        featuredImage: String(raw.featuredImage || '').trim(),
        blocks,
        categories: normalizeTaxonomy(raw.categories),
        tags: normalizeTaxonomy(raw.tags),
        readingMinutes: readingMinutes(blocks),
        createdAt,
        updatedAt: raw.updatedAt || createdAt,
        revisions: normalizeRevisions(raw.revisions),
    };
    const translations = normalizeTranslations(raw.translations, { sanitizer: blockSanitizer });
    const usable = Object.keys(translations).some((code) => translations[code].title && translations[code].blocks.length);
    if (usable)
        post.translations = translations;
    const approval = normalizeApproval(raw.approval);
    if (approval)
        post.approval = approval;
    if (auto)
        post.auto = auto;
    return post;
}
