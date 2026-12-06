// The one sanitizer: an allow-list. 60+ XSS vectors (the OWASP filter-evasion classes) yield no executable markup,
// the safe controls survive, and the output is stable when sanitized again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Parser } from 'htmlparser2';
import {
  INLINE_PROFILE,
  RICH_PROFILE,
  TEXT_PROFILE,
  createSanitizer,
  esc,
  htmlToText,
  reflect,
  renderBlocks,
  richText,
  safeLocalPath,
  safeUrl,
  sanitizeInline,
  sanitizePulled,
  sanitizeRich,
  sanitizeText,
} from '../server/sanitize.js';

const XSS = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/xss/vectors.json', import.meta.url)), 'utf8'));
const QUERY = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/xss/query.json', import.meta.url)), 'utf8'));

/** More payloads: the classic evasion forms, encoded and malformed. */
const EXTRA = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/shells/stamped/xss-extra.json', import.meta.url)), 'utf8')).vectors.map((v) => v.payload);

const VECTORS = [...XSS.vectors.map((v) => ({ id: v.id, payload: v.payload })), ...EXTRA.map((payload, i) => ({ id: `extra-${i + 1}`, payload }))];

const ALLOWED_TAGS = new Set(RICH_PROFILE.tags);

/** Every element and attribute of `html` is on the allow-list and every URL is safe. Returns the problems found. */
function problems(html, { tags = ALLOWED_TAGS, attributes = RICH_PROFILE.attributes } = {}) {
  const found = [];
  const parser = new Parser({
    onopentag(name, attribs) {
      if (!tags.has(name)) found.push(`tag <${name}>`);
      for (const [attr, value] of Object.entries(attribs)) {
        if (!(attributes[name] || []).includes(attr)) found.push(`attribute ${name}[${attr}]`);
        if (attr === 'href' || attr === 'src') {
          const schemes = name === 'img' ? ['http', 'https'] : undefined;
          if (!safeUrl(value, schemes ? { schemes } : undefined)) found.push(`url ${attr}=${value}`);
          if (/^[\s\u0000- ]*(?:javascript|vbscript|data):/i.test(value.replace(/[\t\n\r]/g, ''))) found.push(`scheme in ${attr}`);
        }
      }
    },
  });
  parser.write(html);
  parser.end();
  if (/<\s*(?:script|iframe|svg|math|object|embed|style|link|meta|base|form)/i.test(html)) found.push('raw executable text');
  return found;
}

test('there are at least 60 vectors', () => {
  assert.ok(VECTORS.length >= 60, `${VECTORS.length} vectors`);
  assert.equal(new Set(VECTORS.map((v) => v.id)).size, VECTORS.length);
});

for (const vector of VECTORS) {
  test(`vector ${vector.id}: no executable markup, and sanitizing again changes nothing`, () => {
    const once = sanitizeRich(vector.payload);
    assert.deepEqual(problems(once), [], `output: ${once}`);
    assert.equal(sanitizeRich(once), once, 'idempotent');
    // Inside surrounding safe markup the result is just as safe (an unclosed svg or script may swallow what follows it).
    const wrapped = sanitizeRich(`<p>before</p>${vector.payload}<p>after</p>`);
    assert.deepEqual(problems(wrapped), [], `output: ${wrapped}`);
    assert.match(wrapped, /<p>before<\/p>/);
  });
}

test('safe markup survives', () => {
  for (const control of XSS.controls) {
    const out = sanitizeRich(control.payload);
    for (const keep of control.mustKeep) assert.ok(out.includes(keep), `${control.id}: ${keep} in ${out}`);
    assert.deepEqual(problems(out), []);
  }
  const rich = '<h2>Tittel</h2><p>Tekst med <strong>fet</strong>, <em>kursiv</em> og <a href="mailto:post@example.com">e-post</a> / <a href="tel:+4712345678">telefon</a>.</p><ul><li>a</li></ul><ol><li>b</li></ol><blockquote>sitat</blockquote><table><thead><tr><th>x</th></tr></thead><tbody><tr><td>y</td></tr></tbody></table><hr><figure><img src="https://example.com/a.jpg" alt="A"><figcaption>c</figcaption></figure>';
  assert.equal(sanitizeRich(rich).replace(/ \/>/g, '>'), rich);
});

