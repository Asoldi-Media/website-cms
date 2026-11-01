// The shell and XSS fixtures (synthetic, copied in from the site creator) load, their labels point at real nodes,
// the contract HTML check reads even malformed markup, and no fixture points at files outside this package.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCmsHtmlCompatibility } from '../server/capabilities.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const read = (rel) => readFileSync(join(FIXTURES, rel), 'utf8');

function files(dir) {
  return readdirSync(join(FIXTURES, dir)).sort();
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

test('every shell has a label file whose ids are nodes of the page', () => {
  const html = files('shells').filter((name) => name.endsWith('.html'));
  assert.ok(html.length >= 3);
  for (const name of html) {
    const page = read(`shells/${name}`);
    const labels = JSON.parse(read(`shells/${name.replace(/\.html$/, '.labels.json')}`));
    assert.equal(labels.shell, true, name);
    assert.ok(labels.review?.reviewedAt, `${name} carries a review stamp`);
    const ids = new Set([...page.matchAll(/data-fx-id="([^"]+)"/g)].map((m) => m[1]));
    const l = labels.labels;
    const referenced = [l.header, l.nav, l.footer, l.primaryCta, ...(l.cartLinks || []), ...(l.addToCart || []), ...(l.negatives || []), ...(l.priceGroups || []).flatMap((g) => [g.id, ...g.items])].filter(Boolean);
    for (const id of referenced) assert.ok(ids.has(id), `${name}: label ${id} is a node`);
  }
});

test('the contract HTML check reads every shell, malformed markup included, with no unknown values', () => {
  const byPath = Object.fromEntries(files('shells').filter((name) => name.endsWith('.html')).map((name) => [name, read(`shells/${name}`)]));
  const result = checkCmsHtmlCompatibility(byPath);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test('a data-cms-slot added to a shell is checked like any other page', () => {
  const page = read('shells/quirks-malformed.html').replace('<span class=count>0</span>', '<span class=count data-cms-slot=cart.bogus>0</span>');
  const result = checkCmsHtmlCompatibility({ 'quirks-malformed.html': page });
  assert.deepEqual(result.errors, ['quirks-malformed.html: data-cms-slot="cart.bogus" is not in this CMS']);
  const ok = checkCmsHtmlCompatibility({ 'quirks-malformed.html': page.replace('cart.bogus', 'cart.count') });
  assert.equal(ok.ok, true);
});

test('the XSS sets load and every post and product names a known vector', () => {
  const vectors = JSON.parse(read('xss/vectors.json'));
  const ids = new Set(vectors.vectors.map((v) => v.id));
  assert.ok(ids.size >= 40);
  assert.ok(vectors.controls.length >= 1);
  const posts = JSON.parse(read('xss/posts.json')).posts;
  const products = JSON.parse(read('xss/products.json')).products;
  const used = new Set();
  for (const post of posts) for (const block of post.blocks) if (block.vector) used.add(block.vector);
  for (const product of products) if (product.vector) used.add(product.vector);
  for (const id of used) assert.ok(ids.has(id), id);
  for (const id of ids) assert.ok(used.has(id), `vector ${id} is carried by a post or a product`);
  assert.ok(JSON.parse(read('xss/query.json')).cases.length >= 1);
});

/** A path into a source folder this package does not have, or an absolute path on a developer machine. */
const OUTSIDE_PATH = /(?:^|[\s"'(=])(?:scripts|lib|app|templates|config)\/[\w.-]+\/|\b[A-Za-z]:\\\\|\/(?:home|Users)\/[\w.-]+\//;

test('no shell or XSS fixture points at files outside this package', () => {
  for (const file of [...walk(join(FIXTURES, 'shells')), ...walk(join(FIXTURES, 'xss'))]) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), OUTSIDE_PATH, file);
  }
  assert.match('"tool": "scripts/fixtures/shells/a.html"', OUTSIDE_PATH, 'negative control');
});

test('a shell label file describes the page and its review stamp only', () => {
  for (const name of files('shells').filter((n) => n.endsWith('.labels.json'))) {
    const labels = JSON.parse(read(`shells/${name}`));
    assert.deepEqual(Object.keys(labels.review).filter((key) => !['method', 'reviewedBy', 'reviewedAt', 'basis', 'changes', 'notes', 'gaps', 'secondReview'].includes(key)), [], name);
    assert.deepEqual(Object.keys(labels.draft || {}).filter((key) => key !== 'method'), [], name);
  }
});
