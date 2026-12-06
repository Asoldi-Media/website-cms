/**
 * The one HTML sanitizer of the CMS. Everything a person typed that reaches a page as markup (post blocks, product
 * descriptions, later content types) goes through it, and everything that is only text or a reflected request value
 * goes through `esc()`.
 *
 * It is an allow-list built on sanitize-html: a tag, attribute or URL scheme that is not named here is dropped, never
 * repaired. `createSanitizer(profile)` makes a sanitizer from a profile, so another content type can ask for a
 * narrower or (with review) a wider list without a second implementation.
 */
import sanitizeHtml from 'sanitize-html';

/** Schemes a link or image may use. Relative URLs are allowed; protocol-relative and `data:` are not. */
export const SAFE_SCHEMES = Object.freeze(['http', 'https', 'mailto', 'tel']);

export const NON_TEXT_TAGS = ['script', 'style', 'textarea', 'option', 'noscript', 'svg', 'math', 'template', 'iframe', 'object', 'embed', 'title'];

/** `rel` tokens an anchor may keep. Anything else is dropped, never rewritten into a token. */
export const ANCHOR_REL_TOKENS = Object.freeze(['noopener', 'noreferrer', 'nofollow', 'sponsored', 'ugc']);

/**
 * The safe `rel` tokens in `value`, in a stable order, or ''.
 * A token that is not on the list is ignored.
 * @param {unknown} value
 * @returns {string}
 */
export function anchorRel(value) {
  const allow = new Set(ANCHOR_REL_TOKENS);
  const tokens = [];
  for (const part of String(value ?? '').toLowerCase().split(/\s+/)) {
    if (allow.has(part) && !tokens.includes(part)) tokens.push(part);
  }
  return tokens.join(' ');
}

/** Block and inline markup of a post body or product description (decision: allow-list, h2 to h4 only). */
export const RICH_PROFILE = Object.freeze({
  tags: Object.freeze(['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'a', 'strong', 'em', 'b', 'i', 'blockquote', 'img', 'figure', 'figcaption', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td']),
  attributes: Object.freeze({ a: Object.freeze(['href']), img: Object.freeze(['src', 'alt']) }),
  /** Tags that are not in the list but are turned into one that is, so a heading stays a heading. */
  rename: Object.freeze({ h1: 'h2', h5: 'h4', h6: 'h4', div: 'p', section: 'p', article: 'p', b: 'strong', i: 'em' }),
});

/** Short fields (a caption, a list line): inline markup and links only. */
export const INLINE_PROFILE = Object.freeze({
  tags: Object.freeze(['a', 'strong', 'em', 'b', 'i', 'br']),
  attributes: Object.freeze({ a: Object.freeze(['href']) }),
  rename: Object.freeze({}),
});

/** No markup at all. */
export const TEXT_PROFILE = Object.freeze({ tags: Object.freeze([]), attributes: Object.freeze({}), rename: Object.freeze({}) });

/**
 * Pulled posts only. The same tags as rich text, so a client edit keeps `br`, `h4`, tables and `b`/`i`,
 * plus `rel` on links. Ordinary posts stay on `RICH_PROFILE`, which does not keep `rel`.
 */
export const PULL_PROFILE = Object.freeze({
  tags: RICH_PROFILE.tags,
  attributes: Object.freeze({
    a: Object.freeze(['href', 'rel']),
    img: RICH_PROFILE.attributes.img,
  }),
  rename: RICH_PROFILE.rename,
});

/** Control characters and the whitespace browsers ignore inside a URL scheme. */
// eslint-disable-next-line no-control-regex
const URL_NOISE = new RegExp('[\u0000-\u0020\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u2060\ufeff]', 'g');

/**
 * A URL that is safe to put in `href` or `src`, or ''. Relative paths and `allow`ed schemes pass; `javascript:`,
 * `data:`, `vbscript:`, protocol-relative (`//host`) and backslash forms do not. The value is returned as given (trimmed),
 * so the caller still escapes it for the attribute.
 * @param {unknown} value
 * @param {{schemes?: readonly string[], relative?: boolean}} [options]
 */
