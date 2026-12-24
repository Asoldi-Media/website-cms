/**
 * Page shell renderer. A CMS-rendered page (a product, a cart, a blog post, a 404) is the site's own chrome around a
 * piece of content. The chrome comes from, in this order:
 *
 *   1. `public/_cms/shell.html` (or `seed.shell.file`): the page the site creator extracted and checked,
 *   2. only when `seed.shell.allowDerived`: a shell cut out of `public/index.html` (header and footer kept),
 *   3. the neutral shell (neutral-shell.js), themed from the seed.
 *
 * `renderInShell` splices the content into the shell's `data-cms-region="main"`, applies the client's published site
 * edits to the chrome, hands the head to `applyHead` and adds the theme and component styles. Every change is a splice
 * of the shell's own text (html-splice.js), so the rest of the shell is returned byte for byte.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { compileFile, compileHtml, indexHtml, sharedCompileCache, Splicer } from './html-splice.js';
import { applyPatchesToHtml } from './site-hydrator.js';
import { neutralShell } from './neutral-shell.js';
import { esc, safeUrl } from './sanitize.js';
import { cmsUiStyleTag } from './ui/cms-ui.css.js';
import { themeCss } from './theme-css.js';

/** Where the extracted shell lives inside the public folder. */
export const DEFAULT_SHELL_FILE = '_cms/shell.html';

/** What a page of each kind tells search engines unless the SEO settings say otherwise. */
export const ROBOTS_BY_KIND = Object.freeze({
  'product-page': 'index,follow',
  'product-index': 'index,follow',
  'product-category': 'index,follow',
  'blog-post': 'index,follow',
  'blog-index': 'index,follow',
  'blog-category': 'index,follow',
  partners: 'index,follow',
  cart: 'noindex,follow',
  checkout: 'noindex,follow',
  'order-confirmation': 'noindex,follow',
  account: 'noindex,follow',
  booking: 'index,follow',
  404: 'noindex',
  'thank-you': 'noindex,follow',
  search: 'noindex,follow',
  utility: 'noindex,follow',
});

/** The robots value a page of this kind gets unless the SEO settings say otherwise. */
export function defaultRobotsForKind(kind) {
  return ROBOTS_BY_KIND[String(kind || '')] || 'index,follow';
}

const isRegion = (el) => el.attribs['data-cms-region'] === 'main';
const mainRegion = (index) => index.byAttribute('data-cms-region').find(isRegion) || null;

/** True when the parsed page has the region the content goes into. */
export function hasMainRegion(index) {
  return !!mainRegion(index);
}

function sectionOf(el) {
  return String(el.attribs['data-asoldi-section'] || '').toLowerCase();
}

/**
 * A shell cut out of a template page: everything above and below the content stays, the content becomes
 * `<main data-cms-region="main"></main>`. Uses the `data-asoldi-section` marks when present, else the first
 * `header`/`[role=banner]` and the last `footer`/`[role=contentinfo]`. Returns '' when the page has no header and footer
 * that are siblings.
 * @param {string} html
 */
export function deriveShell(html) {
  const index = indexHtml(html);
  const body = index.find((el) => el.tag === 'body');
  if (!body) return '';
  const inBody = (el) => index.within(el, body) && el.i !== body.i;
  const headers = index.findAll((el) => inBody(el) && (sectionOf(el) === 'header' || el.tag === 'header' || el.attribs.role === 'banner'));
  const footers = index.findAll((el) => inBody(el) && (sectionOf(el) === 'footer' || el.tag === 'footer' || el.attribs.role === 'contentinfo'));
  const marked = (list, name) => list.find((el) => sectionOf(el) === name);
  const header = marked(headers, 'header') || headers[0] || null;
  const footer = marked(footers, 'footer') || footers[footers.length - 1] || null;
  if (!header || !footer || header.parent !== footer.parent || header.end > footer.openStart) return '';
  let top = header.end;
  // A navigation bar that sits right after the header is chrome too.
  for (const sibling of index.childrenOf(index.parentOf(header))) {
    if (sibling.openStart < top || sibling.openStart >= footer.openStart) continue;
    if (sectionOf(sibling) !== 'nav' && !(sibling.tag === 'nav' && index.slice(top, sibling.openStart).trim() === '')) continue;
    if (index.slice(top, sibling.openStart).trim() !== '') break;
    top = sibling.end;
  }
  return `${html.slice(0, top)}\n<main data-cms-region="main"></main>\n${html.slice(footer.openStart)}`;
}

