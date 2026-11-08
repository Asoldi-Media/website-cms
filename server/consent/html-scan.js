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

/** The five basic entities turned back into characters. */
export function decodeEntities(value = '') {
    return String(value)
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
