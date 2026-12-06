/**
 * The editor edits one HTML document. The server stores blocks.
 * Ids follow the previous block when the index and type match, so a save does not renumber it.
 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

let parser = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);
}

/**
 * Tests pass a parser (linkedom). The browser uses DOMParser. Client code does not import linkedom.
 * @param {Function|null} fn
 */
export function setParser(fn) {
  parser = typeof fn === 'function' ? fn : null;
}

function parseDocument(html, parse) {
  const source = String(html ?? '');
  const fn = typeof parse === 'function' ? parse : parser;
  if (fn) return fn(source);
  if (typeof DOMParser !== 'undefined') return new DOMParser().parseFromString(source, 'text/html');
  return null;
}

function nodeName(node) {
  return String(node?.nodeName || '').toLowerCase();
}

function serializeNode(node) {
  if (!node) return '';
  if (node.nodeType === 3) return esc(node.textContent || '');
  if (node.nodeType === 1) return node.outerHTML || '';
  return '';
}

function hasVisible(html) {
  const text = String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').trim();
  return text.length > 0 || /<img\b/i.test(html);
}

/**
 * Stored blocks joined into editor HTML. Heading, quote and image text is escaped.
 * @param {object[]} blocks
 * @returns {string}
 */
export function blocksToHtml(blocks) {
  const parts = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'heading') {
      const level = Number(block.level) === 3 ? 3 : 2;
      parts.push(`<h${level}>${esc(block.text || '')}</h${level}>`);
    } else if (block.type === 'quote') {
      parts.push(`<blockquote><p>${esc(block.text || '')}</p></blockquote>`);
    } else if (block.type === 'image') {
      const url = String(block.url || '');
      if (!url) continue;
      parts.push(`<figure><img src="${esc(url)}" alt="${esc(block.alt || '')}"></figure>`);
    } else if (block.type === 'text') {
      const text = String(block.text || '');
      if (hasVisible(text)) parts.push(text);
    }
  }
  return parts.join('');
}

function imageFrom(node) {
  const img = nodeName(node) === 'img' ? node : node.querySelector?.('img');
  if (!img) return null;
  const url = img.getAttribute('src') || '';
  if (!url) return null;
  return { type: 'image', url, alt: img.getAttribute('alt') || '' };
}

function textOf(nodes, source) {
  const serialized = nodes.map(serializeNode).join('');
  if (nodes.length === 1 && nodes[0].nodeType === 1) {
    const raw = String(source || '').trim();
    const name = nodeName(nodes[0]);
    if (raw.toLowerCase().startsWith(`<${name}`) && raw.toLowerCase().endsWith(`</${name}>`) && !serialized) return raw;
    if (source && source.includes(serialized)) return serialized;
    if (raw === serialized) return raw;
  }
  if (serialized && source && source.includes(serialized)) return serialized;
  return serialized;
}

function nextId(used) {
  let n = 1;
  while (used.has(`block-${n}`)) n += 1;
  const id = `block-${n}`;
  used.add(id);
  return id;
}

function assignIds(blocks, previous) {
  const prev = Array.isArray(previous) ? previous : [];
  const used = new Set();
  return blocks.map((block, index) => {
    const same = prev[index];
    let id = same && same.type === block.type && same.id ? String(same.id) : '';
    if (!id || used.has(id)) id = nextId(used);
    else used.add(id);
    return { ...block, id };
  });
}

/**
 * Editor HTML split into blocks. Consecutive text parts become one text block.
 * @param {string} html
 * @param {object[]} [previous]
 * @param {Function} [parse] optional parser, otherwise setParser or DOMParser
 * @returns {object[]}
 */
export function htmlToBlocks(html, previous = [], parse) {
  const source = String(html ?? '');
  const doc = parseDocument(source, parse);
  const body = doc?.body || doc;
  if (!body) return [];
  const children = [...(body.childNodes || [])];
  const blocks = [];
  let bucket = [];
  let sawSpecial = false;

  function flush() {
    if (!bucket.length) return;
    const text = textOf(bucket, source);
    bucket = [];
    if (!hasVisible(text)) return;
    blocks.push({ type: 'text', text });
  }

  for (const node of children) {
    if (node.nodeType === 3) {
      if (String(node.textContent || '').trim()) bucket.push(node);
      continue;
    }
    if (node.nodeType !== 1) continue;
    const name = nodeName(node);
    if (name === 'h2' || name === 'h3') {
      sawSpecial = true;
      flush();
      blocks.push({ type: 'heading', text: String(node.textContent || '').trim(), level: name === 'h3' ? 3 : 2 });
    } else if (name === 'blockquote') {
      sawSpecial = true;
      flush();
      blocks.push({ type: 'quote', text: String(node.textContent || '').trim() });
    } else if (name === 'figure' || name === 'img') {
      sawSpecial = true;
      flush();
      const image = imageFrom(node);
      if (image) blocks.push(image);
    } else {
      bucket.push(node);
    }
  }
  flush();
  if (!sawSpecial && blocks.length === 1 && blocks[0].type === 'text' && hasVisible(source)) {
    blocks[0] = { type: 'text', text: source.trim() ? source : blocks[0].text };
    if (!source.trim()) return assignIds([], previous);
    blocks[0].text = source;
  }
  return assignIds(blocks, previous);
}

function core(block) {
  if (!block || typeof block !== 'object') return null;
  if (block.type === 'image') return { type: 'image', url: String(block.url || ''), alt: String(block.alt || '') };
  if (block.type === 'heading') return { type: 'heading', text: String(block.text || ''), level: Number(block.level) === 3 ? 3 : 2 };
  if (block.type === 'quote') return { type: 'quote', text: String(block.text || '') };
  return { type: 'text', text: String(block.text || '') };
}

/**
 * True when the blocks match, ignoring ids.
 * @param {object[]} a
 * @param {object[]} b
 * @returns {boolean}
 */
export function blocksEqual(a, b) {
  const left = (Array.isArray(a) ? a : []).map(core);
  const right = (Array.isArray(b) ? b : []).map(core);
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Append an image figure to editor HTML. src and alt are escaped.
 * @param {string} html
 * @param {string} url
 * @param {string} [alt]
 * @returns {string}
 */
export function appendImage(html, url, alt) {
  const src = String(url || '');
  if (!src) return String(html || '');
  return `${html || ''}<figure><img src="${esc(src)}" alt="${esc(alt || '')}"></figure>`;
}
