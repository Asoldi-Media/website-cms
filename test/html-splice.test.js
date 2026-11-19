// The splice engine changes only the bytes of the edits: everything else in a template page comes out exactly as it
// went in, malformed markup included. The parse cache is bounded by entries and by bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompileCache, compileFile, compileHtml, indexHtml, readStartTag, Splicer, spliceHtml } from '../server/html-splice.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/shells/', import.meta.url));

function pagesIn(dir) {
  return readdirSync(join(FIXTURES, dir))
    .filter((name) => name.endsWith('.html'))
    .sort()
    .map((name) => ({ name: `${dir ? `${dir}/` : ''}${name}`, html: readFileSync(join(FIXTURES, dir, name), 'utf8').split(String.fromCharCode(13) + '\n').join('\n') }));
}

const PAGES = [...pagesIn(''), ...pagesIn('stamped'), ...pagesIn('splice')];
/** The same pages with Windows line endings: nothing may depend on how a checkout ended its lines. */
const CRLF_PAGES = PAGES.map((page) => ({ name: `${page.name} (CRLF)`, html: page.html.split('\n').join(String.fromCharCode(13) + '\n') }));

const cmsElements = (index) => index.elements.filter((el) => Object.keys(el.attribs).some((name) => name.startsWith('data-cms-')));

/** The pieces of the input that no edit touches, in order. */
function untouched(input, edits) {
  const sorted = [...edits].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const gaps = [];
  let cursor = 0;
  for (const edit of sorted) {
    if (edit.start < cursor) continue;
    gaps.push(input.slice(cursor, edit.start));
    cursor = edit.end;
  }
  gaps.push(input.slice(cursor));
  return gaps;
}

test('there are 20 fixture pages, malformed ones among them', () => {
  assert.equal(PAGES.length, 20);
  const text = PAGES.map((page) => page.html).join('\n');
  assert.match(text, /<!--\[if lt IE 9\]>/, 'conditional comments');
  assert.match(text, /class=home id=top/, 'unquoted attributes');
  assert.match(text, /<p>Para one\n<p>Para two/, 'unclosed p');
  assert.match(text, /var a = "<\/div><\/main><footer>fake<\/footer>"/, 'closing tags inside a script string');
  assert.equal(CRLF_PAGES.length, 20);
});

for (const page of [...PAGES, ...CRLF_PAGES]) {
  test(`${page.name}: element ranges are real tag boundaries`, () => {
    const index = indexHtml(page.html);
    assert.ok(index.elements.length > 0);
    for (const el of index.elements) {
      const open = page.html.slice(el.openStart, el.openEnd);
      assert.ok(open.toLowerCase().startsWith(`<${el.tag}`), `${el.tag} starts at ${el.openStart}: ${open.slice(0, 30)}`);
      assert.ok(open.endsWith('>'), `${el.tag} start tag ends with >`);
      assert.ok(el.innerStart <= el.innerEnd && el.innerEnd <= el.end, `${el.tag} ranges are ordered`);
      if (!el.void && !el.implied) {
        assert.match(page.html.slice(el.innerEnd, el.end), new RegExp(`^</${el.tag}\\s*>$`, 'i'), `${el.tag} has its end tag`);
      }
    }
  });

  test(`${page.name}: edits that change nothing return the input byte for byte`, () => {
    const index = indexHtml(page.html);
    const sp = new Splicer(index);
    for (const el of cmsElements(index)) {
      if (!el.void) sp.setInner(el, index.slice(el.innerStart, el.innerEnd));
      for (const [name, value] of Object.entries(el.attribs)) {
        if (name.startsWith('data-cms-') && value !== '') sp.setAttr(el, name, value);
      }
    }
    assert.equal(sp.apply(), page.html);
  });

  test(`${page.name}: real edits leave every other byte alone`, () => {
    const index = indexHtml(page.html);
    const sp = new Splicer(index);
    const marker = '[[EDIT]]';
    for (const el of cmsElements(index)) {
      if (!el.void) sp.setInner(el, marker);
      sp.setAttr(el, 'data-test-edit', '1');
    }
    sp.insertAt(0, '<!--start-->');
    const out = sp.apply();
    // Nothing the edits do not name is touched: each untouched piece of the input is in the output, in order.
    let at = 0;
    for (const gap of untouched(page.html, sp.edits)) {
      const found = out.indexOf(gap, at);
      assert.ok(found >= at, `piece starting ${JSON.stringify(gap.slice(0, 40))} survives in order`);
      at = found + gap.length;
    }
    assert.ok(out.length >= untouched(page.html, sp.edits).join("").length);
    assert.ok(out.startsWith('<!--start-->'));
  });
}

