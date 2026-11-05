// Page shell renderer: the shell comes from the extracted file, a derived page or the neutral shell; content is
// spliced into its main region; the shell's own bytes stay as they were; the head is written once; the CMS styles
// carry no specificity; and the client's published edits to the chrome show on every CMS page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompileCache, indexHtml } from '../server/html-splice.js';
import { applyHead, chromePatches, deriveShell, loadShell, noticeFragment, renderInShell, defaultRobotsForKind } from '../server/page-shell.js';
import { neutralShell } from '../server/neutral-shell.js';
import { cmsUiCss } from '../server/ui/cms-ui.css.js';
import { themeCss, themeVars } from '../server/theme-css.js';
import { injectSiteRuntimes } from '../server/site-hydrator.js';
import { cmsConfigTag, cmsRuntimeConfig } from '../server/content-runtime.js';
import { normalizeSiteSeed } from '../server/site-seed.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/shells/', import.meta.url));
const fixture = (name) => readFileSync(join(FIXTURES, name), 'utf8').split(String.fromCharCode(13) + '\n').join('\n');

function site(files) {
  const dir = mkdtempSync(join(tmpdir(), 'shell-'));
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }
  return dir;
}

/** A fixture shell with the main region marked on its content element. */
function withRegion(html) {
  return html.replace('<main id=content>', '<main id=content data-cms-region=main>').replace('<div class="content">', '<div class="content" data-cms-region="main">').replace('<main>', '<main data-cms-region="main">');
}

const seedOf = (extra = {}) => normalizeSiteSeed({ version: 2, site: { name: 'Fjellbakeriet Test', language: 'nb', locale: 'nb-NO', currency: 'NOK' }, ...extra });

const counts = (html) => {
  const index = indexHtml(html);
  const n = (test) => index.elements.filter(test).length;
  return {
    title: n((el) => el.tag === 'title'),
    description: n((el) => el.tag === 'meta' && el.attribs.name === 'description'),
    canonical: n((el) => el.tag === 'link' && el.attribs.rel === 'canonical'),
    robots: n((el) => el.tag === 'meta' && el.attribs.name === 'robots'),
    ld: n((el) => el.tag === 'script' && el.attribs.type === 'application/ld+json'),
  };
};

const HEAD = { title: 'Handlekurv | Fjellbakeriet', description: 'Din handlekurv', canonical: 'https://example.com/handlekurv', robots: 'noindex,follow', ogTags: [{ property: 'og:title', content: 'Handlekurv' }], jsonLd: [{ '@context': 'https://schema.org', '@type': 'WebPage', name: 'Kurv </script><b>' }] };

