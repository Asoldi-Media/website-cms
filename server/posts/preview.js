/** Signed, short-lived links that show one post before it is public. */
import { createHmac, hkdfSync, timingSafeEqual } from 'crypto';

const LABEL = 'posts-preview';
/** Preview links last a day unless the caller asks for less, and never more than a week. */
const PREVIEW_DEFAULT_HOURS = 24;
const PREVIEW_MAX_HOURS = 24 * 7;
const PREVIEW_MIN_HOURS = 1 / 60;

function previewKey(secret) {
    return Buffer.from(hkdfSync('sha256', Buffer.from(String(secret ?? '')), Buffer.alloc(0), LABEL, 32));
}

function mac(secret, postId, expiresAtMs) {
    return createHmac('sha256', previewKey(secret)).update(`${LABEL}:${postId}:${expiresAtMs}`).digest('base64url');
}

/**
 * Hours a preview link stays valid. Missing or non-positive values use 24. Never more than 7 days.
 * @param {unknown} hours
 * @returns {number}
 */
export function previewLifetimeHours(hours) {
    const n = Number(hours);
    if (!Number.isFinite(n) || n <= 0)
        return PREVIEW_DEFAULT_HOURS;
    return Math.min(Math.max(n, PREVIEW_MIN_HOURS), PREVIEW_MAX_HOURS);
}

/**
 * `<postId base64url>.<expiresAt ms>.<hmac>` for one post.
 * @param {{secret: string, postId: string, expiresAt: Date|number}} input
 * @returns {string}
 */
export function signPreviewToken({ secret, postId, expiresAt }) {
    const id = String(postId ?? '');
    const exp = Math.round(expiresAt instanceof Date ? expiresAt.getTime() : Number(expiresAt));
    const postPart = Buffer.from(id, 'utf8').toString('base64url');
    return `${postPart}.${exp}.${mac(secret, id, exp)}`;
}

/**
 * Check a preview token. `now` is milliseconds or a Date.
 * @param {{secret: string, token: string, now?: Date|number}} input
 * @returns {{ok: true, postId: string}|{ok: false, reason: 'malformed'|'expired'|'bad-signature'}}
 */
export function verifyPreviewToken({ secret, token, now }) {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 3 || parts.some((part) => !part))
        return { ok: false, reason: 'malformed' };
    const [postPart, expPart, sig] = parts;
    if (!/^\d+$/.test(expPart))
        return { ok: false, reason: 'malformed' };
    const postId = Buffer.from(postPart, 'base64url').toString('utf8');
    if (!postId || Buffer.from(postId, 'utf8').toString('base64url') !== postPart)
        return { ok: false, reason: 'malformed' };
    const expiresAtMs = Number(expPart);
    const expect = mac(secret, postId, expiresAtMs);
    const got = Buffer.from(sig);
    const wanted = Buffer.from(expect);
    if (got.length !== wanted.length || !timingSafeEqual(got, wanted))
        return { ok: false, reason: 'bad-signature' };
    const nowMs = now instanceof Date ? now.getTime() : Number(now);
    if (!Number.isFinite(nowMs) || expiresAtMs <= nowMs)
        return { ok: false, reason: 'expired' };
    return { ok: true, postId };
}
