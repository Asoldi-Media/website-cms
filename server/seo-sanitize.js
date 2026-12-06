/**
 * Turns pulled post HTML into v2 blocks.
 *
 * Only h2, h3, p, ul, ol, li, a, strong and em are kept. A link stays only when it points at a
 * known relative route or at an https host named on the item. Without `allowedExternalDomains`,
 * no external link is kept. The item's rel is stored on the first external link only; a rel written
 * in the HTML is ignored. An open link ends at every tag other than `a`, `strong` and `em`. An open
 * `strong` or `em` ends when a block tag starts, so it cannot wrap the next paragraph. Everything
 * else is dropped. Script and style content is dropped with the tag.
 */
import { domainToASCII } from 'node:url';
import sanitizeHtml from 'sanitize-html';
import { Parser } from 'htmlparser2';
import { anchorRel, esc, NON_TEXT_TAGS } from './sanitize.js';

const ALLOWED = Object.freeze(['h2', 'h3', 'p', 'ul', 'ol', 'li', 'a', 'strong', 'em']);
const BLOCKS = new Set(['h2', 'h3', 'p', 'ul', 'ol']);
const BLOCK_BREAK = new Set(['p', 'ul', 'ol', 'li', 'h2', 'h3', 'blockquote']);
/** An open link may contain only these. Any other tag closes it first. */
const LINK_NEST = new Set(['a', 'strong', 'em']);

/**
 * An open `<a>` ends at every tag other than `a`, `strong` and `em`, so a missing `</a>` cannot
 * swallow the rest of the post (including tags that are dropped later, such as `h4` or `div`).
 * @param {unknown} html
 * @returns {string}
 */
function closeAnchorsAtBlocks(html) {
  const parts = String(html ?? '').split(/(<[^>]*>)/);
  let open = 0;
  let out = '';
  const close = () => {
    if (open < 1) return;
    out += '</a>'.repeat(open);
    open = 0;
  };
  for (const part of parts) {
    if (!part.startsWith('<') || part.startsWith('<!') || part.startsWith('<?')) {
      out += part;
      continue;
    }
    const end = /^<\s*\/\s*([a-zA-Z0-9]+)/.exec(part);
    const start = /^<\s*([a-zA-Z0-9]+)/.exec(part);
    if (end) {
      const name = end[1].toLowerCase();
      if (name === 'a' && open > 0) open -= 1;
      else if (!LINK_NEST.has(name)) close();
      out += part;
      continue;
    }
    if (start) {
      const name = start[1].toLowerCase();
      if (!LINK_NEST.has(name)) close();
      if (name === 'a' && !/\/\s*>$/.test(part)) open += 1;
    }
    out += part;
  }
  return out;
}

/**
 * A static path (`/kontakt`), or ''. `..`, `.`, a backslash, a second encoding and a scheme are rejected.
 * The query and the hash are not part of the path.
 * @param {unknown} raw
 * @returns {string}
 */
export function routePath(raw) {
  const value = String(raw ?? '').trim();
  if (!value.startsWith('/') || value.startsWith('//')) return '';
  // eslint-disable-next-line no-control-regex
  if (value.includes('\\') || /[\u0000-\u001f]/.test(value)) return '';
  const cut = value.split(/[?#]/, 1)[0];
  let decoded;
  try {
    decoded = decodeURIComponent(cut);
  } catch {
    return '';
  }
  if (!decoded.startsWith('/') || decoded.startsWith('//')) return '';
  if (decoded.includes('\\') || decoded.includes('\0') || decoded.includes('?') || decoded.includes('#')) return '';
  const parts = decoded.split('/');
  const segs = [];
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i];
    if (part === '' && i === parts.length - 1) continue;
    if (part === '' || part === '.' || part === '..' || part.includes(':') || part.includes('/') || part.includes('\\')) return '';
    segs.push(part);
  }
  return `/${segs.join('/')}`;
}

/** Hostname in ASCII, or ''. A URL, a port and userinfo are not hostnames. */
function asciiHost(raw) {
  const text = String(raw ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!text || text.includes('/') || text.includes('@') || text.includes(':') || text.includes(' ') || text.includes('\\')) return '';
  let ascii;
  try {
    ascii = domainToASCII(text);
  } catch {
    return '';
  }
  ascii = ascii.toLowerCase();
  if (!ascii || (ascii !== text && ascii.includes('%'))) return '';
  if (!/^[a-z0-9.-]+$/.test(ascii) || ascii.startsWith('.') || ascii.endsWith('.') || ascii.includes('..')) return '';
  return ascii;
}

/**
 * Hosts from the item's allow-list. An entry may be a bare hostname.
 * @param {unknown} list
 * @returns {Set<string>}
 */
function allowedHosts(list) {
  const hosts = new Set();
  for (const entry of Array.isArray(list) ? list : []) {
    const host = asciiHost(entry);
    if (host) hosts.add(host);
  }
  return hosts;
}

/**
 * An href that may be stored, or ''. Relative means a known route. Absolute means https on an allowed host,
 * with no userinfo and no port other than 443.
 * @param {unknown} raw
 * @param {{hosts: Set<string>, routes: Set<string>}} allow
 * @returns {string}
 */
