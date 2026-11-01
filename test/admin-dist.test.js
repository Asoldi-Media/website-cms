import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'admin-dist');
const html = readFileSync(path.join(DIST, 'index.html'), 'utf8');
const assets = readdirSync(path.join(DIST, 'assets'));
const asset = (src) => path.join(DIST, src.replace(/^\/admin\//, ''));

test('the built admin is Norwegian, private and loads at most 300 KB of JavaScript first', () => {
  assert.match(html, /<html lang="nb">/);
  assert.match(html, /<meta name="robots" content="noindex,nofollow"/);
  const initial = [...html.matchAll(/<(?:script[^>]+src|link[^>]+rel="modulepreload"[^>]+href)="([^"]+\.js)"/g)].map((m) => m[1]);
  assert.ok(initial.length >= 1);
  let bytes = 0;
  for (const src of initial) {
    assert.ok(existsSync(asset(src)), `${src} exists`);
    bytes += statSync(asset(src)).size;
  }
  assert.ok(bytes <= 300 * 1024, `first load is ${(bytes / 1024).toFixed(1)} KB`);
  assert.doesNotMatch(html, /email-editor|panel-/, 'no panel or editor chunk is preloaded');
  for (const href of [...html.matchAll(/href="(\/admin\/assets\/[^"]+)"/g)].map((m) => m[1])) assert.ok(existsSync(asset(href)), `${href} exists`);
});

test('each panel area and the email editor are their own chunks; only the email panel imports the editor', () => {
  for (const area of ['home', 'orders', 'products', 'shop', 'blog', 'marketing', 'site', 'analytics', 'settings']) {
    assert.ok(assets.some((name) => name.startsWith(`panel-${area}-`) && name.endsWith('.js')), `panel-${area} chunk`);
  }
  const editor = assets.find((name) => /^email-editor-.*\.js$/.test(name));
  assert.ok(editor, 'email-editor chunk');
  const importers = assets.filter((name) => name.endsWith('.js') && name !== editor && readFileSync(path.join(DIST, 'assets', name), 'utf8').includes(editor));
  assert.equal(importers.length, 1, importers.join(', '));
  assert.ok(importers[0].startsWith('panel-marketing-'), importers[0]);
});

/** Selectors of every rule outside @keyframes in a stylesheet. */
async function selectorsOf(css) {
  const { default: postcss } = await import('postcss');
  const list = [];
  postcss.parse(css).walkRules((rule) => {
    if (!(rule.parent?.type === 'atrule' && /keyframes$/i.test(rule.parent.name))) list.push(...rule.selectors);
  });
  return list;
}

const SCOPE = ':where(.cms-admin-scope)';

test('admin-dist/client-cms.css (the ./ClientCMS export\'s stylesheet) is scoped to the admin and is not linked from the SPA', async () => {
  const css = readFileSync(path.join(DIST, 'client-cms.css'), 'utf8');
  const selectors = await selectorsOf(css);
  assert.ok(selectors.length > 200, `${selectors.length} selectors`);
  const unscoped = selectors.filter((s) => !s.startsWith(SCOPE));
  // Only the design tokens are global, and their names are the admin's own (--cms-* on :root, .cms-* helpers).
  for (const selector of unscoped) assert.match(selector, /^(:root|\.cms-[a-z-]+(:[a-z-]+)?)$/, selector);
  for (const cls of ['bg-surface', 'bg-overlay', 'bg-canvas', 'border-subtle', 'text-muted', 'rounded-cms', 'shadow-cms', 'font-cms', 'text-accent-strong']) {
    assert.ok(selectors.includes(`${SCOPE} .${cls}`), `${cls} is defined`);
  }
  // Tailwind's base styles are scoped too: html becomes the scope itself, nothing bare remains.
  assert.ok(selectors.includes(SCOPE));
  assert.ok(selectors.includes(`${SCOPE} body`));
  for (const bare of ['html', 'body', '*', '.hidden', '.flex', '.bg-accent']) assert.ok(!selectors.includes(bare), `bare ${bare}`);
  assert.doesNotMatch(html, /client-cms\.css/, 'the /admin SPA keeps its own unscoped stylesheet');
});

test('client-cms.css defines every theme class the shell and the design system use (rebuild admin-dist after changing them)', async () => {
  const selectors = await selectorsOf(readFileSync(path.join(DIST, 'client-cms.css'), 'utf8'));
  const THEME = /^(?:[a-z0-9-]+:)*-?(?:bg|text|border(?:-[trblxy])?|rounded(?:-[trblse]{1,2})?|shadow|font|ring(?:-offset)?|divide|outline|from|via|to|fill|stroke|placeholder|decoration|caret)-(?:canvas|surface(?:-2)?|fg|muted|subtle|strong|accent(?:-(?:strong|contrast|soft|text))?|(?:success|warning|danger|info)(?:-(?:soft|text))?|neutral-(?:soft|text)|overlay|cms(?:-sm|-raised)?)(?:\/\d+)?$/;
  const escape = (cls) => cls.replace(/[:/.[\]&>]/g, (c) => `\\${c}`);
  const defined = (cls) => {
    const needle = `.${escape(cls)}`;
    return selectors.some((s) => {
      for (let i = s.indexOf(needle); i >= 0; i = s.indexOf(needle, i + 1)) if (!/[\w-]/.test(s[i + needle.length] || '')) return true;
      return false;
    });
  };
  const client = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'client');
  const used = new Set();
  for (const dir of ['app', 'ui']) {
    for (const name of readdirSync(path.join(client, dir)).filter((n) => /\.jsx?$/.test(n))) {
      const source = readFileSync(path.join(client, dir, name), 'utf8');
      for (const m of source.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)) {
        for (const token of (m[1] ?? m[2] ?? m[3]).split(/[\s{}$]+/)) if (THEME.test(token)) used.add(token);
      }
    }
  }
  assert.ok(used.size > 30, `${used.size} theme classes found`);
  const missing = [...used].filter((cls) => !defined(cls));
  assert.deepEqual(missing, [], `missing in client-cms.css: ${missing.join(' ')}`);
});
