// Robots and the host guard. Negative control: importing these modules throws ERR_MODULE_NOT_FOUND on the base tree.
// A robots.txt that disallowed every /api/ path, or that treated a hostingersite.com host as indexable, would fail below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { domainToASCII } from 'node:url';
import express from 'express';
import { PUBLIC_SITE_ENDPOINTS, cmsCapabilities } from '../server/capabilities.js';
import { createSeoHostGuard } from '../server/seo-host-guard.js';
import { PRIVATE_API_PREFIXES, createSeoRobots, robotsTxt } from '../server/seo-robots.js';
import { createSeoSitemap } from '../server/seo-sitemap.js';
import createCmsRoutes from '../server/routes.js';

const UNICODE_HOST = 'fjærlett-eksempel.test';
const ASCII_HOST = 'xn--fjrlett-eksempel-vob.test';
const STAGING = 'lilac-otter-123456.hostingersite.com';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function request(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function rawRequest(port, host) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(Buffer.from(`GET /robots.txt HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`, 'utf8'));
    });
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
  });
}

function appFor(siteSeed, publicPath) {
  const app = express();
  app.use(createSeoRobots({ siteSeed }));
  app.use(createSeoHostGuard({ siteSeed }));
  if (publicPath) app.use(express.static(publicPath));
  app.use((_req, res) => res.status(204).end());
  return app;
}

const fjord = {
  version: 2,
  seo: {
    version: 1,
    canonicalOrigin: `https://${ASCII_HOST}`,
    indexableHosts: [ASCII_HOST, UNICODE_HOST],
    wwwEqualsApex: true,
  },
};

function disallowed(path, body) {
  const rules = body.split('\n').filter((line) => line.startsWith('Disallow: ')).map((line) => line.slice('Disallow: '.length));
  return rules.some((rule) => (rule.endsWith('$') ? path === rule.slice(0, -1) : path.startsWith(rule)));
}

function samplePath(path) {
  return String(path).split('?')[0].replace(/:([A-Za-z_]\w*)/g, 'sample');
}

function stackHandles(stack, method, path) {
  for (const layer of stack || []) {
    if (!layer.match(path)) continue;
    if (layer.route) {
      if (layer.route._handles_method(method.toLowerCase())) return true;
      continue;
    }
    if (layer.handle && Array.isArray(layer.handle.stack)) {
      const rest = path.slice(layer.path.length) || '/';
      if (stackHandles(layer.handle.stack, method, rest.startsWith('/') ? rest : `/${rest}`)) return true;
    }
  }
  return false;
}

function collectPaths(stack) {
  const out = [];
  for (const layer of stack || []) {
    if (typeof layer.route?.path === 'string') out.push(layer.route.path);
    else if (Array.isArray(layer.handle?.stack)) out.push(...collectPaths(layer.handle.stack));
  }
  return out;
}

test('an indexable Unicode host is listed and a staging host is noindex', async () => {
  assert.equal(domainToASCII(UNICODE_HOST), ASCII_HOST);
  const root = mkdtempSync(join(tmpdir(), 'seo-robots-'));
  writeFileSync(join(root, 'hello.txt'), 'hello');
  const server = await listen(appFor(fjord, root));
  const port = server.address().port;
  try {
    const forwarded = await request(port, '/robots.txt', { 'x-forwarded-host': `www.${ASCII_HOST}` });
    assert.equal(forwarded.headers['x-robots-tag'], undefined);
    assert.equal(forwarded.body.includes(`Sitemap: https://${ASCII_HOST}/sitemap.xml`), true);
    assert.equal(forwarded.body.includes('Disallow: /admin$'), true);
    assert.equal(forwarded.body.endsWith('\n'), true);
    assert.equal(forwarded.body.includes('\r'), false);

    const staging = await request(port, '/robots.txt', { host: STAGING });
    assert.equal(staging.headers['x-robots-tag'], 'noindex');
    assert.equal(staging.body.includes('Sitemap:'), false);
    const file = await request(port, '/hello.txt', { host: STAGING });
    assert.equal(file.status, 200);
    assert.equal(file.body, 'hello');
    assert.equal(file.headers['x-robots-tag'], 'noindex');

    const unicode = await request(port, '/robots.txt', { host: UNICODE_HOST });
    assert.equal(unicode.headers['x-robots-tag'], undefined);
    assert.equal(unicode.body.includes(`Sitemap: https://${ASCII_HOST}/sitemap.xml`), true);
    const raw = await rawRequest(port, UNICODE_HOST);
    assert.equal(raw.includes(`Sitemap: https://${ASCII_HOST}/sitemap.xml`), true);
    assert.equal(/x-robots-tag:\s*noindex/i.test(raw), false);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true });
  }
});

