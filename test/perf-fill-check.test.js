// The fill-speed check: percentile and page padding are pure, and a tiny in-process run
// proves the script still serves filled pages. The 500 ms release limit is not asserted here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyHasFilledSlot, padHtml, percentile, run } from '../scripts/perf-fill-check.mjs';

const oneToTwenty = Array.from({ length: 20 }, (_value, index) => index + 1);

test('percentile is nearest-rank on a small array', () => {
  const values = [4, 1, 3, 2];
  assert.equal(percentile(values, 50), 2);
  assert.deepEqual(values, [4, 1, 3, 2], 'the input is not sorted in place');
  assert.equal(percentile([10, 20, 30, 40], 25), 10);
  assert.equal(percentile([10, 20, 30, 40], 75), 30);
  assert.equal(percentile(oneToTwenty, 95), 19);
  assert.equal(percentile(oneToTwenty, 100), 20);
  assert.equal(percentile(oneToTwenty, 0), 1);
  assert.equal(percentile(Array.from({ length: 100 }, (_value, index) => index + 1), 7), 7);
  assert.equal(percentile([8], 0), 8);
  assert.equal(percentile([8], 100), 8);
  assert.throws(() => percentile([], 95), /empty/);
});

test('padHtml hits an exact UTF-8 length with one comment and never shrinks', () => {
  const html = '<p>ø</p></body><p>tail</p>';
  assert.equal(Buffer.byteLength(html), html.length + 1, 'ø is one character and two UTF-8 bytes');
  const target = Buffer.byteLength(html) + 24;
  const padded = padHtml(html, target);
  assert.equal(Buffer.byteLength(padded), target);
  assert.equal(padded.length, html.length + 24, 'the comment is ASCII, so the byte gap is the same number of characters');
  const commentAt = padded.indexOf('<!--');
  const bodyAt = padded.indexOf('</body>');
  assert.ok(commentAt !== -1 && commentAt < bodyAt);
  assert.equal(padded.slice(bodyAt), '</body><p>tail</p>');
  assert.equal(padded.slice(commentAt, bodyAt).endsWith('-->'), true);
  assert.equal(padded.includes('<!--', commentAt + 4), false, 'one comment');

  const fragment = '<p>ø</p>';
  const grown = padHtml(fragment, Buffer.byteLength(fragment) + 11);
  assert.equal(Buffer.byteLength(grown), Buffer.byteLength(fragment) + 11);
  assert.ok(grown.startsWith(fragment));
  assert.ok(grown.endsWith('-->'));
  assert.equal(grown.includes('</body>'), false);

  assert.equal(padHtml(html, 4), html);
  assert.equal(padHtml(html, Buffer.byteLength(html)), html);
});

test('padHtml adds many elements and no data-cms attributes', () => {
  const shell = '<body><h1 data-cms-slot="product.name">Demo</h1></body>';
  const prefix = shell.slice(0, shell.lastIndexOf('</body>'));
  const target = Buffer.byteLength(shell) + 2500;
  const padded = padHtml(shell, target);
  assert.equal(Buffer.byteLength(padded), target);
  assert.ok(padded.startsWith(prefix));
  assert.ok(padded.endsWith('</body>'));
  const added = padded.slice(prefix.length, padded.lastIndexOf('</body>'));
  const tags = added.match(/</g) || [];
  assert.ok(tags.length >= 16, `padding added ${tags.length} tags`);
  assert.equal(added.includes('data-cms'), false);
  assert.equal(padded.includes('data-cms-slot="product.name">Demo'), true);
});

test('a page body without the filled slot fails the check', () => {
  const name = 'Cedar Bowl';
  const unfilled = `<!doctype html><html><head><title>${name}</title><meta property="og:title" content="${name}"></head><body><h1 data-cms-slot="product.name">Demo Product Name</h1></body></html>`;
  assert.equal(bodyHasFilledSlot(unfilled, 'product.name', name), false);
  const loose = `<html data-cms-ssr="1"><head><title>Other</title></head><body><p>${name}</p></body></html>`;
  assert.equal(bodyHasFilledSlot(loose, 'product.name', name), false);
  const noMark = `<html><head><title>Other</title></head><body><h1 data-cms-slot="product.name">${name}</h1></body></html>`;
  assert.equal(bodyHasFilledSlot(noMark, 'product.name', name), false);
  const filled = `<html lang="nb" data-cms-ssr="1"><head><title>${name}</title><meta property="og:title" content="${name}"></head><body><h1 data-cms-slot="product.name">${name}</h1></body></html>`;
  assert.equal(bodyHasFilledSlot(filled, 'product.name', name), true);
});

test('a short in-process run returns 200 and filled content for every page kind', { timeout: 120_000 }, async () => {
  const result = await run({ concurrency: 2, rounds: 1, sizeKb: 20, limitMs: 60_000 });
  const kinds = ['product', 'product-listing', 'blog-post', 'blog-listing', 'menu'];
  assert.equal(result.ok, true);
  assert.deepEqual(result.pages.map((page) => `${page.kind} ${page.line}`), kinds.flatMap((kind) => [`${kind} warm`, `${kind} cold`]));
  for (let i = 0; i < result.pages.length; i += 2) {
    const warm = result.pages[i];
    const cold = result.pages[i + 1];
    assert.equal(warm.elements, cold.elements, warm.kind);
    assert.ok(warm.elements >= 8, warm.kind);
  }
  for (const page of result.pages) {
    assert.equal(page.status, 200, `${page.kind} ${page.line}`);
    assert.equal(page.filled, true, `${page.kind} ${page.line}`);
    assert.equal(page.verdict, 'pass', page.reason || `${page.kind} ${page.line}`);
    assert.equal(page.requests, 2, `${page.kind} ${page.line}`);
    if (page.line === 'cold') assert.equal(page.cacheHits, 0, `${page.kind} cold`);
  }
});