function insidePublic(publicPath, rel) {
  const root = resolve(publicPath);
  const file = resolve(root, rel);
  const back = relative(root, file);
  return back && !back.startsWith('..') && !isAbsolute(back) ? file : '';
}

const warned = new Set();

function defaultWarn(message) {
  if (warned.has(message)) return;
  if (warned.size > 200) warned.clear();
  warned.add(message);
  console.warn(`[cms] ${message}`);
}

function sha1(text) {
  return createHash('sha1').update(text).digest('hex');
}

/**
 * Choose and parse the shell for a site.
 * @param {{seed?: object, publicPath?: string, warn?: (message: string) => void, cache?: import('./html-splice.js').CompileCache}} options
 * @returns {{index: import('./html-splice.js').HtmlIndex, source: 'file'|'derived'|'neutral', key: string, warnings: string[]}}
 */
export function loadShell({ seed, publicPath, warn = defaultWarn, cache = sharedCompileCache } = {}) {
  const warnings = [];
  const note = (message) => {
    warnings.push(message);
    warn(message);
  };
  if (publicPath) {
    const file = insidePublic(publicPath, seed?.shell?.file || DEFAULT_SHELL_FILE);
    if (file) {
      try {
        const index = compileFile(file, cache);
        if (hasMainRegion(index)) return { index, source: 'file', key: index.key, warnings };
        note('The shell file has no data-cms-region="main": using the neutral shell.');
      } catch (error) {
        if (error.code !== 'ENOENT') note(`The shell file could not be read (${error.code || error.message}): using the neutral shell.`);
        else if (seed?.shell?.file) note('The shell file named in the seed is missing: using the neutral shell.');
      }
    }
    if (seed?.shell?.allowDerived) {
      const home = insidePublic(publicPath, 'index.html');
      if (home) {
        try {
          // The cut is made once per (index.html, mtimeMs); a request after that reuses the parsed shell.
          const key = `derived:${home}:${statSync(home).mtimeMs}`;
          const hit = cache.get(key);
          if (hit && !hit.none) return { index: hit, source: 'derived', key, warnings };
          const derived = hit ? '' : deriveShell(readFileSync(home, 'utf8'));
          if (derived) {
            const index = indexHtml(derived);
            cache.set(key, index, index.bytes);
            return { index, source: 'derived', key, warnings };
          }
          if (!hit) cache.set(key, { none: true }, 64);
          note('A shell could not be derived from index.html (no header and footer): using the neutral shell.');
        } catch (error) {
          if (error.code === 'ENOENT') return neutralLoaded(seed, cache, warnings);
          note('A shell could not be derived from index.html: using the neutral shell.');
        }
      }
    }
  }
  return neutralLoaded(seed, cache, warnings);
}

function neutralLoaded(seed, cache, warnings) {
  const html = neutralShell(seed);
  return { index: compileHtml(html, cache), source: 'neutral', key: `neutral:${sha1(html)}`, warnings };
}

/** Site edits that may change the shell: the ones whose keys are all in `seed.shell.chromeKeys`. */
export function chromePatches(seed, patches) {
  const allowed = new Set(Array.isArray(seed?.shell?.chromeKeys) ? seed.shell.chromeKeys : []);
  if (!allowed.size || !Array.isArray(patches)) return [];
  return patches.filter((patch) => {
    if (!patch || typeof patch !== 'object') return false;
    const keys = [patch.key, patch.afterKey, patch.beforeKey].map((key) => String(key || '').trim()).filter(Boolean);
    return keys.length > 0 && keys.every((key) => allowed.has(key));
  });
}

