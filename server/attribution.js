/**
 * First and last touch for a visitor who granted analytics.
 * The cookie is cms_attr, written only through setVisitorCookie, and it lasts 30 days.
 */
import { consentGranted, parseCookieHeader, setVisitorCookie } from './consent/cookies.js';

export const ATTR_COOKIE = 'cms_attr';
export const ATTR_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid', 'landing', 'referrer'];

/** The touch fields of one request, or {}. */
export function touchFromInput(input = {}, cap = 300) {
    const out = {};
    for (const key of KEYS) {
        const value = input?.[key];
        if (typeof value === 'string' && value.trim()) out[key] = value.trim().slice(0, cap);
    }
    return out;
}

const CAMPAIGN_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'];

function hostOf(value) {
    try {
        return new URL(String(value || '')).host.toLowerCase();
    } catch {
        return '';
    }
}

/** Expire the touch cookie, for a visitor who withdrew analytics consent. */
export function clearTouch(res) {
    res.append('Set-Cookie', `${ATTR_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly`);
}

/** The stored touch, or null when the cookie is missing or damaged. */
export function readTouch(req) {
    try {
        const raw = parseCookieHeader(req?.headers?.cookie || req?.get?.('cookie') || '')[ATTR_COOKIE];
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object') return null;
        const first = touchFromInput(data.first);
        const last = touchFromInput(data.last);
        if (!Object.keys(first).length && !Object.keys(last).length) return null;
        return { first, last };
    } catch {
        return null;
    }
}

/**
 * Remember this request's touch. Returns null and writes nothing without analytics consent.
 * The first touch stays; the last touch updates.
 */
export function rememberTouch(res, req, input = {}) {
    if (!consentGranted(req, 'analytics')) return null;
    const incoming = touchFromInput(input);
    if (!Object.keys(incoming).length) return null;
    const current = readTouch(req);
    const hasCampaign = CAMPAIGN_KEYS.some((key) => incoming[key]);
    const refHost = hostOf(incoming.referrer);
    const ownHost = String(req?.headers?.host || req?.get?.('host') || '').toLowerCase();
    const external = Boolean(refHost) && refHost !== ownHost;
    // A plain page view inside the site must not overwrite the last touch.
    if (current && Object.keys(current.last).length && !hasCampaign && !external) return current;
    // Shrink the values, then drop landing and referrer, until the cookie fits.
    for (const [cap, bare] of [[300, false], [120, false], [120, true], [24, true]]) {
        const shrink = (touch) => {
            const out = touchFromInput(touch, cap);
            if (bare) { delete out.landing; delete out.referrer; }
            return out;
        };
        const first = current?.first && Object.keys(current.first).length ? shrink(current.first) : shrink(incoming);
        const last = shrink(incoming);
        if (!Object.keys(last).length) continue;
        const ok = setVisitorCookie(res, req, ATTR_COOKIE, JSON.stringify({ first, last }), {
            category: 'analytics',
            maxAgeSec: ATTR_MAX_AGE_SEC,
            httpOnly: true,
        });
        if (ok) return { first, last };
    }
    return null;
}

/** Touch to copy onto a checkout, or null when analytics was not granted or nothing was stored. */
export function touchForCheckout(req) {
    if (!consentGranted(req, 'analytics')) return null;
    const touch = readTouch(req);
    if (!touch) return null;
    const first = Object.keys(touch.first).length ? touch.first : touch.last;
    const last = Object.keys(touch.last).length ? touch.last : touch.first;
    return { first, last };
}
