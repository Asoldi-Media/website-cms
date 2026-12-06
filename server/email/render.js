/**
 * The email template engine: merge, wrapper values, text version and the quality gate.
 *
 *  - renderMerge(source, values, { htmlFields }) fills {{name}} (HTML-escaped) and the one
 *    conditional {{#if name}}...{{/if}}. Only the blocks the CMS builds itself (cartLines,
 *    reviewButtons) are inserted as HTML. {{unsubscribeUrl}} and {{preferencesUrl}} stay as they
 *    are unless a value is given: the hub fills them. Unknown names become empty.
 *  - htmlToText(html) makes the plain text part.
 *  - rewriteLinks(html, rewrite) points absolute links at a tracking route when a rewriter is given.
 *  - relayFooterStrip(html, { kind }) removes the CMS footer pieces the hub replaces on a relayed mail.
 *  - renderEmail(template, { values, identity, kind, hubFooter, ... }) -> { subject, html, text, check }.
 *  - checkEmail(html, { kind, identity, design, subject, text, imageHosts, hubFooter, floorText }) -> { ok, errors, warnings }.
 *    Errors block a save and a send; the codes are listed in CHECK_CODES.
 */
import { createRequire } from 'module';
import { contrastRatio, isMarketingKind, normalizeHex } from './brand-templates.js';

export const MAX_HTML_BYTES = 100 * 1024;
export const MIN_TEXT_CHARS = 200;
export const HTML_FIELDS = Object.freeze(['cartLines', 'reviewButtons']);
/** Names the hub fills after the CMS has rendered. */
export const HUB_FIELDS = Object.freeze(['unsubscribeUrl', 'preferencesUrl']);
export const CHECK_CODES = Object.freeze(['too_large', 'image_not_absolute', 'image_alt_missing', 'image_host_not_allowed', 'link_not_absolute', 'unsubscribe_missing', 'sender_identity_missing', 'sender_block_missing', 'subject_length', 'text_too_short', 'button_contrast']);

const require = createRequire(import.meta.url);
let htmlparser = null;
/** htmlparser2, loaded on first use so the rest of the CMS starts without it. */
function parser() {
    htmlparser ||= require('htmlparser2');
    return htmlparser;
}

