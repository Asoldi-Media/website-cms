/**
 * The email template engine: merge, wrapper values, text version and the quality gate.
 *
 *  - renderMerge(source, values, { htmlFields }) fills {{name}} (HTML-escaped) and the one
 *    conditional {{#if name}}...{{/if}}. Only the blocks the CMS builds itself (cartLines,
 *    reviewButtons) are inserted as HTML. {{unsubscribeUrl}} and {{preferencesUrl}} stay as they
 *    are unless a value is given: the hub fills them. Unknown names become empty.
 *  - htmlToText(html) makes the plain text part.
 *  - rewriteLinks(html, rewrite) points absolute links at a tracking route when a rewriter is given.
 *  - renderEmail(template, { values, identity, kind, ... }) -> { subject, html, text, check }.
 *  - checkEmail(html, { kind, identity, design, subject, text, imageHosts, hubFooter }) -> { ok, errors, warnings }.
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
 * sender block need not be in the HTML. Returns { ok, errors: [{code, message}], warnings: [] }.
 */
export function checkEmail(html, { kind = 'campaign', identity = null, subject = null, text = null, imageHosts = null, hubFooter = false, design = null } = {}) {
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
    if (text !== null && String(text).trim().length < MIN_TEXT_CHARS)
        add('text_too_short', `The text version must have at least ${MIN_TEXT_CHARS} characters.`);
    return { ok: errors.length === 0, errors, warnings };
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
    let html = renderMerge(template.html || '', merged);
    html = rewriteLinks(html, linkRewriter);
    const text = htmlToText(html);
    const mailKind = kind || template.kind || 'campaign';
    const check = checkEmail(html, { kind: mailKind, identity, design, subject, text, imageHosts, hubFooter });
    return { subject, html, text, check };
}