test('headings are limited to h2 to h4 and the page keeps one h1', () => {
  assert.equal(sanitizeRich('<h1>a</h1><h5>b</h5><h6>c</h6><h3>d</h3>'), '<h2>a</h2><h4>b</h4><h4>c</h4><h3>d</h3>');
});

test('an image without a usable source is dropped, links without one keep their text', () => {
  assert.equal(sanitizeRich('<p>a<img src="javascript:alert(1)">b</p>'), '<p>ab</p>');
  assert.equal(sanitizeRich('<p><img alt="x"></p>'), '<p></p>');
  assert.equal(sanitizeRich('<a href="javascript:alert(1)">text</a>'), '<a>text</a>');
  assert.equal(sanitizeRich('<img src="/media/a.png" alt="ok">'), '<img src="/media/a.png" alt="ok" />');
  assert.equal(sanitizeRich('<img src="mailto:a@example.com">'), '', 'only http(s) and relative images');
});

test('the content of script, style, svg and similar elements is dropped, not shown as text', () => {
  const out = sanitizeRich('<p>a</p><script>steal()</script><style>.x{}</style><svg><text>svgtext</text></svg><iframe>frametext</iframe><p>b</p>');
  assert.ok(!/steal|\.x|svgtext/.test(out), out);
  assert.match(out, /<p>a<\/p>/);
  assert.match(out, /<p>b<\/p>/);
});

test('inline and text profiles are narrower', () => {
  assert.equal(sanitizeInline('<p>a <strong>b</strong> <a href="/x">c</a><img src="/a.png"></p>'), 'a <strong>b</strong> <a href="/x">c</a>');
  assert.equal(sanitizeText('<b>fet</b> "quoted" & <script>x()</script>'), 'fet &quot;quoted&quot; &amp; ');
  const textOnly = createSanitizer(TEXT_PROFILE);
  assert.equal(textOnly('<p>a<b>b</b></p>'), 'ab');
  const custom = createSanitizer({ tags: ['p', 'a'], attributes: { a: ['href'] } });
  assert.equal(custom('<p>a</p><h2>b</h2><a href="/x" title="t">c</a>'), '<p>a</p>b<a href="/x">c</a>');
  assert.deepEqual(INLINE_PROFILE.tags.filter((tag) => !RICH_PROFILE.tags.includes(tag)), []);
});

test('safeUrl accepts http(s), mailto, tel and relative URLs and refuses the rest', () => {
  for (const ok of ['https://example.com/a?b=1', 'http://example.com', '/a/b', 'a/b', '#top', '?q=1', 'mailto:a@example.com', 'tel:+4712345678', '/path:with:colons']) {
    assert.equal(safeUrl(ok), ok, ok);
  }
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:alert(1)', '&#106;avascript:alert(1)', '%6Aavascript:alert(1)', 'jav&#x09;ascript:x', 'data:text/html,<b>', 'vbscript:x', '//evil.example', '\\\\evil.example', 'file:///etc/passwd', 'ftp://example.com', '', '   ', 'x:y']) {
    assert.equal(safeUrl(bad), '', bad);
  }
  assert.equal(safeUrl('/a', { relative: false }), '');
  assert.equal(safeUrl('mailto:a@example.com', { schemes: ['https'] }), '');
});

