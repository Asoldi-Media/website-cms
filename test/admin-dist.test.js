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
