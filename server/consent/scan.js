/**
 * Publish-time scan of the third-party requests a page would make.
 *
 * scanThirdParty(html) lists cross-origin scripts, frames, remote fonts, stylesheets and tracking pixels.
 * It reads the markup only and finds things by origin and shape, never by template markup. A page that
 * loads nothing from other hosts gives an empty list. It is meant for a publish gate to show as a warning;
 * no gate calls it yet and nothing here blocks a publish.
 *
 * Limits: inline loader snippets (script bodies), third-party <img> that is not a tracking pixel, srcset,
 * video/audio sources, object/embed and url() in style attributes are not listed.
 */
import { FONT_HOST, PAYMENT_HOST, TRACKER_HOST, hostOfUrl, isOwnHost } from './hosts.js';
import { attr, frameAddress, maskComments, maskInert, openTags, parseAttrs } from './html-scan.js';

function tinyImage(attrs) {
    const small = (v) => v !== undefined && /^\s*[01]\s*(px)?\s*$/.test(v);
    return small(attr(attrs, 'width')) || small(attr(attrs, 'height'));
}

function finding(kind, url, host) {
    return { kind, host, url: String(url).slice(0, 300), tracker: TRACKER_HOST.test(host) };
}

/** Third-party requests in an HTML page: [{ kind: 'script'|'iframe'|'font'|'stylesheet'|'pixel', host, url, tracker }]. */
export function scanThirdParty(html = '', { siteHost = '' } = {}) {
    const source = String(html || '');
    const out = [];
    const seen = new Set();
    const add = (kind, url, host) => {
        if (!host || isOwnHost(host, siteHost))
            return;
        const key = `${kind} ${url}`;
        if (seen.has(key))
            return;
        seen.add(key);
        out.push(finding(kind, url, host));
    };
    const masked = maskInert(source);
    for (const tag of openTags(masked, 'script')) {
        const url = attr(parseAttrs(tag.source), 'src');
        if (url)
            add('script', url.trim(), hostOfUrl(url));
    }
    for (const tag of openTags(masked, 'iframe')) {
        const url = frameAddress(parseAttrs(tag.source));
        const host = hostOfUrl(url);
        if (url && !PAYMENT_HOST.test(host))
            add('iframe', url, host);
    }
    for (const tag of openTags(masked, 'link')) {
        const attrs = parseAttrs(tag.source);
        const href = (attr(attrs, 'href') || '').trim();
        const host = hostOfUrl(href);
        if (!href || !host)
            continue;
        const rel = String(attr(attrs, 'rel') || '').toLowerCase();
        if (FONT_HOST.test(host) || (/preload/.test(rel) && /font/i.test(attr(attrs, 'as') || '')))
            add('font', href, host);
        else if (/stylesheet/.test(rel))
            add('stylesheet', href, host);
    }
    for (const tag of openTags(masked, 'img')) {
        const attrs = parseAttrs(tag.source);
        const src = (attr(attrs, 'src') || '').trim();
        const host = hostOfUrl(src);
        if (!src || !host)
            continue;
        if (TRACKER_HOST.test(host) || tinyImage(attrs) || /[?&](ev|id|pixel)=/i.test(src) && /\/(tr|pixel|collect|beacon)\b/i.test(src))
            add('pixel', src, host);
    }
    // Fonts and stylesheets named inside inline <style> blocks.
    const styles = maskComments(source).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi);
    for (const m of styles) {
        for (const u of m[1].matchAll(/(?:@import\s+(?:url\()?\s*|url\(\s*)["']?((?:https?:)?\/\/[^"')\s]+)/gi)) {
            const host = hostOfUrl(u[1]);
            if (FONT_HOST.test(host) || /\.(woff2?|ttf|otf)(\?|$)/i.test(u[1]))
                add('font', u[1], host);
            else if (/@import/i.test(m[1].slice(Math.max(0, u.index - 20), u.index + 10)))
                add('stylesheet', u[1], host);
        }
    }
    return out;
}
