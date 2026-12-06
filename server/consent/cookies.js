/**
 * Consent cookie and the one way a visitor cookie is written.
 *
 * `cms_consent` holds what the visitor chose: {"v":1,"analytics":bool,"marketing":bool,"embeds":[hosts]}.
 * It is a necessary cookie (it remembers a refusal too). Every other cookie that is not needed to run
 * the shop goes through setVisitorCookie(), which writes nothing unless the visitor granted the
 * cookie's category. test/consent-baseline.test.js fails on a direct Set-Cookie write elsewhere.
 */
export const CONSENT_COOKIE = 'cms_consent';
export const CONSENT_VERSION = 1;
export const CONSENT_MAX_AGE_SEC = 180 * 24 * 60 * 60;
export const COOKIE_CATEGORIES = Object.freeze(['necessary', 'analytics', 'marketing']);
const MAX_EMBED_HOSTS = 30;

/** Cookie header as a name to value map. */
export function parseCookieHeader(header = '') {
    const out = {};
    for (const part of String(header || '').split(';')) {
        const i = part.indexOf('=');
        if (i < 0)
            continue;
        const key = part.slice(0, i).trim();
        if (!key || key in out)
            continue;
        try {
            out[key] = decodeURIComponent(part.slice(i + 1).trim());
        }
        catch {
            out[key] = part.slice(i + 1).trim();
        }
    }
    return out;
}

/**
 * The banner version a cookie must match. Only a positive integer below 1e6 counts; anything
 * else is 1, the same rule as the browser banner.
 */
export function activeConsentVersion(version) {
    return Number.isInteger(version) && version > 0 && version < 1e6 ? version : 1;
}

/**
 * The version written in a consent cookie. A missing or non-numeric version is 0, the same rule as
 * the consent runtime (`Number(v) || 0`).
 */
export function storedConsentVersion(value) {
    const n = Number(value);
    return n || 0;
}

/** True when the banner would activate this cookie: its version equals the site's current one. */
export function consentVersionMatches(cookieVersion, siteVersion) {
    return storedConsentVersion(cookieVersion) === activeConsentVersion(siteVersion);
}

/** What the visitor chose; nothing is granted when the cookie is missing or damaged. */
export function readConsent(req) {
    const none = { v: CONSENT_VERSION, analytics: false, marketing: false, embeds: [], chosen: false };
    try {
        const raw = parseCookieHeader(req?.headers?.cookie || req?.get?.('cookie') || '')[CONSENT_COOKIE];
        if (!raw)
            return none;
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object')
            return none;
        const embeds = Array.isArray(data.embeds)
            ? [...new Set(data.embeds.map((h) => String(h).toLowerCase().slice(0, 100)).filter((h) => /^[a-z0-9.-]+$/.test(h)))].slice(0, MAX_EMBED_HOSTS)
            : [];
        return { v: storedConsentVersion(data.v), analytics: data.analytics === true, marketing: data.marketing === true, embeds, chosen: true };
    }
    catch {
        return none;
    }
}

/** True when the category may be used. 'necessary' is always true. */
export function consentGranted(req, category) {
    if (category === 'necessary')
        return true;
    if (category !== 'analytics' && category !== 'marketing')
        return false;
    return readConsent(req)[category] === true;
}

function isSecure(req) {
    return req?.secure === true || String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

const NAME_RE = /^[A-Za-z0-9_-]{1,60}$/;

/**
 * Write a first-party cookie for the visitor. Refused (returns false, nothing written) when the
 * category is analytics or marketing and the visitor has not granted it, when the category is unknown,
 * when the name or value is not plain, or when the category is necessary and the name is not in
 * NECESSARY_COOKIES.
 */
export function setVisitorCookie(res, req, name, value, { category, maxAgeSec = 30 * 24 * 60 * 60, httpOnly = true, sameSite = 'Lax', path = '/' } = {}) {
    if (!COOKIE_CATEGORIES.includes(category))
        return false;
    if (category === 'necessary' && !NECESSARY_COOKIES.includes(String(name)))
        return false;
    if (!consentGranted(req, category))
        return false;
    if (!NAME_RE.test(String(name || '')))
        return false;
    const text = encodeURIComponent(String(value ?? ''));
    if (text.length > 3800)
        return false;
    const attrs = [`${name}=${text}`, `Path=${path}`, `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`, `SameSite=${sameSite}`];
    if (httpOnly)
        attrs.push('HttpOnly');
    if (isSecure(req))
        attrs.push('Secure');
    res.append('Set-Cookie', attrs.join('; '));
    return true;
}

/** Save the visitor's choice (merged over what the cookie holds) in the necessary cms_consent cookie. */
export function saveConsent(res, req, change = {}) {
    const current = readConsent(req);
    const embeds = new Set(current.embeds);
    for (const host of Array.isArray(change.embedsAdd) ? change.embedsAdd : [])
        if (/^[a-z0-9.-]{1,100}$/i.test(String(host)))
            embeds.add(String(host).toLowerCase());
    const next = {
        v: CONSENT_VERSION,
        analytics: change.analytics === undefined ? current.analytics : change.analytics === true,
        marketing: change.marketing === undefined ? current.marketing : change.marketing === true,
        embeds: [...embeds].slice(-MAX_EMBED_HOSTS),
    };
    const written = setVisitorCookie(res, req, CONSENT_COOKIE, JSON.stringify(next), {
        category: 'necessary',
        maxAgeSec: CONSENT_MAX_AGE_SEC,
        httpOnly: false,
    });
    return written ? next : null;
}

/** Cookie names the site may write without a choice by the visitor (the shop and the choice itself). */
export const NECESSARY_COOKIES = Object.freeze([CONSENT_COOKIE, 'asoldi_cart', 'asoldi_cart_count', 'asoldi_account', 'cms_order_ref']);

/** Expire a first-party cookie the visitor no longer allows. Only names that match the cookie name rule. */
export function clearVisitorCookie(res, name, { path = '/', sameSite = 'Lax', httpOnly = true } = {}) {
    if (!NAME_RE.test(String(name || '')))
        return false;
    res.append('Set-Cookie', [`${name}=`, `Path=${path}`, 'Max-Age=0', `SameSite=${sameSite}`, ...(httpOnly ? ['HttpOnly'] : [])].join('; '));
    return true;
}
