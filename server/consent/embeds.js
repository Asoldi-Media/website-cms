/**
 * Click-to-load third-party embeds.
 *
 * rewriteEmbeds() turns every cross-origin iframe (found by its origin, never by template markup) into a
 * placeholder <div data-cms-embed> that makes no request. The consent-embeds runtime puts the iframe back
 * after a click, or at once for a host the visitor chose to remember. Payment frames and same-origin
 * frames are left alone.
 */
import { PAYMENT_HOST, hostOfUrl, isOwnHost } from './hosts.js';
import { attr, escapeAttr, frameAddress, maskInert, openTags, parseAttrs } from './html-scan.js';

export const EMBED_RUNTIME_PATH = '/api/cms/consent-embeds.js';
export const EMBED_RUNTIME_TAG = `<script src="${EMBED_RUNTIME_PATH}?v=1" defer></script>`;
/** Attributes copied from the iframe to the frame that replaces the placeholder. */
export const EMBED_ATTRS = Object.freeze(['title', 'width', 'height', 'allow', 'allowfullscreen', 'referrerpolicy', 'sandbox', 'loading', 'name', 'frameborder', 'scrolling', 'class', 'style', 'id', 'aria-label', 'tabindex']);

const PROVIDERS = [
    [/(^|\.)youtube(-nocookie)?\.com$|^youtu\.be$/i, () => 'YouTube'],
    [/(^|\.)vimeo\.com$/i, () => 'Vimeo'],
    [/(^|\.)google\.[a-z.]+$/i, (_host, path) => (/^\/maps/i.test(path) ? 'Google Maps' : 'Google')],
    [/(^|\.)openstreetmap\.org$/i, () => 'OpenStreetMap'],
    [/(^|\.)spotify\.com$/i, () => 'Spotify'],
    [/(^|\.)facebook\.com$/i, () => 'Facebook'],
    [/(^|\.)instagram\.com$/i, () => 'Instagram'],
];

function providerName(host, src) {
    let path = '';
    try {
        path = new URL(src.startsWith('//') ? `https:${src}` : src).pathname;
    }
    catch { /* keep empty */ }
    for (const [re, name] of PROVIDERS)
        if (re.test(host))
            return name(host, path);
    return host;
}

const TEXT = {
    nb: { show: (host) => `Vis innhold fra ${host}`, remember: (host) => `Husk valget for ${host}`, cookies: 'Om informasjonskapsler', note: (name) => `${name} setter informasjonskapsler når innholdet vises.` },
    en: { show: (host) => `Show content from ${host}`, remember: (host) => `Remember my choice for ${host}`, cookies: 'About cookies', note: (name) => `${name} sets cookies when the content is shown.` },
};

