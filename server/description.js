/**
 * Whether a product description is HTML, and the plain text used in search and structured data.
 * An unknown `<name>` with no attribute cannot carry an event handler, so that text stays plain.
 */
import { htmlToText } from './sanitize.js';

const ELEMENTS = new Set(('a abbr acronym address applet area article aside audio b base basefont bdi bdo bgsound big blink blockquote body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe image img input ins isindex kbd keygen label legend li link listing main map mark marquee math menu menuitem meta meter multicol nav nextid nobr noembed noframes noscript object ol optgroup option output p param picture plaintext portal pre progress q rb rp rt rtc ruby s samp script search section select slot small source spacer span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr xmp').split(' '));

/**
 * True when the text contains a comment or doctype, a known element name, or a tag with an attribute value.
 * @param {unknown} value
 */
export function isDescriptionMarkup(value) {
    const text = typeof value === 'string' ? value : '';
    if (!text || !text.includes('<'))
        return false;
    if (text.includes('<!'))
        return true;
    for (let i = 0; i < text.length; i += 1) {
        if (text[i] !== '<')
            continue;
        const next = text[i + 1];
        if (!next || !/[a-zA-Z/]/.test(next))
            continue;
        const close = text.indexOf('>', i + 1);
        const token = text.slice(i + 1, close === -1 ? text.length : close);
        if (token.includes('='))
            return true;
        const name = /^\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(token);
        if (name && ELEMENTS.has(name[1].toLowerCase()))
            return true;
        const inner = token.indexOf('<');
        if (inner >= 0) {
            i += inner;
            continue;
        }
        if (close === -1)
            break;
        i = close;
    }
    return false;
}

/**
 * Markup becomes its text. Plain text is returned as written.
 * @param {unknown} value
 */
export function descriptionText(value) {
    const text = typeof value === 'string' ? value : '';
    if (!text)
        return '';
    if (isDescriptionMarkup(text))
        return htmlToText(text);
    return text;
}