test('the shell file wins; without it the neutral shell is used', () => {
  const dir = site({ '_cms/shell.html': withRegion(fixture('quirks-malformed.html')) });
  try {
    const fromFile = renderInShell({ seed: seedOf(), publicPath: dir, body: '<p>x</p>' });
    assert.equal(fromFile.source, 'file');
    assert.match(fromFile.html, /Si hei|class=site-header/);
    const none = renderInShell({ seed: seedOf(), publicPath: join(dir, 'missing'), body: '<p>x</p>' });
    assert.equal(none.source, 'neutral');
    assert.equal(counts(none.html).title, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a shell derived from index.html is used only when the seed allows it', () => {
  const home = `<!doctype html><html lang="nb"><head><title>Hjem</title></head><body>
<header data-asoldi-section="header"><a href="/">Logo</a></header>
<nav data-asoldi-section="nav"><a href="/x">X</a></nav>
<section><h1>Welcome home</h1><p>Old home content</p></section>
<footer data-asoldi-section="footer">Footer text</footer>
</body></html>`;
  const dir = site({ 'index.html': home });
  try {
    const off = renderInShell({ seed: seedOf(), publicPath: dir, body: '<p>BODY</p>', warn: () => {} });
    assert.equal(off.source, 'neutral');
    const on = renderInShell({ seed: seedOf({ shell: { file: '_cms/shell.html', allowDerived: true } }), publicPath: dir, body: '<p>BODY</p>', warn: () => {} });
    assert.equal(on.source, 'derived');
    assert.match(on.html, /<header data-asoldi-section="header">/);
    assert.match(on.html, /<nav data-asoldi-section="nav">/);
    assert.match(on.html, /Footer text/);
    assert.doesNotMatch(on.html, /Welcome home|Old home content/);
    assert.match(on.html, /<main data-cms-region="main"><div class="cms-ui"><p>BODY<\/p><\/div><\/main>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deriveShell finds header and footer by landmark, and gives up when they are not siblings', () => {
  const plain = '<body><header>H</header><div>content</div><footer>F</footer></body>';
  assert.equal(deriveShell(plain), '<body><header>H</header>\n<main data-cms-region="main"></main>\n<footer>F</footer></body>');
  const roles = '<body><div role="banner">H</div><p>content</p><div role="contentinfo">F</div></body>';
  assert.match(deriveShell(roles), /<div role="banner">H<\/div>\n<main data-cms-region="main"><\/main>\n<div role="contentinfo">F<\/div>/);
  assert.equal(deriveShell('<body><div><header>H</header></div><p>x</p><footer>F</footer></body>'), '');
  assert.equal(deriveShell('<body><p>no landmarks</p></body>'), '');
});

test('a shell without a main region falls back to the neutral shell and warns', () => {
  const dir = site({ '_cms/shell.html': fixture('quirks-no-landmarks.html') });
  const warnings = [];
  try {
    const out = renderInShell({ seed: seedOf(), publicPath: dir, body: '<p>x</p>', warn: (message) => warnings.push(message) });
    assert.equal(out.source, 'neutral');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /data-cms-region="main"/);
    assert.deepEqual(out.warnings, warnings);
    assert.match(out.html, /data-cms-region="main"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the content goes into the main region and every other byte of the shell stays', () => {
  for (const name of ['quirks-malformed.html', 'quirks-no-landmarks.html', 'quirks-overlay-header.html']) {
    const original = fixture(name);
    const shell = original.includes('<main id=content>') ? withRegion(original) : original.replace(/<(div class="content"|main|section class="hero"|div class="content")/, '<$1 data-cms-region="main"');
    const dir = site({ '_cms/shell.html': shell });
    try {
      const index = indexHtml(shell);
      const region = index.find((el) => el.attribs['data-cms-region'] === 'main');
      if (!region) continue;
      const out = renderInShell({ seed: seedOf(), publicPath: dir, body: '<p>BODY</p>', warn: () => {} });
      assert.equal(out.source, 'file', name);
      const before = shell.slice(region.openEnd, region.innerStart);
      assert.equal(before, '');
      // The part of the shell after the main region is returned unchanged.
      assert.ok(out.html.endsWith(shell.slice(region.innerEnd)), `${name}: tail after the region is identical`);
      assert.ok(out.html.includes('<div class="cms-ui"><p>BODY</p></div>'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('the head is written once: one title, description, canonical and robots tag on every shell', () => {
  const shells = ['quirks-malformed.html', 'quirks-overlay-header.html'].map((name) => withRegion(fixture(name)));
  shells.push(`<!doctype html><html><head><title>a</title><title>b</title><meta name="description" content="x"><meta name="description" content="y"><meta name="robots" content="all"><link rel="canonical" href="/a"><link rel="canonical" href="/b"><script type="application/ld+json">{}</script></head><body><main data-cms-region="main"></main></body></html>`);
  for (const shell of shells) {
    const dir = site({ '_cms/shell.html': shell });
    try {
      const out = renderInShell({ seed: seedOf(), publicPath: dir, body: '<p>x</p>', head: HEAD, kind: 'cart' });
      const c = counts(out.html);
      assert.deepEqual({ title: c.title, description: c.description, canonical: c.canonical, robots: c.robots, ld: c.ld }, { title: 1, description: 1, canonical: 1, robots: 1, ld: 1 });
      assert.match(out.html, /<title>Handlekurv \| Fjellbakeriet<\/title>/);
      assert.doesNotMatch(out.html, /Kurv <\/script><b>/, 'JSON-LD cannot end its own script');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('applyHead keeps its signature: (html, head) -> html, on a head element or a whole document', () => {
  const head = '<head><title>old</title><meta name="description" content="old"><meta property="og:title" content="old"><meta name="twitter:card" content="x"><link rel="stylesheet" href="/a.css"></head>';
  const out = applyHead(head, { title: 'New & <b>', robots: 'index,follow' });
  assert.match(out, /<title>New &amp; &lt;b&gt;<\/title>/);
  assert.match(out, /<link rel="stylesheet" href="\/a.css">/);
  assert.doesNotMatch(out, /og:title|twitter:card|content="old"/);
  assert.equal(applyHead(head, null), head);
  const doc = applyHead(`<!doctype html><html>${head}<body><title>stay</title></body></html>`, { title: 'T' });
  assert.match(doc, /<body><title>stay<\/title><\/body>/, 'only the head is rewritten');
});

test('a missing head gets one', () => {
  const dir = site({ '_cms/shell.html': '<div data-cms-region="main"></div>' });
  try {
    const out = renderInShell({ seed: seedOf(), publicPath: dir, body: '<p>x</p>', head: { title: 'T' } });
    assert.match(out.html, /^<head><title>T<\/title><style id="cms-theme">/);
    assert.match(out.html, /<div data-cms-region="main"><div class="cms-ui"><p>x<\/p><\/div><\/div>$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('theme and component styles are added once, and the theme is escaped', () => {
  const seed = seedOf({ theme: { colors: { primary: '#112233', bg: '#ffffff' }, radius: '6px' }, brand: { name: 'X', colors: { fg: '#101010' } }, shell: { file: '_cms/shell.html', headerOffsetPx: 72 } });
  const out = renderInShell({ seed, body: '' });
  assert.equal((out.html.match(/<style id="cms-theme">/g) || []).length, 1);
  assert.equal((out.html.match(/<style id="cms-ui">/g) || []).length, 1);
  assert.match(out.html, /--cms-primary:#112233/);
  assert.match(out.html, /--cms-radius:6px/);
  assert.match(out.html, /--cms-header-offset:72px/);
  assert.match(out.html, /--cms-fg:#101010/);
  const hostile = { theme: { radius: '4px;}</style><script>alert(1)</script>', colors: { primary: 'red;}body{display:none' } } };
  const vars = themeVars(hostile);
  assert.equal(vars['--cms-radius'], undefined);
  assert.equal(vars['--cms-primary'], undefined);
  assert.doesNotMatch(themeCss(hostile), /[<>{]\s*script|<\/style/);
  assert.match(themeCss({}), /^:root\{--cms-header-offset:0px\}$/);
});

/** CSS specificity [ids, classes+attributes+pseudo-classes, types] of one selector; :where() counts nothing. */
function specificity(selector) {
  let text = selector.trim();
  // :where(...) with nested parentheses removed first.
  for (;;) {
    const at = text.indexOf(':where(');
    if (at < 0) break;
    let depth = 0;
    let end = at + 6;
    for (; end < text.length; end += 1) {
      if (text[end] === '(') depth += 1;
      if (text[end] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    text = text.slice(0, at) + text.slice(end + 1);
  }
  const ids = (text.match(/#[\w-]+/g) || []).length;
  const classes = (text.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(?:\([^)]*\))?/g) || []).length;
  const stripped = text.replace(/\[[^\]]*\]|\.[\w-]+|#[\w-]+|:{1,2}[\w-]+(?:\([^)]*\))?/g, ' ');
  const types = (stripped.match(/(?:^|[\s>+~])[a-zA-Z][\w-]*/g) || []).length;
  return [ids, classes, types];
}

test('no cms-ui selector weighs more than (0,0,1)', () => {
  const css = cmsUiCss();
  const selectors = [];
  for (const rule of css.split('}')) {
    const head = rule.split('{')[0].trim();
    if (!head) continue;
    for (const selector of head.split(/,(?![^(]*\))/)) selectors.push(selector.trim());
  }
  assert.ok(selectors.length > 15);
  for (const selector of selectors) {
    const [ids, classes, types] = specificity(selector);
    assert.ok(ids === 0 && classes === 0 && types <= 1, `${selector} weighs (${ids},${classes},${types})`);
    assert.ok(selector.startsWith(':where(.cms-ui'), `${selector} starts inside .cms-ui`);
  }
  assert.match(css, /:focus-visible\)\{outline:2px solid/);
  assert.match(css, /--cms-primary/);
  // The checker itself sees weight where there is some.
  assert.deepEqual(specificity('.cms-ui .cms-btn'), [0, 2, 0]);
  assert.deepEqual(specificity(':where(.cms-ui) button:hover'), [0, 1, 1]);
  assert.deepEqual(specificity(':where(.cms-ui .a) p'), [0, 0, 1]);
});

test('a footer edit made on the source route shows on a CMS page; a main-content edit never reaches the shell', () => {
  const shell = `<!doctype html><html><head><title>S</title></head><body>
<header><nav><a href="/" data-asoldi-text="nav.home">Hjem</a></nav></header>
<div class="promo"><h2 data-asoldi-text="promo.title">Promo demo</h2></div>
<main data-cms-region="main"><h1 data-asoldi-text="hero.title">Hero demo</h1></main>
<footer><p data-asoldi-text="footer.copy">Old footer</p></footer>
</body></html>`;
  const dir = site({ '_cms/shell.html': shell });
  const seed = seedOf({ shell: { file: '_cms/shell.html', sourceRoute: '/', chromeKeys: ['nav.home', 'footer.copy'] } });
  const patches = [
    { type: 'text', route: '/', key: 'footer.copy', value: 'Nytt bunntekst' },
    { type: 'text', route: '/', key: 'nav.home', value: 'Forside' },
    { type: 'text', route: '/', key: 'hero.title', value: 'Hero text' },
    { type: 'text', route: '/', key: 'promo.title', value: 'Promo text' },
    { type: 'text', route: '/om-oss', key: 'footer.copy', value: 'Other route' },
  ];
  try {
    const out = renderInShell({ seed, publicPath: dir, patches, body: '<p>Handlekurv</p>', kind: 'cart' });
    assert.match(out.html, /<p data-asoldi-text="footer.copy">Nytt bunntekst<\/p>/);
    assert.match(out.html, />Forside<\/a>/);
    assert.doesNotMatch(out.html, /Hero text|Promo text/);
    assert.match(out.html, /Promo demo/);
    assert.doesNotMatch(out.html, /Other route/);
    assert.match(out.html, /<body[^>]* data-asoldi-route="\/"/);
    assert.match(out.html, /<body[^>]* data-cms-shell-route="\/"/);
    assert.match(out.html, /<body[^>]* data-cms-page-kind="cart"/);
    assert.match(out.html, /<html[^>]* data-cms-ssr="1"/);
    // The same through a store that holds the published edits.
    const viaStore = renderInShell({ seed, publicPath: dir, store: { siteEdits: { readPublished: () => ({ patches }) } }, body: '' });
    assert.match(viaStore.html, /Nytt bunntekst/);
    // Without chrome keys nothing is applied.
    const noKeys = renderInShell({ seed: seedOf({ shell: { file: '_cms/shell.html', sourceRoute: '/' } }), publicPath: dir, patches, body: '' });
    assert.doesNotMatch(noKeys.html, /Nytt bunntekst/);
    assert.deepEqual(chromePatches(seed, patches).map((p) => p.key), ['footer.copy', 'nav.home', 'footer.copy']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('page.title fills its slot with escaped text', () => {
  const dir = site({ '_cms/shell.html': '<html><head></head><body><div class="banner"><h1 data-cms-slot="page.title">Demo</h1></div><main data-cms-region="main"></main></body></html>' });
  try {
    const out = renderInShell({ seed: seedOf(), publicPath: dir, body: '', pageTitle: 'Kurv <script>alert(1)</script>' });
    assert.match(out.html, /<h1 data-cms-slot="page.title">Kurv &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h1>/);
    assert.doesNotMatch(out.html, /<script>alert/);
    assert.match(out.html, /<title>Kurv &lt;script&gt;/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renderInShell on a 300 KB shell takes 5 ms or less at p95 once warm, and the cache stays bounded', () => {
  const filler = '<div class="row"><a href="/x">link</a><span>text text text text text text</span></div>\n'.repeat(3500);
  const shell = `<!doctype html><html lang="nb"><head><meta charset="utf-8"><title>Big</title><meta name="description" content="d"><link rel="stylesheet" href="/a.css"></head><body><header><nav>${filler.slice(0, 20000)}</nav></header><main data-cms-region="main"><p>demo</p></main><footer>${filler}</footer></body></html>`;
  assert.ok(shell.length > 290 * 1024 && shell.length < 330 * 1024, `shell is ${shell.length} bytes`);
  const dir = site({ '_cms/shell.html': shell });
  const seed = seedOf({ shell: { file: '_cms/shell.html', sourceRoute: '/', chromeKeys: ['k'] } });
  const cache = new CompileCache();
  const patches = [{ type: 'text', route: '/', key: 'k', value: 'v' }];
  try {
    const run = () => renderInShell({ seed, publicPath: dir, cache, patches, body: '<p>Order</p>', head: HEAD, kind: 'cart', pageTitle: 'Kurv' });
    for (let i = 0; i < 20; i += 1) run();
    // p95 of wall time, best of several rounds (a busy machine slows a round, not the work). When every round is slow
    // the CPU time per render must still show the work itself is small.
    let best = Infinity;
    let cpuPerRender = Infinity;
    for (let round = 0; round < 6 && best > 5; round += 1) {
      const times = [];
      const cpuStart = process.cpuUsage();
      for (let i = 0; i < 100; i += 1) {
        const start = process.hrtime.bigint();
        run();
        times.push(Number(process.hrtime.bigint() - start) / 1e6);
      }
      const cpu = process.cpuUsage(cpuStart);
      cpuPerRender = Math.min(cpuPerRender, (cpu.user + cpu.system) / 1000 / 100);
      times.sort((a, b) => a - b);
      best = Math.min(best, times[Math.floor(times.length * 0.95)]);
    }
    assert.ok(best <= 5 || cpuPerRender <= 2.5, `p95 ${best.toFixed(2)} ms, ${cpuPerRender.toFixed(2)} ms of CPU per render`);
    assert.ok(cache.bytes <= 32 * 1024 * 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the neutral shell is a clean themed page with one main region', () => {
  const seed = seedOf({
    brand: { name: 'Fjellbakeriet <b>', logoText: 'FB' },
    routes: { cart: '/handlekurv' },
    pages: [
      { route: '/om-oss', title: 'Om oss', kind: 'about' },
      { route: '/produkter/:slug', title: 'Produkt', kind: 'product-page' },
      { route: '/skjult', title: 'Skjult', kind: 'other', inNav: false },
    ],
  });
  const html = neutralShell(seed);
  const index = indexHtml(html);
  assert.equal(index.elements.filter((el) => el.attribs['data-cms-region'] === 'main').length, 1);
  assert.match(html, /<html lang="nb">/);
  assert.match(html, /<a href="\/om-oss">Om oss<\/a>/);
  assert.doesNotMatch(html, /produkter|Skjult/);
  assert.match(html, /<a data-cms-slot="cart.link" href="\/handlekurv">Handlekurv <span data-cms-slot="cart.count" hidden>0<\/span><\/a>/);
  assert.doesNotMatch(html, /<b>/, 'brand text is escaped');
  assert.doesNotMatch(neutralShell(seedOf()), /cart\.link/, 'no cart link without a cart route');
  assert.match(neutralShell(seedOf({ site: { language: 'en' } })), /<html lang="en">/);
  assert.doesNotMatch(neutralShell(seedOf()), /Georgia|Hjem/, 'not the old v1 template');
});

test('loadShell picks sources in order and caches the parsed shell', () => {
  const dir = site({ '_cms/shell.html': withRegion(fixture('quirks-malformed.html')) });
  const cache = new CompileCache();
  try {
    const first = loadShell({ seed: seedOf(), publicPath: dir, cache });
    const second = loadShell({ seed: seedOf(), publicPath: dir, cache });
    assert.equal(first.source, 'file');
    assert.equal(second.index, first.index);
    assert.equal(cache.stats().hits, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a shell file named outside the public folder is not read', () => {
  const dir = site({ 'inner/ok.html': '<main data-cms-region="main"></main>' });
  const outside = site({ 'secret.html': '<main data-cms-region="main">outside</main>' });
  try {
    const seed = seedOf({ shell: { file: 'inner/../../x/secret.html' } });
    const loaded = loadShell({ seed, publicPath: join(dir, 'inner'), warn: () => {} });
    assert.equal(loaded.source, 'neutral');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('notices escape what they are given, so a reflected code cannot become markup', () => {
  const cases = JSON.parse(readFileSync(join(FIXTURES, '..', 'xss', 'query.json'), 'utf8')).cases.filter((c) => c.expect === 'escaped');
  assert.ok(cases.length >= 3);
  const dir = site({ '_cms/shell.html': '<html><head></head><body><main data-cms-region="main"></main></body></html>' });
  try {
    for (const c of cases) {
      const out = renderInShell({ seed: seedOf(), publicPath: dir, body: noticeFragment(`Kode ${c.value} er ugyldig`, { tone: 'error' }) });
      const index = indexHtml(out.html);
      assert.equal(index.elements.filter((el) => ['script', 'svg', 'img'].includes(el.tag)).length, 0, c.id);
      const notice = index.find((el) => String(el.attribs.class || '').includes('cms-notice'));
      assert.ok(notice.attribs.role === 'alert');
      assert.ok(Object.keys(notice.attribs).every((name) => !name.startsWith('on')));
      assert.ok(out.html.includes('&lt;') || !c.value.includes('<'), c.id);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('robots defaults follow the page kind', () => {
  assert.equal(defaultRobotsForKind('product-page'), 'index,follow');
  assert.equal(defaultRobotsForKind('cart'), 'noindex,follow');
  assert.equal(defaultRobotsForKind('404'), 'noindex');
  assert.equal(defaultRobotsForKind('booking'), 'index,follow');
  assert.equal(defaultRobotsForKind('landing'), 'index,follow');
});

test('the runtime config tag is injected once, before the content runtime, and only when asked for', () => {
  const page = '<html><body><p>x</p></body></html>';
  const config = cmsRuntimeConfig(seedOf({ routes: { cart: '/handlekurv', product: '/produkter/:slug' } }), { ssr: true });
  const withConfig = injectSiteRuntimes(page, { cmsConfig: config });
  const at = (text) => withConfig.indexOf(text);
  assert.ok(at('window.__CMS__') > 0 && at('window.__CMS__') < at('content-runtime.js?v=6'));
  assert.match(withConfig, /window\.__CMS__=\{"routes":\{"product":"\/produkter\/:slug","cart":"\/handlekurv"\}|window\.__CMS__=\{"routes":\{"cart"/);
  assert.equal(injectSiteRuntimes(withConfig, { cmsConfig: config }), withConfig, 'a second call adds nothing');
  const without = injectSiteRuntimes(page);
  assert.doesNotMatch(without, /__CMS__/);
  assert.match(without, /content-runtime\.js\?v=6" defer/);
  assert.equal(cmsConfigTag({}), '');
  assert.equal(cmsRuntimeConfig(normalizeSiteSeed({ version: 1 })), null);
  const hostile = cmsConfigTag({ routes: { cart: '/a</script><script>alert(1)</script>' }, locale: 'nb-NO' });
  assert.doesNotMatch(hostile, /<\/script><script>/);
});

test('negative control: an unconstrained selector would be caught by the specificity check', () => {
  assert.ok(specificity('.cms-btn')[1] > 0);
  assert.ok(specificity('.cms-ui button')[1] > 0);
});

test('a shell without a <head> start tag still gets exactly one title, description, canonical and robots', () => {
  const dir = site({
    '_cms/shell.html': '<!doctype html><html><title>Old</title><meta name=description content=old><link rel=canonical href=https://example.com/old><meta name=robots content=index><body><header>H</header><main data-cms-region=main>x</main><footer>F</footer></body></html>',
  });
  try {
    const { html } = renderInShell({ seed: seedOf(), publicPath: dir, body: '<p>in</p>', head: { title: 'New', description: 'D', canonical: 'https://example.com/new', robots: 'noindex,follow' } });
    const index = indexHtml(html);
    const count = (test) => index.findAll(test).length;
    assert.equal(count((el) => el.tag === 'title'), 1);
    assert.equal(count((el) => el.tag === 'meta' && el.attribs.name === 'description'), 1);
    assert.equal(count((el) => el.tag === 'link' && el.attribs.rel === 'canonical'), 1);
    assert.equal(count((el) => el.tag === 'meta' && el.attribs.name === 'robots'), 1);
    assert.ok(html.includes('<header>H</header>') && html.includes('<footer>F</footer>'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a derived shell is parsed once per index.html version, then reused', () => {
  const home = `<!doctype html><html><head><title>t</title></head><body><header>H</header><main>${'<p>lorem ipsum dolor sit amet</p>'.repeat(9000)}</main><footer>F</footer></body></html>`;
  const dir = site({ 'index.html': home });
  try {
    const seed = seedOf({ shell: { file: '_cms/shell.html', allowDerived: true } });
    const cache = new CompileCache();
    const first = loadShell({ seed, publicPath: dir, cache });
    assert.equal(first.source, 'derived');
    const second = loadShell({ seed, publicPath: dir, cache });
    assert.equal(second.index, first.index, 'the same parsed shell');
    assert.equal(cache.stats().misses, 1);
    for (let i = 0; i < 15; i += 1) renderInShell({ seed, publicPath: dir, body: '<p>x</p>', cache });
    assert.equal(cache.stats().misses, 1, 'fifteen renders, still one parse');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a derived shell is not read again while index.html keeps its modification time', () => {
  const home = (mark) => `<!doctype html><html><head><title>t</title></head><body><header>H</header><main>m</main><footer>${mark}</footer></body></html>`;
  const dir = site({ 'index.html': home('OLDFOOT') });
  try {
    const seed = seedOf({ shell: { file: '_cms/shell.html', allowDerived: true } });
    const cache = new CompileCache();
    const fixed = new Date(1700000000000);
    utimesSync(join(dir, 'index.html'), fixed, fixed);
    const before = statSync(join(dir, 'index.html'));
    assert.ok(renderInShell({ seed, publicPath: dir, body: 'x', cache }).html.includes('OLDFOOT'));
    writeFileSync(join(dir, 'index.html'), home('NEWFOOT'));
    utimesSync(join(dir, 'index.html'), before.atime, before.mtime);
    assert.ok(renderInShell({ seed, publicPath: dir, body: 'x', cache }).html.includes('OLDFOOT'), 'served from the cached parse');
    const later = new Date(before.mtimeMs + 5000);
    utimesSync(join(dir, 'index.html'), later, later);
    assert.ok(renderInShell({ seed, publicPath: dir, body: 'x', cache }).html.includes('NEWFOOT'), 'a new modification time is read again');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a shell without html and head start tags keeps its doctype first and its head tags in the head', () => {
  const HEAD = { title: 'New', description: 'D', canonical: 'https://example.com/x', robots: 'noindex,follow' };
  const shells = [
    '\n<!DOCTYPE html>\n<title>Old</title><meta name="description" content="old"><main data-cms-region="main">demo</main>',
    '\ufeff<!DOCTYPE html><title>Old</title><main data-cms-region="main">demo</main>',
    '<!-- built --><!DOCTYPE html><title>Old</title><main data-cms-region="main">demo</main>',
  ];
  for (const shell of shells) {
    const dir = site({ '_cms/shell.html': shell });
    try {
      const html = renderInShell({ seed: seedOf({ shell: { file: '_cms/shell.html' } }), publicPath: dir, body: '<p>B</p>', head: HEAD, cache: new CompileCache(), warn: () => {} }).html;
      assert.ok(html.toLowerCase().indexOf('<!doctype') < html.indexOf('<head>'), 'the doctype comes before the head');
      assert.equal((html.match(/<title>/g) || []).length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const dir = site({ '_cms/shell.html': '<!DOCTYPE html><html><title>Old</title>Hello <main data-cms-region="main">demo</main></html>' });
  try {
    const html = renderInShell({ seed: seedOf({ shell: { file: '_cms/shell.html' } }), publicPath: dir, body: '<p>B</p>', head: HEAD, cache: new CompileCache(), warn: () => {} }).html;
    assert.ok(html.indexOf('</head>') < html.indexOf('Hello'), 'loose text starts the body, after the head');
    assert.ok(html.indexOf('<title>New</title>') < html.indexOf('Hello'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('published chrome edits that remove the main region leave the page rendered in the shell as it was', () => {
  const shell = '<!doctype html><html><head><title>x</title></head><body><div data-asoldi-text="wrap"><header>H</header><main data-cms-region="main">demo</main><footer data-asoldi-text="foot">F</footer></div></body></html>';
  const seed = seedOf({ shell: { file: '_cms/shell.html', sourceRoute: '/', chromeKeys: ['wrap', 'foot'] } });
  for (const patch of [{ type: 'remove', key: 'wrap', route: '/' }, { type: 'text', key: 'wrap', value: 'oops', route: '/' }]) {
    const dir = site({ '_cms/shell.html': shell });
    try {
      const out = renderInShell({ seed, publicPath: dir, body: '<p>BODY</p>', patches: [patch], cache: new CompileCache(), warn: () => {} });
      assert.ok(out.html.includes('BODY'));
      assert.ok(out.warnings.some((w) => w.includes('removed')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const dir = site({ '_cms/shell.html': shell });
  try {
    const out = renderInShell({ seed, publicPath: dir, body: '<p>BODY</p>', patches: [{ type: 'text', key: 'foot', value: 'Ny fot', route: '/' }], cache: new CompileCache(), warn: () => {} });
    assert.ok(out.html.includes('Ny fot') && out.html.includes('BODY'), 'a footer edit still applies');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