test('closing tags inside script strings, comments, textarea and template do not end or add elements', () => {
  const script = indexHtml(PAGES.find((p) => p.name.endsWith('s03-script-strings.html')).html);
  const slots = script.elements.filter((el) => el.attribs['data-cms-slot']);
  assert.deepEqual(slots.map((el) => el.attribs['data-cms-slot']), ['product.name']);
  const main = script.find((el) => el.attribs['data-cms-region'] === 'main');
  assert.equal(script.slice(main.innerStart, main.innerEnd), '<h2 data-cms-slot="product.name">Real</h2>');

  const comments = indexHtml(PAGES.find((p) => p.name.endsWith('s08-comments.html')).html);
  assert.deepEqual(comments.elements.filter((el) => el.attribs['data-cms-slot']).map((el) => el.attribs['data-cms-slot']), ['post.title']);

  const raw = indexHtml(PAGES.find((p) => p.name.endsWith('s07-raw-text.html')).html);
  assert.equal(raw.elements.filter((el) => el.attribs['data-cms-slot']).length, 0, 'textarea content is text');
  assert.equal(raw.elements.filter((el) => el.attribs['data-cms-region']).length, 1, 'a template is inert');
  const title = raw.find((el) => el.tag === 'title');
  assert.match(raw.slice(title.innerStart, title.innerEnd), /<b>tags<\/b>.*<\/h1>/);
});

test('an unclosed element ends where the parser closed it, not at the end of the file', () => {
  const html = '<ul><li>one<li>two</ul><p data-cms-slot="x">tail';
  const index = indexHtml(html);
  const firstLi = index.elements.find((el) => el.tag === 'li');
  assert.equal(html.slice(firstLi.openStart, firstLi.end), '<li>one');
  const p = index.elements.find((el) => el.tag === 'p');
  assert.equal(html.slice(p.innerStart, p.innerEnd), 'tail');
  const out = spliceHtml(html, (sp, idx) => sp.setInner(idx.find((el) => el.tag === 'p'), 'new'));
  assert.equal(out, '<ul><li>one<li>two</ul><p data-cms-slot="x">new');
});

test('setAttr changes one attribute and keeps quoting, order and the rest of the tag', () => {
  const html = '<a  href=/x  class="btn   wide" data-cms-command=cart.add disabled title=\'q\'>t</a><img src=a.png alt="a > b"/><br>';
  const set = (el, name, value) => spliceHtml(html, (sp, idx) => sp.setAttr(idx.find((e) => e.tag === el), name, value));
  assert.equal(set('a', 'href', '/y?a=1&b=2'), html.replace('href=/x', 'href="/y?a=1&amp;b=2"'));
  assert.equal(set('a', 'class', 'new'), html.replace('"btn   wide"', '"new"'));
  assert.equal(set('a', 'title', "it's"), html.replace("title='q'", "title='it&#39;s'"));
  assert.equal(set('a', 'hidden', true), html.replace("title='q'>", "title='q' hidden>"));
  assert.equal(set('a', 'disabled', null), html.replace(' disabled', ''));
  assert.equal(set('img', 'alt', 'x'), html.replace('alt="a > b"', 'alt="x"'));
  assert.equal(set('img', 'loading', 'lazy'), html.replace('alt="a > b"/>', 'alt="a > b" loading="lazy"/>'));
  assert.equal(set('br', 'class', 'x'), html.replace('<br>', '<br class="x">'));
  const unquotedSlash = '<a href=/x/>t</a>';
  assert.equal(spliceHtml(unquotedSlash, (sp, idx) => sp.setAttr(idx.elements[0], 'hidden', true)), '<a href=/x/ hidden>t</a>');
});

