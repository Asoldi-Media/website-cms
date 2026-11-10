// Redirect registry. Negative control: importing the module throws on the base tree.
// The no-seo case below would 301 if the middleware ran without an active seo block, and /item/fixed would 301
// if a redirect to the same path were allowed.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createSeoRedirects } from '../server/seo-redirects.js';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

const redirects = [
  { from: '/about-us', to: '/om-oss', status: 301, source: 'slug' },
  { from: '/blog/:slug', to: '/blogg/:slug', status: 301, source: 'route' },
  { from: '/news/:slug', to: '/nyheter/:slug', status: 301 },
  { from: '/news/launch', to: '/lansering', status: 301 },
  { from: '/temp', to: '/midlertidig', status: 302 },
  { from: '/gone', to: '/also', status: 307 },
  { from: '/go/:id', to: '/first/:id', status: 301 },
  { from: '/go/:page', to: '/second/:page', status: 301 },
  { from: '/item/:id', to: '/item/fixed', status: 301 },
  { from: '/café', to: '/coffee', status: 301 },
  { from: '/q', to: '/r?b=2', status: 301 },
  { from: '/ext', to: 'https://example.com/out', status: 301 },
];

function appFor(siteSeed) {
  const app = express();
  app.use(createSeoRedirects({ siteSeed }));
  app.use((_req, res) => res.status(204).end());
  return app;
}

async function hit(port, path, { method = 'GET' } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, redirect: 'manual' });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, location: res.headers.get('location'), body };
}

test('redirects follow the registry and ignore a seed without seo', async () => {
  const server = await listen(appFor({
    version: 2,
    seo: { version: 1, canonicalOrigin: 'https://example.com', redirects },
  }));
  const port = server.address().port;
  try {
    const about = await hit(port, '/about-us');
    assert.equal(about.status, 301);
    assert.equal(about.location, '/om-oss');
    assert.equal(about.body.length, 0);
    const query = await hit(port, '/about-us/?a=1');
    assert.equal(query.status, 301);
    assert.equal(query.location, '/om-oss?a=1');
    const pattern = await hit(port, '/blog/x');
    assert.equal(pattern.status, 301);
    assert.equal(pattern.location, '/blogg/x');
    const exact = await hit(port, '/news/launch');
    assert.equal(exact.status, 301);
    assert.equal(exact.location, '/lansering');
    const kept = await hit(port, '/temp');
    assert.equal(kept.status, 302);
    assert.equal(kept.location, '/midlertidig');
    const post = await hit(port, '/about-us', { method: 'POST' });
    assert.equal(post.status, 204);
    assert.equal(post.location, null);
    const api = await hit(port, '/api/cms/cart');
    assert.equal(api.status, 204);
    const admin = await hit(port, '/admin/posts');
    assert.equal(admin.status, 204);
    const malformed = await hit(port, '/gone');
    assert.equal(malformed.status, 204);
    const firstPattern = await hit(port, '/go/abc');
    assert.equal(firstPattern.status, 301);
    assert.equal(firstPattern.location, '/first/abc');
    const same = await hit(port, '/item/fixed');
    assert.equal(same.status, 204);
    const encoded = await hit(port, '/caf%C3%A9');
    assert.equal(encoded.status, 301);
    assert.equal(encoded.location, '/coffee');
    const ownQuery = await hit(port, '/q?a=1');
    assert.equal(ownQuery.location, '/r?b=2');
    const absolute = await hit(port, '/ext?a=1');
    assert.equal(absolute.location, 'https://example.com/out?a=1');
    const head = await hit(port, '/about-us', { method: 'HEAD' });
    assert.equal(head.status, 301);
    assert.equal(head.location, '/om-oss');
    assert.equal(head.body.length, 0);
  } finally {
    await close(server);
  }
});

test('a seed without an seo block does not redirect', async () => {
  const server = await listen(appFor({ version: 2, site: { name: 'Northwind Pantry' } }));
  try {
    const res = await hit(server.address().port, '/about-us');
    assert.equal(res.status, 204);
    assert.equal(res.location, null);
  } finally {
    await close(server);
  }
});