export function acceptableHref(raw, { hosts, routes }) {
  const value = String(raw ?? '').trim();
  if (!value || value.length > 2000) return '';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\\]/.test(value) || value.startsWith('//')) return '';
  if (value.startsWith('/')) {
    const path = routePath(value);
    return path && routes.has(path) ? path : '';
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:') return '';
  if (url.username || url.password) return '';
  if (url.port && url.port !== '443') return '';
  const host = asciiHost(url.hostname);
  if (!host || !hosts.has(host)) return '';
  return url.href;
}

function textOf(node) {
  const parts = [];
  const walk = (current) => {
    if (!current) return;
    if (current.text !== undefined) {
      parts.push(current.text);
      return;
    }
    for (const child of current.children || []) walk(child);
  };
  walk(node);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function serialize(node) {
  if (!node) return '';
  if (node.text !== undefined) return esc(node.text);
  const name = node.name;
  const inner = (node.children || []).map(serialize).join('');
  if (name === 'a') {
    const href = String(node.attribs?.href || '');
    if (!href) return inner;
    const rel = anchorRel(node.attribs?.rel);
    return `<a href="${esc(href)}"${rel ? ` rel="${esc(rel)}"` : ''}>${inner}</a>`;
  }
  if (name === 'strong' || name === 'em' || name === 'li' || name === 'ul' || name === 'ol' || name === 'p') {
    return `<${name}>${inner}</${name}>`;
  }
  return inner;
}

function parse(html) {
  const root = { name: '#root', children: [] };
  const stack = [root];
  let skip = 0;
  const parser = new Parser({
    onopentag(name, attribs) {
      if (skip || name === 'script' || name === 'style') {
        skip += 1;
        return;
      }
      if (BLOCK_BREAK.has(name)) {
        while (stack.length > 1 && LINK_NEST.has(stack[stack.length - 1].name)) stack.pop();
        while (stack.length > 1 && (stack[stack.length - 1].name === 'p' || stack[stack.length - 1].name === 'h2' || stack[stack.length - 1].name === 'h3')) stack.pop();
      }
      const node = { name, attribs: attribs || {}, children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    },
    ontext(text) {
      if (skip || !text) return;
      stack[stack.length - 1].children.push({ text });
    },
    onclosetag() {
      if (skip) {
        skip -= 1;
        return;
      }
      if (stack.length > 1) stack.pop();
    },
  }, { decodeEntities: true });
  parser.write(String(html ?? ''));
  parser.end();
  return root;
}

/**
 * Block list for one fragment. Headings are plain text. Paragraphs and lists are text blocks.
 * Loose text becomes a paragraph. Ids are `auto-1`, `auto-2`, ...
 * @param {unknown} html
 * @param {{allowedExternalDomains?: unknown[], rel?: unknown, knownRoutes?: unknown[]}} [options]
 * @returns {{id: string, type: string, text: string, level?: number}[]}
 */
export function htmlToPostBlocks(html, { allowedExternalDomains = [], rel = '', knownRoutes = [] } = {}) {
  const hosts = allowedHosts(allowedExternalDomains);
  const routes = new Set();
  for (const route of Array.isArray(knownRoutes) ? knownRoutes : []) {
    const path = routePath(route);
    if (path) routes.add(path);
  }
  const itemRel = anchorRel(rel);
  const cleaned = sanitizeHtml(closeAnchorsAtBlocks(html), {
    allowedTags: [...ALLOWED],
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['https'],
    allowedSchemesByTag: { a: ['https'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nonTextTags: NON_TEXT_TAGS,
  });
  const root = parse(cleaned);
  let externalKept = 0;
  const rewrite = (node) => {
    if (!node || node.text !== undefined) return;
    if (node.name === 'a') {
      const href = acceptableHref(node.attribs?.href, { hosts, routes });
      const external = href.startsWith('https:');
      if (!href || (external && externalKept >= 1)) {
        node.name = '';
        node.attribs = {};
      } else {
        if (external) externalKept += 1;
        node.attribs = { href, ...(external && itemRel ? { rel: itemRel } : {}) };
      }
    }
    for (const child of node.children || []) rewrite(child);
  };
  rewrite(root);
  const blocks = [];
  let inline = [];
  const flush = () => {
    const inner = inline.map(serialize).join('').replace(/\s+/g, ' ').trim();
    inline = [];
    if (inner) blocks.push({ type: 'text', text: `<p>${inner}</p>` });
  };
  for (const node of root.children) {
    if (node.text !== undefined) {
      if (node.text.trim()) inline.push(node);
      continue;
    }
    if (BLOCKS.has(node.name)) {
      flush();
      if (node.name === 'h2' || node.name === 'h3') {
        const text = textOf(node);
        if (text) blocks.push({ type: 'heading', level: node.name === 'h3' ? 3 : 2, text });
        continue;
      }
      const inner = (node.children || []).map(serialize).join('').trim();
      if (!inner) continue;
      const wrapped = node.name === 'p' ? `<p>${inner}</p>` : `<${node.name}>${inner}</${node.name}>`;
      blocks.push({ type: 'text', text: wrapped });
      continue;
    }
    if (serialize(node).trim()) inline.push(node);
  }
  flush();
  return blocks.map((block, index) => ({ id: `auto-${index + 1}`, ...block }));
}
