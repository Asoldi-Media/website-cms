/**
 * Whether a product description is HTML, and the plain text used in search and structured data.
 * An unknown `<name>` with no attribute cannot carry an event handler, so that text stays plain.
 */
import { htmlToText } from './sanitize.js';

const ELEMENTS = new Set(('a abbr acronym address applet area article aside audio b base basefont bdi bdo bgsound big blink blockquote body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe image img input ins isindex kbd keygen label legend li link listing main map mark marquee math menu menuitem meta meter multicol nav nextid nobr noembed noframes noscript object ol optgroup option output p param picture plaintext portal pre progress q rb rp rt rtc ruby s samp script search section select slot small source spacer span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr xmp').split(' '));

const TAG_NAME = /\/?([a-zA-Z][a-zA-Z0-9-]*)/y;

/**
 * True when the text contains a comment or doctype, a known element name, or a tag with an attribute value.
 * A tag runs from its `<` to the next `>` (or the end of the text), so the text is read one `>`-separated piece at a
 * time and the work stays linear in its length (descriptions are checked on every read).
 * @param {unknown} value
 */
export function isDescriptionMarkup(value) {
    const text = typeof value === 'string' ? value : '';
    if (!text || !text.includes('<'))
        return false;
    if (text.includes('<!'))
        return true;
    for (const piece of text.split('>')) {
        let first = -1;
        for (let at = piece.indexOf('<'); at !== -1; at = piece.indexOf('<', at + 1)) {
            const next = piece[at + 1];
            if (!next || !/[a-zA-Z/]/.test(next))
                continue;
            if (first === -1)
                first = at;
            TAG_NAME.lastIndex = at + 1;
            const name = TAG_NAME.exec(piece);
            if (name && ELEMENTS.has(name[1].toLowerCase()))
                return true;
        }
        // Every tag that starts in this piece ends at the same `>`, so an `=` after the first one is an attribute value.
        if (first !== -1 && piece.indexOf('=', first) !== -1)
            return true;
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

const PHRASING_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'a', 'label', 'button', 'em', 'strong', 'b', 'i', 'small']);

/** True for an element that cannot hold a paragraph (a p, a heading, a span, and so on). */
export function holdsOnlyPhrasing(tag) {
  return PHRASING_TAGS.has(String(tag || '').toLowerCase());
}

/**
 * Paragraphs made safe for an element that cannot hold a paragraph: the paragraph tags go and
 * the paragraphs are separated by two line breaks.
 * @param {string} html
 */
export function inlineParagraphs(html) {
  return String(html || '').replace(/<\/p>\s*<p>/g, '<br><br>').replace(/^<p>/, '').replace(/<\/p>$/, '');
}
