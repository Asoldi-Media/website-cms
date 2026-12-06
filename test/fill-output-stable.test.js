// Filled pages stay byte for byte what they were when these snapshots were written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clearCompileCache, compileCacheStats } from '../server/html-splice.js';
import { HEAD, SNAPSHOT_BYTES, outputCases, renderCase } from './fill-output-cases.js';
import { applyHead } from '../server/seo-head.js';
import { padHtml } from '../scripts/perf-fill-check.mjs';

const DIR = fileURLToPath(new URL('./fixtures/fill-snapshots/', import.meta.url));
const snapshot = (name) => readFileSync(`${DIR}${name}.html`, 'utf8');

test('each stamped shell and each speed-check page matches its snapshot', () => {
  const cases = outputCases();
  assert.equal(cases.length, 48);
  for (const entry of cases) {
    assert.equal(renderCase(entry), snapshot(entry.name), entry.name);
  }
});

test('when, related fragments, compare prices and odd heads match the earlier fill', () => {
  const text = (name) => snapshot(name);
  assert.doesNotMatch(text('when-product-name'), /hidden/);
  assert.doesNotMatch(text('when-page-title'), /hidden/);
  assert.doesNotMatch(text('when-cart-link'), /hidden/);
  assert.match(text('when-cart-count'), /data-cms-when="sell" hidden>0</);
  assert.doesNotMatch(text('when-related'), /product\.related"[^>]*hidden/);
  assert.match(text('when-listing-empty'), /listing\.empty" data-cms-when="all" hidden>/);
  assert.match(text('when-pinned-missing'), /data-cms-item="product:gone" data-cms-when="all" hidden></);
  assert.match(text('when-related-fragment'), /data-cms-slot="cart\.count">4</);
  assert.match(text('compare-price-badge'), /Før 499,-/);
  assert.match(text('head-cdata'), /<!\[CDATA\[ x > <body> ]]>/);
  assert.match(text('head-body-before-head'), /<title>Old<\/title><body>/);
  assert.match(text('head-html-in-body'), /<div><html><title>/);
  assert.doesNotMatch(text('head-nested-head'), /content="o"/);
});

test('fill snapshots are plain html and stay under 2 MB', () => {
  const names = readdirSync(DIR).filter((name) => name.endsWith('.html'));
  assert.deepEqual(names.sort(), outputCases().map((entry) => `${entry.name}.html`).sort());
  let total = 0;
  for (const name of names) {
    const bytes = statSync(`${DIR}${name}`).size;
    total += bytes;
    const text = readFileSync(`${DIR}${name}`);
    assert.equal(text.includes(0), false, name);
  }
  assert.ok(total < 2 * 1024 * 1024, `${total} bytes`);
  assert.equal(SNAPSHOT_BYTES, 40 * 1024);
});

test('a head edit on a padded page does not parse the body into the cache', () => {
  const product = outputCases().find((entry) => entry.name === 'product');
  const padded = padHtml(product.html, SNAPSHOT_BYTES);
  assert.ok(Buffer.byteLength(padded) >= SNAPSHOT_BYTES);
  clearCompileCache();
  applyHead(padded, HEAD);
  // A full-page index is at least two bytes of cache per source character.
  assert.ok(compileCacheStats().bytes < padded.length, `cached ${compileCacheStats().bytes} bytes of a ${padded.length} character page`);
});