/** HTML-escape a value for text and attribute positions. */
export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const TOKEN_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
const IF_RE = /\{\{#if\s+([A-Za-z][A-Za-z0-9_]*)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g;

function truthy(value) {
    return value !== undefined && value !== null && String(value).trim() !== '' && value !== false && value !== 0;
}

/** Merge `values` into `source`. `escape: false` is for subject and text. */
export function renderMerge(source, values = {}, { htmlFields = HTML_FIELDS, escape = true } = {}) {
    const vals = values && typeof values === 'object' ? values : {};
    const withConditions = String(source ?? '').replace(IF_RE, (_all, name, inner) => (truthy(vals[name]) ? inner : ''));
    return withConditions.replace(TOKEN_RE, (all, name) => {
        if (Object.prototype.hasOwnProperty.call(vals, name) && vals[name] !== undefined && vals[name] !== null)
            return htmlFields.includes(name) || !escape ? String(vals[name]) : escapeHtml(vals[name]);
        // The hub's own names stay for the hub to fill.
        if (HUB_FIELDS.includes(name))
            return all;
        return '';
    });
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

function decode(text) {
    return String(text).replace(/&(?:amp|lt|gt|quot|nbsp|#39);|&#(\d+);/g, (m, code) => (code ? String.fromCharCode(Number(code)) : ENTITIES[m] ?? m));
}

/** Plain text from HTML: block ends become line breaks, a link keeps its address in brackets. */
export function htmlToText(html) {
    let s = String(html ?? '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<head[\s\S]*?<\/head>/gi, '')
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]*data-preheader[^>]*>[\s\S]*?<\/span>/gi, '')
        .replace(/<a\b[^>]*?href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
            const label = inner.replace(/<[^>]*>/g, '').trim();
            return !label || label === href ? href : `${label} (${href})`;
        })
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|h[1-6]|tr|div|li|table)>/gi, '\n')
        .replace(/<[^>]+>/g, '');
    s = decode(s).replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return s;
}

const SKIP_REWRITE = /^(mailto:|tel:|#|\{\{)/i;

/** Point absolute http(s) links at `rewrite(url)`; placeholders, mailto and the hub's links are left. */
export function rewriteLinks(html, rewrite) {
    if (typeof rewrite !== 'function')
        return String(html ?? '');
    return String(html ?? '').replace(/(<a\b[^>]*?href\s*=\s*")([^"]*)(")/gi, (all, pre, href, post) => {
        const url = decode(href).trim();
        if (!/^https?:\/\//i.test(url) || SKIP_REWRITE.test(url))
            return all;
        const next = rewrite(url);
        return next ? `${pre}${escapeHtml(next)}${post}` : all;
    });
}

function styleValue(style, name) {
    const m = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(style || '');
    return m ? m[1].trim() : '';
}

function parseTags(html) {
    const tags = [];
    let textLength = 0;
    const p = new (parser().Parser)({
        onopentag(name, attribs) {
            tags.push({ name, attribs });
        },
        ontext(text) {
            textLength += text.trim().length;
        },
    }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
    p.write(String(html ?? ''));
    p.end();
    return { tags, textLength };
}

function isAbsolute(url) {
    const v = String(url ?? '').trim();
    return /^https?:\/\/[^\s]+$/i.test(v) || /^\{\{\s*[A-Za-z][A-Za-z0-9_]*\s*\}\}/.test(v) || /^mailto:/i.test(v) || /^tel:/i.test(v);
}

/** The visible text of the source with entities decoded, so "&amp;" and "&#38;" both read as "&". */
function decodedText(html) {
    let out = '';
    const p = new (parser().Parser)({ ontext(text) { out += text; } }, { decodeEntities: true });
    p.write(String(html ?? ''));
    p.end();
    return out.replace(/\s+/g, ' ');
}

/**
 * True when the source names the seller: legal name, org number or personal name, and address. Each
 * may be a merge field, the identity value, or (for the address) the design's addressOverride, as
 * literal text in any entity form.
 */
function senderBlockPresent(source, identity, design = null) {
    const text = decodedText(source);
    const literal = (value) => {
        const v = value ? String(value).replace(/\s+/g, ' ').trim() : '';
        return Boolean(v && (source.includes(v) || source.includes(escapeHtml(v)) || text.includes(v)));
    };
    const merge = (field) => new RegExp(`\\{\\{\\s*${field}\\s*\\}\\}`).test(source);
    const has = (field, ...values) => merge(field) || values.some(literal);
    return has('senderLegalName', identity.legalName)
        && (has('senderOrgNumber', identity.orgNumber) || has('senderPersonalName', identity.personalName))
        && has('senderAddress', identity.address, design?.addressOverride);
}

function identityComplete(identity) {
    const i = identity && typeof identity === 'object' ? identity : {};
    // Like the hub relay: a legal name, an org number or a personal name, an address and an email.
    return Boolean(String(i.legalName || '').trim() && (String(i.orgNumber || '').trim() || String(i.personalName || '').trim()) && String(i.address || '').trim() && String(i.email || '').trim());
}

/**
 * The quality gate. `kind` decides whether the mail is marketing (unsubscribe link and a complete
 * sender identity are required). `imageHosts` (the hub's allowed list, when the hub gave one) limits
 * image hosts. `hubFooter: true` means the hub injects the footer, so the unsubscribe link and the
 * sender block need not be in this HTML. The text-length floor then uses `floorText`, the text of the
 * render before those footer pieces were removed. Returns { ok, errors: [{code, message}], warnings: [] }.
 */
export function checkEmail(html, { kind = 'campaign', identity = null, subject = null, text = null, imageHosts = null, hubFooter = false, design = null, floorText } = {}) {
    const errors = [];
    const warnings = [];
    const add = (code, message) => errors.push({ code, message });
    const source = String(html ?? '');
    const bytes = Buffer.byteLength(source, 'utf8');
    if (bytes >= MAX_HTML_BYTES)
        add('too_large', `The email is ${Math.round(bytes / 1024)} KB; it must stay under 100 KB or Gmail clips it.`);
    const { tags } = parseTags(source);
    const hosts = Array.isArray(imageHosts) && imageHosts.length ? imageHosts.map((h) => String(h).toLowerCase()) : null;
    for (const tag of tags) {
        if (tag.name === 'img') {
            const src = String(tag.attribs.src || '').trim();
            if (!/^https:\/\/[^\s]+$/i.test(src) && !/^\{\{/.test(src))
                add('image_not_absolute', `Image address must be an absolute https address: ${src.slice(0, 80)}`);
            else if (hosts && /^https:/i.test(src)) {
                let host = '';
                try {
                    host = new URL(src).hostname.toLowerCase();
                }
                catch { /* not a URL */ }
                if (!hosts.some((h) => host === h || host.endsWith(`.${h}`)))
                    add('image_host_not_allowed', `Image host is not allowed: ${host}`);
            }
            if (!String(tag.attribs.alt ?? '').trim())
                add('image_alt_missing', `Image without alt text: ${src.slice(0, 80)}`);
        }
        if (tag.name === 'a') {
            const href = String(tag.attribs.href || '').trim();
            if (!isAbsolute(href))
                add('link_not_absolute', `Link must be an absolute address: ${href.slice(0, 80) || '(empty)'}`);
            const style = tag.attribs.style || '';
            const bg = normalizeHex(styleValue(style, 'background-color'));
            const fg = normalizeHex(styleValue(style, 'color'));
            if (bg && fg && contrastRatio(bg, fg) < 4.5)
                add('button_contrast', `Button text ${fg} on ${bg} has contrast ${contrastRatio(bg, fg).toFixed(1)}; it must be at least 4.5.`);
        }
    }
    if (isMarketingKind(kind)) {
        if (!hubFooter && !/\{\{\s*unsubscribeUrl\s*\}\}/.test(source) && !tags.some((t) => t.name === 'a' && /unsubscribe/i.test(String(t.attribs.href || ''))))
            add('unsubscribe_missing', 'Marketing email needs the unsubscribe link ({{unsubscribeUrl}}).');
        if (!identityComplete(identity))
            add('sender_identity_missing', 'Missing sender information (legal name, org number or personal name, address and email).');
        else if (!hubFooter && !senderBlockPresent(source, identity, design))
            add('sender_block_missing', 'Marketing email must name the seller (legal name, organisation number and address) in its footer.');
    }
    if (subject !== null) {
        const len = String(subject).trim().length;
        if (len < 1 || len > 150)
            add('subject_length', 'The subject must be 1 to 150 characters.');
    }
    // A relayed mail is measured before the footer pieces are removed. Without that text the floor still waits.
    const measured = hubFooter ? floorText : text;
    if (measured !== undefined && measured !== null && String(measured).trim().length < MIN_TEXT_CHARS)
        add('text_too_short', `The text version must have at least ${MIN_TEXT_CHARS} characters.`);
    return { ok: errors.length === 0, errors, warnings };
}

/** Sentences already stored on templates from before the footer markers. Matched only inside the footer cell. */
const STORED_FOOTER_TAILS = Object.freeze([
    'Du får denne e-posten fordi du har gitt {{shopName}} din e-postadresse.',
    'You receive this email because you gave {{shopName}} your email address.',
]);

function keepOwnSender(kind) {
    return kind === 'test' || kind === 'double-opt-in';
}

function isTagOpen(lower, index, name) {
    if (!lower.startsWith(`<${name}`, index))
        return false;
    const next = lower.charAt(index + name.length + 1);
    return next === '>' || next === ' ' || next === '\n' || next === '\r' || next === '\t' || next === '/';
}

/** Drop every `<!--name-->...<!--/name-->` region. One forward scan. */
function stripMarkedRegion(html, name) {
    const open = `<!--${name}-->`;
    const close = `<!--/${name}-->`;
    const parts = [];
    let i = 0;
    while (i < html.length) {
        const start = html.indexOf(open, i);
        if (start < 0) {
            parts.push(html.slice(i));
            break;
        }
        parts.push(html.slice(i, start));
        const end = html.indexOf(close, start + open.length);
        if (end < 0) {
            parts.push(html.slice(start));
            break;
        }
        i = end + close.length;
    }
    return parts.join('');
}

function hasMergeToken(html, name) {
    let i = 0;
    while (i < html.length) {
        const start = html.indexOf('{{', i);
        if (start < 0)
            return false;
        const end = html.indexOf('}}', start + 2);
        if (end < 0)
            return false;
        if (html.slice(start + 2, end).trim() === name)
            return true;
        i = end + 2;
    }
    return false;
}

function dropSentences(html, sentences) {
    let out = html;
    for (const sentence of sentences) {
        if (!out.includes(sentence))
            continue;
        const parts = [];
        let i = 0;
        while (i < out.length) {
            const at = out.indexOf(sentence, i);
            if (at < 0) {
                parts.push(out.slice(i));
                break;
            }
            parts.push(out.slice(i, at));
            i = at + sentence.length;
        }
        out = parts.join('');
    }
    return out;
}

/** The last `<td>...</td>`. Its content is the footer cell of the generated wrap. */
function lastTableCell(html) {
    const lower = html.toLowerCase();
    let from = lower.length;
    while (from > 0) {
        const open = lower.lastIndexOf('<td', from - 1);
        if (open < 0)
            return null;
        if (!isTagOpen(lower, open, 'td')) {
            from = open;
            continue;
        }
        const gt = html.indexOf('>', open);
        if (gt < 0)
            return null;
        const close = lower.indexOf('</td>', gt);
        if (close < 0)
            return null;
        return { start: gt + 1, end: close };
    }
    return null;
}

function yearKeep(inner) {
    let i = 0;
    while (i < inner.length) {
        const start = inner.indexOf('{{', i);
        if (start < 0)
            return '';
        const end = inner.indexOf('}}', start + 2);
        if (end < 0)
            return '';
        if (inner.slice(start + 2, end).trim() === 'year') {
            let from = start;
            let j = start - 1;
            while (j >= 0 && (inner[j] === ' ' || inner[j] === '\t'))
                j -= 1;
            if (j >= 0 && inner[j] === '©')
                from = j;
            return inner.slice(from, end + 2);
        }
        i = end + 2;
    }
    return '';
}

function isSenderParagraph(paragraph) {
    if (!hasMergeToken(paragraph, 'senderLegalName'))
        return false;
    const gt = paragraph.indexOf('>');
    if (gt < 0)
        return false;
    let i = gt + 1;
    while (paragraph[i] === ' ' || paragraph[i] === '\t' || paragraph[i] === '\n' || paragraph[i] === '\r')
        i += 1;
    const text = paragraph.slice(i);
    return text.startsWith('Avsender:') || text.startsWith('Sender:');
}

/** Merge names that are the unsubscribe link in a stored footer. */
const UNSUBSCRIBE_FIELDS = new Set(['unsubscribeUrl', 'waitlistUnsubscribeUrl']);

/** A footer paragraph that holds an unsubscribe field and {{preferencesUrl}}. */
function isLinksParagraph(paragraph) {
    if (!hasMergeToken(paragraph, 'preferencesUrl'))
        return false;
    let i = 0;
    while (i < paragraph.length) {
        const start = paragraph.indexOf('{{', i);
        if (start < 0)
            return false;
        const end = paragraph.indexOf('}}', start + 2);
        if (end < 0)
            return false;
        if (UNSUBSCRIBE_FIELDS.has(paragraph.slice(start + 2, end).trim()))
            return true;
        i = end + 2;
    }
    return false;
}

function stripLinksParagraph(paragraph) {
    const gt = paragraph.indexOf('>');
    const close = paragraph.toLowerCase().lastIndexOf('</p>');
    if (gt < 0 || close < 0)
        return paragraph;
    const year = yearKeep(paragraph.slice(gt + 1, close));
    if (!year)
        return '';
    return paragraph.slice(0, gt + 1) + year + paragraph.slice(close);
}

function mapParagraphs(html, fn) {
    const lower = html.toLowerCase();
    const parts = [];
    let i = 0;
    while (i < html.length) {
        const open = lower.indexOf('<p', i);
        if (open < 0) {
            parts.push(html.slice(i));
            break;
        }
        if (!isTagOpen(lower, open, 'p')) {
            parts.push(html.slice(i, open + 2));
            i = open + 2;
            continue;
        }
        const gt = html.indexOf('>', open);
        const close = gt < 0 ? -1 : lower.indexOf('</p>', gt);
        if (gt < 0 || close < 0) {
            parts.push(html.slice(i));
            break;
        }
        parts.push(html.slice(i, open));
        parts.push(fn(html.slice(open, close + 4)));
        i = close + 4;
    }
    return parts.join('');
}

/** Stored templates have no markers. Only the last table cell is the footer; the body is left alone. */
function stripUnmarkedFooter(html, kind) {
    const cell = lastTableCell(html);
    if (!cell)
        return html;
    let inner = dropSentences(html.slice(cell.start, cell.end), STORED_FOOTER_TAILS);
    const keepSender = keepOwnSender(kind);
    inner = mapParagraphs(inner, (paragraph) => {
        if (!keepSender && isSenderParagraph(paragraph))
            return '';
        if (isLinksParagraph(paragraph))
            return stripLinksParagraph(paragraph);
        return paragraph;
    });
    return html.slice(0, cell.start) + inner + html.slice(cell.end);
}

/**
 * Remove the CMS footer pieces the hub replaces on a relayed mail.
 * Footer text and the year stay. The sender block stays for `test` and `double-opt-in`
 * (the hub adds no sender lines for those). One forward pass, no nested matching.
 */
export function relayFooterStrip(html, { kind = '' } = {}) {
    let out = String(html ?? '');
    out = stripMarkedRegion(out, 'cms:footer-tail');
    out = stripMarkedRegion(out, 'cms:footer-links');
    if (!keepOwnSender(kind))
        out = stripMarkedRegion(out, 'cms:footer-sender');
    return stripUnmarkedFooter(out, kind);
}

/** The values every mail has: the sender block, the year and the shop. */
export function baseValues({ identity = null, design = null, shopName = '', shopUrl = '', now = Date.now() } = {}) {
    const i = identity || {};
    return {
        shopName,
        shopUrl,
        year: String(new Date(now).getUTCFullYear()),
        footerText: design?.footerText || '',
        senderLegalName: i.legalName || '',
        senderOrgNumber: i.orgNumber || '',
        senderPersonalName: i.personalName || '',
        senderAddress: design?.addressOverride || i.address || '',
        senderEmail: i.email || '',
    };
}

/**
 * Render a template ({ subject, preheader, html }) for a recipient.
 * options: values (merge values), identity, design, kind, linkRewriter, imageHosts, hubFooter, now.
 */
export function renderEmail(template, { values = {}, identity = null, design = null, kind = '', linkRewriter = null, imageHosts = null, hubFooter = false, now = Date.now() } = {}) {
    const merged = { ...baseValues({ identity, design, shopName: values.shopName || '', shopUrl: values.shopUrl || '', now }), ...values };
    const subject = renderMerge(template.subject || '', merged, { escape: false }).replace(/\s+/g, ' ').trim();
    merged.subject = subject;
    merged.preheader = renderMerge(template.preheader || '', merged, { escape: false });
    const mailKind = kind || template.kind || 'campaign';
    const raw = template.html || '';
    const source = hubFooter ? relayFooterStrip(raw, { kind: mailKind }) : raw;
    let html = renderMerge(source, merged);
    html = rewriteLinks(html, linkRewriter);
    const text = htmlToText(html);
    // The floor counts the mail before the hub's footer replaces the CMS pieces.
    const floorText = hubFooter ? htmlToText(rewriteLinks(renderMerge(raw, merged), linkRewriter)) : undefined;
    const check = checkEmail(html, { kind: mailKind, identity, design, subject, text, imageHosts, hubFooter, floorText });
    return { subject, html, text, check };
}