function pageLanguage(html) {
    const m = /<html\b[^>]*\blang\s*=\s*["']?([a-zA-Z]{2})/i.exec(String(html).slice(0, 4000));
    return m && m[1].toLowerCase() === 'en' ? 'en' : 'nb';
}

/** Pixel size of a width/height attribute, or 0. */
function pixels(value) {
    const v = String(value || '').trim();
    return /^\d{1,4}(px)?$/.test(v) ? parseInt(v, 10) : 0;
}

function size(value) {
    const v = String(value || '').trim();
    if (/^\d{1,4}$/.test(v))
        return `${v}px`;
    if (/^\d{1,3}(\.\d+)?%$/.test(v))
        return v;
    return '';
}

/** The route of a legal page that names cookies or privacy, or ''. */
export function cookiesPageRoute(seed) {
    const pages = Array.isArray(seed?.pages) ? seed.pages : [];
    for (const page of pages) {
        if (page && page.kind === 'legal' && typeof page.route === 'string' && /cookie|informasjonskaps|personvern|privacy/i.test(page.route))
            return page.route;
    }
    return '';
}

function placeholder({ attrs, src, host, lang, cookiesUrl }) {
    const t = TEXT[lang];
    const name = providerName(host, src);
    const copied = {};
    for (const [key, value] of attrs)
        if (EMBED_ATTRS.includes(key) && !(key in copied))
            copied[key] = value;
    const w = size(copied.width);
    const h = size(copied.height);
    // Sized by aspect ratio, not a fixed height, so a template box that sets the frame's height (a padding
    // ratio wrapper with an absolute child) wins and the placeholder never overflows it at phone width.
    const pw = pixels(copied.width);
    const ph = pixels(copied.height);
    const ratio = pw && ph ? `${pw}/${ph}` : '16/9';
    const own = [
        'box-sizing:border-box', 'display:flex', 'flex-direction:column', 'align-items:flex-start', 'justify-content:center', 'gap:6px',
        'width:' + (w || '100%'), 'max-width:100%', `aspect-ratio:${ratio}`, 'overflow:auto', 'padding:12px', 'border:1px solid #c9ced6', 'background:#f4f5f7', 'color:#1d2433', 'font:14px/1.4 system-ui,sans-serif',
    ].join(';');
    const cls = copied.class ? ` class="${escapeAttr(copied.class)}"` : '';
    const link = cookiesUrl ? `<a href="${escapeAttr(cookiesUrl)}" style="color:#1d2433">${t.cookies}</a>` : '';
    return `<span data-cms-embed data-cms-embed-host="${escapeAttr(host)}" data-src="${escapeAttr(src)}" data-cms-embed-attrs="${escapeAttr(JSON.stringify(copied))}"${cls} style="${escapeAttr(own)}">`
        + `<strong>${escapeAttr(name)}</strong>`
        + `<span>${escapeAttr(t.note(name))}</span>`
        + `<button type="button" data-cms-embed-load style="font:inherit;padding:8px 14px;cursor:pointer;background:#1d2433;color:#fff;border:0;border-radius:4px">${escapeAttr(t.show(host))}</button>`
        + `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-cms-embed-remember> ${escapeAttr(t.remember(host))}</label>`
        + link
        + '</span>';
}

/**
 * Replace cross-origin iframes with placeholders. Returns { html, count, hosts }. A page without such a
 * frame comes back byte for byte.
 */
export function rewriteEmbeds(html = '', { siteHost = '', cookiesUrl = '' } = {}) {
    const source = String(html || '');
    if (!/<iframe\b/i.test(source))
        return { html: source, count: 0, hosts: [] };
    const masked = maskInert(source);
    const lang = pageLanguage(source);
    const hits = [];
    for (const open of openTags(masked, 'iframe')) {
        const closeRe = /<\/iframe\s*>/gi;
        closeRe.lastIndex = open.end;
        const close = closeRe.exec(masked);
        const end = close ? close.index + close[0].length : open.end;
        const attrs = parseAttrs(source.slice(open.index, open.end));
        const src = frameAddress(attrs);
        const host = hostOfUrl(src);
        if (!host || isOwnHost(host, siteHost) || PAYMENT_HOST.test(host))
            continue;
        if (attr(attrs, 'srcdoc') !== undefined)
            continue;
        hits.push({ index: open.index, end, replacement: placeholder({ attrs, src, host, lang, cookiesUrl }), host });
    }
    if (!hits.length)
        return { html: source, count: 0, hosts: [] };
    let out = '';
    let at = 0;
    for (const hit of hits) {
        if (hit.index < at)
            continue;
        out += source.slice(at, hit.index) + hit.replacement;
        at = hit.end;
    }
    out += source.slice(at);
    return { html: out, count: hits.length, hosts: [...new Set(hits.map((h) => h.host))] };
}

/** Browser script that swaps the iframe back in. */
export function embedRuntimeScript() {
    return `(function(){
if (window.__cmsEmbeds) return; window.__cmsEmbeds = true;
var OK = ${JSON.stringify(EMBED_ATTRS)};
function remembered(){
  try {
    var m = document.cookie.match(/(?:^|; )cms_consent=([^;]*)/);
    if (!m) return [];
    var d = JSON.parse(decodeURIComponent(m[1]));
    return Array.isArray(d.embeds) ? d.embeds : [];
  } catch (e) { return []; }
}
function load(box){
  var src = box.getAttribute('data-src') || '';
  if (!/^(https?:)?\\/\\//i.test(src)) return;
  var f = document.createElement('iframe');
  var a = {};
  try { a = JSON.parse(box.getAttribute('data-cms-embed-attrs') || '{}'); } catch (e) {}
  Object.keys(a).forEach(function(k){ if (OK.indexOf(k) >= 0) f.setAttribute(k, a[k]); });
  f.setAttribute('src', src);
  box.parentNode.replaceChild(f, box);
}
document.addEventListener('click', function(e){
  var b = e.target && e.target.closest && e.target.closest('[data-cms-embed-load]');
  if (!b) return;
  var box = b.closest('[data-cms-embed]');
  if (!box) return;
  var cb = box.querySelector('[data-cms-embed-remember]');
  var host = box.getAttribute('data-cms-embed-host') || '';
  if (cb && cb.checked && host) {
    try { fetch('/api/cms/consent/embeds', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ host: host }), credentials:'same-origin', keepalive:true }).catch(function(){}); } catch (e) {}
  }
  load(box);
});
var known = remembered();
if (known.length) {
  var boxes = document.querySelectorAll('[data-cms-embed]');
  for (var i = 0; i < boxes.length; i++) if (known.indexOf(boxes[i].getAttribute('data-cms-embed-host')) >= 0) load(boxes[i]);
}
})();`;
}