test('safeLocalPath keeps same-site paths only', () => {
  const rejected = QUERY.cases.filter((c) => c.expect === 'no-redirect-to-value');
  assert.ok(rejected.length >= 3);
  for (const c of rejected) assert.equal(safeLocalPath(c.value, '/handlekurv'), '/handlekurv', c.id);
  assert.equal(safeLocalPath('/produkter/x?a=1#b'), '/produkter/x?a=1#b');
  assert.equal(safeLocalPath('/%2F%2Fevil.example'), '/');
  assert.equal(safeLocalPath('/\\evil.example'), '/');
  assert.equal(safeLocalPath('/a\nb'), '/');
  assert.equal(safeLocalPath('', '/x'), '/x');
});

test('esc and reflect turn request values into text', () => {
  assert.equal(esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(esc(null), '');
  for (const c of QUERY.cases.filter((x) => x.expect === 'escaped')) {
    const out = reflect(c.value);
    assert.ok(!/[<>"']/.test(out), c.id);
  }
  assert.equal(reflect('a'.repeat(300)).length, 120 + 0 * 1);
  assert.ok(!/[\u0000-\u001f]/.test(reflect('a\u0000b\nc')));
});

test('richText turns plain text into escaped paragraphs and sanitizes markup', () => {
  assert.equal(richText('Hei <3 deg\nlinje to\n\nNy avsnitt & mer'), '<p>Hei &lt;3 deg<br>linje to</p><p>Ny avsnitt &amp; mer</p>');
  assert.equal(richText('<p>ok</p><script>x()</script>'), '<p>ok</p>');
  assert.equal(richText('   '), '');
  assert.equal(richText(undefined), '');
});

test('renderBlocks keeps text, html and image blocks and drops the rest', () => {
  const out = renderBlocks([
    { type: 'text', text: '<p>one</p><script>x()</script>' },
    { type: 'image', url: '/media/a.jpg', alt: 'A "quoted" <b>' },
    { type: 'image', url: 'javascript:alert(1)', alt: 'bad' },
    { type: 'embed', html: '<iframe src="https://evil.example"></iframe>' },
    { type: 'html', html: '<h1>big</h1>' },
    null,
    'text',
  ]);
  assert.equal(out, '<p>one</p>\n<figure><img src="/media/a.jpg" alt="A &quot;quoted&quot; &lt;b&gt;"></figure>\n<h2>big</h2>');
  assert.equal(renderBlocks(undefined), '');
  assert.equal(renderBlocks([{ type: 'heading', level: 2, text: 'Tegn <x>' }, { type: 'heading', level: 3, text: 'Mer' }]), '<h2>Tegn &lt;x&gt;</h2>\n<h3>Mer</h3>');
});

test('a pulled post keeps the rich markup a client edit keeps, plus rel on a link', () => {
  const edited = '<p>Linje en<br>Linje to</p><h4>Underoverskrift</h4><table><tbody><tr><td>Pris</td><td>500</td></tr></tbody></table><p><b>Viktig</b> <i>info</i></p>';
  assert.equal(sanitizePulled(edited), sanitizeRich(edited));
  const linked = '<p><a href="https://partner.example/x" rel="nofollow opener">x</a></p>';
  assert.match(sanitizePulled(linked), /rel="nofollow"/);
  assert.equal(sanitizePulled(linked).includes('opener'), false);
  assert.equal(sanitizeRich(linked).includes('rel='), false);
});

test('htmlToText gives plain text', () => {
  assert.equal(htmlToText('<p>Hei &amp; <b>velkommen</b></p><script>x()</script>\n<p>deg</p>'), 'Hei & velkommen deg');
});

test('negative control: a sanitizer that only stripped script tags would fail this check', () => {
  const naive = (html) => html.replace(/<script[\s\S]*?<\/script>/gi, '');
  const failing = VECTORS.filter((v) => problems(naive(v.payload)).length > 0);
  assert.ok(failing.length >= 40, `${failing.length} vectors get through a script-only filter`);
  assert.ok(problems('<p onclick="x">a</p>').length > 0, 'the checker flags an event handler');
  assert.ok(problems('<a href="javascript:alert(1)">a</a>').length > 0, 'and a javascript URL');
});
