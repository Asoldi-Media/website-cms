/**
 * Byte-preserving HTML edits. A page is parsed once with htmlparser2 to learn where every element starts and ends in
 * the original text; every change is then a splice of that text (replace the inside of an element, set an attribute,
 * remove an element, insert next to one). Bytes outside the splices are never touched, so a template's own markup,
 * comments, odd quoting and whitespace come out exactly as they went in.
 *
 * The parsed index of a file is cached per (file, mtimeMs) in an LRU limited to 200 entries or 32 MB.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { Parser } from 'htmlparser2';

const MAX_ENTRIES = 200;
const MAX_BYTES = 32 * 1024 * 1024;
/** Rough memory per indexed element (object, attribute map, strings), used for the cache budget. */
const BYTES_PER_ELEMENT = 220;

/**
 * Parse `html` into a flat, document-ordered element list. Ranges are string indexes into `html`:
 * `[openStart, openEnd)` is the start tag, `[innerStart, innerEnd)` the content and `[openStart, end)` the whole
 * element. A void element or an element the parser closed on its own has an empty or implied content range.
 * @param {string} html
 */
export function indexHtml(html) {
  const source = String(html ?? '');
  const elements = [];
  const stack = [];
  // Content of a <template> is inert (never rendered), so it is not indexed.
  let inert = 0;
  const parser = new Parser(
    {
      onopentag(tag, attribs) {
        if (inert > 0) {
          stack.push({ skip: true, tpl: tag === 'template', openStart: parser.startIndex });
          if (tag === 'template') inert += 1;
          return;
        }
        const el = {
          i: elements.length,
          tag,
          attribs,
          parent: stack.length ? stack[stack.length - 1].i : -1,
          openStart: parser.startIndex,
          openEnd: parser.endIndex + 1,
          innerStart: parser.endIndex + 1,
          innerEnd: parser.endIndex + 1,
          end: parser.endIndex + 1,
          void: false,
          implied: false,
        };
        elements.push(el);
        stack.push(el);
        if (tag === 'template') {
          el.tpl = true;
          inert += 1;
        }
      },
      onclosetag(tag, implied) {
        const el = stack.pop();
        if (!el) return;
        if (el.tpl) inert -= 1;
        if (el.skip) return;
        if (parser.startIndex === el.openStart) {
          el.void = true;
          return;
        }
        el.implied = !!implied;
        if (implied) {
          el.innerEnd = Math.max(el.openEnd, Math.min(parser.startIndex, source.length));
          el.end = el.innerEnd;
        } else {
          el.innerEnd = parser.startIndex;
          el.end = parser.endIndex + 1;
        }
      },
    },
    {},
  );
  parser.write(source);
  parser.end();
  return new HtmlIndex(source, elements);
}

/** Parsed page: element list plus lookups. */
export class HtmlIndex {
  /**
   * Wrap an element list in document order.
   * @param {string} html the parsed text
   * @param {object[]} elements
   */
  constructor(html, elements) {
    this.html = html;
    this.elements = elements;
    this.lookups = new Map();
  }

  /** Elements that carry an attribute, in document order. Built on the first ask, then reused. */
  byAttribute(name) {
    const key = `a:${name}`;
    let found = this.lookups.get(key);
    if (!found) {
      found = this.elements.filter((el) => name in el.attribs);
      this.lookups.set(key, found);
    }
    return found;
  }

  /** Elements with a tag name, in document order. Built on the first ask, then reused. */
  byTag(tag) {
    const key = `t:${tag}`;
    let found = this.lookups.get(key);
    if (!found) {
      found = this.elements.filter((el) => el.tag === tag);
      this.lookups.set(key, found);
    }
    return found;
  }

  /** First element for which `test(el)` is true (optionally inside `scope`), or null. */
  find(test, scope) {
    const [from, to] = this.#range(scope);
    for (let i = from; i < to; i += 1) if (test(this.elements[i])) return this.elements[i];
    return null;
  }

  /** Every element for which `test(el)` is true, in document order (optionally inside `scope`). */
  findAll(test, scope) {
    const [from, to] = this.#range(scope);
    const out = [];
    for (let i = from; i < to; i += 1) if (test(this.elements[i])) out.push(this.elements[i]);
    return out;
  }

  /** Elements nested inside `el`. */
  descendants(el) {
    const out = [];
    for (let i = el.i + 1; i < this.elements.length && this.elements[i].openStart < el.end; i += 1) {
      if (this.elements[i].openStart >= el.openEnd) out.push(this.elements[i]);
    }
    return out;
  }

  /** The element with the given index, or null. */
  parentOf(el) {
    return el.parent >= 0 ? this.elements[el.parent] : null;
  }

  /** True when `el` is `ancestor` or nested in it. */
  within(el, ancestor) {
    return el.i === ancestor.i || (el.openStart >= ancestor.openEnd && el.openStart < ancestor.end);
  }