export function safeUrl(value, { schemes = SAFE_SCHEMES, relative = true } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 2048) return '';
  // Entities and percent-escapes may hide a scheme; test the decoded form too.
  const decoded = decodeLoose(raw).replace(URL_NOISE, '').toLowerCase();
  if (/[<>"'`]/.test(decoded) && /^[a-z][a-z0-9+.-]*:/.test(decoded)) return '';
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(decoded);
  if (scheme) return schemes.includes(scheme[1]) ? raw : '';
  if (decoded.startsWith('//') || decoded.includes('\\')) return '';
  if (/^[a-z][a-z0-9+.-]*&colon;/i.test(raw)) return '';
  return relative ? raw : '';
}

function decodeLoose(text) {
  let out = String(text);
  for (let i = 0; i < 3; i += 1) {
    const next = out
      .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => safeFromCode(parseInt(hex, 16)))
      .replace(/&#(\d+);?/g, (_m, dec) => safeFromCode(parseInt(dec, 10)))
      .replace(/&colon;/gi, ':')
      .replace(/&tab;/gi, '\t')
      .replace(/&newline;/gi, '\n')
      .replace(/&amp;/gi, '&');
    let percent = next;
    try {
      percent = decodeURIComponent(next);
    } catch {
      /* keep */
    }
    if (percent === out) break;
    out = percent;
  }
  return out;
}

function safeFromCode(code) {
  return Number.isFinite(code) && code >= 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
}

/**
 * Sanitizer for a profile. The returned function takes any string and returns markup that holds only the profile's
 * tags and attributes, with URLs checked by `safeUrl`.
 * @param {{tags: readonly string[], attributes: Record<string, readonly string[]>, rename?: Record<string,string>}} profile
 */
export function createSanitizer(profile) {
  const tags = [...profile.tags];
  const rename = { ...(profile.rename || {}) };
  const transformTags = {};
  for (const [from, to] of Object.entries(rename)) {
    if (!tags.includes(from) && tags.includes(to)) transformTags[from] = to;
  }
  const options = {
    allowedTags: tags,
    allowedAttributes: Object.fromEntries(Object.entries(profile.attributes).map(([tag, list]) => [tag, [...list]])),
    allowedSchemes: [...SAFE_SCHEMES],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowedSchemesAppliedToAttributes: ['href', 'src'],
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nonTextTags: NON_TEXT_TAGS,
    transformTags,
    // An image with no usable source is dropped, not left empty.
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
  };
  const keepRel = (profile.attributes.a || []).includes('rel');
  return (value) => {
    const text = String(value ?? '');
    if (!text) return '';
    const cleaned = quoteSafeText(sanitizeHtml(text, options));
    const checked = tags.includes('a') || tags.includes('img') ? recheckUrls(cleaned) : cleaned;
    return keepRel ? filterAnchorRel(checked) : checked;
  };
}

/**
 * Keep only safe `rel` tokens on anchors. A tag with no `rel` is returned unchanged, so a page that
 * never set one stays byte for byte the same.
 * @param {string} html
 */
function filterAnchorRel(html) {
  return String(html).replace(/<a\b[^>]*>/gi, (tag) => {
    const match = /\srel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (!match) return tag;
    const rel = anchorRel(match[1] ?? match[2] ?? '');
    const without = tag.replace(/\srel\s*=\s*(?:"[^"]*"|'[^']*')/i, '');
    if (!rel) return without;
    return without.replace(/<a\b/i, `<a rel="${rel}"`);
  });
}

/** Quotes in text become entities, so the result also cannot break out of an attribute it is pasted into. */
function quoteSafeText(html) {
  return html
    .split(/(<[^<>]*>)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/"/g, '&quot;').replace(/'/g, '&#39;')))
    .join('');
}

/** Second look at the URLs the first pass kept (it checks schemes; this also drops `//host` and backslash forms). */
function recheckUrls(html) {
  return html.replace(/\s(href|src)="([^"]*)"/g, (match, name, value) => {
    const url = safeUrl(decodeLoose(value), name === 'src' ? { schemes: ['http', 'https'] } : {});
    return url ? match : '';
  });
}

