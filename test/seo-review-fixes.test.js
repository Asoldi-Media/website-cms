// Fixes after review. Negative control: each test fails on the tree before the fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { checkCmsSeedCompatibility, seoRedirectErrors } from '../server/capabilities.js';
import { applyHead, buildContentHead } from '../server/seo-head.js';
import { createSeoRedirects } from '../server/seo-redirects.js';

test('a seed without seo.version keeps any redirect list it already carries', () => {
  const redirects = [
    { from: '/kampanje', to: '/tilbud', status: 308, source: 'manual' },
    { from: "/kid's-corner", to: '/barn', status: 307 },
    { from: '/admin', to: '/x' },
  ];
  const seed = { version: 1, pages: [], seo: { redirects } };
  assert.equal(checkCmsSeedCompatibility(seed).ok, true);
  // With an active seo block the same list is still checked.
  const active = checkCmsSeedCompatibility({ version: 1, pages: [], seo: { version: 1, redirects } });
  assert.equal(active.ok, false);
});

test('two redirects that send each other round are reported once', () => {
  const errors = seoRedirectErrors([{ from: '/a', to: '/b' }, { from: '/b', to: '/a' }]);
  assert.equal(errors.filter((e) => e.includes('loop')).length, 1);
});

test('a redirect target with a character above U+00FF is encoded, not a 500', async () => {
  const seed = { version: 2, pages: [], seo: { version: 1, canonicalOrigin: 'https://example.com', redirects: [{ from: '/kampanje', to: '/tilbud?q=\u2603' }] } };
  const app = express();
  app.use(createSeoRedirects({ siteSeed: seed }));
  app.use((_req, res) => res.status(204).end());
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const res = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/kampanje' }, resolve).on('error', reject);
    });
    assert.equal(res.statusCode, 301);
    assert.equal(res.headers.location, '/tilbud?q=%E2%98%83');
    res.resume();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const SEED = { version: 2, pages: [], seo: { version: 1, canonicalOrigin: 'https://example.com' } };
const SHELL = '<!doctype html><html><head><meta charset="utf-8"><title>Old</title>'
  + '<meta name="description" content="Template text"><meta property="og:description" content="Template og">'
  + '<meta property="og:image" content="https://example.com/t.jpg"><meta name="twitter:card" content="summary_large_image">'
  + '<meta name="twitter:image" content="https://example.com/t.jpg"></head><body></body></html>';

function count(html, re) {
  return (html.match(re) || []).length;
}

test('a listing head with no description or image keeps the template description, image and twitter card', () => {
  const head = buildContentHead({ kind: 'blog-index', entity: { posts: [] }, seed: SEED, origin: 'https://example.com', path: '/blogg' });
  assert.ok(head);
  const html = applyHead(SHELL, head);
  assert.equal(count(html, /<meta name="description"/g), 1);
  assert.match(html, /content="Template text"/);
  assert.match(html, /property="og:image" content="https:\/\/example\.com\/t\.jpg"/);
  assert.match(html, /name="twitter:card"/);
  assert.equal(count(html, /<title>/g), 1);
});

test('a head that has its own description replaces the template one', () => {
  const html = applyHead(SHELL, { title: 'New', description: 'Own text', ogTags: [{ property: 'og:image', content: 'https://example.com/n.jpg' }] });
  assert.equal(count(html, /name="description"/g), 1);
  assert.match(html, /Own text/);
  assert.doesNotMatch(html, /Template text|Template og|t\.jpg/);
  assert.match(html, /n\.jpg/);
});