test('hosts without a canonical origin, and localhost, are noindex', async () => {
  const bare = await listen(appFor({ version: 2, seo: { version: 1, indexableHosts: ['example.com'] } }));
  try {
    const res = await request(bare.address().port, '/robots.txt', { host: 'example.com' });
    assert.equal(res.headers['x-robots-tag'], 'noindex');
    assert.equal(res.body.includes('Sitemap:'), false);
  } finally {
    await close(bare);
  }

  const listed = {
    version: 2,
    seo: {
      version: 1,
      canonicalOrigin: 'https://example.com',
      indexableHosts: ['example.com', 'localhost', '127.0.0.1'],
    },
  };
  const local = await listen(appFor(listed));
  try {
    const host = await request(local.address().port, '/robots.txt', { host: 'localhost' });
    const loop = await request(local.address().port, '/robots.txt', { host: '127.0.0.1' });
    const apex = await request(local.address().port, '/robots.txt', { host: 'example.com' });
    assert.equal(host.headers['x-robots-tag'], 'noindex');
    assert.equal(loop.headers['x-robots-tag'], 'noindex');
    assert.equal(host.body.includes('Sitemap:'), false);
    assert.equal(apex.headers['x-robots-tag'], undefined);
    assert.equal(apex.body.includes('Sitemap: https://example.com/sitemap.xml'), true);
  } finally {
    await close(local);
  }

  const split = {
    version: 2,
    seo: { version: 1, canonicalOrigin: 'https://example.com', indexableHosts: ['example.com'], wwwEqualsApex: false },
  };
  const www = await listen(appFor(split));
  try {
    const apex = await request(www.address().port, '/robots.txt', { host: 'example.com' });
    const prefixed = await request(www.address().port, '/robots.txt', { host: 'www.example.com' });
    assert.equal(apex.body.includes('Sitemap:'), true);
    assert.equal(prefixed.headers['x-robots-tag'], 'noindex');
    assert.equal(prefixed.body.includes('Sitemap:'), false);
  } finally {
    await close(www);
  }
});

test('robots.txt matches private routes and leaves public paths alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seo-robots-routes-'));
  const router = createCmsRoutes({
    dataPath: root,
    hubUrl: '',
    siteKey: 'northwind',
    adminSecret: 'northwind-secret',
    hubEnroll: false,
    bootDelayMs: 600000,
    publicPath: root,
  });
  try {
    const paths = collectPaths(router.stack).map((path) => `/api/cms${path.startsWith('/') ? path : `/${path}`}`);
    for (const prefix of PRIVATE_API_PREFIXES) {
      assert.equal(paths.some((path) => path.startsWith(prefix)), true, prefix);
    }
    const body = robotsTxt({ seo: { canonicalOrigin: 'https://example.com' } }, { indexable: true });
    for (const row of PUBLIC_SITE_ENDPOINTS) {
      assert.equal(disallowed(samplePath(row.path), body), false, row.path);
    }
    for (const path of ['/api/cms/feeds/google-products.xml', '/administrasjon', '/']) {
      assert.equal(disallowed(path, body), false, path);
    }
    for (const path of ['/admin', '/admin/x', '/api/cms/admin/posts']) {
      assert.equal(disallowed(path, body), true, path);
    }
    const lines = body.split('\n');
    assert.equal(lines.includes('Disallow: /api/'), false);
    assert.equal(lines.includes('Disallow: /'), false);
  } finally {
    router.cms.scheduler.stop();
    rmSync(root, { recursive: true, force: true });
  }

  const app = express();
  app.use(createSeoRobots({ siteSeed: fjord }));
  app.use(createSeoSitemap({ siteSeed: fjord }));
  assert.equal(stackHandles(app._router.stack, 'GET', '/robots.txt'), true);
  assert.equal(stackHandles(app._router.stack, 'GET', '/sitemap.xml'), true);
  const caps = cmsCapabilities();
  assert.equal(caps.publicEndpoints.filter((row) => row.path === '/robots.txt').length, 1);
  assert.equal(caps.publicEndpoints.find((row) => row.path === '/robots.txt').id, 'seo.robots');
  assert.equal(caps.publicEndpoints.filter((row) => row.path === '/sitemap.xml').length, 1);
  assert.equal(caps.publicEndpoints.find((row) => row.path === '/sitemap.xml').id, 'seo.sitemap');
});