export const sanitizeRich = createSanitizer(RICH_PROFILE);
export const sanitizeInline = createSanitizer(INLINE_PROFILE);
export const sanitizePulled = createSanitizer(PULL_PROFILE);

/** Text with every tag dropped and the result escaped for use as text or in an attribute. */
export function sanitizeText(value) {
  return sanitizeHtml(String(value ?? ''), { allowedTags: [], allowedAttributes: {}, nonTextTags: NON_TEXT_TAGS })
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Plain text of some HTML: tags dropped (and the content of script, style and the like), entities decoded, spaces collapsed. */
export function htmlToText(value) {
  const stripped = sanitizeHtml(String(value ?? ''), { allowedTags: [], allowedAttributes: {}, nonTextTags: NON_TEXT_TAGS });
  return stripped
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escape for text and for attribute values (quoted either way). */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}

/**
 * A request value (query parameter, path piece) prepared to be shown in a notice: control characters removed, length
 * limited, escaped. Never put a request value into a page without this or `esc()`.
 */
export function reflect(value, { max = 120 } = {}) {
  // eslint-disable-next-line no-control-regex
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return esc(clean.length > max ? `${clean.slice(0, max - 1)}…` : clean);
}

/**
 * A stored rich-text value as safe markup. Text that holds tags is sanitized; plain text becomes escaped paragraphs
 * (a blank line starts a new one, a single line break becomes a `<br>`).
 * @param {unknown} value
 * @param {(html: string) => string} [sanitizer]
 */
export function richText(value, sanitizer = sanitizeRich) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (/<\/?[a-zA-Z!]/.test(text)) return sanitizer(text);
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p>${esc(part).replace(/\r?\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * Heading text for a page. Stored headings are already escaped (`sanitizeText`), so a second escape would show
 * `&amp;amp;`. Raw `<` still gets escaped, so a heading that skipped storage cannot become a tag.
 * @param {unknown} value
 * @returns {string}
 */
function headingText(value) {
  const raw = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!raw || !/[<>]/.test(raw)) return raw;
  return esc(raw);
}

/**
 * Post body blocks as safe markup. Text and html blocks go through the sanitizer, image blocks keep only an http(s) or
 * relative `url` and an escaped `alt`; any other block type is dropped.
 * @param {unknown} blocks
 * @param {(html: string) => string} [sanitizer]
 */
export function renderBlocks(blocks, sanitizer = sanitizeRich) {
  const out = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'image') {
      const url = safeUrl(block.url, { schemes: ['http', 'https'] });
      if (url) out.push(`<figure><img src="${esc(url)}" alt="${esc(String(block.alt ?? '').replace(/\s+/g, ' ').trim())}"></figure>`);
      continue;
    }
    if (block.type === 'heading') {
      const level = Number(block.level) === 3 ? 3 : 2;
      const text = headingText(block.text);
      if (text) out.push(`<h${level}>${text}</h${level}>`);
      continue;
    }
    const html = sanitizer(String(block.html ?? block.text ?? ''));
    if (html) out.push(html);
  }
  return out.join('\n');
}

/**
 * A same-site path from a request value (`?next=`), or `fallback`. Only a path that starts with a single "/" passes: no
 * scheme, no "//host", no backslash, no control characters.
 * @param {unknown} value
 * @param {string} [fallback]
 */
export function safeLocalPath(value, fallback = '/') {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 2048 || !raw.startsWith('/') || raw.startsWith('//')) return fallback;
  const decoded = decodeLoose(raw);
  // eslint-disable-next-line no-control-regex
  if (decoded.startsWith('//') || decoded.includes(String.fromCharCode(92)) ||/[\x00-\x1f\x7f]/.test(decoded) || /^\/[a-z][a-z0-9+.-]*:/i.test(decoded)) return fallback;
  return raw;
}