  /** Direct children of `el`. */
  childrenOf(el) {
    return this.descendants(el).filter((child) => child.parent === el.i);
  }

  /** Nearest ancestor for which `test` is true, or null. */
  closest(el, test) {
    let at = el;
    while (at) {
      if (test(at)) return at;
      at = this.parentOf(at);
    }
    return null;
  }

  /** Text of the source between two indexes of this page. */
  slice(from, to) {
    return this.html.slice(from, to);
  }

  /** Text of the content of `el` with tags dropped and common entities decoded. */
  textOf(el) {
    return plainText(this.html.slice(el.innerStart, el.innerEnd));
  }

  #range(scope) {
    if (!scope) return [0, this.elements.length];
    let to = scope.i + 1;
    while (to < this.elements.length && this.elements[to].openStart < scope.end) to += 1;
    return [scope.i + 1, to];
  }

  /** Approximate memory the index holds, for the cache budget. */
  get bytes() {
    return this.html.length * 2 + this.elements.length * BYTES_PER_ELEMENT;
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Tags dropped, a few entities decoded, whitespace collapsed. For comparisons, never for output. */
export function plainText(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, name) => {
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
      }
      return ENTITIES[name.toLowerCase()] ?? match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Attributes of a start tag, with the exact source span of each, read from the original text.
 * @param {string} html
 * @param {{openStart:number, openEnd:number, tag:string}} el
 * @returns {{attrs: {name:string, lower:string, start:number, end:number, valueStart:number, valueEnd:number, quote:string}[], insertAt:number}}
 */
export function readStartTag(html, el) {
  const attrs = [];
  let at = el.openStart + 1 + el.tag.length;
  const stop = el.openEnd - 1;
  // A self-closing tag ends in "/>": new attributes go before the slash. A slash inside an unquoted value is part of it.
  let insertAt = stop;
  while (at < stop) {
    const ch = html[at];
    if (/\s/.test(ch) || ch === '/') {
      if (ch === '/' && at === stop - 1) insertAt = at;
      at += 1;
      continue;
    }
    const nameStart = at;
    while (at < stop && !/[\s=]/.test(html[at]) && !(html[at] === '/' && at + 1 >= stop)) at += 1;
    const name = html.slice(nameStart, at);
    let probe = at;
    while (probe < stop && /\s/.test(html[probe])) probe += 1;
    if (html[probe] !== '=') {
      attrs.push({ name, lower: name.toLowerCase(), start: nameStart, end: at, valueStart: -1, valueEnd: -1, quote: '' });
      continue;
    }
    probe += 1;
    while (probe < stop && /\s/.test(html[probe])) probe += 1;
    const quote = html[probe] === '"' || html[probe] === "'" ? html[probe] : '';
    let valueStart = probe;
    let valueEnd;
    if (quote) {
      valueStart = probe + 1;
      valueEnd = html.indexOf(quote, valueStart);
      if (valueEnd < 0 || valueEnd > stop) valueEnd = stop;
      at = Math.min(valueEnd + 1, stop);
    } else {
      valueEnd = valueStart;
      while (valueEnd < stop && !/\s/.test(html[valueEnd])) valueEnd += 1;
      at = valueEnd;
    }
    attrs.push({ name, lower: name.toLowerCase(), start: nameStart, end: at, valueStart, valueEnd, quote });
  }
  return { attrs, insertAt };
}

function escapeAttrValue(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Collects edits against one page and applies them in a single pass. */
export class Splicer {
  /**
   * Start an empty edit list for a page.
   * @param {HtmlIndex} index
   */
  constructor(index) {
    this.index = index;
    this.html = index.html;
    /** @type {{start:number,end:number,text:string,order:number}[]} */
    this.edits = [];
  }

  /** Replace [start, end) of the original text. */
  replaceRange(start, end, text) {
    this.edits.push({ start, end, text: String(text ?? ''), order: this.edits.length });
    return this;
  }

  /** Insert at a position of the original text. */
  insertAt(position, text) {
    return this.replaceRange(position, position, text);
  }

  /** Replace the content of an element. A void element has no content and is left alone. */
  setInner(el, text) {
    if (el.void) return this;
    return this.replaceRange(el.innerStart, el.innerEnd, text);
  }

  /** Replace the element itself, start tag and end tag included. */
  replace(el, text) {
    return this.replaceRange(el.openStart, el.end, text);
  }

  remove(el) {
    return this.replaceRange(el.openStart, el.end, '');
  }

  insertBefore(el, text) {
    return this.insertAt(el.openStart, text);
  }

  insertAfter(el, text) {
    return this.insertAt(el.end, text);
  }

  /** Insert as the first content of an element. */
  prepend(el, text) {
    return el.void ? this : this.insertAt(el.innerStart, text);
  }

  /** Insert as the last content of an element. */
  append(el, text) {
    return el.void ? this : this.insertAt(el.innerEnd, text);
  }

  /**
   * Set an attribute on the start tag. `true` writes a bare attribute, `null` removes it. An existing value is
   * replaced in place (its quote style stays when it was quoted); everything else in the tag is kept.
   */
  setAttr(el, name, value) {
    const lower = String(name).toLowerCase();
    const { attrs, insertAt } = readStartTag(this.html, el);
    const found = attrs.find((attr) => attr.lower === lower);
    if (value === null) {
      if (found) {
        let from = found.start;
        while (from > el.openStart && /\s/.test(this.html[from - 1])) from -= 1;
        this.replaceRange(from, found.end, '');
      }
      return this;
    }
    if (found) {
      if (value === true) {
        if (found.valueStart >= 0) this.replaceRange(found.start, found.end, found.name);
        return this;
      }
      // Same value as written: leave the tag exactly as it is.
      if (found.valueStart >= 0 && el.attribs[lower] === String(value)) return this;
      const text = escapeAttrValue(value);
      if (found.valueStart < 0) return this.replaceRange(found.end, found.end, `="${text}"`);
      if (found.quote) return this.replaceRange(found.valueStart, found.valueEnd, found.quote === '"' ? text : text.replace(/'/g, '&#39;'));
      return this.replaceRange(found.valueStart, found.valueEnd, `"${text}"`);
    }
    const text = value === true ? ` ${name}` : ` ${name}="${escapeAttrValue(value)}"`;
    return this.insertAt(insertAt, text);
  }

  /** Current value of an attribute as written in the source (decoded by the parser), or undefined. */
  attr(el, name) {
    return el.attribs[String(name).toLowerCase()];
  }

  /**
   * Apply every edit. Edits are ordered by position; an edit that lies inside a range another edit replaces is
   * dropped (the outer change wins). Edits that overlap without nesting cannot come from valid markup and throw.
   */
  apply() {
    const edits = [...this.edits].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || a.order - b.order);
    let out = '';
    let cursor = 0;
    let coveredTo = -1;
    for (const edit of edits) {
      if (edit.start < coveredTo) {
        if (edit.end > coveredTo) throw new Error(`html-splice: edits overlap at ${edit.start}`);
        continue;
      }
      if (edit.start < cursor) throw new Error(`html-splice: edit at ${edit.start} starts before the previous edit ended`);
      out += this.html.slice(cursor, edit.start) + edit.text;
      cursor = edit.end;
      coveredTo = edit.end > edit.start ? edit.end : coveredTo;
    }
    return out + this.html.slice(cursor);
  }
}

/** Convenience: parse, run `build(splicer, index)`, apply. */
export function spliceHtml(html, build) {
  const index = html instanceof HtmlIndex ? html : indexHtml(html);
  const splicer = new Splicer(index);
  build(splicer, index);
  return splicer.apply();
}

/** LRU of parsed pages with an entry and a byte budget. */
export class CompileCache {
  constructor({ maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES } = {}) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.map = new Map();
    this.bytes = 0;
    this.hits = 0;
    this.misses = 0;
  }

  get size() {
    return this.map.size;
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return null;
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key, value, bytes) {
    const old = this.map.get(key);
    if (old) {
      this.bytes -= old.bytes;
      this.map.delete(key);
    }
    this.map.set(key, { value, bytes });
    this.bytes += bytes;
    this.misses += 1;
    while (this.map.size > 1 && (this.map.size > this.maxEntries || this.bytes > this.maxBytes)) {
      const oldest = this.map.keys().next().value;
      this.bytes -= this.map.get(oldest).bytes;
      this.map.delete(oldest);
    }
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
    this.hits = 0;
    this.misses = 0;
  }

  stats() {
    return { entries: this.map.size, bytes: this.bytes, hits: this.hits, misses: this.misses, maxEntries: this.maxEntries, maxBytes: this.maxBytes };
  }
}

const shared = new CompileCache();

/** Parsed index of a file, cached per (path, mtimeMs). Throws like readFileSync when the file is missing. */
export function compileFile(file, cache = shared) {
  const { mtimeMs } = statSync(file);
  const key = `file:${file}:${mtimeMs}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const index = indexHtml(readFileSync(file, 'utf8'));
  index.key = key;
  cache.set(key, index, index.bytes);
  return index;
}

/** Parsed index of a string, cached by content hash. */
export function compileHtml(html, cache = shared) {
  const text = String(html ?? '');
  const key = `text:${text.length}:${createHash('sha1').update(text).digest('hex')}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const index = indexHtml(text);
  cache.set(key, index, index.bytes);
  return index;
}

/** Entry count, bytes and hit counts of a cache. */
export function compileCacheStats(cache = shared) {
  return cache.stats();
}

/** Empty a cache. */
export function clearCompileCache(cache = shared) {
  cache.clear();
}

export { shared as sharedCompileCache };