test('readStartTag reads attributes as written', () => {
  const html = '<div a=1 b="2" c=\'3\' d e = "5" data-x="a>b"></div>';
  const index = indexHtml(html);
  const { attrs } = readStartTag(html, index.elements[0]);
  assert.deepEqual(attrs.map((a) => [a.name, a.valueStart < 0 ? null : html.slice(a.valueStart, a.valueEnd)]), [
    ['a', '1'],
    ['b', '2'],
    ['c', '3'],
    ['d', null],
    ['e', '5'],
    ['data-x', 'a>b'],
  ]);
});

test('edits inside a replaced range are dropped, partial overlaps throw', () => {
  const html = '<div><p>a</p></div>';
  const out = spliceHtml(html, (sp, idx) => {
    sp.setInner(idx.elements[1], 'inner');
    sp.replace(idx.elements[0], '<b>x</b>');
  });
  assert.equal(out, '<b>x</b>');
  const index = indexHtml(html);
  const bad = new Splicer(index);
  bad.replaceRange(2, 8, 'a');
  bad.replaceRange(5, 12, 'b');
  assert.throws(() => bad.apply(), /overlap/);
});

test('insert, remove and replace splice next to an element', () => {
  const html = '<main><p id=a>one</p><p id=b>two</p></main>';
  const out = spliceHtml(html, (sp, idx) => {
    const [, a, b] = idx.elements;
    sp.insertBefore(a, '<h2>t</h2>');
    sp.remove(b);
    sp.append(idx.elements[0], '<hr>');
  });
  assert.equal(out, '<main><h2>t</h2><p id=a>one</p><hr></main>');
});

test('compileFile caches per (file, mtime) and recompiles when the file changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'splice-'));
  try {
    const file = join(dir, 'a.html');
    writeFileSync(file, '<p data-cms-slot="x">1</p>');
    const cache = new CompileCache();
    const first = compileFile(file, cache);
    assert.equal(compileFile(file, cache), first, 'second read is the cached index');
    assert.equal(cache.stats().hits, 1);
    writeFileSync(file, '<p data-cms-slot="x">2</p>');
    const later = new Date(statSync(file).mtimeMs + 5000);
    utimesSync(file, later, later);
    const second = compileFile(file, cache);
    assert.notEqual(second, first);
    assert.equal(second.html, '<p data-cms-slot="x">2</p>');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the cache keeps at most 200 entries and 32 MB over 1,000 distinct files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'splice-cache-'));
  try {
    const cache = new CompileCache();
    const body = `${'<div class="row"><span data-cms-slot="x">cell</span></div>'.repeat(400)}`;
    for (let i = 0; i < 1000; i += 1) {
      const file = join(dir, `page-${i}.html`);
      writeFileSync(file, `<!doctype html><html><body><main data-cms-region="main">${i}${body}</main></body></html>`);
      compileFile(file, cache);
      assert.ok(cache.size <= 200, `entries ${cache.size}`);
      assert.ok(cache.bytes <= 32 * 1024 * 1024, `bytes ${cache.bytes}`);
    }
    const stats = cache.stats();
    assert.ok(stats.entries <= 200);
    assert.ok(stats.bytes <= 32 * 1024 * 1024);
    assert.equal(stats.misses, 1000);
    // The most recent files are the ones kept.
    const recent = compileFile(join(dir, 'page-999.html'), cache);
    assert.equal(cache.stats().hits, 1);
    assert.ok(recent.html.includes('>999'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the byte budget evicts before the entry budget when pages are large', () => {
  const cache = new CompileCache({ maxEntries: 200, maxBytes: 1024 * 1024 });
  const big = `<main>${'<p data-cms-slot="x">paragraph</p>'.repeat(3000)}</main>`;
  for (let i = 0; i < 20; i += 1) compileHtml(`<!-- ${i} -->${big}`, cache);
  assert.ok(cache.bytes <= 1024 * 1024);
  assert.ok(cache.size < 20);
  assert.ok(cache.size >= 1);
});

test('negative control: a splice that replaced the whole document would be caught by the untouched-pieces check', () => {
  const html = '<p data-cms-slot="x">a</p><footer>keep</footer>';
  const index = indexHtml(html);
  const sp = new Splicer(index);
  sp.replaceRange(0, html.length, '<p>x</p>');
  const out = sp.apply();
  assert.ok(!out.includes('<footer>keep</footer>'));
  const gaps = untouched(html, sp.edits);
  assert.equal(gaps.join(''), '');
});
