/**
 * Hosts that belong to third parties and what to do about them.
 *
 * TRACKER_HOST is a copy of the tracker host pattern in the site maker's import step
 * (website-maker lib/strip-template-trackers.js), so a page the maker strips and a page this
 * scan checks agree on what a tracker is. Keep the two lists the same; a parity test on the
 * maker side compares them.
 */
export const TRACKER_HOST =
    /(googletagmanager\.com|google-analytics\.com|analytics\.google\.com|doubleclick\.net|connect\.facebook\.net|hotjar\.com|clarity\.ms|segment\.(io|com)|mixpanel\.com|intercomcdn\.com|intercom\.io|crisp\.chat|tawk\.to|hs-scripts\.com)/i;

/** Hosts that serve web fonts to the visitor's browser. */
export const FONT_HOST = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|p\.typekit\.net|fast\.fonts\.net|fonts\.bunny\.net)$/i;

/** Payment providers whose frames are needed to pay and are never put behind a click. */
export const PAYMENT_HOST = /(^|\.)(stripe\.com|stripe\.network|paypal\.com|paypalobjects\.com|vipps\.no|klarna\.com|nets\.eu|adyen\.com|dibspayment\.eu|checkout\.com|mollie\.com|payex\.com|bambora\.com|worldline\.com|svea\.com)$/i;

/** Host of a URL in a page, without www, or '' for a relative URL or one that is not http(s). */
export function hostOfUrl(value = '') {
    const text = String(value || '').trim();
    if (!text)
        return '';
    const absolute = text.startsWith('//') ? `https:${text}` : text;
    if (!/^https?:\/\//i.test(absolute))
        return '';
    try {
        return new URL(absolute).hostname.toLowerCase().replace(/^www\./, '');
    }
    catch {
        return '';
    }
}

/** True when the host is the site's own (same name, or the same name with or without www). */
export function isOwnHost(host, siteHost = '') {
    const own = String(siteHost || '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
    return Boolean(own) && host === own;
}
