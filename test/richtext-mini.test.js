// Rich-text field: lazy editor chunk, pinned packages, and a sanitized description round trip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { manualChunks } from '../vite.config.js';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { loadUi } from './_jsx.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ui = await loadUi();
const { h, renderToStaticMarkup: render } = ui;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory())
      walk(full, out);
    else if (/\.(jsx?|mjs)$/.test(name))
      out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

/** Minimal tag scan, same checks as the primitive audit. */
function tags(html, name) {
  const out = [];
  const re = new RegExp(`<${name}(\\s[^>]*)?>`, 'g');
  for (const match of html.matchAll(re)) {
    const attrs = {};
    for (const attr of (match[1] || '').matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g))
      attrs[attr[1]] = attr[2] ?? '';
    out.push({ attrs, index: match.index });
  }
  return out;
}

function textOf(fragment) {
  return fragment.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, 'x').trim();
}

function audit(html) {
  const problems = [];
  const ids = tags(html, '[a-zA-Z][a-zA-Z0-9]*').map((tag) => tag.attrs.id).filter(Boolean);
  const idSet = new Set(ids);
  const dupes = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (dupes.length)
    problems.push(`duplicate ids: ${[...new Set(dupes)].join(', ')}`);
  for (const match of html.matchAll(/<button(\s[^>]*)?>([\s\S]*?)<\/button>/g)) {
    const attrs = match[1] || '';
    if (!/aria-label="[^"]+"/.test(attrs) && !/aria-labelledby=/.test(attrs) && !textOf(match[2])) {
      const id = /id="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !html.includes(`for="${id}"`))
        problems.push(`button without a name: ${attrs.slice(0, 80)}`);
    }
  }
  for (const tag of ['input', 'select', 'textarea']) {
    for (const found of tags(html, tag)) {
      if (found.attrs.type === 'hidden')
        continue;
      const named = found.attrs['aria-label'] || found.attrs['aria-labelledby'] || (found.attrs.id && html.includes(`for="${found.attrs.id}"`));
      if (!named)
        problems.push(`${tag} without a label`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant']) {
    for (const match of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
      for (const ref of match[1].split(/\s+/))
        if (!idSet.has(ref))
          problems.push(`${attr} points at a missing id ${ref}`);
    }
  }
  for (const found of tags(html, 'img'))
    if (!('alt' in found.attrs))
      problems.push('img without alt');
  for (const found of tags(html, 'svg')) {
    if (found.attrs.role === 'img' && !found.attrs['aria-label'])
      problems.push('svg role=img without a label');
    if (!found.attrs.role && found.attrs['aria-hidden'] !== 'true')
      problems.push('decorative svg not hidden');
  }
  return problems;
}

test('only the editor module imports TipTap, and the field reaches it dynamically', () => {
  const files = walk(path.join(ROOT, 'client'));
  assert.ok(files.length > 100, `scanned ${files.length} client files`);
  const tiptap = [];
  const mentions = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    if (source.includes('@tiptap'))
      tiptap.push(rel(file));
    if (source.includes('RichTextEditor.jsx'))
      mentions.push(rel(file));
    assert.doesNotMatch(source, /from\s+['"][^'"]*richtext\/RichTextEditor/, rel(file));
  }
  assert.deepEqual(tiptap, ['client/ui/richtext/RichTextEditor.jsx']);
  assert.deepEqual(mentions, ['client/ui/RichTextMini.jsx']);
  const mini = readFileSync(path.join(ROOT, 'client/ui/RichTextMini.jsx'), 'utf8');
  assert.match(mini, /import\.meta\.glob\(\s*['"]\.\/richtext\/RichTextEditor\.jsx['"]\s*\)/);
  assert.match(mini, /import\(/);
  assert.match(mini, /React\.lazy|lazy\(/);
  assert.match(mini, /<Suspense/);
});

test('manualChunks keeps TipTap in the richtext chunk and leaves panels and the entry alone', () => {
  const api = { getModuleInfo: (id) => ({ isEntry: id.endsWith('admin-index.html'), importers: [] }) };
  const rich = [
    '/work/node_modules/@tiptap/react/dist/index.js',
    '/work/node_modules/@tiptap/starter-kit/dist/index.js',
    '/work/node_modules/@tiptap/pm/dist/index.js',
    '/work/node_modules/prosemirror-view/dist/index.js',
    '/work/node_modules/orderedmap/index.js',
    '/work/node_modules/rope-sequence/dist/index.js',
    '/work/node_modules/w3c-keyname/index.js',
    '/work/node_modules/crelt/index.js',
    '/work/node_modules/linkifyjs/dist/linkify.js',
    '/work/client/ui/richtext/RichTextEditor.jsx',
    '/work/node_modules/lucide-react/dist/esm/icons/bold.js',
    '/work/node_modules/lucide-react/dist/esm/icons/list-ordered.js',
  ];
  for (const id of rich)
    assert.equal(manualChunks(id, api), 'richtext', id);
  assert.equal(manualChunks('/work/node_modules/lucide-react/dist/esm/icons/link-2.js', api), undefined);
  assert.equal(manualChunks('/work/node_modules/lucide-react/dist/esm/icons/plus.js', api), undefined);
  assert.equal(manualChunks('/work/client/panels/orders/OrdersPanel.jsx', api), 'panel-orders');
  assert.equal(manualChunks('/work/node_modules/grapesjs/dist/index.js', api), 'email-editor');
  assert.equal(manualChunks('/work/admin-index.html', api), undefined);
});

test('TipTap packages and prosemirror overrides are exact versions', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const name of ['@tiptap/react', '@tiptap/starter-kit', '@tiptap/pm']) {
    assert.equal(pkg.dependencies[name], '3.33.0', name);
    assert.equal(/[\^~]/.test(pkg.dependencies[name]), false, name);
  }
  const overrides = Object.entries(pkg.overrides);
  assert.ok(overrides.length >= 6);
  for (const [name, version] of overrides) {
    assert.equal(typeof version, 'string', name);
    assert.equal(/[\^~]/.test(version), false, name);
    assert.match(version, /^\d+\.\d+\.\d+$/, name);
  }
});

const RAW = '<p>ok</p><img src=x onerror=alert(1)><a href="javascript:alert(1)">x</a><script>alert(1)</script>';

function assertStored(value) {
  const text = String(value);
  assert.equal(text.includes('onerror'), false, text);
  assert.equal(text.toLowerCase().includes('javascript:'), false, text);
  assert.equal(/<script/i.test(text), false, text);
  assert.equal(text.includes('<p>ok</p>'), true, text);
}

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  return { Authorization: `Bearer ${data.token}`, 'Content-Type': 'application/json' };
}

test('a stored description drops script, handlers and javascript urls', async () => {
  assert.throws(() => assertStored(RAW));
  const root = mkdtempSync(path.join(tmpdir(), 'cms-richtext-'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'richtext' });
  try {
    const headers = await login(cms.base);
    const created = await fetch(`${cms.base}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Plain note', price: 10, description: RAW }),
    });
    assert.equal(created.status, 201);
    const listed = await fetch(`${cms.base}/products`, { headers });
    const products = await listed.json();
    const saved = products.find((product) => product.name === 'Plain note');
    assert.ok(saved);
    assertStored(saved.description);
  }
  finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the field renders its label and the skeleton without loading the editor', () => {
  const html = render(h(ui.RichTextMini, { label: 'Beskrivelse', value: '<p>a</p>', onChange: () => {} }));
  assert.match(html, /Beskrivelse/);
  assert.match(html, /data-fallback|role="status"|cms-skeleton/);
  assert.equal(html.includes('@tiptap'), false);
  assert.deepEqual(audit(html), []);
});