function patchedIndex(loaded, patches, route, cache) {
  const key = `${loaded.key}|patched:${route}:${sha1(JSON.stringify(patches))}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const index = indexHtml(applyPatchesToHtml(loaded.index.html, patches, { route }));
  cache.set(key, index, index.bytes);
  return index;
}

const lowerAttr = (el, name) => el.attribs[name];

function isHeadEntry(el) {
  if (el.tag === 'title') return true;
  if (el.tag === 'meta') {
    const name = String(lowerAttr(el, 'name') || '').toLowerCase();
    const property = String(lowerAttr(el, 'property') || '').toLowerCase();
    return name === 'description' || name === 'robots' || name.startsWith('twitter:') || property.startsWith('og:') || property.startsWith('twitter:');
  }
  if (el.tag === 'link') return String(lowerAttr(el, 'rel') || '').toLowerCase().split(/\s+/).includes('canonical');
  if (el.tag === 'script') return String(lowerAttr(el, 'type') || '').toLowerCase() === 'application/ld+json';
  return false;
}

function jsonScript(value) {
  let data = value;
  if (typeof value === 'string') {
    try {
      data = JSON.parse(value);
    } catch {
      return '';
    }
  }
  if (!data || typeof data !== 'object') return '';
  const json = JSON.stringify(data).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029');
  return `<script type="application/ld+json">${json}</script>`;
}

/** The tags of a head description, in the order they are inserted. */
function headTags(head) {
  const tags = [];
  if (head.title) tags.push(`<title>${esc(head.title)}</title>`);
  if (head.description) tags.push(`<meta name="description" content="${esc(head.description)}">`);
  if (head.canonical) {
    const href = safeUrl(head.canonical, { schemes: ['http', 'https'] });
    if (href) tags.push(`<link rel="canonical" href="${esc(href)}">`);
  }
  if (head.robots) tags.push(`<meta name="robots" content="${esc(head.robots)}">`);
  for (const tag of Array.isArray(head.ogTags) ? head.ogTags : []) {
    if (!tag || !tag.content) continue;
    const key = tag.property ? 'property' : 'name';
    const name = String(tag.property || tag.name || '');
    if (/^(?:og|twitter|article|product):[\w:.-]+$/.test(name)) tags.push(`<meta ${key}="${esc(name)}" content="${esc(tag.content)}">`);
  }
  for (const ld of Array.isArray(head.jsonLd) ? head.jsonLd : []) {
    const script = jsonScript(ld);
    if (script) tags.push(script);
  }
  return tags;
}

/**
 * Stand-in for the SEO head writer, with its signature: `applyHead(html, head)` takes the `<head>` element's text (or a
 * whole document) and returns it with the page's title, description, canonical, robots, og/twitter and JSON-LD tags
 * removed and the ones in `head` written once. The SEO module replaces this when it is wired in.
 * @param {string} html
 * @param {{title?: string, description?: string, canonical?: string, robots?: string, ogTags?: object[], jsonLd?: unknown[]}} head
 */
export function applyHead(html, head) {
  if (!head || typeof head !== 'object') return html;
  const index = compileHtml(html);
  const headEl = index.find((el) => el.tag === 'head');
  const scope = headEl || null;
  const splicer = new Splicer(index);
  for (const el of index.findAll(isHeadEntry, scope || undefined)) {
    if (!scope && el.tag !== 'title' && !index.closest(el, (a) => a.tag === 'head')) continue;
    splicer.remove(el);
  }
  const tags = headTags(head).join('');
  if (headEl) splicer.insertAt(headEl.innerEnd, tags);
  else splicer.insertAt(0, tags);
  return splicer.apply();
}

const HEAD_TAGS = new Set(['title', 'meta', 'link', 'style', 'script', 'base', 'noscript', 'template']);

/** Offset of the first character in [from, to) that is neither whitespace nor part of a comment, or -1. */
function firstText(html, from, to) {
  let i = from;
  while (i < to) {
    if (html.startsWith('<!--', i)) {
      const close = html.indexOf('-->', i + 4);
      i = close < 0 ? to : close + 3;
    } else if (/\s/.test(html[i]) || html[i] === '\uFEFF') i += 1;
    else return i;
  }
  return -1;
}

/** Where the head content of a page without a <head> start tag lies: after the doctype and <html>, up to the first body content. */
function implicitHeadRange(index, htmlEl) {
  let start = htmlEl ? htmlEl.openEnd : 0;
  if (!htmlEl) {
    const doctype = /^[\s\uFEFF]*(?:<!--[\s\S]*?-->[\s\uFEFF]*)*<!doctype[^>]*>/i.exec(index.html);
    if (doctype) start = doctype[0].length;
  }
  const first = index.elements.find((el) => el.openStart >= start && el.tag !== 'html' && !HEAD_TAGS.has(el.tag) && !index.closest(index.parentOf(el), (a) => HEAD_TAGS.has(a.tag)));
  const end = first ? Math.max(start, first.openStart) : start;
  // Text that is not a comment ends the head: the browser would start the body there.
  let at = start;
  for (const el of index.elements) {
    if (el.openStart < start || el.openStart >= end) continue;
    const parent = index.parentOf(el);
    if (parent && parent.openStart >= start && parent.tag !== 'html') continue;
    const text = firstText(index.html, at, el.openStart);
    if (text >= 0) return [start, text];
    at = Math.max(at, el.end);
  }
  const text = firstText(index.html, at, end);
  return [start, text >= 0 ? text : end];
}

function styleTags(seed) {
  return `<style id="cms-theme">${themeCss(seed)}</style>${cmsUiStyleTag()}`;
}

/**
 * Put content into the site's shell.
 * @param {object} options
 * @param {object} options.seed normalized cms.site.json
 * @param {string} options.body HTML for the main region (already safe: built by the CMS or sanitized)
 * @param {object} [options.head] `{title, description, canonical, robots, ogTags, jsonLd}`
 * @param {string} [options.kind] page kind, written to `data-cms-page-kind` on the body
 * @param {string} [options.pageTitle] text for the `page.title` slot
 * @param {object} [options.store] anything with `siteEdits.readPublished()`; supplies the published site edits
 * @param {object[]} [options.patches] published site edits (wins over `store`)
 * @param {string} [options.publicPath] the site's public folder
 * @param {Function} [options.applyHead] SEO head writer with the `applyHead(html, head)` signature
 * @param {Function} [options.warn]
 * @returns {{html: string, source: 'file'|'derived'|'neutral', warnings: string[]}}
 */
export function renderInShell({ seed, body = '', head = null, kind = '', pageTitle = '', store = null, patches = null, publicPath = '', applyHead: writeHead = applyHead, warn = defaultWarn, cache = sharedCompileCache } = {}) {
  const loaded = loadShell({ seed, publicPath, warn, cache });
  let index = loaded.index;
  const sourceRoute = String(seed?.shell?.sourceRoute || '').trim();
  const published = patches ?? store?.siteEdits?.readPublished?.()?.patches ?? store?.readPublishedSiteEdits?.()?.patches ?? [];
  const chrome = sourceRoute ? chromePatches(seed, published) : [];
  if (chrome.length) index = patchedIndex(loaded, chrome, sourceRoute, cache);
  if (!hasMainRegion(index)) {
    // The published chrome edits removed the region that holds the page: show the shell as it was.
    const message = 'The published shell edits removed data-cms-region="main": using the shell without them.';
    loaded.warnings.push(message);
    warn(message);
    index = loaded.index;
  }

  const main = mainRegion(index);
  const splicer = new Splicer(index);
  splicer.setInner(main, `<div class="cms-ui">${body}</div>`);

  const html = index.byTag('html')[0] || null;
  if (html) splicer.setAttr(html, 'data-cms-ssr', '1');
  const bodyEl = index.byTag('body')[0] || null;
  if (bodyEl) {
    if (kind) splicer.setAttr(bodyEl, 'data-cms-page-kind', String(kind));
    if (sourceRoute) {
      splicer.setAttr(bodyEl, 'data-asoldi-route', sourceRoute);
      splicer.setAttr(bodyEl, 'data-cms-shell-route', sourceRoute);
    }
  }
  if (pageTitle) {
    for (const slot of index.byAttribute('data-cms-slot').filter((el) => el.attribs['data-cms-slot'] === 'page.title')) splicer.setInner(slot, esc(pageTitle));
  }

  const effectiveHead = head || (pageTitle ? { title: pageTitle } : null);
  const headEl = index.byTag('head')[0] || null;
  if (headEl) {
    const original = index.slice(headEl.openStart, headEl.end);
    const written = effectiveHead ? writeHead(original, effectiveHead) : original;
    const close = written.search(/<\/head\s*>\s*$/i);
    const styled = close >= 0 ? written.slice(0, close) + styleTags(seed) + written.slice(close) : written + styleTags(seed);
    splicer.replace(headEl, styled);
  } else {
    // No <head> start tag (valid HTML): the head tags sit loose before the first body content. They are handed to the
    // head writer inside an explicit <head>, so the page ends up with one title, description, canonical and robots.
    const [start, end] = implicitHeadRange(index, html);
    const original = index.slice(start, end);
    const written = effectiveHead ? writeHead(`<head>${original}</head>`, effectiveHead) : `<head>${original}</head>`;
    const close = written.lastIndexOf('</head>');
    splicer.replaceRange(start, end, close >= 0 ? written.slice(0, close) + styleTags(seed) + written.slice(close) : written + styleTags(seed));
  }
  return { html: splicer.apply(), source: loaded.source, warnings: loaded.warnings };
}

/**
 * A notice box for the content of a page. The text is escaped, so a request value (a discount code, an order reference)
 * can be put in it without further care.
 * @param {string} text plain text, never markup
 * @param {{tone?: 'info'|'error'}} [options]
 */
export function noticeFragment(text, { tone = 'info' } = {}) {
  const error = tone === 'error';
  return `<div class="cms-notice${error ? ' cms-notice--error' : ''}" role="${error ? 'alert' : 'status'}">${esc(text)}</div>`;
}
