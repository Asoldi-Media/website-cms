/** Draft and scheduled posts wait for an employee before they can be published. */
import { sanitizeText } from '../sanitize.js';

const NOTE_MAX = 300;

function iso(now) {
    if (now instanceof Date)
        return now.toISOString();
    if (typeof now === 'number' && Number.isFinite(now))
        return new Date(now).toISOString();
    const parsed = Date.parse(String(now ?? ''));
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

/**
 * Plain text, at most 300 characters. A second pass is the same string, so a saved note stays put.
 * @param {unknown} note
 * @returns {string}
 */
export function approvalNote(note) {
    let text = String(note ?? '');
    for (let i = 0; i < 4; i += 1) {
        const next = sanitizeText(text).slice(0, NOTE_MAX);
        if (next === text)
            return text;
        text = next;
    }
    return text;
}

/**
 * A draft or a scheduled post becomes pending.
 * @param {object} post
 * @param {{now?: Date|number|string, by?: string}} [meta]
 * @returns {{ok: true, post: object}|{ok: false, error: string}}
 */
export function submitForApproval(post, { now, by } = {}) {
    if (!post || (post.status !== 'draft' && post.status !== 'scheduled'))
        return { ok: false, error: 'Only a draft or scheduled post can be submitted' };
    return {
        ok: true,
        post: {
            ...post,
            status: 'pending',
            approval: {
                state: 'pending',
                requestedAt: iso(now),
                requestedBy: String(by || ''),
            },
        },
    };
}

/**
 * A pending post becomes published, or scheduled when its time is still in the future.
 * @param {object} post
 * @param {{now?: Date|number|string, by?: string}} [meta]
 * @returns {{ok: true, post: object}|{ok: false, error: string}}
 */
export function approve(post, { now, by } = {}) {
    if (!post || post.status !== 'pending')
        return { ok: false, error: 'Only a pending post can be approved' };
    const at = iso(now);
    const scheduled = Date.parse(post.scheduledAt || '');
    const future = Number.isFinite(scheduled) && scheduled > Date.parse(at);
    const approval = {
        state: 'approved',
        requestedAt: String(post.approval?.requestedAt || at),
        requestedBy: String(post.approval?.requestedBy || by || ''),
    };
    if (future)
        return { ok: true, post: { ...post, status: 'scheduled', approval } };
    return { ok: true, post: { ...post, status: 'published', publishedAt: at, approval } };
}

/**
 * A pending post becomes a draft. The note is plain text, at most 300 characters.
 * @param {object} post
 * @param {{now?: Date|number|string, by?: string, note?: string}} [meta]
 * @returns {{ok: true, post: object}|{ok: false, error: string}}
 */
export function reject(post, { now, by, note } = {}) {
    if (!post || post.status !== 'pending')
        return { ok: false, error: 'Only a pending post can be rejected' };
    const at = iso(now);
    return {
        ok: true,
        post: {
            ...post,
            status: 'draft',
            approval: {
                state: 'rejected',
                requestedAt: String(post.approval?.requestedAt || at),
                requestedBy: String(post.approval?.requestedBy || by || ''),
                note: approvalNote(note),
            },
        },
    };
}
