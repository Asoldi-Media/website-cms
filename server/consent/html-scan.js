/** Small, dependency-free helpers for finding tags in served HTML without rewriting the rest of it. */

const blank = (text) => text.replace(/[^\n]/g, ' ');

/** The HTML with comments and the bodies of script, style, textarea and template blanked (same length, same offsets). */
export function maskInert(html = '') {
    return String(html)
        .replace(/<!--[\s\S]*?-->/g, blank)
        .replace(/(<(script|style|textarea|template)\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)(<\/\2\s*>)/gi, (_m, open, _tag, body, close) => open + blank(body) + close);
}

/** The HTML with comments blanked only (style and script bodies stay readable). */
export function maskComments(html = '') {
    return String(html).replace(/<!--[\s\S]*?-->/g, blank);
}

function codePoint(n, fallback) {
    try {
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : fallback;
    }
    catch {
        return fallback;
    }
}

/** Numeric character references and the basic named entities turned back into characters. */
export function decodeEntities(value = '') {
    return String(value)
        .replace(/&#(\d{1,7});/g, (m, n) => codePoint(Number(n), m))
        .replace(/&#[xX]([0-9a-fA-F]{1,6});/g, (m, h) => codePoint(parseInt(h, 16), m))
        .replace(/&colon;/gi, ':')
        .replace(/&sol;/gi, '/')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** Text safe inside a double-quoted attribute. */
export function escapeAttr(value = '') {
    return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Attributes of an opening tag as a list of [name (lower case), value]. */
export function parseAttrs(openTag = '') {
    const inner = String(openTag).replace(/^<\s*[a-zA-Z][^\s/>]*/, '').replace(/\/?>$/, '');
    const out = [];
    const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = re.exec(inner)))
        out.push([m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')]);
    return out;
}

/** Value of the named attribute in a parseAttrs() list, or undefined. */
export function attr(attrs, name) {
    const found = attrs.find(([key]) => key === name);
    return found ? found[1] : undefined;
}

/** Every opening tag of the given name in the masked HTML: { index, end, source }. */
export function openTags(masked, name) {
    const re = new RegExp(`<${name}\\b(?:"[^"]*"|'[^']*'|[^'">])*>`, 'gi');
    const out = [];
    let m;
    while ((m = re.exec(masked)))
        out.push({ index: m.index, end: m.index + m[0].length, source: m[0] });
    return out;
}

const ABSOLUTE_URL = /^(https?:)?\/\/[^\s/]/i;

/**
 * The address a frame will load: its src when that is an absolute (or protocol-relative) http(s) address,
 * otherwise the first such value in one of its data-* attributes (lazy-load patterns keep a placeholder
 * src such as about:blank). Returns '' when there is none.
 */
export function frameAddress(attrs) {
    const src = String(attr(attrs, 'src') || '').trim();
    if (ABSOLUTE_URL.test(src))
        return src;
    for (const [key, value] of attrs) {
        if (key.startsWith('data-') && ABSOLUTE_URL.test(String(value).trim()))
            return String(value).trim();
    }
    return '';
}
