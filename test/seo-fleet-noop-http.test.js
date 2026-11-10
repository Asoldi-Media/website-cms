// Fleet no-op. Negative control: importing the SEO modules throws ERR_MODULE_NOT_FOUND on the base tree.
// The version 1 seed file below still contains an seo block. Middleware that honored that block would change
// robots.txt, and the byte compare against createSiteApp alone would fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createSiteApp } from '../server/site.js';
import { createSeoHostGuard } from '../server/seo-host-guard.js';
import { createSeoRedirects } from '../server/seo-redirects.js';
import { createSeoRobots } from '../server/seo-robots.js';
import { createSeoSitemap } from '../server/seo-sitemap.js';

const STAGING = 'lilac-otter-123456.hostingersite.com';
const STAMP = new Date('2026-01-01T00:00:00.000Z');
const PATHS = ['/', '/blog/morning-light', '/sitemap.xml', '/robots.txt', '/about-us/'];

const POST = {
  id: 'post-1',
  title: 'Morning light',
  slug: 'morning-light',
  status: 'published',
  publishedAt: '2026-03-01T09:00:00.000Z',
  createdAt: '2026-03-01T09:00:00.000Z',
  updatedAt: '2026-03-01T09:00:00.000Z',
  blocks: [{ type: 'text', text: 'A note from the workshop.' }],
};

function pages() {
  return [{ route: '/journal.html', kind: 'blog-post' }];
}

function makeRoot(seed) {
  const root = mkdtempSync(join(tmpdir(), 'seo-fleet-'));
  const publicPath = join(root, 'public');
  mkdirSync(join(root, 'data', 'cms'), { recursive: true });
  mkdirSync(publicPath, { recursive: true });
  const files = {
    [join(publicPath, 'index.html')]: '<!doctype html><html><head><title>Lilac Workshop</title></head><body>home</body></html>',
    [join(publicPath, 'about-us.html')]: '<!doctype html><html><head><title>About</title></head><body>about</body></html>',
    [join(publicPath, 'journal.html')]: '<!doctype html><html><head><title>Journal</title></head><body>journal</body></html>',
    [join(publicPath, 'robots.txt')]: 'User-agent: *\nAllow: /\n',
    [join(publicPath, 'sitemap.xml')]: '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>https://static.example/home</loc></url>\n</urlset>\n',
  };
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(file, body);
    utimesSync(file, STAMP, STAMP);
  }
  writeFileSync(join(root, 'data', 'cms', 'posts.json'), JSON.stringify([POST]));
  writeFileSync(join(root, 'cms.site.json'), JSON.stringify(seed));
  return root;
}

function settingsFor(root) {
  return {
    root,
    port: 0,
    publicPath: join(root, 'public'),
    siteSeedPath: join(root, 'cms.site.json'),
    hubUrl: '',
    hubSource: 'env',
    siteKey: 'lilac-workshop',
    dataPath: join(root, 'data'),
  };
}

function wrapped(settings) {
  const app = express();
  app.use(createSeoRedirects({ siteSeedPath: settings.siteSeedPath }));
  app.use(createSeoRobots({ siteSeedPath: settings.siteSeedPath }));
  app.use(createSeoSitemap({ siteSeedPath: settings.siteSeedPath, publicPath: settings.publicPath, dataPath: settings.dataPath }));
  app.use(createSeoHostGuard({ siteSeedPath: settings.siteSeedPath }));
  app.use(createSiteApp(settings));
  return app;
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function request(port, path, { method = 'GET', host } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (host) headers.host = host;
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const bag = { ...res.headers };
        delete bag.date;
        resolve({ status: res.statusCode, headers: bag, body: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function boot(seed, factory) {
  const root = makeRoot(seed);
  const server = await listen(factory(settingsFor(root)));
  return {
    port: server.address().port,
    async stop() {
      await close(server);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function compare(seed) {
  const plain = await boot(seed, (settings) => createSiteApp(settings));
  const withSeo = await boot(seed, wrapped);
  try {
    for (const host of [undefined, STAGING]) {
      for (const method of ['GET', 'HEAD']) {
        for (const path of PATHS) {
          const left = await request(plain.port, path, { method, host });
          const right = await request(withSeo.port, path, { method, host });
          assert.equal(right.status, left.status, `${method} ${path} ${host || ''}`);
          assert.equal(right.body.equals(left.body), true, `${method} ${path} ${host || ''}`);
          assert.deepEqual(right.headers, left.headers, `${method} ${path} ${host || ''}`);
        }
      }
    }
  } finally {
    await plain.stop();
    await withSeo.stop();
  }
}

test('a version 1 seed and a version 2 seed without seo match the site alone', { timeout: 180000 }, async () => {
  const v1 = {
    version: 1,
    site: { name: 'Lilac Workshop', language: 'nb' },
    pages: pages(),
    seo: { version: 1, canonicalOrigin: 'https://example.com', indexableHosts: ['example.com'] },
  };
  await compare(v1);
  await compare({ version: 2, site: { name: 'Lilac Workshop', language: 'nb' }, pages: pages() });
});

test('an active seo block changes robots.txt and marks a staging host noindex', { timeout: 180000 }, async () => {
  const seed = {
    version: 2,
    site: { name: 'Lilac Workshop', language: 'nb' },
    pages: pages(),
    seo: { version: 1, canonicalOrigin: 'https://lilac.example', indexableHosts: ['lilac.example'] },
  };
  // The site mounts the seo parts itself: the same files without the seo block are the site as it was.
  const { seo: _seo, ...withoutSeo } = seed;
  const plain = await boot(withoutSeo, (settings) => createSiteApp(settings));
  const withSeo = await boot(seed, (settings) => createSiteApp(settings));
  try {
    const left = await request(plain.port, '/robots.txt', { host: 'lilac.example' });
    const right = await request(withSeo.port, '/robots.txt', { host: 'lilac.example' });
    assert.equal(left.body.toString('utf8').includes('Disallow: /admin$'), false);
    assert.equal(right.body.toString('utf8').includes('Disallow: /admin$'), true);
    assert.equal(right.body.equals(left.body), false);
    const page = await request(withSeo.port, '/', { host: STAGING });
    const bare = await request(plain.port, '/', { host: STAGING });
    assert.equal(page.headers['x-robots-tag'], 'noindex');
    assert.equal(bare.headers['x-robots-tag'], undefined);
  } finally {
    await plain.stop();
    await withSeo.stop();
  }
});
